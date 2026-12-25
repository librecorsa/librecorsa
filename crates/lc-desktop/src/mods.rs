//! The mods folder, as the Go launcher serves it (`launcher/mods.go`, `launcher/catalogue.go`, `makeModsDir` in
//! `launcher/folders.go`):
//!
//! - one folder per package beside the launcher, named by its id (`<author>.<name>`) and holding a `mod.json`;
//! - `/mods/_index.json`, the list the game reads them from (`src/lib/mods/mod-loader.ts`): `{"format":1,
//!   "packages":[{"id":…,"hash":…}]}`, each hash the package's content hash (`src/lib/mods/mod-manifest.ts`
//!   `packageHash`), worked out in the background and remembered in `<config>/mod-hashes.json` by a cheap stamp of the
//!   package's files, so a launch reads only what changed;
//! - `/mods/<id>/<path>`, a package's files, only of the types a package may carry;
//! - `/mods/_catalogue/<name>`, the catalogue of packages to download (`src/lib/mods/mod-catalogue.ts`).
//!
//! Nothing a request or a link names leaves the folder it is scoped to: paths are worked out one component at a time,
//! with `lstat`, following a symbolic link only while it stays inside, as Go's `os.Root` does (an absolute target, or
//! one that climbs out with `..`, is refused). A package's files are scoped to the package's own folder, the
//! catalogue's to `_catalogue`.

use std::collections::{BTreeMap, VecDeque};
use std::ffi::{OsStr, OsString};
use std::fmt;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// The file that remembers package hashes, in the launcher's config folder (`launcher/datafolder.go`
/// `modHashesCacheFile`; the data folder move counts it among the launcher's own files).
pub const MOD_HASHES_CACHE_FILE: &str = "mod-hashes.json";
/// Where the package list is served.
pub const INDEX_PATH: &str = "/mods/_index.json";
/// Where the catalogue is served (`src/lib/mods/mod-catalogue.ts` `CATALOGUE_DIR`).
pub const CATALOGUE_PREFIX: &str = "/mods/_catalogue/";
/// The catalogue's folder in the mods folder, filled by `npm run mod -- catalogue`: a name no package id can take.
pub const CATALOGUE_FOLDER: &str = "_catalogue";
/// The README written into a new mods folder.
pub const README_FILE: &str = "README.txt";
/// What the README says.
pub const README: &str = include_str!("../../../launcher/mods-readme.txt");
/// The policy on everything served from the mods folder: even a file a browser would render on its own (an image
/// opened as a page) runs nothing.
pub const SANDBOX_POLICY: &str = "sandbox; default-src 'none'";
/// The headers on `/mods/_index.json` (the server adds its own isolation headers).
pub const INDEX_HEADERS: [(&str, &str); 3] =
    [("content-type", "application/json"), ("cache-control", "no-cache"), ("content-security-policy", SANDBOX_POLICY)];
/// How many packages are hashed at once, so a hard disk isn't saturated.
pub const DEFAULT_HASH_WORKERS: usize = 2;
/// How long `/mods/_index.json` waits for hashing before it lists packages without their hash.
pub const DEFAULT_INDEX_WAIT: Duration = Duration::from_millis(400);
/// How long it looks through the packages' folders before that. Together they stay well inside what the game waits for
/// the list (`src/lib/mods/mod-loader.ts` `FOLDER_INDEX_TIMEOUT_MS`, 1.5 s): past it the game starts with no mods at
/// all.
pub const DEFAULT_INDEX_LIST: Duration = Duration::from_millis(600);
/// How many packages' folders are looked through at once.
pub const LIST_WORKERS: usize = 8;

const HASH_CACHE_FORMAT: i64 = 1;
/// The links one path may follow (Go's `rootMaxSymlinks`).
const MAX_LINKS: usize = 8;

/// `<cfg>/mod-hashes.json`.
#[must_use]
pub fn mod_hashes_cache_path(cfg: &Path) -> PathBuf {
    cfg.join(MOD_HASHES_CACHE_FILE)
}

/// Creates the mods folder with a README on what goes in it, if nothing is there yet. A folder that exists, even an
/// empty one, is left as it is.
///
/// # Errors
/// When the folder or the README can't be written.
pub fn make_mods_dir(dir: &Path) -> io::Result<()> {
    if fs::metadata(dir).is_ok() {
        return Ok(());
    }
    fs::create_dir_all(dir)?;
    fs::write(dir.join(README_FILE), crate::system_text(README))
}

/// Whether `s` is a package id, as `src/lib/mods/mod-manifest.ts` `PACKAGE_ID` checks it:
/// `^[a-z0-9][a-z0-9_-]{0,15}\.[a-z0-9][a-z0-9_-]{0,23}$`.
#[must_use]
pub fn is_package_id(s: &str) -> bool {
    fn part(p: &[u8], max: usize) -> bool {
        let tail = |c: &u8| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'_' || *c == b'-';
        !p.is_empty() && p.len() <= max && (p[0].is_ascii_lowercase() || p[0].is_ascii_digit()) && p[1..].iter().all(tail)
    }
    s.split_once('.').is_some_and(|(a, b)| part(a.as_bytes(), 16) && part(b.as_bytes(), 24))
}

/// Whether `p` is a safe path inside a package (`src/lib/mods/mod-manifest.ts` `isSafeModPath`): relative, forward
/// slashes, at most 240 bytes, no `.`, `..` or empty segment, no scheme, query, fragment or control character.
#[must_use]
pub fn is_safe_mod_path(p: &str) -> bool {
    if p.is_empty() || p.len() > 240 || p.starts_with('/') || p.contains(['\\', ':', '?', '#']) || p.chars().any(char::is_control) {
        return false;
    }
    p.split('/').all(|seg| !seg.is_empty() && seg != "." && seg != "..")
}

/// Whether `p` is what an archiver or a file manager adds that no package means to carry, left out of a package's hash
/// (`src/lib/mods/zip-reader.ts` `isArchiveJunk`).
#[must_use]
pub fn is_archive_junk(p: &[u8]) -> bool {
    let base = p.rsplit(|c| *c == b'/').next().unwrap_or_default();
    p.starts_with(b"__MACOSX/") || p.windows(10).any(|w| w == b"/__MACOSX/") || base == b".DS_Store" || equal_fold(base, "thumbs.db")
}

/// Go's `strings.EqualFold` against a lowercase ASCII word: ASCII case, plus the long s that folds to `s`.
fn equal_fold(b: &[u8], word: &str) -> bool {
    let Ok(s) = std::str::from_utf8(b) else { return false };
    let mut theirs = s.chars();
    for w in word.chars() {
        match theirs.next() {
            Some(c) if c.to_ascii_lowercase() == w || (w == 's' && c == '\u{17f}') => {}
            _ => return false,
        }
    }
    theirs.next().is_none()
}

/// The type a package's file is served as, by extension, or `None` when a package may not carry it: the browser
/// importer's list (`src/lib/mods/mod-store.ts` `CONTENT_TYPES`). Never a page, a script or an SVG, which would run on
/// the game's origin, next to the player's driver key and saves.
#[must_use]
pub fn mod_content_type(name: &str) -> Option<&'static str> {
    Some(match go_ext(name).to_lowercase().as_str() {
        ".glb" => "model/gltf-binary",
        ".gltf" => "model/gltf+json",
        ".bin" => "application/octet-stream",
        ".json" => "application/json",
        ".webp" => "image/webp",
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".ktx2" => "image/ktx2",
        ".ogg" => "audio/ogg",
        ".wav" => "audio/wav",
        ".mp3" => "audio/mpeg",
        ".txt" => "text/plain; charset=utf-8",
        ".md" => "text/markdown; charset=utf-8",
        _ => return None,
    })
}

/// The type a catalogue file is served as, or `None` when the catalogue folder doesn't serve it: the catalogue itself
/// (`catalogue.json` only), the zips it lists and their preview pictures, directly in the folder.
#[must_use]
pub fn catalogue_content_type(name: &str) -> Option<&'static str> {
    let ext = go_ext(name).to_lowercase();
    let ct = match ext.as_str() {
        ".json" => "application/json",
        ".zip" => "application/zip",
        ".webp" => "image/webp",
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        _ => return None,
    };
    if name.contains('/') || !is_safe_mod_path(name) || (ext == ".json" && name != "catalogue.json") {
        return None;
    }
    Some(ct)
}

/// Go's `path.Ext`: from the last dot of the last segment, or empty.
fn go_ext(p: &str) -> &str {
    let b = p.as_bytes();
    let mut i = b.len();
    while i > 0 {
        i -= 1;
        match b[i] {
            b'/' => break,
            b'.' => return &p[i..],
            _ => {}
        }
    }
    ""
}

/// A package's content hash, as `src/lib/mods/mod-manifest.ts` `packageHash` computes it: the SHA-256 (hex) of
/// `<path>\t<file sha256 hex>\n` for each file, sorted by path as JavaScript sorts strings (by UTF-16 code unit).
#[must_use]
pub fn hash_package<P: AsRef<[u8]>, H: AsRef<str>>(files: &[(P, H)]) -> String {
    let mut order: Vec<(Vec<u16>, usize)> = files.iter().enumerate().map(|(i, (p, _))| (go_utf16(p.as_ref()), i)).collect();
    order.sort();
    let mut h = Sha256::new();
    for (_, i) in order {
        let (p, sum) = &files[i];
        h.update(p.as_ref());
        h.update(b"\t");
        h.update(sum.as_ref().as_bytes());
        h.update(b"\n");
    }
    hex(&h.finalize())
}

