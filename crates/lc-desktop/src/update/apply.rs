//! Putting an update in place, and handing over to it (`launcher/update_apply.go`). The staged release replaces the
//! installed one:
//!
//! - macOS: the app bundle, whole. `LibreCorsa.app` moves aside to `.LibreCorsa.app.update-old` beside it, and the new
//!   one takes its name.
//! - Linux: the launcher's folder, whole, the same way.
//! - Windows: each thing in the launcher's folder the release brings (`LibreCorsa.exe`, `game`, `converter`). A running
//!   program can be renamed but not deleted, so each moves aside into `.update-old-<time>` in the folder first, the
//!   launcher itself with the rest, and the new one takes its place.
//!
//! The new launcher is then started and must answer on the launcher's port with its new version within a time limit.
//! If anything fails (a move, the start, the answer) the moves are undone and the old version stays. What was moved
//! aside goes once the new launcher answers, or at the next start.
//!
//! The system an installation is for is data (`goos`), not the build's, so every layout is tested on every system.

use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::release;
use crate::net::{self, HttpClient};
use crate::paths;

/// Why an installation can't update itself (`reason` in the update's state).
pub const REASON_DEV: &str = "dev";
/// Built without the update key: it can only say a newer release is out.
pub const REASON_NO_KEY: &str = "no-key";
/// No release is built for this system.
pub const REASON_UNSUPPORTED: &str = "unsupported";
/// macOS: not run from `LibreCorsa.app`.
pub const REASON_NOT_APP: &str = "not-app";
/// macOS: run from where it was downloaded, through App Translocation.
pub const REASON_TRANSLOCATED: &str = "translocated";
/// The folder it is in can't be written to.
pub const REASON_READ_ONLY: &str = "read-only";
/// Its folder isn't laid out as a release's.
pub const REASON_LAYOUT: &str = "layout";
/// `--no-update`.
pub const REASON_OFF: &str = "off";

/// The release the running launcher belongs to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Installation {
    /// Its system, as Go names it
    pub goos: String,
    /// What an update replaces: the app bundle (macOS) or the launcher's folder
    pub root: PathBuf,
    /// The launcher inside it
    pub program: PathBuf,
}

/// `rel` (forward slashes, `.` for itself) under `base`.
pub(crate) fn join_slash(base: &Path, rel: &str) -> PathBuf {
    rel.split('/').filter(|s| !s.is_empty() && *s != ".").fold(base.to_path_buf(), |p, s| p.join(s))
}

/// The release the launcher at `exe` belongs to, or why it can't update itself.
///
/// # Errors
/// One of the `REASON_*` codes.
pub fn find_installation(goos: &str, exe: &Path) -> Result<Installation, &'static str> {
    let exe_dir = exe.parent().unwrap_or(Path::new(""));
    let root = if goos == "darwin" {
        let bundle = paths::app_bundle_of(exe_dir).ok_or(REASON_NOT_APP)?;
        // Opened from Downloads without being moved, macOS runs a read-only copy from a random place
        if bundle.to_string_lossy().replace('\\', "/").contains("/AppTranslocation/") {
            return Err(REASON_TRANSLOCATED);
        }
        bundle
    } else {
        exe_dir.to_path_buf()
    };
    let inst = Installation { goos: goos.to_owned(), program: join_slash(&root, release::program(goos)), root };
    if !same_file(exe, &inst.program) {
        // Renamed, or not where a release puts it: an update would put another program beside it
        return Err(REASON_LAYOUT);
    }
    if !paths::is_export(&join_slash(&inst.root, release::resources(goos)).join("game")) {
        return Err(REASON_LAYOUT);
    }
    if !can_write(&inst.changed_dir()) {
        return Err(REASON_READ_ONLY);
    }
    Ok(inst)
}

/// Whether `a` and `b` are the same file: the same device and inode on Unix. On Windows, where std has no safe file
/// identity, the same path once both are resolved.
fn same_file(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        match (fs::metadata(a), fs::metadata(b)) {
            (Ok(x), Ok(y)) => x.dev() == y.dev() && x.ino() == y.ino(),
            _ => false,
        }
    }
    #[cfg(not(unix))]
    {
        match (fs::canonicalize(a), fs::canonicalize(b)) {
            (Ok(x), Ok(y)) => x == y && fs::metadata(&x).is_ok(),
            _ => false,
        }
    }
}

