//! The site mirror and `/api` over real HTTP, against a stand-in site on loopback: pages kept and revalidated, Next's
//! build output never asked about again, a slow or missing site answered from the cache, then the export, then its 404
//! page, `--offline` never asking, cut downloads never kept, a 404 dropping the kept copy, the isolation headers once
//! on every answer, `/api` passed on with the launcher's origin and cookies taken care of, a WebSocket through `/api`,
//! and a plain-http or local site refused.

mod common;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::extract::ws::{Message as AxMessage, WebSocketUpgrade};
use axum::http::{HeaderMap, HeaderValue, Method, Request, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use common::{Answer, Game, Running, game, get, get_as, raw, raw_bytes, start_with_site};
use futures_util::{SinkExt, StreamExt};
use lc_desktop::mirror::{MirrorConfig, SiteCache};
use lc_desktop::server::Site;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

/// A request the stand-in site saw.
#[derive(Clone, Debug)]
struct Seen {
    method: Method,
    path: String,
    query: String,
    headers: HeaderMap,
}

impl Seen {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).and_then(|v| v.to_str().ok())
    }
}

/// What a path on the stand-in site does.
#[derive(Clone)]
enum Act {
    /// A file with an ETag (If-None-Match answered with 304)
    File(&'static str, &'static str),
    /// No head for 5 s
    Hang,
    /// This status, no body
    Status(u16),
    /// Half of 100,000 bytes, then the connection is cut (with or without a Content-Length)
    Cut(bool),
    /// 64 KiB, then another 64 KiB once released
    Halves(Arc<tokio::sync::Notify>),
}

#[derive(Default)]
struct SiteState {
    paths: BTreeMap<String, Act>,
    seen: Vec<Seen>,
    ws_origin: Option<String>,
    ws_cookie: Option<String>,
}

