//! The data folder: where the launcher keeps what grows as the player plays, and moving it (`launcher/datafolder.go`,
//! `launcher/datafolder_unix.go`, `launcher/datafolder_windows.go`, and the data folder's API in
//! `launcher/dataapi.go`).
//!
//! The data folder holds the browser profile the game runs in (the saves, the settings and the circuits and cars the
//! browser downloaded), the site's files the launcher kept, and the converter's downloaded tools, as `browser/`,
//! `site/` and `toolchain/`. By default that is the config folder; a player short of space on that drive picks
//! another in the game, which saves the choice in `data-folder.json` as a pending change.
//!
//! A change is put in place when the launcher starts, before anything opens the folder: the launcher that took the
//! change ends the browser (its profile can't move while it runs) and starts a new launcher, which moves the data
//! ([`apply_data_change`]) and opens the game again. Moving copies into an empty or new folder, checks the copy, saves
//! the new choice, and only then removes the old data; a failed move leaves the old data as it was and goes on with
//! it, the reason saved as `lastError` for the game to show.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError, TryLockError};

use serde::Serialize;
use tokio::sync::watch;

use crate::paths::{self, APP_FOLDER_NAME, DATA_CHOICE_FILE, DataChoice, DataSource, PART_BROWSER, PART_SITE, PART_TOOLCHAIN, PendingData, clean};
use crate::toolchain::while_held;

/// The remembered mod package hashes, in the config folder.
pub const MOD_HASHES_CACHE_FILE: &str = "mod-hashes.json";
/// What the installed packages were converted from, in the config folder ([`crate::jobs`]).
pub const IMPORT_RECORDS_FILE: &str = "imports.json";
/// Sits in a folder data is being moved into: an unfinished move is the launcher's to clear.
pub const MOVING_MARKER: &str = ".librecorsa-moving";
/// Names a part while it is copied, before it is checked and renamed into place.
pub const STAGING_PREFIX: &str = ".moving-";
/// In the config folder, holds the number of the launcher changing the data folder: a launcher on another port, which
/// the port held doesn't keep out, leaves the change to it.
pub const MOVE_LOCK_FILE: &str = "data-move.lock";
/// The folder the data goes in when a `LibreCorsa` folder in the one picked is the launcher's own (a portable install
/// in `D:\LibreCorsa`, and `D:\` picked).
pub const DATA_FOLDER_ALT_NAME: &str = "LibreCorsa Data";
/// The room left on a drive after a move.
pub const MOVE_MARGIN: i64 = 256 << 20;
/// The data folder's parts. The toolchain never moves: uv's cache and Python installs in it may hold their own
/// absolute paths, so it is downloaded again in the new folder and the old one removed.
pub const DATA_PARTS: [&str; 3] = [PART_BROWSER, PART_SITE, PART_TOOLCHAIN];
/// What the launcher itself keeps in the config folder beside the data: they never move, and don't make that folder
/// count as holding anything when the data goes back there.
const LAUNCHER_OWN_FILES: [&str; 11] = [
    "launcher.log",
    "launcher.log.1",
    "update",
    "converter",
    DATA_CHOICE_FILE,
    MOVE_LOCK_FILE,
    MOD_HASHES_CACHE_FILE,
    IMPORT_RECORDS_FILE,
    crate::window::WINDOW_PREFS_FILE,
    crate::ffbprefs::FFB_PREFS_FILE,
    crate::telemetry::TELEMETRY_PREFS_FILE,
];
/// What a busy launcher says (a conversion, download or update's install runs).
pub const BUSY_MESSAGE: &str = "a conversion or download is already running";

/// `<cfg>/mod-hashes.json`.
#[must_use]
pub fn mod_hashes_cache_path(cfg: &Path) -> PathBuf {
    cfg.join(MOD_HASHES_CACHE_FILE)
}

/// `<cfg>/imports.json`.
#[must_use]
pub fn import_records_path(cfg: &Path) -> PathBuf {
    cfg.join(IMPORT_RECORDS_FILE)
}

/// Saves `c` in `cfg` as `data-folder.json`: a new file in the same folder, put in place whole by a rename. An empty
/// choice removes the file. The JSON is Go's (`json.MarshalIndent` with two spaces, `<`, `>` and `&` escaped, a line
/// end after it), which [`paths::read_data_choice`] reads.
///
/// # Errors
/// When the folder can't be created, or the file written, renamed or removed.
pub fn write_data_choice(cfg: &Path, c: &DataChoice) -> io::Result<()> {
    let p = paths::data_choice_path(cfg);
    if *c == DataChoice::default() {
        return match fs::remove_file(&p) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
    }
    write_json_whole(&p, c)
}

/// Writes `v` as Go's `json.MarshalIndent` with two spaces writes it (`<`, `>` and `&` escaped, a line end after it),
/// in a new file beside its place, then renames it into it: it is never found half written.
///
/// # Errors
/// When the folder can't be made, or the file written or renamed.
pub(crate) fn write_json_whole<T: Serialize>(file: &Path, v: &T) -> io::Result<()> {
    let mut text = serde_json::to_string_pretty(v).map(|s| go_json_escape(&s)).map_err(io::Error::other)?;
    text.push('\n');
    let dir = file.parent().unwrap_or(Path::new("."));
    create_dir_all_mode(dir, 0o755)?;
    let tmp = dir.join(format!("{}.{}", file.file_name().unwrap_or_default().to_string_lossy(), crate::random_hex(8)));
    let written = (|| {
        let mut f = create_new_file(&tmp, 0o600)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        drop(f);
        while_held(|| fs::rename(&tmp, file))
    })();
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

/// Escapes in JSON text what Go's encoder escapes and serde's doesn't: `<`, `>`, `&`, U+2028 and U+2029. They only
/// ever appear inside strings, so the text stays the same JSON.
fn go_json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '<' => out.push_str("\\u003c"),
            '>' => out.push_str("\\u003e"),
            '&' => out.push_str("\\u0026"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            c => out.push(c),
        }
    }
    out
}

/// The name of a data source in the API's JSON: `"default"`, `"saved"` or `"flag"`.
#[must_use]
pub fn source_name(s: DataSource) -> &'static str {
    match s {
        DataSource::Default => "default",
        DataSource::Saved => "saved",
        DataSource::Flag => "flag",
    }
}

/// The saved form of a data folder: "" for the default.
#[must_use]
pub fn choice_for(dir: &Path, default_root: &Path) -> String {
    if same_path(dir, default_root) { String::new() } else { path_string(dir) }
}

/// The parts kept in the data folder: the site's files and the toolchain unless `--cache` or `--toolchain` put them
/// elsewhere.
#[must_use]
pub fn owned_parts(cache_given: bool, toolchain_given: bool) -> Vec<&'static str> {
    let mut parts = vec![PART_BROWSER];
    if !cache_given {
        parts.push(PART_SITE);
    }
    if !toolchain_given {
        parts.push(PART_TOOLCHAIN);
    }
    parts
}

/// The system's disks usually ignore letter case in names on Windows and macOS.
const CASE_INSENSITIVE_PATHS: bool = cfg!(windows) || cfg!(target_os = "macos");

/// Whether `a` and `b` are the same, letter case aside (Go's `strings.EqualFold`, near enough).
fn equal_fold(a: &str, b: &str) -> bool {
    a.chars().flat_map(char::to_lowercase).eq(b.chars().flat_map(char::to_lowercase))
}

