//! The self-update against a release served by the test on loopback (plain http, which only a test's
//! `allow_loopback_http` lets through): its manifest signed with a throwaway key, and an archive for a system other
//! than this one, so the staged launcher is checked for its layout without being run. Putting a release in place is
//! tested on fake installations in temporary folders, the new launcher being this test binary run as one
//! (`fake_launcher_entry`).

mod common;

use std::collections::BTreeMap;
use std::io::{Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::extract::State;
use axum::http::{StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use common::TempDir;
use ed25519_dalek::SigningKey;
use lc_desktop::update::apply::{self, Installation};
use lc_desktop::update::release::{self, Asset, Manifest};
use lc_desktop::update::{
    self, Handoff, STATE_AVAILABLE, STATE_FAILED, STATE_NONE, STATE_READY, StagedUpdate, UnpackError, UnpackLimits, UpdateErrorKind, Updater, UpdaterConfig,
};
use sha2::{Digest as _, Sha256};
use tokio::sync::oneshot;

// ---------------------------------------------------------------------------------------------------------------------
// A release server

#[derive(Clone)]
enum Served {
    Body(Vec<u8>),
    /// Sent in chunks, without a length
    Streamed(Vec<u8>),
    Redirect(String),
}

#[derive(Default)]
struct Files {
    files: BTreeMap<String, Served>,
    asked: BTreeMap<String, usize>,
}

/// Serves a release's files by path, and counts what was asked for.
struct ReleaseServer {
    url: String,
    state: Arc<Mutex<Files>>,
    _stop: oneshot::Sender<()>,
}

async fn serve_file(State(state): State<Arc<Mutex<Files>>>, uri: Uri) -> Response {
    let path = uri.path().to_owned();
    let served = {
        let mut s = state.lock().unwrap();
        *s.asked.entry(path.clone()).or_default() += 1;
        s.files.get(&path).cloned()
    };
    match served {
        Some(Served::Body(b)) => b.into_response(),
        Some(Served::Streamed(b)) => {
            let half = b.len() / 2;
            let chunks = vec![Ok::<_, std::io::Error>(b[..half].to_vec()), Ok(b[half..].to_vec())];
            Body::from_stream(futures_util::stream::iter(chunks)).into_response()
        }
        Some(Served::Redirect(to)) => (StatusCode::FOUND, [(header::LOCATION, to)], Body::empty()).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

impl ReleaseServer {
    async fn start() -> Self {
        let state = Arc::new(Mutex::new(Files::default()));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let app = axum::Router::new().fallback(serve_file).with_state(Arc::clone(&state));
        let (tx, rx) = oneshot::channel::<()>();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    let _ = rx.await;
                })
                .await;
        });
        Self { url, state, _stop: tx }
    }

    fn put(&self, path: &str, b: Vec<u8>) {
        self.state.lock().unwrap().files.insert(path.to_owned(), Served::Body(b));
    }

    fn stream(&self, path: &str, b: Vec<u8>) {
        self.state.lock().unwrap().files.insert(path.to_owned(), Served::Streamed(b));
    }

    fn redirect(&self, path: &str, to: &str) {
        self.state.lock().unwrap().files.insert(path.to_owned(), Served::Redirect(to.to_owned()));
    }

    fn get(&self, path: &str) -> Vec<u8> {
        match self.state.lock().unwrap().files.get(path) {
            Some(Served::Body(b)) => b.clone(),
            _ => panic!("{path} isn't served"),
        }
    }

    fn remove(&self, path: &str) {
        self.state.lock().unwrap().files.remove(path);
    }

    fn times(&self, path: &str) -> usize {
        self.state.lock().unwrap().asked.get(path).copied().unwrap_or(0)
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Archives, written by hand so a hostile name reaches the reader byte for byte

#[derive(Clone, Default)]
struct Entry {
    name: String,
    content: String,
    mode: u32,
    dir: bool,
    link: String,
    hard: bool,
}

fn file(name: &str, content: &str) -> Entry {
    Entry { name: name.into(), content: content.into(), ..Entry::default() }
}

fn exe(name: &str, content: &str) -> Entry {
    Entry { mode: 0o755, ..file(name, content) }
}

fn dir(name: &str) -> Entry {
    Entry { name: name.into(), dir: true, ..Entry::default() }
}

fn symlink(name: &str, to: &str) -> Entry {
    Entry { name: name.into(), link: to.into(), ..Entry::default() }
}

fn tar_gz(entries: &[Entry]) -> Vec<u8> {
    let mut b = tar::Builder::new(Vec::new());
    for e in entries {
        let mut h = tar::Header::new_ustar();
        let name = e.name.as_bytes();
        assert!(name.len() < 100, "test names fit the header");
        h.as_old_mut().name[..name.len()].copy_from_slice(name);
        h.set_mode(if e.mode == 0 { 0o644 } else { e.mode });
        h.set_mtime(0);
        let (kind, data): (tar::EntryType, &[u8]) = if e.dir {
            (tar::EntryType::Directory, b"")
        } else if !e.link.is_empty() {
            let link = e.link.as_bytes();
            h.as_old_mut().linkname[..link.len()].copy_from_slice(link);
            (if e.hard { tar::EntryType::Link } else { tar::EntryType::Symlink }, b"")
        } else {
            (tar::EntryType::Regular, e.content.as_bytes())
        };
        h.set_entry_type(kind);
        h.set_size(data.len() as u64);
        h.set_cksum();
        b.append(&h, data).unwrap();
    }
    let raw = b.into_inner().unwrap();
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    gz.write_all(&raw).unwrap();
    gz.finish().unwrap()
}

/// A stored (uncompressed) zip made on Unix: each entry's name as given, its type and mode in the external
/// attributes.
fn zip_of(entries: &[Entry]) -> Vec<u8> {
    let (mut out, mut central) = (Vec::new(), Vec::new());
    let mut count = 0u16;
    for e in entries {
        let (mode, data) = if e.dir {
            (0o040_000 | 0o755, Vec::new())
        } else if !e.link.is_empty() {
            (0o120_000 | 0o777, e.link.clone().into_bytes())
        } else {
            (0o100_000 | if e.mode == 0 { 0o644 } else { e.mode }, e.content.clone().into_bytes())
        };
        let crc = crc32fast::hash(&data);
        let (name, size) = (e.name.as_bytes(), u32::try_from(data.len()).unwrap());
        let offset = u32::try_from(out.len()).unwrap();
        let name_len = u16::try_from(name.len()).unwrap();
        let common = |v: &mut Vec<u8>| {
            v.extend_from_slice(&20u16.to_le_bytes()); // version needed
            v.extend_from_slice(&0u16.to_le_bytes()); // flags
            v.extend_from_slice(&0u16.to_le_bytes()); // stored
            v.extend_from_slice(&0u32.to_le_bytes()); // time and date
            v.extend_from_slice(&crc.to_le_bytes());
            v.extend_from_slice(&size.to_le_bytes());
            v.extend_from_slice(&size.to_le_bytes());
            v.extend_from_slice(&name_len.to_le_bytes());
            v.extend_from_slice(&0u16.to_le_bytes()); // extra
        };
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        common(&mut out);
        out.extend_from_slice(name);
        out.extend_from_slice(&data);
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&((3u16 << 8) | 20).to_le_bytes()); // made by: Unix
        common(&mut central);
        central.extend_from_slice(&0u16.to_le_bytes()); // comment
        central.extend_from_slice(&0u16.to_le_bytes()); // disk
        central.extend_from_slice(&0u16.to_le_bytes()); // internal attributes
        central.extend_from_slice(&(mode << 16).to_le_bytes());
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name);
        count += 1;
    }
    let (cd_offset, cd_size) = (u32::try_from(out.len()).unwrap(), u32::try_from(central.len()).unwrap());
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&[0, 0, 0, 0]);
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

/// The names an archive's reader sees, to prove a hostile name wasn't changed on the way.
fn names_in(data: &[u8], format: &str) -> Vec<Vec<u8>> {
    if format == "zip" {
        let Ok(mut z) = zip::ZipArchive::new(std::io::Cursor::new(data)) else { return Vec::new() };
        (0..z.len()).filter_map(|i| z.by_index(i).ok().map(|f| f.name_raw().to_vec())).collect()
    } else {
        let mut a = tar::Archive::new(flate2::read::GzDecoder::new(data));
        a.entries().unwrap().map(|e| e.unwrap().path_bytes().into_owned()).collect()
    }
}

