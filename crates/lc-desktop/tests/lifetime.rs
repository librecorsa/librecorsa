//! How long the launcher runs (`launcher/lifetime_test.go`) on a clock the test moves, the alive call's page ids, and
//! the folder dialog and file manager commands (`launcher/folderpicker_other_test.go`, `openFolderCommand`) chosen for
//! each system without opening anything.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use lc_desktop::folderpicker::{folder_dialog_command, folder_dialog_prompt, open_folder_command};
use lc_desktop::lifetime::{
    BEAT_TIMEOUT, Browser, CLOSE_GRACE, Clock, END_GRACE, Exit, Lifetime, MAX_PAGES, QUIT_BROWSER_WONT_END, QUIT_WINDOW_CLOSED, Recover, Step,
    Timings, valid_page_id,
};

/// A clock the test moves.
#[derive(Clone)]
struct TestClock(Arc<Mutex<Instant>>);

impl TestClock {
    fn new() -> Self {
        Self(Arc::new(Mutex::new(Instant::now())))
    }
    fn advance(&self, d: Duration) {
        *self.0.lock().unwrap() += d;
    }
    fn clock(&self) -> Clock {
        let t = Arc::clone(&self.0);
        Arc::new(move || *t.lock().unwrap())
    }
}

/// A lifetime on a clock the test moves.
fn clock_lifetime(serve_only: bool, busy: Option<Arc<AtomicBool>>, ends_browser: bool) -> (Lifetime, TestClock) {
    let clock = TestClock::new();
    let busy = busy.map(|b| Box::new(move || b.load(Ordering::SeqCst)) as Box<dyn Fn() -> bool + Send + Sync>);
    let ends = ends_browser.then(|| Box::new(|_: u32| Ok(())) as Box<dyn Fn(u32) -> std::io::Result<()> + Send + Sync>);
    (Lifetime::new(serve_only, busy, ends).with_clock(clock.clock()), clock)
}

/// A browser that ends when the test says.
fn fake_browser(pid: u32) -> (Browser, Arc<AtomicBool>) {
    let ended = Arc::new(AtomicBool::new(false));
    (Browser::with_flag(pid, Arc::clone(&ended)), ended)
}

#[test]
fn quits_with_the_browser() {
    let (l, now) = clock_lifetime(false, None, false);
    let (b, exit) = fake_browser(42);
    l.watch(Some(b));
    assert!(l.beat("page-one-id", false));
    now.advance(Duration::from_secs(600));
    assert_eq!(l.step().quit, None, "quit with the browser open");
    assert_eq!(l.browser_pid(), 42);
    exit.store(true, Ordering::SeqCst);
    assert_eq!(l.step().quit.as_deref(), Some(QUIT_WINDOW_CLOSED), "didn't quit when the browser ended");
    // Still: the window doesn't come back by itself
    assert!(l.step().quit.is_some(), "changed its mind");
    assert_eq!(l.browser_pid(), 0);
}

#[test]
fn after_the_browser_a_window_opened_again_keeps_it() {
    let (l, now) = clock_lifetime(false, None, false);
    let (b, exit) = fake_browser(42);
    l.watch(Some(b));
    exit.store(true, Ordering::SeqCst);
    let _ = l.step();
    // A window opened again (a second start, while this one waited for a job): its page calls
    now.advance(Duration::from_secs(1));
    l.beat("page-two-id", false);
    now.advance(Duration::from_secs(60));
    assert_eq!(l.step().quit, None, "quit with a page calling");
    now.advance(BEAT_TIMEOUT);
    assert!(l.step().quit.is_some(), "didn't quit once the page stopped calling");
}

