//! LibreCorsa in Steam's library as a non-Steam game (`launcher/steam.go`), with the release's art, when the player
//! asks for it (Settings in the game). It is what Steam ROM Manager, BoilR and Heroic do:
//!
//! - Steam is found where it installs itself: on Windows where the registry says (`HKCU\Software\Valve\Steam`,
//!   `SteamPath`), else Program Files (x86); on macOS in `~/Library/Application Support/Steam`; on Linux (the Steam
//!   Deck too) in `~/.steam/steam`, `~/.local/share/Steam`, or the Flatpak's or the Snap's folder. Its accounts are
//!   the numeric folders in `userdata/` (0 is no account), and every one gets the game: a shortcut shows only to the
//!   account it is written for, and the launcher can't tell which of the computer's players asked.
//! - Each account's `config/shortcuts.vdf` (binary VDF, [`crate::steamvdf`]) is read, the game's entry added or
//!   brought up to date (one that runs this launcher, or one named LibreCorsa: never a second one), and written whole,
//!   every other entry and field as it was, after a copy of the old file is kept beside it
//!   (`shortcuts.vdf.librecorsa-backup`).
//! - A new entry's id is `crc32(Exe + AppName) | 0x80000000`, Exe as written (quoted), as Steam and those tools make
//!   it. An entry already there keeps its id: Steam keeps the play time, collections and pictures by it.
//! - The art goes in `config/grid/`, named by that id: `<id>p.jpg` (the cover), `<id>.jpg` (the wide cover),
//!   `<id>_hero.jpg` (the background), `<id>_logo.png`, and `<id>.json`, where the logo sits, when there is none
//!   (Steam shows no logo for a shortcut without one). The entry's icon is the art folder's icon.
//! - Steam keeps `shortcuts.vdf` in memory and writes it when it quits, over any change: so nothing is written while
//!   Steam runs, and the player is asked to quit it first. Steam is never closed for them.
//!
//! Everything here reads and writes files, and may start `ps`, `tasklist` or `reg`: call it off the async runtime.

use std::fmt;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::steamvdf::{self, END, MAP, Node, eq_fold, field_str, field_u32, set_int32, set_string};

/// The entry's name in the library.
pub const APP_NAME: &str = "LibreCorsa";
/// Names a Steam folder to use instead of finding one: for tests, which must never touch a real Steam.
pub const STEAM_DIR_ENV: &str = "LIBRECORSA_STEAM_DIR";
/// Names the copy of `shortcuts.vdf` kept before it is written.
pub const BACKUP_SUFFIX: &str = ".librecorsa-backup";

/// One of the art folder's pictures and the name Steam's grid folder takes it by, after the id.
#[derive(Clone, Copy, Debug)]
pub struct GridArt {
    /// The picture in the art folder.
    pub file: &'static str,
    /// What follows the id in the grid folder.
    pub slot: &'static str,
    /// Its extension there.
    pub ext: &'static str,
}

/// The art folder's pictures and where they go in the grid folder.
pub const GRID_ART: [GridArt; 4] = [
    GridArt { file: "librecorsa-cover-600x900.jpg", slot: "p", ext: ".jpg" },
    GridArt { file: "librecorsa-header-920x430.jpg", slot: "", ext: ".jpg" },
    GridArt { file: "librecorsa-hero-3840x1240.jpg", slot: "_hero", ext: ".jpg" },
    GridArt { file: "librecorsa-logo-1280.png", slot: "_logo", ext: ".png" },
];

/// The picture files Steam reads for a slot: another one in a slot the art goes in would be shown instead of it, so
/// it goes.
pub const IMAGE_EXTS: [&str; 5] = [".png", ".jpg", ".jpeg", ".webp", ".tga"];

/// Steam's own default for where a library logo sits, as Steam ROM Manager writes it.
pub const LOGO_POSITION: &str = "{\n\t\"nVersion\": 1,\n\t\"logoPosition\": {\n\t\t\"pinnedPosition\": \"BottomLeft\",\n\t\t\"nWidthPct\": 50,\n\t\t\"nHeightPct\": 50,\n\t\t\"nVersion\": 1\n\t}\n}\n";

/// Why a launcher can't add itself: run in a clone or by `go run`, its program a temporary one.
pub const REASON_DEV: &str = "dev";
/// Why a launcher can't add itself: macOS runs it from where it was downloaded, from a copy that goes.
pub const REASON_TRANSLOCATED: &str = "translocated";
/// Why a launcher can't add itself: its own path is unknown.
pub const REASON_UNKNOWN_EXE: &str = "unknown";

/// The system whose Steam is looked for. Its rules are chosen by this, not by the computer the code runs on, so a
/// test can try every system's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Os {
    /// Windows.
    Windows,
    /// macOS.
    MacOs,
    /// Linux, the Steam Deck too.
    Linux,
    /// Another Unix, looked at as Linux is (without the Flatpak).
    Other,
}

impl Os {
    /// The system this runs on.
    #[must_use]
    pub fn host() -> Self {
        Self::from_name(std::env::consts::OS)
    }

