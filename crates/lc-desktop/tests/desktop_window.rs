//! The game's window over real HTTP, as the page calls it: `GET`/`POST /__launcher/window` and `POST /__launcher/quit`
//! behind the API's guard (session cookie, header, `Sec-Fetch-Site`, Origin), the identity's `features`, and the
//! window's supervisor opening a window again after a crash, a hang or "Restart window" (with stand-in browsers).

mod common;

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use common::{Answer, TempDir, game, raw};
use lc_desktop::api::{AppApi, LauncherApi};
use lc_desktop::jobs::Jobs;
use lc_desktop::server::Services;
use lc_desktop::session::Session;
use lc_desktop::toolchain::Toolchain;
use lc_desktop::window::{WindowAction, WindowControl, read_prefs};
use tokio::sync::mpsc;

struct Launcher {
    port: u16,
    cookie: String,
    window: Arc<WindowControl>,
    actions: mpsc::UnboundedReceiver<WindowAction>,
    busy: Arc<AtomicBool>,
    cfg: TempDir,
    _run: common::Running,
    _game: common::Game,
}

async fn launcher() -> Launcher {
    let g = game();
    let cfg = TempDir::new("window-cfg");
    let (control, actions, note) = WindowControl::new(&cfg.0, "linux", lc_desktop::window::Overrides::default(), Box::new(|| serde_json::json!({"version": "dev", "full2khz": true})));
    assert!(note.is_none());
    let window = Arc::new(control);
    let busy = Arc::new(AtomicBool::new(false));
    let tc = Arc::new(Toolchain::for_this_computer(g.root.0.join("toolchain")).unwrap());
    let session_slot: Arc<Mutex<Option<Arc<Session>>>> = Arc::default();
    let (slot, w, b) = (Arc::clone(&session_slot), Arc::clone(&window), Arc::clone(&busy));
    let (imp, mods) = (g.root.0.join("import"), g.mods.clone());
    let run = common::start_with_services(&g, false, move |port| {
        let session = Arc::new(Session::new(port));
        *slot.lock().unwrap() = Some(Arc::clone(&session));
        let jobs = Arc::new(Jobs::new(imp.clone(), mods.clone(), None, tc));
        let mut app = AppApi::new(BTreeMap::new());
        app.window = Some(w);
        app.busy = Some(Arc::new(move || b.load(Ordering::SeqCst)));
        let api = Arc::new(LauncherApi::new(Arc::clone(&session), imp, jobs, Some(app)));
        Services { session: Some(session), api: Some(api), ..Services::default() }
    })
    .await;
    let port = run.port;
    let session = session_slot.lock().unwrap().clone().unwrap();
    let url = session.open_url(&format!("http://127.0.0.1:{port}"));
    let path = url.split_once(&format!("{port}")).unwrap().1.to_owned();
    let opened = request(port, "GET", &path, &[], b"").await;
    let cookie = opened.header("set-cookie").expect("the session cookie").split(';').next().unwrap().to_owned();
    Launcher { port, cookie, window, actions, busy, cfg, _run: run, _game: g }
}

async fn request(port: u16, method: &str, path: &str, headers: &[(&str, &str)], body: &[u8]) -> Answer {
    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Length: {}\r\n", body.len());
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    req.push_str("\r\n");
    let mut bytes = req.into_bytes();
    bytes.extend_from_slice(body);
    raw(port, std::str::from_utf8(&bytes).unwrap()).await
}

impl Launcher {
    fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// A call as the game's page makes it
    async fn call(&self, method: &str, path: &str, body: &str) -> Answer {
        let origin = self.origin();
        let mut h = vec![("X-LibreCorsa-Launcher", "1"), ("Cookie", self.cookie.as_str()), ("Origin", origin.as_str()), ("Sec-Fetch-Site", "same-origin")];
        if !body.is_empty() {
            h.push(("Content-Type", "application/json"));
        }
        request(self.port, method, path, &h, body.as_bytes()).await
    }
}

fn json(a: &Answer) -> serde_json::Value {
    serde_json::from_slice(&a.body).unwrap_or_else(|e| panic!("{e}: {}", a.text()))
}

fn code(a: &Answer) -> String {
    json(a)["code"].as_str().unwrap_or_default().to_owned()
}