fn sha(b: &[u8]) -> String {
    release::sha256_hex(&Sha256::digest(b))
}

fn write(p: &Path, body: &[u8]) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, body).unwrap();
}

fn read_string(p: &Path) -> String {
    std::fs::read_to_string(p).unwrap_or_else(|e| format!("({e})"))
}

#[cfg(unix)]
fn chmod(p: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt as _;
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(mode)).unwrap();
}

#[cfg(not(unix))]
fn chmod(_: &Path, _: u32) {}

fn signing_key() -> SigningKey {
    let mut seed = [0u8; 32];
    getrandom::fill(&mut seed).unwrap();
    SigningKey::from_bytes(&seed)
}

// ---------------------------------------------------------------------------------------------------------------------
// A launcher that updates from the test's server

/// The system the staged release is for: never this one, so its launcher isn't run (a macOS app on Linux, a Linux
/// folder elsewhere).
fn stage_target() -> release::Target {
    if release::host_goos() == "linux" { release::find_target("darwin", "arm64").unwrap() } else { release::find_target("linux", "amd64").unwrap() }
}

/// A release of version `v` for `target`: its launcher a file saying `v` (executable), the game beside it.
fn release_archive(target: release::Target, v: &str) -> Vec<u8> {
    let root = release::archive_root(target.goos);
    let res = if target.goos == "darwin" { format!("{root}/Contents/Resources") } else { root.to_owned() };
    let entries = [
        exe(&format!("{root}/{}", release::program(target.goos)), &format!("LibreCorsa launcher {v}\n")),
        file(&format!("{res}/game/index.html"), &format!("<h1>{v}</h1>")),
        file(&format!("{res}/converter/converter.json"), "{}"),
    ];
    if target.format == "zip" { zip_of(&entries) } else { tar_gz(&entries) }
}

/// An installed release for `goos` in `base`, with `what` in its launcher and game; returns the launcher's path.
fn install_release(base: &Path, goos: &str, what: &str) -> PathBuf {
    let root = base.join(release::archive_root(goos));
    let program = apply_join(&root, release::program(goos));
    write(&program, what.as_bytes());
    chmod(&program, 0o755);
    write(&apply_join(&root, release::resources(goos)).join("game/index.html"), what.as_bytes());
    write(&apply_join(&root, release::resources(goos)).join("converter/converter.json"), what.as_bytes());
    program
}

fn apply_join(base: &Path, rel: &str) -> PathBuf {
    rel.split('/').filter(|s| *s != ".").fold(base.to_path_buf(), |p, s| p.join(s))
}

struct Fixture {
    rs: ReleaseServer,
    key: SigningKey,
    base: TempDir,
    target: release::Target,
    u: Updater,
}

fn config(rs: &ReleaseServer, key: &SigningKey, base: &Path, target: release::Target, current: &str, exe: PathBuf) -> UpdaterConfig {
    UpdaterConfig {
        goos: target.goos.into(),
        goarch: target.goarch.into(),
        keys: release::format_public_key(&release::public_key_of(key)),
        manifest_url: format!("{}/latest/download/{}", rs.url, release::MANIFEST_NAME),
        api_url: format!("{}/api/releases", rs.url),
        download_prefix: format!("{}/download/", rs.url),
        allow_loopback_http: true,
        health_timeout: Duration::from_secs(20),
        ..UpdaterConfig::new(current, exe, base.join("config").join("update"), Vec::new())
    }
}

impl Fixture {
    /// A launcher of version `current`, installed in `base`, that updates from a test server.
    async fn new(current: &str) -> Self {
        let f = Self::with(current, stage_target(), |c| c).await;
        assert!(f.u.installation().is_some(), "the fake installation wasn't found: {}", f.u.reason());
        f
    }

    async fn with(current: &str, target: release::Target, edit: impl FnOnce(UpdaterConfig) -> UpdaterConfig) -> Self {
        let rs = ReleaseServer::start().await;
        let key = signing_key();
        let base = TempDir::new("update");
        let exe = install_release(&base.0, target.goos, "old");
        let u = Updater::new(edit(config(&rs, &key, &base.0, target, current, exe))).unwrap();
        Self { rs, key, base, target, u }
    }

    fn archive_path(&self, v: &str) -> String {
        format!("/download/launcher-v{v}/{}", self.target.archive_name(v))
    }

    /// Serves a release of version `v` as the latest, with `archive` as its archive (None: a good one), and the
    /// manifest changed by `edit` before it is signed (by `key`, or the fixture's).
    fn publish(&self, v: &str, archive: Option<Vec<u8>>, edit: impl FnOnce(&mut Manifest), key: Option<&SigningKey>) {
        let archive = archive.unwrap_or_else(|| release_archive(self.target, v));
        let path = self.archive_path(v);
        let asset = Asset { url: format!("{}{path}", self.rs.url), size: i64::try_from(archive.len()).unwrap(), sha256: sha(&archive) };
        self.rs.put(&path, archive);
        let mut m = Manifest { app: release::APP.into(), format: release::FORMAT, version: v.into(), ..Manifest::default() };
        m.platforms.insert(self.target.platform(), asset);
        edit(&mut m);
        let data = m.encode().unwrap();
        let sig = release::sign(key.unwrap_or(&self.key), &data);
        self.rs.put(&format!("/latest/download/{}", release::MANIFEST_NAME), data);
        self.rs.put(&format!("/latest/download/{}", release::SIGNATURE_NAME), sig);
    }

    fn archive_asked(&self, v: &str) -> usize {
        self.rs.times(&self.archive_path(v))
    }

    fn update_dir(&self) -> PathBuf {
        self.base.0.join("config").join("update")
    }

    fn assert_nothing_staged(&self, what: &str) {
        assert!(self.u.pending().is_none(), "{what}: pending");
        for left in ["staged", "staged.json", "staging.partial", "downloads"] {
            assert!(!self.update_dir().join(left).exists(), "{what}: {left} is there");
        }
    }
}

fn edit_asset(m: &mut Manifest, f: impl FnOnce(&mut Asset)) {
    f(m.platforms.values_mut().next().unwrap());
}

// ---------------------------------------------------------------------------------------------------------------------
// Checking, downloading and staging

#[tokio::test]
async fn stages_a_signed_newer_release() {
    let f = Fixture::new("0.2.0").await;
    f.publish("0.3.0", None, |_| {}, None);
    f.u.check().await.unwrap();
    let st = f.u.pending().expect("staged");
    assert_eq!(st.version, "0.3.0");
    let game = apply_join(&st.root, release::resources(f.target.goos)).join("game/index.html");
    assert_eq!(read_string(&game), "<h1>0.3.0</h1>");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let program = std::fs::metadata(apply_join(&st.root, release::program(f.target.goos))).unwrap();
        let page = std::fs::metadata(&game).unwrap();
        assert!(program.permissions().mode() & 0o111 != 0 && page.permissions().mode() & 0o111 == 0);
    }
    let info = f.u.info();
    assert_eq!((info.state.as_str(), info.latest.as_str(), info.self_update), (STATE_READY, "0.3.0", true), "{info:?}");
    assert!(info.release_url.ends_with("/tag/launcher-v0.3.0"), "{info:?}");
    let json: serde_json::Value = serde_json::to_value(&info).unwrap();
    assert_eq!(json["state"], "ready");
    assert_eq!(json["selfUpdate"], true);
    assert_eq!(json["run"].as_str().unwrap().len(), 16);
    assert!(json.get("reason").is_none() && json.get("done").is_none());
    // The record is Go's
    let record: serde_json::Value = serde_json::from_slice(&std::fs::read(f.update_dir().join("staged.json")).unwrap()).unwrap();
    assert_eq!(record, serde_json::json!({"version": "0.3.0", "platform": f.target.platform(), "sha256": sha(&f.rs.get(&f.archive_path("0.3.0")))}));
    // Asked again, the same release isn't fetched again
    f.u.check().await.unwrap();
    assert_eq!(f.archive_asked("0.3.0"), 1);
    for left in ["downloads", "staging.partial"] {
        assert!(!f.update_dir().join(left).exists(), "{left} left behind");
    }
}