    /// A system by its name, as Rust (`"macos"`) or Go (`"darwin"`) says it.
    #[must_use]
    pub fn from_name(name: &str) -> Self {
        match name {
            "windows" => Self::Windows,
            "macos" | "darwin" => Self::MacOs,
            "linux" => Self::Linux,
            _ => Self::Other,
        }
    }
}

/// Looks up an environment variable (`None` when it isn't set).
pub type Getenv = Box<dyn Fn(&str) -> Option<String> + Send + Sync>;
/// Steam's folder as the Windows registry has it.
pub type RegistryPath = Box<dyn Fn() -> Option<PathBuf> + Send + Sync>;
/// Whether Steam runs.
pub type Running = Box<dyn Fn() -> io::Result<bool> + Send + Sync>;

/// Adds this launcher to Steam. Its fields are what it looks at, so a test can point every one at a temporary folder
/// and a fake.
pub struct Steam {
    /// Whose rules apply.
    pub os: Os,
    /// The user's home folder.
    pub home: Option<PathBuf>,
    /// The environment.
    pub getenv: Getenv,
    /// Steam's folder as the Windows registry has it (`None` elsewhere, or when it doesn't say).
    pub registry_path: RegistryPath,
    /// Whether Steam runs.
    pub running: Running,
    /// The launcher's program, links followed ("" when unknown).
    pub exe: String,
    /// The release's art.
    pub art_dir: Option<PathBuf>,
    /// Why it can't add itself (`None` when it can): [`REASON_DEV`], [`REASON_TRANSLOCATED`], [`REASON_UNKNOWN_EXE`].
    pub reason: Option<&'static str>,
}

impl fmt::Debug for Steam {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Steam").field("os", &self.os).field("home", &self.home).field("exe", &self.exe).field("art_dir", &self.art_dir).field("reason", &self.reason).finish_non_exhaustive()
    }
}

/// What an entry for this launcher holds.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Target {
    /// `Exe`, as written (quoted).
    pub exe: String,
    /// `StartDir`, as written (quoted).
    pub start_dir: String,
    /// What starts its launch options: the Flatpak's Steam runs a program of the host's through `flatpak-spawn` (as
    /// BoilR does), the launcher's path being the first option.
    pub launch_prefix: String,
    /// The art folder's icon, when it is there.
    pub icon: String,
}

/// What `GET /__launcher/steam` answers.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SteamStatus {
    /// This launcher can add itself.
    pub available: bool,
    /// Why not ("dev", "translocated", "unknown").
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub reason: String,
    /// Steam is installed, with an account.
    pub found: bool,
    /// How many accounts.
    pub accounts: usize,
    /// Accounts whose entry runs this launcher.
    pub added: usize,
    /// Accounts whose LibreCorsa entry runs another copy.
    pub other: usize,
    /// Steam runs, so nothing can be written until it quits.
    pub running: bool,
    /// An account's `shortcuts.vdf` can't be read (it isn't changed).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub problem: String,
}

/// What `POST /__launcher/steam` answers when it worked.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SteamResult {
    /// "added" when an account got a new entry, else "updated".
    pub result: String,
    /// How many accounts have it.
    pub accounts: usize,
}

/// Why adding to Steam failed.
#[derive(Debug)]
pub enum SteamError {
    /// Steam runs: nothing was written.
    Running,
    /// Steam isn't installed for this user, or has no account.
    NotFound,
    /// This launcher can't add itself, and why.
    Unavailable(&'static str),
    /// Anything else, said in words: whether Steam runs couldn't be told, or an account couldn't be written (the
    /// others may have been).
    Failed(String),
}

impl SteamError {
    /// The API's code for it.
    #[must_use]
    pub fn code(&self) -> &'static str {
        match self {
            Self::Running => "steam-running",
            Self::NotFound => "no-steam",
            Self::Unavailable(_) => "unavailable",
            Self::Failed(_) => "steam-failed",
        }
    }

    /// The HTTP status the API answers it with.
    #[must_use]
    pub fn http_status(&self) -> u16 {
        match self {
            Self::Running | Self::Unavailable(_) => 409,
            Self::NotFound => 404,
            Self::Failed(_) => 500,
        }
    }
}

