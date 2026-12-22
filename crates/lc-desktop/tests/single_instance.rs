//! LibreCorsa started a second time, over real HTTP: its words handed to the launcher running with that run's secret
//! (instance.rs), the room of a `librecorsa://join/` link given once to the page's long poll (`/__launcher/links`),
//! the game's window brought forward, and every hand-over without the secret, from a browser, or past its limits
//! refused. The links route is the page's, guarded as every launcher call is.

mod common;

use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::{Answer, TempDir, game, raw};
use lc_desktop::api::{AppApi, HandoverTarget, LauncherApi};
use lc_desktop::instance::{self, Handover, HandoverAnswer, HandoverBody, InstanceFile};
use lc_desktop::jobs::Jobs;
use lc_desktop::lifetime::{Browser, Lifetime};
use lc_desktop::links::LinkInbox;
use lc_desktop::server::Services;
use lc_desktop::session::Session;
use lc_desktop::toolchain::Toolchain;

const BROWSER_PID: u32 = 4242;

struct Launcher {
    port: u16,
    cookie: String,
    secret: String,
    life: Arc<Lifetime>,
    links: Arc<LinkInbox>,
    focused: Arc<Mutex<Vec<u32>>>,
    session: Arc<Session>,
    _run: common::Running,
    _game: common::Game,
}

