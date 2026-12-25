//! The game's server on `http://127.0.0.1:<port>`, as the Go launcher serves it (`launcher/server.go`):
//!
//! - only requests for `127.0.0.1:<port>` or `localhost:<port>` (403 otherwise: a page on another site can't use a
//!   DNS name that points here to read the game's files);
//! - every answer cross-origin isolated (`COOP: same-origin`, `COEP: require-corp`, `CORP: same-origin`), so the
//!   page and its workers share memory, errors included;
//! - GET and HEAD only (405 with `Allow: GET, HEAD`), except POST under `/__launcher/` and, with a site, every method
//!   on `/api`;
//! - `/__launcher`, the launcher's identity; `/sim`, the native sidecar ([`crate::sidecar`]); `/mods/…`, the player's
//!   mod packages, read only; everything else from the static export, safe against path traversal, or, when the
//!   launcher mirrors the live site ([`Site`]), from the site's mirror ([`crate::mirror`]), with `/api` passed on to
//!   the site ([`crate::apiproxy`]).

use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, UNIX_EPOCH};

use axum::Router;
use axum::body::Body;
use axum::extract::State;
use axum::extract::ws::{WebSocketUpgrade, rejection::WebSocketUpgradeRejection};
use axum::http::{HeaderMap, HeaderValue, Method, Request, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::serve::ListenerExt;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::apiproxy::{self, ApiProxy};
use crate::mirror::{Mirror, MirrorConfig};
use crate::sidecar::{self, SidecarConfig};

/// What `/__launcher` answers as `app`.
pub const IDENTITY_APP: &str = "librecorsa-launcher";
/// The launcher's own endpoint.
pub const IDENTITY_PATH: &str = "/__launcher";
/// Where mod packages are served (`src/lib/mods/mod-store.ts` `MODS_PATH`).
pub const MODS_PREFIX: &str = "/mods/";
/// The sidecar's socket.
pub const SIM_PATH: &str = "/sim";

/// What the server serves.
#[derive(Clone, Debug)]
pub struct ServerConfig {
    /// The port it answers for (the Host it takes)
    pub port: u16,
    /// The static export
    pub game_dir: PathBuf,
    /// The player's mods folder
    pub mods_dir: Option<PathBuf>,
    /// The sidecar's sessions
    pub sidecar: SidecarConfig,
    /// The force feedback relay has its port (`/__launcher` says `ffb: true`)
    pub ffb_relay: Arc<AtomicBool>,
}

/// The live site, when the launcher mirrors one: its pages and files ([`Mirror`]) and its `/api` ([`ApiProxy`]).
#[derive(Debug)]
pub struct Site {
    /// The pages and files
    pub mirror: Arc<Mirror>,
    /// `/api`
    pub api: ApiProxy,
}

impl Site {
    /// Mirrors `config.site`.
    ///
    /// # Errors
    /// As [`Mirror::new`] and [`ApiProxy::new`].
    pub fn new(config: MirrorConfig) -> Result<Arc<Self>, String> {
        let mirror = Arc::new(Mirror::new(config)?);
        let api = ApiProxy::new(Arc::clone(&mirror))?;
        Ok(Arc::new(Self { mirror, api }))
    }
}

/// The launcher's parts beyond the export, each optional (a server in a test has none of them).
#[derive(Debug, Default)]
pub struct Services {
    /// The live site, mirrored, and its `/api`
    pub site: Option<Arc<Site>>,
    /// This run's session (`/__launcher/open`)
    pub session: Option<Arc<crate::session::Session>>,
    /// The launcher's API under `/__launcher/`
    pub api: Option<Arc<crate::api::LauncherApi>>,
    /// The mods folder, served under `/mods/` (else made from [`ServerConfig::mods_dir`] when that exists)
    pub mods: Option<Arc<crate::mods::ModsFolder>>,
}

/// What every handler shares.
struct Shared {
    config: Arc<ServerConfig>,
    /// `/sim` sockets open now (at most [`MAX_SIM_SESSIONS`])
    sim_sessions: Arc<AtomicUsize>,
    site: Option<Arc<Site>>,
    session: Option<Arc<crate::session::Session>>,
    api: Option<Arc<crate::api::LauncherApi>>,
    mods: Option<Arc<crate::mods::ModsFolder>>,
}

/// Takes the game's port on loopback.
///
/// # Errors
/// When the port is taken or can't be bound.
pub async fn bind(port: u16) -> std::io::Result<TcpListener> {
    TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, port))).await
}