/// The stand-in site on a loopback port.
struct Upstream {
    origin: String,
    state: Arc<Mutex<SiteState>>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Upstream {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Upstream {
    async fn start() -> Self {
        let state = Arc::new(Mutex::new(SiteState::default()));
        let app = axum::Router::new()
            .route("/api/race/socket", axum::routing::any(socket))
            .route("/api/echo", axum::routing::any(echo))
            .route("/api/redirect", axum::routing::any(redirect))
            .fallback(files)
            .layer(middleware::from_fn_with_state(Arc::clone(&state), record))
            .with_state(Arc::clone(&state));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Self { origin, state, task }
    }

    fn set(&self, path: &str, act: Act) {
        self.state.lock().unwrap().paths.insert(path.to_owned(), act);
    }

    fn remove(&self, path: &str) {
        self.state.lock().unwrap().paths.remove(path);
    }

    fn seen(&self, path: &str) -> Vec<Seen> {
        self.state.lock().unwrap().seen.iter().filter(|s| path.is_empty() || s.path == path).cloned().collect()
    }

    /// Stops answering: connections are refused from now on.
    fn stop(&self) {
        self.task.abort();
    }
}

/// Every answer of the stand-in site carries isolation headers of its own, which must never reach the browser.
fn foreign_isolation(h: &mut HeaderMap) {
    h.insert("cross-origin-opener-policy", HeaderValue::from_static("unsafe-none"));
    h.insert("cross-origin-embedder-policy", HeaderValue::from_static("unsafe-none"));
    h.insert("cross-origin-resource-policy", HeaderValue::from_static("cross-origin"));
}

async fn record(State(st): State<Arc<Mutex<SiteState>>>, req: Request<Body>, next: Next) -> Response {
    let seen = Seen { method: req.method().clone(), path: req.uri().path().to_owned(), query: req.uri().query().unwrap_or_default().to_owned(), headers: req.headers().clone() };
    st.lock().unwrap().seen.push(seen);
    let mut res = next.run(req).await;
    if res.status() != StatusCode::SWITCHING_PROTOCOLS {
        foreign_isolation(res.headers_mut());
    }
    res
}

async fn files(State(st): State<Arc<Mutex<SiteState>>>, req: Request<Body>) -> Response {
    let act = st.lock().unwrap().paths.get(req.uri().path()).cloned();
    match act {
        Some(Act::File(body, etag)) => {
            if req.headers().get(header::IF_NONE_MATCH).is_some_and(|v| v.as_bytes() == etag.as_bytes()) {
                return (StatusCode::NOT_MODIFIED, [(header::ETAG, etag)]).into_response();
            }
            let ct = lc_desktop::server::content_type(req.uri().path()).unwrap_or("application/octet-stream");
            let len = body.len().to_string();
            let mut res = (StatusCode::OK, [(header::ETAG, etag), (header::CONTENT_TYPE, ct), (header::CONTENT_LENGTH, len.as_str())], body).into_response();
            res.headers_mut().insert("x-file-size", HeaderValue::from_str(&len).unwrap());
            if req.method() == Method::HEAD {
                *res.body_mut() = Body::empty();
            }
            res
        }
        Some(Act::Hang) => {
            tokio::time::sleep(Duration::from_secs(5)).await;
            StatusCode::OK.into_response()
        }
        Some(Act::Status(s)) => StatusCode::from_u16(s).unwrap().into_response(),
        Some(Act::Cut(sized)) => {
            // Half the file, a pause (so the head and the half reach the launcher), then the connection is cut
            let parts = futures_util::stream::unfold(0u8, |step| async move {
                match step {
                    0 => Some((Ok(Bytes::from(vec![b'x'; 50_000])), 1)),
                    1 => {
                        tokio::time::sleep(Duration::from_millis(200)).await;
                        Some((Err(std::io::Error::other("cut")), 2))
                    }
                    _ => None,
                }
            });
            let mut res = Response::new(Body::from_stream(parts));
            res.headers_mut().insert(header::ETAG, HeaderValue::from_static("\"cut\""));
            if sized {
                res.headers_mut().insert(header::CONTENT_LENGTH, HeaderValue::from_static("100000"));
            }
            res
        }
        Some(Act::Halves(release)) => {
            let parts = futures_util::stream::unfold(0u8, move |step| {
                let release = Arc::clone(&release);
                async move {
                    match step {
                        0 => Some((Ok::<_, std::io::Error>(Bytes::from(vec![b'a'; 64 << 10])), 1)),
                        1 => {
                            release.notified().await;
                            Some((Ok(Bytes::from(vec![b'b'; 64 << 10])), 2))
                        }
                        _ => None,
                    }
                }
            });
            let mut res = Response::new(Body::from_stream(parts));
            let h = res.headers_mut();
            h.insert(header::ETAG, HeaderValue::from_static("\"big1\""));
            h.insert(header::CONTENT_TYPE, HeaderValue::from_static("model/gltf-binary"));
            h.insert(header::CONTENT_LENGTH, HeaderValue::from(128u32 << 10));
            h.insert("x-file-size", HeaderValue::from(128u32 << 10));
            res
        }
        None => (StatusCode::NOT_FOUND, [(header::CONTENT_TYPE, "text/html; charset=utf-8"), (header::CACHE_CONTROL, "no-store")], "<h1>site 404</h1>").into_response(),
    }
}

/// `/api/echo`: the method and body back, with cookies to filter and a Cache-Control to pass on.
async fn echo(req: Request<Body>) -> Response {
    let method = req.method().to_string();
    let body = axum::body::to_bytes(req.into_body(), 1 << 20).await.unwrap();
    let mut res = (
        [(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "public, max-age=30")],
        serde_json::json!({ "method": method, "body": String::from_utf8_lossy(&body) }).to_string(),
    )
        .into_response();
    let h = res.headers_mut();
    h.append(header::SET_COOKIE, HeaderValue::from_static("__Host-lc_auth=state123; Path=/; Max-Age=600; HttpOnly; SameSite=Lax; Secure"));
    h.append(header::SET_COOKIE, HeaderValue::from_static("other=1; Domain=librecorsa.org; Path=/; Secure"));
    // A site may not set the launcher's session cookie
    h.append(header::SET_COOKIE, HeaderValue::from_static("librecorsa_launcher_47826=chosen; Path=/"));
    res
}

/// `/api/redirect`: back to one of the site's own pages.
async fn redirect(State(st): State<Arc<Mutex<SiteState>>>, req: Request<Body>) -> Response {
    let _ = st;
    let host = req.headers().get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or_default().to_owned();
    (StatusCode::FOUND, [(header::LOCATION, format!("http://{host}/play#lc-account=signed-in"))]).into_response()
}

/// `/api/race/socket`: echoes text upper-cased, noting the Origin and Cookie it was opened with.
async fn socket(State(st): State<Arc<Mutex<SiteState>>>, headers: HeaderMap, upgrade: WebSocketUpgrade) -> Response {
    {
        let mut s = st.lock().unwrap();
        s.ws_origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()).map(str::to_owned);
        s.ws_cookie = headers.get(header::COOKIE).and_then(|v| v.to_str().ok()).map(str::to_owned);
    }
    upgrade.on_upgrade(|mut ws| async move {
        while let Some(Ok(msg)) = ws.recv().await {
            if let AxMessage::Text(t) = msg {
                if ws.send(AxMessage::Text(t.as_str().to_uppercase().into())).await.is_err() {
                    return;
                }
            }
        }
    })
}

/// A launcher run over `game` mirroring `up`, its files kept in `cache`.
async fn run(g: &Game, up: &Upstream, cache: &Path, offline: bool, header_timeout: Duration) -> (Running, Arc<Site>) {
    let mut c = MirrorConfig::new(up.origin.clone(), Some(SiteCache::open_dir(cache).unwrap()), offline);
    c.allow_insecure_upstream = true;
    c.header_timeout = header_timeout;
    c.notify = Arc::new(|_: &str| {});
    let site = Site::new(c).unwrap();
    (start_with_site(g, false, Some(Arc::clone(&site))).await, site)
}

const QUICK: Duration = Duration::from_millis(300);
const NORMAL: Duration = Duration::from_secs(5);

fn cache_of(g: &Game) -> PathBuf {
    g.root.0.join("cache")
}

fn kept(cache: &Path, name: &str) -> bool {
    cache.join("files").join(name).is_file() && cache.join("meta").join(format!("{name}.json")).is_file()
}

async fn get_with(port: u16, path: &str, extra: &str) -> Answer {
    raw(port, &format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}Connection: close\r\n\r\n")).await
}

fn assert_isolated_once(a: &Answer, what: &str) {
    for (k, v) in [("cross-origin-opener-policy", "same-origin"), ("cross-origin-embedder-policy", "require-corp"), ("cross-origin-resource-policy", "same-origin")] {
        assert_eq!((a.count(k), a.header(k)), (1, Some(v)), "{what}: {k} in {:?}", a.headers);
    }
}

#[tokio::test]
async fn pages_kept_and_revalidated() {
    let g = game();
    let up = Upstream::start().await;
    up.set("/play", Act::File("<h1>live play</h1>", "\"p1\""));
    let cache = cache_of(&g);
    let (s, _site) = run(&g, &up, &cache, false, NORMAL).await;

    let first = get(s.port, "/play").await;
    assert_eq!((first.status, first.text().as_str()), (200, "<h1>live play</h1>"));
    assert_eq!((first.header("etag"), first.header("x-file-size"), first.header("cache-control")), (Some("\"p1\""), Some("18"), Some("no-cache")));
    assert!(kept(&cache, "play.html"), "the page is kept as play.html");
    let record: serde_json::Value = serde_json::from_slice(&std::fs::read(cache.join("meta/play.html.json")).unwrap()).unwrap();
    assert_eq!((record["path"].as_str(), record["etag"].as_str(), record["size"].as_i64()), (Some("play.html"), Some("\"p1\""), Some(18)));
    assert!(record["mtime"].as_i64().is_some_and(|t| t > 1_000_000_000_000_000_000), "mtime in Unix nanoseconds: {record}");

    // A page is asked about on every request, with the kept copy's ETag: the 304 serves the copy
    let again = get_with(s.port, "/play", "Sec-Fetch-Mode: navigate\r\n").await;
    assert_eq!((again.status, again.text().as_str(), again.header("content-length")), (200, "<h1>live play</h1>", Some("18")));
    let seen = up.seen("/play");
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[1].header("if-none-match"), Some("\"p1\""));
    assert_eq!(seen[1].header("accept-encoding"), Some("identity"));
    assert_eq!(seen[1].header("host"), Some(up.origin.trim_start_matches("http://")));
    // The browser's own revalidation of the kept copy
    assert_eq!(get_with(s.port, "/play", "If-None-Match: \"p1\"\r\n").await.status, 304);