#[tokio::test]
async fn follows_redirects_to_the_files() {
    let f = Fixture::new("0.2.0").await;
    f.publish("0.3.0", None, |_| {}, None);
    // GitHub answers latest/download/… and an archive's address with a redirect to where the file is
    for name in [release::MANIFEST_NAME, release::SIGNATURE_NAME] {
        let real = f.rs.get(&format!("/latest/download/{name}"));
        f.rs.put(&format!("/files/{name}"), real);
        f.rs.redirect(&format!("/latest/download/{name}"), &format!("/files/{name}"));
    }
    let archive = f.rs.get(&f.archive_path("0.3.0"));
    f.rs.put("/objects/archive", archive);
    f.rs.redirect(&f.archive_path("0.3.0"), &format!("{}/objects/archive", f.rs.url));
    f.u.check().await.unwrap();
    assert_eq!(f.u.pending().map(|s| s.version).as_deref(), Some("0.3.0"));
    // Never to anything but https (here: loopback http), and not forever
    f.rs.redirect(&format!("/latest/download/{}", release::MANIFEST_NAME), "http://example.org/launcher-latest.json");
    let e = f.u.check().await.unwrap_err();
    assert_eq!(e.kind, UpdateErrorKind::NotAllowed, "{e}");
    f.rs.redirect(&format!("/latest/download/{}", release::MANIFEST_NAME), &format!("/latest/download/{}", release::MANIFEST_NAME));
    assert!(f.u.check().await.unwrap_err().message.contains("too many redirects"));
}

#[tokio::test]
async fn refuses_a_bad_signature() {
    let f = Fixture::new("0.2.0").await;
    let manifest = format!("/latest/download/{}", release::MANIFEST_NAME);
    let signature = format!("/latest/download/{}", release::SIGNATURE_NAME);
    // Signed by another key
    f.publish("0.3.0", None, |_| {}, Some(&signing_key()));
    assert_eq!(f.u.check().await.unwrap_err().kind, UpdateErrorKind::BadSignature);
    // A manifest changed after it was signed, by one byte
    f.publish("0.3.0", None, |_| {}, None);
    let mut data = f.rs.get(&manifest);
    let at = data.windows(5).position(|w| w == b"0.3.0").unwrap();
    data[at + 4] = b'1';
    f.rs.put(&manifest, data);
    assert_eq!(f.u.check().await.unwrap_err().kind, UpdateErrorKind::BadSignature);
    // A signature that is none: the right length, the wrong bytes
    f.publish("0.3.0", None, |_| {}, None);
    let mut sig = f.rs.get(&signature);
    sig[3] = if sig[3] == b'A' { b'B' } else { b'A' };
    f.rs.put(&signature, sig);
    assert_eq!(f.u.check().await.unwrap_err().kind, UpdateErrorKind::BadSignature);
    // No signature at all
    f.rs.remove(&signature);
    assert!(f.u.check().await.is_err());
    assert_eq!(f.archive_asked("0.3.0"), 0);
    f.assert_nothing_staged("unsigned");
    assert_eq!(f.u.info().state, STATE_NONE);
}

#[tokio::test]
async fn checks_the_signature_before_reading_the_manifest() {
    let f = Fixture::new("0.2.0").await;
    // Not JSON at all, signed by another key: the signature is what is refused
    f.rs.put(&format!("/latest/download/{}", release::MANIFEST_NAME), b"{".to_vec());
    f.rs.put(&format!("/latest/download/{}", release::SIGNATURE_NAME), release::sign(&signing_key(), b"{"));
    assert_eq!(f.u.check().await.unwrap_err().kind, UpdateErrorKind::BadSignature);
}

#[tokio::test]
async fn refuses_a_downgrade_or_the_same_version() {
    let f = Fixture::new("0.2.0").await;
    for v in ["0.2.0", "0.1.9", "0.2.0-rc.1"] {
        f.publish(v, None, |_| {}, None);
        f.u.check().await.unwrap_or_else(|e| panic!("{v}: {e}"));
        assert_eq!(f.archive_asked(v), 0, "{v} was fetched");
        f.assert_nothing_staged(v);
        assert_eq!(f.u.info().state, STATE_NONE, "{v}");
    }
    // A release staged earlier that isn't newer any more (installed since) is cleared, not installed
    let staged_program = apply_join(&f.u.staged_dir().join(release::archive_root(f.target.goos)), release::program(f.target.goos));
    write(&staged_program, b"x");
    let record = StagedUpdate { version: "0.1.0".into(), platform: f.target.platform(), ..StagedUpdate::default() };
    write(&f.u.staged_record(), &serde_json::to_vec(&record).unwrap());
    assert!(f.u.pending().is_none());
    assert!(!f.u.staged_dir().exists(), "the older staged release is still there");
}

#[tokio::test]
async fn refuses_size_or_hash_mismatch_before_unpacking() {
    let f = Fixture::new("0.2.0").await;
    let good = release_archive(f.target, "0.3.0");
    let other_sha = sha(b"something else");
    type Edit = Box<dyn Fn(&mut Asset)>;
    let cases: [(&str, Edit, UpdateErrorKind); 3] = [
        ("a smaller size", Box::new(|a| a.size -= 1), UpdateErrorKind::SizeMismatch),
        ("a larger size", Box::new(|a| a.size += 1), UpdateErrorKind::SizeMismatch),
        ("another SHA-256", Box::new(move |a| a.sha256.clone_from(&other_sha)), UpdateErrorKind::HashMismatch),
    ];
    for (name, edit, kind) in cases {
        f.publish("0.3.0", Some(good.clone()), |m| edit_asset(m, |a| edit(a)), None);
        let e = f.u.check().await.unwrap_err();
        assert_eq!(e.kind, kind, "{name}: {e}");
        f.assert_nothing_staged(name);
        let info = f.u.info();
        assert!(info.state == STATE_NONE && !info.error.is_empty(), "{name}: {info:?}");
    }
    // Bytes other than the manifest's, at its size
    f.publish("0.3.0", Some(good.clone()), |_| {}, None);
    f.rs.put(&f.archive_path("0.3.0"), vec![b'x'; good.len()]);
    assert_eq!(f.u.check().await.unwrap_err().kind, UpdateErrorKind::HashMismatch);
    f.assert_nothing_staged("other bytes");
    // Sent without a length, longer or shorter than the manifest's: counted as it comes
    let mut longer = good.clone();
    longer.extend_from_slice(b"more");
    for (name, body) in [("a longer stream", longer), ("a shorter stream", good[..good.len() - 1].to_vec())] {
        f.publish("0.3.0", Some(good.clone()), |_| {}, None);
        f.rs.stream(&f.archive_path("0.3.0"), body);
        let e = f.u.check().await.unwrap_err();
        assert_eq!(e.kind, UpdateErrorKind::SizeMismatch, "{name}: {e}");
        f.assert_nothing_staged(name);
    }
    // The same stream at the right length is taken
    f.publish("0.3.0", Some(good.clone()), |_| {}, None);
    f.rs.stream(&f.archive_path("0.3.0"), good);
    f.u.check().await.unwrap();
    assert!(f.u.pending().is_some());
}

#[tokio::test]
async fn refuses_http_unless_allowed_and_an_archive_from_elsewhere() {
    // The same server, not allowed: nothing is fetched at all
    let f = Fixture::with("0.2.0", stage_target(), |c| UpdaterConfig { allow_loopback_http: false, ..c }).await;
    f.publish("0.3.0", None, |_| {}, None);
    assert_eq!(f.u.check().await.unwrap_err().kind, UpdateErrorKind::NotAllowed);
    assert_eq!(f.rs.times(&format!("/latest/download/{}", release::MANIFEST_NAME)), 0);
    // An archive outside the repository's releases
    let f = Fixture::new("0.2.0").await;
    let elsewhere = format!("{}/elsewhere/{}", f.rs.url, f.target.archive_name("0.3.0"));
    f.publish("0.3.0", None, |m| edit_asset(m, |a| a.url.clone_from(&elsewhere)), None);
    assert_eq!(f.u.check().await.unwrap_err().kind, UpdateErrorKind::NotAllowed);
    // An archive on another host over http, even with loopback allowed
    f.publish("0.3.0", None, |m| edit_asset(m, |a| a.url = "http://example.org/download/a.zip".into()), None);
    assert!(f.u.check().await.is_err());
    assert!(f.u.pending().is_none());
}