impl fmt::Display for SteamError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Running => f.write_str("Steam is running: quit Steam (Steam > Exit), then try again"),
            Self::NotFound => f.write_str("Steam isn't installed for this user, or has no account yet"),
            Self::Unavailable(reason) => write!(f, "this LibreCorsa can't add itself to Steam ({reason})"),
            Self::Failed(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for SteamError {}

impl Steam {
    /// The Steam of this computer, for the launcher at `exe` ("" when unknown) on `os`; `clone`: run in a clone.
    #[must_use]
    pub fn new(os: Os, exe: &str, art_dir: Option<PathBuf>, clone: bool) -> Self {
        let reason = if clone {
            Some(REASON_DEV)
        } else if exe.is_empty() {
            Some(REASON_UNKNOWN_EXE)
        } else if os == Os::MacOs && exe.contains("/AppTranslocation/") {
            Some(REASON_TRANSLOCATED)
        } else {
            None
        };
        Self {
            os,
            home: crate::paths::home_dir(),
            getenv: Box::new(|k| std::env::var(k).ok()),
            registry_path: Box::new(registry_steam_path),
            running: Box::new(steam_running),
            exe: exe.to_owned(),
            art_dir,
            reason,
        }
    }

    fn env(&self, key: &str) -> Option<String> {
        (self.getenv)(key).filter(|v| !v.is_empty())
    }

    /// The folders Steam may be in, most likely first.
    #[must_use]
    pub fn roots(&self) -> Vec<PathBuf> {
        if let Some(dir) = self.env(STEAM_DIR_ENV) {
            return vec![PathBuf::from(dir)];
        }
        let mut roots = Vec::new();
        match self.os {
            Os::Windows => {
                if let Some(p) = (self.registry_path)().filter(|p| !p.as_os_str().is_empty()) {
                    roots.push(p);
                }
                for pf in [self.env("ProgramFiles(x86)"), Some(r"C:\Program Files (x86)".to_owned())].into_iter().flatten() {
                    roots.push(PathBuf::from(format!(r"{pf}\Steam")));
                }
            }
            Os::MacOs => {
                if let Some(home) = self.home() {
                    roots.push(home.join("Library").join("Application Support").join("Steam"));
                }
            }
            Os::Linux | Os::Other => {
                if let Some(home) = self.home() {
                    let flatpak = home.join(".var").join("app").join("com.valvesoftware.Steam");
                    roots.push(home.join(".steam").join("steam"));
                    roots.push(home.join(".local").join("share").join("Steam"));
                    roots.push(flatpak.join(".steam").join("steam"));
                    roots.push(flatpak.join(".local").join("share").join("Steam"));
                    roots.push(home.join("snap").join("steam").join("common").join(".local").join("share").join("Steam"));
                }
            }
        }
        roots
    }

    fn home(&self) -> Option<&Path> {
        self.home.as_deref().filter(|h| !h.as_os_str().is_empty())
    }

    /// The first folder holding Steam's `userdata/`.
    #[must_use]
    pub fn find_root(&self) -> Option<PathBuf> {
        self.roots().into_iter().find(|r| r.join("userdata").is_dir())
    }

    /// The entry for this launcher in the Steam at `root`. On macOS the program inside the app, as Heroic adds one:
    /// Steam starts it and sees it run until the game's window closes.
    #[must_use]
    pub fn target(&self, root: &Path) -> Target {
        let sep = if self.os == Os::Windows { '\\' } else { '/' };
        let dir = &self.exe[..self.exe.rfind(sep).map_or(0, |i| i + 1)];
        let mut t = Target { exe: quote(&self.exe), start_dir: quote(dir), ..Target::default() };
        if self.os == Os::Linux && is_flatpak_steam(root) {
            t.exe = "flatpak-spawn".to_owned();
            t.launch_prefix = format!("--host {}", quote(&self.exe));
        }
        let icon = if self.os == Os::Windows { "librecorsa-icon.ico" } else { "librecorsa-icon-512.png" };
        if let Some(p) = self.art_dir.as_ref().map(|d| d.join(icon)).filter(|p| p.is_file()) {
            t.icon = p.to_string_lossy().into_owned();
        }
        t
    }

    /// Compares paths as the system does: without regard to case on Windows.
    fn same_path(&self, a: &[u8], b: &[u8]) -> bool {
        if self.os == Os::Windows { eq_fold(a, b) } else { a == b }
    }

    /// Whether an entry runs this launcher: its `Exe`, or the Flatpak's first launch option.
    #[must_use]
    pub fn runs_launcher(&self, entry: &[Node]) -> bool {
        let exe = unquote(field_str(entry, "Exe"));
        if self.same_path(exe, self.exe.as_bytes()) {
            return true;
        }
        if exe == b"flatpak-spawn"
            && let Some(rest) = field_str(entry, "LaunchOptions").strip_prefix(b"--host ")
        {
            return rest.starts_with(quote(&self.exe).as_bytes());
        }
        false
    }

    /// Where the shortcuts map's entry for LibreCorsa is: one that runs this launcher (then `true`), else one named
    /// LibreCorsa (an older copy's, or one added by hand).
    #[must_use]
    pub fn find_entry(&self, shortcuts: &Node) -> (Option<usize>, bool) {
        let mut named = None;
        for (i, n) in shortcuts.fields.iter().enumerate() {
            if n.kind != MAP {
                continue;
            }
            if self.runs_launcher(&n.fields) {
                return (Some(i), true);
            }
            if named.is_none() && eq_fold(trim_space(field_str(&n.fields, "AppName")), APP_NAME.as_bytes()) {
                named = Some(i);
            }
        }
        (named, false)
    }

    /// Where Steam and the game's entries are; it writes nothing.
    #[must_use]
    pub fn status(&self) -> SteamStatus {
        let mut st = SteamStatus { available: self.reason.is_none(), reason: self.reason.unwrap_or_default().to_owned(), ..SteamStatus::default() };
        let Some(root) = self.find_root() else {
            return st;
        };
        let accounts = steam_accounts(&root);
        st.found = !accounts.is_empty();
        st.accounts = accounts.len();
        for a in &accounts {
            match read_shortcuts(&shortcuts_file(&root, a)) {
                Err(e) => st.problem = e,
                Ok((f, sc, _)) => match self.find_entry(&f.fields[sc]) {
                    (_, true) => st.added += 1,
                    (Some(_), false) => st.other += 1,
                    (None, false) => {}
                },
            }
        }
        if let Ok(running) = (self.running)() {
            st.running = running;
        }
        st
    }

    /// Puts LibreCorsa in every account's library, or brings its entry and art up to date.
    ///
    /// # Errors
    /// [`SteamError::Unavailable`] for a launcher that can't add itself, [`SteamError::NotFound`] without Steam or an
    /// account, [`SteamError::Running`] while Steam runs (nothing is written then), else [`SteamError::Failed`] when
    /// whether Steam runs can't be told (nothing written) or an account couldn't be written (each one's error on a
    /// line of its own; the other accounts were).
    pub fn add(&self) -> Result<SteamResult, SteamError> {
        if let Some(reason) = self.reason {
            return Err(SteamError::Unavailable(reason));
        }
        let Some(root) = self.find_root() else {
            return Err(SteamError::NotFound);
        };
        let accounts = steam_accounts(&root);
        if accounts.is_empty() {
            return Err(SteamError::NotFound);
        }
        match (self.running)() {
            Err(e) => return Err(SteamError::Failed(format!("couldn't tell whether Steam is running: {e}"))),
            Ok(true) => return Err(SteamError::Running),
            Ok(false) => {}
        }
        let mut res = SteamResult { result: "updated".to_owned(), accounts: 0 };
        let mut errs = Vec::new();
        for a in &accounts {
            match self.add_to(&root, a) {
                Err(e) => errs.push(format!("account {a}: {e}")),
                Ok(added) => {
                    res.accounts += 1;
                    if added {
                        "added".clone_into(&mut res.result);
                    }
                }
            }
        }
        if errs.is_empty() { Ok(res) } else { Err(SteamError::Failed(errs.join("\n"))) }
    }

    /// Adds the entry to one account, or updates it; `true` when it was new.
    fn add_to(&self, root: &Path, account: &str) -> Result<bool, String> {
        let file = shortcuts_file(root, account);
        let (mut f, sc, existed) = read_shortcuts(&file).map_err(|e| format!("can't read its shortcuts.vdf, so it is left as it is: {e}"))?;
        let t = self.target(root);
        let shortcuts = &mut f.fields[sc];
        let (found, _) = self.find_entry(shortcuts);
        let added = found.is_none();
        let i = if let Some(i) = found {
            self.update_entry(&mut shortcuts.fields[i], &t);
            i
        } else {
            let mut entry = Node::map(&next_shortcut_key(shortcuts));
            entry.fields = new_shortcut_fields(&t);
            shortcuts.fields.push(entry);
            shortcuts.fields.len() - 1
        };
        let entry = &mut shortcuts.fields[i];
        let id = match field_u32(&entry.fields, "appid") {
            Some(id) if id != 0 => id,
            _ => {
                let id = app_id(field_str(&entry.fields, "Exe"), field_str(&entry.fields, "AppName"));
                set_int32(&mut entry.fields, "appid", id);
                id
            }
        };
        // The pictures first: an entry without them is worse than pictures without an entry
        self.write_art(&root.join("userdata").join(account).join("config").join("grid"), id).map_err(|e| format!("couldn't put the art in Steam: {e}"))?;
        if existed {
            let mut backup = file.clone().into_os_string();
            backup.push(BACKUP_SUFFIX);
            copy_file_atomic(&file, Path::new(&backup)).map_err(|e| format!("couldn't keep a copy of shortcuts.vdf, so it is left as it is: {e}"))?;
        }
        if let Some(dir) = file.parent() {
            fs::create_dir_all(dir).map_err(|e| format!("mkdir {}: {e}", dir.display()))?;
        }
        write_file_atomic(&file, &f.to_bytes()).map_err(|e| format!("write {}: {e}", file.display()))?;
        Ok(added)
    }

    /// Points an entry at this launcher, keeping its id, its name (the player may have renamed it), its own launch
    /// options and every other field.
    pub fn update_entry(&self, entry: &mut Node, t: &Target) {
        if trim_space(field_str(&entry.fields, "AppName")).is_empty() {
            set_string(&mut entry.fields, "AppName", APP_NAME.as_bytes());
        }
        set_string(&mut entry.fields, "Exe", t.exe.as_bytes());
        set_string(&mut entry.fields, "StartDir", t.start_dir.as_bytes());
        if !t.icon.is_empty() {
            set_string(&mut entry.fields, "icon", t.icon.as_bytes());
        }
        let current = field_str(&entry.fields, "LaunchOptions").to_vec();
        let mut opts = current.clone();
        // An older copy's flatpak-spawn and path go; what the player added after them stays
        if let Some(rest) = current.strip_prefix(b"--host \"")
            && let Some(end) = rest.iter().position(|&c| c == b'"')
        {
            opts = trim_space(&rest[end + 1..]).to_vec();
        }
        if !t.launch_prefix.is_empty() {
            let mut joined = t.launch_prefix.as_bytes().to_vec();
            joined.push(b' ');
            joined.extend_from_slice(&opts);
            opts = trim_space(&joined).to_vec();
        }
        if opts != current {
            set_string(&mut entry.fields, "LaunchOptions", &opts);
        }
    }

    /// Puts the art in the grid folder under `id`, in place of any other picture in those slots, and the logo's
    /// position when Steam has none for it.
    fn write_art(&self, grid: &Path, id: u32) -> Result<(), String> {
        let Some(art) = self.art_dir.as_deref().filter(|d| d.is_dir()) else {
            return Ok(());
        };
        fs::create_dir_all(grid).map_err(|e| format!("mkdir {}: {e}", grid.display()))?;
        let name = id.to_string();
        for a in GRID_ART {
            let src = art.join(a.file);
            let b = match fs::read(&src) {
                Ok(b) => b,
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                Err(e) => return Err(format!("open {}: {e}", src.display())),
            };
            for ext in IMAGE_EXTS.into_iter().filter(|&ext| ext != a.ext) {
                let other = grid.join(format!("{name}{}{ext}", a.slot));
                match fs::remove_file(&other) {
                    Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(format!("remove {}: {e}", other.display())),
                    _ => {}
                }
            }
            let dst = grid.join(format!("{name}{}{}", a.slot, a.ext));
            write_file_atomic(&dst, &b).map_err(|e| format!("write {}: {e}", dst.display()))?;
        }
        let pos = grid.join(format!("{name}.json"));
        if !pos.is_file() {
            write_file_atomic(&pos, LOGO_POSITION.as_bytes()).map_err(|e| format!("write {}: {e}", pos.display()))?;
        }
        Ok(())
    }
}

/// The account folders in `userdata/`: numeric names as Steam writes them (no sign, no leading zero), not 0, in
/// order.
#[must_use]
pub fn steam_accounts(root: &Path) -> Vec<String> {
    let dir = root.join("userdata");
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut ids: Vec<(u32, String)> = entries
        .filter_map(Result::ok)
        .filter_map(|e| e.file_name().into_string().ok())
        .filter_map(|name| {
            let n: u32 = name.parse().ok()?;
            (n != 0 && n.to_string() == name && dir.join(&name).is_dir()).then_some((n, name))
        })
        .collect();
    ids.sort_unstable();
    ids.into_iter().map(|(_, name)| name).collect()
}

/// Whether `root` is the Flatpak's Steam, links followed (`~/.steam` may lead there).
#[must_use]
pub fn is_flatpak_steam(root: &Path) -> bool {
    let root = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let mut s = root.to_string_lossy().into_owned();
    if cfg!(windows) {
        s = s.replace('\\', "/");
    }
    s.push('/');
    s.contains("/.var/app/com.valvesoftware.Steam/")
}

fn quote(s: &str) -> String {
    format!("\"{s}\"")
}

/// Leading and trailing white space off, as Go's `strings.TrimSpace` takes it (ASCII's only from bytes that aren't
/// UTF-8).
fn trim_space(b: &[u8]) -> &[u8] {
    std::str::from_utf8(b).map_or_else(|_| b.trim_ascii(), |s| s.trim().as_bytes())
}

/// A path Steam wrote quoted, the quotes off.
fn unquote(b: &[u8]) -> &[u8] {
    let b = trim_space(b);
    if b.len() >= 2 && b[0] == b'"' && b[b.len() - 1] == b'"' { &b[1..b.len() - 1] } else { b }
}

/// A new entry's id: crc32 of its `Exe` (as written) and name, with the top bit set.
#[must_use]
pub fn app_id(exe: &[u8], name: &[u8]) -> u32 {
    let mut h = crc32fast::Hasher::new();
    h.update(exe);
    h.update(name);
    h.finalize() | 0x8000_0000
}

/// An account's `shortcuts.vdf`.
#[must_use]
pub fn shortcuts_file(root: &Path, account: &str) -> PathBuf {
    root.join("userdata").join(account).join("config").join("shortcuts.vdf")
}

/// Reads an account's `shortcuts.vdf`: the file, where its "shortcuts" map is, and whether it was there (one that
/// isn't is an empty one).
fn read_shortcuts(file: &Path) -> Result<(steamvdf::File, usize, bool), String> {
    let b = match fs::read(file) {
        Ok(b) => b,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            let f = steamvdf::File { fields: vec![Node::map("shortcuts")], end: END, has_end: true, trailer: Vec::new() };
            return Ok((f, 0, false));
        }
        Err(e) => return Err(format!("open {}: {e}", file.display())),
    };
    let mut f = steamvdf::parse(&b).map_err(|e| e.to_string())?;
    match steamvdf::position(&f.fields, "shortcuts") {
        Some(i) if f.fields[i].kind == MAP => Ok((f, i, true)),
        _ if !f.fields.is_empty() => Err(steamvdf::VdfError::new("no shortcuts list in it").to_string()),
        _ => {
            // An empty file: the list goes in
            f.fields.push(Node::map("shortcuts"));
            if !f.has_end {
                (f.end, f.has_end) = (END, true);
            }
            Ok((f, 0, true))
        }
    }
}

