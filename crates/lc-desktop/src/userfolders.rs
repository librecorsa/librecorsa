//! The player's own files, in folders they can find: `<Documents>/LibreCorsa/{Screenshots,Replays,Setups,Results,
//! Telemetry}`, beside the `mods` and `import` folders ([`crate::paths::documents_dir`]). When Documents can't be
//! written (no home folder, or Windows' controlled folder access refuses it), the same folders are made in the
//! launcher's data folder instead.
//!
//! A file is saved under a cleaned name with one of its folder's extensions, kept inside that folder
//! ([`ConfinedDir`]), and never over another file: a name that is taken becomes `<name> (2).<ext>` and on. The page
//! saves through `/__launcher/save-file` ([`crate::api`]); Rust code (the telemetry export) saves through
//! [`UserFolders::save`].

use std::fs::File;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::archives::{ConfinedDir, portable_path};
use crate::paths::APP_FOLDER_NAME;

/// One of the player's folders.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PlayerFolder {
    /// Pictures of the screen
    Screenshots,
    /// Replay clips (video) and laps saved as ghost files
    Replays,
    /// Car setups
    Setups,
    /// Race results (JSON, CSV)
    Results,
    /// Telemetry logs (written by the launcher itself)
    Telemetry,
}

impl PlayerFolder {
    /// Every folder.
    pub const ALL: [Self; 5] = [Self::Screenshots, Self::Replays, Self::Setups, Self::Results, Self::Telemetry];

    /// The name the page uses for it.
    #[must_use]
    pub const fn key(self) -> &'static str {
        match self {
            Self::Screenshots => "screenshots",
            Self::Replays => "replays",
            Self::Setups => "setups",
            Self::Results => "results",
            Self::Telemetry => "telemetry",
        }
    }

    /// Its folder's name on disk.
    #[must_use]
    pub const fn dir_name(self) -> &'static str {
        match self {
            Self::Screenshots => "Screenshots",
            Self::Replays => "Replays",
            Self::Setups => "Setups",
            Self::Results => "Results",
            Self::Telemetry => "Telemetry",
        }
    }

    /// The folder the page names `key`.
    #[must_use]
    pub fn from_key(key: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|f| f.key() == key)
    }

    /// The extensions a file in it may have (lowercase, without the dot): never a program or a script.
    #[must_use]
    pub const fn extensions(self) -> &'static [&'static str] {
        match self {
            Self::Screenshots => &["png", "jpg", "jpeg", "webp"],
            Self::Replays => &["mp4", "webm", "mov", "mkv", "json", "lcreplay"],
            Self::Setups => &["json"],
            Self::Results => &["json", "csv", "txt"],
            Self::Telemetry => &["ld", "ldx", "csv", "json"],
        }
    }

    /// The largest file it takes.
    #[must_use]
    pub const fn max_bytes(self) -> u64 {
        match self {
            Self::Screenshots => 64 << 20,
            Self::Replays => 4 << 30,
            Self::Setups => 1 << 20,
            Self::Results => 16 << 20,
            Self::Telemetry => 2 << 30,
        }
    }
}

/// Why a file wasn't saved, with the code the page reads.
#[derive(Debug)]
pub enum SaveError {
    /// Not a name the folder takes (no name left once cleaned, or another extension)
    BadName,
    /// Larger than [`PlayerFolder::max_bytes`]
    TooBig,
    /// A hundred files of that name already
    NoFreeName,
    /// The disk said no
    Io(io::Error),
}

impl SaveError {
    /// The code the page reads.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        match self {
            Self::BadName => "bad-name",
            Self::TooBig => "too-big",
            Self::NoFreeName => "exists",
            Self::Io(_) => "write",
        }
    }
}