    // A new version under the same name replaces the kept copy
    up.set("/play", Act::File("<h1>v2</h1>", "\"p2\""));
    assert_eq!(get(s.port, "/play").await.text(), "<h1>v2</h1>");
    drop(s);
    let (s, _site) = run(&g, &up, &cache, true, NORMAL).await;
    let offline = get(s.port, "/play").await;
    assert_eq!((offline.text().as_str(), offline.header("etag")), ("<h1>v2</h1>", Some("\"p2\"")));
    // The kept copy answers ranges too
    let part = get_with(s.port, "/play", "Range: bytes=4-5\r\n").await;
    assert_eq!((part.status, part.text().as_str(), part.header("content-range")), (206, "v2", Some("bytes 4-5/11")));
}

#[tokio::test]
async fn files_once_per_run_and_build_output_never_again() {
    let g = game();
    let up = Upstream::start().await;
    up.set("/tracks/ring/track.glb", Act::File("ring-v1", "\"v1\""));
    up.set("/_next/static/chunks/live-abc.js", Act::File("live()", "\"c1\""));
    let cache = cache_of(&g);
    let (s, _site) = run(&g, &up, &cache, false, NORMAL).await;
    for _ in 0..3 {
        let a = get(s.port, "/tracks/ring/track.glb").await;
        assert_eq!((a.status, a.text().as_str(), a.header("content-type")), (200, "ring-v1", Some("model/gltf-binary")));
        let js = get(s.port, "/_next/static/chunks/live-abc.js").await;
        assert_eq!((js.text().as_str(), js.header("cache-control")), ("live()", Some("public, max-age=31536000, immutable")));
    }
    assert_eq!(up.seen("/tracks/ring/track.glb").len(), 1, "a file is asked about once per run");
    assert_eq!(up.seen("/_next/static/chunks/live-abc.js").len(), 1);
    drop(s);

    // A new run: the file once more (conditional), the build output never
    let (s, _site) = run(&g, &up, &cache, false, NORMAL).await;
    assert_eq!(get(s.port, "/tracks/ring/track.glb").await.text(), "ring-v1");
    assert_eq!(get(s.port, "/_next/static/chunks/live-abc.js").await.text(), "live()");
    let seen = up.seen("/tracks/ring/track.glb");
    assert_eq!((seen.len(), seen[1].header("if-none-match")), (2, Some("\"v1\"")));
    assert_eq!(up.seen("/_next/static/chunks/live-abc.js").len(), 1, "the build output is served from the cache without asking");

    // A media element asks for a whole file as bytes=0-: downloaded whole, answered as a 206 of all of it, and kept
    up.set("/music/air.mp3", Act::File("0123456789", "\"m1\""));
    let m = get_with(s.port, "/music/air.mp3", "Range: bytes=0-\r\n").await;
    assert_eq!((m.status, m.text().as_str(), m.header("content-range"), m.header("accept-ranges")), (206, "0123456789", Some("bytes 0-9/10"), Some("bytes")));
    assert_eq!(up.seen("/music/air.mp3")[0].header("range"), None, "the site was asked for a part");
    assert!(kept(&cache, "music/air.mp3"));

    // An empty file is kept too
    up.set("/data/empty.json", Act::File("", "\"e0\""));
    let e = get(s.port, "/data/empty.json").await;
    assert_eq!((e.status, e.body.len()), (200, 0));
    assert!(kept(&cache, "data/empty.json"), "an empty file was not kept");
}