/// The server's routes, serving the export only.
pub fn router(config: Arc<ServerConfig>) -> Router {
    router_with_site(config, None)
}

/// The server's routes; with `site`, the site's paths come from its mirror and `/api` goes to it.
pub fn router_with_site(config: Arc<ServerConfig>, site: Option<Arc<Site>>) -> Router {
    router_with(config, Services { site, ..Services::default() })
}

/// The server's routes with the launcher's `services`.
pub fn router_with(config: Arc<ServerConfig>, services: Services) -> Router {
    let Services { site, session, api, mut mods } = services;
    if mods.is_none() {
        mods = config.mods_dir.as_deref().and_then(|d| crate::mods::ModsFolder::new(d, None).ok()).map(Arc::new);
    }
    let session = session.or_else(|| api.as_ref().map(|a| Arc::clone(&a.session)));
    let shared = Arc::new(Shared { config, sim_sessions: Arc::default(), site, session, api, mods });
    Router::new()
        .route(SIM_PATH, axum::routing::any(sim))
        .fallback(files)
        .layer(middleware::from_fn_with_state(Arc::clone(&shared), guard))
        .with_state(shared)
}

/// Serves the export on `listener` until `shutdown` resolves, with `TCP_NODELAY` on every connection (the sidecar's
/// frames).
///
/// # Errors
/// When the server stops on an I/O error.
pub async fn serve(listener: TcpListener, config: Arc<ServerConfig>, shutdown: impl Future<Output = ()> + Send + 'static) -> std::io::Result<()> {
    serve_with_site(listener, config, None, shutdown).await
}

/// As [`serve`], mirroring `site` when there is one.
///
/// # Errors
/// When the server stops on an I/O error.
pub async fn serve_with_site(listener: TcpListener, config: Arc<ServerConfig>, site: Option<Arc<Site>>, shutdown: impl Future<Output = ()> + Send + 'static) -> std::io::Result<()> {
    serve_with(listener, config, Services { site, ..Services::default() }, shutdown).await
}

/// As [`serve`], with the launcher's `services`.
///
/// # Errors
/// When the server stops on an I/O error.
pub async fn serve_with(listener: TcpListener, config: Arc<ServerConfig>, services: Services, shutdown: impl Future<Output = ()> + Send + 'static) -> std::io::Result<()> {
    let listener = listener.tap_io(|tcp| {
        let _ = tcp.set_nodelay(true);
    });
    axum::serve(listener, router_with(config, services)).with_graceful_shutdown(shutdown).await
}

/// Whether `host` (the Host header) is this server's.
#[must_use]
pub fn allowed_host(host: &str, port: u16) -> bool {
    let host = host.to_ascii_lowercase();
    let p = port.to_string();
    host == format!("127.0.0.1:{p}") || host == format!("localhost:{p}") || (port == 80 && (host == "127.0.0.1" || host == "localhost"))
}

fn isolate(h: &mut HeaderMap) {
    h.insert("cross-origin-opener-policy", HeaderValue::from_static("same-origin"));
    h.insert("cross-origin-embedder-policy", HeaderValue::from_static("require-corp"));
    h.insert("cross-origin-resource-policy", HeaderValue::from_static("same-origin"));
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
}

/// A plain-text answer.
pub fn text(status: StatusCode, body: String) -> Response {
    (status, [(header::CONTENT_TYPE, "text/plain; charset=utf-8")], body + "\n").into_response()
}

/// The Host check, the methods, and the isolation headers on every answer, set once whatever the answer brought.
async fn guard(State(s): State<Arc<Shared>>, req: Request<Body>, next: Next) -> Response {
    let port = s.config.port;
    let host = req.headers().get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or_default();
    let mut res = if !allowed_host(host, port) {
        text(StatusCode::FORBIDDEN, format!("This server only answers http://127.0.0.1:{port}"))
    } else if method_allowed(req.method(), percent_decode(req.uri().path()).as_deref(), s.site.is_some()) {
        next.run(req).await
    } else {
        let mut r = text(StatusCode::METHOD_NOT_ALLOWED, "method not allowed".to_owned());
        r.headers_mut().insert(header::ALLOW, HeaderValue::from_static("GET, HEAD"));
        r
    };
    isolate(res.headers_mut());
    res
}