#[test]
fn without_a_browser_follows_the_pages_calls() {
    let (l, now) = clock_lifetime(false, None, false);
    l.watch(None);
    // The page takes a while to open
    now.advance(Duration::from_secs(90));
    assert_eq!(l.step().quit, None, "quit before a page could call");
    for _ in 0..10 {
        l.beat("page-one-id", false);
        now.advance(Duration::from_secs(30));
        assert_eq!(l.step().quit, None, "quit with a page calling");
    }
    // A page closing doesn't end it at once (it may come back from the browser's back button)
    l.beat("page-one-id", true);
    assert_eq!(l.step().quit, None, "quit at a page's close");
    now.advance(BEAT_TIMEOUT);
    assert_eq!(l.step().quit.as_deref(), Some("no page of the game has called for 2m0s"));
}

#[tokio::test]
async fn waits_for_a_job() {
    let busy = Arc::new(AtomicBool::new(true));
    let (l, _) = clock_lifetime(false, Some(Arc::clone(&busy)), false);
    let l = Arc::new(l.with_timings(Timings { tick: Duration::from_millis(10), ..Timings::default() }));
    let (b, exit) = fake_browser(42);
    l.watch(Some(b));
    exit.store(true, Ordering::SeqCst);
    let run = tokio::spawn({
        let l = Arc::clone(&l);
        async move { l.run().await }
    });
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(!run.is_finished(), "quit under a running job");
    assert_eq!(l.reason(), None);
    busy.store(false, Ordering::SeqCst);
    let reason = tokio::time::timeout(Duration::from_secs(3), run).await.expect("didn't quit once the job ended").unwrap();
    assert_eq!(reason, QUIT_WINDOW_CLOSED);
    assert_eq!(l.reason().as_deref(), Some(QUIT_WINDOW_CLOSED));
}