/// A path as the JSON and the messages carry it.
fn path_string(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// Whether `a` and `b` are the same folder: the same file when both exist, else the same clean path, letter case
/// aside on Windows and macOS.
#[must_use]
pub fn same_path(a: &Path, b: &Path) -> bool {
    if let (Ok(ia), Ok(ib)) = (fs::metadata(a), fs::metadata(b)) {
        return same_file(a, &ia, b, &ib);
    }
    let (a, b) = (clean(a), clean(b));
    if CASE_INSENSITIVE_PATHS { equal_fold(&a.to_string_lossy(), &b.to_string_lossy()) } else { a == b }
}

#[cfg(unix)]
fn same_file(_: &Path, ia: &fs::Metadata, _: &Path, ib: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    ia.dev() == ib.dev() && ia.ino() == ib.ino()
}

/// Windows' file ids need the unstable `windows_by_handle`: the two paths with every link and short name resolved
/// stand in for them.
#[cfg(not(unix))]
fn same_file(a: &Path, _: &fs::Metadata, b: &Path, _: &fs::Metadata) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => equal_fold(&a.to_string_lossy(), &b.to_string_lossy()),
        _ => false,
    }
}

/// Whether `p` is `dir` or inside it, from the paths alone (Go's `filepath.Rel` not climbing out). Letter case counts
/// except on Windows.
#[must_use]
pub fn is_within(p: &Path, dir: &Path) -> bool {
    let (p, d) = (clean(p), clean(dir));
    if p.is_absolute() != d.is_absolute() {
        return false;
    }
    let parts = |x: &Path| x.components().filter(|c| c.as_os_str() != ".").map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>();
    let (pp, dd) = (parts(&p), parts(&d));
    if dd.is_empty() {
        return pp.first().is_none_or(|c| c != "..");
    }
    let same = |a: &String, b: &String| if cfg!(windows) { equal_fold(a, b) } else { a == b };
    pp.len() >= dd.len() && pp.iter().zip(&dd).all(|(a, b)| same(a, b))
}

/// Whether `p` is a folder (a link to one counts).
fn is_dir(p: &Path) -> bool {
    p.is_dir()
}

/// The folder the data goes in when the player picks `dir`: a `LibreCorsa` folder inside it, unless it is one already,
/// so the data never mixes with what the picked folder holds (`D:\` becomes `D:\LibreCorsa`).
#[must_use]
pub fn data_target_for(dir: &Path) -> PathBuf {
    let dir = clean(dir);
    if let Some(base) = dir.file_name().map(|b| b.to_string_lossy().into_owned())
        && (equal_fold(&base, APP_FOLDER_NAME) || equal_fold(&base, DATA_FOLDER_ALT_NAME))
    {
        return dir;
    }
    dir.join(APP_FOLDER_NAME)
}

/// What checking a new data folder needs to know.
#[derive(Clone, Debug, Default)]
pub struct DataPlace {
    /// The config folder
    pub cfg: PathBuf,
    /// The default data folder (the config folder)
    pub default_root: PathBuf,
    /// The data folder in use
    pub current: PathBuf,
    /// The parts kept in the data folder ([`owned_parts`])
    pub owned: Vec<&'static str>,
    /// Folders the data may not go in: the launcher's own (an update replaces it), the system's temporary one. Empty
    /// paths are skipped.
    pub forbidden: Vec<PathBuf>,
}

/// How a check asks the drives: the system's by default.
pub struct DiskOps<'a> {
    /// The room left for this user on the drive holding a folder ([`free_space`])
    pub free_space: &'a (dyn Fn(&Path) -> io::Result<u64> + 'a),
    /// Whether two folders are on one drive ([`same_volume`])
    pub same_volume: &'a (dyn Fn(&Path, &Path) -> bool + 'a),
}

impl Default for DiskOps<'static> {
    fn default() -> Self {
        Self { free_space: &free_space, same_volume: &same_volume }
    }
}

/// What a folder would do as the data folder, as the API serves it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct DataCheck {
    /// The folder the data would go in ([`data_target_for`] the one picked)
    pub dir: String,
    /// It is the default folder
    pub default: bool,
    pub exists: bool,
    /// It holds a data folder already (switching to it uses that)
    #[serde(rename = "hasData")]
    pub has_data: bool,
    /// The size of the data a move copies
    pub need: i64,
    /// The space on the folder's drive (-1 unknown)
    pub free: i64,
    /// It can be used, starting on what it holds
    #[serde(rename = "canSwitch")]
    pub can_switch: bool,
    /// The data can be moved into it
    #[serde(rename = "canMove")]
    pub can_move: bool,
    /// Why it can't be used at all: "not-absolute", "same", "nested", "launcher", "not-folder", "not-writable"
    #[serde(skip_serializing_if = "String::is_empty")]
    pub problem: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub message: String,
    /// Why the data can't move there: "has-data", "not-empty", "no-space"
    #[serde(rename = "moveProblem", skip_serializing_if = "String::is_empty")]
    pub move_problem: String,
    #[serde(rename = "moveMessage", skip_serializing_if = "String::is_empty")]
    pub move_message: String,
}

impl DataPlace {
    /// Whether `dir` is one of the forbidden folders, or inside or around one.
    fn is_forbidden(&self, dir: &Path) -> bool {
        self.forbidden.iter().any(|f| !f.as_os_str().is_empty() && (is_within(dir, f) || is_within(f, dir)))
    }

    /// Whether `dir` is one of the forbidden folders or inside one.
    fn in_forbidden(&self, dir: &Path) -> bool {
        self.forbidden.iter().any(|f| !f.as_os_str().is_empty() && is_within(dir, f))
    }

    /// The size of the data a move copies: the owned parts but the toolchain.
    fn need(&self) -> i64 {
        self.owned.iter().filter(|p| **p != PART_TOOLCHAIN).map(|p| data_size(&self.current.join(p))).sum()
    }

    /// Looks at `picked` as the new data folder.
    #[must_use]
    pub fn check(&self, picked: &str) -> DataCheck {
        self.check_with(picked, &DiskOps::default())
    }

    /// [`DataPlace::check`], asking the drives through `disk` (a test gives a full drive).
    #[must_use]
    pub fn check_with(&self, picked: &str, disk: &DiskOps<'_>) -> DataCheck {
        let picked_path = Path::new(picked);
        if picked.is_empty() || !picked_path.is_absolute() {
            return DataCheck {
                dir: picked.to_owned(),
                free: -1,
                problem: "not-absolute".to_owned(),
                message: "Give the folder's full path, such as D:\\Games.".to_owned(),
                ..DataCheck::default()
            };
        }
        let mut dir = data_target_for(picked_path);
        if dir != clean(picked_path) && self.is_forbidden(&dir) && !self.in_forbidden(picked_path) {
            dir = clean(picked_path).join(DATA_FOLDER_ALT_NAME);
        }
        let mut c = DataCheck { dir: path_string(&dir), default: same_path(&dir, &self.default_root), free: -1, ..DataCheck::default() };
        match self.problem(&dir, c.default) {
            Err((code, message)) => {
                c.problem = code.to_owned();
                c.message = message;
                return c;
            }
            Ok((exists, near)) => {
                c.exists = exists;
                self.fill_move(&mut c, &dir, &near, disk);
            }
        }
        c
    }

