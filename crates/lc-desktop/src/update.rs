//! The launcher's self-update (`launcher/update.go`). A release publishes `launcher-latest.json` (its version, and each
//! platform's archive with its address, size and SHA-256) and the manifest's Ed25519 signature. The launcher, built
//! with the public key (`launcher/update-key.pub`), and when online:
//!
//! 1. fetches the manifest and its signature at start and every few hours, from the repository's latest release;
//! 2. checks the signature over the manifest's exact bytes against its key before reading anything in it, then that
//!    the version is newer than its own (never a downgrade);
//! 3. downloads its platform's archive over HTTPS only, checking its size and SHA-256 against the manifest;
//! 4. unpacks it into `<config>/LibreCorsa/update/staged` with the rules of [`unpack`], and checks the launcher in it
//!    runs and says the version the manifest does;
//! 5. puts it in place at the next start, or when the player presses "Restart to update" in the game ([`apply`]). An
//!    update that fails to go in place leaves the old version, and isn't tried again.
//!
//! A release that can't replace itself (in a folder it can't write, or a macOS app run from where it was downloaded)
//! only tells the player a newer release is out, with a link to it. A clone, a build with no version ("dev") and
//! `--no-update` don't ask at all. `GET /__launcher/update` answers [`Updater::info`].

pub mod apply;
pub mod release;
pub mod unpack;

use std::future::Future;
use std::io::{self, Read as _};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use http_body_util::BodyExt as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use tokio::io::AsyncWriteExt as _;
use tokio::sync::Notify;

use crate::net::{self, FetchError, HttpClient};
pub use apply::{HANDOFF_ENV, Handoff, Installation, Launched, find_installation, parse_handoff, start_launcher, take_handoff};
pub use release::{Manifest, PublicKey, Target};
pub use unpack::{UnpackError, UnpackLimits, unpack_update};

/// The update key built in: `launcher/update-key.pub`, read as [`release::parse_public_keys`] reads it.
pub const PRODUCTION_KEYS: &str = include_str!("../../../launcher/update-key.pub");

/// The repository's releases page.
pub const RELEASES_PAGE: &str = "https://github.com/librecorsa/librecorsa/releases";
/// The newest release's manifest: GitHub sends `latest/download/<file>` on to the release marked latest.
pub const LATEST_MANIFEST_URL: &str = "https://github.com/librecorsa/librecorsa/releases/latest/download/launcher-latest.json";
/// Where every release's files are, and the only place an archive may come from.
pub const RELEASE_DOWNLOADS: &str = "https://github.com/librecorsa/librecorsa/releases/download/";
/// The list of releases, for when the latest isn't a launcher's (other apps' releases share the repository).
pub const RELEASES_API: &str = "https://api.github.com/repos/librecorsa/librecorsa/releases?per_page=30";
/// What starts a launcher release's tag.
pub const LAUNCHER_TAG_PREFIX: &str = "launcher-v";

/// How long after the start the first check waits, so it doesn't slow the game's opening.
pub const FIRST_CHECK_AFTER: Duration = Duration::from_secs(15);
/// How often a running launcher checks again.
pub const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/// How long the staged launcher's `--version` may take.
pub const VERSION_RUN_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a manifest, its signature or the list of releases may take.
const SMALL_FETCH_TIMEOUT: Duration = Duration::from_secs(60);
/// How long an archive's download may take.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(2 * 60 * 60);
/// How many redirects a fetch follows (Go's `httpsClient`).
const MAX_REDIRECTS: usize = 5;
/// The largest list of releases read.
const MAX_API_BYTES: u64 = 2 << 20;
/// A megabyte, as the console says sizes.
const MB: i64 = 1000 * 1000;

/// The update's state, as the game's note reads it: nothing newer known.
pub const STATE_NONE: &str = "none";
/// Fetching or unpacking a newer release.
pub const STATE_DOWNLOADING: &str = "downloading";
/// A newer release is staged: restart to update.
pub const STATE_READY: &str = "ready";
/// A newer release is out, which this launcher can't install itself.
pub const STATE_AVAILABLE: &str = "available";
/// The newer release couldn't be installed.
pub const STATE_FAILED: &str = "failed";

/// What `GET /__launcher/update` answers.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateInfo {
    /// The running launcher's version
    pub version: String,
    /// Changes with each start, so a page waiting through a restart sees it
    pub run: String,
    /// One of the `STATE_*` values
    pub state: String,
    /// The newer release's version
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub latest: String,
    /// Whether this launcher can install an update itself
    #[serde(rename = "selfUpdate")]
    pub self_update: bool,
    /// Why not (one of the `apply::REASON_*` codes)
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub reason: String,
    /// Bytes downloaded so far
    #[serde(default, skip_serializing_if = "is_zero")]
    pub done: i64,
    /// Bytes to download
    #[serde(default, skip_serializing_if = "is_zero")]
    pub total: i64,
    /// What went wrong last
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub error: String,
    /// The release's page, to download it by hand
    #[serde(rename = "releaseUrl")]
    pub release_url: String,
}

fn is_zero(n: &i64) -> bool {
    *n == 0
}

/// What kind of thing went wrong with an update.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UpdateErrorKind {
    /// None of the keys signed the manifest
    BadSignature,
    /// An address the launcher may not fetch from (not https, or not among the releases)
    NotAllowed,
    /// Not found (404)
    NotFound,
    /// An archive of another length than the manifest's
    SizeMismatch,
    /// An archive of another SHA-256 than the manifest's
    HashMismatch,
    /// An archive holding an entry an update may not
    UnsafeArchive,
    /// Anything else
    Other,
}

