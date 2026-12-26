//! The converter's tools, downloaded on first use from pinned addresses and checked by SHA-256 (`launcher/toolchain.go`).
//!
//! The toolchain is uv (which fetches Python and the converters' packages) and Node. Nothing is downloaded until the
//! player asks; then each comes from a pinned HTTPS address and is checked against the SHA-256 pinned here before
//! anything is unpacked. Only the program itself is taken out of each archive, and it too has a SHA-256 and size
//! pinned here: it is checked again right before every run ([`Toolchain::command`]), so a program changed, swapped or
//! linked in its place afterwards is never run. The folders and `toolchain.json` are the Go launcher's, so a toolchain
//! it set up keeps working.

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::fmt;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use http_body_util::BodyExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use crate::net::{self, HttpClient};

/// uv's pinned release (<https://github.com/astral-sh/uv/releases>).
pub const UV_VERSION: &str = "0.13.9";
/// Node's pinned release (<https://nodejs.org/dist>).
pub const NODE_VERSION: &str = "v26.13.1";
/// Holds uv to the packages PyPI had on this date, so the converters' packages (pinned by version in their
/// requirements files) bring the same dependencies with them on every machine.
pub const PYTHON_EXCLUDE_NEWER: &str = "2026-11-20T00:00:00Z";

const MB: u64 = 1000 * 1000;

/// The most a program may take once unpacked: the largest pinned (Node) is about 150 MB.
pub const MAX_PROGRAM_BYTES: u64 = 400 * MB;
/// The most a download without a pinned size may take.
pub const MAX_UNPINNED_DOWNLOAD_BYTES: u64 = 512 * MB;
/// The most redirects a download follows, each to another `https://` address.
pub const MAX_REDIRECTS: usize = 5;
/// How long a download may wait for an answer's head.
pub const HEAD_TIMEOUT: Duration = Duration::from_secs(60);
/// How long a whole download may take: long enough for a slow line.
pub const TOTAL_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// The file in the toolchain folder recording what the last complete setup installed.
pub const STATE_FILE: &str = "toolchain.json";

/// [`ToolchainInfo::state`] once everything is set up for the converter.
pub const STATE_READY: &str = "ready";
/// [`ToolchainInfo::state`] while something is still to be fetched.
pub const STATE_MISSING: &str = "missing";
/// [`ToolchainInfo::state`] on a system nothing is pinned for.
pub const STATE_UNSUPPORTED: &str = "unsupported";

/// How a download is packed. Only these two: the readers are the crate's own (no `.tar.xz`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ArchiveFormat {
    /// A gzipped tar (macOS and Linux)
    #[default]
    TarGz,
    /// A zip (Windows)
    Zip,
}

/// One download: where it is, its SHA-256 and size, and which of its files to keep. Served (in
/// [`ToolchainInfo::downloads`]) as `{"name", "version", "url", "sha256", "bytes"}`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct PinnedFile {
    /// `uv` or `node`
    pub name: String,
    /// The release, which names its folder (`<name>-<version>`)
    pub version: String,
    /// An `https://` address
    pub url: String,
    /// The archive's SHA-256, in hex
    pub sha256: String,
    /// The archive's size in bytes (0: not pinned)
    #[serde(rename = "bytes")]
    pub size: u64,
    #[serde(skip)]
    pub format: ArchiveFormat,
    /// The program's path in the archive; it is unpacked as [`PinnedFile::program`] into the component's folder
    #[serde(skip)]
    pub member: String,
    /// The program's path in the component's folder, with forward slashes
    #[serde(skip)]
    pub program: String,
    /// The unpacked program's SHA-256 in hex, checked before every run
    #[serde(skip)]
    pub program_sha256: String,
    /// The unpacked program's size in bytes, checked before every run
    #[serde(skip)]
    pub program_size: u64,
}

/// The downloads for one system, and roughly what uv fetches after them (Python and the converters' packages,
/// estimated from their wheels on PyPI).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PlatformPins {
    /// uv's archive and program
    pub uv: PinnedFile,
    /// Node's archive and program
    pub node: PinnedFile,
    /// What uv fetches after them, in bytes, roughly
    pub python_approx: u64,
}

/// Every system a release is built for, as Go names them (`<os>/<arch>`).
pub const PLATFORMS: [&str; 6] = ["darwin/arm64", "darwin/amd64", "linux/amd64", "linux/arm64", "windows/amd64", "windows/arm64"];

/// One archive's pins: uv's target triple or Node's platform, the archive's SHA-256 and size, then the program's
/// inside it (`tar -xzOf <archive> <member> | shasum -a 256`, `unzip -p` for a zip).
struct RawPin(&'static str, ArchiveFormat, &'static str, u64, &'static str, u64);

/// The pins for each of [`PLATFORMS`]: uv, Node, and what uv fetches after them.
const RAW_PINS: [(&str, RawPin, RawPin, u64); 6] = [
    (
        "darwin/arm64",
        RawPin("aarch64-apple-darwin", ArchiveFormat::TarGz, "5aeca67f2283f75235de40d0bd9c0a5bbc5fce23b6d48b3bf9fa1b2db08382ca", 14_554_974, "0e17c316d23b33b4e840669f516f5cb7f5c1faa816ebd3824052ab50082ecefb", 28_309_040),
        RawPin("darwin-arm64", ArchiveFormat::TarGz, "aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735", 58_340_590, "266dec4dce3a6cdcf5cdc38722a00cf5ae6a12cc51068d2a227655bbb75751ec", 147_366_176),
        135 * MB,
    ),
    (
        "darwin/amd64",
        RawPin("x86_64-apple-darwin", ArchiveFormat::TarGz, "617a3211261b0fc739562f0071aa34e9739797c510208ede8e2977c30903d041", 17_362_924, "9d275208c058354f9b300ea46a499c7a29de3249ae839503cadff2c01c159d69", 38_942_464),
        RawPin("darwin-x64", ArchiveFormat::TarGz, "82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f", 59_799_324, "e85cb6dd5f916a2aa0d05a5874dcf7c69b1ebd7a5347d7ff912bb4d9339f5e23", 150_107_376),
        127 * MB,
    ),
    (
        "linux/amd64",
        RawPin("x86_64-unknown-linux-gnu", ArchiveFormat::TarGz, "a7fbaff2b9a271d85c1bdb540941090fd1ce011797b4abeb48e4dcd39c2471d5", 17_068_176, "b73acdf73b96c3ac9e56d2fa933427b3ee6a901e3cce6ba1e3ecb3f91ca0d86a", 38_409_000),
        RawPin("linux-x64", ArchiveFormat::TarGz, "518674de2b621728a5e4486f5fb3b7d2900bb3cc4aa97969edaa463db99f9778", 62_904_977, "d931c649850ffa7155b8ceffb400dc916ef325866e509cc52ae36e33e8fbb9a9", 150_348_872),
        162 * MB,
    ),
    (
        "linux/arm64",
        RawPin("aarch64-unknown-linux-gnu", ArchiveFormat::TarGz, "0797542018e541a9288855df555c8077eed06f7a47d206362030480e8ecc9f3d", 16_120_245, "6109e47a75f2380d1cc90b00a6ee82b7b5792ddf66588625ec168545ae17512e", 32_432_520),
        RawPin("linux-arm64", ArchiveFormat::TarGz, "80a330b35415382878df18d41afbd106ea89bfb3be0087d6608e289a14c5cc7d", 62_600_078, "de21e5b6e081aa16f86413aeba8c77fac44670cb6fe2748cc7c00329e6e6aa3a", 150_330_040),
        162 * MB,
    ),
    (
        "windows/amd64",
        RawPin("x86_64-pc-windows-msvc", ArchiveFormat::Zip, "edd61f7f5728a56cc62455386661860bdfc7bab65872f39b0c25bdcc1d8e1beb", 15_567_875, "7e6349bc24cfc7249f892c41298e4371826a19008c3cbcfe13eacd08ac398470", 32_581_424),
        RawPin("win-x64", ArchiveFormat::Zip, "e2edda75bfb089654705cf65a13b58933bfd5f57148e8ebda916f58a2474f1f7", 41_166_246, "f5109dc868ec38703ad8f305e0aceece717cb60d4889873f434017af4e96cccb", 100_089_160),
        138 * MB,
    ),
    (
        "windows/arm64",
        RawPin("aarch64-pc-windows-msvc", ArchiveFormat::Zip, "72eed595983a4d7d22d79f21065b0f4479cc7e5c7a89104bb410c8f47559a878", 15_747_415, "4514fb99c05235f1e98ff38dbfd59ecbc57fdb8a1922b5af20e09a227f51fb13", 31_244_592),
        RawPin("win-arm64", ArchiveFormat::Zip, "181ebe431b90787113a9e4fc80d38ce86d37888a353a0386de44d2872e48cb97", 37_036_542, "00edc356a01d7fe586beebe7519bb1acdff9dd62064ce4cf12ff1ed4a8d1810e", 88_396_104),
        138 * MB,
    ),
];

fn format_ext(format: ArchiveFormat) -> &'static str {
    match format {
        ArchiveFormat::TarGz => "tar.gz",
        ArchiveFormat::Zip => "zip",
    }
}