/// Whether a file can be created (and removed) in `dir`.
#[must_use]
pub fn can_write(dir: &Path) -> bool {
    let name = dir.join(format!(".librecorsa-write-{}", crate::random_hex(8)));
    match OpenOptions::new().write(true).create_new(true).open(&name) {
        Ok(f) => {
            drop(f);
            fs::remove_file(&name).is_ok()
        }
        Err(_) => false,
    }
}

impl Installation {
    /// The folder an update renames things in: the one holding the bundle or the folder, or on Windows the
    /// launcher's folder itself.
    #[must_use]
    pub fn changed_dir(&self) -> PathBuf {
        if self.goos == "windows" { self.root.clone() } else { self.root.parent().map(Path::to_path_buf).unwrap_or_default() }
    }

    fn beside(&self, suffix: &str) -> PathBuf {
        if self.goos == "windows" {
            return self.root.join(format!(".update-{suffix}"));
        }
        let base = self.root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        self.changed_dir().join(format!(".{base}.update-{suffix}"))
    }

    /// Where the new release waits beside the installation while it goes in place.
    #[must_use]
    pub fn new_path(&self) -> PathBuf {
        self.beside("new")
    }

    /// Where the replaced release goes (Windows: the start of the name of a folder per update).
    #[must_use]
    pub fn old_path_prefix(&self) -> PathBuf {
        self.beside("old")
    }

    /// Removes what an earlier update left: the release it replaced, and a new one it didn't get to put in place.
    /// Something still in use (on Windows, the program of a launcher that is ending) stays for the next time.
    pub fn cleanup(&self) {
        let _ = remove_all(&self.new_path());
        let prefix = self.old_path_prefix();
        let (Some(dir), Some(start)) = (prefix.parent(), prefix.file_name().map(|n| n.to_string_lossy().into_owned())) else {
            return;
        };
        let Ok(entries) = fs::read_dir(dir) else { return };
        let mut matches: Vec<PathBuf> = entries.flatten().filter(|e| e.file_name().to_string_lossy().starts_with(&start)).map(|e| e.path()).collect();
        matches.sort();
        for m in matches {
            let _ = remove_all(&m);
        }
    }

    /// Puts the staged release (the folder an archive held: `LibreCorsa.app` or `LibreCorsa`) in the installation's
    /// place.
    ///
    /// # Errors
    /// When a move fails; everything is then as it was (or, if even that failed, the message says where the old
    /// release is).
    pub fn swap(&self, staged: &Path) -> Result<AppliedUpdate, String> {
        let next = self.new_path();
        let _ = remove_all(&next);
        if let Err(e) = move_tree(staged, &next) {
            let _ = remove_all(&next);
            return Err(format!("couldn't copy the update beside LibreCorsa: {e}"));
        }
        if self.goos == "windows" {
            return self.swap_items(next);
        }
        let old = self.old_path_prefix();
        if let Err(e) = remove_all(&old) {
            let _ = remove_all(&next);
            return Err(e.to_string());
        }
        if let Err(e) = fs::rename(&self.root, &old) {
            let _ = remove_all(&next);
            return Err(format!("couldn't move the installed LibreCorsa aside: {e}"));
        }
        if let Err(e) = fs::rename(&next, &self.root) {
            if let Err(re) = fs::rename(&old, &self.root) {
                return Err(format!(
                    "couldn't put the update in place ({e}), nor the old LibreCorsa back ({re}): it is in {}",
                    old.display()
                ));
            }
            let _ = remove_all(&next);
            return Err(format!("couldn't put the update in place: {e}"));
        }
        Ok(AppliedUpdate { kind: Applied::Whole { root: self.root.clone(), next, old } })
    }