/// Why an update check, download or install failed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UpdateError {
    /// What kind
    pub kind: UpdateErrorKind,
    /// Said for the console and the game's note
    pub message: String,
}

impl UpdateError {
    fn new(kind: UpdateErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    fn other(message: impl Into<String>) -> Self {
        Self::new(UpdateErrorKind::Other, message)
    }

    /// The same error, its message preceded by `prefix`.
    fn context(mut self, prefix: &str) -> Self {
        self.message = format!("{prefix}: {}", self.message);
        self
    }
}

impl std::fmt::Display for UpdateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for UpdateError {}

impl From<io::Error> for UpdateError {
    fn from(e: io::Error) -> Self {
        Self::other(e.to_string())
    }
}

/// Whether the launcher may fetch from `url`: `https://` only, or `http://` to this computer (127.0.0.1, `localhost`,
/// `[::1]`) when `allow_loopback_http` (tests only), the host read from the parsed address.
#[must_use]
pub fn url_allowed(url: &str, allow_loopback_http: bool) -> bool {
    if url.starts_with("https://") {
        return true;
    }
    if !allow_loopback_http || !url.starts_with("http://") {
        return false;
    }
    url.parse::<hyper::Uri>().ok().and_then(|u| u.host().map(str::to_owned)).is_some_and(|h| matches!(h.as_str(), "127.0.0.1" | "localhost" | "[::1]"))
}

/// Where a redirect's `Location` leads from `base`.
fn resolve_location(base: &str, location: &str) -> Option<String> {
    if location.contains("://") {
        return Some(location.to_owned());
    }
    let uri: hyper::Uri = base.parse().ok()?;
    let scheme = uri.scheme_str()?;
    if let Some(rest) = location.strip_prefix("//") {
        return Some(format!("{scheme}://{rest}"));
    }
    let origin = format!("{scheme}://{}", uri.authority()?);
    if location.starts_with('/') {
        return Some(format!("{origin}{location}"));
    }
    let dir = uri.path().rsplit_once('/').map_or("", |(d, _)| d);
    Some(format!("{origin}{dir}/{location}"))
}

/// What [`Updater::new`] needs to know of the launcher, and where it asks (tests point the addresses, the key and the
/// limits elsewhere).
#[derive(Clone, Debug)]
pub struct UpdaterConfig {
    /// The running launcher's version ("dev" or anything else that isn't a version: no update)
    pub version: String,
    /// The system and processor, as Go names them ([`release::host_goos`], [`release::host_goarch`])
    pub goos: String,
    /// See `goos`
    pub goarch: String,
    /// The running launcher's path
    pub exe: PathBuf,
    /// Run in a clone of the repository: no update
    pub clone: bool,
    /// `--no-update`
    pub off: bool,
    /// The public keys manifests are checked with ([`PRODUCTION_KEYS`])
    pub keys: String,
    /// `<config>/LibreCorsa/update`
    pub dir: PathBuf,
    /// The launcher's own arguments, for the new launcher to start with
    pub args: Vec<String>,
    /// The newest release's manifest
    pub manifest_url: String,
    /// The list of releases
    pub api_url: String,
    /// Where an archive must be
    pub download_prefix: String,
    /// Take `http://` addresses on loopback too (tests only: a release is https)
    pub allow_loopback_http: bool,
    /// How long after the start the first check waits
    pub first_check_after: Duration,
    /// How often it checks again
    pub check_every: Duration,
    /// How long a launcher just started has to answer
    pub health_timeout: Duration,
    /// How long the staged launcher's `--version` may take
    pub version_timeout: Duration,
    /// Bounds on what an archive unpacks to
    pub limits: UnpackLimits,
}

impl UpdaterConfig {
    /// The launcher's own: this system, the key built in, the repository's releases.
    #[must_use]
    pub fn new(version: &str, exe: PathBuf, dir: PathBuf, args: Vec<String>) -> Self {
        Self {
            version: version.to_owned(),
            goos: release::host_goos().to_owned(),
            goarch: release::host_goarch().to_owned(),
            exe,
            clone: false,
            off: false,
            keys: PRODUCTION_KEYS.to_owned(),
            dir,
            args,
            manifest_url: LATEST_MANIFEST_URL.to_owned(),
            api_url: RELEASES_API.to_owned(),
            download_prefix: RELEASE_DOWNLOADS.to_owned(),
            allow_loopback_http: false,
            first_check_after: FIRST_CHECK_AFTER,
            check_every: CHECK_EVERY,
            health_timeout: apply::HEALTH_TIMEOUT,
            version_timeout: VERSION_RUN_TIMEOUT,
            limits: UnpackLimits::default(),
        }
    }
}

/// A release downloaded and unpacked, waiting to be put in place (`staged.json`, beside `staged/`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct StagedUpdate {
    /// Its version
    pub version: String,
    /// Its platform, as the manifest names it
    pub platform: String,
    /// Its archive's SHA-256
    pub sha256: String,
    /// The folder the archive held (`LibreCorsa.app`, `LibreCorsa`) in the staging folder
    #[serde(skip)]
    pub root: PathBuf,
}

/// Checks for, fetches and installs launcher updates.
#[derive(Debug)]
pub struct Updater {
    current: String,
    run: String,
    target: Option<Target>,
    keys: Vec<PublicKey>,
    inst: Option<Installation>,
    reason: String,
    enabled: bool,
    dir: PathBuf,
    client: HttpClient,
    args: Vec<String>,
    manifest_url: String,
    api_url: String,
    download_prefix: String,
    allow_loopback_http: bool,
    first_check_after: Duration,
    check_every: Duration,
    health_timeout: Duration,
    version_timeout: Duration,
    limits: UnpackLimits,
    status: Mutex<UpdateInfo>,
    restart: Notify,
    installing: AtomicBool,
}