/// The key a new entry takes: one past the highest number among the entries ("0" for the first).
#[must_use]
pub fn next_shortcut_key(shortcuts: &Node) -> String {
    let mut next: i64 = 0;
    for n in &shortcuts.fields {
        if let Some(i) = std::str::from_utf8(&n.key).ok().and_then(|s| s.parse::<i64>().ok())
            && i >= next
        {
            next = i.wrapping_add(1);
        }
    }
    next.to_string()
}

/// A new entry, with the fields Steam writes for one, in its order.
#[must_use]
pub fn new_shortcut_fields(t: &Target) -> Vec<Node> {
    use steamvdf::{int32_field, string_field};
    vec![
        int32_field("appid", app_id(t.exe.as_bytes(), APP_NAME.as_bytes())),
        string_field("AppName", APP_NAME.as_bytes()),
        string_field("Exe", t.exe.as_bytes()),
        string_field("StartDir", t.start_dir.as_bytes()),
        string_field("icon", t.icon.as_bytes()),
        string_field("ShortcutPath", b""),
        string_field("LaunchOptions", t.launch_prefix.as_bytes()),
        int32_field("IsHidden", 0),
        int32_field("AllowDesktopConfig", 1),
        int32_field("AllowOverlay", 1),
        int32_field("OpenVR", 0),
        int32_field("Devkit", 0),
        string_field("DevkitGameID", b""),
        int32_field("DevkitOverrideAppID", 0),
        int32_field("LastPlayTime", 0),
        string_field("FlatpakAppID", b""),
        Node::map("tags"),
    ]
}

