//! The desktop app's own calls over real HTTP, as the game's page makes them: a file saved in the player's folders,
//! those folders opened (a file shown selected), Discord presence handed over, the wheel's state and its long poll,
//! and the features the identity lists. Each is guarded as every launcher call is: the session, the header, the
//! Origin and `Sec-Fetch-Site`.

mod common;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{Answer, game, raw};
use lc_desktop::api::{AppApi, LauncherApi};
use lc_desktop::jobs::Jobs;
use lc_desktop::presence::{Presence, PresenceConfig};
use lc_desktop::server::Services;
use lc_desktop::session::Session;
use lc_desktop::toolchain::Toolchain;
use lc_desktop::userfolders::UserFolders;
use lc_desktop::wheel::{Wheel, WheelSource};
use lc_desktop::wheelwatch::WheelWatch;

/// The folders or files the launcher was asked to show.
type Seen = Arc<Mutex<Vec<PathBuf>>>;

struct Launcher {
    port: u16,
    cookie: String,
    files: PathBuf,
    opened: Seen,
    revealed: Seen,
    plugged: Arc<Mutex<Vec<String>>>,
    _run: common::Running,
    _game: common::Game,
}

/// A launcher with the player's folders and the wheel; with presence (reaching no Discord) when `presence`, without a
/// site origin for the Join button.
async fn launcher(presence: bool) -> Launcher {
    launcher_with(presence, None).await
}

