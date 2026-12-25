//! The game's window, as a PC game's: how and where it opens, opening it again with new settings, quitting from inside
//! the game, and getting it back after a crash.
//!
//! - **Preferences** ([`WindowPrefs`]) are kept in `<config>/LibreCorsa/window.json` beside `data-folder.json`: the
//!   window mode, the screen picked, the last placement, uncapped frames and Linux WebGPU. A file that can't be read
//!   is set aside and the defaults are used: it never stops the launcher starting. The command line's `--fullscreen`,
//!   `--uncapped-fps` and `--webgpu` override them for that run ([`Overrides`]).
//! - **Modes:** Chromium has windowed, maximised and full screen (`--start-maximized`, `--start-fullscreen`), and no
//!   exclusive full screen of its own: a page can't take the display's mode. Those three are offered.
//! - **Where:** the screens are listed by the page (the Window Management API); the launcher is told the picked one's
//!   rectangle and the window's placement, in the page's screen coordinates, which are what `--window-position` and
//!   `--window-size` take. Chromium also remembers an app window's placement in its profile; while the launcher places
//!   the window itself it clears that memory first ([`clear_saved_placement`]), so the two never disagree.
//! - **Opening again** ([`Supervisor`]): "Restart window" closes the browser and opens it with the new switches while
//!   the launcher runs on; a crash or a hang ([`crate::lifetime`]) opens it once more with `?recovered=` so the page
//!   says what happened and starts on the safer path. Another within [`RECOVERY_WINDOW`] and the launcher stops,
//!   writes why to `launcher.log` in the config folder and shows that folder. The launcher's other output goes to its
//!   console only.

use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::browser::BrowserProcess;
use crate::lifetime::{Browser, Exit, LifeEvent, Lifetime, Recover};

/// The preferences' file in the config folder.
pub const WINDOW_PREFS_FILE: &str = "window.json";
/// The launcher's log in the config folder (the Go launcher's name).
pub const LOG_FILE: &str = "launcher.log";
/// How large the log grows before it moves to `launcher.log.1`.
pub const MAX_LOG_BYTES: u64 = 1 << 20;
/// A second crash or hang this soon after the window was opened again stops the launcher.
pub const RECOVERY_WINDOW: Duration = Duration::from_secs(5 * 60);
/// How long a browser the launcher didn't start has to end when asked, before a window is opened again anyway.
pub const END_WAIT: Duration = Duration::from_secs(20);
/// Why the launcher quits when the player asked from the game.
pub const QUIT_ASKED: &str = "the player chose Quit to desktop";
/// The modes, as the API names them.
pub const MODES: [&str; 3] = ["windowed", "maximized", "fullscreen"];
/// The largest coordinate taken (screens far apart on a wall of monitors still fit).
const MAX_COORD: i32 = 100_000;
/// The smallest and largest window or screen side taken.
const MIN_SIDE: i32 = 200;
const MAX_SIDE: i32 = 20_000;
/// The longest screen label kept.
const MAX_LABEL_CHARS: usize = 120;
/// A windowed window on a picked screen with no placement there: this size at most, centred.
const DEFAULT_SIZE: (i32, i32) = (1280, 720);

/// How the window opens.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowMode {
    #[default]
    Windowed,
    Maximized,
    Fullscreen,
}

/// A rectangle in the page's screen coordinates (CSS pixels across all screens, as `screenX` and
/// `ScreenDetailed.availLeft` give them).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    /// Whether it is a place a window can be: on no screen wall wider than [`MAX_COORD`], sides within reason.
    #[must_use]
    pub fn valid(&self) -> bool {
        self.left.abs() <= MAX_COORD
            && self.top.abs() <= MAX_COORD
            && (MIN_SIDE..=MAX_SIDE).contains(&self.width)
            && (MIN_SIDE..=MAX_SIDE).contains(&self.height)
    }

    /// Whether `other`'s centre is inside it.
    #[must_use]
    pub fn holds_centre_of(&self, other: &Self) -> bool {
        let (cx, cy) = (i64::from(other.left) + i64::from(other.width) / 2, i64::from(other.top) + i64::from(other.height) / 2);
        let (l, t) = (i64::from(self.left), i64::from(self.top));
        cx >= l && cx < l + i64::from(self.width) && cy >= t && cy < t + i64::from(self.height)
    }
}

/// The screen picked: its label (as the browser names it) and its available area.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ScreenChoice {
    #[serde(default)]
    pub label: String,
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
}

impl ScreenChoice {
    /// Its area.
    #[must_use]
    pub fn rect(&self) -> Rect {
        Rect { left: self.left, top: self.top, width: self.width, height: self.height }
    }
}