    /// Why `dir` can't be the data folder at all; else whether it exists, and the nearest folder of it that does.
    fn problem(&self, dir: &Path, is_default: bool) -> Result<(bool, PathBuf), (&'static str, String)> {
        let cur = &self.current;
        if same_path(dir, cur) {
            return Err(("same", "Your data is in this folder already.".to_owned()));
        }
        if is_within(dir, cur) || is_within(cur, dir) {
            return Err(("nested", format!("Pick a folder outside the one your data is in now ({}).", cur.display())));
        }
        if !is_default && (is_within(dir, &self.cfg) || is_within(&self.cfg, dir)) {
            return Err(("launcher", format!("LibreCorsa keeps its own files in {}. Pick a folder outside it.", self.cfg.display())));
        }
        for f in &self.forbidden {
            if !f.as_os_str().is_empty() && (is_within(dir, f) || is_within(f, dir)) {
                return Err(("launcher", format!("{} is a folder LibreCorsa or the system clears or replaces. Pick a folder outside it.", f.display())));
            }
        }
        let exists = match fs::metadata(dir) {
            Ok(info) if !info.is_dir() => return Err(("not-folder", format!("{} is a file, not a folder.", dir.display()))),
            Ok(_) => true,
            Err(e) if e.kind() == io::ErrorKind::NotFound => false,
            Err(e) => return Err(("not-writable", format!("I can't use {}: {}", dir.display(), os_error("stat", dir, &e)))),
        };
        let Some(near) = nearest_existing(dir) else {
            return Err(("not-writable", format!("{} isn't on a drive I can find.", dir.display())));
        };
        if let Err(e) = can_write_in(&near) {
            return Err(("not-writable", format!("I can't write to {}: {e}", near.display())));
        }
        Ok((exists, near))
    }

    /// Fills in what moving the data into `dir` (which can be used) needs, and whether it can.
    fn fill_move(&self, c: &mut DataCheck, dir: &Path, near: &Path, disk: &DiskOps<'_>) {
        c.can_switch = true;
        let state = folder_state(dir, c.default);
        c.has_data = state.has_data;
        c.need = self.need();
        if let Ok(free) = (disk.free_space)(near) {
            c.free = i64::try_from(free.min(1 << 62)).unwrap_or(i64::MAX);
        }
        match move_verdict(state, c.free, c.need, || (disk.same_volume)(&self.current, near)) {
            Some((code, message)) => {
                c.move_problem = code.to_owned();
                c.move_message = message;
            }
            None => c.can_move = true,
        }
    }
}

/// Why the data can't move into a folder holding `state`, on a drive with `free` bytes (-1 unknown) for `need`
/// bytes of data; `same_volume` is asked last, only when space is short (a rename takes none).
fn move_verdict(state: DirState, free: i64, need: i64, same_volume: impl FnOnce() -> bool) -> Option<(&'static str, String)> {
    if state.has_data && !state.ours {
        Some(("has-data", "That folder has LibreCorsa data in it already. Use it as it is, or pick an empty folder to move yours into.".to_owned()))
    } else if !state.empty && !state.ours {
        Some(("not-empty", "That folder has files in it. Moving your data needs an empty or new folder.".to_owned()))
    } else if free >= 0 && free < need.saturating_add(MOVE_MARGIN) && !same_volume() {
        Some(("no-space", format!("That drive has {} free, and your data takes {}.", byte_size(free), byte_size(need))))
    } else {
        None
    }
}

/// `n` bytes for people: "1.5 GB", "300 MB", "12 KB".
#[must_use]
#[allow(clippy::cast_precision_loss)] // sizes far below 2^53 bytes, shown to one decimal
pub fn byte_size(n: i64) -> String {
    if n >= 1 << 30 {
        format!("{:.1} GB", n as f64 / f64::from(1u32 << 30))
    } else if n >= 1 << 20 {
        format!("{:.0} MB", n as f64 / f64::from(1u32 << 20))
    } else {
        format!("{} KB", (n + 1023) / 1024)
    }
}

/// `dir`, or the closest folder above it that exists (`None` when none does).
#[must_use]
pub fn nearest_existing(dir: &Path) -> Option<PathBuf> {
    let mut dir = dir.to_path_buf();
    loop {
        if is_dir(&dir) {
            return Some(dir);
        }
        let parent = dir.parent()?.to_path_buf();
        if parent.as_os_str().is_empty() {
            // Go's filepath.Dir of a bare name is "."
            return is_dir(Path::new(".")).then(|| PathBuf::from("."));
        }
        dir = parent;
    }
}

/// Tries a file in `dir`.
fn can_write_in(dir: &Path) -> Result<(), String> {
    let name = dir.join(format!(".librecorsa-write-{}", crate::random_hex(8)));
    create_new_file(&name, 0o600).map_err(|e| os_error("open", &name, &e))?;
    fs::remove_file(&name).map_err(|e| os_error("remove", &name, &e))
}

/// What a folder holds.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct DirState {
    /// Nothing (the launcher's own files aside in the default folder)
    empty: bool,
    /// A part of a data folder
    has_data: bool,
    /// An unfinished move into it, which the launcher may clear
    ours: bool,
}

fn folder_state(dir: &Path, is_default: bool) -> DirState {
    let entries = match read_dir_sorted(dir) {
        Ok(e) => e,
        Err(e) => return DirState { empty: e.kind() == io::ErrorKind::NotFound, ..DirState::default() },
    };
    let mut st = DirState { empty: true, ..DirState::default() };
    for (name, path) in entries {
        if name == MOVING_MARKER {
            st.ours = true;
        } else if is_default && LAUNCHER_OWN_FILES.contains(&name.as_str()) {
            continue;
        } else if DATA_PARTS.contains(&name.as_str()) && fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir()) {
            st.has_data = true;
        }
        if name != MOVING_MARKER {
            st.empty = false;
        }
    }
    st
}

/// A folder's entries, sorted by name, as (name, path).
fn read_dir_sorted(dir: &Path) -> io::Result<Vec<(String, PathBuf)>> {
    let mut out = Vec::new();
    for e in fs::read_dir(dir)? {
        let e = e?;
        out.push((e.file_name().to_string_lossy().into_owned(), e.path()));
    }
    out.sort_by(|a, b| a.1.file_name().cmp(&b.1.file_name()));
    Ok(out)
}

/// An OS error with what was done and to which path, as Go words them ("open /x: ...").
fn os_error(op: &str, p: &Path, e: &io::Error) -> String {
    format!("{op} {}: {e}", p.display())
}

/// The same, kept an `io::Error` of the same kind.
fn at(op: &'static str, p: &Path) -> impl FnOnce(io::Error) -> io::Error {
    let p = p.to_path_buf();
    move |e| io::Error::new(e.kind(), os_error(op, &p, &e))
}

/// Walks `root` and what is under it, names in order, never following links: `visit` sees each path and its own
/// metadata, a folder before what it holds. The first error stops the walk.
fn walk(root: &Path, visit: &mut dyn FnMut(&Path, &fs::Metadata) -> io::Result<()>) -> io::Result<()> {
    let meta = fs::symlink_metadata(root).map_err(at("lstat", root))?;
    visit(root, &meta)?;
    if meta.is_dir() {
        for (_, child) in read_dir_sorted(root).map_err(at("open", root))? {
            walk(&child, visit)?;
        }
    }
    Ok(())
}

/// The size of the regular files under `dir` (0 when it isn't there; what was counted before an error otherwise).
#[must_use]
pub fn data_size(dir: &Path) -> i64 {
    let (mut bytes, mut files) = (0, 0);
    let _ = tally(dir, &mut bytes, &mut files);
    bytes
}