    /// Replaces each thing in the launcher's folder the release in `next` brings (Windows), moving the installed one
    /// aside first: the running launcher is renamed, never deleted.
    fn swap_items(&self, next: PathBuf) -> Result<AppliedUpdate, String> {
        let mut names: Vec<_> = match fs::read_dir(&next) {
            Ok(rd) => rd.flatten().map(|e| e.file_name()).collect(),
            Err(e) => {
                let _ = remove_all(&next);
                return Err(e.to_string());
            }
        };
        names.sort();
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
        let old = PathBuf::from(format!("{}-{nanos}", self.old_path_prefix().display()));
        if let Err(e) = fs::create_dir(&old) {
            let _ = remove_all(&next);
            return Err(e.to_string());
        }
        let (mut moved_aside, mut placed) = (Vec::new(), Vec::new());
        let items = |moved_aside: &[std::ffi::OsString], placed: &[std::ffi::OsString]| AppliedUpdate {
            kind: Applied::Items { root: self.root.clone(), next: next.clone(), old: old.clone(), moved_aside: moved_aside.to_vec(), placed: placed.to_vec() },
        };
        for name in names {
            let target = self.root.join(&name);
            if fs::symlink_metadata(&target).is_ok() {
                if let Err(e) = fs::rename(&target, old.join(&name)) {
                    let msg = format!("couldn't move {} aside: {e}", name.to_string_lossy());
                    return Err(join_undo(msg, items(&moved_aside, &placed).undo()));
                }
                moved_aside.push(name.clone());
            }
            if let Err(e) = fs::rename(next.join(&name), &target) {
                let msg = format!("couldn't put the new {} in place: {e}", name.to_string_lossy());
                return Err(join_undo(msg, items(&moved_aside, &placed).undo()));
            }
            placed.push(name);
        }
        Ok(items(&moved_aside, &placed))
    }
}

fn join_undo(msg: String, undo: Result<(), String>) -> String {
    match undo {
        Ok(()) => msg,
        Err(u) => format!("{msg}\n{u}"),
    }
}

/// An update put in place, until the new launcher answers ([`AppliedUpdate::finish`]) or doesn't
/// ([`AppliedUpdate::undo`]).
#[derive(Debug)]
pub struct AppliedUpdate {
    kind: Applied,
}

#[derive(Debug)]
enum Applied {
    /// The bundle or folder, whole
    Whole { root: PathBuf, next: PathBuf, old: PathBuf },
    /// Windows: each thing in the folder
    Items { root: PathBuf, next: PathBuf, old: PathBuf, moved_aside: Vec<std::ffi::OsString>, placed: Vec<std::ffi::OsString> },
}

impl AppliedUpdate {
    /// Puts the old release back.
    ///
    /// # Errors
    /// When a move back fails (the message says which).
    pub fn undo(&self) -> Result<(), String> {
        match &self.kind {
            Applied::Whole { root, next, old } => {
                fs::rename(root, next).map_err(|e| e.to_string())?;
                fs::rename(old, root).map_err(|e| e.to_string())?;
                let _ = remove_all(next);
                Ok(())
            }
            Applied::Items { root, next, old, moved_aside, placed } => {
                let mut errs = Vec::new();
                for name in placed.iter().rev() {
                    if let Err(e) = fs::rename(root.join(name), next.join(name)) {
                        errs.push(e.to_string());
                    }
                }
                for name in moved_aside.iter().rev() {
                    if let Err(e) = fs::rename(old.join(name), root.join(name)) {
                        errs.push(e.to_string());
                    }
                }
                if errs.is_empty() {
                    let _ = remove_all(next);
                    let _ = remove_all(old);
                    Ok(())
                } else {
                    Err(errs.join("\n"))
                }
            }
        }
    }

    /// Keeps the new release, removing the old one (on Windows the old launcher's own program can't go while it
    /// runs: the next start removes it).
    pub fn finish(&self) {
        match &self.kind {
            Applied::Whole { old, .. } => {
                let _ = remove_all(old);
            }
            Applied::Items { next, old, .. } => {
                let _ = remove_all(next);
                let _ = remove_all(old);
            }
        }
    }
}

/// Removes a file, a link (never what it leads to) or a folder with everything in it; nothing there is fine.
pub(crate) fn remove_all(p: &Path) -> io::Result<()> {
    match fs::symlink_metadata(p) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
        Ok(m) if m.is_dir() => fs::remove_dir_all(p),
        Ok(_) => fs::remove_file(p),
    }
}