impl Updater {
    /// The updater for the launcher `c` describes: enabled unless it is off, a dev build or clone, or on a system no
    /// release is built for; able to install only with a key and an installation it can replace.
    ///
    /// # Errors
    /// When no HTTP client can be built ([`net::client`]).
    pub fn new(c: UpdaterConfig) -> Result<Self, rustls::Error> {
        let mut u = Self {
            current: c.version.clone(),
            run: crate::random_hex(8),
            target: release::find_target(&c.goos, &c.goarch),
            keys: Vec::new(),
            inst: None,
            reason: String::new(),
            enabled: false,
            dir: c.dir,
            client: net::client()?,
            args: c.args,
            manifest_url: c.manifest_url,
            api_url: c.api_url,
            download_prefix: c.download_prefix,
            allow_loopback_http: c.allow_loopback_http,
            first_check_after: c.first_check_after,
            check_every: c.check_every,
            health_timeout: c.health_timeout,
            version_timeout: c.version_timeout,
            limits: c.limits,
            status: Mutex::new(UpdateInfo { state: STATE_NONE.to_owned(), ..UpdateInfo::default() }),
            restart: Notify::new(),
            installing: AtomicBool::new(false),
        };
        if c.off {
            apply::REASON_OFF.clone_into(&mut u.reason);
            return Ok(u);
        }
        if c.clone || release::parse_version(&c.version).is_err() {
            apply::REASON_DEV.clone_into(&mut u.reason);
            return Ok(u);
        }
        if u.target.is_none() {
            apply::REASON_UNSUPPORTED.clone_into(&mut u.reason);
            return Ok(u);
        }
        u.enabled = true;
        match release::parse_public_keys(&c.keys) {
            Ok(keys) => u.keys = keys,
            Err(e) => eprintln!("The update key built in is not one ({e}): this launcher can't update itself"),
        }
        if u.keys.is_empty() {
            apply::REASON_NO_KEY.clone_into(&mut u.reason);
            return Ok(u);
        }
        match find_installation(&c.goos, &c.exe) {
            Ok(inst) => u.inst = Some(inst),
            Err(reason) => reason.clone_into(&mut u.reason),
        }
        Ok(u)
    }

    /// Whether it checks at all.
    #[must_use]
    pub fn enabled(&self) -> bool {
        self.enabled
    }

    /// Why it can't install an update itself ("" when it can).
    #[must_use]
    pub fn reason(&self) -> &str {
        &self.reason
    }

    /// The release it replaces, when it can.
    #[must_use]
    pub fn installation(&self) -> Option<&Installation> {
        self.inst.as_ref()
    }

    /// Whether an update is being put in place: the launcher doesn't quit under it.
    #[must_use]
    pub fn is_installing(&self) -> bool {
        self.installing.load(Ordering::SeqCst)
    }

    /// The folder a staged release is unpacked in.
    #[must_use]
    pub fn staged_dir(&self) -> PathBuf {
        self.dir.join("staged")
    }

    /// The record of the staged release.
    #[must_use]
    pub fn staged_record(&self) -> PathBuf {
        self.dir.join("staged.json")
    }

    /// The record of the version whose install failed.
    #[must_use]
    pub fn failed_record(&self) -> PathBuf {
        self.dir.join("failed.json")
    }

    /// The staged update to install: newer than this launcher, for this platform, not one that failed before. A
    /// staged release that is no longer newer (installed since, by hand or by this launcher) is cleared away.
    #[must_use]
    pub fn pending(&self) -> Option<StagedUpdate> {
        let target = self.target?;
        self.inst.as_ref()?;
        let b = std::fs::read(self.staged_record()).ok()?;
        let mut st = match serde_json::from_slice::<StagedUpdate>(&b) {
            Ok(st) if st.platform == target.platform() => st,
            _ => {
                self.clear_staged();
                return None;
            }
        };
        if !release::newer(&st.version, &self.current).unwrap_or(false) {
            self.clear_staged();
            return None;
        }
        if self.failed_version() == st.version {
            return None;
        }
        st.root = self.staged_dir().join(release::archive_root(target.goos));
        let program = apply::join_slash(&st.root, release::program(target.goos));
        if !std::fs::symlink_metadata(program).is_ok_and(|m| m.is_file()) {
            self.clear_staged();
            return None;
        }
        Some(st)
    }

    fn clear_staged(&self) {
        let _ = std::fs::remove_file(self.staged_record());
        let _ = apply::remove_all(&self.staged_dir());
    }

    /// The version whose install failed, which isn't tried again ("" for none).
    #[must_use]
    pub fn failed_version(&self) -> String {
        #[derive(Deserialize)]
        struct Failed {
            #[serde(default)]
            version: String,
        }
        std::fs::read(self.failed_record()).ok().and_then(|b| serde_json::from_slice::<Failed>(&b).ok()).map(|f| f.version).unwrap_or_default()
    }

    /// Records that `v` couldn't be installed, so it isn't tried again.
    pub fn mark_failed(&self, v: &str, why: &str) {
        eprintln!("The update to {v} couldn't be installed, so {} stays: {why}", self.current);
        let mut record = std::collections::BTreeMap::new();
        record.insert("error", why);
        record.insert("version", v);
        if let Ok(b) = serde_json::to_vec(&record) {
            let _ = make_private_dir(&self.dir).and_then(|()| write_atomic(&self.failed_record(), &b));
        }
        self.clear_staged();
        self.set(|s| {
            STATE_FAILED.clone_into(&mut s.state);
            v.clone_into(&mut s.latest);
            why.clone_into(&mut s.error);
        });
    }