impl std::fmt::Display for SaveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BadName => f.write_str("not a file name that folder takes"),
            Self::TooBig => f.write_str("the file is larger than that folder takes"),
            Self::NoFreeName => f.write_str("that folder already has too many files of that name"),
            Self::Io(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for SaveError {}

impl From<io::Error> for SaveError {
    fn from(e: io::Error) -> Self {
        Self::Io(e)
    }
}

/// A new file, made under a free name in one of the player's folders.
#[derive(Debug)]
pub struct NewFile {
    /// Open to write
    pub file: File,
    /// Its name in the folder
    pub name: String,
    /// Its full path
    pub path: PathBuf,
}

/// Where the player's folders are.
#[derive(Clone, Debug)]
pub struct UserFolders {
    root: PathBuf,
    fallback: Option<PathBuf>,
}

impl UserFolders {
    /// The folders in `root`, and in `fallback` when `root` can't be written.
    #[must_use]
    pub fn new(root: impl Into<PathBuf>, fallback: Option<PathBuf>) -> Self {
        Self { root: root.into(), fallback }
    }

    /// `<Documents>/LibreCorsa`, else (no home folder) `data_root`, which is also where they go when Documents can't
    /// be written.
    #[must_use]
    pub fn for_player(data_root: &Path) -> Self {
        let docs = crate::paths::documents_dir();
        if docs.is_absolute() { Self::new(docs.join(APP_FOLDER_NAME), Some(data_root.to_path_buf())) } else { Self::new(data_root, None) }
    }

    /// The folder the player's folders are in (the one "Open LibreCorsa folder" opens).
    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The folder `f`, where it is or would be made, whether or not it exists.
    #[must_use]
    pub fn dir(&self, f: PlayerFolder) -> PathBuf {
        self.root.join(f.dir_name())
    }

    /// The folder `f` where it already is: in the root, else in the fallback; `None` while neither exists.
    #[must_use]
    pub fn existing(&self, f: PlayerFolder) -> Option<PathBuf> {
        std::iter::once(&self.root).chain(self.fallback.as_ref()).map(|r| r.join(f.dir_name())).find(|d| d.is_dir())
    }

    /// The folder `f`, made if it isn't there: in the root, else (it can't be made there) in the fallback.
    ///
    /// # Errors
    /// When it can't be made in either.
    pub fn ensure(&self, f: PlayerFolder) -> io::Result<PathBuf> {
        let main = self.dir(f);
        match std::fs::create_dir_all(&main) {
            Ok(()) => Ok(main),
            Err(e) => match &self.fallback {
                Some(fb) => {
                    let other = fb.join(f.dir_name());
                    std::fs::create_dir_all(&other).map(|()| other).map_err(|_| e)
                }
                None => Err(e),
            },
        }
    }

    /// Makes the root folder (for "Open LibreCorsa folder"), else the fallback.
    ///
    /// # Errors
    /// When neither can be made.
    pub fn ensure_root(&self) -> io::Result<PathBuf> {
        match std::fs::create_dir_all(&self.root) {
            Ok(()) => Ok(self.root.clone()),
            Err(e) => match &self.fallback {
                Some(fb) => std::fs::create_dir_all(fb).map(|()| fb.clone()).map_err(|_| e),
                None => Err(e),
            },
        }
    }

    /// Creates a new file in `f` for the name `raw` asks for: cleaned ([`clean_file_name`]), then the first of
    /// `<name>`, `<name> (2)` … that is free. Nothing already there is ever opened or replaced.
    ///
    /// # Errors
    /// [`SaveError::BadName`] for a name the folder doesn't take, [`SaveError::NoFreeName`], or the disk's error.
    pub fn create_new(&self, f: PlayerFolder, raw: &str) -> Result<NewFile, SaveError> {
        let name = clean_file_name(f, raw).ok_or(SaveError::BadName)?;
        let dir = self.ensure(f)?;
        let root = ConfinedDir::open(&dir)?;
        for candidate in numbered_names(&name) {
            match root.create_new(&candidate) {
                Ok(file) => return Ok(NewFile { file, path: dir.join(&candidate), name: candidate }),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e.into()),
            }
        }
        Err(SaveError::NoFreeName)
    }

    /// Saves `bytes` as a new file in `f` (see [`UserFolders::create_new`]) and returns its path. A file that can't be
    /// written whole is removed.
    ///
    /// # Errors
    /// As [`UserFolders::create_new`], [`SaveError::TooBig`], and the disk's error.
    pub fn save(&self, f: PlayerFolder, raw: &str, bytes: &[u8]) -> Result<PathBuf, SaveError> {
        if bytes.len() as u64 > f.max_bytes() {
            return Err(SaveError::TooBig);
        }
        let NewFile { mut file, path, .. } = self.create_new(f, raw)?;
        let written = file.write_all(bytes).and_then(|()| file.sync_all());
        drop(file);
        if let Err(e) = written {
            let _ = std::fs::remove_file(&path);
            return Err(e.into());
        }
        Ok(path)
    }

    /// The plain file `name` in `f` (where that folder is), for "Show in folder"; `None` when it isn't one.
    #[must_use]
    pub fn file_in(&self, f: PlayerFolder, name: &str) -> Option<PathBuf> {
        if name.is_empty() || name.contains(['/', '\\']) || name.starts_with('.') {
            return None;
        }
        let dir = self.existing(f)?;
        let m = ConfinedDir::open(&dir).ok()?.lstat(name).ok()?;
        (m.is_file() && !crate::archives::is_link(&m)).then(|| dir.join(name))
    }
}

