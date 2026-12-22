//! "Download all" (`lc_desktop::offline`, `/__launcher/offline`) against a stand-in site on loopback: a run cut short and
//! started again keeps whole files only, a cancelled one leaves nothing half written, a full disk refuses it, four files
//! come at once at most, removing keeps the pages and the export, the call is guarded like every other, and hosted files
//! are answered so that the browser keeps no copy of its own.

mod common;

use futures_util::FutureExt;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::http::{HeaderValue, Method, Request, StatusCode, header};
use axum::response::{IntoResponse, Response};
use common::{Answer, Game, TempDir, game, raw};
use lc_desktop::api::{AppApi, LauncherApi};
use lc_desktop::jobs::Jobs;
use lc_desktop::mirror::{Mirror, MirrorConfig, SiteCache};
use lc_desktop::offline::{KEEP_FREE_BYTES, OfflineContent, PARALLEL, Phase, Reason, Refusal, Status};
use lc_desktop::server::{Services, Site};
use lc_desktop::session::Session;
use lc_desktop::toolchain::Toolchain;

const CAR: &str = "/cars/a/model/a.glb";
const TRACK: &str = "/tracks/b/track_data.json";
const SONG: &str = "/music/c.mp3";

/// What a path on the stand-in site does.
#[derive(Clone)]
enum Act {
    /// A file, with its length, an ETag and `X-File-Size`
    File(Vec<u8>),
    /// Half of the file, then the connection is cut
    Cut(Vec<u8>),
    /// The first half, then nothing more
    Stuck(Vec<u8>),
}

#[derive(Default)]
struct SiteState {
    paths: Mutex<HashMap<String, Act>>,
    seen: Mutex<Vec<(Method, String)>>,
    at_once: AtomicUsize,
    most_at_once: AtomicUsize,
}