/// What the player chose for the window, and where it last was.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WindowPrefs {
    pub mode: WindowMode,
    /// The screen it opens on (`None`: where the browser puts it)
    pub screen: Option<ScreenChoice>,
    /// Where the window last was, while windowed
    pub placement: Option<Rect>,
    /// Frames as fast as the GPU draws them (no vsync)
    pub uncapped_fps: bool,
    /// Linux: Chrome with WebGPU switched on (Vulkan)
    pub webgpu: bool,
}

impl WindowPrefs {
    /// The same with anything out of range dropped: a hand-edited file can't place the window nowhere.
    #[must_use]
    pub fn checked(mut self) -> Self {
        if self.screen.as_ref().is_some_and(|s| !s.rect().valid()) {
            self.screen = None;
        }
        if let Some(s) = self.screen.as_mut() {
            s.label = s.label.chars().filter(|c| !c.is_control()).take(MAX_LABEL_CHARS).collect();
        }
        if self.placement.is_some_and(|p| !p.valid()) {
            self.placement = None;
        }
        self
    }
}

/// `<cfg>/window.json`.
#[must_use]
pub fn prefs_path(cfg: &Path) -> PathBuf {
    cfg.join(WINDOW_PREFS_FILE)
}

/// Reads the preferences in `cfg`. None saved: the defaults. A file that can't be read: the defaults, with what is
/// wrong (the file is left for the player to look at, and the next save replaces it).
#[must_use]
pub fn read_prefs(cfg: &Path) -> (WindowPrefs, Option<String>) {
    let path = prefs_path(cfg);
    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return (WindowPrefs::default(), None),
        Err(e) => return (WindowPrefs::default(), Some(format!("Couldn't read {}: {e} (the window opens as it did before)", path.display()))),
    };
    match serde_json::from_slice::<WindowPrefs>(&bytes) {
        Ok(p) => (p.checked(), None),
        Err(e) => (WindowPrefs::default(), Some(format!("{} isn't readable: {e} (the window opens as it did before)", path.display()))),
    }
}

/// Saves the preferences in `cfg`: a new file put in place whole by a rename.
///
/// # Errors
/// When the folder or the file can't be written.
pub fn write_prefs(cfg: &Path, prefs: &WindowPrefs) -> io::Result<()> {
    let mut text = serde_json::to_vec_pretty(prefs).map_err(io::Error::other)?;
    text.push(b'\n');
    write_whole(&prefs_path(cfg), &text)
}