/// [`launcher`], its presence's Join button linking to `join_origin`.
async fn launcher_with(presence: bool, join_origin: Option<&str>) -> Launcher {
    let join_origin = join_origin.map(str::to_owned);
    let g = game();
    let import_dir = g.root.0.join("import");
    let files = g.root.0.join("Documents").join("LibreCorsa");
    let mods_dir = g.mods.clone();
    let tc = Arc::new(Toolchain::for_this_computer(g.root.0.join("toolchain")).unwrap());
    let opened: Seen = Arc::default();
    let revealed: Seen = Arc::default();
    let plugged: Arc<Mutex<Vec<String>>> = Arc::default();
    let session_slot: Arc<Mutex<Option<Arc<Session>>>> = Arc::default();
    let (slot, imp, seen, shown, files2, plugs) =
        (Arc::clone(&session_slot), import_dir.clone(), Arc::clone(&opened), Arc::clone(&revealed), files.clone(), Arc::clone(&plugged));
    let nowhere = g.root.0.join("no-discord");
    let run = common::start_with_services(&g, false, move |port| {
        let session = Arc::new(Session::new(port));
        *slot.lock().unwrap() = Some(Arc::clone(&session));
        let jobs = Arc::new(Jobs::new(imp.clone(), mods_dir.clone(), None, tc));
        let mut app = AppApi::new(BTreeMap::from([("mods".to_owned(), mods_dir.clone()), ("import".to_owned(), imp.clone())]));
        app.open = Arc::new(move |d: &Path| {
            seen.lock().unwrap().push(d.to_path_buf());
            Ok(())
        });
        app.reveal = Arc::new(move |f: &Path| {
            shown.lock().unwrap().push(f.to_path_buf());
            Ok(())
        });
        app.user = Some(Arc::new(UserFolders::new(files2, None)));
        let wheel = Wheel::new(WheelSource::DryRun(Arc::default()), |_| {});
        // The watch holds the wheel weakly: kept for the test's length by the enumerator's closure
        let keep = Arc::clone(&wheel);
        let enumerate = Arc::new(move || {
            let _ = &keep;
            plugs.lock().unwrap().clone()
        });
        app.wheel = Some(WheelWatch::start(&wheel, Some(enumerate), Duration::from_millis(25)));
        if presence {
            let mut cfg = PresenceConfig::new("123456789012345678");
            cfg.endpoints = vec![nowhere.join("discord-ipc-0")];
            // As the test says, whatever site origin this test was built with
            cfg.join_origin.clone_from(&join_origin);
            app.presence = Some(Presence::start(cfg, |_| {}));
        }
        let api = Arc::new(LauncherApi::new(Arc::clone(&session), imp, jobs, Some(app)));
        Services { session: Some(session), api: Some(api), ..Services::default() }
    })
    .await;
    let port = run.port;
    let session = session_slot.lock().unwrap().clone().unwrap();
    let url = session.open_url(&format!("http://127.0.0.1:{port}"));
    let path = url.split_once(&format!("{port}")).unwrap().1.to_owned();
    let opened_page = request(port, "GET", &path, &[], b"").await;
    let cookie = opened_page.header("set-cookie").expect("the session cookie").split(';').next().unwrap().to_owned();
    Launcher { port, cookie, files, opened, revealed, plugged, _run: run, _game: g }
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

impl Launcher {
    fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    async fn call(&self, method: &str, path: &str, body: &str) -> Answer {
        let origin = self.origin();
        let mut h = vec![("X-LibreCorsa-Launcher", "1"), ("Cookie", self.cookie.as_str()), ("Origin", origin.as_str()), ("Sec-Fetch-Site", "same-origin")];
        if !body.is_empty() {
            h.push(("Content-Type", "application/json"));
        }
        request(self.port, method, path, &h, body.as_bytes()).await
    }

    async fn save(&self, folder: &str, name: &str, body: &str) -> Answer {
        let origin = self.origin();
        let h = [
            ("X-LibreCorsa-Launcher", "1"),
            ("Cookie", self.cookie.as_str()),
            ("Origin", origin.as_str()),
            ("Content-Type", "application/octet-stream"),
            ("X-LibreCorsa-Folder", folder),
            ("X-LibreCorsa-File", name),
        ];
        request(self.port, "POST", "/__launcher/save-file", &h, body.as_bytes()).await
    }
}

#[tokio::test]
async fn every_new_call_is_guarded() {
    let l = launcher(true).await;
    let origin = l.origin();
    let calls: [(&str, &str, &str, &str); 5] = [
        ("POST", "/__launcher/save-file", "application/octet-stream", "x"),
        ("POST", "/__launcher/presence", "application/json", r#"{"activity":"menu"}"#),
        ("POST", "/__launcher/presence", "application/json", r#"{"activity":"online","joinRoom":"K7Q2XD"}"#),
        ("POST", "/__launcher/open-folder", "application/json", r#"{"folder":"screenshots"}"#),
        ("GET", "/__launcher/wheel", "", ""),
    ];
    for (method, path, ct, body) in calls {
        let base = |extra: &[(&'static str, String)]| -> Vec<(String, String)> {
            let mut h: Vec<(String, String)> = vec![("Content-Type".into(), ct.into()), ("X-LibreCorsa-Folder".into(), "screenshots".into()), ("X-LibreCorsa-File".into(), "a.png".into())];
            h.extend(extra.iter().map(|(k, v)| ((*k).to_owned(), v.clone())));
            h
        };
        let send = |h: Vec<(String, String)>| async move {
            let refs: Vec<(&str, &str)> = h.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
            request(l.port, method, path, &refs, body.as_bytes()).await
        };
        // No session
        let a = send(base(&[("X-LibreCorsa-Launcher", "1".into()), ("Origin", origin.clone())])).await;
        assert_eq!((a.status, code(&a)), (403, "session".to_owned()), "{method} {path}");
        // No header
        let a = send(base(&[("Cookie", l.cookie.clone()), ("Origin", origin.clone())])).await;
        assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()), "{method} {path}");
        // Another site's fetch
        let a = send(base(&[("X-LibreCorsa-Launcher", "1".into()), ("Cookie", l.cookie.clone()), ("Origin", origin.clone()), ("Sec-Fetch-Site", "cross-site".into())])).await;
        assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()), "{method} {path}");
        if method == "POST" {
            // Another origin, and none
            let a = send(base(&[("X-LibreCorsa-Launcher", "1".into()), ("Cookie", l.cookie.clone()), ("Origin", "http://localhost:1".into())])).await;
            assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()), "{method} {path}");
            let a = send(base(&[("X-LibreCorsa-Launcher", "1".into()), ("Cookie", l.cookie.clone())])).await;
            assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()), "{method} {path}");
        }
        // Another method
        let other = if method == "POST" { "GET" } else { "POST" };
        let a = request(l.port, other, path, &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie), ("Origin", &origin)], b"").await;
        assert_eq!(a.status, 405, "{other} {path}");
    }
    // Nothing was saved, opened or shown by a refused call
    assert!(!l.files.exists());
    assert!(l.opened.lock().unwrap().is_empty() && l.revealed.lock().unwrap().is_empty());
}