#[tokio::test]
async fn every_window_call_is_guarded() {
    let l = launcher().await;
    let origin = l.origin();
    let body = br#"{"mode":"fullscreen"}"#;
    for (method, path) in [("GET", "/__launcher/window"), ("POST", "/__launcher/window"), ("POST", "/__launcher/quit")] {
        let b: &[u8] = if method == "POST" { body } else { b"" };
        let json_ct = ("Content-Type", "application/json");
        // No session cookie
        let a = request(l.port, method, path, &[("X-LibreCorsa-Launcher", "1"), ("Origin", &origin), json_ct], b).await;
        assert_eq!((a.status, code(&a)), (403, "session".to_owned()), "{method} {path}");
        // No header, or the wrong value
        for h in [None, Some("0")] {
            let mut hs = vec![("Cookie", l.cookie.as_str()), ("Origin", origin.as_str()), json_ct];
            if let Some(v) = h {
                hs.push(("X-LibreCorsa-Launcher", v));
            }
            let a = request(l.port, method, path, &hs, b).await;
            assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()), "{method} {path} header {h:?}");
        }
        // Another site's fetch
        let a = request(l.port, method, path, &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie), ("Origin", &origin), ("Sec-Fetch-Site", "cross-site"), json_ct], b).await;
        assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()), "{method} {path} cross-site");
        if method == "POST" {
            // Another origin, or none
            for o in [Some("http://localhost:47826"), Some("http://evil.example"), None] {
                let mut hs = vec![("X-LibreCorsa-Launcher", "1"), ("Cookie", l.cookie.as_str()), json_ct];
                if let Some(o) = o {
                    hs.push(("Origin", o));
                }
                let a = request(l.port, method, path, &hs, b).await;
                assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()), "{method} {path} origin {o:?}");
            }
        }
    }
    // Nothing got through: no change saved, nothing asked of the supervisor
    assert_eq!(read_prefs(&l.cfg.0).0, lc_desktop::window::WindowPrefs::default());
    let mut actions = l.actions;
    assert!(actions.try_recv().is_err());
    // Methods each path doesn't take
    let a = request(l.port, "GET", "/__launcher/quit", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie)], b"").await;
    assert_eq!((a.status, a.header("allow")), (405, Some("POST")));
    let a = request(l.port, "PUT", "/__launcher/window", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie), ("Origin", &origin)], b"").await;
    assert_eq!((a.status, a.header("allow")), (405, Some("GET, POST")));
}