fn uv_pin(raw: &RawPin) -> PinnedFile {
    let RawPin(triple, format, sha, size, program_sha, program_size) = *raw;
    let name = format!("uv-{triple}.{}", format_ext(format));
    let (member, program) = if format == ArchiveFormat::Zip {
        // The Windows archive holds the programs at its top
        ("uv.exe".to_owned(), "uv.exe".to_owned())
    } else {
        (format!("uv-{triple}/uv"), "uv".to_owned())
    };
    PinnedFile {
        name: "uv".to_owned(),
        version: UV_VERSION.to_owned(),
        url: format!("https://github.com/astral-sh/uv/releases/download/{UV_VERSION}/{name}"),
        sha256: sha.to_owned(),
        size,
        format,
        member,
        program,
        program_sha256: program_sha.to_owned(),
        program_size,
    }
}

fn node_pin(raw: &RawPin) -> PinnedFile {
    let RawPin(platform, format, sha, size, program_sha, program_size) = *raw;
    let dir = format!("node-{NODE_VERSION}-{platform}");
    let (member, program) = if format == ArchiveFormat::Zip {
        (format!("{dir}/node.exe"), "node.exe".to_owned())
    } else {
        // In bin/, so that folder can go on PATH for the Python converters that start `node`
        (format!("{dir}/bin/node"), "bin/node".to_owned())
    };
    PinnedFile {
        name: "node".to_owned(),
        version: NODE_VERSION.to_owned(),
        url: format!("https://nodejs.org/dist/{NODE_VERSION}/{dir}.{}", format_ext(format)),
        sha256: sha.to_owned(),
        size,
        format,
        member,
        program,
        program_sha256: program_sha.to_owned(),
        program_size,
    }
}

/// The pins for a system named as Go names it (`darwin/arm64`, see [`platform_key`]), or `None` when nothing is
/// pinned for it.
#[must_use]
pub fn pins_for(platform: &str) -> Option<PlatformPins> {
    RAW_PINS.iter().find(|(p, ..)| *p == platform).map(|(_, uv, node, python_approx)| PlatformPins { uv: uv_pin(uv), node: node_pin(node), python_approx: *python_approx })
}

/// The Go name (`<os>/<arch>`) of a system given by Rust's names (`std::env::consts::{OS, ARCH}`) or Go's.
#[must_use]
pub fn platform_key(os: &str, arch: &str) -> String {
    let os = match os {
        "macos" => "darwin",
        other => other,
    };
    let arch = match arch {
        "aarch64" => "arm64",
        "x86_64" => "amd64",
        other => other,
    };
    format!("{os}/{arch}")
}

/// Which of the toolchain's programs to run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tool {
    /// uv
    Uv,
    /// Node
    Node,
}

/// What the converter needs of the toolchain: its Python version and the hash of its requirements files.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ConverterNeeds<'a> {
    /// The Python version uv installs (`python.version` in the converter's manifest)
    pub python: &'a str,
    /// The hash of the converter's requirements files, so changed packages are fetched again
    pub packages: &'a str,
}

/// What `toolchain.json` records: what the last complete setup installed, so a newer launcher (other pins) or
/// converter (other packages) sets up again.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SetupRecord {
    /// uv's version
    pub uv: String,
    /// Node's version
    pub node: String,
    /// The Python version installed
    pub python: String,
    /// The hash of the requirements files whose packages were fetched
    pub packages: String,
}

/// What the Mods panel shows of the toolchain (the imports list's and the convert status's `toolchain`):
/// `{"state", "dir", "downloads"?, "pythonApproxBytes"?, "python"?}`, the optional ones left out when empty.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ToolchainInfo {
    /// [`STATE_READY`], [`STATE_MISSING`] or [`STATE_UNSUPPORTED`]
    pub state: &'static str,
    /// The toolchain folder
    pub dir: String,
    /// What a setup would download: the programs not already there as pinned
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub downloads: Vec<PinnedFile>,
    /// What uv fetches after them (Python and the converters' packages), roughly
    #[serde(rename = "pythonApproxBytes", skip_serializing_if = "is_zero")]
    pub python_approx: u64,
    /// The converter's Python version (left out without a converter)
    #[serde(skip_serializing_if = "String::is_empty")]
    pub python: String,
}

fn is_zero(n: &u64) -> bool {
    *n == 0
}

/// What went wrong setting up or running the toolchain.
#[derive(Debug)]
pub enum ToolchainError {
    /// A downloaded program that isn't the pinned one any more (changed, replaced, linked or gone); the name is
    /// `uv` or `node`
    ProgramChanged(String),
    /// A download whose bytes aren't the pinned ones
    HashMismatch {
        /// `uv` or `node`
        name: String,
        /// The SHA-256 the download had, in hex
        got: String,
    },
    /// A download or a pin refused before or while it was read (not https, too large, an unsafe path)
    Refused(String),
    /// No answer, or an answer other than 200
    Fetch(String),
    /// The job was cancelled
    Cancelled,
    /// Reading or writing the toolchain folder
    Io(String),
}

impl fmt::Display for ToolchainError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ProgramChanged(name) => write!(f, "{name} is not the program that was downloaded: download the converter's tools again"),
            Self::HashMismatch { name, got } => write!(f, "{name}: the download's SHA-256 is not the pinned one (got {got})"),
            Self::Refused(e) | Self::Fetch(e) | Self::Io(e) => write!(f, "{e}"),
            Self::Cancelled => write!(f, "cancelled"),
        }
    }
}

impl std::error::Error for ToolchainError {}

impl From<io::Error> for ToolchainError {
    fn from(e: io::Error) -> Self {
        Self::Io(e.to_string())
    }
}

/// A switch that stops a download or an unpacking: set it from anywhere, and the job ends with
/// [`ToolchainError::Cancelled`] and leaves nothing half-written. Dropping the job's future stops a download too,
/// but not an unpacking already under way on its blocking thread: that runs on, and what it leaves in a staging
/// folder goes at the next install. Use the switch to stop a job.
#[derive(Clone, Debug)]
pub struct Cancel(Arc<tokio::sync::watch::Sender<bool>>);

impl Default for Cancel {
    fn default() -> Self {
        Self(Arc::new(tokio::sync::watch::channel(false).0))
    }
}

impl Cancel {
    /// A switch not yet set.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Sets it.
    pub fn cancel(&self) {
        self.0.send_replace(true);
    }

    /// Whether it is set.
    #[must_use]
    pub fn is_cancelled(&self) -> bool {
        *self.0.borrow()
    }

    /// Waits until it is set.
    pub async fn cancelled(&self) {
        let mut rx = self.0.subscribe();
        // The sender lives as long as self, so this only ends once it is set
        let _ = rx.wait_for(|c| *c).await;
    }
}

/// How downloads are fetched: the client, the time limits and the size cap for a download with no pinned size.
#[derive(Clone)]
pub struct FetchConfig {
    /// The client the downloads go through
    pub client: HttpClient,
    /// How long to wait for an answer's head
    pub head_timeout: Duration,
    /// How long a whole download may take
    pub total_timeout: Duration,
    /// The most a download with no pinned size may take
    pub max_unpinned_bytes: u64,
    /// The most redirects followed
    pub max_redirects: usize,
    /// For tests only: also allows plain `http://` to a loopback address (127.0.0.1, ::1, localhost). Every other
    /// address is https only, redirects included.
    pub loopback_http_for_tests: bool,
}

impl FetchConfig {
    /// The launcher's limits on `client`, https only.
    #[must_use]
    pub fn new(client: HttpClient) -> Self {
        Self { client, head_timeout: HEAD_TIMEOUT, total_timeout: TOTAL_TIMEOUT, max_unpinned_bytes: MAX_UNPINNED_DOWNLOAD_BYTES, max_redirects: MAX_REDIRECTS, loopback_http_for_tests: false }
    }
}

/// Everything a [`Toolchain`] is made from.
#[derive(Clone)]
pub struct ToolchainConfig {
    /// The toolchain folder (`toolchain/` in the data folder)
    pub dir: PathBuf,
    /// What is pinned for this system; `None` where nothing is
    pub pins: Option<PlatformPins>,
    /// How the downloads are fetched
    pub fetch: FetchConfig,
    /// The most a program may take once unpacked
    pub max_program_bytes: u64,
}