struct Upstream {
    origin: String,
    state: Arc<SiteState>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Upstream {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Upstream {
    async fn start() -> Self {
        let state = Arc::new(SiteState::default());
        let app = axum::Router::new().fallback(answer).with_state(Arc::clone(&state));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Self { origin, state, task }
    }

    fn set(&self, path: &str, act: Act) {
        self.state.paths.lock().unwrap().insert(path.to_owned(), act);
    }

    fn asked(&self, method: &Method, path: &str) -> usize {
        self.state.seen.lock().unwrap().iter().filter(|(m, p)| m == method && p == path).count()
    }

    fn gets(&self) -> usize {
        self.state.seen.lock().unwrap().iter().filter(|(m, _)| m == Method::GET).count()
    }
}

fn etag(body: &[u8]) -> String {
    format!("\"{}-{}\"", body.len(), body.first().copied().unwrap_or_default())
}

async fn answer(State(st): State<Arc<SiteState>>, req: Request<Body>) -> Response {
    let (method, path) = (req.method().clone(), req.uri().path().to_owned());
    st.seen.lock().unwrap().push((method.clone(), path.clone()));
    let act = st.paths.lock().unwrap().get(&path).cloned();
    let Some(act) = act else {
        return (StatusCode::NOT_FOUND, [(header::CACHE_CONTROL, "no-store")], "not here").into_response();
    };
    let (Act::File(body) | Act::Cut(body) | Act::Stuck(body)) = &act;
    let tag = etag(body);
    if req.headers().get(header::IF_NONE_MATCH).is_some_and(|v| v.as_bytes() == tag.as_bytes()) {
        return (StatusCode::NOT_MODIFIED, [(header::ETAG, tag)]).into_response();
    }
    let len = body.len();
    let half = Bytes::from(body[..len / 2].to_vec());
    let stream = match (&method, act.clone()) {
        (&Method::HEAD, _) => Body::empty(),
        (_, Act::File(body)) => {
            // Held a moment, so that downloads overlap
            let now = st.at_once.fetch_add(1, Ordering::SeqCst) + 1;
            st.most_at_once.fetch_max(now, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(60)).await;
            st.at_once.fetch_sub(1, Ordering::SeqCst);
            Body::from(body)
        }
        (_, Act::Cut(_)) => Body::from_stream(futures_util::stream::unfold(0u8, move |step| {
            let half = half.clone();
            async move {
                match step {
                    0 => Some((Ok(half), 1)),
                    1 => {
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        Some((Err(std::io::Error::other("cut")), 2))
                    }
                    _ => None,
                }
            }
        })),
        (_, Act::Stuck(_)) => Body::from_stream(futures_util::stream::unfold(0u8, move |step| {
            let half = half.clone();
            async move {
                match step {
                    0 => Some((Ok::<_, std::io::Error>(half), 1)),
                    _ => std::future::pending().await,
                }
            }
        })),
    };
    let mut res = Response::new(stream);
    let h = res.headers_mut();
    h.insert(header::ETAG, HeaderValue::from_str(&tag).unwrap());
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=0, must-revalidate"));
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(len));
    h.insert("x-file-size", HeaderValue::from(len));
    res
}

fn config(up: &Upstream, cache: &Path, offline: bool) -> MirrorConfig {
    let mut c = MirrorConfig::new(up.origin.clone(), Some(SiteCache::open_dir(cache).unwrap()), offline);
    c.allow_insecure_upstream = true;
    c.down_for = Duration::from_millis(100);
    c.notify = Arc::new(|_: &str| {});
    c
}

/// A "Download all" over `cache`, the disk as `free` says.
fn offline_with(up: &Upstream, cache: &Path, free: Arc<AtomicU64>) -> Arc<OfflineContent> {
    let mirror = Arc::new(Mirror::new(config(up, cache, false)).unwrap());
    OfflineContent::with_free_space(mirror, Arc::new(move |_| Ok(free.load(Ordering::SeqCst)))).expect("a cache")
}

fn plenty() -> Arc<AtomicU64> {
    Arc::new(AtomicU64::new(1 << 40))
}

async fn until(o: &OfflineContent, what: impl Fn(&Status) -> bool) -> Status {
    let started = Instant::now();
    loop {
        let s = o.status().await;
        if what(&s) {
            return s;
        }
        assert!(started.elapsed() < Duration::from_secs(30), "still {s:?}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

async fn settled(o: &OfflineContent) -> Status {
    until(o, |s| !matches!(s.phase, Phase::Checking | Phase::Downloading)).await
}

fn paths(list: &[&str]) -> Vec<String> {
    list.iter().map(|p| (*p).to_owned()).collect()
}

fn bytes(len: usize, fill: u8) -> Vec<u8> {
    vec![fill; len]
}

/// The kept file of `url_path`, when it is there.
fn kept(cache: &Path, url_path: &str) -> Option<Vec<u8>> {
    std::fs::read(cache.join("files").join(url_path.trim_start_matches('/'))).ok()
}

fn temporaries(cache: &Path) -> usize {
    std::fs::read_dir(cache.join("tmp")).map_or(0, Iterator::count)
}

#[tokio::test]
async fn a_cut_run_started_again_keeps_whole_files_only() {
    let up = Upstream::start().await;
    let (car, track, song) = (bytes(100_000, b'a'), bytes(2_000, b'b'), bytes(30_000, b'c'));
    up.set(CAR, Act::Cut(car.clone()));
    up.set(TRACK, Act::File(track.clone()));
    up.set(SONG, Act::File(song.clone()));
    let dir = TempDir::new("offline");
    let o = offline_with(&up, &dir.0, plenty());

    o.plan(paths(&[CAR, TRACK, SONG, "/cars/a/gone.png", CAR])).unwrap();
    let s = settled(&o).await;
    assert_eq!((s.phase, s.files, s.bytes, s.missing), (Phase::Ready, 3, 132_000, 1), "{s:?}");
    assert_eq!(up.gets(), 0, "nothing is downloaded by the check");

    o.start().unwrap();
    let s = settled(&o).await;
    assert_eq!((s.phase, s.reason), (Phase::Failed, Some(Reason::Offline)), "{s:?}");
    assert_eq!(up.asked(&Method::GET, CAR), 4, "asked again three times");
    assert_eq!(kept(&dir.0, CAR), None, "half a file is never kept");
    assert_eq!(temporaries(&dir.0), 0);
    for (p, whole) in [(TRACK, &track), (SONG, &song)] {
        assert!(kept(&dir.0, p).is_none_or(|b| b == *whole), "{p} is whole or not there");
    }

    // The site answers whole again: the same plan goes on, and nothing kept comes twice
    up.set(CAR, Act::File(car.clone()));
    let fetched = (up.asked(&Method::GET, TRACK), up.asked(&Method::GET, SONG));
    o.start().unwrap();
    let s = settled(&o).await;
    assert_eq!((s.phase, s.failed, s.done == s.files), (Phase::Done, 0, true), "{s:?}");
    assert_eq!((kept(&dir.0, CAR), kept(&dir.0, TRACK), kept(&dir.0, SONG)), (Some(car), Some(track.clone()), Some(song)));
    assert_eq!((up.asked(&Method::GET, TRACK).max(1), up.asked(&Method::GET, SONG).max(1)), (fetched.0.max(1), fetched.1.max(1)));
    assert_eq!((s.kept.files, s.kept.bytes), (3, 132_000));

    // Everything current: the next check has nothing to download
    let before = up.gets();
    o.plan(paths(&[CAR, TRACK, SONG])).unwrap();
    let s = settled(&o).await;
    assert_eq!((s.phase, s.files, s.bytes), (Phase::Done, 0, 0), "{s:?}");
    assert_eq!(up.gets(), before);
}

#[tokio::test]
async fn a_cancelled_run_leaves_nothing_half_written() {
    let up = Upstream::start().await;
    let car = bytes(100_000, b'a');
    up.set(CAR, Act::Stuck(car.clone()));
    let dir = TempDir::new("offline");
    let o = offline_with(&up, &dir.0, plenty());
    o.plan(paths(&[CAR])).unwrap();
    assert_eq!(settled(&o).await.phase, Phase::Ready);
    o.start().unwrap();
    until(&o, |s| s.bytes_done > 0).await;
    assert_eq!(o.plan(paths(&[CAR])), Err(Refusal::Busy));
    assert_eq!(o.start(), Err(Refusal::Busy));
    assert!(matches!(o.remove().await, Err(Refusal::Busy)));

    o.cancel();
    let s = o.status().await;
    assert_eq!((s.phase, s.resumable), (Phase::Cancelled, true), "the download can go on");
    let started = Instant::now();
    while temporaries(&dir.0) > 0 {
        assert!(started.elapsed() < Duration::from_secs(10), "the unfinished file stays");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(kept(&dir.0, CAR), None);

    up.set(CAR, Act::File(car.clone()));
    o.start().unwrap();
    assert_eq!(settled(&o).await.phase, Phase::Done);
    assert_eq!(kept(&dir.0, CAR), Some(car));
}

#[test]
fn nothing_starts_while_the_files_are_removed() {
    // One blocking thread, held: the removal can't run until it is let go
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().max_blocking_threads(1).build().unwrap();
    runtime.block_on(async {
        let up = Upstream::start().await;
        let dir = TempDir::new("offline");
        let o = offline_with(&up, &dir.0, plenty());
        let (go, wait) = std::sync::mpsc::channel::<()>();
        let held = tokio::task::spawn_blocking(move || wait.recv());
        // The page that asked goes away at once
        assert!(o.remove().now_or_never().is_none());
        assert!(o.running(), "the data folder stays where it is");
        assert_eq!(o.plan(paths(&[CAR])), Err(Refusal::Busy));
        assert_eq!(o.start(), Err(Refusal::Busy));
        assert!(matches!(o.remove().now_or_never(), Some(Err(Refusal::Busy))));
        o.cancel();
        assert!(o.running(), "a cancel is for a download");
        go.send(()).unwrap();
        held.await.unwrap().unwrap();
        until(&o, |_| !o.running()).await;
        assert_eq!(o.plan(paths(&[CAR])), Ok(()));
    });
}

#[tokio::test]
async fn a_full_disk_refuses_the_run() {
    let up = Upstream::start().await;
    up.set(CAR, Act::File(bytes(100_000, b'a')));
    let dir = TempDir::new("offline");
    let free = Arc::new(AtomicU64::new(KEEP_FREE_BYTES + 99_999));
    let o = offline_with(&up, &dir.0, Arc::clone(&free));
    o.plan(paths(&[CAR])).unwrap();
    let s = settled(&o).await;
    assert_eq!((s.phase, s.free, s.keep_free), (Phase::Ready, Some(KEEP_FREE_BYTES + 99_999), KEEP_FREE_BYTES));

    assert_eq!(o.start(), Err(Refusal::Space));
    let s = o.status().await;
    assert_eq!((s.phase, s.reason), (Phase::Failed, Some(Reason::Space)));
    assert_eq!((up.gets(), kept(&dir.0, CAR)), (0, None));

    // Room made: the same plan starts
    free.store(KEEP_FREE_BYTES + 100_000, Ordering::SeqCst);
    o.start().unwrap();
    assert_eq!(settled(&o).await.phase, Phase::Done);
}

#[tokio::test]
async fn four_files_come_at_once_at_most() {
    let up = Upstream::start().await;
    let list: Vec<String> = (0..16).map(|i| format!("/lc26/textures/{i}.png")).collect();
    for p in &list {
        up.set(p, Act::File(bytes(100, b'x')));
    }
    let dir = TempDir::new("offline");
    let o = offline_with(&up, &dir.0, plenty());
    o.plan(list).unwrap();
    assert_eq!(settled(&o).await.phase, Phase::Ready);
    o.start().unwrap();
    assert_eq!(settled(&o).await.done, 16);
    let most = up.state.most_at_once.load(Ordering::SeqCst);
    assert!((2..=PARALLEL).contains(&most), "{most} at once");
}

/// A launcher over `g` mirroring `up` into `cache`, and the session cookie of its window.
async fn launcher(g: &Game, up: &Upstream, cache: &Path, offline: bool) -> (common::Running, String) {
    let mut c = config(up, cache, offline);
    c.header_timeout = Duration::from_secs(5);
    let site = Site::new(c).unwrap();
    let import_dir = g.root.0.join("import");
    let mods_dir = g.mods.clone();
    let tc = Arc::new(Toolchain::for_this_computer(g.root.0.join("toolchain")).unwrap());
    let session_slot: Arc<Mutex<Option<Arc<Session>>>> = Arc::default();
    let slot = Arc::clone(&session_slot);
    let run = common::start_with_services(g, false, move |port| {
        let session = Arc::new(Session::new(port));
        *slot.lock().unwrap() = Some(Arc::clone(&session));
        let jobs = Arc::new(Jobs::new(import_dir.clone(), mods_dir, None, tc));
        let mut app = AppApi::new(BTreeMap::new());
        app.offline = OfflineContent::new(Arc::clone(&site.mirror));
        let api = Arc::new(LauncherApi::new(Arc::clone(&session), import_dir, jobs, Some(app)));
        Services { site: Some(site), session: Some(session), api: Some(api), ..Services::default() }
    })
    .await;
    let session = session_slot.lock().unwrap().clone().unwrap();
    let url = session.open_url(&format!("http://127.0.0.1:{}", run.port));
    let path = url.split_once(&format!("{}", run.port)).unwrap().1.to_owned();
    let opened = request(run.port, "GET", &path, &[], "").await;
    let cookie = opened.header("set-cookie").expect("the session cookie").split(';').next().unwrap().to_owned();
    (run, cookie)
}

async fn request(port: u16, method: &str, path: &str, headers: &[(&str, &str)], body: &str) -> Answer {
    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Length: {}\r\n", body.len());
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    req.push_str("\r\n");
    req.push_str(body);
    raw(port, &req).await
}

/// A call as the game's page makes it.
async fn call(port: u16, cookie: &str, method: &str, body: &str) -> Answer {
    let origin = format!("http://127.0.0.1:{port}");
    let h = [("X-LibreCorsa-Launcher", "1"), ("Cookie", cookie), ("Origin", origin.as_str()), ("Sec-Fetch-Site", "same-origin"), ("Content-Type", "application/json")];
    let h = if method == "GET" { &h[..4] } else { &h[..] };
    request(port, method, "/__launcher/offline", h, body).await
}

fn json(a: &Answer) -> serde_json::Value {
    serde_json::from_slice(&a.body).unwrap_or_else(|e| panic!("{e}: {}", a.text()))
}

#[tokio::test]
async fn the_call_is_guarded_and_removing_keeps_the_pages_and_the_export() {
    let g = game();
    let up = Upstream::start().await;
    let car = bytes(5_000, b'a');
    up.set(CAR, Act::File(car.clone()));
    up.set("/play", Act::File(b"<h1>live</h1>".to_vec()));
    let cache: PathBuf = g.root.0.join("cache");
    let (run, cookie) = launcher(&g, &up, &cache, false).await;
    let port = run.port;
    let origin = format!("http://127.0.0.1:{port}");

    let identity = json(&request(port, "GET", "/__launcher", &[], "").await);
    assert!(identity["features"].as_array().unwrap().iter().any(|f| f == "keeps-files"), "{identity}");

    // Every check the other calls pass through
    let plan = format!(r#"{{"action":"plan","files":["{CAR}"]}}"#);
    let good = [("X-LibreCorsa-Launcher", "1"), ("Cookie", cookie.as_str()), ("Origin", origin.as_str()), ("Content-Type", "application/json")];
    for (name, value, why) in [
        ("X-LibreCorsa-Launcher", "0", "forbidden"),
        ("Cookie", "librecorsa_launcher=no", "session"),
        ("Origin", "http://localhost:1", "forbidden"),
    ] {
        let h: Vec<_> = good.iter().map(|(k, v)| if *k == name { (*k, value) } else { (*k, *v) }).collect();
        let a = request(port, "POST", "/__launcher/offline", &h, &plan).await;
        assert_eq!((a.status, json(&a)["code"].as_str()), (403, Some(why)), "{name}: {}", a.text());
    }
    let mut h = good.to_vec();
    h.push(("Sec-Fetch-Site", "cross-site"));
    assert_eq!(request(port, "POST", "/__launcher/offline", &h, &plan).await.status, 403);
    assert_eq!(request(port, "GET", "/__launcher/offline", &[("X-LibreCorsa-Launcher", "1")], "").await.status, 403);
    assert_eq!(up.asked(&Method::HEAD, CAR), 0, "a refused call asks the site nothing");

    // What isn't a hosted file, and what isn't the JSON expected
    let a = call(port, &cookie, "POST", r#"{"action":"plan","files":["/play"]}"#).await;
    assert_eq!((a.status, json(&a)["code"].as_str()), (400, Some("files")), "{}", a.text());
    assert_eq!(call(port, &cookie, "POST", r#"{"action":"plan","files":[],"site":"x"}"#).await.status, 400);
    assert_eq!(call(port, &cookie, "POST", r#"{"action":"eat"}"#).await.status, 400);
    let a = call(port, &cookie, "POST", r#"{"action":"start"}"#).await;
    assert_eq!((a.status, json(&a)["code"].as_str()), (409, Some("state")));

    // A page is kept as it was; a hosted file is kept too, and the browser is told to keep none
    assert_eq!(request(port, "GET", "/play", &[], "").await.header("cache-control"), Some("no-cache"));
    assert_eq!(call(port, &cookie, "POST", &plan).await.status, 200);
    let wait = async |phase: &str| {
        let started = Instant::now();
        loop {
            let s = json(&call(port, &cookie, "GET", "").await);
            if s["phase"] == phase {
                return s;
            }
            assert!(started.elapsed() < Duration::from_secs(30), "{s}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    let s = wait("ready").await;
    assert_eq!((s["files"].as_u64(), s["bytes"].as_u64(), s["canDownload"].as_bool()), (Some(1), Some(5_000), Some(true)));
    assert_eq!(call(port, &cookie, "POST", r#"{"action":"start"}"#).await.status, 200);
    let s = wait("done").await;
    assert_eq!((s["kept"]["files"].as_u64(), s["kept"]["bytes"].as_u64()), (Some(1), Some(5_000)));
    let served = request(port, "GET", CAR, &[], "").await;
    assert_eq!((served.status, served.header("cache-control"), served.body.len()), (200, Some("no-store"), 5_000));
    let again = request(port, "GET", CAR, &[("If-None-Match", &etag(&car))], "").await;
    assert_eq!((again.status, again.header("cache-control")), (304, Some("no-store")));

    let s = json(&call(port, &cookie, "POST", r#"{"action":"remove"}"#).await);
    assert_eq!((s["phase"].as_str(), s["kept"]["files"].as_u64()), (Some("idle"), Some(0)));
    assert_eq!(kept(&cache, CAR), None);
    assert_eq!(kept(&cache, "/play.html"), Some(b"<h1>live</h1>".to_vec()), "the pages stay");
    assert!(g.game.join("play.html").is_file(), "the export stays");
    // Removed, so the site is asked again
    let before = up.asked(&Method::GET, CAR);
    assert_eq!(request(port, "GET", CAR, &[], "").await.body, car);
    assert_eq!(up.asked(&Method::GET, CAR), before + 1);
}

#[tokio::test]
async fn offline_downloads_nothing() {
    let g = game();
    let up = Upstream::start().await;
    let cache: PathBuf = g.root.0.join("cache");
    let (run, cookie) = launcher(&g, &up, &cache, true).await;
    let s = json(&call(run.port, &cookie, "GET", "").await);
    assert_eq!(s["canDownload"].as_bool(), Some(false));
    let a = call(run.port, &cookie, "POST", &format!(r#"{{"action":"plan","files":["{CAR}"]}}"#)).await;
    assert_eq!((a.status, json(&a)["code"].as_str()), (409, Some("offline")));
    assert!(up.state.seen.lock().unwrap().is_empty());
}