#[tokio::test]
async fn refuses_an_unsafe_archive() {
    let f = Fixture::new("0.2.0").await;
    let root = release::archive_root(f.target.goos);
    let res = if f.target.goos == "darwin" { format!("{root}/Contents/Resources") } else { root.to_owned() };
    let entries = [
        exe(&format!("{root}/{}", release::program(f.target.goos)), "LibreCorsa launcher 0.3.0\n"),
        file(&format!("{res}/game/index.html"), "x"),
        symlink(&format!("{res}/game/escape"), "/etc/passwd"),
    ];
    let evil = if f.target.format == "zip" { zip_of(&entries) } else { tar_gz(&entries) };
    f.publish("0.3.0", Some(evil), |_| {}, None);
    assert_eq!(f.u.check().await.unwrap_err().kind, UpdateErrorKind::UnsafeArchive);
    f.assert_nothing_staged("a link");
    // An archive without the game
    let bare = [exe(&format!("{root}/{}", release::program(f.target.goos)), "x")];
    f.publish("0.3.0", Some(if f.target.format == "zip" { zip_of(&bare) } else { tar_gz(&bare) }), |_| {}, None);
    assert!(f.u.check().await.unwrap_err().message.contains("no game"));
    f.assert_nothing_staged("no game");
}

#[tokio::test]
async fn finds_the_launcher_release_behind_another() {
    let f = Fixture::new("0.2.0").await;
    // The latest release is another app's: it has no launcher manifest
    f.publish("0.3.0", None, |_| {}, None);
    for name in [release::MANIFEST_NAME, release::SIGNATURE_NAME] {
        let b = f.rs.get(&format!("/latest/download/{name}"));
        f.rs.remove(&format!("/latest/download/{name}"));
        f.rs.put(&format!("/download/launcher-v0.3.0/{name}"), b);
    }
    f.rs.put(
        "/api/releases",
        br#"[
		{"tag_name":"desktop-v9.0.0","draft":false,"prerelease":false},
		{"tag_name":"android-v9.0.0","draft":false,"prerelease":false},
		{"tag_name":"launcher-v0.4.0-beta.1","draft":false,"prerelease":true},
		{"tag_name":"launcher-v0.9.0","draft":true,"prerelease":false},
		{"tag_name":"launcher-v0.3.0","draft":false,"prerelease":false},
		{"tag_name":"launcher-v0.2.5","draft":false,"prerelease":false},
		{"tag_name":"launcher-v../../x","draft":false,"prerelease":false}
	]"#
        .to_vec(),
    );
    f.u.check().await.unwrap();
    assert_eq!(f.u.pending().map(|s| s.version).as_deref(), Some("0.3.0"));
}

#[tokio::test]
async fn without_a_key_only_says_a_newer_release_is_out() {
    let f = Fixture::with("0.2.0", stage_target(), |c| UpdaterConfig { keys: String::new(), ..c }).await;
    assert_eq!(f.u.reason(), apply::REASON_NO_KEY);
    f.publish("0.3.0", None, |_| {}, None);
    f.u.check().await.unwrap();
    let info = f.u.info();
    assert_eq!((info.state.as_str(), info.latest.as_str(), info.self_update, info.reason.as_str()), (STATE_AVAILABLE, "0.3.0", false, "no-key"));
    assert_eq!(f.archive_asked("0.3.0") + f.rs.times(&format!("/latest/download/{}", release::SIGNATURE_NAME)), 0);
}

#[tokio::test]
async fn an_update_that_failed_is_not_tried_again() {
    let f = Fixture::new("0.2.0").await;
    f.u.mark_failed("0.3.0", "test");
    let failed: serde_json::Value = serde_json::from_slice(&std::fs::read(f.u.failed_record()).unwrap()).unwrap();
    assert_eq!(failed, serde_json::json!({"error": "test", "version": "0.3.0"}));
    f.publish("0.3.0", None, |_| {}, None);
    f.u.check().await.unwrap();
    assert_eq!(f.archive_asked("0.3.0"), 0);
    assert_eq!(f.u.info().state, STATE_FAILED);
}

#[tokio::test]
async fn background_checks_stage_and_a_dev_build_never_asks() {
    let f = Fixture::with("0.2.0", stage_target(), |c| UpdaterConfig { first_check_after: Duration::from_millis(10), ..c }).await;
    f.publish("0.3.0", None, |_| {}, None);
    let u = Arc::new(f.u);
    let (stop, stopped) = oneshot::channel::<()>();
    let runner = tokio::spawn({
        let u = Arc::clone(&u);
        async move {
            u.run_checks(async move {
                let _ = stopped.await;
            })
            .await;
        }
    });
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while u.pending().is_none() {
        assert!(std::time::Instant::now() < deadline, "nothing staged: {:?}", u.info());
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    stop.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(5), runner).await.unwrap().unwrap();

    // A dev build returns at once, asking nothing
    let rs = ReleaseServer::start().await;
    let base = TempDir::new("update-dev");
    let c = UpdaterConfig { first_check_after: Duration::ZERO, ..config(&rs, &signing_key(), &base.0, stage_target(), "dev", base.0.join("x")) };
    let dev = Updater::new(c).unwrap();
    assert!(!dev.enabled());
    tokio::time::timeout(Duration::from_secs(2), dev.run_checks(std::future::pending())).await.unwrap();
    assert_eq!(rs.times(&format!("/latest/download/{}", release::MANIFEST_NAME)), 0);
}