/// Counts the regular files under `dir` and their bytes. A folder or file that isn't there is no error.
fn tally(dir: &Path, bytes: &mut i64, files: &mut u64) -> io::Result<()> {
    let r = walk(dir, &mut |_, m| {
        if m.file_type().is_file() {
            *bytes += i64::try_from(m.len()).unwrap_or(i64::MAX);
            *files += 1;
        }
        Ok(())
    });
    match r {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        r => r,
    }
}

/// Checks a copy: as many regular files, as many bytes.
fn same_tree(src: &Path, dst: &Path) -> Result<(), String> {
    let (mut sb, mut sf, mut db, mut df) = (0, 0, 0, 0);
    tally(src, &mut sb, &mut sf).map_err(|e| e.to_string())?;
    tally(dst, &mut db, &mut df).map_err(|e| e.to_string())?;
    if sb != db || sf != df {
        return Err(format!("the copy has {df} files ({db} bytes) where there are {sf} ({sb} bytes)"));
    }
    Ok(())
}

/// Copies a file's bytes to `dst`, which must not exist, created with `mode` on unix, and flushed to the disk. The
/// copy step a move uses; a test passes its own to [`MoveOps`].
///
/// # Errors
/// When `src` can't be read or `dst` created or written.
pub fn copy_file_exact(src: &Path, dst: &Path, mode: u32) -> io::Result<()> {
    let mut input = fs::File::open(src).map_err(at("open", src))?;
    let mut out = create_new_file(dst, mode).map_err(at("open", dst))?;
    io::copy(&mut input, &mut out).map_err(at("write", dst))?;
    out.sync_all().map_err(at("sync", dst))
}

/// The permission bits of a file or folder (0o777 where there are none).
#[cfg(unix)]
fn perm_of(m: &fs::Metadata) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    m.permissions().mode() & 0o777
}

#[cfg(not(unix))]
fn perm_of(_: &fs::Metadata) -> u32 {
    0o777
}

/// Sets a folder's permission bits (unix only: Windows folders have none to keep).
#[cfg(unix)]
fn set_perm(p: &Path, mode: u32) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(p, fs::Permissions::from_mode(mode)).map_err(at("chmod", p))
}

#[cfg(not(unix))]
fn set_perm(_: &Path, _: u32) -> io::Result<()> {
    Ok(())
}

/// A new file (never one that exists), with `mode` on unix.
fn create_new_file(p: &Path, mode: u32) -> io::Result<fs::File> {
    let mut o = fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(mode);
    }
    #[cfg(not(unix))]
    let _ = mode;
    o.open(p)
}

/// A folder and those above it, made with `mode` on unix.
fn create_dir_all_mode(p: &Path, mode: u32) -> io::Result<()> {
    make_dir(p, mode, true)
}

/// A folder made with `mode` on unix: with those above it when `recursive`, else one that must not exist.
fn make_dir(p: &Path, mode: u32, recursive: bool) -> io::Result<()> {
    let mut b = fs::DirBuilder::new();
    b.recursive(recursive);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        b.mode(mode);
    }
    #[cfg(not(unix))]
    let _ = mode;
    b.create(p).map_err(at("mkdir", p))
}

/// Removes `p` and what it holds: nothing when it isn't there (Go's `os.RemoveAll`).
fn remove_all(p: &Path) -> io::Result<()> {
    match fs::symlink_metadata(p) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
        Ok(m) if m.is_dir() => match fs::remove_dir_all(p) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(io::Error::new(e.kind(), os_error("unlinkat", p, &e))),
            _ => Ok(()),
        },
        Ok(_) => match fs::remove_file(p) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(io::Error::new(e.kind(), os_error("remove", p, &e))),
            _ => Ok(()),
        },
    }
}

/// Copies a folder's folders and regular files to `dst`, which must not exist, keeping their permissions (a browser
/// profile is the player's alone) and times. Links and anything else are left behind: in a browser profile those are
/// its lock, which means nothing once the browser has ended.
fn copy_exact(src: &Path, dst: &Path, copy_file: &dyn Fn(&Path, &Path, u32) -> io::Result<()>) -> io::Result<()> {
    walk(src, &mut |p, info| {
        let rel = p.strip_prefix(src).map_err(io::Error::other)?;
        let target = if rel.as_os_str().is_empty() { dst.to_path_buf() } else { dst.join(rel) };
        if info.is_dir() {
            let mode = perm_of(info) | 0o700;
            make_dir(&target, mode, !rel.as_os_str().is_empty())?;
            return set_perm(&target, mode);
        }
        if info.file_type().is_file() {
            copy_file(p, &target, perm_of(info) | 0o600)?;
            let mt = info.modified().map_err(at("stat", p))?;
            let f = fs::OpenOptions::new().write(true).open(&target).map_err(at("open", &target))?;
            f.set_times(fs::FileTimes::new().set_accessed(mt).set_modified(mt)).map_err(at("chtimes", &target))?;
        }
        Ok(())
    })
}

/// The steps a move takes on the disk, and how it asks whether the browser runs: the system's by default; a test
/// makes a step fail.
pub struct MoveOps<'a> {
    /// Moves a part on one drive (`fs::rename`); failing, the part is copied, as across drives
    pub rename_dir: &'a (dyn Fn(&Path, &Path) -> io::Result<()> + 'a),
    /// Copies one file's bytes (`copy_file_exact`)
    pub copy_file: &'a (dyn Fn(&Path, &Path, u32) -> io::Result<()> + 'a),
    /// Whether a browser runs on the profile ([`profile_in_use`])
    pub in_use: &'a (dyn Fn(&Path) -> bool + 'a),
}

fn system_rename(a: &Path, b: &Path) -> io::Result<()> {
    fs::rename(a, b)
}

impl Default for MoveOps<'static> {
    fn default() -> Self {
        Self { rename_dir: &system_rename, copy_file: &copy_file_exact, in_use: &profile_in_use }
    }
}

/// Data put in a new folder, until the choice is saved ([`PlacedData::finish`] removes the old data) or isn't
/// ([`PlacedData::undo`] puts it back as it was).
struct PlacedData {
    from: PathBuf,
    to: PathBuf,
    marker: PathBuf,
    /// `to` was made by the move
    created: bool,
    /// Parts renamed into `to` (the only copy), in order
    renamed: Vec<&'static str>,
    /// Parts copied into `to` (the old copy still in `from`)
    copied: Vec<&'static str>,
    /// Parts that don't move, removed from `from` once the move is saved
    dropped: Vec<&'static str>,
}

impl PlacedData {
    /// Puts `from` back as it was and takes the move out of `to`.
    fn undo(&self) -> Result<(), String> {
        let mut errs = Vec::new();
        for p in self.renamed.iter().rev() {
            let (a, b) = (self.to.join(p), self.from.join(p));
            if let Err(e) = fs::rename(&a, &b) {
                errs.push(format!("rename {} {}: {e}", a.display(), b.display()));
            }
        }
        for p in &self.copied {
            if let Err(e) = remove_all(&self.to.join(p)) {
                errs.push(e.to_string());
            }
        }
        if errs.is_empty() {
            let _ = fs::remove_file(&self.marker);
            if self.created {
                let _ = fs::remove_dir(&self.to);
            }
            return Ok(());
        }
        Err(errs.join("\n"))
    }

    /// Once the new choice is saved: the marker goes, and so do the old copies of the parts copied and the parts that
    /// don't move. What couldn't be removed is returned.
    fn finish(self) -> Vec<String> {
        let mut errs = Vec::new();
        if let Err(e) = fs::remove_file(&self.marker) {
            errs.push(os_error("remove", &self.marker, &e));
        }
        for p in self.copied.iter().chain(&self.dropped) {
            if let Err(e) = remove_all(&self.from.join(p)) {
                errs.push(e.to_string());
            }
        }
        errs
    }
}