#[tokio::test]
async fn slow_site_serves_kept_then_seed_then_404() {
    let g = game();
    let up = Upstream::start().await;
    up.set("/tracks/ring/track.glb", Act::File("ring-v1", "\"v1\""));
    let cache = cache_of(&g);
    let (s, _site) = run(&g, &up, &cache, false, NORMAL).await;
    assert_eq!(get(s.port, "/tracks/ring/track.glb").await.text(), "ring-v1");
    drop(s);

    up.set("/tracks/ring/track.glb", Act::Hang);
    let (s, site) = run(&g, &up, &cache, false, QUICK).await;
    let t = Instant::now();
    let a = get(s.port, "/tracks/ring/track.glb").await;
    assert_eq!((a.status, a.text().as_str(), a.header("etag")), (200, "ring-v1", Some("\"v1\"")));
    assert!(t.elapsed() < Duration::from_secs(2), "took {:?}", t.elapsed());
    assert!(site.mirror.is_down(), "a site that doesn't answer is taken as down");

    // Down: the site isn't asked; what isn't kept comes from the export, else its 404 page
    let before = up.seen("").len();
    let seed = get(s.port, "/data/big.bin").await;
    assert_eq!((seed.status, seed.body.len()), (200, 100));
    let page = get(s.port, "/garage/").await;
    assert_eq!((page.status, page.text().as_str()), (200, "<!doctype html>garage"));
    let lost = get(s.port, "/tracks/missing.glb").await;
    assert_eq!((lost.status, lost.text().as_str()), (404, "<!doctype html>not here"));
    assert_eq!(up.seen("").len(), before, "the site was asked while down");
}

#[tokio::test]
async fn down_for_a_while_then_asked_again() {
    let g = game();
    let up = Upstream::start().await;
    up.set("/tracks/ring/track.glb", Act::File("ring-v1", "\"v1\""));
    let cache = cache_of(&g);
    let messages = Arc::new(Mutex::new(Vec::<String>::new()));
    let mut c = MirrorConfig::new(up.origin.clone(), Some(SiteCache::open_dir(&cache).unwrap()), false);
    c.allow_insecure_upstream = true;
    c.header_timeout = QUICK;
    c.down_for = Duration::from_millis(400);
    let said = Arc::clone(&messages);
    c.notify = Arc::new(move |m: &str| said.lock().unwrap().push(m.to_owned()));
    let site = Site::new(c).unwrap();
    let s = start_with_site(&g, false, Some(Arc::clone(&site))).await;

    up.set("/tracks/ring/track.glb", Act::Hang);
    assert_eq!(get(s.port, "/tracks/ring/track.glb").await.status, 404, "nothing kept: the export's 404 page");
    assert_eq!(get(s.port, "/tracks/ring/track.glb").await.status, 404);
    assert_eq!(up.seen("/tracks/ring/track.glb").len(), 1, "asked while down");
    tokio::time::sleep(Duration::from_millis(500)).await;
    up.set("/tracks/ring/track.glb", Act::File("ring-v1", "\"v1\""));
    assert_eq!(get(s.port, "/tracks/ring/track.glb").await.text(), "ring-v1");
    assert_eq!(up.seen("/tracks/ring/track.glb").len(), 2, "not asked again after the down time");
    let said = messages.lock().unwrap().clone();
    assert_eq!(said, [format!("{} can't be reached (no answer in time): serving what is kept here", up.origin), format!("{} answers again", up.origin)]);
}