/// Moves a folder, or copies it (folders and regular files) and removes the original when it is on another disk than
/// the destination.
///
/// # Errors
/// When it can be neither moved nor copied.
pub fn move_tree(src: &Path, dst: &Path) -> io::Result<()> {
    if fs::rename(src, dst).is_ok() {
        return Ok(());
    }
    copy_tree(src, dst)?;
    remove_all(src)
}

/// Copies a folder's folders and regular files (links and anything else are left behind) to `dst`, which must not
/// exist, keeping each file's executable bit.
///
/// # Errors
/// When a folder or file can't be read or written.
pub fn copy_tree(src: &Path, dst: &Path) -> io::Result<()> {
    let m = fs::symlink_metadata(src)?;
    if m.is_dir() {
        let mut b = fs::DirBuilder::new();
        b.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o755);
        b.create(dst)?;
        let mut entries: Vec<_> = fs::read_dir(src)?.collect::<Result<_, _>>()?;
        entries.sort_by_key(fs::DirEntry::file_name);
        for e in entries {
            copy_tree(&e.path(), &dst.join(e.file_name()))?;
        }
    } else if m.is_file() {
        copy_regular(src, dst, is_executable(&m))?;
    }
    Ok(())
}

#[cfg(unix)]
fn is_executable(m: &fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt as _;
    m.permissions().mode() & 0o111 != 0
}

#[cfg(not(unix))]
fn is_executable(_: &fs::Metadata) -> bool {
    false
}

fn copy_regular(src: &Path, dst: &Path, exec: bool) -> io::Result<()> {
    let mut input = fs::File::open(src)?;
    let mut o = OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut o, if exec { 0o755 } else { 0o644 });
    #[cfg(not(unix))]
    let _ = exec;
    let mut out = o.open(dst)?;
    io::copy(&mut input, &mut out)?;
    Ok(())
}

/// The environment variable that carries what a launcher tells the one it starts after an update (in the
/// environment: other users can't read it, as they can a command line). Every other program the launcher starts (the
/// browser, the converter) must be started with it removed (`Command::env_remove`).
pub const HANDOFF_ENV: &str = "LIBRECORSA_HANDOFF";

/// What the launcher that installed an update passes to the new one.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Handoff {
    /// The session's secret, so the game's open window keeps it
    #[serde(skip_serializing_if = "String::is_empty")]
    pub secret: String,
    /// The browser the game's window is in, to be watched instead of opening another
    #[serde(rename = "browserPid", skip_serializing_if = "is_zero")]
    pub browser_pid: i64,
    /// The game's window is open; don't open another
    #[serde(rename = "keepWindow", skip_serializing_if = "is_false")]
    pub keep_window: bool,
    /// The version that installed it. A launcher started this way shows no message box (the one waiting for it
    /// reports a failure and puts the old version back) and leaves the old release's files to that one.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub from: String,
}

fn is_zero(n: &i64) -> bool {
    *n == 0
}

fn is_false(b: &bool) -> bool {
    !*b
}

/// Reads a handoff (the value of [`HANDOFF_ENV`]); none, or one that isn't JSON, is the empty handoff.
#[must_use]
pub fn parse_handoff(raw: Option<&str>) -> Handoff {
    raw.and_then(|r| serde_json::from_str(r).ok()).unwrap_or_default()
}

/// What the launcher that started this one passed, read once: a second call gives the empty handoff. Go also removes
/// the variable from its own environment; that is `unsafe` in Rust, so the launcher instead starts every program with
/// it removed ([`HANDOFF_ENV`]).
#[must_use]
pub fn take_handoff() -> Handoff {
    static TAKEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if TAKEN.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Handoff::default();
    }
    parse_handoff(std::env::var(HANDOFF_ENV).ok().as_deref())
}

/// A launcher this one started.
#[derive(Debug)]
pub struct Launched {
    child: Child,
}

impl Launched {
    /// Ends it, and waits until it has.
    pub fn stop(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }

    /// How it ended, if it has.
    fn ended(&mut self) -> Option<String> {
        match self.child.try_wait() {
            Ok(Some(status)) if status.success() => Some("it ended at once".to_owned()),
            Ok(Some(status)) => Some(status.to_string()),
            Ok(None) => None,
            Err(e) => Some(e.to_string()),
        }
    }
}