/// Writes `path` whole: into a new file beside it (this user's alone), then renamed over it.
pub(crate) fn write_whole(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(dir)?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = dir.join(format!(".{name}.{}.tmp", crate::random_hex(6)));
    let written = (|| {
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

/// What the command line sets for this run, over the preferences.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Overrides {
    /// `--fullscreen`: full screen whatever the mode
    pub fullscreen: bool,
    /// `--uncapped-fps` given (`=false` too)
    pub uncapped_fps: Option<bool>,
    /// `--webgpu` given (`=false` too)
    pub webgpu: Option<bool>,
}

impl Overrides {
    /// What `opts` sets.
    #[must_use]
    pub fn from_cli(opts: &crate::cli::Options) -> Self {
        Self {
            fullscreen: opts.fullscreen,
            uncapped_fps: opts.given("uncapped-fps").then_some(opts.uncapped_fps),
            webgpu: opts.given("webgpu").then_some(opts.webgpu),
        }
    }
}

/// How the browser is started: full screen or not, the switches to add, and whether the profile's own memory of the
/// window's placement is cleared first.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LaunchPlan {
    pub fullscreen: bool,
    pub args: Vec<String>,
    pub clear_saved_placement: bool,
}

/// The mode in force: `--fullscreen`'s, else the preference's.
#[must_use]
pub fn effective_mode(prefs: &WindowPrefs, ov: &Overrides) -> WindowMode {
    if ov.fullscreen { WindowMode::Fullscreen } else { prefs.mode }
}

/// Where the window goes, as (left, top, width, height), or `None` for where the browser puts it.
///
/// - Windowed: the last placement, if it is on the picked screen (or none is picked); else centred on the picked
///   screen at [`DEFAULT_SIZE`] at most.
/// - Maximised or full screen: a window inside the picked screen, so it maximises there; else the last placement's.
#[must_use]
pub fn geometry(prefs: &WindowPrefs, mode: WindowMode) -> Option<Rect> {
    let screen = prefs.screen.as_ref().map(ScreenChoice::rect).filter(Rect::valid);
    let placement = prefs.placement.filter(Rect::valid);
    match mode {
        WindowMode::Windowed => placement.filter(|p| screen.is_none_or(|s| s.holds_centre_of(p))).or_else(|| {
            screen.map(|s| {
                let (w, h) = (DEFAULT_SIZE.0.min(s.width * 9 / 10), DEFAULT_SIZE.1.min(s.height * 9 / 10));
                Rect { left: s.left + (s.width - w) / 2, top: s.top + (s.height - h) / 2, width: w, height: h }
            })
        }),
        WindowMode::Maximized | WindowMode::Fullscreen => screen
            .map(|s| Rect { left: s.left + s.width / 8, top: s.top + s.height / 8, width: (s.width * 3 / 4).max(MIN_SIDE), height: (s.height * 3 / 4).max(MIN_SIDE) })
            .or(placement),
    }
}

/// How to start the browser for `prefs` and the command line's `ov` on `os` (`std::env::consts::OS` names).
#[must_use]
pub fn launch_plan(prefs: &WindowPrefs, ov: &Overrides, os: &str) -> LaunchPlan {
    let mode = effective_mode(prefs, ov);
    let mut args = Vec::new();
    let place = geometry(prefs, mode);
    if let Some(r) = place {
        args.push(format!("--window-position={},{}", r.left, r.top));
        args.push(format!("--window-size={},{}", r.width, r.height));
    }
    if mode == WindowMode::Maximized {
        args.push("--start-maximized".to_owned());
    }
    args.extend(crate::browser::uncapped_fps_args(ov.uncapped_fps.unwrap_or(prefs.uncapped_fps)));
    args.extend(crate::browser::webgpu_args(os, ov.webgpu.unwrap_or(prefs.webgpu)));
    LaunchPlan { fullscreen: mode == WindowMode::Fullscreen, args, clear_saved_placement: place.is_some() || mode != WindowMode::Windowed }
}

/// Clears what Chromium remembers of its app windows' placement in `profile` (`Default/Preferences`,
/// `browser.app_window_placement`), so the window opens where the launcher's switches say: the remembered state (a
/// maximised window) would win over them. Everything else in the file is kept. `Ok(true)` when something was cleared.
///
/// # Errors
/// When the file can't be read or written; one that isn't JSON is left alone (`Ok(false)`).
pub fn clear_saved_placement(profile: &Path) -> io::Result<bool> {
    let path = profile.join("Default").join("Preferences");
    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e),
    };
    let Ok(mut prefs) = serde_json::from_slice::<Value>(&bytes) else { return Ok(false) };
    let removed = prefs.get_mut("browser").and_then(Value::as_object_mut).and_then(|b| b.remove("app_window_placement")).is_some();
    if removed {
        write_whole(&path, &serde_json::to_vec(&prefs).map_err(io::Error::other)?)?;
    }
    Ok(removed)
}

/// What the page sends to change the preferences (`POST /__launcher/window`): any of the fields, and `restart` to open
/// the window again with them. `screen` and `placement` take `null` to forget them.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct WindowChange {
    #[serde(default)]
    pub mode: Option<WindowMode>,
    #[serde(default, deserialize_with = "present")]
    pub screen: Option<Value>,
    #[serde(default, deserialize_with = "present")]
    pub placement: Option<Value>,
    #[serde(default)]
    pub uncapped_fps: Option<bool>,
    #[serde(default)]
    pub webgpu: Option<bool>,
    #[serde(default)]
    pub restart: bool,
}

/// A field that is there, `null` included (`None` only when it is left out).
fn present<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(d).map(Some)
}

impl WindowChange {
    /// `prefs` with the change made.
    ///
    /// # Errors
    /// A screen or a placement that isn't a place a window can be, in plain words.
    pub fn apply(&self, prefs: &WindowPrefs) -> Result<WindowPrefs, String> {
        let mut next = prefs.clone();
        if let Some(m) = self.mode {
            next.mode = m;
        }
        if let Some(v) = &self.screen {
            next.screen = if v.is_null() {
                None
            } else {
                let s: ScreenChoice = serde_json::from_value(v.clone()).map_err(|e| format!("screen: {e}"))?;
                if !s.rect().valid() {
                    return Err("screen: not a screen's area".to_owned());
                }
                Some(s)
            };
            // A placement on another screen than the one picked now is forgotten
            if let (Some(s), Some(p)) = (&next.screen, next.placement) {
                if !s.rect().holds_centre_of(&p) {
                    next.placement = None;
                }
            }
        }
        if let Some(v) = &self.placement {
            next.placement = if v.is_null() {
                None
            } else {
                let p: Rect = serde_json::from_value(v.clone()).map_err(|e| format!("placement: {e}"))?;
                if !p.valid() {
                    return Err("placement: not a window's place".to_owned());
                }
                Some(p)
            };
        }
        if let Some(u) = self.uncapped_fps {
            next.uncapped_fps = u;
        }
        if let Some(w) = self.webgpu {
            next.webgpu = w;
        }
        Ok(next.checked())
    }
}