#[tokio::test]
async fn server_errors_fall_back_without_taking_the_site_down() {
    let g = game();
    let up = Upstream::start().await;
    up.set("/tracks/ring/track.glb", Act::File("ring-v1", "\"v1\""));
    let cache = cache_of(&g);
    let (s, _site) = run(&g, &up, &cache, false, NORMAL).await;
    assert_eq!(get(s.port, "/tracks/ring/track.glb").await.text(), "ring-v1");
    drop(s);
    for p in ["/tracks/ring/track.glb", "/data/big.bin", "/tracks/missing.glb"] {
        up.set(p, Act::Status(503));
    }
    let (s, site) = run(&g, &up, &cache, false, NORMAL).await;
    assert_eq!(get(s.port, "/tracks/ring/track.glb").await.text(), "ring-v1");
    assert_eq!(get(s.port, "/data/big.bin").await.body.len(), 100);
    assert_eq!(get(s.port, "/tracks/missing.glb").await.status, 404);
    assert!(!site.mirror.is_down(), "a 5xx is an answer");
    get(s.port, "/data/big.bin").await;
    assert_eq!(up.seen("/data/big.bin").len(), 2);
    assert!(kept(&cache, "tracks/ring/track.glb"), "a 5xx dropped the kept copy");
}

#[tokio::test]
async fn offline_never_asks() {
    let g = game();
    let up = Upstream::start().await;
    up.set("/tracks/ring/track.glb", Act::File("ring-v1", "\"v1\""));
    up.set("/play", Act::File("<h1>live play</h1>", "\"p1\""));
    let cache = cache_of(&g);
    let (s, _site) = run(&g, &up, &cache, false, NORMAL).await;
    assert_eq!(get(s.port, "/tracks/ring/track.glb").await.text(), "ring-v1");
    drop(s);
    let before = up.seen("").len();

    let (s, _site) = run(&g, &up, &cache, true, NORMAL).await;
    assert_eq!(get(s.port, "/tracks/ring/track.glb").await.text(), "ring-v1");
    assert_eq!(get(s.port, "/play").await.text(), "<!doctype html>play", "the seed for a page never kept");
    assert_eq!(get(s.port, "/data/big.bin").await.body.len(), 100);
    let lost = get(s.port, "/tracks/missing.glb").await;
    assert_eq!((lost.status, lost.text().as_str()), (404, "<!doctype html>not here"));
    let api = get(s.port, "/api/config").await;
    assert_eq!(api.status, 503);
    assert_eq!(serde_json::from_slice::<serde_json::Value>(&api.body).unwrap(), serde_json::json!({ "ok": false, "error": "Offline" }));
    assert_eq!(api.header("content-type"), Some("application/json; charset=utf-8"));
    assert_eq!(up.seen("").len(), before, "--offline asked the site");
}