/// GET and HEAD anywhere; POST for the launcher's own endpoints under `/__launcher/`; with a site, every method on
/// `/api` (the decoded path, as the handlers see it).
fn method_allowed(m: &Method, path: Option<&str>, site: bool) -> bool {
    *m == Method::GET
        || *m == Method::HEAD
        || (site && path.is_some_and(apiproxy::is_online_path))
        // The launcher's API answers its own methods (405 with its Allow)
        || path.is_some_and(|p| p.starts_with("/__launcher/"))
}

/// The largest `/sim` message (and frame): a real circuit's collider, base64 in `loadTrack`, runs to several MB.
pub const SIM_MAX_MESSAGE_BYTES: usize = 32 << 20;
/// How many `/sim` sockets may be open at once; another gets 503 until one closes. Each runs a world of its own.
pub const MAX_SIM_SESSIONS: usize = 4;

/// One `/sim` socket's place among [`MAX_SIM_SESSIONS`], given back when it is dropped: when the socket's task ends,
/// however it ends, or with the upgrade if the socket never opens.
struct SimSlot(Arc<AtomicUsize>);

impl SimSlot {
    fn take(open: &Arc<AtomicUsize>) -> Option<Self> {
        let mut n = open.load(Ordering::Acquire);
        loop {
            if n >= MAX_SIM_SESSIONS {
                return None;
            }
            match open.compare_exchange_weak(n, n + 1, Ordering::AcqRel, Ordering::Acquire) {
                Ok(_) => return Some(Self(Arc::clone(open))),
                Err(now) => n = now,
            }
        }
    }
}

impl Drop for SimSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

/// `/sim`: the sidecar's WebSocket, for pages this server served (a browser always sends their Origin).
async fn sim(State(s): State<Arc<Shared>>, headers: HeaderMap, upgrade: Result<WebSocketUpgrade, WebSocketUpgradeRejection>) -> Response {
    let config = &s.config;
    let Ok(upgrade) = upgrade else {
        return text(StatusCode::BAD_REQUEST, "the sidecar takes a WebSocket".to_owned());
    };
    if let Some(origin) = headers.get(header::ORIGIN) {
        let ok = origin.to_str().ok().and_then(lc_input::protocol::normalise_origin).is_some_and(|o| {
            o == format!("http://127.0.0.1:{}", config.port) || o == format!("http://localhost:{}", config.port)
        });
        if !ok {
            return text(StatusCode::FORBIDDEN, "the sidecar only takes the game's own pages".to_owned());
        }
    }
    let Some(slot) = SimSlot::take(&s.sim_sessions) else {
        return text(StatusCode::SERVICE_UNAVAILABLE, format!("the sidecar already has {MAX_SIM_SESSIONS} pages open"));
    };
    let sc = config.sidecar.clone();
    upgrade.max_message_size(SIM_MAX_MESSAGE_BYTES).max_frame_size(SIM_MAX_MESSAGE_BYTES).on_upgrade(move |socket| async move {
        let _slot = slot;
        sidecar::serve_socket(socket, sc).await;
    })
}

async fn files(State(s): State<Arc<Shared>>, req: Request<Body>) -> Response {
    let config = &s.config;
    let Some(path) = percent_decode(req.uri().path()) else {
        return text(StatusCode::BAD_REQUEST, "bad path".to_owned());
    };
    // The launcher's API, which alone takes a POST, with checks of its own
    if let Some(api) = s.api.as_ref().filter(|_| crate::api::is_api_path(&path)) {
        return Arc::clone(api).serve(req, &path).await;
    }
    // The game's online side, on the live site, every method and WebSockets too
    if let Some(site) = s.site.as_ref().filter(|_| apiproxy::is_online_path(&path)) {
        return site.api.serve(config.port, req).await;
    }
    if req.method() != Method::GET && req.method() != Method::HEAD {
        let mut r = text(StatusCode::METHOD_NOT_ALLOWED, "method not allowed".to_owned());
        r.headers_mut().insert(header::ALLOW, HeaderValue::from_static("GET, HEAD"));
        return r;
    }
    if path == IDENTITY_PATH {
        return identity(&s, req.headers());
    }
    if path == crate::session::OPEN_PATH {
        if let Some(session) = &s.session {
            return session.serve_open(req.uri().query());
        }
    }
    if path == "/mods" || path.starts_with(MODS_PREFIX) {
        return serve_mods(s.mods.clone(), &path, req.headers(), req.method() == Method::HEAD).await;
    }
    // The launcher's own paths are never asked of the site (`/sim` written another way included)
    let local = path.starts_with(IDENTITY_PATH) || path == SIM_PATH || path.starts_with("/sim/");
    if let Some(site) = s.site.as_ref().filter(|_| !local) {
        return site.mirror.serve(&config.game_dir, &path, req.method(), req.uri(), req.headers()).await;
    }
    serve_game(&config.game_dir, &path, req.headers(), req.method() == Method::HEAD).await
}