/// The longest name kept before the extension, in characters.
const MAX_STEM_CHARS: usize = 120;

/// A file name the page gave, made safe for `f`: only its last part, characters Windows refuses replaced, no leading
/// dot or space, no trailing dot or space, at most [`MAX_STEM_CHARS`] before the extension, never a Windows device
/// name. `None` when its extension isn't one of the folder's.
#[must_use]
pub fn clean_file_name(f: PlayerFolder, raw: &str) -> Option<String> {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or(raw);
    let (stem, ext) = base.rsplit_once('.')?;
    let ext = ext.trim().to_ascii_lowercase();
    if !f.extensions().contains(&ext.as_str()) {
        return None;
    }
    let mut s: String =
        stem.chars().map(|c| if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '/' | '\\') { '-' } else { c }).take(MAX_STEM_CHARS).collect();
    s = s.trim_start_matches(['.', ' ']).trim_end_matches(['.', ' ']).to_owned();
    if s.is_empty() {
        s = APP_FOLDER_NAME.to_owned();
    }
    let mut name = format!("{s}.{ext}");
    if !portable_path(&name) {
        // A device name (CON, COM1 …) whatever follows it
        name = format!("_{name}");
    }
    portable_path(&name).then_some(name)
}

/// `name`, then `<stem> (2).<ext>` up to a hundred.
fn numbered_names(name: &str) -> impl Iterator<Item = String> + '_ {
    let (stem, ext) = name.rsplit_once('.').map_or((name, String::new()), |(s, e)| (s, format!(".{e}")));
    (1..=100).map(move |i| if i == 1 { name.to_owned() } else { format!("{stem} ({i}){ext}") })
}

/// The command that shows `file` selected in the system's file manager: Finder (`open -R`), Explorer
/// (`/select,"<file>"`, given as one raw argument, which `explorer.exe` needs quoted its own way), or on Linux a file
/// manager through the freedesktop `ShowItems` call (`dbus-send`). `None` on Linux without `dbus-send`: the folder is
/// opened instead.
#[must_use]
pub fn reveal_command(
    os: &str,
    file: &Path,
    getenv: &dyn Fn(&str) -> Option<String>,
    look_path: &dyn Fn(&str) -> Option<PathBuf>,
) -> Option<(PathBuf, Vec<String>)> {
    let f = file.to_string_lossy().into_owned();
    match os {
        "macos" | "darwin" => Some((PathBuf::from("/usr/bin/open"), vec!["-R".to_owned(), f])),
        "windows" => {
            let root = getenv("SystemRoot").filter(|r| !r.is_empty()).unwrap_or_else(|| r"C:\Windows".to_owned());
            let root = root.trim_end_matches(['\\', '/']);
            Some((PathBuf::from(format!("{root}\\explorer.exe")), vec![format!("/select,\"{f}\"")]))
        }
        _ => look_path("dbus-send").map(|p| {
            let args = [
                "--session",
                "--print-reply",
                "--dest=org.freedesktop.FileManager1",
                "--type=method_call",
                "/org/freedesktop/FileManager1",
                "org.freedesktop.FileManager1.ShowItems",
            ];
            let mut v: Vec<String> = args.iter().map(|s| (*s).to_owned()).collect();
            v.push(format!("array:string:{}", file_uri(file)));
            v.push("string:".to_owned());
            (p, v)
        }),
    }
}