/// What the page asks of the window's supervisor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowAction {
    /// Close the window and open it again with the preferences as they are now
    Restart,
    /// Quit the launcher, closing the window
    Quit,
}

/// The status the page shows (the version, the native physics, the wheel), made fresh at each ask.
pub type StatusFn = Box<dyn Fn() -> Value + Send + Sync>;

/// The window's preferences and the way to the supervisor, shared by the API and `main`.
pub struct WindowControl {
    cfg: PathBuf,
    os: &'static str,
    overrides: Overrides,
    prefs: Mutex<WindowPrefs>,
    /// The launcher has a Chromium window of its own, which it can close and open again
    managed: AtomicBool,
    actions: mpsc::UnboundedSender<WindowAction>,
    status: StatusFn,
}

impl std::fmt::Debug for WindowControl {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WindowControl").field("cfg", &self.cfg).field("overrides", &self.overrides).finish_non_exhaustive()
    }
}

impl WindowControl {
    /// The control for the preferences in `cfg` (read now: [`read_prefs`]'s note says what was wrong with them), on
    /// `os`, with the command line's `overrides`; and the receiver its actions go to.
    #[must_use]
    pub fn new(cfg: &Path, os: &'static str, overrides: Overrides, status: StatusFn) -> (Self, mpsc::UnboundedReceiver<WindowAction>, Option<String>) {
        let (prefs, note) = read_prefs(cfg);
        let (tx, rx) = mpsc::unbounded_channel();
        (Self { cfg: cfg.to_path_buf(), os, overrides, prefs: Mutex::new(prefs), managed: AtomicBool::new(false), actions: tx, status }, rx, note)
    }

    fn lock(&self) -> MutexGuard<'_, WindowPrefs> {
        self.prefs.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The preferences now.
    #[must_use]
    pub fn prefs(&self) -> WindowPrefs {
        self.lock().clone()
    }

    /// How to start the browser now.
    #[must_use]
    pub fn plan(&self) -> LaunchPlan {
        launch_plan(&self.lock(), &self.overrides, self.os)
    }

    /// Says whether the launcher has a Chromium window of its own.
    pub fn set_managed(&self, on: bool) {
        self.managed.store(on, Ordering::SeqCst);
    }

    /// Whether the launcher has a Chromium window of its own (so "Restart window" can work).
    #[must_use]
    pub fn managed(&self) -> bool {
        self.managed.load(Ordering::SeqCst)
    }

    /// Makes `change` and saves it.
    ///
    /// # Errors
    /// `(400 code, message)` for a change that isn't one; `(500 code, message)` when it can't be saved.
    pub fn update(&self, change: &WindowChange) -> Result<(), (u16, &'static str, String)> {
        let mut prefs = self.lock();
        let next = change.apply(&prefs).map_err(|m| (400, "body", m))?;
        if next != *prefs {
            write_prefs(&self.cfg, &next).map_err(|e| (500, "write", format!("Couldn't save {}: {e}", prefs_path(&self.cfg).display())))?;
            *prefs = next;
        }
        Ok(())
    }

    /// Hands `action` to the supervisor; false when it isn't listening (the launcher is stopping).
    pub fn request(&self, action: WindowAction) -> bool {
        self.actions.send(action).is_ok()
    }

    /// What `GET /__launcher/window` answers: the preferences, what the command line sets this run (those controls do
    /// nothing until then), the modes, whether there is a window to open again, and the status.
    #[must_use]
    pub fn info(&self) -> Value {
        let ov = self.overrides;
        json!({
            "prefs": self.prefs(),
            "modes": MODES,
            "os": self.os,
            // WebGPU is a switch on Linux only: elsewhere Chrome has it on already
            "webgpuSwitch": self.os == "linux",
            "overrides": {
                "fullscreen": ov.fullscreen,
                "uncappedFps": ov.uncapped_fps,
                "webgpu": ov.webgpu,
            },
            "window": self.managed(),
            "status": (self.status)(),
        })
    }
}

/// A crash or a hang: open the window again, or (a second within [`RECOVERY_WINDOW`]) stop.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Reopen,
    GiveUp,
}

/// Remembers when the window was last opened again after a crash or a hang.
#[derive(Debug, Clone, Copy, Default)]
pub struct Recovery {
    last: Option<Instant>,
}

impl Recovery {
    /// What a crash or a hang at `now` does.
    pub fn record(&mut self, now: Instant) -> Decision {
        if self.last.is_some_and(|l| now.saturating_duration_since(l) < RECOVERY_WINDOW) {
            return Decision::GiveUp;
        }
        self.last = Some(now);
        Decision::Reopen
    }
}