/// `/mods/…`: the index, the catalogue's files and the packages' files (`launcher/mods.go`), never anything else in
/// the folder.
async fn serve_mods(mods: Option<Arc<crate::mods::ModsFolder>>, path: &str, headers: &HeaderMap, head: bool) -> Response {
    let Some(mods) = mods else { return not_found_text() };
    if path == crate::mods::INDEX_PATH {
        let m = Arc::clone(&mods);
        let Ok(body) = tokio::task::spawn_blocking(move || m.index_json()).await else { return not_found_text() };
        let mut res = (StatusCode::OK, body).into_response();
        for (k, v) in crate::mods::INDEX_HEADERS {
            res.headers_mut().insert(k, HeaderValue::from_static(v));
        }
        return res;
    }
    let (m, p) = (Arc::clone(&mods), path.to_owned());
    let found = tokio::task::spawn_blocking(move || match p.strip_prefix(crate::mods::CATALOGUE_PREFIX) {
        Some(name) => m.catalogue_file(name),
        None => m.package_file(p.strip_prefix(MODS_PREFIX).unwrap_or_default()),
    })
    .await
    .ok()
    .flatten();
    let Some(file) = found else { return not_found_text() };
    let Some(mut res) = serve_file(mods.root(), &file.path, headers, head).await else { return not_found_text() };
    for (k, v) in file.headers() {
        if let Ok(v) = HeaderValue::from_str(&v) {
            res.headers_mut().insert(k, v);
        }
    }
    res
}

fn not_found_text() -> Response {
    text(StatusCode::NOT_FOUND, "404 page not found".to_owned())
}

fn identity(s: &Shared, headers: &HeaderMap) -> Response {
    let config = &s.config;
    let mut body = serde_json::json!({
        "app": IDENTITY_APP,
        "version": crate::VERSION,
        "port": config.port,
        "sidecar": true,
        "abiSha256": sidecar::abi_sha256_hex(),
        "abiVersion": lc_sim::abi::ABI_VERSION,
        "full2khz": config.sidecar.full_2khz,
        "ffb": config.ffb_relay.load(Ordering::SeqCst),
    });
    if let (Some(api), Some(obj)) = (&s.api, body.as_object_mut()) {
        for (k, v) in crate::api::identity_fields(api, headers) {
            obj.insert(k.to_owned(), v);
        }
    }
    ([(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "no-store")], body.to_string() + "\n").into_response()
}