/// A launcher with the hand-over (when `handover`), its game's window open (a browser that never ends) when `window`.
async fn launcher(handover: bool, window: bool) -> Launcher {
    let g = game();
    let import_dir = g.root.0.join("import");
    let mods_dir = g.mods.clone();
    let tc = Arc::new(Toolchain::for_this_computer(g.root.0.join("toolchain")).unwrap());
    let life = Arc::new(Lifetime::new(true, None, None));
    if window {
        life.watch(Some(Browser::with_flag(BROWSER_PID, Arc::new(AtomicBool::new(false)))));
    }
    let links = Arc::new(LinkInbox::default());
    let focused: Arc<Mutex<Vec<u32>>> = Arc::default();
    let secret = "ab".repeat(32);
    let session_slot: Arc<Mutex<Option<Arc<Session>>>> = Arc::default();
    let (slot, imp, l, inbox, seen, s) = (Arc::clone(&session_slot), import_dir, Arc::clone(&life), Arc::clone(&links), Arc::clone(&focused), secret.clone());
    let run = common::start_with_services(&g, false, move |port| {
        let session = Arc::new(Session::new(port));
        *slot.lock().unwrap() = Some(Arc::clone(&session));
        let jobs = Arc::new(Jobs::new(imp.clone(), mods_dir.clone(), None, tc));
        let mut app = AppApi::new(BTreeMap::from([("mods".to_owned(), mods_dir.clone()), ("import".to_owned(), imp.clone())]));
        app.life = Some(l);
        if handover {
            app.handover = Some(Arc::new(HandoverTarget {
                secret: s,
                links: inbox,
                focus: Arc::new(move |pid| {
                    seen.lock().unwrap().push(pid);
                    true
                }),
            }));
        }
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
    Launcher { port, cookie, secret, life, links, focused, session, _run: run, _game: g }
}

async fn request(port: u16, method: &str, path: &str, headers: &[(&str, &str)], body: &[u8]) -> Answer {
    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Length: {}\r\n", body.len());
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    req.push_str("\r\n");
    let mut bytes = req.into_bytes();
    bytes.extend_from_slice(body);
    raw(port, std::str::from_utf8(&bytes).expect("the tests send text")).await
}

fn json(a: &Answer) -> serde_json::Value {
    serde_json::from_slice(&a.body).unwrap_or_else(|e| panic!("{e}: {}", a.text()))
}

fn code(a: &Answer) -> String {
    json(a)["code"].as_str().unwrap_or_default().to_owned()
}

fn words(w: &[&str]) -> Vec<String> {
    w.iter().map(|s| (*s).to_owned()).collect()
}

impl Launcher {
    fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// The page's long poll for a link's room, waiting at most `wait` seconds
    async fn take(&self, wait: u64) -> Answer {
        let origin = self.origin();
        let h = [("X-LibreCorsa-Launcher", "1"), ("Cookie", self.cookie.as_str()), ("Origin", origin.as_str()), ("Sec-Fetch-Site", "same-origin"), ("Content-Type", "application/json")];
        request(self.port, "POST", "/__launcher/links", &h, format!(r#"{{"wait":{wait}}}"#).as_bytes()).await
    }

    /// A hand-over as LibreCorsa started again sends it, with `secret` and extra `headers`
    async fn hand_raw(&self, secret: Option<&str>, headers: &[(&str, &str)], body: &str) -> Answer {
        let mut h = vec![("X-LibreCorsa-Launcher", "1"), ("Content-Type", "application/json")];
        if let Some(s) = secret {
            h.push(("X-LibreCorsa-Handover", s));
        }
        h.extend_from_slice(headers);
        request(self.port, "POST", instance::HANDOVER_PATH, &h, body.as_bytes()).await
    }

    fn focused(&self) -> Vec<u32> {
        self.focused.lock().unwrap().clone()
    }
}

#[tokio::test]
async fn a_second_starts_link_reaches_the_first_and_its_window_comes_forward() {
    let l = launcher(true, true).await;
    let body = HandoverBody { words: words(&["librecorsa://join/K7Q2"]), open: true };
    let a = instance::hand_over(l.port, &l.secret, &body).await;
    assert_eq!(a, Handover::Done(HandoverAnswer { window: true, managed: false, browser_pid: Some(BROWSER_PID), links: 1 }));
    assert_eq!(l.focused(), vec![BROWSER_PID]);
    // The page takes the room once
    let t = l.take(0).await;
    assert_eq!((t.status, json(&t)), (200, serde_json::json!({ "join": "K7Q2", "closing": false })));
    assert_eq!(json(&l.take(0).await), serde_json::json!({ "join": null, "closing": false }));
    // Several links: the last good one counts; the others are ignored
    let body = HandoverBody { words: words(&["librecorsa://join/AAA111", "librecorsa://join/bad!", "librecorsa://join/BBB222"]), open: true };
    let Handover::Done(a) = instance::hand_over(l.port, &l.secret, &body).await else { panic!("refused") };
    assert_eq!(a.links, 1);
    assert_eq!(json(&l.take(0).await)["join"], "BBB222");
}

#[tokio::test]
async fn the_page_waiting_gets_the_room_as_it_is_handed_over() {
    let l = Arc::new(launcher(true, true).await);
    let waiting = {
        let l = Arc::clone(&l);
        tokio::spawn(async move { l.take(10).await })
    };
    tokio::time::sleep(Duration::from_millis(200)).await;
    let started = Instant::now();
    let body = HandoverBody { words: words(&["LIBRECORSA://JOIN/ZZ9/"]), open: true };
    assert!(matches!(instance::hand_over(l.port, &l.secret, &body).await, Handover::Done(HandoverAnswer { links: 1, .. })));
    let t = waiting.await.unwrap();
    assert_eq!(json(&t)["join"], "ZZ9");
    assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
    // The launcher quitting ends the wait at once, saying so
    let waiting = {
        let l = Arc::clone(&l);
        tokio::spawn(async move { l.take(10).await })
    };
    tokio::time::sleep(Duration::from_millis(200)).await;
    l.links.close();
    let t = tokio::time::timeout(Duration::from_secs(5), waiting).await.expect("the wait ends").unwrap();
    assert_eq!(json(&t), serde_json::json!({ "join": null, "closing": true }));
}

#[tokio::test]
async fn a_wrong_or_missing_secret_is_refused() {
    let l = launcher(true, true).await;
    let body = HandoverBody { words: words(&["librecorsa://join/K7Q2"]), open: true };
    // Another run's secret (a file left by one that crashed), a short one, none
    for wrong in ["cd".repeat(32), "ab".repeat(31), String::new()] {
        match instance::hand_over(l.port, &wrong, &body).await {
            Handover::Refused(403, _) => {}
            other => panic!("{wrong:?}: {other:?}"),
        }
    }
    let b = r#"{"words":["librecorsa://join/K7Q2"],"open":true}"#;
    let a = l.hand_raw(None, &[], b).await;
    assert_eq!((a.status, code(&a)), (403, "handover".to_owned()));
    // Without the header, even with the secret
    let h = [("X-LibreCorsa-Handover", l.secret.as_str()), ("Content-Type", "application/json")];
    let a = request(l.port, "POST", instance::HANDOVER_PATH, &h, b.as_bytes()).await;
    assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()));
    // Anything a browser sends: a page (even the game's own, with its cookie) never hands over
    let origin = l.origin();
    for extra in [
        vec![("Origin", origin.as_str())],
        vec![("Sec-Fetch-Site", "same-origin")],
        vec![("Sec-Fetch-Mode", "cors")],
        vec![("Cookie", l.cookie.as_str()), ("Origin", origin.as_str()), ("Sec-Fetch-Site", "same-origin")],
    ] {
        let a = l.hand_raw(Some(&l.secret), &extra, b).await;
        assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()), "{extra:?}");
    }
    // Another Host (DNS rebinding) is refused before anything
    let a = raw(l.port, &format!("POST {} HTTP/1.1\r\nHost: evil.example:{}\r\nX-LibreCorsa-Launcher: 1\r\nX-LibreCorsa-Handover: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{b}", instance::HANDOVER_PATH, l.port, l.secret, b.len())).await;
    assert_eq!(a.status, 403, "{}", a.text());
    // Only POST
    let a = l.hand_raw(Some(&l.secret), &[], "").await;
    assert_ne!(a.status, 200);
    let a = request(l.port, "GET", instance::HANDOVER_PATH, &[("X-LibreCorsa-Launcher", "1"), ("X-LibreCorsa-Handover", &l.secret)], b"").await;
    assert_eq!(a.status, 405);
    // Nothing reached the page, and nothing came forward
    assert_eq!(json(&l.take(0).await)["join"], serde_json::Value::Null);
    assert!(l.focused().is_empty());
}