#[tokio::test]
async fn cut_downloads_are_not_kept() {
    let g = game();
    let up = Upstream::start().await;
    up.set("/cars/cut/sized.glb", Act::Cut(true));
    up.set("/cars/cut/chunked.glb", Act::Cut(false));
    let cache = cache_of(&g);
    let (s, _site) = run(&g, &up, &cache, false, NORMAL).await;
    for (p, sized) in [("/cars/cut/sized.glb", true), ("/cars/cut/chunked.glb", false)] {
        let bytes = raw_bytes(s.port, &format!("GET {p} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n", s.port)).await;
        let split = bytes.windows(4).position(|w| w == b"\r\n\r\n").expect("a head");
        let head = String::from_utf8_lossy(&bytes[..split]).to_ascii_lowercase();
        let body = &bytes[split + 4..];
        if sized {
            assert!(head.contains("content-length: 100000"), "{head}");
            assert!(body.len() < 100_000, "{p}: the browser got a whole answer");
        } else {
            assert!(head.contains("transfer-encoding: chunked"), "{head}");
            assert!(!body.ends_with(b"0\r\n\r\n"), "{p}: the browser got a whole answer");
        }
        assert!(!kept(&cache, p.trim_start_matches('/')), "{p}: a cut download was kept");
    }
    // The temporary files go too
    let mut empty = false;
    for _ in 0..200 {
        if std::fs::read_dir(cache.join("tmp")).unwrap().count() == 0 {
            empty = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(empty, "tmp/ not emptied");
}

#[tokio::test]
async fn streams_while_keeping() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let g = game();
    let up = Upstream::start().await;
    let release = Arc::new(tokio::sync::Notify::new());
    up.set("/cars/big/model.glb", Act::Halves(Arc::clone(&release)));
    let cache = cache_of(&g);
    let (s, _site) = run(&g, &up, &cache, false, NORMAL).await;
    let mut c = tokio::net::TcpStream::connect(("127.0.0.1", s.port)).await.unwrap();
    c.write_all(format!("GET /cars/big/model.glb HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n", s.port).as_bytes()).await.unwrap();
    // The first half reaches the browser while the site still holds the second
    let mut got = Vec::new();
    let mut buf = [0u8; 16 << 10];
    let body_start = loop {
        let n = tokio::time::timeout(Duration::from_secs(5), c.read(&mut buf)).await.unwrap().unwrap();
        assert!(n > 0, "closed early");
        got.extend_from_slice(&buf[..n]);
        if let Some(i) = got.windows(4).position(|w| w == b"\r\n\r\n") {
            if got.len() - (i + 4) >= 64 << 10 {
                break i + 4;
            }
        }
    };
    let head = String::from_utf8_lossy(&got[..body_start]).to_ascii_lowercase();
    assert!(head.contains("content-length: 131072") && head.contains("x-file-size: 131072"), "{head}");
    assert!(!kept(&cache, "cars/big/model.glb"), "kept before it was whole");
    release.notify_one();
    c.read_to_end(&mut got).await.unwrap();
    assert_eq!(got.len() - body_start, 128 << 10);
    let mut whole = false;
    for _ in 0..200 {
        if kept(&cache, "cars/big/model.glb") {
            whole = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(whole, "the whole file not kept");
    drop(s);
    let (s, _site) = run(&g, &up, &cache, true, NORMAL).await;
    let a = get(s.port, "/cars/big/model.glb").await;
    assert_eq!((a.status, a.body.len(), a.header("x-file-size")), (200, 128 << 10, Some("131072")));
    // A media element's bytes=0- from the kept copy
    let m = get_with(s.port, "/cars/big/model.glb", "Range: bytes=0-\r\n").await;
    assert_eq!((m.status, m.body.len(), m.header("content-range")), (206, 128 << 10, Some("bytes 0-131071/131072")));
}

#[tokio::test]
async fn not_found_drops_the_kept_copy() {
    let g = game();
    let up = Upstream::start().await;
    up.set("/tracks/old/track.glb", Act::File("old", "\"o1\""));
    let cache = cache_of(&g);
    let (s, _site) = run(&g, &up, &cache, false, NORMAL).await;
    assert_eq!(get(s.port, "/tracks/old/track.glb").await.text(), "old");
    assert!(kept(&cache, "tracks/old/track.glb"));
    drop(s);

    up.remove("/tracks/old/track.glb");
    let (s, _site) = run(&g, &up, &cache, false, NORMAL).await;
    let gone = get(s.port, "/tracks/old/track.glb").await;
    assert_eq!((gone.status, gone.text().as_str(), gone.header("cache-control")), (404, "<h1>site 404</h1>", Some("no-store")));
    assert!(!cache.join("files/tracks/old/track.glb").exists() && !cache.join("meta/tracks/old/track.glb.json").exists());
    drop(s);
    let (s, _site) = run(&g, &up, &cache, true, NORMAL).await;
    let lost = get(s.port, "/tracks/old/track.glb").await;
    assert_eq!((lost.status, lost.text().as_str()), (404, "<!doctype html>not here"));
}

#[tokio::test]
async fn heads_and_redirects_pass_on() {
    let g = game();
    let up = Upstream::start().await;
    up.set("/cars/gt3/cockpit.glb", Act::File("cockpit", "\"k1\""));
    let cache = cache_of(&g);
    let (s, _site) = run(&g, &up, &cache, false, NORMAL).await;
    let head = raw(s.port, &format!("HEAD /cars/gt3/cockpit.glb HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n", s.port)).await;
    assert_eq!((head.status, head.header("content-length"), head.body.len()), (200, Some("7"), 0));
    assert_eq!(up.seen("/cars/gt3/cockpit.glb")[0].method, Method::HEAD);
    assert!(!kept(&cache, "cars/gt3/cockpit.glb"), "a HEAD kept something");
    // A part of a file not kept goes to the site as it is, and isn't kept
    let part = get_with(s.port, "/cars/gt3/cockpit.glb", "Range: bytes=2-3\r\n").await;
    assert_eq!(up.seen("/cars/gt3/cockpit.glb")[1].header("range"), Some("bytes=2-3"));
    assert!(part.status == 200 || part.status == 206);
    assert!(!kept(&cache, "cars/gt3/cockpit.glb"));
}

#[tokio::test]
async fn local_and_unsafe_paths_never_reach_the_site() {
    let g = game();
    let up = Upstream::start().await;
    let cache = cache_of(&g);
    let (s, _site) = run(&g, &up, &cache, false, NORMAL).await;
    for p in ["/mods/me.pack/mod.json", "/mods/pack/mod.json", "/mods/", "/mods", "/%73im", "/sim/", "/sim/x.js", "/__launcher", "/__launcher/open?code=x", "/__launcherx", "/a/../secret.txt", "/a//b.glb", "/a%5cb.glb", "/c:/x.glb", "/%2e%2e/secret.txt"] {
        let a = get(s.port, p).await;
        assert!(!a.text().contains("TOP SECRET"), "{p}");
    }
    assert_eq!(get(s.port, "/mods/me.pack/mod.json").await.text(), "{\"id\":\"me.pack\"}");
    assert_eq!(get(s.port, "/mods/pack/mod.json").await.status, 404);
    assert_eq!(get_as(s.port, "/play", "evil.example:47826").await.status, 403);
    assert_eq!(get_as(s.port, "/api/config", "evil.example:47826").await.status, 403);
    // POST: only to the launcher's API (with its own Allow) and /api; anything else is 405, as in Go
    let post = |p: &str| format!("POST {p} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", s.port);
    assert_eq!(raw(s.port, &post("/play")).await.status, 405);
    assert_eq!(raw(s.port, &post("/__launcher/imports")).await.status, 405);
    assert_eq!(raw(s.port, &post("/__launcher/nothing")).await.status, 405);
    assert!(up.seen("").is_empty(), "the site was asked: {:?}", up.seen("").iter().map(|r| &r.path).collect::<Vec<_>>());
}

#[tokio::test]
async fn every_answer_isolated_once() {
    let g = game();
    let up = Upstream::start().await;
    up.set("/play", Act::File("<h1>live play</h1>", "\"p1\""));
    up.set("/_next/static/chunks/sim-worker.js", Act::File("self.onmessage = null", "\"w1\""));
    let cache = cache_of(&g);
    let (s, _site) = run(&g, &up, &cache, false, NORMAL).await;
    let own = format!("Origin: http://127.0.0.1:{}\r\n", s.port);
    for (what, p) in [("mirrored", "/play"), ("kept", "/play"), ("mirrored js", "/_next/static/chunks/sim-worker.js"), ("kept js", "/_next/static/chunks/sim-worker.js"), ("site 404", "/never-there"), ("proxied", "/api/echo"), ("redirect", "/api/redirect")] {
        assert_isolated_once(&get_with(s.port, p, &own).await, what);
    }
    assert_isolated_once(&get_as(s.port, "/", "evil.example").await, "403");
    assert_isolated_once(&raw(s.port, &format!("PUT /play HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", s.port)).await, "405");
    assert_isolated_once(&get(s.port, "/__launcher").await, "identity");

    // The site goes away: the kept copy, the seed, the export's 404 page and /api's error are isolated too
    up.stop();
    let api = get_with(s.port, "/api/config", &own).await;
    assert_eq!(api.status, 502);
    assert_eq!(serde_json::from_slice::<serde_json::Value>(&api.body).unwrap()["ok"], false);
    assert_isolated_once(&api, "api down");
    assert_isolated_once(&get(s.port, "/play").await, "kept, site down");
    assert_isolated_once(&get(s.port, "/data/big.bin").await, "seed");
    assert_isolated_once(&get(s.port, "/nowhere.glb").await, "export 404");
    drop(s);
    let (s, _site) = run(&g, &up, &cache, true, NORMAL).await;
    assert_isolated_once(&get(s.port, "/api/config").await, "api offline");
}

#[tokio::test]
async fn api_passed_on() {
    let g = game();
    let up = Upstream::start().await;
    let cache = cache_of(&g);
    let (s, site) = run(&g, &up, &cache, false, NORMAL).await;
    let p = s.port;
    let req = format!(
        "POST /api/echo?intent=signin&return=/play HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nOrigin: http://127.0.0.1:{p}\r\nReferer: http://127.0.0.1:{p}/play?x=1\r\n\
         Cookie: librecorsa_launcher_{p}=secret; __Host-lc_session=s1; librecorsa_launcher_9999=x\r\nX-Forwarded-For: 203.0.113.9\r\nX-Forwarded-Host: evil\r\n\
         Forwarded: for=203.0.113.9\r\nX-Hop: 1\r\nContent-Type: application/json\r\nContent-Length: 9\r\nConnection: X-Hop, close\r\n\r\n{{\"lap\":1}}"
    );
    let a = raw(p, &req).await;
    assert_eq!(a.status, 200, "{}", a.text());
    let echoed: serde_json::Value = serde_json::from_slice(&a.body).unwrap();
    assert_eq!((echoed["method"].as_str(), echoed["body"].as_str()), (Some("POST"), Some("{\"lap\":1}")));
    let cookies: Vec<&str> = a.headers.iter().filter(|(k, _)| k.eq_ignore_ascii_case("set-cookie")).map(|(_, v)| v.as_str()).collect();
    assert_eq!(cookies, ["__Host-lc_auth=state123; Path=/; Max-Age=600; HttpOnly; SameSite=Lax; Secure", "other=1; Path=/; Secure"]);
    assert_eq!((a.header("x-content-type-options"), a.header("cache-control")), (Some("nosniff"), Some("public, max-age=30")));

    let seen = &up.seen("/api/echo")[0];
    assert_eq!(seen.method, Method::POST);
    assert_eq!(seen.query, "intent=signin&return=/play");
    assert_eq!(seen.header("origin"), Some(up.origin.as_str()));
    assert_eq!(seen.header("referer"), Some(format!("{}/play?x=1", up.origin).as_str()));
    assert_eq!(seen.header("cookie"), Some("__Host-lc_session=s1"));
    assert_eq!(seen.header("host"), Some(up.origin.trim_start_matches("http://")));
    for k in ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded", "x-hop"] {
        assert_eq!(seen.header(k), None, "the site saw {k}");
    }

    // Another origin is passed on as it is, for the site to refuse
    get_with(p, "/api/echo", "Origin: https://evil.example\r\n").await;
    assert_eq!(up.seen("/api/echo")[1].header("origin"), Some("https://evil.example"));
    // Every method, /api itself, and nothing kept
    for m in ["DELETE", "PUT", "OPTIONS", "PATCH"] {
        let a = raw(p, &format!("{m} /api/echo HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")).await;
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&a.body).unwrap()["method"], m);
    }
    get(p, "/api").await;
    assert_eq!(up.seen("/api").len(), 1);
    assert_eq!(std::fs::read_dir(cache.join("files")).unwrap().count(), 0, "an /api answer was kept");

    // A redirect to the site's own page stays on the launcher
    let r = get(p, "/api/redirect").await;
    assert_eq!((r.status, r.header("location")), (302, Some("/play#lc-account=signed-in")));
    assert!(!site.mirror.is_down());

    // The site down: the API's own error, and the site taken as down
    up.stop();
    let down = get(p, "/api/echo").await;
    assert_eq!(down.status, 502);
    assert_eq!(serde_json::from_slice::<serde_json::Value>(&down.body).unwrap(), serde_json::json!({ "ok": false, "error": "The online side can't be reached" }));
    assert!(site.mirror.is_down());
}