impl ToolchainConfig {
    /// The launcher's settings for `dir` on `platform` (a Go name, see [`platform_key`]).
    #[must_use]
    pub fn new(dir: PathBuf, platform: &str, client: HttpClient) -> Self {
        Self { dir, pins: pins_for(platform), fetch: FetchConfig::new(client), max_program_bytes: MAX_PROGRAM_BYTES }
    }
}

/// What identifies a file found to be the pinned program, so the panel's status doesn't read it again while it is
/// unchanged: its size, time and identity (device and inode on unix, creation time on Windows).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Stamp {
    len: u64,
    modified: Option<SystemTime>,
    id: (u64, u64),
    created: Option<SystemTime>,
}

fn stamp(m: &fs::Metadata) -> Stamp {
    #[cfg(unix)]
    let (id, created) = {
        use std::os::unix::fs::MetadataExt;
        ((m.dev(), m.ino()), None)
    };
    #[cfg(not(unix))]
    let (id, created) = ((0, 0), m.created().ok());
    Stamp { len: m.len(), modified: m.modified().ok(), id, created }
}

/// The converter's toolchain: where the downloads live and what is pinned for this system.
pub struct Toolchain {
    dir: PathBuf,
    pins: PlatformPins,
    supported: bool,
    fetch: FetchConfig,
    max_program_bytes: u64,
    /// Each program last found to be the pinned one, for the panel's status (a run checks afresh)
    checked: Mutex<BTreeMap<PathBuf, Stamp>>,
}

impl Toolchain {
    /// The toolchain in `dir` for a system named by Rust's or Go's names (see [`platform_key`]).
    ///
    /// # Errors
    /// When the HTTPS client can't be made ([`net::client`]).
    pub fn new(dir: PathBuf, os: &str, arch: &str) -> Result<Self, rustls::Error> {
        Ok(Self::with_config(ToolchainConfig::new(dir, &platform_key(os, arch), net::client()?)))
    }

    /// The toolchain in `dir` for this computer.
    ///
    /// # Errors
    /// As [`Toolchain::new`].
    pub fn for_this_computer(dir: PathBuf) -> Result<Self, rustls::Error> {
        Self::new(dir, std::env::consts::OS, std::env::consts::ARCH)
    }

    /// The toolchain `config` describes. A relative folder is made absolute, so the programs' paths are.
    #[must_use]
    pub fn with_config(config: ToolchainConfig) -> Self {
        let dir = std::path::absolute(&config.dir).unwrap_or(config.dir);
        let supported = config.pins.is_some();
        Self { dir, pins: config.pins.unwrap_or_default(), supported, fetch: config.fetch, max_program_bytes: config.max_program_bytes, checked: Mutex::new(BTreeMap::new()) }
    }

    /// The toolchain folder.
    #[must_use]
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Whether this system has pins (else nothing can be set up).
    #[must_use]
    pub fn is_supported(&self) -> bool {
        self.supported
    }

    /// What is pinned (empty pins where [`Toolchain::is_supported`] is false).
    #[must_use]
    pub fn pins(&self) -> &PlatformPins {
        &self.pins
    }

    /// uv's then Node's pins, in the order a setup installs them.
    #[must_use]
    pub fn downloads(&self) -> [&PinnedFile; 2] {
        [&self.pins.uv, &self.pins.node]
    }

    /// `<dir>/<name>-<version>`: where one download's program goes.
    #[must_use]
    pub fn component_dir(&self, p: &PinnedFile) -> PathBuf {
        self.dir.join(format!("{}-{}", p.name, p.version))
    }

    fn program_path_of(&self, p: &PinnedFile) -> PathBuf {
        let mut path = self.component_dir(p);
        path.extend(p.program.split('/'));
        path
    }

    /// uv, once downloaded.
    #[must_use]
    pub fn uv_path(&self) -> PathBuf {
        self.program_path_of(&self.pins.uv)
    }

    /// Node, once downloaded.
    #[must_use]
    pub fn node_path(&self) -> PathBuf {
        self.program_path_of(&self.pins.node)
    }

    /// The path of `tool`.
    #[must_use]
    pub fn program_path(&self, tool: Tool) -> PathBuf {
        match tool {
            Tool::Uv => self.uv_path(),
            Tool::Node => self.node_path(),
        }
    }

    /// `toolchain.json`.
    #[must_use]
    pub fn state_file(&self) -> PathBuf {
        self.dir.join(STATE_FILE)
    }

    /// `python/`: the Pythons uv installs.
    #[must_use]
    pub fn python_dir(&self) -> PathBuf {
        self.dir.join("python")
    }

    /// `uv-cache/`: uv's cache, with the converters' packages.
    #[must_use]
    pub fn uv_cache_dir(&self) -> PathBuf {
        self.dir.join("uv-cache")
    }

    /// `downloads/`: archives while they are fetched and unpacked.
    #[must_use]
    pub fn downloads_dir(&self) -> PathBuf {
        self.dir.join("downloads")
    }

    fn wanted(conv: &ConverterNeeds<'_>) -> SetupRecord {
        SetupRecord { uv: UV_VERSION.to_owned(), node: NODE_VERSION.to_owned(), python: conv.python.to_owned(), packages: conv.packages.to_owned() }
    }

    /// Whether the toolchain is set up for this converter: both programs there and the pinned ones, and Python and
    /// its packages fetched for the converter's requirements. Cheap enough to poll: a program found to be the pinned
    /// one isn't read again while it is unchanged.
    #[must_use]
    pub fn ready(&self, conv: Option<&ConverterNeeds<'_>>) -> bool {
        let Some(conv) = conv else { return false };
        if !self.supported {
            return false;
        }
        let have = fs::read(self.state_file()).ok().and_then(|b| serde_json::from_slice::<SetupRecord>(&b).ok());
        if have.as_ref() != Some(&Self::wanted(conv)) {
            return false;
        }
        if !self.has_managed_python() || !non_empty_dir(&self.uv_cache_dir()) {
            return false;
        }
        self.check_program(&self.pins.uv, true).is_ok() && self.check_program(&self.pins.node, true).is_ok()
    }

    /// Whether `python/` holds at least one Python uv installed (looked at, not run, so polling stays cheap).
    fn has_managed_python(&self) -> bool {
        let Ok(entries) = fs::read_dir(self.python_dir()) else { return false };
        for e in entries.flatten() {
            let name = e.file_name();
            if name.to_string_lossy().starts_with('.') || !e.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            let base = e.path();
            for rel in [Path::new("bin").join("python3"), Path::new("bin").join("python"), PathBuf::from("python.exe")] {
                if fs::metadata(base.join(rel)).is_ok_and(|m| m.is_file()) {
                    return true;
                }
            }
        }
        false
    }

    /// Removes `toolchain.json`, `python/` and `uv-cache/`, so a repair sets up again from a clean start.
    ///
    /// # Errors
    /// When one of them is there and can't be removed.
    pub fn clear_python_state(&self) -> io::Result<()> {
        for p in [self.state_file(), self.python_dir(), self.uv_cache_dir()] {
            while_held(|| remove_any(&p))?;
        }
        Ok(())
    }

    /// Makes sure a downloaded program is the pinned one: a regular file (no link at it or on the way to it from its
    /// component folder) with the pinned size and SHA-256. With `cached`, a file already found to be the pinned one and
    /// unchanged since (the same file, size and time) isn't read again: the panel's status asks every second while a
    /// job runs. A run always checks afresh ([`Toolchain::verify_programs`]). It reads the whole program (Node is
    /// about 150 MB): call it off the async runtime's threads.
    ///
    /// # Errors
    /// [`ToolchainError::ProgramChanged`], or [`ToolchainError::Refused`] when nothing is pinned for the program.
    pub fn check_program(&self, p: &PinnedFile, cached: bool) -> Result<(), ToolchainError> {
        let dir = self.component_dir(p);
        let key = self.program_path_of(p);
        let prev = if cached { self.checked.lock().ok().and_then(|m| m.get(&key).copied()) } else { None };
        let result = verify_program(&dir, p, prev.as_ref());
        if let Ok(mut m) = self.checked.lock() {
            match &result {
                Ok(st) => {
                    m.insert(key, *st);
                }
                Err(_) => {
                    m.remove(&key);
                }
            }
        }
        result.map(|_| ())
    }

    /// Checks uv and Node afresh, as before every run of the converter's programs (the Python converters start
    /// `node` from PATH, so both are checked whichever is run).
    ///
    /// # Errors
    /// As [`Toolchain::check_program`].
    pub fn verify_programs(&self) -> Result<(), ToolchainError> {
        for p in self.downloads() {
            self.check_program(p, false)?;
        }
        Ok(())
    }