/// A file's SHA-256, in lowercase hex.
///
/// # Errors
/// When the file can't be opened or read.
pub fn hash_file(path: &Path) -> io::Result<String> {
    hash_file_until(path, &AtomicBool::new(false))
}

fn hash_file_until(path: &Path, stop: &AtomicBool) -> io::Result<String> {
    let mut f = fs::File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 64 << 10];
    loop {
        if stop.load(Ordering::SeqCst) {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "the mods folder closed"));
        }
        match f.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => h.update(&buf[..n]),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(io::Error::new(e.kind(), format!("{}: {e}", path.display()))),
        }
    }
    Ok(hex(&h.finalize()))
}

fn hex(b: &[u8]) -> String {
    use fmt::Write as _;
    let mut s = String::with_capacity(b.len() * 2);
    for x in b {
        let _ = write!(s, "{x:02x}");
    }
    s
}

fn is_hex_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn unhex_sha256(s: &str) -> Option<Stamp> {
    if !is_hex_sha256(s) {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, o) in out.iter_mut().enumerate() {
        *o = u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

/// A Go string's UTF-16 code units: valid UTF-8 as it is, each byte of an invalid sequence as U+FFFD (Go's
/// `utf16.Encode([]rune(s))`).
fn go_utf16(b: &[u8]) -> Vec<u16> {
    let mut out = Vec::with_capacity(b.len());
    for chunk in b.utf8_chunks() {
        out.extend(chunk.valid().encode_utf16());
        out.extend(std::iter::repeat_n(0xFFFD, chunk.invalid().len()));
    }
    out
}

/// A file name as Go holds it: the bytes on Unix, UTF-8 elsewhere (an unpaired surrogate as U+FFFD).
#[cfg(unix)]
fn os_bytes(s: &OsStr) -> Vec<u8> {
    use std::os::unix::ffi::OsStrExt;
    s.as_bytes().to_vec()
}

#[cfg(not(unix))]
fn os_bytes(s: &OsStr) -> Vec<u8> {
    s.to_string_lossy().into_owned().into_bytes()
}

/// Go's `Time.UnixNano`: signed, so a time before 1970 counts down.
fn unix_nano(t: SystemTime) -> i64 {
    let n: i128 = match t.duration_since(UNIX_EPOCH) {
        Ok(d) => i128::try_from(d.as_nanos()).unwrap_or(i128::MAX),
        Err(e) => -i128::try_from(e.duration().as_nanos()).unwrap_or(i128::MAX),
    };
    // Go's arithmetic wraps the same way for a time past 2262
    n as i64
}

/// Go's `%x` of a signed number.
fn go_hex(n: i64) -> String {
    if n < 0 { format!("-{:x}", n.unsigned_abs()) } else { format!("{n:x}") }
}

fn escapes() -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, "path escapes from parent")
}

fn join_parts(root: &Path, parts: &[OsString]) -> PathBuf {
    let mut p = root.to_path_buf();
    for s in parts {
        p.push(s);
    }
    p
}

/// `rel` inside `root`, worked out as Go's `os.Root` does: each component looked at with `lstat`; a symbolic link's
/// target (relative only) put in its place and the walk started again; `..` taking back a component, never past
/// `root`; at most eight links. The answer names no link below `root`.
fn resolve_in(root: &Path, rel: Vec<OsString>) -> io::Result<PathBuf> {
    let mut parts = rel;
    let (mut i, mut links) = (0, 0);
    while i < parts.len() {
        if parts[i] == "." {
            parts.remove(i);
            continue;
        }
        if parts[i] == ".." {
            let mut end = i + 1;
            while end < parts.len() && parts[end] == ".." {
                end += 1;
            }
            let count = end - i;
            if count > i {
                return Err(escapes());
            }
            parts.drain(i - count..end);
            i = 0;
            continue;
        }
        let here = join_parts(root, &parts[..=i]);
        let meta = fs::symlink_metadata(&here)?;
        if meta.file_type().is_symlink() {
            links += 1;
            if links > MAX_LINKS {
                return Err(io::Error::other("too many levels of symbolic links"));
            }
            let target = fs::read_link(&here)?;
            if target.as_os_str().is_empty() {
                return Err(io::Error::new(io::ErrorKind::InvalidInput, "empty link"));
            }
            let mut spliced = parts[..i].to_vec();
            for c in target.components() {
                match c {
                    Component::Normal(s) => spliced.push(s.to_owned()),
                    Component::ParentDir => spliced.push("..".into()),
                    Component::CurDir => {}
                    Component::RootDir | Component::Prefix(_) => return Err(escapes()),
                }
            }
            spliced.extend_from_slice(&parts[i + 1..]);
            parts = spliced;
            i = 0;
            continue;
        }
        if i + 1 < parts.len() && !meta.is_dir() {
            return Err(io::Error::other(format!("{} is not a folder", here.display())));
        }
        i += 1;
    }
    Ok(join_parts(root, &parts))
}

fn rel_parts(rel: &str) -> Vec<OsString> {
    rel.split('/').map(OsString::from).collect()
}

/// A summary of a package's files that reads none of them: every file's path, size and time, and every folder's time.
/// When it is unchanged, so is the package's hash: an edit, a rename or a removal changes it, whatever times it keeps.
type Stamp = [u8; 32];

/// A file of a package: its path's components and the path as Go writes it (forward slashes).
#[derive(Clone, Debug)]
struct Listed {
    parts: Vec<OsString>,
    key: Vec<u8>,
}

fn note(sum: &mut Sha256, key: &[u8], meta: &fs::Metadata) {
    sum.update(key);
    sum.update(format!("\t{}\t{}\n", meta.len(), unix_nano(meta.modified().unwrap_or(UNIX_EPOCH))).as_bytes());
}

/// A package's files (junk left out) and its stamp, walked as Go's `fs.WalkDir` walks: depth first, each folder's
/// entries sorted by name, the package folder first as `./`. A folder is noted as `<path>/`; a link counts when it leads
/// to a file inside the package, noted with its own size and time as `<path>@` and then as the file; a link to a
/// folder is not followed.
fn list_package(pkg: &Path) -> io::Result<(Vec<Listed>, Stamp)> {
    let mut sum = Sha256::new();
    let mut files = Vec::new();
    note(&mut sum, b"./", &fs::metadata(pkg)?);
    walk(pkg, pkg, &[], b"", &mut sum, &mut files)?;
    Ok((files, sum.finalize().into()))
}

fn walk(pkg: &Path, dir: &Path, parts: &[OsString], prefix: &[u8], sum: &mut Sha256, files: &mut Vec<Listed>) -> io::Result<()> {
    let mut entries = Vec::new();
    for e in fs::read_dir(dir)? {
        let e = e?;
        let ft = match e.file_type() {
            Ok(ft) => ft,
            // Gone since the folder was read, as Go's listing skips it
            Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err),
        };
        let name = e.file_name();
        entries.push((os_bytes(&name), name, ft));
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    for (bytes, name, ft) in entries {
        let mut key = prefix.to_vec();
        if !key.is_empty() {
            key.push(b'/');
        }
        key.extend_from_slice(&bytes);
        let path = dir.join(&name);
        let mut sub = parts.to_vec();
        sub.push(name);
        if ft.is_dir() {
            if bytes == b"__MACOSX" {
                continue;
            }
            if let Ok(meta) = fs::symlink_metadata(&path) {
                let mut k = key.clone();
                k.push(b'/');
                note(sum, &k, &meta);
            }
            walk(pkg, &path, &sub, &key, sum, files)?;
            continue;
        }
        if is_archive_junk(&key) {
            continue;
        }
        let link = ft.is_symlink();
        let info = if link {
            // A link that leads out of the package (or nowhere) can't be served, so it isn't part of it
            match resolve_in(pkg, sub.clone()).and_then(fs::symlink_metadata) {
                Ok(m) => m,
                Err(_) => continue,
            }
        } else {
            fs::symlink_metadata(&path)?
        };
        if !info.is_file() {
            continue;
        }
        if link {
            if let Ok(own) = fs::symlink_metadata(&path) {
                let mut k = key.clone();
                k.push(b'@');
                note(sum, &k, &own);
            }
        }
        note(sum, &key, &info);
        files.push(Listed { parts: sub, key });
    }
    Ok(())
}

/// A file's own hash function, in place of [`hash_file`] (tests count and hold calls with it).
pub type HashFileFn = Arc<dyn Fn(&Path) -> io::Result<String> + Send + Sync>;
/// Told a package's id before its folder is looked through for the list (tests count and hold calls with it).
pub type BeforeListFn = Arc<dyn Fn(&str) + Send + Sync>;