/// Writes `b` to `file` under another name in the same folder first and renames it into place, so a reader (or a
/// crash) sees the old file or the new one, never half of one. On Unix it keeps the old file's permissions (0644 for
/// a new one).
///
/// # Errors
/// When the folder can't be written or the rename fails (the temporary file is removed).
pub fn write_file_atomic(file: &Path, b: &[u8]) -> io::Result<()> {
    let dir = match file.parent() {
        Some(d) if !d.as_os_str().is_empty() => d,
        _ => Path::new("."),
    };
    let base = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    #[cfg(unix)]
    let mode = {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(file).map_or(0o644, |m| m.permissions().mode() & 0o777)
    };
    let tmp = dir.join(format!(".{base}.{}.tmp", crate::random_hex(8)));
    let result = (|| {
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        // Readable by the player only until it has the old file's permissions
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
        let mut out = opts.open(&tmp)?;
        out.write_all(b)?;
        out.sync_all()?;
        drop(out);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&tmp, fs::Permissions::from_mode(mode))?;
        }
        fs::rename(&tmp, file)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// Copies `src` over `dst`, atomically.
///
/// # Errors
/// When `src` can't be read or `dst` written.
pub fn copy_file_atomic(src: &Path, dst: &Path) -> io::Result<()> {
    write_file_atomic(dst, &fs::read(src)?)
}

/// The names Steam's client runs by: `steam` on Linux (the Steam Deck too), `steam_osx` (and `Steam`, which Heroic
/// looks for) on macOS, `steam.exe` on Windows.
#[must_use]
pub fn steam_process_names(os: Os) -> &'static [&'static str] {
    match os {
        Os::MacOs => &["steam_osx", "Steam"],
        Os::Windows => &["steam.exe"],
        Os::Linux | Os::Other => &["steam"],
    }
}