// Made by Go's tools/release (keygen, pack, manifest) for 0.3.0 with a throwaway key: what a real release publishes.
const GO_KEY_FILE: &str = "# The launcher's update key (Ed25519, base64): a launcher built with it installs only an update whose
# manifest this key signed. Made by `npm run launcher:keygen`; its private half is the LAUNCHER_UPDATE_KEY secret.
D6Ic+E4zrim7k2caQLpJZrvz/N7HKxI0ND4UPRlUF6U=
";
const GO_MANIFEST_B64: &str = "ewogICJhcHAiOiAibGlicmVjb3JzYS1sYXVuY2hlciIsCiAgImZvcm1hdCI6IDEsCiAgInZlcnNpb24iOiAiMC4zLjAiLAogICJyZWxlYXNlZCI6ICIyMDI2LTEyLTE1VDA0OjI4OjI4WiIsCiAgInBsYXRmb3JtcyI6IHsKICAgICJkYXJ3aW4vYXJtNjQiOiB7CiAgICAgICJ1cmwiOiAiaHR0cHM6Ly9naXRodWIuY29tL2xpYnJlY29yc2EvbGlicmVjb3JzYS9yZWxlYXNlcy9kb3dubG9hZC9sYXVuY2hlci12MC4zLjAvTGlicmVDb3JzYS0wLjMuMC1tYWMtYXJtNjQuemlwIiwKICAgICAgInNpemUiOiAxMjI2LAogICAgICAic2hhMjU2IjogIjI4MWY3ODQ5YzdjNWVjYWVkMTcyOTczMWJlNzAwYWI2OWMwMjM1MjJiNWUzNmE5ODNkNjA1NzY3ZjMxMGFmYTQiCiAgICB9LAogICAgImxpbnV4L2FtZDY0IjogewogICAgICAidXJsIjogImh0dHBzOi8vZ2l0aHViLmNvbS9saWJyZWNvcnNhL2xpYnJlY29yc2EvcmVsZWFzZXMvZG93bmxvYWQvbGF1bmNoZXItdjAuMy4wL0xpYnJlQ29yc2EtMC4zLjAtbGludXgteDY0LnRhci5neiIsCiAgICAgICJzaXplIjogMjUwLAogICAgICAic2hhMjU2IjogIjQ1N2E2OWRhYmI1ZDgxNDFiY2EwMTkzOWFmYWNhY2I5MThkODBiYzRmOWM5YWExODU0YzY4ZWJmZGJkYjc0ODUiCiAgICB9CiAgfQp9Cg==";
const GO_SIGNATURE: &str = "Q/twwGEItYv2bXDcFRZCKpfs/Vz76bFztxi/t7okBFb0FVqpQR0cbu+y7rhUr5ZIkBiB9HPER5GeuBv9Qc2GCQ==\n";
const GO_TAR_GZ_B64: &str = "H4sIAAAAAAAC/+yWMU7EMBBFXXOKnCD544njZrUNLZcIwcKLso7kZBES4u5oU6DIxVZZB8i8Zn47eppvP52eo3sc4thW6l4AgDVmngDSOWcyTKAa1rACkbZQhVEZuIxTGxWwxpLL5f4IC//dEN5dnFysNvfP2lrxv5n/n1S+jUNYxX9T1zf868R/Q5ZUAfF/dz6/lLBjFvf/2p5d9Tvef61B0v9b+D+FF/dR+uncr+v/Zv9Tk/ivybL0fw4Ono4oucSh8nSUPtxx//fX2F1j7v7n9P/HzI3cf17/Rd9eQuddLOY+eJDbEARB+M98BwAA//85DB6pABYAAA==";
const GO_ZIP_B64: &str = "UEsDBBQAAAAAAI0jj10AAAAAAAAAAAAAAAAPAAkATGlicmVDb3JzYS5hcHAvVVQFAAHrwSBrUEsDBBQAAAAAAI0jj10AAAAAAAAAAAAAAAAYAAkATGlicmVDb3JzYS5hcHAvQ29udGVudHMvVVQFAAHrwSBrUEsDBBQAAAAAAI0jj10AAAAAAAAAAAAAAAAeAAkATGlicmVDb3JzYS5hcHAvQ29udGVudHMvTWFjT1MvVVQFAAHrwSBrUEsDBBQACAAIAI0jj10AAAAAAAAAAAAAAAAoAAkATGlicmVDb3JzYS5hcHAvQ29udGVudHMvTWFjT1MvbGlicmVjb3JzYVVUBQAB68Ega/LJTCpKdc4vKk5UyEkszUvOSC1SMNAz1jPgAgQAAP//UEsHCGtk6LwgAAAAGgAAAFBLAwQUAAAAAACNI49dAAAAAAAAAAAAAAAAIgAJAExpYnJlQ29yc2EuYXBwL0NvbnRlbnRzL1Jlc291cmNlcy9VVAUAAevBIGtQSwMEFAAAAAAAjSOPXQAAAAAAAAAAAAAAACcACQBMaWJyZUNvcnNhLmFwcC9Db250ZW50cy9SZXNvdXJjZXMvZ2FtZS9VVAUAAevBIGtQSwMEFAAIAAgAjSOPXQAAAAAAAAAAAAAAADEACQBMaWJyZUNvcnNhLmFwcC9Db250ZW50cy9SZXNvdXJjZXMvZ2FtZS9pbmRleC5odG1sVVQFAAHrwSBrsskwtDPQM9YzsNHPMLQDBAAA//9QSwcIiR/6nhQAAAAOAAAAUEsBAhQDFAAAAAAAjSOPXQAAAAAAAAAAAAAAAA8ACQAAAAAAAAAQAO1BAAAAAExpYnJlQ29yc2EuYXBwL1VUBQAB68Ega1BLAQIUAxQAAAAAAI0jj10AAAAAAAAAAAAAAAAYAAkAAAAAAAAAEADtQTYAAABMaWJyZUNvcnNhLmFwcC9Db250ZW50cy9VVAUAAevBIGtQSwECFAMUAAAAAACNI49dAAAAAAAAAAAAAAAAHgAJAAAAAAAAABAA7UF1AAAATGlicmVDb3JzYS5hcHAvQ29udGVudHMvTWFjT1MvVVQFAAHrwSBrUEsBAhQDFAAIAAgAjSOPXWtk6LwgAAAAGgAAACgACQAAAAAAAAAAAO2BugAAAExpYnJlQ29yc2EuYXBwL0NvbnRlbnRzL01hY09TL2xpYnJlY29yc2FVVAUAAevBIGtQSwECFAMUAAAAAACNI49dAAAAAAAAAAAAAAAAIgAJAAAAAAAAABAA7UE5AQAATGlicmVDb3JzYS5hcHAvQ29udGVudHMvUmVzb3VyY2VzL1VUBQAB68Ega1BLAQIUAxQAAAAAAI0jj10AAAAAAAAAAAAAAAAnAAkAAAAAAAAAEADtQYIBAABMaWJyZUNvcnNhLmFwcC9Db250ZW50cy9SZXNvdXJjZXMvZ2FtZS9VVAUAAevBIGtQSwECFAMUAAgACACNI49diR/6nhQAAAAOAAAAMQAJAAAAAAAAAAAApIHQAQAATGlicmVDb3JzYS5hcHAvQ29udGVudHMvUmVzb3VyY2VzL2dhbWUvaW5kZXguaHRtbFVUBQAB68Ega1BLBQYAAAAABwAHAGgCAABMAgAAAAA=";

#[test]
fn reads_what_go_s_release_tool_makes() {
    use base64::Engine as _;
    let b64 = |s: &str| base64::engine::general_purpose::STANDARD.decode(s).unwrap();
    let keys = release::parse_public_keys(GO_KEY_FILE).unwrap();
    assert_eq!(keys.len(), 1);
    let manifest = b64(GO_MANIFEST_B64);
    release::verify(&keys, &manifest, GO_SIGNATURE.as_bytes()).unwrap();
    let mut changed = manifest.clone();
    changed[40] ^= 1;
    assert_eq!(release::verify(&keys, &changed, GO_SIGNATURE.as_bytes()), Err(release::VerifyError::BadSignature));
    let m = release::parse_manifest(&manifest).unwrap();
    assert_eq!(m.version, "0.3.0");
    for (platform, data, goos) in [("linux/amd64", b64(GO_TAR_GZ_B64), "linux"), ("darwin/arm64", b64(GO_ZIP_B64), "darwin")] {
        let asset = &m.platforms[platform];
        assert_eq!((asset.size, asset.sha256.as_str()), (i64::try_from(data.len()).unwrap(), sha(&data).as_str()), "{platform}");
        let target = release::find_target(goos, if goos == "linux" { "amd64" } else { "arm64" }).unwrap();
        assert!(asset.url.ends_with(&target.archive_name("0.3.0")), "{platform}");
        let base = TempDir::new("go-archive");
        let archive = base.0.join("archive");
        std::fs::write(&archive, &data).unwrap();
        let root = release::archive_root(goos);
        let dest = base.0.join("out");
        update::unpack_update(&archive, target.format, root, &dest, UnpackLimits::default()).unwrap_or_else(|e| panic!("{platform}: {e}"));
        let root = dest.join(root);
        assert_eq!(read_string(&apply_join(&root, release::resources(goos)).join("game/index.html")), "<h1>0.3.0</h1>", "{platform}");
        // Checked as a release for another system: its layout, not its run
        let goos_here = if goos == release::host_goos() { None } else { Some(goos) };
        if let Some(goos) = goos_here {
            update::check_staged(&root, goos, "0.3.0", Duration::from_secs(5)).unwrap_or_else(|e| panic!("{platform}: {e}"));
        }
    }
}

#[test]
fn the_staged_launcher_must_say_the_manifests_version() {
    // The real launcher, for this system, run with --version alone (it says the version it was built with:
    // LIBRECORSA_VERSION, or "dev")
    let base = TempDir::new("update-run");
    let goos = release::host_goos();
    let root = base.0.join(release::archive_root(goos));
    let program = apply_join(&root, release::program(goos));
    std::fs::create_dir_all(program.parent().unwrap()).unwrap();
    std::fs::copy(env!("CARGO_BIN_EXE_librecorsa"), &program).unwrap();
    write(&apply_join(&root, release::resources(goos)).join("game/index.html"), b"x");
    let timeout = Duration::from_secs(30);
    update::check_staged(&root, goos, lc_desktop::RELEASE_VERSION, timeout).unwrap();
    let e = update::check_staged(&root, goos, "99.0.0", timeout).unwrap_err();
    assert!(e.contains("says"), "{e}");
    std::fs::remove_dir_all(apply_join(&root, release::resources(goos)).join("game")).unwrap();
    assert_eq!(update::check_staged(&root, goos, lc_desktop::RELEASE_VERSION, timeout).unwrap_err(), "the update holds no game");
    std::fs::remove_file(&program).unwrap();
    assert_eq!(update::check_staged(&root, goos, lc_desktop::RELEASE_VERSION, timeout).unwrap_err(), "the update holds no launcher");
}