/// A request's path, percent-decoded; `None` when it isn't UTF-8 or has a bad escape.
#[must_use]
pub fn percent_decode(p: &str) -> Option<String> {
    let b = p.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = |c: u8| (c as char).to_digit(16);
            let hi = hex(*b.get(i + 1)?)?;
            let lo = hex(*b.get(i + 2)?)?;
            out.push(u8::try_from(hi * 16 + lo).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A decoded path as the segments of a relative file name, and whether it ended in `/`; `None` when unsafe: no `.` or
/// `..` or empty segment, no backslash, colon or control character, at most 1024 bytes, and a leading `/`.
#[must_use]
pub fn split_path(p: &str) -> Option<(Vec<&str>, bool)> {
    if !p.starts_with('/') || p.len() > 1024 {
        return None;
    }
    let rest = &p[1..];
    if rest.is_empty() {
        return Some((Vec::new(), false));
    }
    let (rest, trailing) = rest.strip_suffix('/').map_or((rest, false), |r| (r, true));
    let segs: Vec<&str> = rest.split('/').collect();
    for s in &segs {
        if s.is_empty() || *s == "." || *s == ".." || s.chars().any(|c| c == '\\' || c == ':' || c.is_control()) {
            return None;
        }
    }
    Some((segs, trailing))
}

/// `root` with `segs` (from [`split_path`]) joined on.
#[must_use]
pub fn join(root: &Path, segs: &[&str]) -> PathBuf {
    let mut p = root.to_path_buf();
    for s in segs {
        p.push(s);
    }
    p
}

/// The `Cache-Control` for a URL path: Next's hashed build output never changes under its name.
#[must_use]
pub fn cache_control(url_path: &str) -> &'static str {
    if url_path.starts_with("/_next/static/") { "public, max-age=31536000, immutable" } else { "no-cache" }
}

/// A page or file of the export: `index.html` for `/`, else the name (without a trailing slash), `name.html`, then
/// `name/index.html`; else `404.html` with 404.
pub async fn serve_game(root: &Path, path: &str, headers: &HeaderMap, head: bool) -> Response {
    let Some((segs, trailing)) = split_path(path) else {
        return text(StatusCode::BAD_REQUEST, "bad path".to_owned());
    };
    let mut candidates = Vec::new();
    if segs.is_empty() {
        candidates.push(root.join("index.html"));
    } else {
        let base = join(root, &segs);
        if !trailing {
            candidates.push(base.clone());
            let mut html = base.clone().into_os_string();
            html.push(".html");
            candidates.push(PathBuf::from(html));
        }
        candidates.push(base.join("index.html"));
    }
    for c in candidates {
        if let Some(res) = serve_file(root, &c, headers, head).await {
            return res;
        }
    }
    not_found(root, headers, head).await
}

/// The export's `404.html` with 404 (a plain 404 when the export has none).
pub async fn not_found(root: &Path, headers: &HeaderMap, head: bool) -> Response {
    match serve_file(root, &root.join("404.html"), headers, head).await {
        Some(mut res) => {
            *res.status_mut() = StatusCode::NOT_FOUND;
            res.headers_mut().remove(header::ETAG);
            res
        }
        None => text(StatusCode::NOT_FOUND, "404 page not found".to_owned()),
    }
}

/// The content type the game's files need, by extension (the Go launcher's table, not the system's).
#[must_use]
pub fn content_type(name: &str) -> Option<&'static str> {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase())?;
    Some(match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "txt" => "text/plain; charset=utf-8",
        "xml" => "application/xml",
        "webmanifest" => "application/manifest+json",
        "wasm" => "application/wasm",
        "glb" => "model/gltf-binary",
        "gltf" => "model/gltf+json",
        "bin" => "application/octet-stream",
        "ktx2" => "image/ktx2",
        "webp" => "image/webp",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "ogg" => "audio/ogg",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "zip" => "application/zip",
        _ => return None,
    })
}

/// A regular file's content: its type, an ETag from its size and time, `Cache-Control` (immutable for `_next/static`),
/// `If-None-Match` and one byte range handled. `Err` when it isn't a regular file (the caller tries the next).
/// `None` when the file can't be opened or isn't a regular file inside `root`.
pub async fn serve_file(root: &Path, path: &Path, headers: &HeaderMap, head: bool) -> Option<Response> {
    // A link inside the folder must not lead out of it (Go's os.Root)
    let (real_root, real) = (tokio::fs::canonicalize(root).await.ok()?, tokio::fs::canonicalize(path).await.ok()?);
    if !real.starts_with(&real_root) {
        return None;
    }
    let meta = tokio::fs::metadata(&real).await.ok()?;
    if !meta.is_file() {
        return None;
    }
    let size = meta.len();
    let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).unwrap_or(Duration::ZERO);
    let etag = format!("\"{size:x}-{:x}\"", mtime.as_nanos());
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    let immutable = path.to_string_lossy().replace('\\', "/").contains("/_next/static/");

    let mut b = Response::builder()
        .header(header::ETAG, &etag)
        .header(header::LAST_MODIFIED, http_date(mtime.as_secs()))
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, if immutable { "public, max-age=31536000, immutable" } else { "no-cache" });
    if let Some(ct) = content_type(name) {
        b = b.header(header::CONTENT_TYPE, ct);
    }
    let if_none = headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()).unwrap_or_default();
    if !if_none.is_empty() && (if_none.trim() == "*" || if_none.split(',').any(|t| t.trim().trim_start_matches("W/") == etag)) {
        return b.status(StatusCode::NOT_MODIFIED).body(Body::empty()).ok();
    }
    let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok()).map(|r| parse_range(r, size));
    let (status, start, len) = match range {
        None | Some(RangeAsk::Whole) => (StatusCode::OK, 0, size),
        Some(RangeAsk::Part(s, e)) => {
            b = b.header(header::CONTENT_RANGE, format!("bytes {s}-{e}/{size}"));
            (StatusCode::PARTIAL_CONTENT, s, e - s + 1)
        }
        Some(RangeAsk::Unsatisfiable) => {
            return b.status(StatusCode::RANGE_NOT_SATISFIABLE).header(header::CONTENT_RANGE, format!("bytes */{size}")).body(Body::empty()).ok();
        }
    };
    b = b.status(status).header(header::CONTENT_LENGTH, len);
    if head {
        return b.body(Body::empty()).ok();
    }
    let file = tokio::fs::File::open(&real).await.ok()?;
    b.body(file_body(file, start, len).await.ok()?).ok()
}

