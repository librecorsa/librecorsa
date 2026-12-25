//! How long the launcher runs: while a page of the game is open (`launcher/lifetime.go`). It is an app, not a server
//! left running: it quits when the game's window closes.
//!
//! - The browser it started, on a profile of its own, is watched: that browser ends with its last window, and the
//!   launcher with it. On macOS a browser stays open with no window, so there the game's page also says when it goes
//!   (`pagehide`), and once no page of the game is left the launcher asks the browser to end.
//! - With the system's default browser (no Chromium found) there is no process of its own to watch: the game's page
//!   calls home every ~30 s (`POST /__launcher/alive`, [`AliveBody`]), and the launcher quits once none has for
//!   2 minutes.
//!
//! It never quits while a conversion, a download or an update's install runs (the `busy` check): it waits for it to
//! end. With `--no-browser` it serves until stopped.
//!
//! With recovery on ([`Lifetime::set_recovery`], while the launcher has a Chromium window of its own), two things don't
//! end it but are handed to [`crate::window`] to open the window again:
//!
//! - the browser ended abnormally ([`Exit::Abnormal`]) while a page was open: a page that said it closed, a browser
//!   the launcher asked to end, or one that ended cleanly is always a close;
//! - a page that says whether it is hidden (a page of a build with the window feature) stopped calling for
//!   [`HANG_TIMEOUT`] while visible and the browser still runs: a hung or crashed page (a GPU hang, a sad tab).
//!
//! [`Lifetime::step`] decides from where things are, on an injectable clock; [`Lifetime::run`] calls it once a tick
//! and returns why to quit, so `main` waits on it beside Ctrl+C and the server; [`Lifetime::next_event`] returns the
//! recoveries too.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Deserialize;

/// How long the launcher waits for a page's call, without a window of its own to watch.
pub const BEAT_TIMEOUT: Duration = Duration::from_secs(120);
/// How long after the game's last page said it closed the browser is asked to end (macOS): a page reloading says it
/// closed, then calls again at once.
pub const CLOSE_GRACE: Duration = Duration::from_secs(15);
/// How long a browser asked to end has before the launcher goes anyway.
pub const END_GRACE: Duration = Duration::from_secs(15);
/// The pages remembered at once.
pub const MAX_PAGES: usize = 64;
/// How often [`Lifetime::run`] looks.
pub const TICK: Duration = Duration::from_secs(1);
/// How often a browser this process didn't start is asked after ([`watch_pid`]).
pub const WATCH_PID_EVERY: Duration = Duration::from_secs(2);
/// How long a visible page that says whether it is hidden may go without calling before it counts as hung. Such a page
/// calls every 5 s; a circuit's load can hold its thread for some seconds, so this leaves room.
pub const HANG_TIMEOUT: Duration = Duration::from_secs(45);
/// A tick this much later than the one before means the computer slept (or the process was held): the pages' calls
/// are taken as just heard, so a page isn't counted hung for the sleep.
const SLEPT_TICKS: u32 = 5;

/// Why the launcher quits when the watched browser ended (and no page called after).
pub const QUIT_WINDOW_CLOSED: &str = "the game's window was closed";
/// Why the launcher quits when the browser it asked to end didn't within [`END_GRACE`].
pub const QUIT_BROWSER_WONT_END: &str = "the game's window was closed (the browser didn't end when asked)";

/// The body of `POST /__launcher/alive`: `{ "page": "<id>", "closing": false }`, a page of the game saying it is open
/// (`closing` false or left out) or that it goes (it closed or reloads). Any other field is refused, as Go's decoder
/// refuses it.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct AliveBody {
    /// The page's id, which it makes at random: see [`valid_page_id`].
    #[serde(default)]
    pub page: String,
    /// Whether the page is going.
    #[serde(default)]
    pub closing: bool,
    /// Whether the page is hidden (minimised, another tab): sent only by a page that knows the launcher has the window
    /// feature, and only such a page is watched for a hang.
    #[serde(default)]
    pub hidden: Option<bool>,
}