    /// What the Mods panel shows: the state, the folder, what a setup would download and what uv fetches after.
    #[must_use]
    pub fn info(&self, conv: Option<&ConverterNeeds<'_>>) -> ToolchainInfo {
        let dir = self.dir.to_string_lossy().into_owned();
        if !self.supported {
            return ToolchainInfo { state: STATE_UNSUPPORTED, dir, downloads: Vec::new(), python_approx: 0, python: String::new() };
        }
        let state = if self.ready(conv) { STATE_READY } else { STATE_MISSING };
        // One already there and still the pinned one (an earlier setup that stopped after it) isn't downloaded again
        let downloads = self.downloads().into_iter().filter(|p| self.check_program(p, true).is_err()).cloned().collect();
        ToolchainInfo { state, dir, downloads, python_approx: self.pins.python_approx, python: conv.map(|c| c.python.to_owned()).unwrap_or_default() }
    }

    /// Records that the setup for `conv` is complete (`toolchain.json`, written beside and moved into place).
    ///
    /// # Errors
    /// When it can't be written.
    pub fn mark_ready(&self, conv: &ConverterNeeds<'_>) -> io::Result<()> {
        let mut text = serde_json::to_string_pretty(&Self::wanted(conv)).map_err(io::Error::other)?;
        text.push('\n');
        let tmp = self.dir.join(format!("{STATE_FILE}.partial"));
        fs::write(&tmp, text)?;
        while_held(|| fs::rename(&tmp, self.state_file()))
    }

    /// Creates the toolchain folder for this user alone: what is in it is run, so no one else may write there (on
    /// Windows the folder is in the user's own profile, which other users can't write to).
    ///
    /// # Errors
    /// When it can't be made.
    pub fn make_dir(&self) -> io::Result<()> {
        make_private_dir(&self.dir)?;
        #[cfg(unix)]
        {
            // A folder an earlier version made 0755
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&self.dir, fs::Permissions::from_mode(0o700))?;
        }
        Ok(())
    }

    /// Downloads, verifies and unpacks one pinned program, unless the pinned program is already there. One that
    /// isn't (changed, replaced, linked) goes with its folder and is downloaded again. The archive's SHA-256 is
    /// checked before anything is unpacked; the program is unpacked into a staging folder, checked, and only then
    /// moved into place, so `<name>-<version>/` never holds a half-written or wrong program. `progress` is told the
    /// bytes downloaded so far.
    ///
    /// # Errors
    /// [`ToolchainError::HashMismatch`] for a download that isn't the pinned one, [`ToolchainError::Cancelled`],
    /// [`ToolchainError::Refused`] or [`ToolchainError::Fetch`] for a download refused or not answered,
    /// [`ToolchainError::ProgramChanged`] when the unpacked program isn't the pinned one, or
    /// [`ToolchainError::Io`].
    pub async fn install(&self, p: &PinnedFile, progress: &(dyn Fn(u64) + Send + Sync), cancel: &Cancel) -> Result<(), ToolchainError> {
        self.make_dir()?;
        if self.check_program_off_thread(p).await.is_ok() {
            return Ok(());
        }
        let dest = self.component_dir(p);
        remove_any(&dest)?;
        // What an earlier setup stopped in the middle of
        let stale = format!(".{}-{}.staging-", p.name, p.version);
        for e in fs::read_dir(&self.dir)?.flatten() {
            if e.file_name().to_string_lossy().starts_with(&stale) {
                remove_any(&e.path())?;
            }
        }
        let archive = fetch_verified(&self.fetch, p, &self.downloads_dir(), progress, cancel).await?;
        let _archive = RemoveOnDrop(archive.clone());
        let staging = self.dir.join(format!("{stale}{}", crate::random_hex(6)));
        let _staging = RemoveOnDrop(staging.clone());
        let (pin, max, flag, staged) = (p.clone(), self.max_program_bytes, cancel.clone(), staging.clone());
        tokio::task::spawn_blocking(move || {
            extract_program(&archive, &pin, &staged, max, &flag)?;
            verify_program(&staged, &pin, None)
        })
        .await
        .map_err(|e| ToolchainError::Io(e.to_string()))??;
        if cancel.is_cancelled() {
            return Err(ToolchainError::Cancelled);
        }
        remove_any(&dest)?;
        fs::rename(&staging, &dest)?;
        self.check_program_off_thread(p).await
    }

    /// [`Toolchain::check_program`] afresh, on a blocking thread.
    async fn check_program_off_thread(&self, p: &PinnedFile) -> Result<(), ToolchainError> {
        let (dir, pin) = (self.component_dir(p), p.clone());
        let result = tokio::task::spawn_blocking(move || verify_program(&dir, &pin, None)).await.map_err(|e| ToolchainError::Io(e.to_string()))?;
        let key = self.program_path_of(p);
        if let Ok(mut m) = self.checked.lock() {
            match &result {
                Ok(st) => {
                    m.insert(key, *st);
                }
                Err(_) => {
                    m.remove(&key);
                }
            }
        }
        result.map(|_| ())
    }

    /// The environment uv runs in: its cache, Python installs and settings in the toolchain folder, no config files
    /// of the player's, only the Pythons it installed itself, and the packages PyPI had on the pinned date.
    #[must_use]
    pub fn uv_env(&self) -> Vec<(OsString, OsString)> {
        let python = self.python_dir();
        let pairs: [(&str, OsString); 10] = [
            ("UV_CACHE_DIR", self.uv_cache_dir().into()),
            ("UV_PYTHON_INSTALL_DIR", python.clone().into()),
            ("UV_PYTHON_BIN_DIR", python.join("bin").into()),
            ("UV_TOOL_DIR", self.dir.join("uv-tools").into()),
            ("UV_NO_CONFIG", "1".into()),
            ("UV_PYTHON_PREFERENCE", "only-managed".into()),
            ("UV_EXCLUDE_NEWER", PYTHON_EXCLUDE_NEWER.into()),
            ("UV_NO_PROGRESS", "1".into()),
            ("UV_PYTHON_INSTALL_REGISTRY", "0".into()),
            ("UV_PYTHON_INSTALL_BIN", "0".into()),
        ];
        pairs.into_iter().map(|(k, v)| (k.into(), v)).collect()
    }

    /// The folders put first on PATH for the converter: Node's (the Python converters start `node`) and uv's.
    #[must_use]
    pub fn path_dirs(&self) -> Vec<PathBuf> {
        let parent = |p: PathBuf| p.parent().map(Path::to_path_buf).unwrap_or_default();
        vec![parent(self.node_path()), parent(self.uv_path())]
    }

    /// The environment the converter's programs get (`programEnv` in `launcher/jobs.go`): not the launcher's, so
    /// nothing of the player's (`NODE_OPTIONS`, `PYTHONPATH`, a uv config) changes what they do. PATH starts with
    /// [`Toolchain::path_dirs`]; what the system needs to start a program (its folders, the user's home and
    /// temporary folder, the language) is kept; `site` is where the converter asks for a hosted file first.
    #[must_use]
    pub fn program_env(&self, site: Option<&str>) -> Vec<(OsString, OsString)> {
        const KEEP: [&str; 22] = [
            "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "SYSTEMROOT", "windir", "SystemDrive", "ProgramData", "PATHEXT",
            "COMSPEC", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
        ];
        let mut env: Vec<(OsString, OsString)> = KEEP.iter().filter_map(|k| std::env::var_os(k).map(|v| (OsString::from(k), v))).collect();
        let separator = if cfg!(windows) { ";" } else { ":" };
        let mut path = OsString::new();
        let mut dirs: Vec<OsString> = self.path_dirs().into_iter().map(PathBuf::into_os_string).collect();
        if let Some(p) = std::env::var_os("PATH").filter(|p| !p.is_empty()) {
            dirs.push(p);
        }
        for (i, d) in dirs.iter().enumerate() {
            if i > 0 {
                path.push(separator);
            }
            path.push(d);
        }
        env.push(("PATH".into(), path));
        env.extend(self.uv_env());
        if let Some(site) = site.filter(|s| !s.is_empty()) {
            env.push(("LIBRECORSA_SITE".into(), site.into()));
        }
        for (k, v) in [("PYTHONDONTWRITEBYTECODE", "1"), ("PYTHONUTF8", "1"), ("PYTHONUNBUFFERED", "1"), ("NO_COLOR", "1")] {
            env.push((k.into(), v.into()));
        }
        env
    }

    /// The one way any of the toolchain's programs is run: uv and Node are checked afresh (a missing program, one
    /// whose bytes changed, or a link in its place is refused), then `tool` is made ready to start with `args`, each
    /// its own argument (never through a shell), in `dir`, with [`Toolchain::program_env`] as its whole environment
    /// and nothing on its input. The caller sets where its output goes and starts it. The check reads both programs
    /// (about 200 MB): call it off the async runtime's threads.
    ///
    /// # Errors
    /// As [`Toolchain::verify_programs`].
    pub fn command<I, S>(&self, tool: Tool, args: I, dir: &Path, site: Option<&str>) -> Result<Command, ToolchainError>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        self.verify_programs()?;
        let mut cmd = Command::new(self.program_path(tool));
        cmd.args(args).current_dir(dir).env_clear().envs(self.program_env(site)).stdin(Stdio::null());
        Ok(cmd)
    }
}