#[tokio::test]
async fn a_hand_over_is_kept_small_and_its_words_checked() {
    let l = launcher(true, true).await;
    for bad in [
        r#"{"words":["a","b","c","d","e","f","g","h","i"],"open":true}"#.to_owned(),
        format!(r#"{{"words":["librecorsa://join/{}"],"open":true}}"#, "A".repeat(600)),
        r#"{"words":[],"open":true,"exec":"rm"}"#.to_owned(),
        "not json".to_owned(),
    ] {
        let a = l.hand_raw(Some(&l.secret), &[], &bad).await;
        assert_eq!((a.status, code(&a)), (400, "body".to_owned()), "{bad}");
    }
    // Words that aren't links, or links to nothing LibreCorsa has: taken as a plain start (the window comes forward)
    let body = HandoverBody {
        words: words(&["--port", "1", "librecorsa://join/K7Q2?x=1", "librecorsa://settings", "librecorsa://join/K7%51", "/etc/passwd", "librecorsa://join/K7Q2\r\nX: 1"]),
        open: true,
    };
    let Handover::Done(a) = instance::hand_over(l.port, &l.secret, &body).await else { panic!("refused") };
    assert_eq!((a.window, a.links), (true, 0));
    assert_eq!(json(&l.take(0).await)["join"], serde_json::Value::Null);
}

#[tokio::test]
async fn without_a_window_the_second_start_opens_one_itself() {
    let l = launcher(true, false).await;
    let body = HandoverBody { words: words(&["librecorsa://join/K7Q2"]), open: true };
    let a = instance::hand_over(l.port, &l.secret, &body).await;
    // No window and none of its own: nothing to come forward, and the link is not kept for a page that isn't there
    assert_eq!(a, Handover::Done(HandoverAnswer { window: false, managed: false, browser_pid: None, links: 0 }));
    assert_eq!(json(&l.take(0).await)["join"], serde_json::Value::Null);
    assert!(l.focused().is_empty());
    // A window that has closed counts as none
    let gone = Arc::new(AtomicBool::new(true));
    l.life.watch(Some(Browser::with_flag(BROWSER_PID, gone)));
    assert!(matches!(instance::hand_over(l.port, &l.secret, &body).await, Handover::Done(HandoverAnswer { window: false, links: 0, .. })));
    // `--no-browser`: the link still goes to an open window, which isn't brought forward
    l.life.watch(Some(Browser::with_flag(BROWSER_PID, Arc::new(AtomicBool::new(false)))));
    let quiet = HandoverBody { words: body.words.clone(), open: false };
    assert!(matches!(instance::hand_over(l.port, &l.secret, &quiet).await, Handover::Done(HandoverAnswer { window: true, links: 1, .. })));
    assert!(l.focused().is_empty());
}

#[tokio::test]
async fn the_links_route_is_the_pages_only() {
    let l = launcher(true, true).await;
    let origin = l.origin();
    let b = br#"{"wait":0}"#;
    let ct = ("Content-Type", "application/json");
    // No header
    let a = request(l.port, "POST", "/__launcher/links", &[("Cookie", &l.cookie), ("Origin", &origin), ct], b).await;
    assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()));
    // No session (LibreCorsa started again has the secret, not the cookie: it can't take a link back)
    let a = request(l.port, "POST", "/__launcher/links", &[("X-LibreCorsa-Launcher", "1"), ("X-LibreCorsa-Handover", &l.secret), ("Origin", &origin), ct], b).await;
    assert_eq!((a.status, code(&a)), (403, "session".to_owned()));
    // Another site's fetch
    let a = request(l.port, "POST", "/__launcher/links", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie), ("Origin", &origin), ("Sec-Fetch-Site", "cross-site"), ct], b).await;
    assert_eq!(a.status, 403);
    // Another origin
    let a = request(l.port, "POST", "/__launcher/links", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie), ("Origin", "http://evil.example"), ct], b).await;
    assert_eq!(a.status, 403);
    // Only POST
    let a = request(l.port, "GET", "/__launcher/links", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie)], b"").await;
    assert_eq!(a.status, 405);
    // A body it doesn't know
    let a = request(l.port, "POST", "/__launcher/links", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie), ("Origin", &origin), ct], br#"{"wait":0,"room":"K7Q2"}"#).await;
    assert_eq!((a.status, code(&a)), (400, "body".to_owned()));
    // The page's own call, with no body: answered at once
    let a = request(l.port, "POST", "/__launcher/links", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie), ("Origin", &origin)], b"").await;
    assert_eq!(a.status, 200, "{}", a.text());
}