/// Puts the owned parts of `from` into `to`, which must be empty, new, or left by an unfinished move. Each part is
/// renamed when `from` and `to` are on one drive, else copied under a staging name, checked, and renamed into place.
/// The toolchain doesn't move: the old one goes once the move is saved. On failure `from` is as it was, and `to`
/// holds nothing of the move.
fn place_data(from: &Path, to: &Path, owned: &[&'static str], is_default: bool, ops: &MoveOps<'_>) -> Result<PlacedData, String> {
    let st = folder_state(to, is_default);
    // Parts an unfinished move renamed into `to` already: they are the only copy, and count as placed
    let already = if st.ours {
        recover_unfinished(from, to, is_default)?
    } else if !st.empty {
        return Err(format!("{} isn't empty", to.display()));
    } else {
        Vec::new()
    };
    let created = !is_dir(to);
    create_dir_all_mode(to, 0o755).map_err(|e| e.to_string())?;
    let marker = to.join(MOVING_MARKER);
    write_new_marker(&marker).map_err(|e| os_error("open", &marker, &e))?;
    let mut placed = PlacedData { from: from.to_path_buf(), to: to.to_path_buf(), marker, created, renamed: already, copied: Vec::new(), dropped: Vec::new() };
    for &part in owned {
        let src = from.join(part);
        if !is_dir(&src) {
            continue;
        }
        if part == PART_TOOLCHAIN {
            placed.dropped.push(part);
            continue;
        }
        let dst = to.join(part);
        if (ops.rename_dir)(&src, &dst).is_ok() {
            placed.renamed.push(part);
            continue;
        }
        let staged = to.join(format!("{STAGING_PREFIX}{part}"));
        let step = copy_exact(&src, &staged, ops.copy_file)
            .map_err(|e| format!("copying {}: {e}", src.display()))
            .and_then(|()| same_tree(&src, &staged).map_err(|e| format!("checking the copy of {}: {e}", src.display())))
            .and_then(|()| fs::rename(&staged, &dst).map_err(|e| format!("rename {} {}: {e}", staged.display(), dst.display())));
        if let Err(err) = step {
            let _ = remove_all(&staged);
            return Err(match placed.undo() {
                Ok(()) => err,
                Err(uerr) => format!("{err} (and putting things back failed: {uerr}; your data is still in {})", from.display()),
            });
        }
        placed.copied.push(part);
    }
    // The marker stays until the choice is saved (finish): a move cut short before then is still known as one
    Ok(placed)
}

/// Writes the moving marker (replacing one an unfinished move left).
fn write_new_marker(marker: &Path) -> io::Result<()> {
    let mut o = fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o644);
    }
    o.open(marker)?.write_all(b"LibreCorsa is moving its data here.\n")
}

/// Picks up a move into `to` that was cut short. Staging copies go. A part in `to` whose original is still in `from`
/// is a copy left over, and goes too; one whose original is gone was renamed there, is the only copy, and stays
/// (returned as placed). Anything else in `to` means it isn't the launcher's to touch.
fn recover_unfinished(from: &Path, to: &Path, is_default: bool) -> Result<Vec<&'static str>, String> {
    let mut placed = Vec::new();
    for p in DATA_PARTS {
        remove_all(&to.join(format!("{STAGING_PREFIX}{p}"))).map_err(|e| e.to_string())?;
        if !is_dir(&to.join(p)) {
            continue;
        }
        if is_dir(&from.join(p)) {
            remove_all(&to.join(p)).map_err(|e| e.to_string())?;
            continue;
        }
        placed.push(p);
    }
    for (name, _) in read_dir_sorted(to).map_err(|e| os_error("open", to, &e))? {
        if name == MOVING_MARKER || placed.contains(&name.as_str()) || (is_default && LAUNCHER_OWN_FILES.contains(&name.as_str())) {
            continue;
        }
        return Err(format!("{} has {name} in it, which an earlier move didn't leave", to.display()));
    }
    Ok(placed)
}

/// The move's lock in the config folder, let go on drop.
struct MoveLock(PathBuf);

impl Drop for MoveLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Takes the move's lock in `cfg`, unless a launcher that is still running has it.
fn lock_data_move(cfg: &Path) -> Result<MoveLock, ChangeError> {
    let p = cfg.join(MOVE_LOCK_FILE);
    let me = std::process::id();
    for _ in 0..2 {
        match create_new_file(&p, 0o644) {
            Ok(mut f) => {
                let _ = writeln!(f, "{me}");
                return Ok(MoveLock(p));
            }
            Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(ChangeError::LockFailed(os_error("open", &p, &e))),
            Err(_) => {}
        }
        let text = fs::read_to_string(&p).unwrap_or_default();
        if let Some(pid) = text.split_whitespace().next().and_then(|t| t.parse::<i64>().ok())
            && pid > 0
            && pid != i64::from(me)
            && process_alive(pid)
        {
            return Err(ChangeError::Locked);
        }
        // Left by a launcher that ended
        let _ = fs::remove_file(&p);
    }
    Err(ChangeError::Locked)
}

/// Why a change of data folder wasn't put in place at the start. The data stays where it was.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ChangeError {
    /// Another launcher is changing the data folder: the change waits for the next start
    Locked,
    /// The game's browser still runs on the profile, which can't move under it: the change waits for the next start
    ProfileInUse,
    /// The move's lock couldn't be written: the change waits for the next start
    LockFailed(String),
    /// The change failed and was dropped; the message is saved as `lastError`
    Failed(String),
}

impl std::fmt::Display for ChangeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Locked => f.write_str("another LibreCorsa is changing the data folder"),
            Self::ProfileInUse => f.write_str("the game's browser is still open"),
            Self::LockFailed(m) | Self::Failed(m) => f.write_str(m),
        }
    }
}

impl std::error::Error for ChangeError {}

impl ChangeError {
    /// What the player is told when the change to `to` didn't go through at the start, the data staying in `from`
    /// (`launcher/main.go`'s `changeDataFolder`).
    #[must_use]
    pub fn start_message(&self, to: &str, from: &Path) -> String {
        match self {
            Self::Locked => "Another LibreCorsa is changing the data folder. Its change goes first.".to_owned(),
            Self::ProfileInUse => "LibreCorsa couldn't move its data yet: the game's browser is still open.\nClose the game's window, then start LibreCorsa again to finish the move.".to_owned(),
            Self::LockFailed(_) | Self::Failed(_) => format!("LibreCorsa couldn't change its data folder to {to}:\n{self}\n\nYour data is still in {}.", from.display()),
        }
    }
}

/// What a second launcher says when the port is held while a move to `dir` is under way.
#[must_use]
pub fn moving_message(dir: &str) -> String {
    format!("LibreCorsa is moving its data to {dir}. It opens the game when that's done.")
}

/// A change put in place: the data folder to use from now on, and what went wrong after the change was saved (old
/// files that couldn't be removed).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Applied {
    pub root: PathBuf,
    pub notes: Vec<String>,
}