// ---------------------------------------------------------------------------------------------------------------------
// Unpacking

fn unpack_bytes(data: &[u8], format: &str, limits: UnpackLimits) -> (TempDir, PathBuf, Result<(), UnpackError>) {
    let base = TempDir::new("unpack");
    let archive = base.0.join("archive");
    std::fs::write(&archive, data).unwrap();
    let dest = base.0.join("out");
    let r = update::unpack_update(&archive, format, "LibreCorsa", &dest, limits);
    (base, dest, r)
}

fn both(entries: &[Entry]) -> [(&'static str, Vec<u8>); 2] {
    [("tar.gz", tar_gz(entries)), ("zip", zip_of(entries))]
}

#[test]
fn unpacks_both_formats() {
    let entries = [
        dir("LibreCorsa/"),
        exe("LibreCorsa/librecorsa", "program"),
        file("LibreCorsa/game/index.html", "<h1>game</h1>"),
        file("LibreCorsa/game/_next/static/a.js", "js"),
    ];
    for (format, data) in both(&entries) {
        let (_base, dest, r) = unpack_bytes(&data, format, UnpackLimits::default());
        r.unwrap_or_else(|e| panic!("{format}: {e}"));
        assert_eq!(read_string(&dest.join("LibreCorsa/game/_next/static/a.js")), "js", "{format}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let program = std::fs::metadata(dest.join("LibreCorsa/librecorsa")).unwrap().permissions().mode();
            let page = std::fs::metadata(dest.join("LibreCorsa/game/index.html")).unwrap().permissions().mode();
            assert!(program & 0o111 != 0 && page & 0o111 == 0, "{format}: {program:o} {page:o}");
        }
    }
}

#[test]
fn refuses_unsafe_entries() {
    let good = file("LibreCorsa/game/index.html", "x");
    let cases: Vec<(&str, Vec<Entry>)> = vec![
        ("a parent folder", vec![good.clone(), file("../evil", "x")]),
        ("a parent inside", vec![good.clone(), file("LibreCorsa/../../evil", "x")]),
        ("an absolute name", vec![good.clone(), file("/tmp/evil", "x")]),
        ("a backslash", vec![good.clone(), file(r"LibreCorsa\..\..\evil", "x")]),
        ("a drive letter", vec![good.clone(), file("C:/evil", "x")]),
        ("outside the folder", vec![good.clone(), file("Other/evil", "x")]),
        ("beside the folder", vec![good.clone(), file("LibreCorsaX/evil", "x")]),
        ("a dot segment", vec![good.clone(), file("LibreCorsa/./game/x", "x")]),
        ("an empty segment", vec![good.clone(), file("LibreCorsa//x", "x")]),
        ("a control character", vec![good.clone(), file("LibreCorsa/a\u{1}b", "x")]),
        ("a symbolic link", vec![good.clone(), symlink("LibreCorsa/game/link", "/etc/passwd")]),
        ("a relative link", vec![good.clone(), symlink("LibreCorsa/game/link", "../../../../etc/passwd")]),
        ("a name twice", vec![good.clone(), good.clone()]),
        ("a file then its folder", vec![good.clone(), file("LibreCorsa/game/index.html/x", "x")]),
        ("nothing in the folder", vec![dir("Other/")]),
    ];
    for (name, entries) in cases {
        for (format, data) in both(&entries) {
            let names = names_in(&data, format);
            assert_eq!(names.last().map(Vec::as_slice), Some(entries.last().unwrap().name.as_bytes()), "{name} ({format}): the archive changed the name");
            let (base, _dest, r) = unpack_bytes(&data, format, UnpackLimits::default());
            assert!(r.is_err(), "{name} ({format}): unpacked");
            assert!(!base.0.join("evil").exists(), "{name} ({format}): wrote outside");
        }
    }
    // A hard link (tar only)
    let data = tar_gz(&[good.clone(), Entry { link: "LibreCorsa/game/index.html".into(), hard: true, ..file("LibreCorsa/game/hard", "") }]);
    assert!(matches!(unpack_bytes(&data, "tar.gz", UnpackLimits::default()).2, Err(UnpackError::Unsafe(_))));
    // An unknown format
    assert!(unpack_bytes(b"x", "rar", UnpackLimits::default()).2.is_err());
}

#[test]
fn unpack_limits_hold() {
    let entries = [file("LibreCorsa/a", "12345"), file("LibreCorsa/b", "12345"), file("LibreCorsa/c", "12345")];
    for (format, data) in both(&entries) {
        let ok = UnpackLimits { entries: 3, bytes: 15 };
        assert!(unpack_bytes(&data, format, ok).2.is_ok(), "{format}: within the limits");
        let few = UnpackLimits { entries: 2, bytes: 1 << 20 };
        assert!(matches!(unpack_bytes(&data, format, few).2, Err(UnpackError::Unsafe(m)) if m.contains("entries")), "{format}: entries");
        let small = UnpackLimits { entries: 100, bytes: 14 };
        assert!(matches!(unpack_bytes(&data, format, small).2, Err(UnpackError::Unsafe(m)) if m.contains("bytes")), "{format}: bytes");
    }
    assert_eq!(UnpackLimits::default(), UnpackLimits { entries: 200_000, bytes: 16 << 30 });
}

#[cfg(unix)]
#[test]
fn does_not_unpack_into_a_folder_already_there() {
    // The destination must be new: a folder already there (with a link in it) is refused
    let base = TempDir::new("unpack-link");
    let dest = base.0.join("out");
    std::fs::create_dir_all(&dest).unwrap();
    std::os::unix::fs::symlink(&base.0, dest.join("LibreCorsa")).unwrap();
    let archive = base.0.join("a.tar.gz");
    std::fs::write(&archive, tar_gz(&[file("LibreCorsa/evil", "x")])).unwrap();
    assert!(update::unpack_update(&archive, "tar.gz", "LibreCorsa", &dest, UnpackLimits::default()).is_err());
    assert!(!base.0.join("evil").exists(), "wrote through the link");
}

// ---------------------------------------------------------------------------------------------------------------------
// Putting a release in place

/// A release in `root`, with a launcher and a game saying what they are (Go's test layout, for every system).
fn installed(root: &Path, what: &str) {
    for f in ["librecorsa", "game/index.html", "converter/converter.json"] {
        write(&root.join(f), what.as_bytes());
    }
}

fn leftovers(base: &Path, root: &Path) -> Vec<PathBuf> {
    let hidden = |dir: &Path, prefix: &str| -> Vec<PathBuf> {
        std::fs::read_dir(dir).map(|rd| rd.flatten().filter(|e| e.file_name().to_string_lossy().starts_with(prefix)).map(|e| e.path()).collect()).unwrap_or_default()
    };
    let mut all = hidden(base, ".");
    all.extend(hidden(root, ".update"));
    all
}

#[test]
fn swap_and_undo() {
    for goos in ["linux", "darwin", "windows"] {
        let base = TempDir::new("swap");
        let root = base.0.join("LibreCorsa");
        installed(&root, "old");
        write(&root.join("user-notes.txt"), b"mine");
        let inst = Installation { goos: goos.into(), root: root.clone(), program: root.join("librecorsa") };
        let staged = base.0.join("staged").join("LibreCorsa");
        installed(&staged, "new");
        let applied = inst.swap(&staged).unwrap();
        assert_eq!(read_string(&root.join("game/index.html")), "new", "{goos}");
        assert_eq!(read_string(&inst.program), "new", "{goos}");
        applied.undo().unwrap();
        for f in ["librecorsa", "game/index.html", "converter/converter.json"] {
            assert_eq!(read_string(&root.join(f)), "old", "{goos}: {f} after the undo");
        }
        assert_eq!(read_string(&root.join("user-notes.txt")), "mine", "{goos}");
        assert!(leftovers(&base.0, &root).is_empty(), "{goos}: left {:?}", leftovers(&base.0, &root));

        // Again, kept this time
        installed(&staged, "new");
        let applied = inst.swap(&staged).unwrap();
        applied.finish();
        assert_eq!(read_string(&inst.program), "new", "{goos}");
        assert!(leftovers(&base.0, &root).is_empty(), "{goos}: the old release is still there: {:?}", leftovers(&base.0, &root));
        assert!(!staged.exists(), "{goos}: the staged release is still there");
    }
}

#[test]
fn swap_brings_a_new_folder() {
    for goos in ["linux", "darwin", "windows"] {
        let base = TempDir::new("swap-new");
        let root = base.0.join("LibreCorsa");
        installed(&root, "old");
        let inst = Installation { goos: goos.into(), root: root.clone(), program: root.join("librecorsa") };
        let staged = base.0.join("staged").join("LibreCorsa");
        installed(&staged, "new");
        write(&staged.join("art/librecorsa-cover-600x900.jpg"), b"cover");
        let applied = inst.swap(&staged).unwrap();
        assert_eq!(read_string(&root.join("art/librecorsa-cover-600x900.jpg")), "cover", "{goos}");
        applied.undo().unwrap();
        assert!(!root.join("art").exists(), "{goos}: the new folder outlived the undo");
        assert_eq!(read_string(&inst.program), "old", "{goos}");

        // Kept, and the next release replaces it like the rest
        installed(&staged, "new");
        write(&staged.join("art/librecorsa-cover-600x900.jpg"), b"cover");
        inst.swap(&staged).unwrap().finish();
        installed(&staged, "newer");
        write(&staged.join("art/librecorsa-cover-600x900.jpg"), b"cover 2");
        inst.swap(&staged).unwrap().finish();
        assert_eq!(read_string(&root.join("art/librecorsa-cover-600x900.jpg")), "cover 2", "{goos}");
    }
}

#[cfg(unix)]
#[test]
fn a_swap_that_fails_keeps_the_old_release() {
    if rustix::process::geteuid().is_root() {
        return; // root writes anywhere
    }
    let base = TempDir::new("swap-ro");
    let parent = base.0.join("apps");
    let root = parent.join("LibreCorsa");
    installed(&root, "old");
    let inst = Installation { goos: "linux".into(), root: root.clone(), program: root.join("librecorsa") };
    let staged = base.0.join("staged").join("LibreCorsa");
    installed(&staged, "new");
    // The folder the release is in can't be written to
    chmod(&parent, 0o555);
    let swapped = inst.swap(&staged);
    let writable = apply::can_write(&parent);
    chmod(&parent, 0o755);
    assert!(swapped.is_err(), "swapped in a read-only folder");
    assert_eq!(read_string(&inst.program), "old");
    assert!(!writable, "can_write says a read-only folder is writable");
}

#[cfg(unix)]
#[test]
fn find_installation() {
    let base = TempDir::new("find");
    let app = base.0.join("Applications").join("LibreCorsa.app");
    for f in ["Contents/MacOS/librecorsa", "Contents/Resources/game/index.html"] {
        write(&app.join(f), b"x");
    }
    let inst = update::find_installation("darwin", &app.join("Contents/MacOS/librecorsa")).unwrap();
    assert_eq!(inst.root, app);

    let moved = base.0.join("AppTranslocation").join("X").join("d").join("LibreCorsa.app");
    for f in ["Contents/MacOS/librecorsa", "Contents/Resources/game/index.html"] {
        write(&moved.join(f), b"x");
    }
    assert_eq!(update::find_installation("darwin", &moved.join("Contents/MacOS/librecorsa")), Err(apply::REASON_TRANSLOCATED));

    let folder = base.0.join("LibreCorsa");
    for f in ["librecorsa", "game/index.html", "renamed"] {
        write(&folder.join(f), b"x");
    }
    assert_eq!(update::find_installation("linux", &folder.join("librecorsa")).unwrap().root, folder);
    assert_eq!(update::find_installation("darwin", &folder.join("librecorsa")), Err(apply::REASON_NOT_APP));
    assert_eq!(update::find_installation("linux", &folder.join("renamed")), Err(apply::REASON_LAYOUT));
    let bare = base.0.join("bare");
    write(&bare.join("librecorsa"), b"x");
    assert_eq!(update::find_installation("linux", &bare.join("librecorsa")), Err(apply::REASON_LAYOUT));
}

// ---------------------------------------------------------------------------------------------------------------------
// Handing over to the new launcher

/// The spec beside a copy of this test binary that makes it act as a launcher just installed by an update: "<addr>
/// <version> ok|fail". "ok" answers /__launcher at addr with the version and the handoff it was given, for a few
/// seconds; "fail" ends at once with an error.
const FAKE_SPEC: &str = "fake-launcher.txt";

/// Run normally, it does nothing: no spec is beside the test binary.
#[test]
fn fake_launcher_entry() {
    let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) else { return };
    let Ok(spec) = std::fs::read_to_string(dir.join(FAKE_SPEC)) else { return };
    let parts: Vec<&str> = spec.split_whitespace().collect();
    assert!(parts.len() == 3 && parts[2] == "ok", "a launcher that fails to start");
    let handoff = std::env::var(update::HANDOFF_ENV).unwrap_or_default();
    let body = serde_json::json!({"app": "librecorsa-launcher", "version": parts[1], "handoff": handoff}).to_string();
    let listener = std::net::TcpListener::bind(parts[0]).unwrap();
    listener.set_nonblocking(true).unwrap();
    let end = std::time::Instant::now() + Duration::from_secs(5);
    while std::time::Instant::now() < end {
        match listener.accept() {
            Ok((mut s, _)) => {
                s.set_nonblocking(false).unwrap();
                s.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
                let mut req = Vec::new();
                let mut buf = [0u8; 1024];
                while !req.windows(4).any(|w| w == b"\r\n\r\n") {
                    match s.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => req.extend_from_slice(&buf[..n]),
                    }
                }
                let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
            Err(_) => std::thread::sleep(Duration::from_millis(20)),
        }
    }
}