#[tokio::test]
async fn files_are_saved_in_the_players_folders() {
    let l = launcher(false).await;
    let a = l.save("screenshots", "librecorsa-2026-12-21.png", "picture one").await;
    assert_eq!(a.status, 201, "{}", a.text());
    let v = json(&a);
    let first = l.files.join("Screenshots").join("librecorsa-2026-12-21.png");
    assert_eq!((v["folder"].as_str(), v["name"].as_str(), v["path"].as_str()), (Some("screenshots"), Some("librecorsa-2026-12-21.png"), first.to_str()));
    assert_eq!(std::fs::read(&first).unwrap(), b"picture one");
    // The same name again: a new file beside it, the first untouched
    let a = l.save("screenshots", "librecorsa-2026-12-21.png", "picture two").await;
    assert_eq!((a.status, json(&a)["name"].as_str()), (201, Some("librecorsa-2026-12-21 (2).png")));
    assert_eq!(std::fs::read(&first).unwrap(), b"picture one");
    // A name with a path in it lands in the folder; URI-encoded names are read
    let a = l.save("setups", "..%2F..%2Fsetup-lc26-Monza%20wet.json", "{}").await;
    assert_eq!((a.status, json(&a)["name"].as_str()), (201, Some("setup-lc26-Monza wet.json")));
    assert!(l.files.join("Setups").join("setup-lc26-Monza wet.json").is_file());
    // Results and clips have their folders too
    assert_eq!(l.save("results", "race.csv", "a,b").await.status, 201);
    assert_eq!(l.save("replays", "clip.webm", "video").await.status, 201);
    // Refused: a program, another folder's kind, a folder that isn't one, another body type, too big
    let a = l.save("screenshots", "run.exe", "MZ").await;
    assert_eq!((a.status, code(&a)), (400, "bad-name".to_owned()));
    let a = l.save("setups", "shot.png", "x").await;
    assert_eq!((a.status, code(&a)), (400, "bad-name".to_owned()));
    let a = l.save("mods", "pack.json", "{}").await;
    assert_eq!((a.status, code(&a)), (400, "bad-folder".to_owned()));
    let origin = l.origin();
    let h = [("X-LibreCorsa-Launcher", "1"), ("Cookie", l.cookie.as_str()), ("Origin", origin.as_str()), ("Content-Type", "text/plain"), ("X-LibreCorsa-Folder", "setups"), ("X-LibreCorsa-File", "a.json")];
    let a = request(l.port, "POST", "/__launcher/save-file", &h, b"{}").await;
    assert_eq!((a.status, code(&a)), (415, "content-type".to_owned()));
    // Too big for its folder (setups: 1 MiB) by its length, refused before a byte of it is read (none is sent: the
    // answer comes from the head alone)
    let big = format!(
        "POST /__launcher/save-file HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nConnection: close\r\nX-LibreCorsa-Launcher: 1\r\nCookie: {c}\r\nOrigin: {origin}\r\nContent-Type: application/octet-stream\r\nX-LibreCorsa-Folder: setups\r\nX-LibreCorsa-File: big.json\r\nContent-Length: {n}\r\n\r\n",
        p = l.port,
        c = l.cookie,
        n = (1 << 20) + 1
    );
    let a = raw(l.port, &big).await;
    assert_eq!((a.status, code(&a)), (413, "too-big".to_owned()));
    assert!(!l.files.join("Setups").join("big.json").exists());
}