/// Puts the change saved in `choice` in place, from the data folder in use (`from`), with the system's steps; see
/// [`apply_data_change_with`].
///
/// # Errors
/// As [`apply_data_change_with`].
pub fn apply_data_change(cfg: &Path, default_root: &Path, from: &Path, choice: &DataChoice, owned: &[&'static str]) -> Result<Applied, ChangeError> {
    apply_data_change_with(cfg, default_root, from, choice, owned, &MoveOps::default())
}

/// Puts the change saved in `choice` in place, from the data folder in use (`from`): the folder to use from now on,
/// with `data-folder.json` saying so. A switch makes the folder and starts on what it holds. A move takes the lock,
/// places the owned parts (renamed on one drive, else copied and checked), saves the new choice, and only then
/// removes the old copies. No pending change: `from`, as it is.
///
/// # Errors
/// [`ChangeError::ProfileInUse`], [`ChangeError::Locked`] and [`ChangeError::LockFailed`] leave the change saved for
/// the next start; [`ChangeError::Failed`] drops it, saving why as `lastError`. Either way the data stays in `from`,
/// as it was.
pub fn apply_data_change_with(cfg: &Path, default_root: &Path, from: &Path, choice: &DataChoice, owned: &[&'static str], ops: &MoveOps<'_>) -> Result<Applied, ChangeError> {
    let Some(p) = &choice.pending else {
        return Ok(Applied { root: from.to_path_buf(), notes: Vec::new() });
    };
    let to = clean(Path::new(&p.dir));
    let failed = |err: String| -> Result<Applied, ChangeError> {
        let keep = DataChoice { dir: choice_for(from, default_root), pending: None, last_error: err.clone() };
        Err(ChangeError::Failed(match write_data_choice(cfg, &keep) {
            Ok(()) => err,
            Err(werr) => format!("{err}\n{}", os_error("write", &paths::data_choice_path(cfg), &werr)),
        }))
    };
    let is_default = same_path(&to, default_root);
    if same_path(&to, from) {
        return failed("the data is in that folder already".to_owned());
    }
    let saved = DataChoice { dir: choice_for(&to, default_root), ..DataChoice::default() };
    if !p.take_along {
        if let Err(e) = create_dir_all_mode(&to, 0o755) {
            return failed(e.to_string());
        }
        if let Err(e) = write_data_choice(cfg, &saved) {
            return failed(os_error("write", &paths::data_choice_path(cfg), &e));
        }
        return Ok(Applied { root: to, notes: Vec::new() });
    }
    if owned.contains(&PART_BROWSER) && (ops.in_use)(&from.join(PART_BROWSER)) {
        return Err(ChangeError::ProfileInUse);
    }
    let _lock = lock_data_move(cfg)?;
    let placed = match place_data(from, &to, owned, is_default, ops) {
        Ok(p) => p,
        Err(e) => return failed(e),
    };
    if let Err(e) = write_data_choice(cfg, &saved) {
        let mut err = os_error("write", &paths::data_choice_path(cfg), &e);
        if let Err(uerr) = placed.undo() {
            err = format!("{err} (and putting the data back failed: {uerr})");
        }
        return failed(err);
    }
    Ok(Applied { root: to, notes: placed.finish() })
}

/// The room left for this user on the drive holding `dir`.
///
/// # Errors
/// When the drive can't be asked.
pub fn free_space(dir: &Path) -> io::Result<u64> {
    fs4::available_space(dir)
}

/// Whether `a` and `b` (the nearest folders of each that exist) are on one drive, where a folder moves by renaming
/// it: the same device.
#[cfg(unix)]
#[must_use]
pub fn same_volume(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let dev = |p: &Path| nearest_existing(p).and_then(|n| fs::metadata(n).ok()).map(|m| m.dev());
    match (dev(a), dev(b)) {
        (Some(x), Some(y)) => x == y,
        _ => false,
    }
}

/// Whether `a` and `b` are on one drive, where a folder moves by renaming it: the same drive letter or share.
#[cfg(not(unix))]
#[must_use]
pub fn same_volume(a: &Path, b: &Path) -> bool {
    let volume = |p: &Path| match p.components().next() {
        Some(std::path::Component::Prefix(v)) => Some(v.as_os_str().to_string_lossy().into_owned()),
        _ => None,
    };
    match (volume(a), volume(b)) {
        (Some(x), Some(y)) => equal_fold(&x, &y),
        _ => false,
    }
}

/// Whether a Chromium browser runs on the profile: its `SingletonLock` is a link to `<host>-<pid>` while it does, and
/// a process with that number is there.
#[cfg(unix)]
#[must_use]
pub fn profile_in_use(profile: &Path) -> bool {
    let Ok(target) = fs::read_link(profile.join("SingletonLock")) else {
        return false;
    };
    let target = target.to_string_lossy();
    let Some(i) = target.rfind('-') else {
        return true;
    };
    match target[i + 1..].parse::<i64>() {
        Ok(pid) if pid > 0 => process_alive(pid),
        _ => true,
    }
}

/// Whether a Chromium browser runs on the profile: it holds the profile's `lockfile` open without letting anyone else
/// write to it, and it goes when the browser ends.
#[cfg(not(unix))]
#[must_use]
pub fn profile_in_use(profile: &Path) -> bool {
    match fs::OpenOptions::new().write(true).open(profile.join("lockfile")) {
        Ok(_) => false,
        Err(e) => e.kind() != io::ErrorKind::NotFound,
    }
}

/// Whether a process with that number runs (signal 0; one another user runs counts).
#[cfg(unix)]
#[must_use]
pub fn process_alive(pid: i64) -> bool {
    let Some(pid) = i32::try_from(pid).ok().filter(|p| *p > 0).and_then(rustix::process::Pid::from_raw) else {
        return false;
    };
    match rustix::process::test_kill_process(pid) {
        Ok(()) => true,
        Err(e) => e == rustix::io::Errno::PERM,
    }
}

/// Whether a process with that number runs, asked of the system's `tasklist` (one argument each, no window): its CSV
/// lists the process with its number in the second field. When `tasklist` can't be run the process is taken as gone,
/// as Go takes a process it can't open for a reason other than access.
#[cfg(not(unix))]
#[must_use]
pub fn process_alive(pid: i64) -> bool {
    if pid <= 0 {
        return false;
    }
    let program = std::env::var_os("SystemRoot").map_or_else(|| PathBuf::from("tasklist"), |r| PathBuf::from(r).join("System32").join("tasklist.exe"));
    let mut cmd = std::process::Command::new(program);
    cmd.args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let Ok(out) = cmd.output() else {
        return false;
    };
    let want = format!("\"{pid}\"");
    String::from_utf8_lossy(&out.stdout).lines().any(|l| l.split(',').nth(1).is_some_and(|f| f.trim() == want))
}

/// Asks the game's browser to end as when it is quit from its menu, so it closes its windows and saves: `SIGTERM`.
/// The launcher that took a change calls it, then waits up to 20 s for the browser to end before starting again.
///
/// # Errors
/// When the signal can't be sent (no such process, or not ours).
#[cfg(unix)]
pub fn ask_browser_to_end(pid: u32) -> io::Result<()> {
    let pid = i32::try_from(pid).ok().and_then(rustix::process::Pid::from_raw).ok_or_else(|| io::Error::other("no such process"))?;
    rustix::process::kill_process(pid, rustix::process::Signal::TERM).map_err(io::Error::from)
}

/// Asks the game's browser to end by closing its windows, as clicking their close boxes does, so it saves and ends
/// with the last one: the system's `taskkill` without `/F`, which posts the close message to the process's windows.
///
/// # Errors
/// When `taskkill` can't be run, or finds no window of the process to close.
#[cfg(not(unix))]
pub fn ask_browser_to_end(pid: u32) -> io::Result<()> {
    let program = std::env::var_os("SystemRoot").map_or_else(|| PathBuf::from("taskkill"), |r| PathBuf::from(r).join("System32").join("taskkill.exe"));
    let mut cmd = std::process::Command::new(program);
    cmd.args(["/PID", &pid.to_string()]).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    if cmd.status()?.success() { Ok(()) } else { Err(io::Error::other("the browser has no window to close")) }
}

/// What the game's Data panel shows (GET `/__launcher/data-folder`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DataFolderInfo {
    pub dir: String,
    #[serde(rename = "defaultDir")]
    pub default_dir: String,
    /// "default", "saved" or "flag"
    pub source: &'static str,
    /// `--data` was given, so the folder can't be changed here
    pub fixed: bool,
    /// What a move would copy (the profile and the site's files)
    pub size: i64,
    /// The browser profile in use ("" none)
    pub profile: String,
    /// Whether the profile is in the data folder (a Snap or Flatpak browser keeps it in its own folder, and the
    /// system's browser its own profile, which don't move)
    #[serde(rename = "profileHere")]
    pub profile_here: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending: Option<PendingData>,
    #[serde(rename = "lastError", skip_serializing_if = "String::is_empty")]
    pub last_error: String,
    /// The system's folder dialog can be shown (else the game asks for a path)
    pub dialog: bool,
}

/// Why the folder dialog picked nothing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PickError {
    /// No folder dialog on this system: the game asks for a path (404 "no-dialog")
    NoDialog(String),
    /// The dialog failed (500 "dialog-failed")
    Failed(String),
}