/// How a [`ModsFolder`] hashes.
#[derive(Clone)]
pub struct ModsOptions {
    /// Packages hashed at once (0 means [`DEFAULT_HASH_WORKERS`])
    pub workers: usize,
    /// How long `/mods/_index.json` waits for hashing (zero means [`DEFAULT_INDEX_WAIT`])
    pub wait_budget: Duration,
    /// How long it looks through the packages' folders before that (zero means [`DEFAULT_INDEX_LIST`])
    pub list_budget: Duration,
    /// What hashes one file, given its path inside the package (`None` means [`hash_file`])
    pub hash_file: Option<HashFileFn>,
    /// Told each package about to be looked through for the list
    pub before_list: Option<BeforeListFn>,
}

impl Default for ModsOptions {
    fn default() -> Self {
        Self { workers: DEFAULT_HASH_WORKERS, wait_budget: DEFAULT_INDEX_WAIT, list_budget: DEFAULT_INDEX_LIST, hash_file: None, before_list: None }
    }
}

impl fmt::Debug for ModsOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ModsOptions").field("workers", &self.workers).field("wait_budget", &self.wait_budget).field("list_budget", &self.list_budget).finish_non_exhaustive()
    }
}

/// A file the mods folder serves: where it is (no link below the mods folder), its size and time, and its type.
#[derive(Clone, Debug)]
pub struct ModFile {
    /// The file, every link on the way worked out
    pub path: PathBuf,
    /// Its size in bytes
    pub len: u64,
    /// When it last changed
    pub modified: SystemTime,
    /// The type it is served as
    pub content_type: &'static str,
}

impl ModFile {
    /// Go's ETag for it: `"<size hex>-<unix nanoseconds hex>"`.
    #[must_use]
    pub fn etag(&self) -> String {
        format!("\"{:x}-{}\"", self.len, go_hex(unix_nano(self.modified)))
    }

    /// The headers Go sets on it before serving it with ranges and conditionals (`http.ServeContent` adds
    /// `Last-Modified`, `Accept-Ranges` and `Content-Length`): `Cache-Control: no-cache` (a modder edits files in place,
    /// so the browser asks again each time), the sandbox policy, its type and its ETag.
    #[must_use]
    pub fn headers(&self) -> [(&'static str, String); 4] {
        [
            ("cache-control", "no-cache".to_owned()),
            ("content-security-policy", SANDBOX_POLICY.to_owned()),
            ("content-type", self.content_type.to_owned()),
            ("etag", self.etag()),
        ]
    }
}

#[derive(Clone)]
struct Cached {
    stamp: Stamp,
    hash: String,
}

struct Flight {
    ticket: u64,
}

struct Job {
    id: String,
    stamp: Stamp,
    files: Vec<Listed>,
    ticket: u64,
}

/// A package's folder being looked through. Once read: its stamp, and the ticket of its hash being worked out (`None`
/// when it is known); `None` when it couldn't be read.
#[derive(Default)]
struct Walk {
    found: OnceLock<Option<(Stamp, Option<u64>)>>,
}

#[derive(Default)]
struct State {
    hashes: BTreeMap<String, Cached>,
    in_flight: BTreeMap<String, Flight>,
    queue: VecDeque<Job>,
    active: usize,
    /// The packages looked through now, or waiting for a place
    walks: BTreeMap<String, Arc<Walk>>,
    walk_queue: VecDeque<(String, Arc<Walk>)>,
    walkers: usize,
    dirty: bool,
    closed: bool,
    next_ticket: u64,
    threads: Vec<JoinHandle<()>>,
}

struct Inner {
    root: PathBuf,
    cache_path: Option<PathBuf>,
    workers: usize,
    wait_budget: Duration,
    list_budget: Duration,
    hash_file: Option<HashFileFn>,
    before_list: Option<BeforeListFn>,
    stop: AtomicBool,
    state: Mutex<State>,
    changed: Condvar,
    save_lock: Mutex<()>,
    files_hashed: AtomicU64,
}

#[derive(Serialize, Deserialize)]
struct DiskCache {
    #[serde(default)]
    format: i64,
    #[serde(default)]
    packages: Option<BTreeMap<String, DiskEntry>>,
}

#[derive(Serialize, Deserialize)]
struct DiskEntry {
    #[serde(default)]
    stamp: Option<String>,
    #[serde(default)]
    hash: Option<String>,
}

#[derive(Serialize)]
struct Index<'a> {
    format: u8,
    packages: Vec<IndexEntry<'a>>,
}

#[derive(Serialize)]
struct IndexEntry<'a> {
    id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    hash: Option<&'a str>,
}

/// The packages a player dropped beside the launcher, and their hashes.
///
/// Everything here does blocking file I/O: call it from `tokio::task::spawn_blocking` (or a thread of its own).
/// Hashing runs on threads of its own; [`ModsFolder::close`] (or dropping it) stops them and saves what they found.
pub struct ModsFolder {
    inner: Arc<Inner>,
}

impl fmt::Debug for ModsFolder {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ModsFolder").field("root", &self.inner.root).field("cache_path", &self.inner.cache_path).finish_non_exhaustive()
    }
}

impl Drop for ModsFolder {
    fn drop(&mut self) {
        self.close();
    }
}

impl ModsFolder {
    /// Serves the packages in `dir`, remembering their hashes in `cache_path` (`None`: nothing kept on disk), as Go's
    /// `openModsFolder`. Call [`ModsFolder::start_warm`] next, as the Go launcher does.
    ///
    /// # Errors
    /// When `dir` isn't a folder (create it first with [`make_mods_dir`]).
    pub fn new(dir: impl Into<PathBuf>, cache_path: Option<PathBuf>) -> io::Result<Self> {
        Self::with_options(dir, cache_path, ModsOptions::default())
    }

    /// [`ModsFolder::new`] with its hashing set up by `options`.
    ///
    /// # Errors
    /// When `dir` isn't a folder.
    pub fn with_options(dir: impl Into<PathBuf>, cache_path: Option<PathBuf>, options: ModsOptions) -> io::Result<Self> {
        let root = dir.into();
        if !fs::metadata(&root)?.is_dir() {
            return Err(io::Error::other(format!("{} is not a folder", root.display())));
        }
        let inner = Inner {
            root,
            cache_path,
            workers: if options.workers > 0 { options.workers } else { DEFAULT_HASH_WORKERS },
            wait_budget: if options.wait_budget > Duration::ZERO { options.wait_budget } else { DEFAULT_INDEX_WAIT },
            list_budget: if options.list_budget > Duration::ZERO { options.list_budget } else { DEFAULT_INDEX_LIST },
            hash_file: options.hash_file,
            before_list: options.before_list,
            stop: AtomicBool::new(false),
            state: Mutex::new(State::default()),
            changed: Condvar::new(),
            save_lock: Mutex::new(()),
            files_hashed: AtomicU64::new(0),
        };
        inner.load_cache();
        Ok(Self { inner: Arc::new(inner) })
    }

    /// The mods folder.
    #[must_use]
    pub fn root(&self) -> &Path {
        &self.inner.root
    }

    /// How many files have been read to hash them since this folder was opened (none for a package whose hash was
    /// remembered).
    #[must_use]
    pub fn files_hashed(&self) -> u64 {
        self.inner.files_hashed.load(Ordering::SeqCst)
    }

    /// Starts hashing, in the background, every package whose hash isn't remembered or is out of date, and forgets the
    /// packages that are gone.
    pub fn start_warm(&self) {
        let inner = Arc::clone(&self.inner);
        let mut st = self.inner.lock();
        if st.closed {
            return;
        }
        match std::thread::Builder::new().name("mods-warm".to_owned()).spawn(move || inner.warm()) {
            Ok(h) => st.threads.push(h),
            Err(e) => eprintln!("mods: {e}"),
        }
    }

    /// The body of `/mods/_index.json` (send it with [`INDEX_HEADERS`]), made from the folder as it is now:
    /// `{"format":1,"packages":[{"id":"<id>","hash":"<sha256 hex>"}]}`, the packages sorted by id. A package whose
    /// files can't all be read, or whose folder or hash is still being worked out past its budget, is listed without
    /// `hash`. Blocks for up to the two budgets (600 and 400 ms).
    #[must_use]
    pub fn index_json(&self) -> Vec<u8> {
        let inner = &self.inner;
        let ids = inner.package_ids().unwrap_or_else(|e| {
            eprintln!("mods: {e}");
            Vec::new()
        });
        // A package taken out of the folder takes its remembered hash with it
        let pruned = inner.prune_removed(&ids);
        let mut stamps = BTreeMap::new();
        let mut pending = Vec::new();
        for (id, stamp, ticket) in Inner::walk_all(inner, &ids) {
            stamps.insert(id, stamp);
            pending.extend(ticket.map(|t| (id, t)));
        }
        if !pending.is_empty() {
            inner.wait_for(&pending, Instant::now() + inner.wait_budget);
        }
        if pruned {
            inner.flush_if_idle();
        }
        let st = inner.lock();
        let packages = ids
            .iter()
            .map(|id| {
                let hash = stamps.get(id.as_str()).and_then(|s| st.hashes.get(id).filter(|c| c.stamp == *s)).map(|c| c.hash.as_str());
                IndexEntry { id, hash }
            })
            .collect();
        serde_json::to_vec(&Index { format: 1, packages }).unwrap_or_default()
    }