/// Whether `id` may be a page's id: 8 to 64 of `A-Z a-z 0-9 _ -`, nothing else (Go's `^[A-Za-z0-9_-]{8,64}$`, whose
/// `$` allows no trailing newline). The handler answers 400 (`body`, "page is not a page's id") to any other.
#[must_use]
pub fn valid_page_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// A duration as Go's `time.Duration` prints it (`2m0s`, `15s`, `1h0m0s`, `250ms`), for the reasons given.
#[must_use]
pub fn go_duration(d: Duration) -> String {
    let secs = d.as_secs();
    if secs == 0 {
        let ms = d.as_millis();
        return if ms > 0 { format!("{ms}ms") } else { format!("{}ns", d.as_nanos()) };
    }
    let (h, m, s) = (secs / 3600, secs / 60 % 60, secs % 60);
    let frac = d.subsec_nanos();
    let mut out = String::new();
    if h > 0 {
        let _ = write!(out, "{h}h");
    }
    if h > 0 || m > 0 {
        let _ = write!(out, "{m}m");
    }
    let _ = write!(out, "{s}");
    if frac > 0 {
        let digits = format!("{frac:09}");
        let _ = write!(out, ".{}", digits.trim_end_matches('0'));
    }
    out.push('s');
    out
}

/// Why the launcher quits when no page called for `timeout`.
#[must_use]
pub fn quit_no_page(timeout: Duration) -> String {
    format!("no page of the game has called for {}", go_duration(timeout))
}

/// How a watched browser ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Exit {
    /// It ended cleanly (its last window closed, or it was asked to end), or how it ended isn't known
    Clean,
    /// It crashed or was killed: how, in the system's words
    Abnormal(String),
}

/// What [`Lifetime::next_event`] hands to the window's supervisor instead of quitting.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Recover {
    /// The browser ended abnormally while a page of the game was open
    Crashed(String),
    /// A visible page stopped calling while its browser still runs
    Hung,
}

/// What the launcher's lifetime says next.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LifeEvent {
    /// Quit, for this reason
    Quit(String),
    /// Open the game's window again
    Recover(Recover),
}

/// The browser the launcher lives with: the one it started, or the one a launcher before an update did.
#[derive(Clone)]
pub struct Browser {
    pid: u32,
    exited: Arc<dyn Fn() -> Option<Exit> + Send + Sync>,
}

impl std::fmt::Debug for Browser {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Browser").field("pid", &self.pid).finish_non_exhaustive()
    }
}

impl Browser {
    /// A browser with that process number, which has ended once `exited` says so (and stays ended); how it ended
    /// isn't known, so it counts as clean.
    pub fn new(pid: u32, exited: impl Fn() -> bool + Send + Sync + 'static) -> Self {
        Self::with_exit(pid, move || exited().then_some(Exit::Clean))
    }

    /// A browser whose end `exit` says, and how (`None` while it runs).
    pub fn with_exit(pid: u32, exit: impl Fn() -> Option<Exit> + Send + Sync + 'static) -> Self {
        Self { pid, exited: Arc::new(exit) }
    }

    /// A browser whose end a flag says: set it once it has ended.
    #[must_use]
    pub fn with_flag(pid: u32, ended: Arc<AtomicBool>) -> Self {
        Self::new(pid, move || ended.load(Ordering::SeqCst))
    }

    /// Its process number.
    #[must_use]
    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// Whether it has ended.
    #[must_use]
    pub fn has_exited(&self) -> bool {
        (self.exited)().is_some()
    }

    /// How it ended (`None` while it runs).
    #[must_use]
    pub fn exit(&self) -> Option<Exit> {
        (self.exited)()
    }
}

/// Whether a process this one didn't start still runs, as Go asks it: on Unix signal 0, where a refusal (the number
/// taken again by another user's process) counts as gone; elsewhere the system's process list.
fn pid_runs(pid: u32) -> bool {
    #[cfg(unix)]
    {
        let Some(pid) = i32::try_from(pid).ok().filter(|p| *p > 0).and_then(rustix::process::Pid::from_raw) else {
            return false;
        };
        rustix::process::test_kill_process(pid).is_ok()
    }
    #[cfg(not(unix))]
    {
        crate::datafolder::process_alive(i64::from(pid))
    }
}