#[tokio::test]
async fn the_preferences_are_read_changed_and_kept() {
    let mut l = launcher().await;
    let a = l.call("GET", "/__launcher/window", "").await;
    assert_eq!(a.status, 200, "{}", a.text());
    assert_eq!(a.header("cache-control"), Some("no-store"));
    let v = json(&a);
    assert_eq!(v["prefs"], serde_json::json!({"mode": "windowed", "screen": null, "placement": null, "uncappedFps": false, "webgpu": false}));
    assert_eq!(v["modes"], serde_json::json!(["windowed", "maximized", "fullscreen"]));
    assert_eq!((v["window"].as_bool(), v["webgpuSwitch"].as_bool(), v["status"]["full2khz"].as_bool()), (Some(false), Some(true), Some(true)));

    let a = l.call("POST", "/__launcher/window", r#"{"mode":"maximized","screen":{"label":"Left","left":-1920,"top":0,"width":1920,"height":1040},"uncappedFps":true}"#).await;
    assert_eq!(a.status, 200, "{}", a.text());
    assert_eq!(json(&a)["restarting"], false);
    let kept = read_prefs(&l.cfg.0).0;
    assert_eq!((kept.mode, kept.uncapped_fps, kept.screen.map(|s| s.left)), (lc_desktop::window::WindowMode::Maximized, true, Some(-1920)));
    // The placement the page reports
    let a = l.call("POST", "/__launcher/window", r#"{"placement":{"left":-1800,"top":40,"width":1280,"height":720}}"#).await;
    assert_eq!(a.status, 200);
    assert_eq!(read_prefs(&l.cfg.0).0.placement.map(|p| p.width), Some(1280));
    // Bad bodies change nothing
    for bad in [r#"{"mode":"exclusive"}"#, r#"{"placement":{"left":0,"top":0,"width":10,"height":10}}"#, r#"{"other":1}"#, "[1]"] {
        let a = l.call("POST", "/__launcher/window", bad).await;
        assert_eq!((a.status, code(&a)), (400, "body".to_owned()), "{bad}");
    }
    assert_eq!(read_prefs(&l.cfg.0).0.mode, lc_desktop::window::WindowMode::Maximized);
    assert!(l.actions.try_recv().is_err());
}

#[tokio::test]
async fn restart_and_quit_go_to_the_supervisor() {
    let mut l = launcher().await;
    // No window of its own (the default browser): nothing to open again
    let a = l.call("POST", "/__launcher/window", r#"{"mode":"fullscreen","restart":true}"#).await;
    assert_eq!((a.status, code(&a)), (409, "no-window".to_owned()));
    assert!(l.actions.try_recv().is_err());
    l.window.set_managed(true);
    let a = l.call("POST", "/__launcher/window", r#"{"mode":"fullscreen","restart":true}"#).await;
    assert_eq!(a.status, 202, "{}", a.text());
    assert_eq!(json(&a)["restarting"], true);
    assert_eq!(l.actions.try_recv().ok(), Some(WindowAction::Restart));
    assert_eq!(read_prefs(&l.cfg.0).0.mode, lc_desktop::window::WindowMode::Fullscreen);

    // Quit waits for a conversion or a download, as closing the window does
    l.busy.store(true, Ordering::SeqCst);
    let a = l.call("POST", "/__launcher/quit", "").await;
    assert_eq!((a.status, code(&a)), (409, "busy".to_owned()));
    assert!(l.actions.try_recv().is_err());
    l.busy.store(false, Ordering::SeqCst);
    let a = l.call("POST", "/__launcher/quit", "").await;
    assert_eq!(a.status, 202, "{}", a.text());
    assert_eq!(l.actions.try_recv().ok(), Some(WindowAction::Quit));
    // A body it doesn't take
    let a = l.call("POST", "/__launcher/quit", r#"{"now":true}"#).await;
    assert_eq!((a.status, code(&a)), (400, "body".to_owned()));
}

#[tokio::test]
async fn the_identity_says_the_window_features() {
    let l = launcher().await;
    let v = json(&request(l.port, "GET", "/__launcher", &[], b"").await);
    assert_eq!(v["features"], serde_json::json!(["items", "upload", "lines", "test", "options", "inspect", "update", "window", "quit", "drop-install"]));
    let v = json(&l.call("GET", "/__launcher/imports", "").await);
    assert_eq!(v["features"], serde_json::json!(["items", "upload", "lines", "test", "options", "inspect", "update", "window", "quit", "drop-install"]));
    // An alive beat that says whether the page is hidden is taken
    let a = l.call("POST", "/__launcher/alive", r#"{"page":"page-0001","closing":false,"hidden":false}"#).await;
    assert_eq!(a.status, 204, "{}", a.text());
}

#[cfg(unix)]
mod supervisor {
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use lc_desktop::applog;
    use lc_desktop::browser::{self, BrowserProcess};
    use lc_desktop::lifetime::{Lifetime, Timings};
    use lc_desktop::window::{self, Ending, OpenRequest, Opened, Overrides, Recovery, Supervisor, WindowAction, WindowControl};

    use super::TempDir;

    /// A stand-in browser: `sh -c <script>`, past the start's 2 s grace
    fn fake(script: &str) -> BrowserProcess {
        browser::start(Path::new("/bin/sh"), &["-c".to_owned(), script.to_owned()]).unwrap().expect("still running after the grace")
    }

    struct Rig {
        life: Arc<Lifetime>,
        slot: Arc<Mutex<Option<BrowserProcess>>>,
        opened: Arc<Mutex<Vec<String>>>,
        shown: Arc<Mutex<Vec<PathBuf>>>,
        sup: Option<(Supervisor, tokio::sync::mpsc::UnboundedReceiver<WindowAction>)>,
        cfg: TempDir,
    }

    /// A supervisor whose windows run `script` each time it opens one, the first already open; the page's actions
    /// come from the receiver handed back (or another channel's, given to `run` instead)
    fn rig(script: &'static str, hang: Duration) -> Rig {
        let cfg = TempDir::new("supervisor");
        let (control, rx, _) = WindowControl::new(&cfg.0, "linux", Overrides::default(), Box::new(|| serde_json::json!({})));
        let control = Arc::new(control);
        let life = Arc::new(Lifetime::new(false, None, None).with_timings(Timings { tick: Duration::from_millis(20), hang_timeout: hang, ..Timings::default() }));
        let slot: Arc<Mutex<Option<BrowserProcess>>> = Arc::default();
        let first = fake(script);
        let pid = first.pid();
        *slot.lock().unwrap() = Some(first);
        life.watch(Some(window::watch_process(pid, &slot)));
        life.set_recovery(true);
        control.set_managed(true);
        let opened: Arc<Mutex<Vec<String>>> = Arc::default();
        let shown: Arc<Mutex<Vec<PathBuf>>> = Arc::default();
        let (o, s) = (Arc::clone(&opened), Arc::clone(&shown));
        let sup = Supervisor {
            life: Arc::clone(&life),
            control,
            browser: Arc::clone(&slot),
            open_url: Box::new(|r| format!("http://127.0.0.1:1/__launcher/open?code=x{}", r.map(|r| format!("&recovered={r}")).unwrap_or_default())),
            opener: Arc::new(move |req: OpenRequest| {
                o.lock().unwrap().push(req.url);
                Opened { process: Some(fake(script)), profile: None }
            }),
            on_profile: Box::new(|_| {}),
            end_pid: Box::new(|_| Ok(())),
            show_log: Box::new(move |p: &Path| s.lock().unwrap().push(p.to_path_buf())),
            log_path: applog::log_path(&cfg.0),
            end_wait: Duration::from_secs(2),
            recovery: Recovery::default(),
        };
        Rig { life, slot, opened, shown, sup: Some((sup, rx)), cfg }
    }

    impl Drop for Rig {
        fn drop(&mut self) {
            if let Some(p) = self.slot.lock().unwrap_or_else(|e| e.into_inner()).take() {
                p.shutdown();
            }
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_crash_opens_the_window_again_once_then_the_launcher_stops() {
        let mut r = rig("sleep 2.5; exit 3", Duration::from_secs(60));
        r.life.beat_seen("page-0001", false, Some(false));
        let (sup, rx) = r.sup.take().unwrap();
        let ending = tokio::time::timeout(Duration::from_secs(30), sup.run(rx)).await.expect("the supervisor never ended");
        let Ending::GaveUp(msg) = ending else { panic!("{ending:?}") };
        assert!(msg.contains("crashed") && msg.contains("launcher.log"), "{msg}");
        // Opened once more, with the flag for the page
        assert_eq!(*r.opened.lock().unwrap(), ["http://127.0.0.1:1/__launcher/open?code=x&recovered=crash"]);
        let log = std::fs::read_to_string(applog::log_path(&r.cfg.0)).unwrap();
        assert!(log.contains("opening it again") && log.contains("so LibreCorsa stopped"), "{log}");
        assert_eq!(*r.shown.lock().unwrap(), [applog::log_path(&r.cfg.0)]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn restart_opens_it_with_the_new_settings_and_quit_ends() {
        let mut r = rig("exec sleep 30", Duration::from_secs(60));
        let (sup, rx) = r.sup.take().unwrap();
        let (tx, rx2) = tokio::sync::mpsc::unbounded_channel();
        drop(rx);
        let first_pid = r.slot.lock().unwrap().as_ref().unwrap().pid();
        let task = tokio::spawn(sup.run(rx2));
        tx.send(WindowAction::Restart).unwrap();
        // The new window is in the slot once it has lived past the start's grace
        let deadline = std::time::Instant::now() + Duration::from_secs(20);
        let new_pid = loop {
            if let Some(pid) = r.slot.lock().unwrap().as_ref().map(BrowserProcess::pid).filter(|p| *p != first_pid) {
                break pid;
            }
            assert!(std::time::Instant::now() < deadline, "never opened again");
            tokio::time::sleep(Duration::from_millis(50)).await;
        };
        // The old window is closed by the launcher, which doesn't take that as the player quitting
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!task.is_finished(), "quit when the launcher closed its own window");
        assert_eq!(*r.opened.lock().unwrap(), ["http://127.0.0.1:1/__launcher/open?code=x"]);
        assert_eq!(r.life.browser_pid(), new_pid);
        tx.send(WindowAction::Quit).unwrap();
        let ending = tokio::time::timeout(Duration::from_secs(5), task).await.unwrap().unwrap();
        assert_eq!(ending, Ending::Quit(window::QUIT_ASKED.to_owned()));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_hung_page_opens_the_window_again() {
        let mut r = rig("exec sleep 30", Duration::from_millis(300));
        r.life.beat_seen("page-0001", false, Some(false));
        let (sup, _rx) = r.sup.take().unwrap();
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let task = tokio::spawn(sup.run(rx));
        let deadline = std::time::Instant::now() + Duration::from_secs(20);
        while r.opened.lock().unwrap().is_empty() {
            assert!(std::time::Instant::now() < deadline, "never opened again");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(*r.opened.lock().unwrap(), ["http://127.0.0.1:1/__launcher/open?code=x&recovered=hang"]);
        // The new window's page hasn't called yet: no second hang, so it keeps running
        tokio::time::sleep(Duration::from_millis(600)).await;
        assert!(!task.is_finished());
        tx.send(WindowAction::Quit).unwrap();
        assert!(matches!(tokio::time::timeout(Duration::from_secs(5), task).await.unwrap().unwrap(), Ending::Quit(_)));
    }
}