/// Whether one of the processes' names is Steam's (without regard to case on Windows).
#[must_use]
pub fn any_steam_process<S: AsRef<str>>(names: &[S], os: Os) -> bool {
    let want = steam_process_names(os);
    names.iter().map(|n| n.as_ref().trim()).any(|n| want.iter().any(|w| if os == Os::Windows { n.eq_ignore_ascii_case(w) } else { n == *w }))
}

/// Whether Steam's client runs on this computer: from each process's name in `/proc` on Linux, from `ps` on macOS,
/// from `tasklist` on Windows.
///
/// # Errors
/// When the processes can't be listed: not knowing is not "no".
pub fn steam_running() -> io::Result<bool> {
    let os = Os::host();
    Ok(any_steam_process(&process_names(os)?, os))
}

/// The names of the processes running: `/proc/<pid>/comm` on Linux, `tasklist` on Windows, `ps` elsewhere.
///
/// # Errors
/// When `/proc` can't be read, or the program can't be started or fails.
pub fn process_names(os: Os) -> io::Result<Vec<String>> {
    match os {
        Os::Linux => {
            let mut names = Vec::new();
            for e in fs::read_dir("/proc")? {
                let e = e?;
                if !e.file_name().to_string_lossy().starts_with(|c: char| c.is_ascii_digit()) {
                    continue;
                }
                // A process that ended since the listing has no file any more
                if let Ok(b) = fs::read(e.path().join("comm")) {
                    names.push(String::from_utf8_lossy(&b).trim().to_owned());
                }
            }
            Ok(names)
        }
        Os::Windows => {
            let out = run(&system32("tasklist.exe"), &["/FO", "CSV", "/NH"])?;
            Ok(tasklist_names(&out))
        }
        // -c: the program's name only, not its path or arguments
        Os::MacOs | Os::Other => Ok(run(Path::new("/bin/ps"), &["-axc", "-o", "comm="])?.split('\n').map(str::to_owned).collect()),
    }
}