/// Starts `program` with `args` and the handoff, on its own (it outlives this launcher: a process group of its own,
/// no console on Windows), its output going to its own log rather than this launcher's.
///
/// # Errors
/// When it can't be started.
pub fn start_launcher(program: &Path, args: &[String], h: &Handoff) -> io::Result<Launched> {
    let json = serde_json::to_string(h).map_err(io::Error::other)?;
    let mut cmd = Command::new(program);
    cmd.args(args).env_remove(HANDOFF_ENV).env(HANDOFF_ENV, json).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    detach(&mut cmd);
    Ok(Launched { child: cmd.spawn()? })
}

#[cfg(unix)]
fn detach(cmd: &mut Command) {
    std::os::unix::process::CommandExt::process_group(cmd, 0);
}

#[cfg(windows)]
fn detach(cmd: &mut Command) {
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::os::windows::process::CommandExt::creation_flags(cmd, CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
}

#[cfg(not(any(unix, windows)))]
fn detach(_: &mut Command) {}

/// How long a launcher just started has to answer.
pub const HEALTH_TIMEOUT: Duration = Duration::from_secs(45);

/// Waits for the launcher `l`, of version `want`, to answer at `origin`.
///
/// # Errors
/// When `l` ends first, or none answers in time.
pub async fn wait_answer(client: &HttpClient, origin: &str, want: &str, l: &mut Launched, timeout: Duration) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(250)).await;
        if let Some(why) = l.ended() {
            return Err(format!("the new launcher didn't start: {why}"));
        }
        if launcher_version_at(client, origin).await.as_deref() == Some(want) {
            return Ok(());
        }
    }
    Err(format!("the new launcher didn't answer within {}s", timeout.as_secs()))
}

/// The version of the launcher answering at `origin`. Whatever else holds the port is asked no more than that: its
/// redirects aren't followed, and only 4 KB of its answer are read.
pub async fn launcher_version_at(client: &HttpClient, origin: &str) -> Option<String> {
    #[derive(Deserialize)]
    struct Id {
        #[serde(default)]
        app: String,
        #[serde(default)]
        version: String,
    }
    let url = format!("{origin}{}", crate::server::IDENTITY_PATH);
    let fetch = async {
        let res = net::get(client, &url, &[], Duration::from_secs(2)).await.ok()?;
        if res.status() != hyper::StatusCode::OK {
            return None;
        }
        net::read_body(res.into_body(), 4096).await.ok()
    };
    let body = tokio::time::timeout(Duration::from_secs(2), fetch).await.ok()??;
    let id: Id = serde_json::from_slice(&body).ok()?;
    (id.app == crate::server::IDENTITY_APP).then_some(id.version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handoff_json() {
        let h = parse_handoff(Some(r#"{"secret":"abc","browserPid":42,"keepWindow":true,"from":"0.2.0"}"#));
        assert_eq!(h, Handoff { secret: "abc".into(), browser_pid: 42, keep_window: true, from: "0.2.0".into() });
        assert_eq!(parse_handoff(Some("nope")), Handoff::default());
        assert_eq!(parse_handoff(None), Handoff::default());
        assert_eq!(serde_json::to_string(&Handoff::default()).unwrap(), "{}");
        assert_eq!(serde_json::to_string(&h).unwrap(), r#"{"secret":"abc","browserPid":42,"keepWindow":true,"from":"0.2.0"}"#);
    }

    #[test]
    fn beside_names() {
        let linux = Installation { goos: "linux".into(), root: PathBuf::from("/a/LibreCorsa"), program: PathBuf::from("/a/LibreCorsa/librecorsa") };
        assert_eq!(linux.new_path(), PathBuf::from("/a/.LibreCorsa.update-new"));
        assert_eq!(linux.old_path_prefix(), PathBuf::from("/a/.LibreCorsa.update-old"));
        let win = Installation { goos: "windows".into(), ..linux };
        assert_eq!(win.new_path(), PathBuf::from("/a/LibreCorsa/.update-new"));
        assert_eq!(win.changed_dir(), PathBuf::from("/a/LibreCorsa"));
    }
}