#[tokio::test]
async fn the_feature_is_listed_only_with_the_hand_over() {
    let with = launcher(true, false).await;
    let features = json(&request(with.port, "GET", "/__launcher", &[("Cookie", &with.cookie)], b"").await)["features"].clone();
    assert!(features.as_array().unwrap().iter().any(|f| f == "links"), "{features}");
    let without = launcher(false, false).await;
    let features = json(&request(without.port, "GET", "/__launcher", &[("Cookie", &without.cookie)], b"").await)["features"].clone();
    assert!(!features.as_array().unwrap().iter().any(|f| f == "links"), "{features}");
    // Not here: the page's poll and a hand-over both
    let origin = without.origin();
    let a = request(without.port, "POST", "/__launcher/links", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &without.cookie), ("Origin", &origin)], b"").await;
    assert_eq!((a.status, code(&a)), (404, "not-found".to_owned()));
    let a = without.hand_raw(Some(&"ab".repeat(32)), &[], r#"{"words":[],"open":true}"#).await;
    assert_eq!(a.status, 404);
}

#[tokio::test]
async fn the_first_window_opens_on_a_links_room() {
    let l = launcher(true, false).await;
    let origin = l.origin();
    for (room, to) in [(Some("K7Q2"), "/play?room=K7Q2"), (Some("k7q2"), "/play"), (Some("K7Q2&x=1"), "/play"), (None, "/play")] {
        let url = l.session.open_url_with_room(&origin, room);
        let path = url.split_once(&format!("{}", l.port)).unwrap().1.to_owned();
        let a = request(l.port, "GET", &path, &[], b"").await;
        assert_eq!((a.status, a.header("location")), (303, Some(to)), "{room:?}: {path}");
    }
}

#[tokio::test]
async fn the_secret_comes_from_this_users_file() {
    let l = launcher(true, true).await;
    let cfg = TempDir::new("instance");
    let file = InstanceFile::write_with(&cfg.0, l.port, std::process::id(), l.secret.clone()).unwrap();
    let rec = instance::read_instance(&cfg.0, l.port).expect("the run's file");
    assert_eq!((rec.port, rec.pid), (l.port, std::process::id()));
    let body = HandoverBody { words: words(&["librecorsa://join/K7Q2"]), open: true };
    assert!(matches!(instance::hand_over(l.port, &rec.secret, &body).await, Handover::Done(HandoverAnswer { links: 1, .. })));
    // Another port's file is not this one's
    assert!(instance::read_instance(&cfg.0, l.port.wrapping_add(1)).is_none());
    // Gone with its run
    drop(file);
    assert!(instance::read_instance(&cfg.0, l.port).is_none());
}