#[cfg(unix)]
/// A Linux release installed in `base/LibreCorsa` and an update to 0.3.0 staged, whose launcher is this test binary
/// acting as one; the updater, the staged update and a free address.
async fn install_fixture(spec: &str) -> (Fixture, StagedUpdate, String) {
    let target = release::find_target("linux", "amd64").unwrap();
    let args = ["fake_launcher_entry", "--exact", "--nocapture", "--test-threads=1"].map(String::from).to_vec();
    let f = Fixture::with("0.2.0", target, |c| UpdaterConfig { args, ..c }).await;
    let inst = f.u.installation().unwrap().clone();
    installed(&inst.root, "old");
    let staged_root = f.u.staged_dir().join("LibreCorsa");
    installed(&staged_root, "new");
    std::fs::remove_file(staged_root.join("librecorsa")).unwrap();
    std::fs::copy(std::env::current_exe().unwrap(), staged_root.join("librecorsa")).unwrap();
    chmod(&staged_root.join("librecorsa"), 0o755);
    let addr = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().to_string()
    };
    write(&staged_root.join(FAKE_SPEC), format!("{addr} 0.3.0 {spec}").as_bytes());
    let record = StagedUpdate { version: "0.3.0".into(), platform: "linux/amd64".into(), ..StagedUpdate::default() };
    write(&f.u.staged_record(), &serde_json::to_vec(&record).unwrap());
    let st = f.u.pending().expect("the staged update is pending");
    (f, st, addr)
}

#[cfg(unix)]
#[tokio::test]
async fn install_hands_over_to_the_new_launcher() {
    let (f, st, addr) = install_fixture("ok").await;
    let secret = "ab".repeat(32);
    let h = Handoff { secret: secret.clone(), browser_pid: 7, keep_window: true, from: String::new() };
    f.u.install(&st, h, &format!("http://{addr}")).await.unwrap();
    let port: u16 = addr.rsplit(':').next().unwrap().parse().unwrap();
    let answer = common::get(port, "/__launcher").await;
    let id: serde_json::Value = serde_json::from_slice(&answer.body).unwrap();
    let handed = update::parse_handoff(id["handoff"].as_str());
    assert_eq!(handed, Handoff { secret, browser_pid: 7, keep_window: true, from: "0.2.0".into() });
    let root = &f.u.installation().unwrap().root;
    assert_eq!(read_string(&root.join("game/index.html")), "new");
    assert!(f.u.pending().is_none() && f.u.failed_version().is_empty());
    assert!(leftovers(&f.base.0, root).is_empty(), "left {:?}", leftovers(&f.base.0, root));
    assert!(!f.u.is_installing());
}