    /// A package's content hash, worked out now if it isn't remembered (or waiting for the background's), and kept
    /// while the package's files keep their names, sizes and times.
    ///
    /// # Errors
    /// When the package can't be listed or one of its files read.
    pub fn package_hash(&self, id: &str) -> io::Result<String> {
        let inner = &self.inner;
        let (files, stamp) = inner.list_package_by_id(id)?;
        let mut st = inner.lock();
        if let Some(c) = st.hashes.get(id).filter(|c| c.stamp == stamp) {
            return Ok(c.hash.clone());
        }
        if let Some(ticket) = st.in_flight.get(id).map(|f| f.ticket) {
            while st.in_flight.get(id).is_some_and(|f| f.ticket == ticket) && !inner.stop.load(Ordering::SeqCst) {
                st = inner.changed.wait(st).unwrap_or_else(PoisonError::into_inner);
            }
            if inner.stop.load(Ordering::SeqCst) {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "the mods folder closed"));
            }
            if let Some(c) = st.hashes.get(id).filter(|c| c.stamp == stamp) {
                return Ok(c.hash.clone());
            }
        }
        drop(st);
        let hash = inner.compute_package_hash(id, &files)?;
        {
            let mut st = inner.lock();
            st.hashes.insert(id.to_owned(), Cached { stamp, hash: hash.clone() });
            st.dirty = true;
        }
        inner.flush_if_idle();
        Ok(hash)
    }

    /// The file `/mods/<rest>` names (`rest` already percent-decoded), or `None` for a 404: `rest` is `<id>/<path>`,
    /// the package a folder with a `mod.json` of its own, the path safe and inside the package, a regular file, of a
    /// type a package may carry ([`mod_content_type`]).
    #[must_use]
    pub fn package_file(&self, rest: &str) -> Option<ModFile> {
        let (id, rel) = rest.split_once('/')?;
        if !is_package_id(id) || !is_safe_mod_path(rel) {
            return None;
        }
        let pkg = self.inner.package_root(id).ok()?;
        if !resolve_in(&pkg, vec!["mod.json".into()]).and_then(fs::symlink_metadata).is_ok_and(|m| m.is_file()) {
            return None;
        }
        let path = resolve_in(&pkg, rel_parts(rel)).ok()?;
        let meta = fs::symlink_metadata(&path).ok().filter(fs::Metadata::is_file)?;
        let content_type = mod_content_type(rel)?;
        Some(ModFile { path, len: meta.len(), modified: meta.modified().unwrap_or(UNIX_EPOCH), content_type })
    }

    /// The file `/mods/_catalogue/<name>` names (`name` already percent-decoded), or `None` for a 404: a file directly
    /// in the catalogue folder, of a type it serves ([`catalogue_content_type`]), which nothing can leave.
    #[must_use]
    pub fn catalogue_file(&self, name: &str) -> Option<ModFile> {
        let content_type = catalogue_content_type(name)?;
        let dir = resolve_in(&self.inner.root, vec![CATALOGUE_FOLDER.into()]).ok()?;
        if !fs::metadata(&dir).is_ok_and(|m| m.is_dir()) {
            return None;
        }
        let path = resolve_in(&dir, vec![name.into()]).ok()?;
        let meta = fs::symlink_metadata(&path).ok().filter(fs::Metadata::is_file)?;
        Some(ModFile { path, len: meta.len(), modified: meta.modified().unwrap_or(UNIX_EPOCH), content_type })
    }

    /// Stops hashing (waiting for the threads to finish) and saves the remembered hashes if they changed. Later calls
    /// do nothing.
    pub fn close(&self) {
        let inner = &self.inner;
        {
            let mut st = inner.lock();
            if st.closed && st.threads.is_empty() {
                return;
            }
            st.closed = true;
        }
        inner.stop.store(true, Ordering::SeqCst);
        inner.changed.notify_all();
        loop {
            let threads = std::mem::take(&mut inner.lock().threads);
            if threads.is_empty() {
                break;
            }
            for t in threads {
                let _ = t.join();
            }
        }
        let dirty = {
            let mut st = inner.lock();
            st.in_flight.clear();
            st.queue.clear();
            st.walks.clear();
            st.walk_queue.clear();
            std::mem::take(&mut st.dirty)
        };
        inner.changed.notify_all();
        if dirty {
            inner.save_cache();
        }
    }
}

impl Inner {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    fn load_cache(&self) {
        let Some(path) = &self.cache_path else { return };
        let b = match fs::read(path) {
            Ok(b) => b,
            Err(e) => {
                if e.kind() != io::ErrorKind::NotFound {
                    eprintln!("mods: ignoring unreadable hash cache {}: {e}", path.display());
                }
                return;
            }
        };
        let dc: DiskCache = match serde_json::from_slice(&b) {
            Ok(dc) => dc,
            Err(e) => {
                eprintln!("mods: ignoring corrupt hash cache {}: {e}", path.display());
                return;
            }
        };
        if dc.format != HASH_CACHE_FORMAT {
            eprintln!("mods: ignoring hash cache {} with unsupported format {}", path.display(), dc.format);
            return;
        }
        let mut st = self.lock();
        for (id, e) in dc.packages.unwrap_or_default() {
            let (Some(stamp), Some(hash)) = (e.stamp, e.hash) else { continue };
            if !is_package_id(&id) || !is_hex_sha256(&hash) {
                continue;
            }
            if let Some(stamp) = unhex_sha256(&stamp) {
                st.hashes.insert(id, Cached { stamp, hash });
            }
        }
    }