#[tokio::test]
async fn websocket_through_api() {
    let g = game();
    let up = Upstream::start().await;
    let cache = cache_of(&g);
    let (s, _site) = run(&g, &up, &cache, false, NORMAL).await;
    let p = s.port;
    let mut req = format!("ws://127.0.0.1:{p}/api/race/socket?slot=1").into_client_request().unwrap();
    req.headers_mut().insert("origin", HeaderValue::from_str(&format!("http://127.0.0.1:{p}")).unwrap());
    req.headers_mut().insert("cookie", HeaderValue::from_str(&format!("librecorsa_launcher_{p}=secret")).unwrap());
    let (mut ws, res) = tokio::time::timeout(Duration::from_secs(5), tokio_tungstenite::connect_async(req)).await.unwrap().unwrap();
    assert_eq!(res.status(), 101);
    assert_eq!(res.headers().get_all("cross-origin-opener-policy").iter().count(), 1);
    for msg in ["hello", "lap 1:42.3"] {
        ws.send(Message::text(msg)).await.unwrap();
        let got = tokio::time::timeout(Duration::from_secs(5), ws.next()).await.unwrap().unwrap().unwrap();
        assert_eq!(got, Message::text(msg.to_uppercase()));
    }
    let st = up.state.lock().unwrap();
    assert_eq!(st.ws_origin.as_deref(), Some(up.origin.as_str()), "the socket's Origin reached the site as the launcher's");
    assert_eq!(st.ws_cookie, None, "the launcher's cookie reached the site");
    assert_eq!(st.seen.iter().find(|r| r.path == "/api/race/socket").map(|r| r.query.as_str()), Some("slot=1"));
}