#[cfg(unix)]
#[tokio::test]
async fn an_install_that_fails_keeps_the_old_version() {
    // The new launcher ends at once
    let (f, st, addr) = install_fixture("fail").await;
    assert!(f.u.install(&st, Handoff::default(), &format!("http://{addr}")).await.is_err());
    let root = &f.u.installation().unwrap().root;
    for name in ["librecorsa", "game/index.html", "converter/converter.json"] {
        assert_eq!(read_string(&root.join(name)), "old", "{name}");
    }
    assert_eq!(f.u.failed_version(), "0.3.0");
    assert!(f.u.pending().is_none());
    let info = f.u.info();
    assert_eq!((info.state.as_str(), info.latest.as_str()), (STATE_FAILED, "0.3.0"));
    assert!(leftovers(&f.base.0, root).is_empty(), "left {:?}", leftovers(&f.base.0, root));
    assert!(!f.u.is_installing());
}

#[tokio::test]
async fn restart_requests_and_cleanup() {
    let f = Fixture::new("0.2.0").await;
    // Asked twice before it is handled, it is one request
    f.u.request_restart();
    f.u.request_restart();
    tokio::time::timeout(Duration::from_secs(1), f.u.restart_requested()).await.unwrap();
    assert!(tokio::time::timeout(Duration::from_millis(50), f.u.restart_requested()).await.is_err());
    // What an earlier update left beside the release goes at a start no update made
    let inst = f.u.installation().unwrap().clone();
    std::fs::create_dir_all(inst.new_path()).unwrap();
    let old = PathBuf::from(format!("{}-1", inst.old_path_prefix().display()));
    std::fs::create_dir_all(&old).unwrap();
    f.u.cleanup_after_start(false);
    assert!(!inst.new_path().exists() && !old.exists());
}

#[test]
fn the_handoff_is_read_once() {
    // Not set in a test's environment: empty, and empty again
    assert_eq!(update::take_handoff(), Handoff::default());
    assert_eq!(update::take_handoff(), Handoff::default());
}

/// An update puts the macOS app in place as the release's .zip holds it, unpacked by `unpack_update`, and copied by
/// `copy_tree` when the update folder is on another disk than the app. The app's code signature, made with the
/// hardened runtime as a release's is, and its stapled notarisation ticket must come through whole. Neither lives in a
/// link or an extended attribute, which an update doesn't carry: the launcher's signature is inside its Mach-O, every
/// other file is sealed by its hash in `Contents/_CodeSignature/CodeResources`, and the ticket is the file
/// `Contents/CodeResources`.
///
/// With `LAUNCHER_UPDATE_ARCHIVE` set to a release's macOS .zip, it checks that archive instead, and its stapled
/// ticket with stapler.
#[cfg(target_os = "macos")]
#[test]
fn an_update_keeps_the_mac_signature() {
    if !Path::new("/usr/bin/codesign").exists() {
        return;
    }
    let dir = TempDir::new("mac-sign");
    let given = std::env::var("LAUNCHER_UPDATE_ARCHIVE").ok().filter(|a| !a.is_empty());
    let is_release = given.is_some();
    let archive = given.map_or_else(
        || {
            let archive = dir.0.join("LibreCorsa.zip");
            pack_zip(&signed_test_app(&dir.0.join("built")), &archive);
            archive
        },
        PathBuf::from,
    );
    let staged = dir.0.join("staged");
    update::unpack_update(&archive, "zip", "LibreCorsa.app", &staged, UnpackLimits::default()).unwrap();
    let app = staged.join("LibreCorsa.app");
    check_mac_signature(&app, is_release);
    let copied = dir.0.join("copied").join("LibreCorsa.app");
    apply::copy_tree(&app, &copied).unwrap();
    check_mac_signature(&copied, is_release);
}

/// A small LibreCorsa.app around the real launcher, signed as a release is but ad hoc: a program in Resources first,
/// then the app, both with the hardened runtime. The ticket stapler would add after notarisation is stood in for by a
/// file of the same name.
#[cfg(target_os = "macos")]
fn signed_test_app(dir: &Path) -> PathBuf {
    let app = dir.join("LibreCorsa.app");
    let plist = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>librecorsa</string>
<key>CFBundleIdentifier</key><string>org.librecorsa.launcher.test</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
"#;
    write(&app.join("Contents/Info.plist"), plist.as_bytes());
    write(&app.join("Contents/Resources/game/index.html"), b"<!doctype html><title>LibreCorsa</title>");
    write(&app.join("Contents/Resources/converter/run.mjs"), b"export {};\n");
    chmod(&app.join("Contents/Resources/converter/run.mjs"), 0o755);
    write(&app.join("Contents/Resources/converter/a/b.mjs"), b"export {};\n");
    let program = app.join("Contents/Resources/converter/bin/tool");
    for p in [app.join("Contents/MacOS/librecorsa"), program.clone()] {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::copy(env!("CARGO_BIN_EXE_librecorsa"), &p).unwrap();
        chmod(&p, 0o755);
    }
    for p in [&program, &app] {
        run_tool("codesign", &["--force", "--sign", "-", "--timestamp=none", "--options", "runtime", p.to_str().unwrap()]);
    }
    write(&app.join("Contents/CodeResources"), b"a stand-in for a stapled ticket");
    check_mac_signature(&app, false);
    app
}

/// Packs `app` as a release's packer does: folders stored with a trailing slash, files deflated, 0755 or 0644, in
/// name order.
#[cfg(target_os = "macos")]
fn pack_zip(app: &Path, archive: &Path) {
    use zip::write::SimpleFileOptions;
    fn walk(p: &Path, name: &str, out: &mut Vec<(String, PathBuf)>) {
        out.push((name.to_owned(), p.to_path_buf()));
        if p.is_dir() {
            for e in std::fs::read_dir(p).unwrap() {
                let e = e.unwrap();
                walk(&e.path(), &format!("{name}/{}", e.file_name().to_string_lossy()), out);
            }
        }
    }
    let mut entries = Vec::new();
    walk(app, "LibreCorsa.app", &mut entries);
    entries.sort();
    let mut zw = zip::ZipWriter::new(std::fs::File::create(archive).unwrap());
    for (name, p) in entries {
        if p.is_dir() {
            zw.add_directory(format!("{name}/"), SimpleFileOptions::default().unix_permissions(0o755)).unwrap();
            continue;
        }
        use std::os::unix::fs::PermissionsExt as _;
        let exec = std::fs::metadata(&p).unwrap().permissions().mode() & 0o111 != 0;
        let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).unix_permissions(if exec { 0o755 } else { 0o644 });
        zw.start_file(name, options).unwrap();
        zw.write_all(&std::fs::read(&p).unwrap()).unwrap();
    }
    zw.finish().unwrap();
}

/// Fails unless `app`'s signature is whole and made with the hardened runtime, and, for a release, unless it carries
/// its notarisation ticket.
#[cfg(target_os = "macos")]
fn check_mac_signature(app: &Path, is_release: bool) {
    let app = app.to_str().unwrap();
    run_tool("codesign", &["--verify", "--deep", "--strict", "--verbose=2", app]);
    let info = run_tool("codesign", &["--display", "--verbose=2", app]);
    assert!(info.contains("runtime"), "{app} isn't signed with the hardened runtime:\n{info}");
    if is_release {
        run_tool("xcrun", &["stapler", "validate", app]);
    }
}

/// Runs a program with these arguments (no shell) and returns what it printed on both streams, failing the test if it
/// fails.
#[cfg(target_os = "macos")]
fn run_tool(program: &str, args: &[&str]) -> String {
    let out = std::process::Command::new(program).args(args).output().unwrap();
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    assert!(out.status.success(), "{program} {}: {}\n{text}", args.join(" "), out.status);
    text
}