#[tokio::test]
async fn run_asks_the_browser_to_end_once() {
    let asked = Arc::new(Mutex::new(Vec::new()));
    let clock = TestClock::new();
    let ends = {
        let asked = Arc::clone(&asked);
        Box::new(move |pid: u32| {
            asked.lock().unwrap().push(pid);
            Ok(())
        }) as Box<dyn Fn(u32) -> std::io::Result<()> + Send + Sync>
    };
    let l = Arc::new(
        Lifetime::new(false, None, Some(ends))
            .with_clock(clock.clock())
            .with_timings(Timings { tick: Duration::from_millis(5), ..Timings::default() }),
    );
    let (b, _exit) = fake_browser(7);
    l.watch(Some(b));
    l.beat("page-one-id", false);
    l.beat("page-one-id", true);
    clock.advance(CLOSE_GRACE);
    let run = tokio::spawn({
        let l = Arc::clone(&l);
        async move { l.run().await }
    });
    let until = Instant::now() + Duration::from_secs(3);
    while asked.lock().unwrap().is_empty() && Instant::now() < until {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(*asked.lock().unwrap(), vec![7]);
    clock.advance(END_GRACE);
    let reason = tokio::time::timeout(Duration::from_secs(3), run).await.expect("didn't go").unwrap();
    assert_eq!(reason, QUIT_BROWSER_WONT_END);
    assert_eq!(*asked.lock().unwrap(), vec![7], "asked twice");
}

#[test]
fn ends_a_browser_that_stays_without_its_window() {
    let (l, now) = clock_lifetime(false, None, true);
    let (b, exit) = fake_browser(42);
    l.watch(Some(b));
    l.beat("page-one-id", false);
    // A reload: the page says it goes, and the new one calls at once
    l.beat("page-one-id", true);
    now.advance(Duration::from_secs(2));
    l.beat("page-two-id", false);
    now.advance(Duration::from_secs(60));
    let s = l.step();
    assert!(s.end_pid.is_none() && s.quit.is_none(), "a reload ended it: {s:?}");
    // The window closes: the last page says so, and none calls
    l.beat("page-two-id", true);
    now.advance(CLOSE_GRACE - Duration::from_secs(1));
    assert_eq!(l.step().end_pid, None, "asked the browser to end before the grace");
    now.advance(Duration::from_secs(2));
    assert_eq!(l.step().end_pid, Some(42), "didn't ask the browser to end");
    assert_eq!(l.step().end_pid, None, "asked twice");
    exit.store(true, Ordering::SeqCst);
    assert!(l.step().quit.is_some(), "didn't quit when the browser ended");
}

#[test]
fn goes_when_the_browser_wont_end() {
    let (l, now) = clock_lifetime(false, None, true);
    let (b, _exit) = fake_browser(42);
    l.watch(Some(b));
    l.beat("page-one-id", false);
    l.beat("page-one-id", true);
    now.advance(CLOSE_GRACE);
    let _ = l.step();
    now.advance(END_GRACE);
    assert_eq!(l.step().quit.as_deref(), Some(QUIT_BROWSER_WONT_END), "waits for ever on a browser that won't end");
}

#[test]
fn without_a_window_to_end_waits_for_the_browser() {
    // Windows and Linux: the browser ends with its window; a closed page alone ends nothing
    let (l, now) = clock_lifetime(false, None, false);
    let (b, _exit) = fake_browser(42);
    l.watch(Some(b));
    l.beat("page-one-id", false);
    l.beat("page-one-id", true);
    now.advance(Duration::from_secs(3600));
    let s = l.step();
    assert!(s.end_pid.is_none() && s.quit.is_none(), "{s:?}");
}

#[test]
fn serve_only_never_quits() {
    let (l, now) = clock_lifetime(true, None, true);
    now.advance(Duration::from_secs(24 * 3600));
    let s = l.step();
    assert!(s.end_pid.is_none() && s.quit.is_none(), "{s:?}");
}

#[test]
fn remembers_few_pages() {
    let (l, now) = clock_lifetime(false, None, false);
    for i in 0..MAX_PAGES * 3 {
        now.advance(Duration::from_millis(1));
        assert!(l.beat(&format!("page-{i:04}-id"), false));
    }
    assert_eq!(l.open_pages(), MAX_PAGES);
    // The ones not heard from for longest made room
    assert!(!l.has_page("page-0000-id") && l.has_page(&format!("page-{:04}-id", MAX_PAGES * 3 - 1)));
}

#[test]
fn closing_beats() {
    // As the alive call's test: two pages, one closes, a closing beat for an unknown page changes nothing
    let (l, _) = clock_lifetime(false, None, false);
    assert!(l.beat("page-abc-123", false) && l.beat("page-def-456", false));
    assert_eq!(l.open_pages(), 2);
    assert!(l.beat("page-abc-123", true));
    assert!(!l.has_page("page-abc-123") && l.open_pages() == 1);
    assert!(l.beat("page-zzz-999", true));
    assert_eq!(l.open_pages(), 1);
}

#[test]
fn a_page_id_refused() {
    let (l, now) = clock_lifetime(false, None, false);
    l.beat("page-abc-123", false);
    for bad in ["<script>", "x", "", "page-abc-123\n", "1234567", &"a".repeat(65)] {
        assert!(!valid_page_id(bad), "{bad:?}");
        assert!(!l.beat(bad, false), "{bad:?}");
    }
    assert!(valid_page_id("12345678") && valid_page_id(&"a".repeat(64)));
    assert_eq!(l.open_pages(), 1, "a refused call counted");
    // A refused call doesn't keep the launcher either
    now.advance(BEAT_TIMEOUT - Duration::from_secs(1));
    l.beat("<script>", false);
    now.advance(Duration::from_secs(1));
    assert!(l.step().quit.is_some());
}

fn none(_: &str) -> Option<PathBuf> {
    None
}

fn only(want: &'static str) -> impl Fn(&str) -> Option<PathBuf> {
    move |name| (name == want).then(|| PathBuf::from(format!("/usr/bin/{name}")))
}

#[test]
fn folder_dialog_command_per_system() {
    let start = r#"/home/p/it's "here""#;
    let prompt = folder_dialog_prompt();
    assert_eq!(prompt, "Choose where LibreCorsa keeps its data");
    for os in ["macos", "darwin"] {
        let (name, args) = folder_dialog_command(os, start, &none).expect("macOS has one");
        // The prompt and the folder are arguments of their own, after the script
        assert_eq!(name, PathBuf::from("/usr/bin/osascript"));
        assert_eq!(&args[args.len() - 3..], ["--", prompt, start]);
        assert!(args[..args.len() - 3].iter().all(|a| a != start && a != prompt), "the folder is in the script");
        assert!(args[..args.len() - 3].chunks(2).all(|p| p[0] == "-e"));
        assert_eq!(args[1], "on run argv");
    }
    let (name, args) = folder_dialog_command("linux", start, &only("zenity")).unwrap();
    assert_eq!(name, PathBuf::from("/usr/bin/zenity"));
    assert_eq!(args, ["--file-selection", "--directory", &format!("--title={prompt}"), &format!("--filename={start}/")]);
    // One trailing slash is not doubled, and no folder gives no --filename
    let (_, args) = folder_dialog_command("linux", "/home/p/", &only("zenity")).unwrap();
    assert_eq!(args.last().unwrap(), "--filename=/home/p/");
    let (_, args) = folder_dialog_command("linux", "", &only("zenity")).unwrap();
    assert!(!args.iter().any(|a| a.starts_with("--filename")));
    // zenity first when both are there
    let both = |n: &str| (n == "zenity" || n == "kdialog").then(|| PathBuf::from(format!("/usr/bin/{n}")));
    assert_eq!(folder_dialog_command("freebsd", start, &both).unwrap().0, PathBuf::from("/usr/bin/zenity"));
    let (name, args) = folder_dialog_command("linux", start, &only("kdialog")).unwrap();
    assert_eq!(name, PathBuf::from("/usr/bin/kdialog"));
    assert_eq!(args, ["--title", prompt, "--getexistingdirectory", start]);
    let (_, args) = folder_dialog_command("linux", "", &only("kdialog")).unwrap();
    assert_eq!(args.last().unwrap(), "");
    assert!(folder_dialog_command("linux", start, &none).is_none());
    // Windows: no dialog without unsafe calls, whatever is on the path
    assert!(folder_dialog_command("windows", start, &both).is_none());
}

#[test]
fn open_folder_command_per_system() {
    let dir = r#"/home/p/it's "here""#;
    let no_env = |_: &str| None;
    assert_eq!(open_folder_command("macos", dir, &no_env, &none), Ok((PathBuf::from("/usr/bin/open"), vec![dir.to_owned()])));
    assert_eq!(open_folder_command("darwin", dir, &no_env, &none).unwrap().0, PathBuf::from("/usr/bin/open"));
    let root = |want: &'static str| move |k: &str| (k == "SystemRoot").then(|| want.to_owned());
    let win_dir = r"D:\Games\LibreCorsa";
    assert_eq!(
        open_folder_command("windows", win_dir, &root(r"D:\Win"), &none),
        Ok((PathBuf::from(r"D:\Win\explorer.exe"), vec![win_dir.to_owned()]))
    );
    assert_eq!(open_folder_command("windows", win_dir, &root(r"D:\Win\"), &none).unwrap().0, PathBuf::from(r"D:\Win\explorer.exe"));
    assert_eq!(open_folder_command("windows", win_dir, &no_env, &none).unwrap().0, PathBuf::from(r"C:\Windows\explorer.exe"));
    assert_eq!(open_folder_command("windows", win_dir, &root(""), &none).unwrap().0, PathBuf::from(r"C:\Windows\explorer.exe"));
    assert_eq!(
        open_folder_command("linux", dir, &no_env, &only("xdg-open")),
        Ok((PathBuf::from("/usr/bin/xdg-open"), vec![dir.to_owned()]))
    );
    assert_eq!(open_folder_command("linux", dir, &no_env, &none), Err(format!("no xdg-open to open {dir} with")));
}

/// A browser whose end, and how, the test says.
fn exiting_browser(pid: u32) -> (Browser, Arc<Mutex<Option<Exit>>>) {
    let exit: Arc<Mutex<Option<Exit>>> = Arc::default();
    let e = Arc::clone(&exit);
    (Browser::with_exit(pid, move || e.lock().unwrap().clone()), exit)
}

/// Steps once a second for `secs` seconds, returning the first recovery.
fn step_for(l: &Lifetime, now: &TestClock, secs: u64) -> Option<Recover> {
    for _ in 0..secs {
        now.advance(Duration::from_secs(1));
        if let Some(r) = l.step().recover {
            return Some(r);
        }
    }
    None
}

#[test]
fn a_crash_with_a_page_open_is_handed_on_not_quit() {
    let (l, _now) = clock_lifetime(false, None, false);
    l.set_recovery(true);
    let (b, exit) = exiting_browser(7);
    l.watch(Some(b));
    l.beat_seen("page-one-id", false, Some(false));
    *exit.lock().unwrap() = Some(Exit::Abnormal("signal: 11 (SIGSEGV)".into()));
    let s = l.step();
    assert_eq!((s.recover, s.quit), (Some(Recover::Crashed("signal: 11 (SIGSEGV)".into())), None));
}

#[test]
fn one_page_closing_while_another_is_open_doesnt_hide_a_crash() {
    // A second tab gone: the window still has a page, so its crash is still a crash
    let (l, _now) = clock_lifetime(false, None, false);
    l.set_recovery(true);
    let (b, exit) = exiting_browser(7);
    l.watch(Some(b));
    l.beat_seen("page-one-id", false, Some(false));
    l.beat_seen("page-two-id", false, Some(false));
    l.beat_seen("page-one-id", true, Some(false));
    *exit.lock().unwrap() = Some(Exit::Abnormal("signal: 9 (SIGKILL)".into()));
    assert_eq!(l.step().recover, Some(Recover::Crashed("signal: 9 (SIGKILL)".into())));
    // A reload: the page went, the new one called, then the crash
    let (l, _now) = clock_lifetime(false, None, false);
    l.set_recovery(true);
    let (b, exit) = exiting_browser(8);
    l.watch(Some(b));
    l.beat_seen("page-one-id", false, Some(false));
    l.beat_seen("page-one-id", true, Some(false));
    l.beat_seen("page-new-id", false, Some(false));
    *exit.lock().unwrap() = Some(Exit::Abnormal("exit status: 1".into()));
    assert_eq!(l.step().recover, Some(Recover::Crashed("exit status: 1".into())));
}

#[test]
fn a_close_is_never_a_crash() {
    // The page said it closed, then the browser ended abnormally
    let (l, _now) = clock_lifetime(false, None, false);
    l.set_recovery(true);
    let (b, exit) = exiting_browser(7);
    l.watch(Some(b));
    l.beat_seen("page-one-id", false, Some(false));
    l.beat_seen("page-one-id", true, Some(false));
    *exit.lock().unwrap() = Some(Exit::Abnormal("exit status: 1".into()));
    assert_eq!(l.step().quit.as_deref(), Some(QUIT_WINDOW_CLOSED));
    // A clean end, with a page open (a hung window the player closed)
    let (l, _now) = clock_lifetime(false, None, false);
    l.set_recovery(true);
    let (b, exit) = exiting_browser(8);
    l.watch(Some(b));
    l.beat_seen("page-one-id", false, Some(false));
    *exit.lock().unwrap() = Some(Exit::Clean);
    let s = l.step();
    assert_eq!((s.quit.as_deref(), s.recover), (Some(QUIT_WINDOW_CLOSED), None));
    // Recovery off (no window of its own): a crash quits, as before
    let (l, _now) = clock_lifetime(false, None, false);
    let (b, exit) = exiting_browser(9);
    l.watch(Some(b));
    l.beat_seen("page-one-id", false, Some(false));
    *exit.lock().unwrap() = Some(Exit::Abnormal("exit status: 1".into()));
    assert_eq!(l.step().quit.as_deref(), Some(QUIT_WINDOW_CLOSED));
}

#[test]
fn a_browser_asked_to_end_is_a_close_however_it_ends() {
    let (l, now) = clock_lifetime(false, None, true);
    l.set_recovery(true);
    let (b, exit) = exiting_browser(7);
    l.watch(Some(b));
    l.beat_seen("page-one-id", false, Some(false));
    // The page went quiet without saying so (pruned), then the launcher asked the browser to end
    now.advance(BEAT_TIMEOUT);
    assert_eq!(l.step().end_pid, None);
    now.advance(CLOSE_GRACE);
    // (Steps this far apart count as a sleep, which changes nothing here: no page is left)
    let mut asked = false;
    for _ in 0..40 {
        now.advance(Duration::from_secs(1));
        asked |= l.step().end_pid.is_some();
    }
    assert!(asked, "never asked the browser to end");
    *exit.lock().unwrap() = Some(Exit::Abnormal("signal: 15 (SIGTERM)".into()));
    assert_eq!(l.step().quit.as_deref(), Some(QUIT_WINDOW_CLOSED));
}

#[test]
fn a_quiet_visible_page_is_hung_once() {
    let (l, now) = clock_lifetime(false, None, false);
    l.set_recovery(true);
    let (b, _exit) = exiting_browser(7);
    l.watch(Some(b));
    l.beat_seen("page-one-id", false, Some(false));
    assert_eq!(step_for(&l, &now, 44), None);
    assert_eq!(step_for(&l, &now, 2), Some(Recover::Hung));
    assert_eq!(step_for(&l, &now, 30), None, "told twice");
    // Opened again: watched afresh
    let (b, _exit) = exiting_browser(8);
    l.replace_browser(Some(b));
    l.beat_seen("page-two-id", false, Some(false));
    assert_eq!(step_for(&l, &now, 46), Some(Recover::Hung));
}

#[test]
fn hidden_pages_and_pages_that_dont_say_are_never_hung() {
    let (l, now) = clock_lifetime(false, None, false);
    l.set_recovery(true);
    let (b, _exit) = exiting_browser(7);
    l.watch(Some(b));
    // A page of an older build (no hidden field) and a minimised one
    l.beat("page-old-build", false);
    l.beat_seen("page-minimised", false, Some(true));
    assert_eq!(step_for(&l, &now, 100), None);
    // Recovery off: nothing is watched
    let (l, now) = clock_lifetime(false, None, false);
    let (b, _exit) = exiting_browser(7);
    l.watch(Some(b));
    l.beat_seen("page-one-id", false, Some(false));
    assert_eq!(step_for(&l, &now, 100), None);
}

#[test]
fn after_a_sleep_the_pages_count_as_just_heard() {
    let (l, now) = clock_lifetime(false, None, false);
    l.set_recovery(true);
    let (b, _exit) = exiting_browser(7);
    l.watch(Some(b));
    l.beat_seen("page-one-id", false, Some(false));
    assert_eq!(step_for(&l, &now, 10), None);
    // The computer sleeps for 10 minutes; the first look after it isn't a hang
    now.advance(Duration::from_secs(600));
    assert_eq!(l.step().recover, None);
    assert_eq!(step_for(&l, &now, 40), None);
    assert_eq!(step_for(&l, &now, 10), Some(Recover::Hung));
}

#[test]
fn replacing_the_browser_forgets_the_window_before() {
    let (l, now) = clock_lifetime(false, None, true);
    l.set_recovery(true);
    let (b, exit) = exiting_browser(7);
    l.watch(Some(b));
    l.beat_seen("page-one-id", false, Some(false));
    l.beat_seen("page-one-id", true, Some(false));
    // The launcher closes the window itself to open it again: not the player quitting
    l.replace_browser(None);
    *exit.lock().unwrap() = Some(Exit::Clean);
    for _ in 0..20 {
        now.advance(Duration::from_secs(1));
        let s = l.step();
        assert_eq!((s.quit, s.end_pid), (None, None));
    }
    let (b, _exit) = exiting_browser(8);
    l.replace_browser(Some(b));
    assert_eq!(l.browser_pid(), 8);
    assert_eq!(l.open_pages(), 0);
    for _ in 0..20 {
        now.advance(Duration::from_secs(1));
        assert_eq!(l.step(), Step::default());
    }
}