/// The image names in `tasklist /FO CSV /NH`'s output: each line's first field.
#[must_use]
pub fn tasklist_names(out: &str) -> Vec<String> {
    out.lines().filter_map(|l| l.trim().strip_prefix('"')?.split_once('"').map(|(name, _)| name.to_owned())).collect()
}

/// `SteamPath` from `reg query HKCU\Software\Valve\Steam /v SteamPath`'s output, a string's (or an expandable
/// string's, unexpanded) value with its slashes turned to backslashes and cleaned as Go's `filepath.Clean` does on
/// Windows.
#[must_use]
pub fn reg_query_steam_path(out: &str) -> Option<PathBuf> {
    for line in out.lines() {
        let line = line.trim_start();
        let Some(rest) = line.get(..9).filter(|n| n.eq_ignore_ascii_case("SteamPath")).map(|_| &line[9..]) else {
            continue;
        };
        let rest = rest.trim_start();
        let Some((kind, value)) = rest.split_once(char::is_whitespace) else {
            continue;
        };
        if kind != "REG_SZ" && kind != "REG_EXPAND_SZ" {
            continue;
        }
        let value = value.trim_start_matches(' ').trim_end_matches(['\r', '\n']);
        if value.is_empty() {
            return None;
        }
        return Some(PathBuf::from(clean_windows_path(value)));
    }
    None
}

/// A Windows path with its slashes turned to backslashes, `.` and `..` worked out and doubled separators removed.
fn clean_windows_path(p: &str) -> String {
    let p = p.replace('/', "\\");
    let b = p.as_bytes();
    let (volume, rest) = if b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic() { p.split_at(2) } else { ("", p.as_str()) };
    let rooted = rest.starts_with('\\');
    let mut parts: Vec<&str> = Vec::new();
    for s in rest.split('\\') {
        match s {
            "" | "." => {}
            ".." => {
                if parts.last().is_some_and(|l| *l != "..") {
                    parts.pop();
                } else if !rooted {
                    parts.push("..");
                }
            }
            s => parts.push(s),
        }
    }
    let mut out = volume.to_owned();
    if rooted {
        out.push('\\');
    }
    out.push_str(&parts.join("\\"));
    if out.is_empty() { ".".to_owned() } else { out }
}

/// Steam's folder as its installer left it in the registry, `HKCU\Software\Valve\Steam` `SteamPath` (written with
/// forward slashes, as "c:/program files (x86)/steam"). Read with `reg.exe`, as the registry's own calls need code
/// this crate doesn't allow.
#[cfg(windows)]
#[must_use]
pub fn registry_steam_path() -> Option<PathBuf> {
    let out = run(&system32("reg.exe"), &["query", r"HKCU\Software\Valve\Steam", "/v", "SteamPath"]).ok()?;
    reg_query_steam_path(&out)
}

/// The registry is Windows'.
#[cfg(not(windows))]
#[must_use]
pub fn registry_steam_path() -> Option<PathBuf> {
    None
}

/// A program in Windows' System32 folder.
fn system32(program: &str) -> PathBuf {
    let root = std::env::var_os("SystemRoot").filter(|r| !r.is_empty()).map_or_else(|| PathBuf::from(r"C:\Windows"), PathBuf::from);
    root.join("System32").join(program)
}