    /// Writes the remembered hashes as Go does (indented JSON and a newline, through a temporary file in the same
    /// folder).
    fn save_cache(&self) {
        let Some(path) = &self.cache_path else { return };
        let _saving = self.save_lock.lock().unwrap_or_else(PoisonError::into_inner);
        let dc = {
            let st = self.lock();
            let packages = st
                .hashes
                .iter()
                .map(|(id, c)| (id.clone(), DiskEntry { stamp: Some(hex(&c.stamp)), hash: Some(c.hash.clone()) }))
                .collect();
            DiskCache { format: HASH_CACHE_FORMAT, packages: Some(packages) }
        };
        let mut body = match serde_json::to_vec_pretty(&dc) {
            Ok(b) => b,
            Err(e) => {
                eprintln!("mods: marshaling hash cache: {e}");
                return;
            }
        };
        body.push(b'\n');
        let dir = path.parent().unwrap_or(Path::new("."));
        if let Err(e) = fs::create_dir_all(dir) {
            eprintln!("mods: creating hash cache folder {}: {e}", dir.display());
            return;
        }
        let mut name = path.file_name().unwrap_or(OsStr::new(MOD_HASHES_CACHE_FILE)).to_owned();
        name.push(format!(".{}", crate::random_hex(6)));
        let tmp = dir.join(name);
        let written = (|| {
            let mut o = fs::OpenOptions::new();
            o.write(true).create_new(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
            let mut f = o.open(&tmp)?;
            f.write_all(&body)?;
            drop(f);
            fs::rename(&tmp, path)
        })();
        if let Err(e) = written {
            let _ = fs::remove_file(&tmp);
            eprintln!("mods: saving hash cache {}: {e}", path.display());
        }
    }

    fn warm(self: Arc<Self>) {
        let ids = match self.package_ids() {
            Ok(ids) => ids,
            Err(e) => {
                if !self.stopped() {
                    eprintln!("mods: {e}");
                }
                return;
            }
        };
        let pruned = self.prune_removed(&ids);
        for id in &ids {
            if self.stopped() {
                return;
            }
            if let Ok((files, stamp)) = self.list_package_by_id(id) {
                Self::enqueue(&self, id, stamp, files);
            }
        }
        if pruned {
            self.flush_if_idle();
        }
    }

    fn prune_removed(&self, ids: &[String]) -> bool {
        let mut st = self.lock();
        let before = st.hashes.len();
        st.hashes.retain(|id, _| ids.binary_search(id).is_ok());
        let pruned = st.hashes.len() != before;
        st.dirty |= pruned;
        pruned
    }

    fn flush_if_idle(&self) {
        let save = {
            let mut st = self.lock();
            let save = st.dirty && st.queue.is_empty() && st.in_flight.is_empty() && !self.stopped();
            if save {
                st.dirty = false;
            }
            save
        };
        if save {
            self.save_cache();
        }
    }

    /// Queues a package for hashing unless its hash is remembered for this stamp; the ticket to wait for, if any.
    fn enqueue(this: &Arc<Self>, id: &str, stamp: Stamp, files: Vec<Listed>) -> Option<u64> {
        let mut st = this.lock();
        if st.closed || this.stopped() || st.hashes.get(id).is_some_and(|c| c.stamp == stamp) {
            return None;
        }
        if let Some(f) = st.in_flight.get(id) {
            return Some(f.ticket);
        }
        st.next_ticket += 1;
        let ticket = st.next_ticket;
        st.in_flight.insert(id.to_owned(), Flight { ticket });
        st.queue.push_back(Job { id: id.to_owned(), stamp, files, ticket });
        if st.active < this.workers {
            let worker = Arc::clone(this);
            match std::thread::Builder::new().name("mods-hash".to_owned()).spawn(move || worker.hash_worker()) {
                Ok(h) => {
                    st.active += 1;
                    st.threads.retain(|t| !t.is_finished());
                    st.threads.push(h);
                }
                Err(e) if st.active == 0 => {
                    // No thread to take the job: drop it, so the next answer tries again
                    eprintln!("mods: {e}");
                    st.queue.retain(|j| j.ticket != ticket);
                    st.in_flight.remove(id);
                    return None;
                }
                Err(e) => eprintln!("mods: {e}"),
            }
        }
        Some(ticket)
    }

    fn hash_worker(self: Arc<Self>) {
        loop {
            let job = {
                let mut st = self.lock();
                let next = if self.stopped() { None } else { st.queue.pop_front() };
                let Some(job) = next else {
                    st.active -= 1;
                    return;
                };
                if st.hashes.get(&job.id).is_some_and(|c| c.stamp == job.stamp) {
                    st.in_flight.remove(&job.id);
                    drop(st);
                    self.changed.notify_all();
                    continue;
                }
                job
            };
            let result = self.compute_package_hash(&job.id, &job.files);
            let save = {
                let mut st = self.lock();
                match result {
                    Ok(hash) => {
                        st.hashes.insert(job.id.clone(), Cached { stamp: job.stamp, hash });
                        st.dirty = true;
                    }
                    Err(e) if !self.stopped() => eprintln!("mods: {}: {e}", job.id),
                    Err(_) => {}
                }
                if st.in_flight.get(&job.id).is_some_and(|f| f.ticket == job.ticket) {
                    st.in_flight.remove(&job.id);
                }
                let save = st.dirty && st.queue.is_empty() && st.in_flight.is_empty() && !self.stopped();
                if save {
                    st.dirty = false;
                }
                save
            };
            self.changed.notify_all();
            if save {
                self.save_cache();
            }
        }
    }

    /// Starts looking through the folder of the package `id`, or gives the walk already under way: asking over and over
    /// on a slow disk mustn't pile up the same work. `None` once the folder is closed.
    fn walk_package(this: &Arc<Self>, id: &str) -> Option<Arc<Walk>> {
        let mut st = this.lock();
        if st.closed || this.stopped() {
            return None;
        }
        if let Some(w) = st.walks.get(id) {
            return Some(Arc::clone(w));
        }
        let walk = Arc::new(Walk::default());
        st.walks.insert(id.to_owned(), Arc::clone(&walk));
        st.walk_queue.push_back((id.to_owned(), Arc::clone(&walk)));
        if st.walkers < LIST_WORKERS {
            let walker = Arc::clone(this);
            match std::thread::Builder::new().name("mods-list".to_owned()).spawn(move || walker.list_worker()) {
                Ok(h) => {
                    st.walkers += 1;
                    st.threads.retain(|t| !t.is_finished());
                    st.threads.push(h);
                }
                Err(e) => {
                    eprintln!("mods: {e}");
                    if st.walkers == 0 {
                        // No thread to take it: drop it, so the next answer tries again
                        st.walks.remove(id);
                        st.walk_queue.clear();
                        return None;
                    }
                }
            }
        }
        Some(walk)
    }

    fn list_worker(self: Arc<Self>) {
        loop {
            let (id, walk) = {
                let mut st = self.lock();
                let next = if self.stopped() { None } else { st.walk_queue.pop_front() };
                let Some(next) = next else {
                    st.walkers -= 1;
                    return;
                };
                next
            };
            if let Some(told) = &self.before_list {
                told(&id);
            }
            let found = match self.list_package_by_id(&id) {
                Ok((files, stamp)) => Some((stamp, Self::enqueue(&self, &id, stamp, files))),
                Err(e) => {
                    if !self.stopped() {
                        eprintln!("mods: {id}: {e}");
                    }
                    None
                }
            };
            let _ = walk.found.set(found);
            self.lock().walks.remove(&id);
            self.changed.notify_all();
        }
    }

    /// Looks through the folders of the packages `ids`, several at once, and gives those read within the list budget:
    /// each one's stamp, and the ticket of its hash where that is still to come. The rest go on in the background, their
    /// hashes too, for the next time the list is asked for: hundreds of packages, or a disk busy with a conversion, must
    /// not keep the game from the list of what is installed.
    fn walk_all<'a>(this: &Arc<Self>, ids: &'a [String]) -> Vec<(&'a str, Stamp, Option<u64>)> {
        let deadline = Instant::now() + this.list_budget;
        let walks: Vec<(&str, Arc<Walk>)> = ids.iter().filter_map(|id| Some((id.as_str(), Self::walk_package(this, id)?))).collect();
        let mut st = this.lock();
        loop {
            let now = Instant::now();
            if this.stopped() || now >= deadline || walks.iter().all(|(_, w)| w.found.get().is_some()) {
                break;
            }
            st = this.changed.wait_timeout(st, deadline - now).unwrap_or_else(PoisonError::into_inner).0;
        }
        drop(st);
        walks.iter().filter_map(|(id, w)| w.found.get().copied().flatten().map(|(stamp, ticket)| (*id, stamp, ticket))).collect()
    }

    /// Waits until every ticket is done, the deadline passes or the folder closes.
    fn wait_for(&self, pending: &[(&str, u64)], deadline: Instant) {
        let mut st = self.lock();
        loop {
            let waiting = pending.iter().any(|(id, t)| st.in_flight.get(*id).is_some_and(|f| f.ticket == *t));
            let now = Instant::now();
            if !waiting || self.stopped() || now >= deadline {
                return;
            }
            st = self.changed.wait_timeout(st, deadline - now).unwrap_or_else(PoisonError::into_inner).0;
        }
    }

    /// The package's own folder, as Go's `root.OpenRoot(id)` finds it.
    fn package_root(&self, id: &str) -> io::Result<PathBuf> {
        let p = resolve_in(&self.root, vec![id.into()])?;
        if fs::symlink_metadata(&p)?.is_dir() { Ok(p) } else { Err(io::Error::other(format!("{id} is not a folder"))) }
    }

    /// The folders that are packages: named by a valid id and holding a `mod.json` of their own (one linked from
    /// another package doesn't count), sorted. Anything else in the folder (a README, a zip, a folder named otherwise)
    /// is left alone.
    fn package_ids(&self) -> io::Result<Vec<String>> {
        let mut ids = Vec::new();
        for e in fs::read_dir(&self.root)? {
            let e = e?;
            let Ok(name) = e.file_name().into_string() else { continue };
            if is_package_id(&name) && self.has_manifest(&name) {
                ids.push(name);
            }
        }
        ids.sort();
        Ok(ids)
    }

    fn has_manifest(&self, id: &str) -> bool {
        self.package_root(id)
            .and_then(|pkg| resolve_in(&pkg, vec!["mod.json".into()]))
            .and_then(fs::symlink_metadata)
            .is_ok_and(|m| m.is_file())
    }

    fn list_package_by_id(&self, id: &str) -> io::Result<(Vec<Listed>, Stamp)> {
        list_package(&self.package_root(id)?)
    }