/// `<cfg>/launcher.log`.
#[must_use]
pub fn log_path(cfg: &Path) -> PathBuf {
    cfg.join(LOG_FILE)
}

/// Adds a line to the log at `path`, with the time (UTC); past [`MAX_LOG_BYTES`] the log moves to `launcher.log.1`
/// first (one older log kept), as the Go launcher's does.
///
/// # Errors
/// When the log can't be written.
pub fn append_log(path: &Path, line: &str) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    if fs::metadata(path).is_ok_and(|m| m.len() >= MAX_LOG_BYTES) {
        let mut old = path.as_os_str().to_owned();
        old.push(".1");
        let _ = fs::rename(path, PathBuf::from(old));
    }
    let mut opts = fs::OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    writeln!(opts.open(path)?, "{} {line}", crate::server::http_date(secs))
}

/// A browser the launcher started, watched through `slot`: ended once the slot's process has (how, from its exit
/// status), or once the slot is empty (`main` took it to close it).
#[must_use]
pub fn watch_process(pid: u32, slot: &Arc<Mutex<Option<BrowserProcess>>>) -> Browser {
    let slot = Arc::clone(slot);
    Browser::with_exit(pid, move || match slot.lock() {
        Ok(mut b) => b.as_mut().map_or(Some(Exit::Clean), BrowserProcess::exit),
        Err(_) => Some(Exit::Clean),
    })
}

/// What opening the window asks for.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OpenRequest {
    /// The one-time address with this run's session
    pub url: String,
    pub plan: LaunchPlan,
}

/// What opening the window gave: the browser to watch (none for the system's default browser, or one that handed the
/// window to a copy already running) and its profile.
#[derive(Debug, Default)]
pub struct Opened {
    pub process: Option<BrowserProcess>,
    pub profile: Option<PathBuf>,
}

/// Opens the window (`browser::open_game_with`, or a test's stand-in). Runs on a blocking thread.
pub type Opener = Arc<dyn Fn(OpenRequest) -> Opened + Send + Sync>;
/// Mints a fresh one-time address, with `?recovered=` when given.
pub type OpenUrl = Box<dyn Fn(Option<&str>) -> String + Send + Sync>;

/// How the supervisor ends.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ending {
    /// Quit, for this reason (the window closed, the pages went, or the player chose Quit to desktop)
    Quit(String),
    /// The window crashed or hung again soon after it was opened again: the launcher stops, saying this
    GaveUp(String),
}

/// Watches the game's window for the launcher's lifetime: quits with it, opens it again on "Restart window" and after a
/// crash or a hang, and quits when the player asks.
pub struct Supervisor {
    pub life: Arc<Lifetime>,
    pub control: Arc<WindowControl>,
    /// The browser the launcher started (`main` closes it when the launcher stops)
    pub browser: Arc<Mutex<Option<BrowserProcess>>>,
    /// A fresh one-time address, with `?recovered=` when given ([`crate::session::Session::open_url_after`])
    pub open_url: OpenUrl,
    pub opener: Opener,
    /// Told the profile of each window opened (the data folder's settings show it)
    pub on_profile: Box<dyn Fn(PathBuf) + Send + Sync>,
    /// Asks a browser the launcher didn't start (one a launcher before an update did) to end
    pub end_pid: Box<dyn Fn(u32) -> io::Result<()> + Send + Sync>,
    /// Shows the log's folder when the launcher gives up
    pub show_log: Box<dyn Fn(&Path) + Send + Sync>,
    pub log_path: PathBuf,
    /// How long a browser asked to end has (tests make it short)
    pub end_wait: Duration,
    pub recovery: Recovery,
}

impl Supervisor {
    /// Runs until the launcher should stop, taking the page's actions from `actions`.
    pub async fn run(mut self, mut actions: mpsc::UnboundedReceiver<WindowAction>) -> Ending {
        let life = Arc::clone(&self.life);
        loop {
            tokio::select! {
                ev = life.next_event() => match ev {
                    LifeEvent::Quit(why) => return Ending::Quit(why),
                    LifeEvent::Recover(r) => {
                        if let Some(end) = self.recover(r).await {
                            return end;
                        }
                    }
                },
                Some(a) = actions.recv() => match a {
                    WindowAction::Quit => return Ending::Quit(QUIT_ASKED.to_owned()),
                    WindowAction::Restart => {
                        println!("Opening the game's window again with its new settings");
                        self.reopen(None).await;
                    }
                },
            }
        }
    }

    fn log(&self, line: &str) {
        if let Err(e) = append_log(&self.log_path, line) {
            eprintln!("Couldn't write {}: {e}", self.log_path.display());
        }
    }