/// How long [`while_held`] goes on trying.
const HELD_FOR: Duration = Duration::from_secs(3);
/// How long it waits between two tries.
const HELD_STEP: Duration = Duration::from_millis(50);

/// Runs `f`, a file's removal or renaming, again for a while when it fails: on Windows either is refused while anything
/// has the file open, as a virus scanner has each new one for a moment, and the launcher's own reading of it. Anywhere
/// else, and when the file isn't there, the first answer is the answer.
///
/// # Errors
/// `f`'s last one.
pub fn while_held<T>(mut f: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    let end = Instant::now() + HELD_FOR;
    loop {
        match f() {
            Err(e) if cfg!(windows) && e.kind() != io::ErrorKind::NotFound && Instant::now() < end => std::thread::sleep(HELD_STEP),
            other => return other,
        }
    }
}

/// Removes a file, a link (never what it leads to) or a folder with everything in it; one not there is fine.
fn remove_any(path: &Path) -> io::Result<()> {
    let m = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    let result = if m.is_dir() {
        fs::remove_dir_all(path)
    } else if m.file_type().is_symlink() {
        // A link to a folder on Windows goes as a folder
        fs::remove_file(path).or_else(|_| fs::remove_dir(path))
    } else {
        fs::remove_file(path)
    };
    match result {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// Removes its path (file or folder) when dropped, whether the job finished, failed or was dropped.
struct RemoveOnDrop(PathBuf);

impl Drop for RemoveOnDrop {
    fn drop(&mut self) {
        let _ = remove_any(&self.0);
    }
}

fn make_private_dir(dir: &Path) -> io::Result<()> {
    let mut b = fs::DirBuilder::new();
    b.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        b.mode(0o700);
    }
    b.create(dir)
}

fn non_empty_dir(dir: &Path) -> bool {
    fs::read_dir(dir).is_ok_and(|mut it| it.next().is_some())
}

fn decode_sha256(hex: &str) -> Option<[u8; 32]> {
    let b = hex.as_bytes();
    if b.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, pair) in b.chunks(2).enumerate() {
        let s = std::str::from_utf8(pair).ok()?;
        out[i] = u8::from_str_radix(s, 16).ok()?;
    }
    Some(out)
}

fn to_hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Compares two hashes in time that doesn't depend on where they differ.
fn equal_bytes(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

/// Checks the program `p` in `dir` (its component folder or a staging folder): the folder and each folder on the way
/// a real folder, the program a regular file (each looked at as it is, so a link anywhere is refused, not followed),
/// the file opened the same one looked at, with the pinned size and SHA-256. With `cached` the stamp of an earlier
/// check, a file with the same stamp isn't read again.
fn verify_program(dir: &Path, p: &PinnedFile, cached: Option<&Stamp>) -> Result<Stamp, ToolchainError> {
    let want = decode_sha256(&p.program_sha256).filter(|_| p.program_size > 0 && is_safe_archive_path(&p.program)).ok_or_else(|| ToolchainError::Refused(format!("{}: no pinned SHA-256 for the program", p.name)))?;
    let changed = || ToolchainError::ProgramChanged(p.name.clone());
    if !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()) {
        return Err(changed());
    }
    let segs: Vec<&str> = p.program.split('/').collect();
    let mut path = dir.to_path_buf();
    let mut walked = None;
    for (i, seg) in segs.iter().enumerate() {
        path.push(seg);
        let m = fs::symlink_metadata(&path).map_err(|_| changed())?;
        let last = i + 1 == segs.len();
        if (last && !m.file_type().is_file()) || (!last && !m.file_type().is_dir()) {
            return Err(changed());
        }
        if last {
            walked = Some(m);
        }
    }
    let walked = walked.ok_or_else(changed)?;
    let mut f = fs::File::open(&path).map_err(|_| changed())?;
    let info = f.metadata().map_err(|_| changed())?;
    let st = stamp(&info);
    // The file opened is the one looked at: not swapped for a link between the two
    if !info.is_file() || info.len() != p.program_size || st.id != stamp(&walked).id || st.created != stamp(&walked).created {
        return Err(changed());
    }
    if cached == Some(&st) {
        return Ok(st);
    }
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    let mut limited = (&mut f).take(p.program_size + 1);
    loop {
        let n = match limited.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(ToolchainError::Io(format!("{}: {e}", p.name))),
        };
        h.update(&buf[..n]);
    }
    if !equal_bytes(&h.finalize(), &want) {
        return Err(changed());
    }
    Ok(st)
}

/// Whether `url` may be fetched: `https://`, or with `loopback_http` `http://` to a loopback address.
fn allowed_url(url: &str, loopback_http: bool) -> bool {
    let Ok(uri) = url.parse::<hyper::Uri>() else { return false };
    if uri.host().is_none_or(str::is_empty) {
        return false;
    }
    match uri.scheme_str() {
        Some("https") => true,
        Some("http") => loopback_http && matches!(uri.host(), Some("127.0.0.1" | "localhost" | "[::1]" | "::1")),
        _ => false,
    }
}

/// Where a redirect from `current` to `location` goes: a full address, or a path on the same server. Only to an
/// address [`allowed_url`] allows.
fn redirect_target(current: &str, location: &str, loopback_http: bool) -> Result<String, ToolchainError> {
    let refused = || ToolchainError::Refused(format!("refused a redirect to {location}: only https"));
    let next = if location.contains("://") {
        location.to_owned()
    } else if location.starts_with('/') && !location.starts_with("//") {
        let uri = current.parse::<hyper::Uri>().map_err(|_| refused())?;
        match (uri.scheme_str(), uri.authority()) {
            (Some(s), Some(a)) => format!("{s}://{a}{location}"),
            _ => return Err(refused()),
        }
    } else {
        return Err(refused());
    };
    if allowed_url(&next, loopback_http) { Ok(next) } else { Err(refused()) }
}

/// Downloads `p` into a new file in `dir` (made this user's alone), checks its size and SHA-256 against the pins, and
/// returns the file's path. Redirects are followed only to other `https://` addresses. `progress` is told the bytes so
/// far. A download that fails, doesn't match or is cancelled (or whose future is dropped) leaves nothing behind. The
/// launcher's update can be fetched this way too.
///
/// # Errors
/// [`ToolchainError::Refused`] (not https, a pin that isn't one, larger than pinned or allowed),
/// [`ToolchainError::Fetch`] (no answer, an answer other than 200, too slow), [`ToolchainError::HashMismatch`],
/// [`ToolchainError::Cancelled`] or [`ToolchainError::Io`].
pub async fn fetch_verified(fetch: &FetchConfig, p: &PinnedFile, dir: &Path, progress: &(dyn Fn(u64) + Send + Sync), cancel: &Cancel) -> Result<PathBuf, ToolchainError> {
    if !allowed_url(&p.url, fetch.loopback_http_for_tests) {
        return Err(ToolchainError::Refused(format!("{}: only https downloads", p.url)));
    }
    let want = decode_sha256(&p.sha256).ok_or_else(|| ToolchainError::Refused(format!("{}: the pinned SHA-256 is not one", p.name)))?;
    if cancel.is_cancelled() {
        return Err(ToolchainError::Cancelled);
    }
    let work = fetch_into(fetch, p, dir, &want, progress, cancel);
    tokio::select! {
        r = tokio::time::timeout(fetch.total_timeout, work) => r.unwrap_or_else(|_| Err(ToolchainError::Fetch(format!("{}: not downloaded in time", p.name)))),
        () = cancel.cancelled() => Err(ToolchainError::Cancelled),
    }
}