    fn set(&self, f: impl FnOnce(&mut UpdateInfo)) {
        let mut s = self.status.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        f(&mut s);
    }

    /// The update's state for the game's note (`GET /__launcher/update`).
    #[must_use]
    pub fn info(&self) -> UpdateInfo {
        let mut s = self.status.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
        s.version.clone_from(&self.current);
        s.run.clone_from(&self.run);
        s.self_update = self.inst.is_some();
        if !s.self_update {
            s.reason.clone_from(&self.reason);
        }
        if let Some(st) = self.pending() {
            STATE_READY.clone_into(&mut s.state);
            s.latest = st.version;
            s.error.clear();
        }
        s.release_url = if s.latest.is_empty() {
            format!("{RELEASES_PAGE}/latest")
        } else {
            format!("{RELEASES_PAGE}/tag/{LAUNCHER_TAG_PREFIX}{}", s.latest)
        };
        s
    }

    /// Checks at start and every few hours until `shutdown` completes; at once if it isn't enabled.
    pub async fn run_checks(&self, shutdown: impl Future<Output = ()>) {
        if !self.enabled {
            return;
        }
        tokio::pin!(shutdown);
        let mut wait = self.first_check_after;
        loop {
            tokio::select! {
                () = &mut shutdown => return,
                () = tokio::time::sleep(wait) => {}
            }
            tokio::select! {
                () = &mut shutdown => return,
                r = self.check() => {
                    if let Err(e) = r {
                        eprintln!("Update check: {e}");
                    }
                }
            }
            wait = self.check_every;
        }
    }

    /// Asks for the newest release and, when it is newer and this launcher can install it, fetches and stages it.
    ///
    /// # Errors
    /// When the manifest can't be fetched, isn't signed by a key or isn't one, or its archive can't be fetched, isn't
    /// the one it names, or doesn't unpack to a release. A release that isn't newer is no error.
    pub async fn check(&self) -> Result<(), UpdateError> {
        let (data, sig_url) = self.fetch_manifest().await?;
        if self.keys.is_empty() {
            // Nothing to check it with: only its version is read, to say a newer release is out
            let m = release::parse_manifest_with(&data, self.allow_loopback_http).map_err(|e| UpdateError::other(e.0))?;
            if release::newer(&m.version, &self.current).unwrap_or(false) {
                self.set(|s| {
                    STATE_AVAILABLE.clone_into(&mut s.state);
                    s.latest.clone_from(&m.version);
                });
                println!("LibreCorsa {} is out: {RELEASES_PAGE}", m.version);
            }
            return Ok(());
        }
        let sig = self.fetch_small(&sig_url, release::MAX_SIGNATURE_BYTES as u64).await.map_err(|e| e.context("the manifest's signature"))?;
        release::verify(&self.keys, &data, &sig).map_err(|e| {
            let kind = if e == release::VerifyError::BadSignature { UpdateErrorKind::BadSignature } else { UpdateErrorKind::Other };
            UpdateError::new(kind, e.to_string())
        })?;
        let m = release::parse_manifest_with(&data, self.allow_loopback_http).map_err(|e| UpdateError::other(e.0))?;
        if !release::newer(&m.version, &self.current).map_err(|e| UpdateError::other(e.0))? {
            // The newest is this one, or older (never installed: no downgrade)
            return Ok(());
        }
        let Some(target) = self.target.filter(|_| self.inst.is_some()) else {
            self.set(|s| {
                STATE_AVAILABLE.clone_into(&mut s.state);
                s.latest.clone_from(&m.version);
            });
            println!("LibreCorsa {} is out ({}): {RELEASES_PAGE}", m.version, self.reason);
            return Ok(());
        };
        if self.pending().is_some_and(|st| st.version == m.version) {
            return Ok(());
        }
        if self.failed_version() == m.version {
            self.set(|s| {
                STATE_FAILED.clone_into(&mut s.state);
                s.latest.clone_from(&m.version);
            });
            return Ok(());
        }
        let asset = m.platforms.get(&target.platform()).ok_or_else(|| UpdateError::other(format!("{} has no archive for {}", m.version, target.platform())))?;
        if !asset.url.starts_with(&self.download_prefix) {
            return Err(UpdateError::new(UpdateErrorKind::NotAllowed, format!("the archive's address {} isn't among the repository's releases", asset.url)));
        }
        println!("Downloading LibreCorsa {} ({} MB)", m.version, asset.size / MB);
        self.set(|s| {
            STATE_DOWNLOADING.clone_into(&mut s.state);
            s.latest.clone_from(&m.version);
            s.done = 0;
            s.total = asset.size;
            s.error.clear();
        });
        if let Err(e) = self.stage(&m.version, asset, target).await {
            self.set(|s| {
                STATE_NONE.clone_into(&mut s.state);
                s.done = 0;
                s.total = 0;
                s.error.clone_from(&e.message);
            });
            return Err(e.context(&format!("LibreCorsa {}", m.version)));
        }
        self.set(|s| {
            STATE_READY.clone_into(&mut s.state);
            s.done = 0;
            s.total = 0;
        });
        println!("LibreCorsa {} is ready: it is installed at the next start, or with Restart to update in the game", m.version);
        Ok(())
    }