#[tokio::test]
async fn a_save_the_browser_gives_up_on_leaves_nothing() {
    use tokio::io::AsyncWriteExt;
    let l = launcher(false).await;
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", l.port)).await.unwrap();
    let head = format!(
        "POST /__launcher/save-file HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nX-LibreCorsa-Launcher: 1\r\nCookie: {c}\r\nOrigin: http://127.0.0.1:{p}\r\nContent-Type: application/octet-stream\r\nX-LibreCorsa-Folder: replays\r\nX-LibreCorsa-File: clip.mp4\r\nContent-Length: 10000000\r\n\r\n",
        p = l.port,
        c = l.cookie
    );
    s.write_all(head.as_bytes()).await.unwrap();
    s.write_all(&vec![0u8; 64 * 1024]).await.unwrap();
    let clip = l.files.join("Replays").join("clip.mp4");
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while !clip.exists() {
        assert!(std::time::Instant::now() < deadline, "the save never started");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    drop(s);
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while clip.exists() {
        assert!(std::time::Instant::now() < deadline, "a half file was left behind");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn the_players_folders_open_and_a_saved_file_is_shown() {
    let l = launcher(false).await;
    let a = l.call("POST", "/__launcher/open-folder", r#"{"folder":"documents"}"#).await;
    assert_eq!(a.status, 200, "{}", a.text());
    let a = l.call("POST", "/__launcher/open-folder", r#"{"folder":"replays"}"#).await;
    assert_eq!(a.status, 200, "{}", a.text());
    assert_eq!(*l.opened.lock().unwrap(), vec![l.files.clone(), l.files.join("Replays")]);
    assert!(l.files.join("Replays").is_dir());
    // A saved file is shown selected; a file that isn't there opens its folder
    assert_eq!(l.save("screenshots", "shot.png", "x").await.status, 201);
    let a = l.call("POST", "/__launcher/open-folder", r#"{"folder":"screenshots","file":"shot.png"}"#).await;
    assert_eq!((a.status, json(&a)["revealed"].as_str()), (200, l.files.join("Screenshots").join("shot.png").to_str()));
    assert_eq!(*l.revealed.lock().unwrap(), vec![l.files.join("Screenshots").join("shot.png")]);
    let a = l.call("POST", "/__launcher/open-folder", r#"{"folder":"screenshots","file":"../../secret.txt"}"#).await;
    assert_eq!(a.status, 200);
    assert_eq!(l.opened.lock().unwrap().last(), Some(&l.files.join("Screenshots")));
    assert_eq!(l.revealed.lock().unwrap().len(), 1);
    // The old folders still open as before, and an unknown one is refused
    assert_eq!(l.call("POST", "/__launcher/open-folder", r#"{"folder":"mods"}"#).await.status, 200);
    let a = l.call("POST", "/__launcher/open-folder", r#"{"folder":"/etc"}"#).await;
    assert_eq!((a.status, code(&a)), (400, "bad-folder".to_owned()));
}

#[tokio::test]
async fn presence_is_handed_over_only_where_it_is_on() {
    let l = launcher(true).await;
    let a = l.call("POST", "/__launcher/presence", r#"{"activity":"race","details":"Race at Monza","state":"LC26 · Lap 3/10 · P4/20","startedAt":1766300000000}"#).await;
    assert_eq!(a.status, 204, "{}", a.text());
    assert_eq!(l.call("POST", "/__launcher/presence", r#"{"activity":"off"}"#).await.status, 204);
    let a = l.call("POST", "/__launcher/presence", r#"{"activity":"dancing"}"#).await;
    assert_eq!((a.status, code(&a)), (400, "body".to_owned()));
    // Nothing personal has a field to go in
    let a = l.call("POST", "/__launcher/presence", r#"{"activity":"menu","name":"Alp"}"#).await;
    assert_eq!((a.status, code(&a)), (400, "body".to_owned()));
    let features = json(&request(l.port, "GET", "/__launcher", &[("Cookie", &l.cookie)], b"").await)["features"].clone();
    assert!(features.as_array().unwrap().iter().any(|f| f == "presence"), "{features}");

    // A build without a Discord application id: not listed, and not here
    let off = launcher(false).await;
    let features = json(&request(off.port, "GET", "/__launcher", &[("Cookie", &off.cookie)], b"").await)["features"].clone();
    assert_eq!(features, serde_json::json!(["items", "upload", "lines", "test", "options", "inspect", "update", "drop-install", "save-file", "user-folders", "wheel"]));
    let a = off.call("POST", "/__launcher/presence", r#"{"activity":"menu"}"#).await;
    assert_eq!((a.status, code(&a)), (404, "not-found".to_owned()));
}

/// The features the launcher's identity lists.
async fn features(l: &Launcher) -> serde_json::Value {
    json(&request(l.port, "GET", "/__launcher", &[("Cookie", &l.cookie)], b"").await)["features"].clone()
}

#[tokio::test]
async fn the_join_button_takes_a_room_code_only() {
    let l = launcher_with(true, Some("https://librecorsa.org")).await;
    let f = features(&l).await;
    assert!(f.as_array().unwrap().iter().any(|f| f == "presence-join"), "{f}");
    let ok = l.call("POST", "/__launcher/presence", r#"{"activity":"online","details":"Online race at Monza","state":"LC26","joinRoom":"K7Q2XD"}"#).await;
    assert_eq!(ok.status, 204, "{}", ok.text());
    // A room's code and nothing else: a link, a link's pieces, a typed code's prefix or lower case, the wrong length
    for bad in [
        r#""https://evil.example/play?room=K7Q2XD""#,
        r#""//evil.example""#,
        r#""K7Q2XD&x=1""#,
        r#""K7Q2XD#a""#,
        r#""LC-K7Q2XD""#,
        r#""k7q2xd""#,
        r#""AB""#,
        r#""ABCDEFG""#,
        r#""""#,
        r#"42"#,
        r#"["K7Q2XD"]"#,
        r#"{"code":"K7Q2XD"}"#,
    ] {
        let a = l.call("POST", "/__launcher/presence", &format!(r#"{{"activity":"online","joinRoom":{bad}}}"#)).await;
        assert_eq!((a.status, code(&a)), (400, "body".to_owned()), "{bad}");
    }
    // A link in a field of its own, in place of the code or beside it, isn't taken either
    for extra in [
        r#"{"activity":"online","joinUrl":"https://evil.example"}"#,
        r#"{"activity":"online","joinRoom":"K7Q2XD","url":"https://evil.example"}"#,
        r#"{"activity":"online","joinRoom":"K7Q2XD","buttons":[{"label":"Free","url":"https://evil.example"}]}"#,
        r#"{"activity":"online","joinRoom":"K7Q2XD","origin":"https://evil.example"}"#,
    ] {
        let a = l.call("POST", "/__launcher/presence", extra).await;
        assert_eq!((a.status, code(&a)), (400, "body".to_owned()), "{extra}");
    }
    // Without the room: as before
    assert_eq!(l.call("POST", "/__launcher/presence", r#"{"activity":"online","joinRoom":null}"#).await.status, 204);
}

#[tokio::test]
async fn no_site_origin_no_join_button() {
    // A build with presence but without LIBRECORSA_SITE_ORIGIN (a fork's): not listed, and a code sent anyway shows nothing
    let l = launcher_with(true, None).await;
    let f = features(&l).await;
    assert!(f.as_array().unwrap().iter().any(|f| f == "presence") && !f.as_array().unwrap().iter().any(|f| f == "presence-join"), "{f}");
    assert_eq!(l.call("POST", "/__launcher/presence", r#"{"activity":"online","joinRoom":"K7Q2XD"}"#).await.status, 204);
    // Still checked: a link is refused all the same
    let a = l.call("POST", "/__launcher/presence", r#"{"activity":"online","joinRoom":"https://evil.example"}"#).await;
    assert_eq!((a.status, code(&a)), (400, "body".to_owned()));
    // An origin that isn't one is none
    let bad = launcher_with(true, Some("http://evil.example/x")).await;
    let f = features(&bad).await;
    assert!(!f.as_array().unwrap().iter().any(|f| f == "presence-join"), "{f}");
}

#[tokio::test]
async fn the_wheel_is_read_and_waited_on() {
    let l = launcher(false).await;
    let a = l.call("GET", "/__launcher/wheel", "").await;
    assert_eq!(a.status, 200, "{}", a.text());
    let v = json(&a);
    assert_eq!((v["device"].clone(), v["active"].as_bool(), v["busy"].as_bool(), v["code"].as_str()), (serde_json::Value::Null, Some(false), Some(false), Some("waiting")));
    let version = v["version"].as_u64().unwrap();
    // Nothing changes: the wait runs out with the same version
    let started = std::time::Instant::now();
    let a = l.call("GET", &format!("/__launcher/wheel?after={version}&wait=1"), "").await;
    assert_eq!(json(&a)["version"].as_u64(), Some(version));
    assert!(started.elapsed() >= Duration::from_millis(900), "{:?}", started.elapsed());
    // A wheel plugged in while the page waits ends the wait with its name
    let plug = Arc::clone(&l.plugged);
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(150)).await;
        plug.lock().unwrap().push("Logitech G923".to_owned());
    });
    let a = l.call("GET", &format!("/__launcher/wheel?after={version}&wait=10"), "").await;
    let v = json(&a);
    assert_eq!((v["device"].as_str(), v["version"].as_u64()), (Some("Logitech G923"), Some(version + 1)));
}