async fn fetch_into(fetch: &FetchConfig, p: &PinnedFile, dir: &Path, want: &[u8; 32], progress: &(dyn Fn(u64) + Send + Sync), cancel: &Cancel) -> Result<PathBuf, ToolchainError> {
    let fetch_err = |e: net::FetchError| ToolchainError::Fetch(format!("{}: {e}", p.name));
    let mut url = p.url.clone();
    let mut hops = 0;
    let res = loop {
        let res = net::get(&fetch.client, &url, &[("accept-encoding", "identity")], fetch.head_timeout).await.map_err(fetch_err)?;
        if res.status().is_redirection()
            && let Some(location) = res.headers().get(hyper::header::LOCATION)
        {
            hops += 1;
            if hops > fetch.max_redirects {
                return Err(ToolchainError::Refused(format!("{}: too many redirects", p.name)));
            }
            url = redirect_target(&url, location.to_str().unwrap_or_default(), fetch.loopback_http_for_tests)?;
            continue;
        }
        break res;
    };
    if res.status() != hyper::StatusCode::OK {
        return Err(ToolchainError::Fetch(format!("{}: {} answered {}", p.name, p.url, res.status())));
    }
    let offered = res.headers().get(hyper::header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok());
    if let Some(n) = offered
        && n > 0
        && p.size > 0
        && n != p.size
    {
        return Err(ToolchainError::Refused(format!("{}: {n} bytes offered, {} pinned", p.name, p.size)));
    }
    make_private_dir(dir)?;
    let path = dir.join(format!("{}-{}.download", p.name, crate::random_hex(8)));
    let mut guard = RemoveOnDrop(path.clone());
    let mut opts = tokio::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);
    // Declared after the guard, so it is closed before the guard removes the file
    let mut file = opts.open(&path).await?;
    let limit = if p.size > 0 { p.size } else { fetch.max_unpinned_bytes };
    let mut h = Sha256::new();
    let mut done: u64 = 0;
    let mut body = res.into_body();
    while let Some(frame) = body.frame().await {
        if cancel.is_cancelled() {
            return Err(ToolchainError::Cancelled);
        }
        let frame = frame.map_err(|e| ToolchainError::Fetch(format!("{}: {}", p.name, net::error_chain(&e))))?;
        let Ok(data) = frame.into_data() else { continue };
        done += data.len() as u64;
        // One byte past the pinned size is enough to know it isn't the pinned file
        if done > limit {
            return Err(ToolchainError::Refused(format!("{}: larger than the pinned {limit} bytes", p.name)));
        }
        file.write_all(&data).await?;
        h.update(&data);
        progress(done);
    }
    if p.size > 0 && done != p.size {
        return Err(ToolchainError::Refused(format!("{}: {done} bytes received, {} pinned", p.name, p.size)));
    }
    let got = h.finalize();
    if !equal_bytes(&got, want) {
        return Err(ToolchainError::HashMismatch { name: p.name.clone(), got: to_hex(&got) });
    }
    file.flush().await?;
    file.sync_all().await?;
    drop(file);
    guard.0 = PathBuf::new();
    Ok(path)
}

/// Copies at most `max` bytes from `r` to `w`, stopping when `cancel` is set.
fn copy_capped(r: &mut dyn Read, w: &mut dyn Write, max: u64, what: &str, cancel: &Cancel) -> Result<(), ToolchainError> {
    let mut buf = vec![0u8; 256 * 1024];
    let mut n: u64 = 0;
    loop {
        if cancel.is_cancelled() {
            return Err(ToolchainError::Cancelled);
        }
        let k = match r.read(&mut buf) {
            Ok(0) => return Ok(()),
            Ok(k) => k,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(ToolchainError::Io(format!("{what}: {e}"))),
        };
        n += k as u64;
        if n > max {
            return Err(ToolchainError::Refused(format!("{what} is larger than {max} bytes")));
        }
        w.write_all(&buf[..k])?;
    }
}

/// Takes the pinned program, and only it, out of a verified archive into `dest/<p.program>`, at most `max` bytes.
/// The member must be a regular file at exactly its pinned path: links, devices and every other entry are passed
/// over, so nothing is written outside `dest`. It is written beside its final name and moved into place, made
/// runnable by this user alone.
pub(crate) fn extract_program(archive: &Path, p: &PinnedFile, dest: &Path, max: u64, cancel: &Cancel) -> Result<(), ToolchainError> {
    if !is_safe_archive_path(&p.member) || !is_safe_archive_path(&p.program) {
        return Err(ToolchainError::Refused(format!("{}: unsafe pinned path", p.name)));
    }
    let mut target = dest.to_path_buf();
    target.extend(p.program.split('/'));
    let parent = target.parent().map(Path::to_path_buf).unwrap_or_else(|| dest.to_path_buf());
    make_private_dir(&parent)?;
    let tmp = parent.join(format!("{}.partial", target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()));
    let mut placed = RemoveOnDrop(tmp.clone());
    let write = |r: &mut dyn Read| -> Result<(), ToolchainError> {
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o700);
        }
        let mut out = opts.open(&tmp)?;
        copy_capped(r, &mut out, max, &p.member, cancel)?;
        out.sync_all()?;
        Ok(())
    };
    let mut found = false;
    match p.format {
        ArchiveFormat::TarGz => {
            let f = fs::File::open(archive)?;
            let mut tr = tar::Archive::new(flate2::read::MultiGzDecoder::new(io::BufReader::new(f)));
            for entry in tr.entries()? {
                let mut e = entry?;
                let name_ok = std::str::from_utf8(&e.path_bytes()).is_ok_and(|n| is_safe_archive_path(n) && n == p.member);
                if !name_ok || e.header().entry_type() != tar::EntryType::Regular {
                    continue;
                }
                write(&mut e)?;
                found = true;
                break;
            }
        }
        ArchiveFormat::Zip => {
            let f = fs::File::open(archive)?;
            let mut zr = zip::ZipArchive::new(io::BufReader::new(f)).map_err(|e| ToolchainError::Io(format!("{}: {e}", p.name)))?;
            for i in 0..zr.len() {
                let matches = {
                    let zf = zr.by_index_raw(i).map_err(|e| ToolchainError::Io(format!("{}: {e}", p.name)))?;
                    let regular = zf.is_file() && zf.unix_mode().is_none_or(|m| m & 0o170_000 == 0 || m & 0o170_000 == 0o100_000);
                    regular && std::str::from_utf8(zf.name_raw()).is_ok_and(|n| is_safe_archive_path(n) && n == p.member)
                };
                if !matches {
                    continue;
                }
                let mut zf = zr.by_index(i).map_err(|e| ToolchainError::Io(format!("{}: {e}", p.name)))?;
                write(&mut zf)?;
                found = true;
                break;
            }
        }
    }
    if !found {
        return Err(ToolchainError::Refused(format!("{}: {} is not in the archive", p.name, p.member)));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o700))?;
    }
    fs::rename(&tmp, &target)?;
    placed.0 = PathBuf::new();
    Ok(())
}