    fn compute_package_hash(&self, id: &str, files: &[Listed]) -> io::Result<String> {
        let pkg = self.package_root(id)?;
        let mut sums = Vec::with_capacity(files.len());
        for f in files {
            if self.stopped() {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "the mods folder closed"));
            }
            let path = resolve_in(&pkg, f.parts.clone())?;
            let sum = match &self.hash_file {
                Some(hook) => hook(&path)?,
                None => hash_file_until(&path, &self.stop)?,
            };
            self.files_hashed.fetch_add(1, Ordering::SeqCst);
            sums.push((f.key.as_slice(), sum));
        }
        Ok(hash_package(&sums))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    // The vector from src/lib/mods/mod-manifest.ts packageHash: mod.json = `{"a":1}`, ring/track.glb = `glb-bytes`
    const VECTOR_MOD_JSON: &str = "015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862";
    const VECTOR_TRACK_GLB: &str = "73b18949c3b005215fc7c63efc8c29d5b31ce0760ca9a2f60396cc41b12e970f";
    const VECTOR_PACKAGE: &str = "0a87214af104da9524508e9dd80ac73d8479d7ce1ef462857e6bda7d202aaa4a";

    struct Temp(PathBuf);

    impl Temp {
        fn new(tag: &str) -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let k = NEXT.fetch_add(1, Ordering::SeqCst);
            let dir = std::env::temp_dir().join(format!("lc-desktop-mods-{tag}-{}-{k}", std::process::id()));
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

    fn write_files(dir: &Path, files: &[(&str, &str)]) {
        for (name, body) in files {
            let p = dir.join(name);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, body).unwrap();
        }
    }

    /// `<tmp>/mods` with acme.ring (the vector package), and `<tmp>/secret.txt` beside it.
    fn fixture(tag: &str) -> (Temp, PathBuf) {
        let t = Temp::new(tag);
        let mods = t.0.join("mods");
        write_files(&mods, &[("acme.ring/mod.json", "{\"a\":1}"), ("acme.ring/ring/track.glb", "glb-bytes")]);
        write_files(&t.0, &[("secret.txt", "TOP SECRET")]);
        (t, mods)
    }

    #[derive(Deserialize, Debug)]
    struct Idx {
        format: i64,
        packages: Vec<Entry>,
    }

    #[derive(Deserialize, Debug)]
    struct Entry {
        id: String,
        #[serde(default)]
        hash: String,
    }

    fn index(m: &ModsFolder) -> Idx {
        serde_json::from_slice(&m.index_json()).unwrap()
    }

    #[test]
    fn hash_package_vector() {
        assert_eq!(hash_package(&[("ring/track.glb", VECTOR_TRACK_GLB), ("mod.json", VECTOR_MOD_JSON)]), VECTOR_PACKAGE);
        assert_eq!(hash_file(&fixture("hf").0.0.join("mods/acme.ring/mod.json")).unwrap(), VECTOR_MOD_JSON);
    }

    #[test]
    fn utf16_order() {
        // JavaScript sorts U+1F600 (a surrogate pair, 0xD83D…) before U+E000; by code point it would come after
        let a = "\u{1F600}".as_bytes();
        let b = "\u{E000}".as_bytes();
        assert!(go_utf16(a) < go_utf16(b) && a > b);
        let h1 = hash_package(&[(a, "x"), (b, "y")]);
        let h2 = hash_package(&[(b, "y"), (a, "x")]);
        assert_eq!(h1, h2);
        let mut want = Sha256::new();
        want.update("\u{1F600}\tx\n\u{E000}\ty\n");
        assert_eq!(h1, hex(&want.finalize()));
        // An invalid byte is one U+FFFD each, as Go's []rune
        assert_eq!(go_utf16(b"a\xff\xfeb"), vec![0x61, 0xFFFD, 0xFFFD, 0x62]);
        assert_eq!(go_utf16(b"\xed\xa0\x80"), vec![0xFFFD; 3]);
    }

    #[test]
    fn package_ids() {
        for ok in ["acme.ring", "a.b", "0-_.9_-", "abcdefghijklmnop.abcdefghijklmnopqrstuvwx"] {
            assert!(is_package_id(ok), "{ok}");
        }
        for bad in ["Acme.Caps", "nodot", "-acme.ring", "acme.-ring", "acme.ring.x", ".ring", "acme.", "abcdefghijklmnopq.a", "a.abcdefghijklmnopqrstuvwxy", "acme.ring\n", "_catalogue"] {
            assert!(!is_package_id(bad), "{bad}");
        }
    }

    #[test]
    fn safe_mod_paths() {
        for p in ["mod.json", "ring/track.glb", "a/b/c.ktx2"] {
            assert!(is_safe_mod_path(p), "{p}");
        }
        let long = "a".repeat(241);
        for p in ["", "/mod.json", "../x", "a/../b", "./a", "a//b", "a\\b", "c:x", "a?b", "a#b", "a\u{0}b", "a\u{7f}b", "a\u{85}b", long.as_str()] {
            assert!(!is_safe_mod_path(p), "{p:?}");
        }
        assert!(is_safe_mod_path(&"a".repeat(240)));
    }

    #[test]
    fn archive_junk() {
        for p in [".DS_Store", "a/.DS_Store", "Thumbs.db", "a/thumbs.DB", "__MACOSX/._x", "a/__MACOSX/x", "Thumb\u{17f}.db"] {
            assert!(is_archive_junk(p.as_bytes()), "{p}");
        }
        for p in ["mod.json", "a/__MACOSXy/x", "a.DS_Store", "Thumbs.dbx"] {
            assert!(!is_archive_junk(p.as_bytes()), "{p}");
        }
    }

    #[test]
    fn extensions_and_types() {
        assert_eq!(go_ext("a/b.tar.GZ"), ".GZ");
        assert_eq!(go_ext("a.b/c"), "");
        assert_eq!(go_ext(".DS_Store"), ".DS_Store");
        assert_eq!(mod_content_type("ring/TRACK.GLB"), Some("model/gltf-binary"));
        assert_eq!(mod_content_type("notes.md"), Some("text/markdown; charset=utf-8"));
        for no in ["page.html", "image.svg", "noextension", "code.js"] {
            assert_eq!(mod_content_type(no), None, "{no}");
        }
        assert_eq!(catalogue_content_type("catalogue.json"), Some("application/json"));
        assert_eq!(catalogue_content_type("acme.ring.zip"), Some("application/zip"));
        for no in ["other.json", "page.html", "sub/acme.ring.zip", "readme.txt", "acme.ring.zip.html", "", "../x.zip", "a:b.zip"] {
            assert_eq!(catalogue_content_type(no), None, "{no}");
        }
        assert_eq!(go_hex(-255), "-ff");
        assert_eq!(go_hex(255), "ff");
    }

    #[test]
    fn index_vector_without_junk() {
        let (_t, mods) = fixture("vector");
        // Junk an archiver or file manager leaves is not part of the package
        write_files(&mods.join("acme.ring"), &[(".DS_Store", "finder"), ("ring/.DS_Store", "finder"), ("ring/Thumbs.db", "explorer"), ("__MACOSX/._mod.json", "fork")]);
        let m = ModsFolder::new(&mods, None).unwrap();
        let idx = index(&m);
        assert_eq!(idx.format, 1);
        assert_eq!(idx.packages.len(), 1);
        assert_eq!((idx.packages[0].id.as_str(), idx.packages[0].hash.as_str()), ("acme.ring", VECTOR_PACKAGE));
        assert_eq!(String::from_utf8(m.index_json()).unwrap(), format!("{{\"format\":1,\"packages\":[{{\"id\":\"acme.ring\",\"hash\":\"{VECTOR_PACKAGE}\"}}]}}"));
    }

    #[test]
    fn invalid_folders_ignored() {
        let (_t, mods) = fixture("invalid");
        write_files(
            &mods,
            &[
                ("Acme.Caps/mod.json", "{}"),
                ("nodot/mod.json", "{}"),
                ("acme.nomod/track.glb", "x"),
                ("acme.toolongnamexxxxxxxxxxxxxxxxxxxx/mod.json", "{}"),
                ("-acme.ring/mod.json", "{}"),
                ("README.txt", "drop packages here"),
                ("acme.file", "a file, not a folder"),
                ("acme.dirmod/mod.json/x", "mod.json is a folder"),
            ],
        );
        let m = ModsFolder::new(&mods, None).unwrap();
        let idx = index(&m);
        assert_eq!(idx.packages.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["acme.ring"]);
        for p in ["nodot/mod.json", "Acme.Caps/mod.json", "acme.nomod/track.glb", "README.txt", "acme.ring", "acme.ring/", "acme.ring/missing.glb"] {
            assert!(m.package_file(p).is_none(), "{p}");
        }
        let f = m.package_file("acme.ring/ring/track.glb").unwrap();
        assert_eq!(fs::read(&f.path).unwrap(), b"glb-bytes");
    }

    #[test]
    fn hash_cache_by_stamp() {
        let (_t, mods) = fixture("stamp");
        let m = ModsFolder::new(&mods, None).unwrap();
        let track = mods.join("acme.ring/ring/track.glb");
        let mtime = fs::metadata(&track).unwrap().modified().unwrap();
        assert_eq!(m.package_hash("acme.ring").unwrap(), VECTOR_PACKAGE);

        // Same size and time: the kept hash is used, without reading the files
        let rewrite = |p: &Path, body: &str, t: SystemTime| {
            let mut f = fs::OpenOptions::new().write(true).truncate(true).open(p).unwrap();
            f.write_all(body.as_bytes()).unwrap();
            f.set_modified(t).unwrap();
        };
        rewrite(&track, "GLB-BYTES", mtime);
        let read = m.files_hashed();
        assert_eq!(m.package_hash("acme.ring").unwrap(), VECTOR_PACKAGE);
        assert_eq!(m.files_hashed(), read);

        // A newer time: hashed again
        rewrite(&track, "GLB-BYTES", mtime + Duration::from_secs(60));
        assert_ne!(m.package_hash("acme.ring").unwrap(), VECTOR_PACKAGE);

        // Restored, then a new file: hashed again
        fs::write(&track, "glb-bytes").unwrap();
        assert_eq!(m.package_hash("acme.ring").unwrap(), VECTOR_PACKAGE);
        fs::write(mods.join("acme.ring/ring/extra.json"), "{}").unwrap();
        assert_ne!(m.package_hash("acme.ring").unwrap(), VECTOR_PACKAGE);
        fs::remove_file(mods.join("acme.ring/ring/extra.json")).unwrap();

        // The same size and an older time (a zip unpacked over it keeps the archive's times): hashed again
        let before = m.package_hash("acme.ring").unwrap();
        rewrite(&mods.join("acme.ring/mod.json"), "{\"b\":2}", mtime - Duration::from_secs(3600));
        assert_ne!(m.package_hash("acme.ring").unwrap(), before);
    }

    #[test]
    fn pre_1970_times_count_down() {
        assert_eq!(unix_nano(UNIX_EPOCH - Duration::new(1, 500)), -1_000_000_500);
        // Windows keeps a time in steps of 100 ns: the 7 ns the other systems hold are no time of its
        let ns = if cfg!(windows) { 700 } else { 7 };
        assert_eq!(unix_nano(UNIX_EPOCH + Duration::new(2, ns)), 2_000_000_000 + i64::from(ns));
    }

    #[cfg(unix)]
    #[test]
    fn links_scoped_like_go_root() {
        use std::os::unix::fs::symlink;
        let (t, mods) = fixture("links");
        let pkg = mods.join("acme.ring");
        symlink("ring/track.glb", pkg.join("inside.glb")).unwrap();
        symlink("ring/../ring/./track.glb", pkg.join("dotted.glb")).unwrap();
        symlink("../../secret.txt", pkg.join("climb.txt")).unwrap();
        symlink(t.0.join("secret.txt"), pkg.join("absolute.txt")).unwrap();
        symlink(pkg.join("ring/track.glb"), pkg.join("absolute-inside.glb")).unwrap();
        symlink("ring", pkg.join("dirlink")).unwrap();
        symlink("loop-b", pkg.join("loop-a.json")).unwrap();
        symlink("loop-a.json", pkg.join("loop-b")).unwrap();
        symlink("nowhere", pkg.join("dangling.json")).unwrap();
        let p = |r: &str| rel_parts(r);
        assert_eq!(resolve_in(&pkg, p("inside.glb")).unwrap(), pkg.join("ring/track.glb"));
        assert_eq!(resolve_in(&pkg, p("dotted.glb")).unwrap(), pkg.join("ring/track.glb"));
        assert_eq!(resolve_in(&pkg, p("dirlink/track.glb")).unwrap(), pkg.join("ring/track.glb"));
        assert_eq!(resolve_in(&pkg, p("climb.txt")).unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        // Go's os.Root refuses an absolute target even when it leads inside
        assert_eq!(resolve_in(&pkg, p("absolute.txt")).unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(resolve_in(&pkg, p("absolute-inside.glb")).unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert!(resolve_in(&pkg, p("loop-a.json")).is_err());
        assert_eq!(resolve_in(&pkg, p("dangling.json")).unwrap_err().kind(), io::ErrorKind::NotFound);
        assert!(resolve_in(&pkg, p("mod.json/x")).is_err());
        // Eight links in a row are followed, a ninth is one too many (Go's rootMaxSymlinks)
        symlink("mod.json", pkg.join("chain1")).unwrap();
        for k in 2..=9 {
            symlink(format!("chain{}", k - 1), pkg.join(format!("chain{k}"))).unwrap();
        }
        assert_eq!(resolve_in(&pkg, p("chain8")).unwrap(), pkg.join("mod.json"));
        assert!(resolve_in(&pkg, p("chain9")).is_err());

        let m = ModsFolder::new(&mods, None).unwrap();
        assert!(m.package_file("acme.ring/inside.glb").is_some());
        assert!(m.package_file("acme.ring/dirlink/track.glb").is_some());
        for no in ["acme.ring/climb.txt", "acme.ring/absolute.txt", "acme.ring/absolute-inside.glb", "acme.ring/loop-a.json", "acme.ring/dangling.json"] {
            assert!(m.package_file(no).is_none(), "{no}");
        }
        // The listing keeps the links that lead to a file inside (not the folder link, not the ninth of a chain)
        let (files, _) = list_package(&pkg).unwrap();
        let keys: Vec<String> = files.iter().map(|f| String::from_utf8(f.key.clone()).unwrap()).collect();
        let chain: Vec<String> = (1..=8).map(|k| format!("chain{k}")).collect();
        assert_eq!(keys, [chain, vec!["dotted.glb".into(), "inside.glb".into(), "mod.json".into(), "ring/track.glb".into()]].concat());
    }

    /// A folder is a package only by a mod.json of its own: one linked from another package lists nothing.
    #[cfg(unix)]
    #[test]
    fn linked_manifest_ignored() {
        let (_t, mods) = fixture("linkedmanifest");
        fs::create_dir_all(mods.join("evil.link")).unwrap();
        std::os::unix::fs::symlink("../acme.ring/mod.json", mods.join("evil.link/mod.json")).unwrap();
        let m = ModsFolder::new(&mods, None).unwrap();
        assert_eq!(index(&m).packages.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["acme.ring"]);
        assert!(m.package_file("evil.link/mod.json").is_none());
    }

    /// A package's files are served only as the types a package may carry, and sandboxed even then.
    #[test]
    fn serves_only_package_file_types() {
        let (_t, mods) = fixture("types");
        write_files(&mods.join("acme.ring"), &[("page.html", "<script>alert(1)</script>"), ("image.svg", "<svg onload=alert(1)></svg>"), ("noextension", "<script>"), ("code.js", "alert(1)"), ("notes.md", "# notes")]);
        let m = ModsFolder::new(&mods, None).unwrap();
        for p in ["acme.ring/page.html", "acme.ring/image.svg", "acme.ring/noextension", "acme.ring/code.js"] {
            assert!(m.package_file(p).is_none(), "{p}");
        }
        let f = m.package_file("acme.ring/ring/track.glb").unwrap();
        let h = f.headers();
        assert_eq!(h[2], ("content-type", "model/gltf-binary".to_owned()));
        assert_eq!(h[1], ("content-security-policy", SANDBOX_POLICY.to_owned()));
        assert_eq!(h[0], ("cache-control", "no-cache".to_owned()));
        assert_eq!(h[3].1, format!("\"9-{:x}\"", unix_nano(f.modified)));
        assert!(m.package_file("acme.ring/notes.md").unwrap().content_type.starts_with("text/markdown"));
    }

    #[test]
    fn catalogue_folder() {
        let (_t, mods) = fixture("catalogue");
        write_files(
            &mods.join(CATALOGUE_FOLDER),
            &[
                ("catalogue.json", "{\"format\":1,\"packages\":[]}"),
                ("acme.ring.zip", "PK-zip"),
                ("acme.ring.webp", "RIFF"),
                ("other.json", "{}"),
                ("page.html", "<script>alert(1)</script>"),
                ("sub/acme.ring.zip", "PK-nested"),
                ("Thumbs.db", "explorer"),
                ("readme.txt", "notes"),
                ("acme.ring.zip.html", "<b>no</b>"),
            ],
        );
        let m = ModsFolder::new(&mods, None).unwrap();
        for (name, body, ct) in [("catalogue.json", "{\"format\":1,\"packages\":[]}", "application/json"), ("acme.ring.zip", "PK-zip", "application/zip"), ("acme.ring.webp", "RIFF", "image/webp")] {
            let f = m.catalogue_file(name).unwrap();
            assert_eq!((fs::read_to_string(&f.path).unwrap().as_str(), f.content_type), (body, ct));
            assert_eq!(f.headers()[0].1, "no-cache");
            assert_eq!(f.headers()[1].1, SANDBOX_POLICY);
        }
        for p in ["other.json", "page.html", "sub/acme.ring.zip", "readme.txt", "acme.ring.zip.html", "missing.zip", "", "../secret.txt", "../acme.ring/mod.json"] {
            assert!(m.catalogue_file(p).is_none(), "{p}");
        }
        // The folder is not a package: the index leaves it out
        assert_eq!(index(&m).packages.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["acme.ring"]);
    }

    #[cfg(unix)]
    #[test]
    fn catalogue_link_out() {
        let (t, mods) = fixture("cataloguelink");
        fs::create_dir_all(mods.join(CATALOGUE_FOLDER)).unwrap();
        std::os::unix::fs::symlink(t.0.join("secret.txt"), mods.join("_catalogue/secret.zip")).unwrap();
        std::os::unix::fs::symlink("../acme.ring/mod.json", mods.join("_catalogue/pkg.zip")).unwrap();
        let m = ModsFolder::new(&mods, None).unwrap();
        assert!(m.catalogue_file("secret.zip").is_none());
        assert!(m.catalogue_file("pkg.zip").is_none());
    }

    #[test]
    fn no_catalogue_folder() {
        let (_t, mods) = fixture("nocatalogue");
        let m = ModsFolder::new(&mods, None).unwrap();
        assert!(m.catalogue_file("catalogue.json").is_none());
    }

    #[test]
    fn missing_folder_refused() {
        let t = Temp::new("missing");
        assert!(ModsFolder::new(t.0.join("nope"), None).is_err());
        fs::write(t.0.join("file"), "x").unwrap();
        assert!(ModsFolder::new(t.0.join("file"), None).is_err());
    }

    #[test]
    fn corrupt_and_deleted_cache_recovery() {
        let (t, mods) = fixture("corrupt");
        let cache = t.0.join("config").join(MOD_HASHES_CACHE_FILE);
        fs::create_dir_all(cache.parent().unwrap()).unwrap();
        for prepare in ["{corrupt", "{\"format\":99,\"packages\":{\"acme.ring\":{\"stamp\":\"bad\",\"hash\":\"bad\"}}}", ""] {
            if prepare.is_empty() {
                let _ = fs::remove_file(&cache);
            } else {
                fs::write(&cache, prepare).unwrap();
            }
            let m = ModsFolder::new(&mods, Some(cache.clone())).unwrap();
            let idx = index(&m);
            assert_eq!(idx.packages.len(), 1);
            assert_eq!(idx.packages[0].hash, VECTOR_PACKAGE, "{prepare}");
            m.close();
        }
        // A bad entry is dropped, the rest kept
        let stamp = list_package(&mods.join("acme.ring")).unwrap().1;
        let good = format!("{{\"format\":1,\"packages\":{{\"acme.ring\":{{\"stamp\":\"{}\",\"hash\":\"{}\"}},\"Bad.Id\":{{\"stamp\":\"{}\",\"hash\":\"{}\"}},\"acme.up\":{{\"stamp\":\"{}\",\"hash\":\"{}\"}}}}}}", hex(&stamp), "a".repeat(64), hex(&stamp), "b".repeat(64), hex(&stamp).to_uppercase(), "c".repeat(64));
        fs::write(&cache, good).unwrap();
        let m = ModsFolder::new(&mods, Some(cache)).unwrap();
        assert_eq!(m.inner.lock().hashes.keys().collect::<Vec<_>>(), ["acme.ring"]);
        // The remembered hash is believed while the stamp holds, as Go does
        assert_eq!(index(&m).packages[0].hash, "a".repeat(64));
        assert_eq!(m.files_hashed(), 0);
    }

    #[test]
    fn cache_file_written_as_go_writes_it() {
        let (t, mods) = fixture("cachefile");
        write_files(&mods, &[("acme.old/mod.json", "{\"a\":2}")]);
        let cache = t.0.join("config").join(MOD_HASHES_CACHE_FILE);
        let m = ModsFolder::new(&mods, Some(cache.clone())).unwrap();
        assert_eq!(index(&m).packages.len(), 2);
        m.close();
        let text = fs::read_to_string(&cache).unwrap();
        let ring = list_package(&mods.join("acme.ring")).unwrap().1;
        assert!(text.starts_with("{\n  \"format\": 1,\n  \"packages\": {\n    \"acme.old\": {\n      \"stamp\": \""), "{text}");
        assert!(text.contains(&format!("    \"acme.ring\": {{\n      \"stamp\": \"{}\",\n      \"hash\": \"{VECTOR_PACKAGE}\"\n    }}\n  }}\n}}\n", hex(&ring))), "{text}");
        // Nothing left behind in the mods folder or beside the cache
        assert_eq!(fs::read_dir(cache.parent().unwrap()).unwrap().count(), 1);

        // Removed and changed: pruned from the file, the changed one hashed afresh
        fs::remove_dir_all(mods.join("acme.old")).unwrap();
        fs::write(mods.join("acme.ring/extra.txt"), "added").unwrap();
        let m = ModsFolder::new(&mods, Some(cache.clone())).unwrap();
        let idx = index(&m);
        assert_eq!(idx.packages.len(), 1);
        assert!(is_hex_sha256(&idx.packages[0].hash) && idx.packages[0].hash != VECTOR_PACKAGE);
        m.close();
        let dc: DiskCache = serde_json::from_slice(&fs::read(&cache).unwrap()).unwrap();
        let packages = dc.packages.unwrap();
        assert!(!packages.contains_key("acme.old"));
        assert_eq!(packages["acme.ring"].hash.as_deref(), Some(idx.packages[0].hash.as_str()));
    }

    #[test]
    fn wait_budget_then_background_completion() {
        let (_t, mods) = fixture("budget");
        let release = Arc::new((Mutex::new(false), Condvar::new()));
        let r = Arc::clone(&release);
        let hook: HashFileFn = Arc::new(move |p: &Path| {
            let (lock, cv) = &*r;
            let mut open = lock.lock().unwrap();
            while !*open {
                open = cv.wait(open).unwrap();
            }
            hash_file(p)
        });
        let m = ModsFolder::with_options(&mods, None, ModsOptions { wait_budget: Duration::from_millis(50), hash_file: Some(hook), ..ModsOptions::default() }).unwrap();
        m.start_warm();
        let started = Instant::now();
        let idx = index(&m);
        assert!(started.elapsed() < Duration::from_millis(1500), "{:?}", started.elapsed());
        assert_eq!(idx.packages.len(), 1);
        assert_eq!((idx.packages[0].id.as_str(), idx.packages[0].hash.as_str()), ("acme.ring", ""));
        assert!(!String::from_utf8(m.index_json()).unwrap().contains("hash"));

        *release.0.lock().unwrap() = true;
        release.1.notify_all();
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            if index(&m).packages[0].hash == VECTOR_PACKAGE {
                break;
            }
            assert!(Instant::now() < deadline, "the background hash never came");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    // Go's TestModsServeIndexListsPackagesWhoseFoldersAreSlow: the game waits a second and a half for the list and
    // starts with no mods when it doesn't come. Folders slow to look through (hundreds of packages, a disk busy
    // converting another) leave packages without a hash, never without the list.
    #[test]
    fn packages_whose_folders_are_slow_are_listed() {
        let t = Temp::new("slow");
        let mods = t.0.join("mods");
        for i in 0..40 {
            write_files(&mods, &[(&format!("acme.p{i}/mod.json"), "{\"a\":1}")]);
        }
        let release = Arc::new((Mutex::new(false), Condvar::new()));
        let (active, most, walks) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let (r, a, mx, w) = (Arc::clone(&release), Arc::clone(&active), Arc::clone(&most), Arc::clone(&walks));
        let hook: BeforeListFn = Arc::new(move |_: &str| {
            w.fetch_add(1, Ordering::SeqCst);
            mx.fetch_max(a.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
            let (lock, cv) = &*r;
            let mut open = lock.lock().unwrap();
            while !*open {
                open = cv.wait(open).unwrap();
            }
            a.fetch_sub(1, Ordering::SeqCst);
        });
        let m = ModsFolder::with_options(&mods, None, ModsOptions { before_list: Some(hook), ..ModsOptions::default() }).unwrap();
        let started = Instant::now();
        let idx = index(&m);
        assert!(started.elapsed() < Duration::from_millis(1400), "the list took {:?}, longer than the game waits", started.elapsed());
        assert_eq!(idx.packages.len(), 40);
        assert!(most.load(Ordering::SeqCst) <= LIST_WORKERS, "{} folders looked through at once", most.load(Ordering::SeqCst));
        // Asked again meanwhile, it waits for the same walks rather than starting them over
        index(&m);
        assert!(walks.load(Ordering::SeqCst) <= LIST_WORKERS, "{} walks started", walks.load(Ordering::SeqCst));
        // Once the disk is free, the same list has every hash
        *release.0.lock().unwrap() = true;
        release.1.notify_all();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let hashed = index(&m).packages.iter().filter(|p| is_hex_sha256(&p.hash)).count();
            if hashed == 40 {
                break;
            }
            assert!(Instant::now() < deadline, "{hashed} of the 40 packages have a hash");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn worker_cap() {
        let t = Temp::new("cap");
        let mods = t.0.join("mods");
        for id in ["acme.p1", "acme.p2", "acme.p3", "acme.p4", "acme.p5", "acme.p6"] {
            write_files(&mods, &[(&format!("{id}/mod.json"), "{\"a\":1}"), (&format!("{id}/data.bin"), id)]);
        }
        let active = Arc::new(AtomicUsize::new(0));
        let most = Arc::new(AtomicUsize::new(0));
        let (a, mx) = (Arc::clone(&active), Arc::clone(&most));
        let hook: HashFileFn = Arc::new(move |p: &Path| {
            let cur = a.fetch_add(1, Ordering::SeqCst) + 1;
            mx.fetch_max(cur, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(15));
            a.fetch_sub(1, Ordering::SeqCst);
            hash_file(p)
        });
        let m = ModsFolder::with_options(&mods, None, ModsOptions { workers: 2, wait_budget: Duration::from_secs(2), hash_file: Some(hook), ..ModsOptions::default() }).unwrap();
        m.start_warm();
        let idx = index(&m);
        assert_eq!(idx.packages.len(), 6);
        for p in &idx.packages {
            assert!(is_hex_sha256(&p.hash), "{} {:?}", p.id, p.hash);
        }
        assert!(most.load(Ordering::SeqCst) <= 2, "{}", most.load(Ordering::SeqCst));
    }

    #[test]
    fn close_stops_and_saves_once() {
        let (t, mods) = fixture("close");
        let cache = t.0.join("cfg").join(MOD_HASHES_CACHE_FILE);
        let m = ModsFolder::new(&mods, Some(cache.clone())).unwrap();
        m.start_warm();
        assert_eq!(m.package_hash("acme.ring").unwrap(), VECTOR_PACKAGE);
        m.close();
        m.close();
        assert!(cache.is_file());
        // Closed: nothing more is queued, the index still answers
        assert_eq!(index(&m).packages.len(), 1);
    }

    #[test]
    fn readme_in_a_new_folder_only() {
        let t = Temp::new("readme");
        let dir = t.0.join("a/mods");
        make_mods_dir(&dir).unwrap();
        let text = fs::read_to_string(dir.join(README_FILE)).unwrap();
        assert_eq!(text, crate::system_text(README));
        assert!(text.lines().count() > 3 && !text.contains("\r\r") && text.contains("\r\n") == cfg!(windows), "{text:?}");
        // A folder that is there, even empty, is left as it is (Go's makeModsDir)
        let empty = t.0.join("empty");
        fs::create_dir_all(&empty).unwrap();
        make_mods_dir(&empty).unwrap();
        assert_eq!(fs::read_dir(&empty).unwrap().count(), 0);
        assert_eq!(mod_hashes_cache_path(Path::new("cfg")), Path::new("cfg").join("mod-hashes.json"));
    }
}