#[tokio::test]
async fn plain_http_or_local_sites_refused() {
    let quiet = |site: &str, allow: bool| {
        let mut c = MirrorConfig::new(site.to_owned(), None, false);
        c.allow_insecure_upstream = allow;
        Site::new(c)
    };
    for site in ["http://127.0.0.1:8787", "http://localhost:8787", "https://127.0.0.1:8787", "http://librecorsa.org", "https://192.168.1.10", "https://[::1]:8787"] {
        assert!(quiet(site, false).is_err(), "{site} accepted without the test switch");
    }
    // The switch allows loopback only
    assert!(quiet("http://127.0.0.1:8787", true).is_ok());
    assert!(quiet("http://192.168.1.10", true).is_err());
    assert!(quiet("http://librecorsa.org", true).is_err());
    assert!(quiet("https://librecorsa.org", false).is_ok());
}

#[tokio::test]
async fn no_site_serves_the_export_only() {
    let g = game();
    let s = common::start(&g, false).await;
    let a = get(s.port, "/api/config").await;
    assert_eq!((a.status, a.text().as_str()), (404, "<!doctype html>not here"));
    let post = raw(s.port, &format!("POST /api/config HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", s.port)).await;
    assert_eq!(post.status, 405);
    assert_eq!(get(s.port, "/play").await.text(), "<!doctype html>play");
}