/// Watches a browser this process didn't start (a launcher before an update did): `None` when it is gone already. It
/// isn't this process's child, so it is asked after every [`WATCH_PID_EVERY`] on a thread of its own. On Windows Go
/// waits on the process's handle; without `unsafe` this asks the system's process list instead.
#[must_use]
pub fn watch_pid(pid: u32) -> Option<Browser> {
    if pid == 0 || !pid_runs(pid) {
        return None;
    }
    let ended = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&ended);
    let spawned = std::thread::Builder::new().name("lc-watch-browser".into()).spawn(move || {
        while pid_runs(pid) {
            std::thread::sleep(WATCH_PID_EVERY);
        }
        flag.store(true, Ordering::SeqCst);
    });
    if spawned.is_err() {
        return None;
    }
    Some(Browser::with_flag(pid, ended))
}

/// How long things take ([`BEAT_TIMEOUT`], [`CLOSE_GRACE`], [`END_GRACE`], [`TICK`] by default); tests make them
/// short.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Timings {
    /// How long the launcher waits for a page's call, without a window of its own to watch.
    pub beat_timeout: Duration,
    /// How long after the last page closed the browser is asked to end.
    pub close_grace: Duration,
    /// How long a browser asked to end has before the launcher goes anyway.
    pub end_grace: Duration,
    /// How often [`Lifetime::run`] looks.
    pub tick: Duration,
    /// How long a watched visible page may go without calling before it counts as hung.
    pub hang_timeout: Duration,
}

impl Default for Timings {
    fn default() -> Self {
        Self { beat_timeout: BEAT_TIMEOUT, close_grace: CLOSE_GRACE, end_grace: END_GRACE, tick: TICK, hang_timeout: HANG_TIMEOUT }
    }
}

/// The clock [`Lifetime`] reads.
pub type Clock = Arc<dyn Fn() -> Instant + Send + Sync>;
/// Says a job or an update's install runs: the launcher doesn't quit under one.
pub type Busy = Box<dyn Fn() -> bool + Send + Sync>;
/// Asks the browser with that process number to end, where it stays open without a window (macOS).
pub type EndsBrowser = Box<dyn Fn(u32) -> io::Result<()> + Send + Sync>;

/// What one look found: whether to ask the browser to end (its process number), and why to quit.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Step {
    /// The browser to ask to end, once.
    pub end_pid: Option<u32>,
    /// Why to quit (`None`: not yet).
    pub quit: Option<String>,
    /// Open the window again rather than quit (recovery on only).
    pub recover: Option<Recover>,
}

/// A page of the game that called.
#[derive(Debug, Clone, Copy)]
struct Page {
    /// When it last called
    last: Instant,
    /// It said it is hidden
    hidden: bool,
    /// It says whether it is hidden, so it is watched for a hang
    watched: bool,
}

#[derive(Debug, Default)]
struct State {
    browser: Option<Browser>,
    /// When the watched browser ended: a page calling after that is a window opened again.
    browser_gone: Option<Instant>,
    /// The game's pages that called, and when they last did.
    pages: BTreeMap<String, Page>,
    /// The latest call of any page.
    last_beat: Option<Instant>,
    /// When the last page left said it closed (`None` while a page is there).
    closed_at: Option<Instant>,
    /// The last page left said so itself (its window closed), rather than going quiet.
    said_closing: bool,
    /// A hang was handed on: not again until the window is opened again.
    hang_told: bool,
    /// When [`Lifetime::step`] last looked.
    last_step: Option<Instant>,
    /// When the browser was asked to end.
    asked_end: Option<Instant>,
    /// Whether "quitting once … ends" was said.
    waiting: bool,
    /// Why it quits, once decided.
    reason: Option<String>,
}

/// How long the launcher lives: shared by the HTTP handler ([`Lifetime::beat`]) and `main` ([`Lifetime::run`]).
pub struct Lifetime {
    clock: Clock,
    started: Instant,
    timings: Timings,
    busy: Option<Busy>,
    ends_browser: Option<EndsBrowser>,
    /// `--no-browser`: nothing to watch, it serves until stopped.
    serve_only: bool,
    /// A crash or a hang opens the window again ([`Lifetime::set_recovery`]).
    recovery: AtomicBool,
    state: Mutex<State>,
}

impl std::fmt::Debug for Lifetime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Lifetime").field("timings", &self.timings).field("serve_only", &self.serve_only).finish_non_exhaustive()
    }
}