/// Runs a program with these arguments, each its own (no shell), and returns what it wrote; a failure is an error.
fn run(program: &Path, args: &[&str]) -> io::Result<String> {
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: no console flashes up
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output()?;
    if !out.status.success() {
        return Err(io::Error::other(format!("{} failed: {}", program.display(), out.status)));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn os_names() {
        assert_eq!(Os::from_name("darwin"), Os::MacOs);
        assert_eq!(Os::from_name("macos"), Os::MacOs);
        assert_eq!(Os::from_name("windows"), Os::Windows);
        assert_eq!(Os::from_name("linux"), Os::Linux);
        assert_eq!(Os::from_name("freebsd"), Os::Other);
    }

    #[test]
    fn trims_and_unquotes() {
        assert_eq!(unquote(b"  \"/x y/z\" "), b"/x y/z");
        assert_eq!(unquote(b"\""), b"\"");
        assert_eq!(unquote(b"plain"), b"plain");
        assert_eq!(trim_space("\u{a0} a \t".as_bytes()), b"a");
        assert_eq!(trim_space(b" \xff "), b"\xff");
    }

    #[test]
    fn registry_output() {
        let out = "\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\r\n    SteamPath    REG_SZ    c:/program files (x86)/steam\r\n\r\n";
        assert_eq!(reg_query_steam_path(out), Some(PathBuf::from(r"c:\program files (x86)\steam")));
        let expand = "    steampath    REG_EXPAND_SZ    D:/Games//Steam/./x/../\r\n";
        assert_eq!(reg_query_steam_path(expand), Some(PathBuf::from(r"D:\Games\Steam")));
        assert_eq!(reg_query_steam_path("    SteamPath    REG_DWORD    0x1\r\n"), None);
        assert_eq!(reg_query_steam_path("    SteamPathX    REG_SZ    c:/x\r\n"), None);
        assert_eq!(reg_query_steam_path("ERROR: The system was unable to find the specified registry key or value.\r\n"), None);
        assert_eq!(clean_windows_path("c:/"), r"c:\");
        assert_eq!(clean_windows_path("../a/../../b"), r"..\..\b");
        assert_eq!(clean_windows_path(""), ".");
    }

    #[test]
    fn tasklist_output() {
        let out = "\r\n\"System Idle Process\",\"0\",\"Services\",\"0\",\"8 K\"\r\n\"Steam.exe\",\"1234\",\"Console\",\"1\",\"123,456 K\"\r\nINFO: nothing\r\n";
        let names = tasklist_names(out);
        assert_eq!(names, ["System Idle Process", "Steam.exe"]);
        assert!(any_steam_process(&names, Os::Windows));
        assert!(!any_steam_process(&["steamwebhelper.exe", "steam"], Os::Windows));
    }

    #[test]
    fn errors() {
        let cases = [
            (SteamError::Running, "steam-running", 409),
            (SteamError::NotFound, "no-steam", 404),
            (SteamError::Unavailable(REASON_DEV), "unavailable", 409),
            (SteamError::Failed("x".into()), "steam-failed", 500),
        ];
        for (e, code, status) in cases {
            assert_eq!((e.code(), e.http_status()), (code, status));
        }
        assert_eq!(SteamError::Unavailable(REASON_DEV).to_string(), "this LibreCorsa can't add itself to Steam (dev)");
        // The game shows these words: they are the Go launcher's, letter for letter
        let go = include_str!("../../../launcher/steam.go");
        for e in [SteamError::Running, SteamError::NotFound] {
            assert!(go.contains(&format!("errors.New(\"{e}\")")), "{e}");
        }
        assert!(go.contains("errors.New(\"this LibreCorsa can't add itself to Steam\")"));
        assert!(go.contains("\"couldn't tell whether Steam is running: %w\""));
        assert!(go.contains(&format!("steamLogoPosition = {LOGO_POSITION:?}")));
    }

    #[test]
    fn json_shapes() {
        let st = SteamStatus { available: true, found: true, accounts: 2, added: 1, ..SteamStatus::default() };
        assert_eq!(serde_json::to_string(&st).unwrap(), r#"{"available":true,"found":true,"accounts":2,"added":1,"other":0,"running":false}"#);
        let st = SteamStatus { reason: "dev".into(), problem: "bad".into(), ..SteamStatus::default() };
        assert_eq!(serde_json::to_string(&st).unwrap(), r#"{"available":false,"reason":"dev","found":false,"accounts":0,"added":0,"other":0,"running":false,"problem":"bad"}"#);
        let res = SteamResult { result: "added".into(), accounts: 2 };
        assert_eq!(serde_json::to_string(&res).unwrap(), r#"{"result":"added","accounts":2}"#);
    }

    #[test]
    fn windows_roots() {
        let s = Steam {
            os: Os::Windows,
            home: None,
            getenv: Box::new(|k| (k == "ProgramFiles(x86)").then(|| r"D:\PF86".to_owned())),
            registry_path: Box::new(|| Some(PathBuf::from(r"E:\Steam"))),
            running: Box::new(|| Ok(false)),
            exe: r"C:\Games\LibreCorsa\LibreCorsa.exe".into(),
            art_dir: None,
            reason: None,
        };
        assert_eq!(s.roots(), [PathBuf::from(r"E:\Steam"), PathBuf::from(r"D:\PF86\Steam"), PathBuf::from(r"C:\Program Files (x86)\Steam")]);
        let t = s.target(Path::new("x"));
        assert_eq!((t.exe.as_str(), t.start_dir.as_str()), (r#""C:\Games\LibreCorsa\LibreCorsa.exe""#, r#""C:\Games\LibreCorsa\""#));
    }

    #[test]
    fn unix_roots() {
        let home = PathBuf::from("/home/p");
        let mut s = Steam::new(Os::MacOs, "/Applications/LibreCorsa.app/Contents/MacOS/librecorsa", None, false);
        s.home = Some(home.clone());
        s.getenv = Box::new(|_| None);
        assert_eq!(s.roots(), [home.join("Library/Application Support/Steam")]);
        s.os = Os::Linux;
        let roots = s.roots();
        assert_eq!(roots.len(), 5);
        assert_eq!(roots[0], home.join(".steam/steam"));
        assert_eq!(roots[4], home.join("snap/steam/common/.local/share/Steam"));
        s.home = None;
        assert!(s.roots().is_empty());
        s.getenv = Box::new(|k| (k == STEAM_DIR_ENV).then(|| "/s".to_owned()));
        assert_eq!(s.roots(), [PathBuf::from("/s")]);
    }
}