/// `len` bytes of `file` from `start`, as a streamed body.
///
/// # Errors
/// When the file can't be read from `start`.
pub async fn file_body(mut file: tokio::fs::File, start: u64, len: u64) -> std::io::Result<Body> {
    if start > 0 {
        file.seek(std::io::SeekFrom::Start(start)).await?;
    }
    let stream = futures_util::stream::unfold((file.take(len), vec![0u8; 64 << 10]), |(mut f, mut buf)| async move {
        match f.read(&mut buf).await {
            Ok(0) => None,
            Ok(n) => Some((Ok::<_, std::io::Error>(axum::body::Bytes::copy_from_slice(&buf[..n])), (f, buf))),
            Err(e) => Some((Err(e), (f, buf))),
        }
    });
    Ok(Body::from_stream(stream))
}

/// What a `Range` header asks for.
#[derive(Debug, PartialEq, Eq)]
pub enum RangeAsk {
    /// The whole file
    Whole,
    /// The bytes from the first to the second, inclusive
    Part(u64, u64),
    /// Nothing it could have
    Unsatisfiable,
}

/// One `bytes=` range (several, or one that doesn't parse, are served whole).
#[must_use]
pub fn parse_range(r: &str, size: u64) -> RangeAsk {
    let Some(spec) = r.trim().strip_prefix("bytes=") else { return RangeAsk::Whole };
    if spec.contains(',') {
        return RangeAsk::Whole;
    }
    let Some((a, b)) = spec.trim().split_once('-') else { return RangeAsk::Whole };
    let (a, b) = (a.trim(), b.trim());
    let parsed = if a.is_empty() {
        match b.parse::<u64>() {
            Ok(0) => return RangeAsk::Unsatisfiable,
            Ok(n) => Some((size.saturating_sub(n), size.saturating_sub(1))),
            Err(_) => None,
        }
    } else {
        match (a.parse::<u64>(), b) {
            (Ok(s), "") => Some((s, size.saturating_sub(1))),
            (Ok(s), e) => e.parse::<u64>().ok().map(|e| (s, e.min(size.saturating_sub(1)))),
            _ => None,
        }
    };
    match parsed {
        None => RangeAsk::Whole,
        Some((s, e)) if size == 0 || s >= size || e < s => RangeAsk::Unsatisfiable,
        Some((s, e)) => RangeAsk::Part(s, e),
    }
}

/// An IMF-fixdate (`Sun, 06 Nov 1994 08:49:37 GMT`).
#[must_use]
pub fn http_date(secs: u64) -> String {
    let days = secs / 86_400;
    let rem = secs % 86_400;
    let (h, m, s) = (rem / 3600, rem % 3600 / 60, rem % 60);
    // Days to a civil date (Howard Hinnant's algorithm)
    let z = i64::try_from(days).unwrap_or(0) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    let weekday = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"][usize::try_from(days % 7).unwrap_or(0)];
    let mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][usize::try_from(month - 1).unwrap_or(0)];
    format!("{weekday}, {d:02} {mon} {year} {h:02}:{m:02}:{s:02} GMT")
}