    /// A crash or a hang: the window once more, or the launcher stops.
    async fn recover(&mut self, r: Recover) -> Option<Ending> {
        let (what, flag) = match r {
            Recover::Crashed(how) => (format!("The game's window crashed ({how})"), "crash"),
            Recover::Hung => ("The game's page stopped answering while its window was open".to_owned(), "hang"),
        };
        match self.recovery.record(Instant::now()) {
            Decision::Reopen => {
                println!("{what}: opening it again");
                self.log(&format!("{what}: opening it again"));
                self.reopen(Some(flag)).await;
                None
            }
            Decision::GiveUp => {
                let msg = format!(
                    "{what}, again within {} minutes of opening it again, so LibreCorsa stopped. What happened is in {}",
                    RECOVERY_WINDOW.as_secs() / 60,
                    self.log_path.display()
                );
                self.log(&msg);
                eprintln!("{msg}");
                (self.show_log)(&self.log_path);
                Some(Ending::GaveUp(msg))
            }
        }
    }

    /// Closes the window, if it is still there, and opens it again with the preferences as they are now.
    async fn reopen(&mut self, recovered: Option<&str>) {
        let before = self.life.watched();
        // From here the window closing is the launcher's doing, not the player quitting
        self.life.replace_browser(None);
        let old = self.browser.lock().ok().and_then(|mut b| b.take());
        if let Some(p) = old {
            let _ = tokio::task::spawn_blocking(move || p.shutdown()).await;
        } else if let Some(b) = before.filter(|b| !b.has_exited()) {
            if let Err(e) = (self.end_pid)(b.pid()) {
                println!("Couldn't ask the browser to end ({e})");
            }
            let until = Instant::now() + self.end_wait;
            while !b.has_exited() && Instant::now() < until {
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
        let req = OpenRequest { url: (self.open_url)(recovered), plan: self.control.plan() };
        let opener = Arc::clone(&self.opener);
        let opened = tokio::task::spawn_blocking(move || opener(req)).await.unwrap_or_default();
        if let Some(profile) = opened.profile {
            (self.on_profile)(profile);
        }
        match opened.process {
            Some(p) => {
                let pid = p.pid();
                if let Ok(mut slot) = self.browser.lock() {
                    *slot = Some(p);
                }
                self.life.replace_browser(Some(watch_process(pid, &self.browser)));
                self.life.set_recovery(true);
                self.control.set_managed(true);
            }
            None => {
                // The default browser, or a copy already running took it: the pages' calls decide from now on
                self.life.set_recovery(false);
                self.control.set_managed(false);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("lc-window-{tag}-{}-{}", std::process::id(), crate::random_hex(4)));
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn screen(left: i32, top: i32, width: i32, height: i32) -> ScreenChoice {
        ScreenChoice { label: "Screen".into(), left, top, width, height }
    }

    #[test]
    fn prefs_round_trip_and_a_bad_file_never_stops_the_start() {
        let cfg = temp("prefs");
        assert_eq!(read_prefs(&cfg), (WindowPrefs::default(), None));
        let p = WindowPrefs {
            mode: WindowMode::Maximized,
            screen: Some(screen(-1920, 0, 1920, 1040)),
            placement: Some(Rect { left: -1800, top: 40, width: 1280, height: 720 }),
            uncapped_fps: true,
            webgpu: false,
        };
        write_prefs(&cfg, &p).unwrap();
        assert_eq!(read_prefs(&cfg), (p.clone(), None));
        let text = fs::read_to_string(prefs_path(&cfg)).unwrap();
        assert!(text.contains("\"uncappedFps\": true") && text.contains("\"mode\": \"maximized\""), "{text}");
        // No temporary file left behind
        assert_eq!(fs::read_dir(&cfg).unwrap().count(), 1);

        fs::write(prefs_path(&cfg), "{not json").unwrap();
        let (got, note) = read_prefs(&cfg);
        assert_eq!(got, WindowPrefs::default());
        assert!(note.unwrap().contains("isn't readable"));
        // A field it doesn't know is ignored; one out of range is dropped
        fs::write(prefs_path(&cfg), r#"{"mode":"fullscreen","later":1,"placement":{"left":0,"top":0,"width":5,"height":5}}"#).unwrap();
        let (got, note) = read_prefs(&cfg);
        assert_eq!((got.mode, got.placement, note), (WindowMode::Fullscreen, None, None));
        let _ = fs::remove_dir_all(&cfg);
    }

    #[test]
    fn windowed_opens_at_the_last_placement_on_the_picked_screen() {
        let ov = Overrides::default();
        let mut p = WindowPrefs::default();
        // Nothing saved: the browser places it, and remembers it itself
        assert_eq!(launch_plan(&p, &ov, "windows"), LaunchPlan::default());
        p.placement = Some(Rect { left: 100, top: 80, width: 1200, height: 700 });
        let plan = launch_plan(&p, &ov, "windows");
        assert_eq!(plan.args, ["--window-position=100,80", "--window-size=1200,700"]);
        assert!(plan.clear_saved_placement && !plan.fullscreen);
        // A screen picked to the left: the placement isn't on it, so the window is centred there
        p.screen = Some(screen(-1920, 0, 1920, 1080));
        assert_eq!(launch_plan(&p, &ov, "windows").args, ["--window-position=-1600,180", "--window-size=1280,720"]);
        // A small screen: 90 % of it at most
        p.screen = Some(screen(0, 0, 1000, 600));
        p.placement = None;
        assert_eq!(geometry(&p, WindowMode::Windowed), Some(Rect { left: 50, top: 30, width: 900, height: 540 }));
    }

    #[test]
    fn maximised_and_full_screen_open_on_the_picked_screen() {
        let ov = Overrides::default();
        let p = WindowPrefs { mode: WindowMode::Maximized, screen: Some(screen(1920, 0, 2560, 1400)), ..WindowPrefs::default() };
        let plan = launch_plan(&p, &ov, "linux");
        assert_eq!(plan.args, ["--window-position=2240,175", "--window-size=1920,1050", "--start-maximized"]);
        let f = launch_plan(&WindowPrefs { mode: WindowMode::Fullscreen, ..p.clone() }, &ov, "linux");
        assert!(f.fullscreen && !f.args.iter().any(|a| a == "--start-maximized") && f.clear_saved_placement);
        // No screen picked: maximised where the window last was
        let m = WindowPrefs { mode: WindowMode::Maximized, placement: Some(Rect { left: 5, top: 6, width: 700, height: 500 }), ..WindowPrefs::default() };
        assert_eq!(launch_plan(&m, &ov, "macos").args, ["--window-position=5,6", "--window-size=700,500", "--start-maximized"]);
        // Nothing at all: maximised where the browser puts it, its own memory cleared
        let bare = launch_plan(&WindowPrefs { mode: WindowMode::Maximized, ..WindowPrefs::default() }, &ov, "macos");
        assert_eq!(bare.args, ["--start-maximized"]);
        assert!(bare.clear_saved_placement);
    }

    #[test]
    fn the_command_line_wins_for_its_run() {
        let p = WindowPrefs { uncapped_fps: true, webgpu: true, ..WindowPrefs::default() };
        let plan = launch_plan(&p, &Overrides::default(), "linux");
        assert_eq!(plan.args, ["--disable-gpu-vsync", "--disable-frame-rate-limit", "--enable-unsafe-webgpu", "--enable-features=Vulkan"]);
        // WebGPU is a switch on Linux only
        assert_eq!(launch_plan(&p, &Overrides::default(), "windows").args, ["--disable-gpu-vsync", "--disable-frame-rate-limit"]);
        let off = Overrides { fullscreen: true, uncapped_fps: Some(false), webgpu: Some(false) };
        let plan = launch_plan(&p, &off, "linux");
        assert!(plan.fullscreen && plan.args.is_empty() && plan.clear_saved_placement);
        let on = Overrides { fullscreen: false, uncapped_fps: Some(true), webgpu: Some(true) };
        assert_eq!(launch_plan(&WindowPrefs::default(), &on, "linux").args.len(), 4);
        let opts = match crate::cli::parse(&["--fullscreen", "--uncapped-fps=false"]).unwrap() {
            crate::cli::Parsed::Run(o) => *o,
            crate::cli::Parsed::Help(_) => unreachable!(),
        };
        assert_eq!(Overrides::from_cli(&opts), Overrides { fullscreen: true, uncapped_fps: Some(false), webgpu: None });
    }

    #[test]
    fn changes_are_checked_and_null_forgets() {
        let p = WindowPrefs { placement: Some(Rect { left: 10, top: 10, width: 800, height: 600 }), ..WindowPrefs::default() };
        let parse = |s: &str| serde_json::from_str::<WindowChange>(s);
        let c = parse(r#"{"mode":"fullscreen","uncappedFps":true}"#).unwrap();
        let next = c.apply(&p).unwrap();
        assert_eq!((next.mode, next.uncapped_fps, next.placement), (WindowMode::Fullscreen, true, p.placement));
        // A screen elsewhere forgets the placement; null forgets the screen
        let c = parse(r#"{"screen":{"label":"DELL U2720Q","left":1920,"top":0,"width":2560,"height":1400}}"#).unwrap();
        let next = c.apply(&p).unwrap();
        assert_eq!((next.screen.as_ref().map(|s| s.label.as_str()), next.placement), (Some("DELL U2720Q"), None));
        let next = parse(r#"{"screen":null}"#).unwrap().apply(&next).unwrap();
        assert!(next.screen.is_none());
        assert!(parse(r#"{"placement":null}"#).unwrap().apply(&p).unwrap().placement.is_none());
        // Left out: unchanged
        assert_eq!(parse("{}").unwrap().apply(&p).unwrap(), p);
        for bad in [r#"{"mode":"exclusive"}"#, r#"{"nope":1}"#, r#"{"restart":"yes"}"#] {
            assert!(parse(bad).is_err(), "{bad}");
        }
        for bad in [
            r#"{"placement":{"left":0,"top":0,"width":50,"height":600}}"#,
            r#"{"placement":{"left":0,"top":0,"width":800}}"#,
            r#"{"screen":{"left":999999,"top":0,"width":800,"height":600}}"#,
            r#"{"screen":"left"}"#,
        ] {
            assert!(parse(bad).unwrap().apply(&p).is_err(), "{bad}");
        }
        // A label is kept short and printable
        let long = format!(r#"{{"screen":{{"label":"{}\u0007","left":0,"top":0,"width":800,"height":600}}}}"#, "x".repeat(300));
        let s = parse(&long).unwrap().apply(&p).unwrap().screen.unwrap();
        assert_eq!(s.label.len(), MAX_LABEL_CHARS);
    }

    #[test]
    fn the_profiles_own_placement_is_cleared_and_the_rest_kept() {
        let profile = temp("profile");
        assert!(!clear_saved_placement(&profile).unwrap());
        let file = profile.join("Default").join("Preferences");
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, r#"{"browser":{"app_window_placement":{"127":{"0":{"0":{"1_/__launcher/open":{"maximized":true}}}}},"has_seen_welcome_page":true},"profile":{"name":"x"}}"#).unwrap();
        assert!(clear_saved_placement(&profile).unwrap());
        let v: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(v, json!({"browser": {"has_seen_welcome_page": true}, "profile": {"name": "x"}}));
        assert!(!clear_saved_placement(&profile).unwrap());
        // Not JSON: left alone
        fs::write(&file, "garbage").unwrap();
        assert!(!clear_saved_placement(&profile).unwrap());
        assert_eq!(fs::read_to_string(&file).unwrap(), "garbage");
        let _ = fs::remove_dir_all(&profile);
    }

    #[test]
    fn a_second_crash_soon_after_gives_up() {
        let mut r = Recovery::default();
        let t0 = Instant::now();
        assert_eq!(r.record(t0), Decision::Reopen);
        assert_eq!(r.record(t0 + Duration::from_secs(60)), Decision::GiveUp);
        let mut r = Recovery::default();
        assert_eq!(r.record(t0), Decision::Reopen);
        assert_eq!(r.record(t0 + RECOVERY_WINDOW + Duration::from_secs(1)), Decision::Reopen);
    }

    #[test]
    fn the_log_rotates() {
        let dir = temp("log");
        let path = log_path(&dir);
        append_log(&path, "first").unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.ends_with(" first\n") && text.contains("GMT"), "{text}");
        fs::write(&path, vec![b'x'; usize::try_from(MAX_LOG_BYTES).unwrap()]).unwrap();
        append_log(&path, "second").unwrap();
        assert!(fs::read_to_string(&path).unwrap().ends_with(" second\n"));
        assert_eq!(fs::metadata(dir.join("launcher.log.1")).unwrap().len(), MAX_LOG_BYTES);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn info_says_what_the_command_line_sets() {
        let cfg = temp("info");
        let ov = Overrides { fullscreen: true, uncapped_fps: Some(true), webgpu: None };
        let (c, _rx, note) = WindowControl::new(&cfg, "linux", ov, Box::new(|| json!({"version": "dev"})));
        assert!(note.is_none());
        let v = c.info();
        assert_eq!(v["modes"], json!(MODES));
        assert_eq!(v["overrides"], json!({"fullscreen": true, "uncappedFps": true, "webgpu": null}));
        assert_eq!((v["window"].as_bool(), v["webgpuSwitch"].as_bool(), v["status"]["version"].as_str()), (Some(false), Some(true), Some("dev")));
        c.update(&serde_json::from_str(r#"{"mode":"maximized"}"#).unwrap()).unwrap();
        assert_eq!(read_prefs(&cfg).0.mode, WindowMode::Maximized);
        assert_eq!(c.update(&serde_json::from_str(r#"{"placement":{"left":0,"top":0,"width":1,"height":1}}"#).unwrap()).unwrap_err().0, 400);
        let _ = fs::remove_dir_all(&cfg);
    }
}