    /// The newest launcher release's manifest, and where its signature is. The repository's latest release may be
    /// another app's: then the newest launcher release is looked up in the list of releases.
    async fn fetch_manifest(&self) -> Result<(Vec<u8>, String), UpdateError> {
        let base = self.manifest_url.strip_suffix(release::MANIFEST_NAME).unwrap_or(&self.manifest_url);
        match self.fetch_small(&self.manifest_url, release::MAX_MANIFEST_BYTES as u64).await {
            Ok(data) => return Ok((data, format!("{base}{}", release::SIGNATURE_NAME))),
            Err(e) if e.kind == UpdateErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        let tag = self.newest_launcher_tag().await?;
        let base = format!("{}{tag}/", self.download_prefix);
        let data = self.fetch_small(&format!("{base}{}", release::MANIFEST_NAME), release::MAX_MANIFEST_BYTES as u64).await?;
        Ok((data, format!("{base}{}", release::SIGNATURE_NAME)))
    }

    /// The newest published launcher release's tag, from GitHub's list of releases.
    async fn newest_launcher_tag(&self) -> Result<String, UpdateError> {
        #[derive(Deserialize)]
        struct Rel {
            #[serde(default)]
            tag_name: String,
            #[serde(default)]
            draft: bool,
            #[serde(default)]
            prerelease: bool,
        }
        let data = self.fetch_small(&self.api_url, MAX_API_BYTES).await.map_err(|e| e.context("the list of releases"))?;
        let list: Vec<Rel> = serde_json::from_slice(&data).map_err(|e| UpdateError::other(format!("the list of releases: {e}")))?;
        let mut best: Option<(release::Version, String)> = None;
        for r in list {
            if r.draft || r.prerelease || !is_launcher_tag(&r.tag_name) {
                continue;
            }
            let Ok(v) = release::parse_version(&r.tag_name[LAUNCHER_TAG_PREFIX.len()..]) else { continue };
            if best.as_ref().is_none_or(|(b, _)| release::compare(&v, b) == std::cmp::Ordering::Greater) {
                best = Some((v, r.tag_name));
            }
        }
        best.map(|(_, tag)| tag).ok_or_else(|| UpdateError::other("no launcher release is published yet"))
    }

    /// GETs `url`, following redirects to allowed addresses only; the answer may be of any status but a redirect.
    async fn open(&self, url: &str, head_timeout: Duration) -> Result<hyper::Response<hyper::body::Incoming>, UpdateError> {
        let mut url = url.to_owned();
        for _ in 0..=MAX_REDIRECTS {
            if !url_allowed(&url, self.allow_loopback_http) {
                return Err(UpdateError::new(UpdateErrorKind::NotAllowed, format!("{url}: only https")));
            }
            let res = net::get(&self.client, &url, &[("accept-encoding", "identity")], head_timeout).await.map_err(|e| UpdateError::other(format!("{url}: {e}")))?;
            if !matches!(res.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
                return Ok(res);
            }
            let next = res.headers().get(hyper::header::LOCATION).and_then(|v| v.to_str().ok()).and_then(|loc| resolve_location(&url, loc));
            url = next.ok_or_else(|| UpdateError::other(format!("{url}: a redirect without a place to go")))?;
        }
        Err(UpdateError::other(format!("{url}: too many redirects")))
    }

    /// Fetches a small file over HTTPS, at most `limit` bytes, within a minute.
    async fn fetch_small(&self, url: &str, limit: u64) -> Result<Vec<u8>, UpdateError> {
        if !url_allowed(url, self.allow_loopback_http) {
            return Err(UpdateError::new(UpdateErrorKind::NotAllowed, format!("{url}: only https")));
        }
        let fetch = async {
            let res = self.open(url, SMALL_FETCH_TIMEOUT).await?;
            match res.status().as_u16() {
                200 => {}
                404 => return Err(UpdateError::new(UpdateErrorKind::NotFound, format!("{url}: not found"))),
                s => return Err(UpdateError::other(format!("{url} answered {s}"))),
            }
            net::read_body(res.into_body(), limit).await.map_err(|e| match e {
                FetchError::TooLarge(_) => UpdateError::other(format!("{url}: larger than {limit} bytes")),
                e => UpdateError::other(format!("{url}: {e}")),
            })
        };
        tokio::time::timeout(SMALL_FETCH_TIMEOUT, fetch).await.unwrap_or_else(|_| Err(UpdateError::other(format!("{url}: no answer in time"))))
    }

    /// Downloads an archive into a new file in `dir`, checking its length and SHA-256 against the manifest's as it
    /// comes, and returns the file's path. A download that doesn't match is deleted before anything reads it.
    async fn fetch_verified(&self, asset: &release::Asset, dir: &Path) -> Result<PathBuf, UpdateError> {
        if !url_allowed(&asset.url, self.allow_loopback_http) {
            return Err(UpdateError::new(UpdateErrorKind::NotAllowed, format!("{}: only https downloads", asset.url)));
        }
        let want = hex_decode(&asset.sha256).filter(|w| w.len() == 32).ok_or_else(|| UpdateError::other("update: the pinned SHA-256 is not one"))?;
        let size = u64::try_from(asset.size).map_err(|_| UpdateError::other("update: the archive's size is out of bounds"))?;
        let res = self.open(&asset.url, SMALL_FETCH_TIMEOUT).await.map_err(|e| e.context("update"))?;
        if res.status() != hyper::StatusCode::OK {
            return Err(UpdateError::other(format!("update: {} answered {}", asset.url, res.status().as_u16())));
        }
        let offered = res.headers().get(hyper::header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok());
        if let Some(n) = offered.filter(|n| *n > 0 && *n != size) {
            return Err(UpdateError::new(UpdateErrorKind::SizeMismatch, format!("update: {n} bytes offered, {size} pinned")));
        }
        make_private_dir(dir)?;
        let name = dir.join(format!("update-{}.download", crate::random_hex(8)));
        let result = tokio::time::timeout(DOWNLOAD_TIMEOUT, self.download_into(res.into_body(), &name, size, &want))
            .await
            .unwrap_or_else(|_| Err(UpdateError::other("update: the download took too long")));
        if result.is_err() {
            let _ = tokio::fs::remove_file(&name).await;
        }
        result.map(|()| name)
    }

    async fn download_into(&self, mut body: hyper::body::Incoming, name: &Path, size: u64, want: &[u8]) -> Result<(), UpdateError> {
        let mut f = tokio::fs::OpenOptions::new().write(true).create_new(true).open(name).await?;
        let mut h = Sha256::new();
        let mut done: u64 = 0;
        while let Some(frame) = body.frame().await {
            let frame = frame.map_err(|e| UpdateError::other(format!("update: {}", net::error_chain(&e))))?;
            let Ok(data) = frame.into_data() else { continue };
            done += data.len() as u64;
            if done > size {
                return Err(UpdateError::new(UpdateErrorKind::SizeMismatch, format!("update: larger than the pinned {size} bytes")));
            }
            f.write_all(&data).await?;
            h.update(&data);
            let d = i64::try_from(done).unwrap_or(i64::MAX);
            self.set(|s| s.done = d);
        }
        if done != size {
            return Err(UpdateError::new(UpdateErrorKind::SizeMismatch, format!("update: {done} bytes received, {size} pinned")));
        }
        let got = h.finalize();
        if got.as_slice() != want {
            return Err(UpdateError::new(
                UpdateErrorKind::HashMismatch,
                format!("update: the download's SHA-256 is not the pinned one (got {})", release::sha256_hex(&got)),
            ));
        }
        f.flush().await?;
        f.sync_all().await?;
        Ok(())
    }

    /// Downloads and checks the archive, unpacks it, checks the launcher in it, and records it as staged.
    async fn stage(&self, v: &str, asset: &release::Asset, target: Target) -> Result<(), UpdateError> {
        make_private_dir(&self.dir)?;
        let downloads = self.dir.join("downloads");
        let _ = apply::remove_all(&downloads);
        let result = self.stage_from(v, asset, target, &downloads).await;
        let _ = apply::remove_all(&downloads);
        result
    }

    async fn stage_from(&self, v: &str, asset: &release::Asset, target: Target, downloads: &Path) -> Result<(), UpdateError> {
        let archive = self.fetch_verified(asset, downloads).await?;
        let partial = self.dir.join("staging.partial");
        let _ = apply::remove_all(&partial);
        let (p, limits, version_timeout, want) = (partial.clone(), self.limits, self.version_timeout, v.to_owned());
        let unpacked = tokio::task::spawn_blocking(move || -> Result<(), UpdateError> {
            let root = release::archive_root(target.goos);
            unpack_update(&archive, target.format, root, &p, limits).map_err(|e| match e {
                UnpackError::Unsafe(_) => UpdateError::new(UpdateErrorKind::UnsafeArchive, e.to_string()),
                UnpackError::Other(m) => UpdateError::other(m),
            })?;
            let _ = std::fs::remove_file(&archive);
            check_staged(&p.join(root), target.goos, &want, version_timeout).map_err(UpdateError::other)
        })
        .await
        .unwrap_or_else(|e| Err(UpdateError::other(e.to_string())));
        if let Err(e) = unpacked {
            let _ = apply::remove_all(&partial);
            return Err(e);
        }
        self.clear_staged();
        if let Err(e) = std::fs::rename(&partial, self.staged_dir()) {
            let _ = apply::remove_all(&partial);
            return Err(e.into());
        }
        let record = StagedUpdate { version: v.to_owned(), platform: target.platform(), sha256: asset.sha256.clone(), root: PathBuf::new() };
        let b = serde_json::to_vec(&record).map_err(|e| UpdateError::other(e.to_string()))?;
        write_atomic(&self.staged_record(), &b)?;
        Ok(())
    }

    /// Removes what an earlier update left beside the release: at once, or five minutes after a start that an update
    /// made (the launcher that made it may still need the old version, to put it back).
    pub fn cleanup_after_start(&self, started_by_update: bool) {
        let Some(inst) = self.inst.clone() else { return };
        if !started_by_update {
            inst.cleanup();
            return;
        }
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(5 * 60));
            inst.cleanup();
        });
    }

    /// Asks the launcher to put the staged update in place now ("Restart to update"). Asked twice before it is
    /// handled, it is one request.
    pub fn request_restart(&self) {
        self.restart.notify_one();
    }

    /// Completes when the game asked for "Restart to update".
    pub async fn restart_requested(&self) {
        self.restart.notified().await;
    }

    /// Puts a staged update in place and starts the new launcher with the handoff (`from` set to this version).
    /// `Ok`: the new launcher answers at `origin`, and this one should exit. Otherwise everything is as it was, and
    /// the update is marked failed.
    ///
    /// # Errors
    /// What failed: the move, the start or the answer, and whether the old version couldn't be put back.
    pub async fn install(&self, st: &StagedUpdate, mut h: Handoff, origin: &str) -> Result<(), String> {
        struct Installing<'a>(&'a AtomicBool);
        impl Drop for Installing<'_> {
            fn drop(&mut self) {
                self.0.store(false, Ordering::SeqCst);
            }
        }
        let Some(inst) = self.inst.clone() else { return Err("this launcher can't update itself".to_owned()) };
        self.installing.store(true, Ordering::SeqCst);
        let _guard = Installing(&self.installing);
        println!("Installing LibreCorsa {}", st.version);
        let staged = st.root.clone();
        let swap_inst = inst.clone();
        let applied = match tokio::task::spawn_blocking(move || swap_inst.swap(&staged)).await.unwrap_or_else(|e| Err(e.to_string())) {
            Ok(a) => a,
            Err(e) => {
                self.mark_failed(&st.version, &e);
                return Err(e);
            }
        };
        h.from.clone_from(&self.current);
        let result = start_and_wait(&self.client, &inst.program, &self.args, &h, origin, &st.version, self.health_timeout).await;
        if let Err(mut err) = result {
            if let Err(u) = applied.undo() {
                err = format!("{err}\nand the old version couldn't be put back: {u}");
            }
            self.mark_failed(&st.version, &err);
            return Err(err);
        }
        applied.finish();
        self.clear_staged();
        let _ = std::fs::remove_file(self.failed_record());
        println!("LibreCorsa {} is installed and running", st.version);
        Ok(())
    }

    /// Installs the staged update and hands the game's window over to the new launcher, once this one's server has
    /// stopped. If the update can't be installed, this version is started again with the same window.
    ///
    /// # Errors
    /// The message to show the player (Go's `failStart`, exit code 1) when not even this version starts again.
    pub async fn restart_for_update(&self, mut h: Handoff, origin: &str) -> Result<(), String> {
        if let Some(st) = self.pending() {
            if self.install(&st, h.clone(), origin).await.is_ok() {
                return Ok(());
            }
        }
        h.from.clear();
        let result = match std::env::current_exe() {
            Ok(exe) => start_and_wait(&self.client, &exe, &self.args, &h, origin, &self.current, self.health_timeout).await,
            Err(e) => Err(e.to_string()),
        };
        result.map_err(|e| format!("LibreCorsa couldn't start again after the update ({e}). Start it again."))
    }
}