/// Whether a LibreCorsa launcher answers on `127.0.0.1:<port>`: `GET /__launcher` within 2 s, no redirects, at most
/// 4 KB, and its `app` is [`IDENTITY_APP`]. A second start then opens the game in the running one.
pub async fn is_launcher(port: u16) -> bool {
    tokio::time::timeout(Duration::from_secs(2), probe(port)).await.unwrap_or(false)
}

async fn probe(port: u16) -> bool {
    let Ok(mut s) = TcpStream::connect(SocketAddr::from((Ipv4Addr::LOCALHOST, port))).await else {
        return false;
    };
    let req = format!("GET {IDENTITY_PATH} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n");
    if s.write_all(req.as_bytes()).await.is_err() {
        return false;
    }
    let mut buf = Vec::new();
    if (&mut s).take(4096 + 1024).read_to_end(&mut buf).await.is_err() {
        return false;
    }
    let text = String::from_utf8_lossy(&buf);
    let Some((head, body)) = text.split_once("\r\n\r\n") else { return false };
    if !head.starts_with("HTTP/1.1 200") && !head.starts_with("HTTP/1.0 200") {
        return false;
    }
    let body = if head.to_ascii_lowercase().contains("transfer-encoding: chunked") { dechunk(body) } else { body.to_owned() };
    body.len() <= 4096 && serde_json::from_str::<serde_json::Value>(&body).is_ok_and(|v| v["app"] == IDENTITY_APP)
}

fn dechunk(body: &str) -> String {
    let mut out = String::new();
    let mut rest = body;
    while let Some((size, after)) = rest.split_once("\r\n") {
        let Ok(n) = usize::from_str_radix(size.trim(), 16) else { break };
        if n == 0 || after.len() < n {
            break;
        }
        out.push_str(&after[..n]);
        rest = after[n..].trim_start_matches("\r\n");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts() {
        assert!(allowed_host("127.0.0.1:47826", 47_826) && allowed_host("LOCALHOST:47826", 47_826));
        assert!(!allowed_host("127.0.0.1:47827", 47_826) && !allowed_host("evil.example:47826", 47_826) && !allowed_host("", 47_826));
        assert!(!allowed_host("127.0.0.1", 47_826) && allowed_host("localhost", 80));
    }

    #[test]
    fn paths() {
        assert_eq!(split_path("/"), Some((vec![], false)));
        assert_eq!(split_path("/a/b.js"), Some((vec!["a", "b.js"], false)));
        assert_eq!(split_path("/play/"), Some((vec!["play"], true)));
        for bad in ["a", "/../x", "/a/../b", "/a//b", "/./a", "/a\\b", "/c:/x", "/a\u{0}b", "//"] {
            assert_eq!(split_path(bad), None, "{bad:?}");
        }
        assert_eq!(split_path(&format!("/{}", "a".repeat(1024))), None);
        assert_eq!(percent_decode("/%2e%2E/x").as_deref(), Some("/../x"));
        assert_eq!(percent_decode("/%zz"), None);
        assert_eq!(percent_decode("/%ff"), None);
    }

    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-9", 100), RangeAsk::Part(0, 9));
        assert_eq!(parse_range("bytes=90-", 100), RangeAsk::Part(90, 99));
        assert_eq!(parse_range("bytes=-10", 100), RangeAsk::Part(90, 99));
        assert_eq!(parse_range("bytes=50-500", 100), RangeAsk::Part(50, 99));
        assert_eq!(parse_range("bytes=100-", 100), RangeAsk::Unsatisfiable);
        assert_eq!(parse_range("bytes=0-1,4-5", 100), RangeAsk::Whole);
        assert_eq!(parse_range("items=0-1", 100), RangeAsk::Whole);
    }

    #[test]
    fn dates_and_types() {
        assert_eq!(http_date(784_111_777), "Sun, 06 Nov 1994 08:49:37 GMT");
        assert_eq!(http_date(0), "Thu, 01 Jan 1970 00:00:00 GMT");
        assert_eq!(content_type("app.MJS"), Some("text/javascript; charset=utf-8"));
        assert_eq!(content_type("lc_wasm_bg.wasm"), Some("application/wasm"));
        assert_eq!(content_type("noext"), None);
    }
}