/// What POST `/__launcher/data-folder/pick` answers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PickAnswer {
    /// The dialog is open already: 409 `{"code":"busy"}` with the message
    Busy(&'static str),
    /// 404 "no-dialog" with the message
    NoDialog(String),
    /// 500 "dialog-failed" with the message
    Failed(String),
    /// 200 `{"cancelled":true}`
    Cancelled,
    /// 200 `{"check": <DataCheck>}`
    Checked(DataCheck),
}

/// A change taken: 202 `{"restarting":true,"dir":<dir>}`, and the launcher starts again on it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChangeAccepted {
    /// The folder the data goes in
    pub dir: String,
}

/// A change refused: the HTTP status and the API error's code and message.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChangeRefused {
    /// 400, 409 or 500
    pub status: u16,
    /// "body", "fixed", "busy", "save-failed", or a check's problem ("same", "nested", "launcher", "not-folder",
    /// "not-writable", "not-absolute", "has-data", "not-empty", "no-space")
    pub code: String,
    pub message: String,
}

impl ChangeRefused {
    fn new(status: u16, code: &str, message: impl Into<String>) -> Self {
        Self { status, code: code.to_owned(), message: message.into() }
    }
}

/// The folder dialog: given the folder to start in, the one picked ("" cancelled).
pub type PickFn = dyn Fn(&Path) -> Result<String, PickError> + Send + Sync;

/// The data folder's API for one launcher (`launcher/dataapi.go`):
///
/// - GET `/__launcher/data-folder`: [`DataFolders::info`];
/// - POST `/__launcher/data-folder/pick`: [`DataFolders::pick`];
/// - POST `/__launcher/data-folder/check` `{"dir"}`: 200 `{"check": DataFolders::check}`;
/// - POST `/__launcher/data-folder` `{"dir","mode"}`: [`DataFolders::change_mode`].
pub struct DataFolders {
    pub place: DataPlace,
    pub cfg: PathBuf,
    pub source: DataSource,
    /// The system's folder dialog can be shown
    pub dialog: bool,
    /// Shows the folder dialog (a [`PickError::NoDialog`] until the launcher sets its own)
    pub pick: Box<PickFn>,
    /// Whether a conversion, download or update's install runs
    pub busy: Option<Box<dyn Fn() -> bool + Send + Sync>>,
    /// The browser profile the game opened in ("" none: the system's browser, or not opened)
    pub profile: Box<dyn Fn() -> String + Send + Sync>,
    last_error: String,
    picking: Mutex<()>,
    /// The pending change (the saved choice's as this launcher started, then the one taken), and whether one was
    /// taken
    state: Mutex<(Option<PendingData>, bool)>,
    restart: watch::Sender<bool>,
}

impl DataFolders {
    /// The API on `place`, the choice as this launcher started.
    #[must_use]
    pub fn new(place: DataPlace, cfg: PathBuf, source: DataSource, choice: &DataChoice) -> Self {
        Self {
            place,
            cfg,
            source,
            dialog: false,
            pick: Box::new(|_| Err(PickError::NoDialog("no folder dialog on this system".to_owned()))),
            busy: None,
            profile: Box::new(String::new),
            last_error: choice.last_error.clone(),
            picking: Mutex::new(()),
            state: Mutex::new((choice.pending.clone(), false)),
            restart: watch::channel(false).0,
        }
    }

    /// Turns true once the player changed the data folder: the launcher ends the browser and starts again
    /// (`restartForData`), the new launcher putting the change in place ([`apply_data_change`]).
    #[must_use]
    pub fn restart_requested(&self) -> watch::Receiver<bool> {
        self.restart.subscribe()
    }

    /// Whether a change was taken.
    #[must_use]
    pub fn restarting(&self) -> bool {
        *self.restart.borrow()
    }

    /// Where the data is, how big, and any change waiting.
    #[must_use]
    pub fn info(&self) -> DataFolderInfo {
        let profile = (self.profile)();
        let profile_here = !profile.is_empty() && is_within(Path::new(&profile), &self.place.current);
        DataFolderInfo {
            dir: path_string(&self.place.current),
            default_dir: path_string(&self.place.default_root),
            source: source_name(self.source),
            fixed: self.source == DataSource::Flag,
            size: self.place.need(),
            profile,
            profile_here,
            pending: self.state.lock().unwrap_or_else(PoisonError::into_inner).0.clone(),
            last_error: self.last_error.clone(),
            dialog: self.dialog,
        }
    }

    /// A folder typed in, checked.
    #[must_use]
    pub fn check(&self, dir: &str) -> DataCheck {
        self.place.check(dir)
    }

    /// The system's folder dialog, started near the data folder in use: the folder picked, checked. It blocks while
    /// the dialog is open; one at a time.
    pub fn pick(&self) -> PickAnswer {
        let _guard = match self.picking.try_lock() {
            Ok(g) => g,
            Err(TryLockError::Poisoned(p)) => p.into_inner(),
            Err(TryLockError::WouldBlock) => return PickAnswer::Busy("the folder dialog is open already"),
        };
        let start = self.place.current.parent().and_then(nearest_existing).unwrap_or_default();
        match (self.pick)(&start) {
            Err(PickError::NoDialog(m)) => PickAnswer::NoDialog(m),
            Err(PickError::Failed(m)) => {
                eprintln!("The folder dialog failed: {m}");
                PickAnswer::Failed(m)
            }
            Ok(picked) if picked.is_empty() => PickAnswer::Cancelled,
            Ok(picked) => PickAnswer::Checked(self.place.check(&picked)),
        }
    }

    /// A change from the API's body: `mode` "move" or "switch".
    ///
    /// # Errors
    /// 400 "body" for another mode; else as [`DataFolders::change`].
    pub fn change_mode(&self, dir: &str, mode: &str) -> Result<ChangeAccepted, ChangeRefused> {
        match mode {
            "move" => self.change(dir, true),
            "switch" => self.change(dir, false),
            _ => Err(ChangeRefused::new(400, "body", "mode is \"move\" or \"switch\"")),
        }
    }