/// Starts the launcher `program` with the handoff and waits for it to answer at `origin` with version `want`; one that
/// doesn't is ended.
async fn start_and_wait(client: &HttpClient, program: &Path, args: &[String], h: &Handoff, origin: &str, want: &str, timeout: Duration) -> Result<(), String> {
    let mut l = apply::start_launcher(program, args, h).map_err(|e| e.to_string())?;
    match apply::wait_answer(client, origin, want, &mut l, timeout).await {
        Ok(()) => Ok(()),
        Err(e) => {
            l.stop();
            Err(e)
        }
    }
}

/// Whether `tag` may be a launcher release's (Go's `^launcher-v[0-9A-Za-z.-]{1,40}$`: it goes into an address).
fn is_launcher_tag(tag: &str) -> bool {
    tag.strip_prefix(LAUNCHER_TAG_PREFIX)
        .is_some_and(|v| (1..=40).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-'))
}

fn hex_decode(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| s.get(i..i + 2).and_then(|b| u8::from_str_radix(b, 16).ok())).collect()
}

/// Creates `dir` and the folders above it, readable by this user only on Unix.
fn make_private_dir(dir: &Path) -> io::Result<()> {
    let mut b = std::fs::DirBuilder::new();
    b.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
    b.create(dir)
}

/// Writes `path` whole or not at all: a temporary file beside it, then a rename.
fn write_atomic(path: &Path, data: &[u8]) -> io::Result<()> {
    let tmp = PathBuf::from(format!("{}.partial", path.display()));
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
    let write = || -> io::Result<()> {
        let mut f = o.open(&tmp)?;
        io::Write::write_all(&mut f, data)?;
        f.sync_all()
    };
    if let Err(e) = write() {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    std::fs::rename(&tmp, path)
}

/// Makes sure an unpacked release is one: the launcher where a release has it, a regular file (executable outside
/// Windows), the game beside it, and, for this system's release, a launcher that runs and says the version the
/// manifest does. It runs with no shell, its argument `--version` alone, in `root`, without the handoff.
///
/// # Errors
/// What is wrong, as the game's note says it.
pub fn check_staged(root: &Path, goos: &str, want: &str, timeout: Duration) -> Result<(), String> {
    let program = apply::join_slash(root, release::program(goos));
    let meta = std::fs::symlink_metadata(&program).ok().filter(std::fs::Metadata::is_file);
    let Some(meta) = meta else { return Err("the update holds no launcher".to_owned()) };
    #[cfg(unix)]
    if goos != "windows" && std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o100 == 0 {
        return Err("the update holds no launcher".to_owned());
    }
    #[cfg(not(unix))]
    let _ = meta;
    if !crate::paths::is_export(&apply::join_slash(root, release::resources(goos)).join("game")) {
        return Err("the update holds no game".to_owned());
    }
    if goos != release::host_goos() {
        return Ok(());
    }
    let out = run_with_timeout(&program, root, timeout).map_err(|e| format!("the update's launcher doesn't run: {e}"))?;
    let got = out.trim();
    if got != format!("LibreCorsa launcher {want}") {
        return Err(format!("the update's launcher says {got:?}, the manifest {want}"));
    }
    Ok(())
}

/// Runs `program --version` in `dir` and returns what it printed, killing it after `timeout`.
fn run_with_timeout(program: &Path, dir: &Path, timeout: Duration) -> Result<String, String> {
    let mut child = std::process::Command::new(program)
        .arg("--version")
        .current_dir(dir)
        .env_remove(HANDOFF_ENV)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut stdout = child.stdout.take().ok_or("no output")?;
    let reader = std::thread::spawn(move || {
        let mut s = Vec::new();
        let _ = stdout.by_ref().take(64 << 10).read_to_end(&mut s);
        s
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("no answer within {}s", timeout.as_secs()));
            }
            Err(e) => return Err(e.to_string()),
        }
    };
    let out = reader.join().unwrap_or_default();
    if !status.success() {
        return Err(status.to_string());
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_production_key_is_the_one_built_in() {
        let keys = release::parse_public_keys(PRODUCTION_KEYS).unwrap();
        assert_eq!(keys.len(), 1);
        assert_eq!(release::format_public_key(&keys[0]), "kxSYI2guN1nk9zVaMMwR878r71SRWF5qxAdKqydcSDE=");
        assert_eq!(keys[0].0.len(), 32);
    }

    #[test]
    fn addresses_allowed() {
        assert!(url_allowed("https://github.com/x", false));
        assert!(!url_allowed("http://github.com/x", false));
        assert!(!url_allowed("http://127.0.0.1:8080/x", false));
        assert!(url_allowed("http://127.0.0.1:8080/x", true));
        assert!(url_allowed("http://localhost:1/x", true));
        assert!(url_allowed("http://[::1]:1/x", true));
        assert!(!url_allowed("http://127.0.0.1.example.org/x", true));
        assert!(!url_allowed("http://127.0.0.1@example.org/x", true));
        assert!(!url_allowed("ftp://127.0.0.1/x", true));
        assert!(!url_allowed("HTTPS://github.com/x", false));
    }

    #[test]
    fn redirect_targets() {
        let base = "https://github.com/o/r/releases/latest/download/launcher-latest.json";
        assert_eq!(resolve_location(base, "https://objects.example/a?b=c").as_deref(), Some("https://objects.example/a?b=c"));
        assert_eq!(resolve_location(base, "//cdn.example/a").as_deref(), Some("https://cdn.example/a"));
        assert_eq!(resolve_location(base, "/o/r/releases/download/x").as_deref(), Some("https://github.com/o/r/releases/download/x"));
        assert_eq!(resolve_location(base, "other.json").as_deref(), Some("https://github.com/o/r/releases/latest/download/other.json"));
    }

    #[test]
    fn launcher_tags() {
        assert!(is_launcher_tag("launcher-v0.3.0"));
        assert!(is_launcher_tag("launcher-v0.4.0-beta.1"));
        assert!(!is_launcher_tag("launcher-v../../x"));
        assert!(!is_launcher_tag("launcher-v"));
        assert!(!is_launcher_tag(&format!("launcher-v{}", "1".repeat(41))));
        assert!(!is_launcher_tag("desktop-v9.0.0"));
    }

    #[test]
    fn info_json_shape() {
        let info = UpdateInfo {
            version: "0.2.0".into(),
            run: "r".into(),
            state: STATE_NONE.into(),
            release_url: format!("{RELEASES_PAGE}/latest"),
            ..UpdateInfo::default()
        };
        assert_eq!(
            serde_json::to_string(&info).unwrap(),
            r#"{"version":"0.2.0","run":"r","state":"none","selfUpdate":false,"releaseUrl":"https://github.com/librecorsa/librecorsa/releases/latest"}"#
        );
        let full = UpdateInfo { latest: "0.3.0".into(), reason: "no-key".into(), done: 1, total: 2, error: "e".into(), self_update: true, ..info };
        assert_eq!(
            serde_json::to_string(&full).unwrap(),
            r#"{"version":"0.2.0","run":"r","state":"none","latest":"0.3.0","selfUpdate":true,"reason":"no-key","done":1,"total":2,"error":"e","releaseUrl":"https://github.com/librecorsa/librecorsa/releases/latest"}"#
        );
    }

    #[test]
    fn new_updater_only_where_it_can() {
        let key = release::format_public_key(&release::public_key_of(&ed25519_dalek::SigningKey::from_bytes(&[7; 32])));
        let base = |version: &str| UpdaterConfig {
            goos: "linux".into(),
            goarch: "amd64".into(),
            keys: key.clone(),
            ..UpdaterConfig::new(version, PathBuf::from("/nowhere/librecorsa"), std::env::temp_dir().join("lc-update-none"), Vec::new())
        };
        let cases = [
            ("a dev build", base("dev"), false, apply::REASON_DEV),
            ("a clone", UpdaterConfig { clone: true, ..base("0.2.0") }, false, apply::REASON_DEV),
            ("--no-update", UpdaterConfig { off: true, ..base("0.2.0") }, false, apply::REASON_OFF),
            ("another system", UpdaterConfig { goos: "plan9".into(), goarch: "386".into(), ..base("0.2.0") }, false, apply::REASON_UNSUPPORTED),
            ("no key", UpdaterConfig { keys: String::new(), ..base("0.2.0") }, true, apply::REASON_NO_KEY),
            ("a bad key", UpdaterConfig { keys: "AAAA".into(), ..base("0.2.0") }, true, apply::REASON_NO_KEY),
            ("not a release", base("0.2.0"), true, apply::REASON_LAYOUT),
        ];
        for (name, c, enabled, reason) in cases {
            let u = Updater::new(c).unwrap();
            assert_eq!((u.enabled(), u.reason()), (enabled, reason), "{name}");
            assert!(u.installation().is_none() && u.pending().is_none(), "{name}");
            assert!(!u.info().self_update, "{name}");
        }
    }

    #[test]
    fn hex() {
        assert_eq!(hex_decode("00ff10"), Some(vec![0, 255, 16]));
        assert_eq!(hex_decode("0"), None);
        assert_eq!(hex_decode("zz"), None);
    }
}
