//! The launcher's API under `/__launcher/` over real HTTP, as the game's page calls it: the session handed out by the
//! one-time open address, the header, Origin and `Sec-Fetch-Site` checks, the JSON bodies, an archive put in the import
//! folder, the app's paths, and the identity's `imports`/`session`.

mod common;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use common::{Answer, game, raw};
use lc_desktop::api::{AppApi, LauncherApi};
use lc_desktop::jobs::Jobs;
use lc_desktop::lifetime::Lifetime;
use lc_desktop::server::Services;
use lc_desktop::session::Session;
use lc_desktop::toolchain::Toolchain;

struct Launcher {
    port: u16,
    cookie: String,
    import_dir: PathBuf,
    opened: Arc<Mutex<Vec<PathBuf>>>,
    life: Arc<Lifetime>,
    _run: common::Running,
    _game: common::Game,
}

async fn launcher(with_app: bool) -> Launcher {
    let g = game();
    let import_dir = g.root.0.join("import");
    let mods_dir = g.mods.clone();
    let tc = Arc::new(Toolchain::for_this_computer(g.root.0.join("toolchain")).unwrap());
    let opened = Arc::new(Mutex::new(Vec::new()));
    let life = Arc::new(Lifetime::new(true, None, None));
    let session_slot: Arc<Mutex<Option<Arc<Session>>>> = Arc::default();
    let (slot, imp, seen, l) = (Arc::clone(&session_slot), import_dir.clone(), Arc::clone(&opened), Arc::clone(&life));
    let run = common::start_with_services(&g, false, move |port| {
        let session = Arc::new(Session::new(port));
        *slot.lock().unwrap() = Some(Arc::clone(&session));
        let jobs = Arc::new(Jobs::new(imp.clone(), mods_dir.clone(), None, tc));
        let app = with_app.then(|| {
            let mut app = AppApi::new(BTreeMap::from([("mods".to_owned(), mods_dir.clone()), ("import".to_owned(), imp.clone())]));
            app.open = Arc::new(move |d: &Path| {
                seen.lock().unwrap().push(d.to_path_buf());
                Ok(())
            });
            app.life = Some(l);
            app
        });
        let api = Arc::new(LauncherApi::new(Arc::clone(&session), imp, jobs, app));
        Services { session: Some(session), api: Some(api), ..Services::default() }
    })
    .await;
    let port = run.port;
    let session = session_slot.lock().unwrap().clone().unwrap();
    // The window the launcher opens spends its one-time code for the cookie
    let url = session.open_url(&format!("http://127.0.0.1:{port}"));
    let path = url.split_once(&format!("{port}")).unwrap().1.to_owned();
    let opened_page = get(port, &path, &[]).await;
    assert_eq!((opened_page.status, opened_page.header("location")), (303, Some("/play")));
    let set = opened_page.header("set-cookie").expect("the session cookie").to_owned();
    assert!(set.contains("HttpOnly") && set.contains("SameSite=Strict") && set.contains("Path=/"), "{set}");
    let cookie = set.split(';').next().unwrap().to_owned();
    // Spent: a second use sets nothing (and ends the session; that's tested in the module)
    Launcher { port, cookie, import_dir, opened, life, _run: run, _game: g }
}

async fn get(port: u16, path: &str, headers: &[(&str, &str)]) -> Answer {
    request(port, "GET", path, headers, b"").await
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

    async fn upload(&self, name: &str, body: &[u8]) -> Answer {
        let origin = self.origin();
        let h = [("X-LibreCorsa-Launcher", "1"), ("Cookie", self.cookie.as_str()), ("Origin", origin.as_str()), ("Content-Type", "application/octet-stream"), ("X-LibreCorsa-File", name)];
        request(self.port, "POST", "/__launcher/import-file", &h, body).await
    }
}

fn json(a: &Answer) -> serde_json::Value {
    serde_json::from_slice(&a.body).unwrap_or_else(|e| panic!("{e}: {}", a.text()))
}

fn code(a: &Answer) -> String {
    json(a)["code"].as_str().unwrap_or_default().to_owned()
}