    /// Saves the change as pending in `data-folder.json` and asks the launcher to start again on it
    /// ([`DataFolders::restart_requested`]). Nothing moves now: that is the next start's.
    ///
    /// # Errors
    /// 409 "fixed" (`--data` was given), 409 "busy" (a conversion, download or update runs, or a change was taken
    /// already), 400 with a check's problem or move problem, 500 "save-failed".
    pub fn change(&self, dir: &str, take_along: bool) -> Result<ChangeAccepted, ChangeRefused> {
        if self.source == DataSource::Flag {
            return Err(ChangeRefused::new(409, "fixed", "LibreCorsa was started with --data, which sets the data folder"));
        }
        if self.busy.as_ref().is_some_and(|b| b()) {
            return Err(ChangeRefused::new(409, "busy", BUSY_MESSAGE));
        }
        let c = self.place.check(dir);
        if !c.problem.is_empty() {
            return Err(ChangeRefused::new(400, &c.problem, c.message));
        }
        if take_along && !c.can_move {
            return Err(ChangeRefused::new(400, &c.move_problem, c.move_message));
        }
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if state.1 {
            return Err(ChangeRefused::new(409, "busy", "LibreCorsa is changing its data folder already"));
        }
        let pending = PendingData { dir: c.dir.clone(), take_along };
        let choice = DataChoice { dir: choice_for(&self.place.current, &self.place.default_root), pending: Some(pending.clone()), last_error: String::new() };
        if let Err(e) = write_data_choice(&self.cfg, &choice) {
            return Err(ChangeRefused::new(500, "save-failed", os_error("write", &paths::data_choice_path(&self.cfg), &e)));
        }
        *state = (Some(pending), true);
        println!("The data folder changes to {} (move: {take_along}): starting again", c.dir);
        self.restart.send_replace(true);
        Ok(ChangeAccepted { dir: c.dir })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn byte_sizes() {
        assert_eq!(byte_size(0), "0 KB");
        assert_eq!(byte_size(1), "1 KB");
        assert_eq!(byte_size(1024), "1 KB");
        assert_eq!(byte_size(5 << 20), "5 MB");
        assert_eq!(byte_size(3 << 29), "1.5 GB");
    }

    #[test]
    fn within() {
        let (a, b) = (Path::new("/a/b"), Path::new("/a"));
        assert!(is_within(a, b) && is_within(b, b) && !is_within(b, a));
        assert!(!is_within(Path::new("/ab"), b));
        assert!(is_within(Path::new("/a/./b/../c"), b));
        assert!(!is_within(Path::new("rel"), b));
        assert!(is_within(Path::new("/x"), Path::new("/")));
        assert_eq!(is_within(Path::new("/A/b"), b), cfg!(windows));
    }

    #[test]
    fn owned() {
        assert_eq!(owned_parts(false, false), ["browser", "site", "toolchain"]);
        assert_eq!(owned_parts(true, true), ["browser"]);
        assert_eq!(owned_parts(false, true), ["browser", "site"]);
    }

    #[test]
    fn go_escapes() {
        let c = DataChoice { dir: "/a & <b>".to_owned(), pending: Some(PendingData { dir: "/x\u{2028}".to_owned(), take_along: true }), last_error: "no".to_owned() };
        let text = go_json_escape(&serde_json::to_string_pretty(&c).unwrap());
        assert_eq!(text, "{\n  \"dir\": \"/a \\u0026 \\u003cb\\u003e\",\n  \"pending\": {\n    \"dir\": \"/x\\u2028\",\n    \"move\": true\n  },\n  \"lastError\": \"no\"\n}");
        let back: DataChoice = serde_json::from_str(&text).unwrap();
        assert_eq!(back, c);
    }

    #[test]
    fn move_verdicts() {
        let empty = DirState { empty: true, ..DirState::default() };
        let code = |st, free, need, same| move_verdict(st, free, need, || same).map(|(c, _)| c);
        assert_eq!(code(empty, 10 << 30, 1 << 20, false), None);
        // Short of space on another drive; on the same drive a rename needs none; unknown space isn't short
        let short = move_verdict(empty, 100 << 20, 1 << 30, || false).unwrap();
        assert_eq!(short, ("no-space", "That drive has 100 MB free, and your data takes 1.0 GB.".to_owned()));
        assert_eq!(code(empty, 100 << 20, 1 << 30, true), None);
        assert_eq!(code(empty, -1, 1 << 30, false), None);
        assert_eq!(code(empty, 0, 0, false), Some("no-space"));
        assert_eq!(code(DirState { has_data: true, ..DirState::default() }, 10 << 30, 0, false), Some("has-data"));
        assert_eq!(code(DirState::default(), 10 << 30, 0, false), Some("not-empty"));
        // An unfinished move is the launcher's to clear
        assert_eq!(code(DirState { has_data: true, ours: true, ..DirState::default() }, 10 << 30, 0, false), None);
    }

    #[test]
    fn sources() {
        assert_eq!([DataSource::Default, DataSource::Saved, DataSource::Flag].map(source_name), ["default", "saved", "flag"]);
    }

    #[cfg(unix)]
    #[test]
    fn alive() {
        assert!(process_alive(i64::from(std::process::id())));
        assert!(!process_alive(0) && !process_alive(-1) && !process_alive(i64::MAX));
    }

    /// The messages typed here are the Go launcher's: each is in its source, word for word.
    #[test]
    fn messages_are_the_go_launchers() {
        let go = [include_str!("../../../launcher/datafolder.go"), include_str!("../../../launcher/dataapi.go"), include_str!("../../../launcher/main.go"), include_str!("../../../launcher/jobs.go")].concat();
        for m in [
            "Give the folder's full path, such as D:\\\\Games.",
            "Your data is in this folder already.",
            "Pick a folder outside the one your data is in now (%s).",
            "LibreCorsa keeps its own files in %s. Pick a folder outside it.",
            "%s is a folder LibreCorsa or the system clears or replaces. Pick a folder outside it.",
            "%s is a file, not a folder.",
            "I can't use %s: %v",
            "%s isn't on a drive I can find.",
            "I can't write to %s: %v",
            "That folder has LibreCorsa data in it already. Use it as it is, or pick an empty folder to move yours into.",
            "That folder has files in it. Moving your data needs an empty or new folder.",
            "That drive has %s free, and your data takes %s.",
            "the copy has %d files (%d bytes) where there are %d (%d bytes)",
            "%s isn't empty",
            "%s has %s in it, which an earlier move didn't leave",
            "LibreCorsa is moving its data here.\\n",
            "(and putting things back failed: %v; your data is still in %s)",
            "(and putting the data back failed: %v)",
            "another LibreCorsa is changing the data folder",
            "the game's browser is still open",
            "the data is in that folder already",
            "the folder dialog is open already",
            "mode is \"move\" or \"switch\"",
            "LibreCorsa was started with --data, which sets the data folder",
            "LibreCorsa is changing its data folder already",
            "The data folder changes to %s (move: %v): starting again",
            "The folder dialog failed: %v",
            "Another LibreCorsa is changing the data folder. Its change goes first.",
            "LibreCorsa couldn't move its data yet: the game's browser is still open.\\n",
            "Close the game's window, then start LibreCorsa again to finish the move.",
            "LibreCorsa couldn't change its data folder to %s:\\n%v\\n\\nYour data is still in %s.",
            "LibreCorsa is moving its data to %s. It opens the game when that's done.",
            BUSY_MESSAGE,
        ] {
            assert!(go.contains(m), "not in the Go launcher: {m}");
        }
    }
}