/// Whether an archive member's name stays inside the folder it is unpacked to: relative, forward slashes, no `.`,
/// `..` or empty segment, no drive letter or control character.
#[must_use]
pub fn is_safe_archive_path(name: &str) -> bool {
    if name.is_empty() || name.len() > 512 || name.starts_with('/') || name.contains(['\\', ':']) {
        return false;
    }
    if name.chars().any(|c| (c as u32) < 0x20 || c == '\u{7f}') {
        return false;
    }
    name.strip_suffix('/').unwrap_or(name).split('/').all(|seg| !seg.is_empty() && seg != "." && seg != "..")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    struct Temp(PathBuf);

    impl Temp {
        fn new(tag: &str) -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let k = NEXT.fetch_add(1, Ordering::SeqCst);
            let dir = std::env::temp_dir().join(format!("lc-toolchain-{tag}-{}-{k}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn sha(b: &[u8]) -> String {
        to_hex(&Sha256::digest(b))
    }

    fn pin_program(p: &mut PinnedFile, b: &[u8]) {
        p.program_sha256 = sha(b);
        p.program_size = b.len() as u64;
    }

    fn write_files(dir: &Path, files: &[(&str, &str)]) {
        for (name, body) in files {
            let p = dir.join(name);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, body).unwrap();
        }
    }

    /// A tar.gz of entries in order; content starting with "->" is a symlink to the rest. Names are written as they
    /// are, so entries that climb out can be packed.
    fn tar_gz(entries: &[(&str, &str)]) -> Vec<u8> {
        let gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::none());
        let mut b = tar::Builder::new(gz);
        for (name, body) in entries {
            let mut h = tar::Header::new_old();
            let raw = &mut h.as_old_mut().name;
            raw[..name.len()].copy_from_slice(name.as_bytes());
            if let Some(target) = body.strip_prefix("->") {
                h.set_entry_type(tar::EntryType::Symlink);
                h.set_mode(0o777);
                h.set_size(0);
                h.set_link_name_literal(target).unwrap();
                h.set_cksum();
                b.append(&h, io::empty()).unwrap();
            } else {
                h.set_entry_type(tar::EntryType::Regular);
                h.set_mode(0o755);
                h.set_size(body.len() as u64);
                h.set_cksum();
                b.append(&h, body.as_bytes()).unwrap();
            }
        }
        b.into_inner().unwrap().finish().unwrap()
    }

    fn zip_of(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut w = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, body) in entries {
            w.start_file(*name, opts).unwrap();
            w.write_all(body.as_bytes()).unwrap();
        }
        w.finish().unwrap().into_inner()
    }

    fn toolchain(dir: &Path, platform: &str) -> Toolchain {
        Toolchain::with_config(ToolchainConfig::new(dir.to_path_buf(), platform, net::client().unwrap()))
    }

    #[test]
    fn safe_archive_paths() {
        for p in ["uv", "uv-x/uv", "node-v26/bin/node", "dir/"] {
            assert!(is_safe_archive_path(p), "{p:?} refused");
        }
        for p in ["", "/etc/passwd", "../x", "a/../../x", "a//b", "a\\b", "C:/x", "a/./b", "a\0b", "a\x7fb"] {
            assert!(!is_safe_archive_path(p), "{p:?} allowed");
        }
        assert!(!is_safe_archive_path(&"a".repeat(513)));
    }

    #[test]
    fn pins_are_well_formed() {
        for platform in PLATFORMS {
            let pins = pins_for(platform).unwrap_or_else(|| panic!("no pins for {platform}"));
            for p in [&pins.uv, &pins.node] {
                assert!(p.url.starts_with("https://"), "{platform} {}: {}", p.name, p.url);
                assert!(allowed_url(&p.url, false), "{}", p.url);
                for h in [&p.sha256, &p.program_sha256] {
                    assert!(h.len() == 64 && h.bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()), "{platform} {}: {h}", p.name);
                    assert!(decode_sha256(h).is_some());
                }
                assert!(p.size > 0 && p.program_size > 0 && p.program_size <= MAX_PROGRAM_BYTES, "{platform} {}", p.name);
                assert!(is_safe_archive_path(&p.member) && is_safe_archive_path(&p.program), "{platform} {}", p.name);
                assert_eq!(platform.starts_with("windows"), p.program.ends_with(".exe"), "{platform} {}", p.name);
                assert_eq!(platform.starts_with("windows"), p.format == ArchiveFormat::Zip);
            }
            assert!(pins.python_approx > 0, "{platform}");
        }
        let uv = pins_for("darwin/arm64").unwrap().uv;
        assert_eq!(uv.url, "https://github.com/astral-sh/uv/releases/download/0.13.9/uv-aarch64-apple-darwin.tar.gz");
        assert_eq!((uv.member.as_str(), uv.program.as_str()), ("uv-aarch64-apple-darwin/uv", "uv"));
        let node = pins_for("windows/amd64").unwrap().node;
        assert_eq!(node.url, "https://nodejs.org/dist/v26.13.1/node-v26.13.1-win-x64.zip");
        assert_eq!((node.member.as_str(), node.program.as_str()), ("node-v26.13.1-win-x64/node.exe", "node.exe"));
        let node = pins_for("linux/arm64").unwrap().node;
        assert_eq!((node.member.as_str(), node.program.as_str()), ("node-v26.13.1-linux-arm64/bin/node", "bin/node"));
        let t = Temp::new("pins");
        for platform in ["linux/arm64", "windows/arm64"] {
            let tc = toolchain(&t.0, platform);
            assert!(tc.is_supported());
            assert_eq!(tc.info(None).state, STATE_MISSING, "{platform}");
        }
        assert_eq!(toolchain(&t.0, "linux/riscv64").info(None).state, STATE_UNSUPPORTED);
    }

    #[test]
    fn platform_keys() {
        assert_eq!(platform_key("macos", "aarch64"), "darwin/arm64");
        assert_eq!(platform_key("darwin", "arm64"), "darwin/arm64");
        assert_eq!(platform_key("linux", "x86_64"), "linux/amd64");
        assert_eq!(platform_key("windows", "aarch64"), "windows/arm64");
        assert_eq!(platform_key("linux", "riscv64"), "linux/riscv64");
        // The computer the tests run on is one a release is built for
        assert!(pins_for(&platform_key(std::env::consts::OS, std::env::consts::ARCH)).is_some());
    }

    #[test]
    fn urls_and_redirects() {
        assert!(allowed_url("https://nodejs.org/dist/x.tar.gz", false));
        assert!(!allowed_url("http://nodejs.org/dist/x.tar.gz", false));
        assert!(!allowed_url("http://127.0.0.1:1/x", false));
        assert!(allowed_url("http://127.0.0.1:1/x", true));
        assert!(allowed_url("http://[::1]:1/x", true));
        // Loopback only, even in tests
        assert!(!allowed_url("http://example.invalid/uv.tar.gz", true));
        assert!(!allowed_url("ftp://example.com/x", true));
        assert!(!allowed_url("file:///etc/passwd", true));
        assert!(!allowed_url("https:///x", true));

        assert_eq!(redirect_target("https://github.com/a", "https://objects.example.com/b?x=1", false).unwrap(), "https://objects.example.com/b?x=1");
        assert_eq!(redirect_target("https://github.com/a", "/b", false).unwrap(), "https://github.com/b");
        let refused = |r: Result<String, ToolchainError>| matches!(r, Err(ToolchainError::Refused(m)) if m.contains("only https"));
        assert!(refused(redirect_target("https://github.com/a", "http://example.invalid/uv.tar.gz", false)));
        assert!(refused(redirect_target("http://127.0.0.1:9/a", "http://example.invalid/uv.tar.gz", true)));
        assert!(refused(redirect_target("https://github.com/a", "//evil.example/b", false)));
        assert!(refused(redirect_target("https://github.com/a", "b", false)));
        assert!(refused(redirect_target("https://github.com/a", "file:///etc/passwd", false)));
    }

    #[test]
    fn extract_program_refuses_tricks() {
        let t = Temp::new("extract");
        let write = |name: &str, b: &[u8]| {
            let p = t.0.join(name);
            fs::write(&p, b).unwrap();
            p
        };
        let cancel = Cancel::new();
        let pin = PinnedFile { name: "node".into(), format: ArchiveFormat::TarGz, member: "node-v1/bin/node".into(), program: "bin/node".into(), ..PinnedFile::default() };

        // The member as a link (to a file outside) is passed over, as are entries that climb out
        let tricky = write("tricky.tar.gz", &tar_gz(&[("../../escape", "evil"), ("/abs/evil", "evil"), ("node-v1/bin/node", "->/etc/passwd")]));
        let dest = t.0.join("out");
        assert!(extract_program(&tricky, &pin, &dest, MAX_PROGRAM_BYTES, &cancel).is_err(), "a link was taken for the program");
        assert!(fs::symlink_metadata(t.0.join("escape")).is_err(), "an entry climbed out");
        assert!(fs::symlink_metadata(dest.join("bin").join("node")).is_err(), "the link was written");
        assert!(fs::symlink_metadata(dest.join("bin").join("node.partial")).is_err(), "a partial file is left");

        // A pinned path that climbs out is refused before anything is read
        let climb = PinnedFile { program: "../node".into(), ..pin.clone() };
        let ok = write("ok.tar.gz", &tar_gz(&[("node-v1/bin/node", "binary")]));
        assert!(matches!(extract_program(&ok, &climb, &dest, MAX_PROGRAM_BYTES, &cancel), Err(ToolchainError::Refused(_))));
        let climb_member = PinnedFile { member: "../node-v1/bin/node".into(), ..pin.clone() };
        assert!(matches!(extract_program(&ok, &climb_member, &dest, MAX_PROGRAM_BYTES, &cancel), Err(ToolchainError::Refused(_))));
        extract_program(&ok, &pin, &dest, MAX_PROGRAM_BYTES, &cancel).unwrap();
        assert_eq!(fs::read_to_string(dest.join("bin").join("node")).unwrap(), "binary");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(dest.join("bin").join("node")).unwrap().permissions().mode() & 0o777, 0o700);
        }

        // A member missing from the archive
        let other = PinnedFile { member: "node-v1/bin/other".into(), ..pin.clone() };
        assert!(matches!(extract_program(&ok, &other, &t.0.join("none"), MAX_PROGRAM_BYTES, &cancel), Err(ToolchainError::Refused(m)) if m.contains("not in the archive")));

        // The same for a zip (Windows)
        let zpin = PinnedFile { name: "node".into(), format: ArchiveFormat::Zip, member: "node-v1/node.exe".into(), program: "node.exe".into(), ..PinnedFile::default() };
        let z = write("n.zip", &zip_of(&[("../evil.exe", "evil"), ("node-v1/node.exe", "exe")]));
        let zdest = t.0.join("zout");
        extract_program(&z, &zpin, &zdest, MAX_PROGRAM_BYTES, &cancel).unwrap();
        assert_eq!(fs::read_to_string(zdest.join("node.exe")).unwrap(), "exe");
        assert!(fs::symlink_metadata(t.0.join("evil.exe")).is_err(), "zip: an entry climbed out");
        assert_eq!(fs::read_dir(&zdest).unwrap().count(), 1);
    }

    #[test]
    fn extract_program_size_cap_and_cancel() {
        let t = Temp::new("cap");
        let pin = PinnedFile { name: "uv".into(), format: ArchiveFormat::TarGz, member: "uv-test/uv".into(), program: "uv".into(), ..PinnedFile::default() };
        let archive = t.0.join("uv.tar.gz");
        fs::write(&archive, tar_gz(&[("uv-test/uv", &"x".repeat(1000))])).unwrap();
        let dest = t.0.join("out");
        let r = extract_program(&archive, &pin, &dest, 999, &Cancel::new());
        assert!(matches!(r, Err(ToolchainError::Refused(ref m)) if m.contains("larger than 999")), "{r:?}");
        assert_eq!(fs::read_dir(&dest).unwrap().count(), 0, "something was left");
        extract_program(&archive, &pin, &dest, 1000, &Cancel::new()).unwrap();

        let zpin = PinnedFile { format: ArchiveFormat::Zip, member: "uv.exe".into(), program: "uv.exe".into(), ..pin.clone() };
        let z = t.0.join("uv.zip");
        fs::write(&z, zip_of(&[("uv.exe", &"x".repeat(1000))])).unwrap();
        assert!(matches!(extract_program(&z, &zpin, &t.0.join("zout"), 10, &Cancel::new()), Err(ToolchainError::Refused(_))));

        let cancel = Cancel::new();
        cancel.cancel();
        assert!(matches!(extract_program(&archive, &pin, &t.0.join("cancelled"), MAX_PROGRAM_BYTES, &cancel), Err(ToolchainError::Cancelled)));
        assert_eq!(fs::read_dir(t.0.join("cancelled")).unwrap().count(), 0);
    }

    #[test]
    fn toolchain_ready() {
        let t = Temp::new("ready");
        let mut tc = toolchain(&t.0, "darwin/arm64");
        pin_program(&mut tc.pins.uv, b"x");
        pin_program(&mut tc.pins.node, b"x");
        let mut conv = ConverterNeeds { python: "3.14", packages: "abc" };
        assert!(!tc.ready(Some(&conv)) && tc.info(Some(&conv)).state == STATE_MISSING && tc.info(Some(&conv)).downloads.len() == 2, "ready before anything was downloaded");
        assert!(!tc.ready(None));
        write_files(&tc.component_dir(&tc.pins.uv), &[("uv", "x")]);
        write_files(&tc.component_dir(&tc.pins.node), &[("bin/node", "x")]);
        assert!(tc.info(Some(&conv)).downloads.is_empty(), "would download again");
        assert!(!tc.ready(Some(&conv)), "ready before Python was fetched");
        tc.mark_ready(&conv).unwrap();
        // toolchain.json alone is not enough when python/ or uv-cache/ is missing or empty
        assert!(!tc.ready(Some(&conv)) && tc.info(Some(&conv)).state == STATE_MISSING);
        fs::create_dir_all(tc.python_dir()).unwrap();
        fs::create_dir_all(tc.uv_cache_dir()).unwrap();
        assert!(!tc.ready(Some(&conv)), "ready when python/ and uv-cache/ are empty");
        // python/ has a folder without a managed Python
        write_files(&tc.python_dir(), &[("cpython-3.14-test/README", "no binary")]);
        write_files(&tc.uv_cache_dir(), &[("wheels/placeholder", "ok")]);
        assert!(!tc.ready(Some(&conv)), "ready when python/ has no managed Python");
        write_files(&tc.python_dir(), &[("cpython-3.14-test/bin/python3", "py")]);
        assert!(tc.ready(Some(&conv)) && tc.info(Some(&conv)).state == STATE_READY);
        // Deleting uv-cache/ flips it back to missing
        fs::remove_dir_all(tc.uv_cache_dir()).unwrap();
        assert!(!tc.ready(Some(&conv)) && tc.info(Some(&conv)).state == STATE_MISSING);
        write_files(&tc.uv_cache_dir(), &[("wheels/placeholder", "ok")]);
        // Deleting python/ too; the Windows python.exe layout also counts
        fs::remove_dir_all(tc.python_dir()).unwrap();
        assert!(!tc.ready(Some(&conv)));
        write_files(&tc.python_dir(), &[("cpython-3.14-win/python.exe", "py")]);
        assert!(tc.ready(Some(&conv)), "not ready with the Windows python.exe layout");
        // A converter with other packages sets up again
        conv.packages = "def";
        assert!(!tc.ready(Some(&conv)));
        // A repair clears toolchain.json, python/ and uv-cache/, and keeps the programs
        tc.clear_python_state().unwrap();
        assert!(!tc.state_file().exists() && !tc.python_dir().exists() && !tc.uv_cache_dir().exists());
        assert!(tc.uv_path().exists() && tc.node_path().exists());
        tc.clear_python_state().unwrap();
    }

    #[test]
    fn state_file_and_info_json() {
        let t = Temp::new("json");
        let tc = toolchain(&t.0, "darwin/arm64");
        let conv = ConverterNeeds { python: "3.14", packages: "abc" };
        tc.make_dir().unwrap();
        tc.mark_ready(&conv).unwrap();
        assert_eq!(fs::read_to_string(tc.state_file()).unwrap(), "{\n  \"uv\": \"0.13.9\",\n  \"node\": \"v26.13.1\",\n  \"python\": \"3.14\",\n  \"packages\": \"abc\"\n}\n");
        assert!(!t.0.join("toolchain.json.partial").exists());

        let v = serde_json::to_value(tc.info(Some(&conv))).unwrap();
        let keys: Vec<&String> = v.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["dir", "downloads", "python", "pythonApproxBytes", "state"]);
        assert_eq!(v["state"], "missing");
        assert_eq!(v["python"], "3.14");
        assert_eq!(v["pythonApproxBytes"], 135 * MB);
        assert_eq!(v["downloads"][0], serde_json::json!({"name": "uv", "version": "0.13.9", "url": tc.pins.uv.url, "sha256": tc.pins.uv.sha256, "bytes": 14_554_974}));
        assert_eq!(v["downloads"][1]["name"], "node");
        // Without a converter there is no python
        assert!(serde_json::to_value(tc.info(None)).unwrap().get("python").is_none());
        let unsupported = serde_json::to_value(toolchain(&t.0, "plan9/386").info(Some(&conv))).unwrap();
        assert_eq!(unsupported, serde_json::json!({"state": "unsupported", "dir": tc.dir().to_string_lossy()}));
    }

    #[test]
    fn environment() {
        let t = Temp::new("env");
        let tc = toolchain(&t.0, "linux/amd64");
        let uv: Vec<(String, String)> = tc.uv_env().into_iter().map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned())).collect();
        let dir = tc.dir().to_string_lossy().into_owned();
        let sep = std::path::MAIN_SEPARATOR;
        assert_eq!(uv[0], ("UV_CACHE_DIR".into(), format!("{dir}{sep}uv-cache")));
        assert_eq!(uv[2], ("UV_PYTHON_BIN_DIR".into(), format!("{dir}{sep}python{sep}bin")));
        assert_eq!(uv[6], ("UV_EXCLUDE_NEWER".into(), PYTHON_EXCLUDE_NEWER.into()));
        assert_eq!(uv.len(), 10);
        assert_eq!(tc.path_dirs(), [tc.component_dir(&tc.pins.node).join("bin"), tc.component_dir(&tc.pins.uv)]);
        let env = tc.program_env(Some("https://librecorsa.org"));
        let get = |k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.to_string_lossy().into_owned());
        assert!(get("PATH").unwrap().starts_with(&tc.path_dirs()[0].to_string_lossy().into_owned()));
        assert_eq!(get("LIBRECORSA_SITE").as_deref(), Some("https://librecorsa.org"));
        assert_eq!(get("UV_NO_CONFIG").as_deref(), Some("1"));
        assert_eq!(get("PYTHONDONTWRITEBYTECODE").as_deref(), Some("1"));
        assert!(get("CARGO_PKG_NAME").is_none());
        assert!(tc.program_env(None).iter().all(|(k, _)| k != "LIBRECORSA_SITE"));
    }

    #[tokio::test]
    async fn cancel_switch() {
        let c = Cancel::new();
        assert!(!c.is_cancelled());
        let other = c.clone();
        let waiter = tokio::spawn(async move { other.cancelled().await });
        c.cancel();
        waiter.await.unwrap();
        assert!(c.is_cancelled());
        // Waiting on one already set returns at once
        c.cancelled().await;
    }
}