impl Lifetime {
    /// A lifetime on the system's clock with the usual [`Timings`]. `busy` says a job or an update's install runs;
    /// `ends_browser` asks the browser to end where it stays open without a window (pass [`system_ends_browser`]).
    #[must_use]
    pub fn new(serve_only: bool, busy: Option<Busy>, ends_browser: Option<EndsBrowser>) -> Self {
        Self {
            clock: Arc::new(Instant::now),
            started: Instant::now(),
            timings: Timings::default(),
            busy,
            ends_browser,
            serve_only,
            recovery: AtomicBool::new(false),
            state: Mutex::default(),
        }
    }

    /// The same on another clock; it starts at the clock's present.
    #[must_use]
    pub fn with_clock(mut self, clock: Clock) -> Self {
        self.started = clock();
        self.clock = clock;
        self
    }

    /// The same with other timings.
    #[must_use]
    pub fn with_timings(mut self, timings: Timings) -> Self {
        self.timings = timings;
        self
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        // A panic under the lock leaves plain data behind: still usable
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Makes `browser` the one the launcher lives with (`None`: none, so the pages' calls decide).
    pub fn watch(&self, browser: Option<Browser>) {
        self.lock().browser = browser;
    }

    /// Turns opening the window again after a crash or a hang on or off: on while the launcher has a Chromium window it
    /// can close and open again.
    pub fn set_recovery(&self, on: bool) {
        self.recovery.store(on, Ordering::SeqCst);
    }

    /// Whether a crash or a hang opens the window again.
    #[must_use]
    pub fn recovery(&self) -> bool {
        self.recovery.load(Ordering::SeqCst)
    }

    /// Starts again with `browser` (`None`: none for now) and nothing remembered of the window before: its pages, a
    /// close, a browser asked to end. The window's supervisor calls it with `None` before it closes a window itself, so
    /// that close isn't the player quitting, and with the new browser once it has opened one. The pages' timeout
    /// counts from now.
    pub fn replace_browser(&self, browser: Option<Browser>) {
        let now = (self.clock)();
        let mut st = self.lock();
        st.browser = browser;
        st.browser_gone = None;
        st.pages.clear();
        st.last_beat = Some(now);
        st.closed_at = None;
        st.said_closing = false;
        st.asked_end = None;
        st.hang_told = false;
        st.waiting = false;
        st.reason = None;
    }

    /// The browser the launcher lives with (`None`: none), for `main` to close before the data folder moves.
    #[must_use]
    pub fn watched(&self) -> Option<Browser> {
        self.lock().browser.clone()
    }

    /// The watched browser's process number (0 when none), for a launcher that takes over after an update.
    #[must_use]
    pub fn browser_pid(&self) -> u32 {
        self.lock().browser.as_ref().map_or(0, Browser::pid)
    }

    /// How many pages of the game are remembered as open.
    #[must_use]
    pub fn open_pages(&self) -> usize {
        self.lock().pages.len()
    }

    /// Whether that page is remembered as open.
    #[must_use]
    pub fn has_page(&self, page: &str) -> bool {
        self.lock().pages.contains_key(page)
    }

    /// Why it quits, once [`Lifetime::run`] decided (`None` before).
    #[must_use]
    pub fn reason(&self) -> Option<String> {
        self.lock().reason.clone()
    }

    /// Records a page's call; `closing` says the page is going (it closed or reloads). A page id that isn't one
    /// ([`valid_page_id`]) is refused and changes nothing: `false`.
    pub fn beat(&self, page: &str, closing: bool) -> bool {
        self.beat_seen(page, closing, None)
    }

    /// [`Lifetime::beat`] from a page that says whether it is hidden (`Some`), which is then watched for a hang while
    /// visible.
    pub fn beat_seen(&self, page: &str, closing: bool, hidden: Option<bool>) -> bool {
        if !valid_page_id(page) {
            return false;
        }
        let now = (self.clock)();
        let mut st = self.lock();
        if closing {
            if st.pages.remove(page).is_some() && st.pages.is_empty() {
                st.closed_at = Some(now);
                st.said_closing = true;
                println!("The game's last page closed");
            }
            return true;
        }
        if st.pages.is_empty() {
            println!("The game's page is open");
        }
        if !st.pages.contains_key(page) && st.pages.len() >= MAX_PAGES {
            // The one not heard from for longest makes room (the first such id, so the choice is always the same)
            let oldest = st.pages.iter().min_by(|a, b| a.1.last.cmp(&b.1.last).then_with(|| a.0.cmp(b.0))).map(|(id, _)| id.clone());
            if let Some(id) = oldest {
                st.pages.remove(&id);
            }
        }
        st.pages.insert(page.to_owned(), Page { last: now, hidden: hidden == Some(true), watched: hidden.is_some() });
        st.last_beat = Some(now);
        st.closed_at = None;
        st.said_closing = false;
        true
    }

    /// One look at where things are: whether to ask the browser to end, and why to quit. [`Lifetime::run`] calls it
    /// every tick; it doesn't call `busy` or `ends_browser` itself.
    pub fn step(&self) -> Step {
        if self.serve_only {
            return Step::default();
        }
        let now = (self.clock)();
        let t = self.timings;
        let recovery = self.recovery();
        let mut st = self.lock();
        // Back from a sleep: what the pages last said counts as just heard
        if st.last_step.is_some_and(|prev| now.saturating_duration_since(prev) > t.tick * SLEPT_TICKS) {
            for p in st.pages.values_mut() {
                p.last = now;
            }
        }
        st.last_step = Some(now);
        let had_pages = !st.pages.is_empty();
        st.pages.retain(|_, p| now.saturating_duration_since(p.last) < t.beat_timeout);
        if had_pages && st.pages.is_empty() && st.closed_at.is_none() {
            st.closed_at = Some(now);
        }
        if let Some(b) = st.browser.clone() {
            if let Some(exit) = b.exit() {
                st.browser = None;
                st.browser_gone = Some(now);
                if let Exit::Abnormal(how) = exit {
                    // A page that said it closed, or a browser asked to end, was a close however the browser ended
                    if recovery && !st.said_closing && st.asked_end.is_none() {
                        return Step { recover: Some(Recover::Crashed(how)), ..Step::default() };
                    }
                }
                return Step { quit: Some(QUIT_WINDOW_CLOSED.to_owned()), ..Step::default() };
            }
            if let Some(asked) = st.asked_end {
                if now.saturating_duration_since(asked) >= t.end_grace {
                    return Step { quit: Some(QUIT_BROWSER_WONT_END.to_owned()), ..Step::default() };
                }
                return Step::default();
            }
            if recovery && !st.hang_told {
                let heard = st.pages.values().filter(|p| p.watched && !p.hidden).map(|p| p.last).max();
                if heard.is_some_and(|last| now.saturating_duration_since(last) >= t.hang_timeout) {
                    st.hang_told = true;
                    return Step { recover: Some(Recover::Hung), ..Step::default() };
                }
            }
            if self.ends_browser.is_some()
                && st.pages.is_empty()
                && st.closed_at.is_some_and(|c| now.saturating_duration_since(c) >= t.close_grace)
            {
                st.asked_end = Some(now);
                return Step { end_pid: Some(b.pid()), ..Step::default() };
            }
            return Step::default();
        }
        if let Some(gone) = st.browser_gone {
            // No page has called since the browser ended
            if st.last_beat.is_none_or(|last| last <= gone) {
                return Step { quit: Some(QUIT_WINDOW_CLOSED.to_owned()), ..Step::default() };
            }
        }
        let last = st.last_beat.filter(|b| *b > self.started).unwrap_or(self.started);
        if now.saturating_duration_since(last) >= t.beat_timeout {
            return Step { quit: Some(quit_no_page(t.beat_timeout)), ..Step::default() };
        }
        Step::default()
    }

    /// Looks every tick until it is time to quit, and returns why. It asks a browser left without its window to end
    /// (macOS), and while a job or an update's install runs it waits for it to end. Dropping the future stops it, as
    /// Go's context does. A recovery ([`Lifetime::next_event`]) is passed over: the next look quits.
    pub async fn run(&self) -> String {
        loop {
            if let LifeEvent::Quit(why) = self.next_event().await {
                return why;
            }
        }
    }

    /// As [`Lifetime::run`], but also returns when the window should be opened again ([`LifeEvent::Recover`]).
    pub async fn next_event(&self) -> LifeEvent {
        loop {
            tokio::time::sleep(self.timings.tick).await;
            let step = self.step();
            if let (Some(pid), Some(ends)) = (step.end_pid, self.ends_browser.as_ref()) {
                println!("The game's window was closed: asking the browser to end");
                if let Err(e) = ends(pid) {
                    println!("Couldn't ask the browser to end ({e})");
                }
            }
            if let Some(r) = step.recover {
                return LifeEvent::Recover(r);
            }
            let Some(quit) = step.quit else { continue };
            if self.busy.as_ref().is_some_and(|busy| busy()) {
                let first = !std::mem::replace(&mut self.lock().waiting, true);
                if first {
                    println!("{quit}: quitting once the conversion, download or update running ends");
                }
                continue;
            }
            self.lock().reason = Some(quit.clone());
            return LifeEvent::Quit(quit);
        }
    }
}

/// What asks the game's browser to end on this system: on macOS, where a browser stays open with no window, `SIGTERM`
/// as when it is quit from its menu; `None` elsewhere, where the browser ends with its last window.
#[must_use]
pub fn system_ends_browser() -> Option<EndsBrowser> {
    if cfg!(target_os = "macos") { Some(Box::new(crate::datafolder::ask_browser_to_end)) } else { None }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_ids() {
        for ok in ["page-one-id", "abcdefgh", &"a".repeat(64), "A_b-9_Z-0"] {
            assert!(valid_page_id(ok), "{ok}");
        }
        for bad in ["", "x", "abcdefg", &"a".repeat(65), "<script>", "page-abc-123\n", "page abc 123", "pagé-abc-123", "page.abc.123"] {
            assert!(!valid_page_id(bad), "{bad:?}");
        }
    }

    #[test]
    fn durations_print_as_go_does() {
        assert_eq!(go_duration(BEAT_TIMEOUT), "2m0s");
        assert_eq!(go_duration(Duration::from_secs(15)), "15s");
        assert_eq!(go_duration(Duration::from_secs(3600)), "1h0m0s");
        assert_eq!(go_duration(Duration::from_millis(250)), "250ms");
        assert_eq!(go_duration(Duration::from_millis(1500)), "1.5s");
    }

    /// The reasons and the timings are the Go launcher's, word for word.
    #[test]
    fn texts_are_the_go_launchers() {
        let go = include_str!("../../../launcher/lifetime.go");
        for s in [
            QUIT_WINDOW_CLOSED,
            QUIT_BROWSER_WONT_END,
            "no page of the game has called for %s",
            "quitting once the conversion, download or update running ends",
            "The game's last page closed",
            "The game's page is open",
            "The game's window was closed: asking the browser to end",
            "Couldn't ask the browser to end (%v)",
            "beatTimeout = 2 * time.Minute",
            "closeGrace = 15 * time.Second",
            "endGrace = 15 * time.Second",
            "maxPages = 64",
            "`^[A-Za-z0-9_-]{8,64}$`",
        ] {
            assert!(go.contains(s), "{s}");
        }
    }

    #[test]
    fn alive_body() {
        let b: AliveBody = serde_json::from_str(r#"{"page":"page-abc-123"}"#).unwrap();
        assert_eq!(b, AliveBody { page: "page-abc-123".into(), closing: false, hidden: None });
        let b: AliveBody = serde_json::from_str(r#"{"page":"page-abc-123","hidden":true}"#).unwrap();
        assert_eq!(b.hidden, Some(true));
        let b: AliveBody = serde_json::from_str(r#"{"page":"page-abc-123","closing":true}"#).unwrap();
        assert!(b.closing);
        assert!(serde_json::from_str::<AliveBody>(r#"{"page":"page-xyz-789","pid":1}"#).is_err());
        assert!(serde_json::from_str::<AliveBody>("page=page-xyz-789").is_err());
    }

    #[test]
    fn watch_pid_of_none() {
        assert!(watch_pid(0).is_none());
        let me = watch_pid(std::process::id()).expect("this process runs");
        assert_eq!(me.pid(), std::process::id());
        assert!(!me.has_exited());
    }
}