fn isolated(a: &Answer) {
    assert_eq!(a.count("cross-origin-opener-policy"), 1);
    assert_eq!(a.header("cross-origin-embedder-policy"), Some("require-corp"));
    assert_eq!(a.header("cross-origin-resource-policy"), Some("same-origin"));
}

#[tokio::test]
async fn identity_says_imports_and_whether_the_window_holds_the_session() {
    let l = launcher(false).await;
    let without = json(&get(l.port, "/__launcher", &[]).await);
    assert_eq!((without["imports"].as_bool(), without["session"].as_bool()), (Some(true), Some(false)));
    let with = json(&get(l.port, "/__launcher", &[("Cookie", &l.cookie)]).await);
    assert_eq!(with["session"].as_bool(), Some(true));
}

#[tokio::test]
async fn every_call_is_checked() {
    let l = launcher(false).await;
    let origin = l.origin();
    // No header
    let a = get(l.port, "/__launcher/imports", &[("Cookie", &l.cookie)]).await;
    assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()));
    isolated(&a);
    // No session
    let a = get(l.port, "/__launcher/imports", &[("X-LibreCorsa-Launcher", "1")]).await;
    assert_eq!((a.status, code(&a)), (403, "session".to_owned()));
    // Another site's fetch
    let a = get(l.port, "/__launcher/imports", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie), ("Sec-Fetch-Site", "cross-site")]).await;
    assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()));
    // A POST from another origin
    let a = request(l.port, "POST", "/__launcher/convert/cancel", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie), ("Origin", "http://localhost:1")], b"").await;
    assert_eq!((a.status, code(&a)), (403, "forbidden".to_owned()));
    // A method the path doesn't take
    let a = request(l.port, "PUT", "/__launcher/imports", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie), ("Origin", &origin)], b"").await;
    assert_eq!((a.status, a.header("allow"), code(&a)), (405, Some("GET"), "method".to_owned()));
    // The app's paths aren't here without the app
    let a = l.call("GET", "/__launcher/update", "").await;
    assert_eq!((a.status, code(&a)), (404, "not-found".to_owned()));
}