/// `file://` and the path, percent-encoded (each byte outside the unreserved set and `/`).
#[must_use]
pub fn file_uri(file: &Path) -> String {
    let s = file.to_string_lossy();
    let mut out = String::from("file://");
    for b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~' | b'/') {
            out.push(char::from(*b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn look_path(name: &str) -> Option<PathBuf> {
    crate::folderpicker::look_path_in(&std::env::var_os("PATH")?, name)
}

/// Shows `file` selected in the system's file manager; where that can't be done, opens its folder.
///
/// # Errors
/// When neither can be started.
pub fn reveal_file(file: &Path) -> io::Result<()> {
    let folder = file.parent().map(Path::to_path_buf).unwrap_or_default();
    let Some((program, args)) = reveal_command(std::env::consts::OS, file, &|k| std::env::var(k).ok(), &look_path) else {
        return crate::folderpicker::open_folder(&folder.to_string_lossy());
    };
    let mut cmd = Command::new(&program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        for a in &args {
            cmd.raw_arg(a);
        }
    }
    #[cfg(not(windows))]
    cmd.args(&args);
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
    let linux = !cfg!(any(windows, target_os = "macos"));
    std::thread::spawn(move || {
        // No file manager answered the call: the folder opens instead
        if child.wait().is_ok_and(|s| !s.success()) && linux {
            let _ = crate::folderpicker::open_folder(&folder.to_string_lossy());
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("lc-uf-{tag}-{}", crate::random_hex(4)));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn names_are_cleaned() {
        let s = PlayerFolder::Screenshots;
        assert_eq!(clean_file_name(s, "librecorsa-2026-12-21.png").as_deref(), Some("librecorsa-2026-12-21.png"));
        assert_eq!(clean_file_name(s, "../../etc/passwd.PNG").as_deref(), Some("passwd.png"));
        assert_eq!(clean_file_name(s, r"C:\Users\x\shot.png").as_deref(), Some("shot.png"));
        assert_eq!(clean_file_name(s, "a<b>c:d|e?f*.png").as_deref(), Some("a-b-c-d-e-f-.png"));
        assert_eq!(clean_file_name(s, "...hidden.png").as_deref(), Some("hidden.png"));
        assert_eq!(clean_file_name(s, " trailing. .png").as_deref(), Some("trailing.png"));
        assert_eq!(clean_file_name(s, ".png").as_deref(), Some("LibreCorsa.png"));
        assert_eq!(clean_file_name(s, "CON.png").as_deref(), Some("_CON.png"));
        assert_eq!(clean_file_name(s, "tab\there.png").as_deref(), Some("tab-here.png"));
        // Never a program, and only the folder's own kinds
        assert_eq!(clean_file_name(s, "run.exe"), None);
        assert_eq!(clean_file_name(s, "shot.png.command"), None);
        assert_eq!(clean_file_name(s, "noext"), None);
        assert_eq!(clean_file_name(PlayerFolder::Setups, "setup.png"), None);
        assert_eq!(clean_file_name(PlayerFolder::Results, "race.CSV").as_deref(), Some("race.csv"));
        let long = format!("{}.json", "é".repeat(300));
        assert_eq!(clean_file_name(PlayerFolder::Setups, &long).unwrap().chars().count(), MAX_STEM_CHARS + 5);
    }

    #[test]
    fn keys_and_folders() {
        for f in PlayerFolder::ALL {
            assert_eq!(PlayerFolder::from_key(f.key()), Some(f));
            assert!(!f.extensions().is_empty() && f.max_bytes() > 0);
        }
        assert_eq!(PlayerFolder::from_key("mods"), None);
    }

    #[test]
    fn saves_never_replace_a_file() {
        let root = temp("save");
        let u = UserFolders::new(root.join("LibreCorsa"), None);
        let a = u.save(PlayerFolder::Setups, "setup-lc26-Monza.json", b"{\"a\":1}").unwrap();
        let b = u.save(PlayerFolder::Setups, "setup-lc26-Monza.json", b"{\"a\":2}").unwrap();
        let c = u.save(PlayerFolder::Setups, "dir/setup-lc26-Monza.json", b"{\"a\":3}").unwrap();
        assert_eq!(a, root.join("LibreCorsa").join("Setups").join("setup-lc26-Monza.json"));
        assert_eq!(b.file_name().unwrap(), "setup-lc26-Monza (2).json");
        assert_eq!(c.file_name().unwrap(), "setup-lc26-Monza (3).json");
        assert_eq!(std::fs::read(&a).unwrap(), b"{\"a\":1}");
        assert_eq!(std::fs::read(&b).unwrap(), b"{\"a\":2}");
        assert!(matches!(u.save(PlayerFolder::Setups, "x.exe", b""), Err(SaveError::BadName)));
        assert!(matches!(u.save(PlayerFolder::Setups, "big.json", &vec![b' '; (1 << 20) + 1]), Err(SaveError::TooBig)));
        assert_eq!(u.file_in(PlayerFolder::Setups, "setup-lc26-Monza (2).json"), Some(b.clone()));
        assert_eq!(u.file_in(PlayerFolder::Setups, "../Setups/setup-lc26-Monza.json"), None);
        assert_eq!(u.file_in(PlayerFolder::Setups, "missing.json"), None);
        assert_eq!(u.file_in(PlayerFolder::Replays, "setup-lc26-Monza.json"), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_the_way_is_never_written_through() {
        let root = temp("link");
        let u = UserFolders::new(root.join("LibreCorsa"), None);
        let dir = u.ensure(PlayerFolder::Screenshots).unwrap();
        let outside = root.join("outside.png");
        std::fs::write(&outside, b"keep").unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("shot.png")).unwrap();
        let saved = u.save(PlayerFolder::Screenshots, "shot.png", b"new").unwrap();
        assert_eq!(saved.file_name().unwrap(), "shot (2).png");
        assert_eq!(std::fs::read(&outside).unwrap(), b"keep");
        // A link is not a file to show either
        assert_eq!(u.file_in(PlayerFolder::Screenshots, "shot.png"), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn an_unwritable_root_falls_back_to_the_data_folder() {
        use std::os::unix::fs::PermissionsExt as _;
        let root = temp("fallback");
        let locked = root.join("locked");
        std::fs::create_dir_all(&locked).unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o500)).unwrap();
        let u = UserFolders::new(locked.join("LibreCorsa"), Some(root.join("data")));
        let saved = u.save(PlayerFolder::Replays, "ghost-monza.json", b"{}");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o700)).unwrap();
        // Root can write anywhere: then it simply lands in the root
        let saved = saved.unwrap();
        assert!(saved.starts_with(root.join("data").join("Replays")) || saved.starts_with(locked.join("LibreCorsa")), "{}", saved.display());
        assert_eq!(u.existing(PlayerFolder::Replays).as_deref(), saved.parent());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn reveal_commands() {
        let no_env = |_: &str| None;
        let none = |_: &str| None;
        let f = Path::new("/Users/p/Documents/LibreCorsa/Screenshots/shot (2).png");
        assert_eq!(reveal_command("macos", f, &no_env, &none), Some((PathBuf::from("/usr/bin/open"), vec!["-R".to_owned(), f.to_string_lossy().into_owned()])));
        let w = Path::new(r"C:\Users\p\Documents\LibreCorsa\Screenshots\shot (2).png");
        let (p, a) = reveal_command("windows", w, &|_| Some(r"D:\Win\".to_owned()), &none).unwrap();
        assert_eq!(p, PathBuf::from(r"D:\Win\explorer.exe"));
        assert_eq!(a, vec![r#"/select,"C:\Users\p\Documents\LibreCorsa\Screenshots\shot (2).png""#.to_owned()]);
        assert_eq!(reveal_command("linux", f, &no_env, &none), None);
        let (p, a) = reveal_command("linux", f, &no_env, &|n| (n == "dbus-send").then(|| PathBuf::from("/usr/bin/dbus-send"))).unwrap();
        assert_eq!(p, PathBuf::from("/usr/bin/dbus-send"));
        assert_eq!(a[a.len() - 2], "array:string:file:///Users/p/Documents/LibreCorsa/Screenshots/shot%20%282%29.png");
    }
}