#[tokio::test]
async fn the_imports_list_and_the_jobs() {
    let l = launcher(false).await;
    let a = l.call("GET", "/__launcher/imports", "").await;
    assert_eq!(a.status, 200, "{}", a.text());
    assert_eq!(a.header("cache-control"), Some("no-store"));
    assert_eq!(a.header("content-security-policy"), Some("sandbox; default-src 'none'"));
    let v = json(&a);
    assert_eq!(v["features"], serde_json::json!(["items", "upload", "lines", "test", "options", "inspect", "update"]));
    assert_eq!(v["converter"], serde_json::json!({"available": false}));
    assert!(v["folders"].is_array() && v["job"].is_null() && v["toolchain"].is_object(), "{v}");
    assert_eq!(v["older"], serde_json::json!([]));
    assert_eq!(v["importDir"].as_str(), Some(l.import_dir.to_str().unwrap()));

    // Nothing runs to cancel
    let a = l.call("POST", "/__launcher/convert/cancel", "").await;
    assert_eq!((a.status, code(&a)), (409, "idle".to_owned()));
    // Bodies: JSON only, no unknown fields, not too big
    let a = request(l.port, "POST", "/__launcher/convert", &[("X-LibreCorsa-Launcher", "1"), ("Cookie", &l.cookie), ("Origin", &l.origin()), ("Content-Type", "text/plain")], b"{}").await;
    assert_eq!((a.status, code(&a)), (415, "content-type".to_owned()));
    let a = l.call("POST", "/__launcher/convert", r#"{"folder":"x","nope":1}"#).await;
    assert_eq!((a.status, code(&a)), (400, "body".to_owned()));
    let a = l.call("POST", "/__launcher/test", &format!(r#"{{"package":"{}"}}"#, "x".repeat(5000))).await;
    assert_eq!((a.status, code(&a)), (400, "body".to_owned()));
    let a = l.call("POST", "/__launcher/convert", &format!(r#"{{"folder":"{}"}}"#, "x".repeat(70_000))).await;
    assert_eq!((a.status, code(&a)), (400, "body".to_owned()));
    for (path, body) in [("convert", r#"{"folder":"x","options":{"argv":["x"]}}"#), ("inspect", r#"{"folder":"x","lines":"good"}"#), ("convert/update", r#"{"packages":"a.b"}"#)] {
        let a = l.call("POST", &format!("/__launcher/{path}"), body).await;
        assert_eq!((a.status, code(&a)), (400, "body".to_owned()), "{path} {body}");
    }
    let a = l.call("GET", "/__launcher/inspect", "").await;
    assert_eq!((a.status, a.header("allow")), (405, Some("POST")));
    // No converter in this launcher; a car's choices, its 128 liveries among them, are a body it takes
    let liveries = vec![format!("\"{}\"", "x".repeat(200)); 128].join(",");
    let chosen = format!(r#"{{"folder":"x","item":"","options":{{"class":"gt3","skins":[{liveries}]}}}}"#);
    for (path, body) in [("convert", r#"{"folder":"x"}"#), ("convert", chosen.as_str()), ("inspect", chosen.as_str()), ("convert/update", "{}"), ("convert/update", r#"{"packages":null}"#)] {
        let a = l.call("POST", &format!("/__launcher/{path}"), body).await;
        assert_eq!((a.status, code(&a)), (404, "no-converter".to_owned()), "{path}");
    }
    // The toolchain's body is optional
    let a = l.call("GET", "/__launcher/convert", "").await;
    assert_eq!(a.status, 200);
    assert!(json(&a)["toolchain"].is_object());
}

#[tokio::test]
async fn an_archive_is_put_in_the_import_folder() {
    let l = launcher(false).await;
    let mut zip = b"PK\x03\x04".to_vec();
    zip.extend_from_slice(&[0u8; 200]);
    let a = l.upload("my%20car.zip", &zip).await;
    assert_eq!(a.status, 201, "{}", a.text());
    assert_eq!(json(&a)["name"], "my car.zip");
    assert_eq!(std::fs::read(l.import_dir.join("my car.zip")).unwrap(), zip);
    // The name is taken: the next is "(2)"
    let a = l.upload("my%20car.zip", &zip).await;
    assert_eq!(json(&a)["name"], "my car (2).zip");
    // Not an archive, or a name the folder doesn't take
    let a = l.upload("notes.zip", b"hello world").await;
    assert_eq!((a.status, code(&a)), (415, "not-archive".to_owned()));
    for bad in ["README.txt", "..%2Fx.zip", "a%2Fb.zip", ""] {
        let a = l.upload(bad, &zip).await;
        assert_eq!((a.status, code(&a)), (400, "bad-name".to_owned()), "{bad}");
    }
    // No half-written file is ever left behind
    let names: Vec<String> = std::fs::read_dir(&l.import_dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert!(names.iter().all(|n| !n.ends_with(".part")), "{names:?}");
}

#[tokio::test]
async fn an_upload_the_browser_gives_up_on_leaves_nothing() {
    use tokio::io::AsyncWriteExt;
    let l = launcher(false).await;
    let parts = |d: &Path| -> Vec<String> {
        std::fs::read_dir(d).map_or_else(|_| Vec::new(), |r| r.map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).filter(|n| n.ends_with(".part")).collect())
    };
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", l.port)).await.unwrap();
    let head = format!(
        "POST /__launcher/import-file HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nX-LibreCorsa-Launcher: 1\r\nCookie: {c}\r\nOrigin: http://127.0.0.1:{p}\r\nContent-Type: application/octet-stream\r\nX-LibreCorsa-File: big.zip\r\nContent-Length: 10000000\r\n\r\n",
        p = l.port,
        c = l.cookie
    );
    s.write_all(head.as_bytes()).await.unwrap();
    let mut chunk = b"PK\x03\x04".to_vec();
    chunk.resize(64 * 1024, 0);
    s.write_all(&chunk).await.unwrap();
    // The hidden file is being written, then the browser goes away
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while parts(&l.import_dir).is_empty() {
        assert!(std::time::Instant::now() < deadline, "the upload never started");
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    drop(s);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !parts(&l.import_dir).is_empty() {
        assert!(std::time::Instant::now() < deadline, "left behind: {:?}", parts(&l.import_dir));
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    // And the next upload isn't kept waiting
    let mut zip = b"PK\x03\x04".to_vec();
    zip.extend_from_slice(&[0u8; 64]);
    assert_eq!(l.upload("next.zip", &zip).await.status, 201);
    assert!(!l.import_dir.join("big.zip").exists());
}

#[test]
fn an_upload_cut_off_by_the_server_stopping_leaves_nothing() {
    use std::io::Write;
    // The handler is dropped mid-way, at its await, with no error ever reaching it
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
    let l = rt.block_on(launcher(false));
    let parts = |d: &Path| -> Vec<String> {
        std::fs::read_dir(d).map_or_else(|_| Vec::new(), |r| r.map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).filter(|n| n.ends_with(".part")).collect())
    };
    let mut s = std::net::TcpStream::connect(("127.0.0.1", l.port)).unwrap();
    let head = format!(
        "POST /__launcher/import-file HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nX-LibreCorsa-Launcher: 1\r\nCookie: {c}\r\nOrigin: http://127.0.0.1:{p}\r\nContent-Type: application/octet-stream\r\nX-LibreCorsa-File: big.zip\r\nContent-Length: 10000000\r\n\r\n",
        p = l.port,
        c = l.cookie
    );
    s.write_all(head.as_bytes()).unwrap();
    let mut chunk = b"PK\x03\x04".to_vec();
    chunk.resize(64 * 1024, 0);
    s.write_all(&chunk).unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while parts(&l.import_dir).is_empty() {
        assert!(std::time::Instant::now() < deadline, "the upload never started");
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    // The browser is still there; the server goes
    rt.shutdown_timeout(std::time::Duration::from_secs(5));
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !parts(&l.import_dir).is_empty() {
        assert!(std::time::Instant::now() < deadline, "left behind: {:?}", parts(&l.import_dir));
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(!l.import_dir.join("big.zip").exists());
    drop(s);
}

#[tokio::test]
async fn the_apps_paths() {
    let l = launcher(true).await;
    let a = l.call("POST", "/__launcher/open-folder", r#"{"folder":"import"}"#).await;
    assert_eq!(a.status, 200, "{}", a.text());
    assert_eq!(*l.opened.lock().unwrap(), vec![l.import_dir.clone()]);
    assert!(l.import_dir.is_dir());
    let a = l.call("POST", "/__launcher/open-folder", r#"{"folder":"/etc"}"#).await;
    assert_eq!((a.status, code(&a)), (400, "bad-folder".to_owned()));

    // A page's beat needs no session, but still the header and the Origin
    let origin = l.origin();
    let beat = |page: &str| format!(r#"{{"page":"{page}","closing":false}}"#);
    let a = request(l.port, "POST", "/__launcher/alive", &[("X-LibreCorsa-Launcher", "1"), ("Origin", &origin), ("Content-Type", "application/json")], beat("page-0001").as_bytes()).await;
    assert_eq!(a.status, 204, "{}", a.text());
    assert!(l.life.has_page("page-0001"));
    let a = request(l.port, "POST", "/__launcher/alive", &[("Origin", &origin), ("Content-Type", "application/json")], beat("page-0002").as_bytes()).await;
    assert_eq!(a.status, 403);
    let a = l.call("POST", "/__launcher/alive", &beat("bad id!")).await;
    assert_eq!((a.status, code(&a)), (400, "body".to_owned()));

    // Parts this launcher has none of
    for p in ["/__launcher/update", "/__launcher/steam", "/__launcher/data-folder", "/__launcher/ffb"] {
        let a = l.call("GET", p, "").await;
        assert_eq!((a.status, code(&a)), (404, "not-found".to_owned()), "{p}");
    }
    let a = l.call("POST", "/__launcher/update/restart", "").await;
    assert_eq!((a.status, code(&a)), (409, "not-ready".to_owned()));
}
