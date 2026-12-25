//! The site mirror: the live site's pages and files, kept on disk for offline play (`launcher/mirror.go`).
//!
//! With an upstream (`--site`; `https://librecorsa.org` in a release), every page and file outside `/mods/`, `/sim`,
//! `/__launcher` and `/api` comes from the live site, as the website would serve it, and is kept on disk: online the
//! game is the live one, hosted cars and circuits included (they live in the site's bucket, not in the export), and
//! offline it is what was kept, else the export bundled with the launcher (the seed), else the export's 404 page.
//!
//! How often the site is asked:
//! - Next's hashed build output (`/_next/static/`) never changes under its name: a kept copy is served without asking;
//! - pages and the files that say which build is current (navigations, `.html`, Next's `.txt` payloads,
//!   `offline-manifest.json`, `build.json`, `sw.js`, `manifest.webmanifest`) are asked about on every request, with
//!   the kept copy's validators (a 304 serves the copy);
//! - everything else (models, textures, sounds, track data, which keep their names when they change) is asked about
//!   once per path per launcher run, like `public/sw.js` does for hosted files.
//!
//! The site's hosted content ([`HOSTED_FOLDERS`]) is kept here and nowhere else in the desktop app: it is sent with
//! `Cache-Control: no-store` (no copy in the browser's HTTP cache, and `public/sw.js` doesn't keep a copy of its own),
//! and [`Mirror::probe_file`] and [`Mirror::keep_file`] let "Download all" fetch it ahead ([`crate::offline`]).
//!
//! A download is streamed to the browser while it is written to a temporary file, renamed into place once whole, so a
//! cut download never leaves a broken copy. A 404 from the site drops the kept copy. A 5xx, a network error or no
//! answer within the header timeout serves the kept copy (else the seed); after a network error the site is taken as
//! offline for a while, so offline play doesn't wait on every request.

use std::collections::HashSet;
use std::fs::{File, Metadata};
use std::io::{self, ErrorKind, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, UNIX_EPOCH};

use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri, header};
use axum::response::Response;
use http_body_util::BodyExt;
use hyper::body::Incoming;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;

use crate::cli::DEFAULT_SITE;
use crate::net::{self, HttpClient};
use crate::server::{self, RangeAsk};

/// The site's folders of hosted content (`cloudflare/proxy-guard.js`): cars, circuits and music. The desktop app keeps
/// these on disk for offline play, and "Remove downloaded content" removes these and nothing else.
pub const HOSTED_FOLDERS: [&str; 5] = ["cars", "tracks", "lc26", "gt3", "music"];
/// A download that brings nothing for this long is given up.
const STALLED_AFTER: Duration = Duration::from_secs(60);

/// How long the site has to start answering (a body then takes what it takes).
pub const UPSTREAM_HEADER_TIMEOUT: Duration = Duration::from_secs(6);
/// How long the site is taken as offline after a network error.
pub const UPSTREAM_DOWN_FOR: Duration = Duration::from_secs(30);

/// The whole size of a file, which the loading screen's progress reads (`cloudflare/worker.js`).
const X_FILE_SIZE: HeaderName = HeaderName::from_static("x-file-size");

/// What a mirror is made from.
pub struct MirrorConfig {
    /// The site's origin, as [`parse_site`] returns it (`https://librecorsa.org`)
    pub site: String,
    /// Where the site's files are kept; `None` when no folder could be used (files are then passed on, not kept)
    pub cache: Option<SiteCache>,
    /// Never contact the site (`--offline`): the cache and the seed only
    pub offline: bool,
    /// How long the site has to start answering ([`UPSTREAM_HEADER_TIMEOUT`])
    pub header_timeout: Duration,
    /// How long the site is taken as offline after a network error ([`UPSTREAM_DOWN_FOR`])
    pub down_for: Duration,
    /// Accept a plain-http site on loopback. For the tests' stand-in site only: never set from the command line
    pub allow_insecure_upstream: bool,
    /// Says when the site goes out of reach and comes back (stderr)
    pub notify: Arc<dyn Fn(&str) + Send + Sync>,
}

impl MirrorConfig {
    /// A release's settings for `site`: the real timeouts, https only, messages on stderr.
    #[must_use]
    pub fn new(site: String, cache: Option<SiteCache>, offline: bool) -> Self {
        Self {
            site,
            cache,
            offline,
            header_timeout: UPSTREAM_HEADER_TIMEOUT,
            down_for: UPSTREAM_DOWN_FOR,
            allow_insecure_upstream: false,
            notify: Arc::new(|msg: &str| eprintln!("{msg}")),
        }
    }
}

impl std::fmt::Debug for MirrorConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MirrorConfig")
            .field("site", &self.site)
            .field("cache", &self.cache)
            .field("offline", &self.offline)
            .field("header_timeout", &self.header_timeout)
            .field("down_for", &self.down_for)
            .field("allow_insecure_upstream", &self.allow_insecure_upstream)
            .finish_non_exhaustive()
    }
}

/// The site's side of the server: the upstream, the disk cache and what this run has checked.
pub struct Mirror {
    origin: String,
    offline: bool,
    cache: Option<SiteCache>,
    client: HttpClient,
    header_timeout: Duration,
    down_for: Duration,
    notify: Arc<dyn Fn(&str) + Send + Sync>,
    run: Mutex<RunState>,
}

impl std::fmt::Debug for Mirror {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Mirror").field("origin", &self.origin).field("offline", &self.offline).field("cache", &self.cache).finish_non_exhaustive()
    }
}

/// What this run has learned about the site.
#[derive(Default)]
struct RunState {
    /// The cache names this run has checked with the site (or downloaded)
    checked: HashSet<String>,
    /// The site isn't asked before then
    down_until: Option<Instant>,
}

/// How often a path is checked with the site.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SiteKind {
    /// Once per run (models, textures, sounds, track data)
    File,
    /// On every request (pages, and the files that say which build is current)
    Page,
    /// Never, once kept (Next's hashed build output)
    Immutable,
}

/// The files at the site's root that say which build is current.
const BUILD_FILES: [&str; 4] = ["offline-manifest.json", "build.json", "sw.js", "manifest.webmanifest"];

/// Whether `url_path` (decoded, as `/cars/…`) is one of the site's hosted files.
#[must_use]
pub fn is_hosted_path(url_path: &str) -> bool {
    let mut parts = url_path.trim_start_matches('/').split('/');
    let folder = parts.next().unwrap_or_default();
    parts.next().is_some() && HOSTED_FOLDERS.contains(&folder)
}

/// Whether `name` is a circuit's model whose name carries the hash of its contents (`public/sw.js`
/// `IMMUTABLE_ASSET`), so a kept copy is current for as long as it is kept.
fn content_hashed_model(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("tracks/").and_then(|n| n.strip_suffix(".glb")) else { return false };
    rest.rsplit_once('.').is_some_and(|(_, hash)| hash.len() >= 8 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// How often the site is asked about a request for `url_path`, kept as `name` ([`cache_name`]).
#[must_use]
pub fn classify(url_path: &str, name: &str, headers: &HeaderMap) -> SiteKind {
    if url_path.starts_with("/_next/static/") || content_hashed_model(name) {
        return SiteKind::Immutable;
    }
    if headers.get("sec-fetch-mode").is_some_and(|v| v.as_bytes() == b"navigate") || BUILD_FILES.contains(&name) {
        return SiteKind::Page;
    }
    // Next's .txt files are a page's payload for client-side navigation, made with each build
    match ext(name) {
        ".html" | ".txt" => SiteKind::Page,
        _ => SiteKind::File,
    }
}

/// The extension of the last segment of `name`, dot included (Go's `path.Ext`); "" when it has none.
fn ext(name: &str) -> &str {
    let last = name.rsplit('/').next().unwrap_or(name);
    last.rfind('.').map_or("", |i| &last[i..])
}

/// Where a URL path is kept (under `files/` and `meta/`): `/` and `/dir/` as `index.html`, a name without an
/// extension (a page: `/play`) as `<name>.html`, so a page and the folder of its payloads (`/play/__next.play.txt`)
/// never need the same name. The segments are [`server::split_path`]'s, so nothing leaves the folder.
#[must_use]
pub fn cache_name(segs: &[&str], trailing: bool) -> String {
    let Some(last) = segs.last() else {
        return "index.html".to_owned();
    };
    let name = segs.join("/");
    if trailing {
        format!("{name}/index.html")
    } else if ext(last).is_empty() {
        format!("{name}.html")
    } else {
        name
    }
}

/// Checks a `--site` value and returns its origin (`https://librecorsa.org`): https, a host name that isn't a
/// loopback, private or link-local address, an optional port, nothing else ("" stays "": no upstream). With
/// `allow_insecure` (the tests' stand-in site), a loopback host is accepted on http too.
///
/// # Errors
/// What is wrong with the value, for the command line.
pub fn parse_site(raw: &str, allow_insecure: bool) -> Result<String, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(String::new());
    }
    let bad = || format!("--site {raw}: expected an origin such as {DEFAULT_SITE}");
    let (scheme, rest) = raw.split_once("://").ok_or_else(bad)?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "https" && scheme != "http" {
        return Err(bad());
    }
    let authority = rest.strip_suffix('/').unwrap_or(rest);
    // No path, query, fragment or user: an origin only
    if authority.is_empty() || authority.contains(['/', '?', '#', '@', '\\']) || authority.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(bad());
    }
    let parsed: axum::http::uri::Authority = authority.parse().map_err(|_| bad())?;
    let host = parsed.host().trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    if host.is_empty() || (authority.contains(':') && !authority.ends_with(']') && parsed.port_u16().is_none()) {
        return Err(bad());
    }
    let origin = format!("{scheme}://{}", authority.to_ascii_lowercase());
    let local = HostClass::of(&host);
    if allow_insecure && local == HostClass::Loopback {
        return Ok(origin);
    }
    if scheme != "https" {
        return Err(format!("--site {raw}: the site must be https"));
    }
    if local != HostClass::Public {
        return Err(format!("--site {raw}: the site can't be a loopback, private or numeric address"));
    }
    Ok(origin)
}

/// What a site's host name is, by its name alone (a DNS name that resolves to a private address isn't seen here).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HostClass {
    /// This computer: `localhost`, `*.localhost`, 127.0.0.0/8, `::1`
    Loopback,
    /// A private, link-local, shared, unspecified or broadcast address, or a number a resolver might read as one
    /// (`127.1`, `2130706433`, `0x7f000001`)
    Private,
    /// Anything else
    Public,
}

impl HostClass {
    fn of(host: &str) -> Self {
        if host == "localhost" || host.ends_with(".localhost") {
            return Self::Loopback;
        }
        match host.parse::<IpAddr>() {
            Ok(IpAddr::V4(v4)) => Self::of_v4(v4),
            Ok(IpAddr::V6(v6)) => v6.to_ipv4_mapped().map_or_else(|| Self::of_v6(v6), Self::of_v4),
            Err(_) => {
                // A real top-level domain is never a number
                let last = host.trim_end_matches('.').rsplit('.').next().unwrap_or_default();
                let hex = last.strip_prefix("0x").is_some_and(|h| h.chars().all(|c| c.is_ascii_hexdigit()));
                if last.is_empty() || last.chars().all(|c| c.is_ascii_digit()) || hex { Self::Private } else { Self::Public }
            }
        }
    }

    fn of_v4(ip: Ipv4Addr) -> Self {
        let [a, b, ..] = ip.octets();
        if ip.is_loopback() {
            Self::Loopback
        } else if ip.is_private() || ip.is_link_local() || ip.is_unspecified() || ip.is_broadcast() || a == 0 || (a == 100 && (64..128).contains(&b)) {
            Self::Private
        } else {
            Self::Public
        }
    }

    fn of_v6(ip: Ipv6Addr) -> Self {
        let first = ip.segments()[0];
        if ip.is_loopback() {
            Self::Loopback
        } else if ip.is_unspecified() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80 {
            Self::Private
        } else {
            Self::Public
        }
    }
}

/// The upstream for this run: `--site` when given ("" turns it off), else the live site in a release and none in a
/// clone, where developers serve their own build.
///
/// # Errors
/// As [`parse_site`].
pub fn resolve_site(value: &str, given: bool, clone: bool) -> Result<String, String> {
    if !given {
        return if clone { Ok(String::new()) } else { parse_site(DEFAULT_SITE, false) };
    }
    parse_site(value, false)
}

impl Mirror {
    /// Mirrors `config.site`, checked again by [`parse_site`].
    ///
    /// # Errors
    /// When the site isn't an acceptable origin, or the HTTP client can't be made.
    pub fn new(config: MirrorConfig) -> Result<Self, String> {
        let origin = parse_site(&config.site, config.allow_insecure_upstream)?;
        if origin.is_empty() {
            return Err("no site to mirror".to_owned());
        }
        let client = net::client().map_err(|e| e.to_string())?;
        Ok(Self {
            origin,
            offline: config.offline,
            cache: config.cache,
            client,
            header_timeout: config.header_timeout,
            down_for: config.down_for,
            notify: config.notify,
            run: Mutex::new(RunState::default()),
        })
    }

    /// The site's origin (`https://librecorsa.org`).
    #[must_use]
    pub fn origin(&self) -> &str {
        &self.origin
    }

    /// Whether the site is never contacted (`--offline`).
    #[must_use]
    pub fn offline(&self) -> bool {
        self.offline
    }

    /// The cache, when there is one.
    #[must_use]
    pub fn cache(&self) -> Option<&SiteCache> {
        self.cache.as_ref()
    }

    fn run(&self) -> std::sync::MutexGuard<'_, RunState> {
        self.run.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn was_checked(&self, name: &str) -> bool {
        self.run().checked.contains(name)
    }

    fn set_checked(&self, name: &str) {
        self.run().checked.insert(name.to_owned());
    }

    /// Whether a network error was seen less than the down time ago.
    #[must_use]
    pub fn is_down(&self) -> bool {
        self.run().down_until.is_some_and(|t| Instant::now() < t)
    }

    /// Takes the site as offline for the down time, after a network error.
    pub fn mark_down(&self, err: &str) {
        let was = {
            let mut run = self.run();
            let was = run.down_until.is_some();
            run.down_until = Some(Instant::now() + self.down_for);
            was
        };
        if !was {
            (self.notify)(&format!("{} can't be reached ({err}): serving what is kept here", self.origin));
        }
    }

    /// The site answered.
    pub fn mark_up(&self) {
        let was = self.run().down_until.take().is_some();
        if was {
            (self.notify)(&format!("{} answers again", self.origin));
        }
    }

    /// Keeps a redirect on the launcher: an address on the site becomes the same path here.
    #[must_use]
    pub fn local_location(&self, loc: &str) -> String {
        match loc.strip_prefix(self.origin.as_str()) {
            Some(rest) if rest.is_empty() || rest.starts_with(['/', '?', '#']) => {
                if rest.starts_with('/') { rest.to_owned() } else { format!("/{rest}") }
            }
            _ => loc.to_owned(),
        }
    }

    /// Answers a GET or HEAD for one of the site's paths (`url_path`, decoded; `uri` as the browser sent it) from the
    /// site, the cache, the seed in `game_dir` or the export's 404 page, as the module's rules say.
    pub async fn serve(self: &Arc<Self>, game_dir: &Path, url_path: &str, method: &Method, uri: &Uri, headers: &HeaderMap) -> Response {
        let mut res = self.answer(game_dir, url_path, method, uri, headers).await;
        // A hosted file this folder keeps has no second copy in the browser
        let status = res.status();
        if self.cache.is_some() && is_hosted_path(url_path) && (status.is_success() || status == StatusCode::NOT_MODIFIED) {
            res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        }
        res
    }

    async fn answer(self: &Arc<Self>, game_dir: &Path, url_path: &str, method: &Method, uri: &Uri, headers: &HeaderMap) -> Response {
        let head = method == Method::HEAD;
        let Some((segs, trailing)) = server::split_path(url_path) else {
            return server::not_found(game_dir, headers, head).await;
        };
        let name = cache_name(&segs, trailing);
        let kind = classify(url_path, &name, headers);
        let kept = self.cache.as_ref().and_then(|c| c.open(&name));
        let reuse = self.offline || kind == SiteKind::Immutable || (kind == SiteKind::File && self.was_checked(&name));
        let kept = match kept {
            Some(k) if reuse => return serve_kept(url_path, headers, head, k).await,
            other => other,
        };
        if self.offline || self.is_down() {
            return self.fallback(game_dir, url_path, headers, head, kept).await;
        }
        // A part of a file not kept, or a HEAD for one, goes to the site as it is and is not kept. A media element asks
        // for a whole file as `bytes=0-`: that is downloaded and kept like any other (music plays offline then)
        let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok()).map(str::trim).unwrap_or_default();
        let from_start = range == "bytes=0-";
        let pass_through = kept.is_none() && ((!range.is_empty() && !from_start) || head);
        let res = match self.fetch(method, uri, headers, kept.as_ref().map(|k| &k.meta), pass_through).await {
            Ok(res) => res,
            Err(e) => {
                self.mark_down(&e);
                return self.fallback(game_dir, url_path, headers, head, kept).await;
            }
        };
        self.mark_up();
        let status = res.status();
        if let Some(k) = kept {
            if status == StatusCode::NOT_MODIFIED || (status == StatusCode::OK && same_version(res.headers(), &k.meta)) {
                // A site that ignored the condition sends the whole file again: none of it is read
                self.set_checked(&name);
                return serve_kept(url_path, headers, head, k).await;
            }
            if status.is_server_error() {
                return serve_kept(url_path, headers, head, k).await;
            }
            // Another version, or none: the kept file is closed before it is replaced or dropped
        }
        if status == StatusCode::NOT_FOUND || status == StatusCode::GONE {
            // The site no longer has it: neither does the cache. The site's 404 page is passed on
            if let Some(c) = &self.cache {
                c.drop_kept(&name);
            }
            return self.pass_on(url_path, head, res);
        }
        if status.is_server_error() {
            return server::serve_game(game_dir, url_path, headers, head).await;
        }
        if status == StatusCode::OK && !pass_through && method == Method::GET {
            return self.keep_and_serve(url_path, name, res, from_start);
        }
        // A redirect, another 4xx, a part of a file, a HEAD
        self.pass_on(url_path, head, res)
    }

    /// Asks the site for the request's path: conditional on the kept copy's validators, or (`pass_through`) with the
    /// browser's Range as it is. Only what a static site needs is sent along; never a cookie, and no compression, so
    /// what is kept is the file as the site holds it.
    async fn fetch(&self, method: &Method, uri: &Uri, headers: &HeaderMap, kept: Option<&KeptMeta>, pass_through: bool) -> Result<hyper::Response<Incoming>, String> {
        let pq = uri.path_and_query().map_or("/", |p| p.as_str());
        let mut b = hyper::Request::builder().method(method.clone()).uri(format!("{}{pq}", self.origin));
        for k in [header::ACCEPT, header::ACCEPT_LANGUAGE, header::USER_AGENT] {
            if let Some(v) = headers.get(&k).filter(|v| !v.is_empty()) {
                b = b.header(k, v);
            }
        }
        if headers.get(header::USER_AGENT).is_none_or(HeaderValue::is_empty) {
            b = b.header(header::USER_AGENT, concat!("librecorsa-launcher/", env!("CARGO_PKG_VERSION")));
        }
        b = b.header(header::ACCEPT_ENCODING, "identity");
        if pass_through {
            for k in [header::RANGE, header::IF_RANGE] {
                if let Some(v) = headers.get(&k).filter(|v| !v.is_empty()) {
                    b = b.header(k, v);
                }
            }
        } else if let Some(m) = kept {
            if !m.etag.is_empty() {
                b = b.header(header::IF_NONE_MATCH, &m.etag);
            } else if !m.last_modified.is_empty() {
                b = b.header(header::IF_MODIFIED_SINCE, &m.last_modified);
            }
        }
        let req = b.body(Body::empty()).map_err(|e| e.to_string())?;
        match tokio::time::timeout(self.header_timeout, self.client.request(req)).await {
            Err(_) => Err("no answer in time".to_owned()),
            Ok(Err(e)) => Err(net::error_chain(&e)),
            Ok(Ok(res)) => Ok(res),
        }
    }

    /// Answers without the site: the kept copy, else the seed (the export bundled with the launcher), else the
    /// export's 404 page.
    async fn fallback(&self, game_dir: &Path, url_path: &str, headers: &HeaderMap, head: bool, kept: Option<KeptFile>) -> Response {
        match kept {
            Some(k) => serve_kept(url_path, headers, head, k).await,
            None => server::serve_game(game_dir, url_path, headers, head).await,
        }
    }

    /// Streams a 200 from the site to the browser while writing it to the cache, and keeps it once whole. Asked for
    /// `bytes=0-` (`from_start`), it answers 206 with the whole file when its length is known, so a media element knows
    /// it may ask for parts later.
    fn keep_and_serve(self: &Arc<Self>, url_path: &str, name: String, res: hyper::Response<Incoming>, from_start: bool) -> Response {
        let (parts, body) = res.into_parts();
        let src = &parts.headers;
        let mut out = Response::new(Body::empty());
        let h = out.headers_mut();
        copy_headers(h, src, &[header::CONTENT_TYPE, header::ETAG, header::LAST_MODIFIED, X_FILE_SIZE, header::CONTENT_ENCODING]);
        if !h.contains_key(header::CONTENT_TYPE) {
            if let Some(ct) = server::content_type(&name) {
                h.insert(header::CONTENT_TYPE, HeaderValue::from_static(ct));
            }
        }
        let length = content_length(src);
        if let Some(n) = length {
            h.insert(header::CONTENT_LENGTH, HeaderValue::from(n));
        }
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static(server::cache_control(url_path)));
        if let Some(n) = length.filter(|n| from_start && *n > 0) {
            h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
            if let Ok(v) = HeaderValue::from_str(&format!("bytes 0-{}/{n}", n - 1)) {
                h.insert(header::CONTENT_RANGE, v);
            }
            *out.status_mut() = StatusCode::PARTIAL_CONTENT;
        }
        // The site asked for no encoding; one that sends one anyway is passed on as it is, and not kept
        let encoded = src.get(header::CONTENT_ENCODING).is_some_and(|v| !v.as_bytes().eq_ignore_ascii_case(b"identity"));
        let tmp = match &self.cache {
            Some(c) if keepable(parts.status, src) && !encoded => c.create().ok(),
            _ => None,
        };
        let mut tee = Tee {
            mirror: Arc::clone(self),
            body,
            tmp: tmp.map(|(f, p)| (tokio::fs::File::from_std(f), p)),
            n: 0,
            length,
            stated: header_str(src, &X_FILE_SIZE).and_then(|v| v.trim().parse::<u64>().ok()).filter(|n| *n > 0),
            meta: KeptMeta {
                etag: header_str(src, &header::ETAG).unwrap_or_default().to_owned(),
                last_modified: header_str(src, &header::LAST_MODIFIED).unwrap_or_default().to_owned(),
                content_type: header_str(src, &header::CONTENT_TYPE).unwrap_or_default().to_owned(),
                ..KeptMeta::default()
            },
            name,
            done: false,
        };
        if hyper::body::Body::is_end_stream(&tee.body) {
            // An empty file: the server never asks its body for anything, so it is kept now
            if let Some((f, path)) = tee.tmp.take() {
                drop(f);
                tee.keep(&path, true);
            }
            return out;
        }
        *out.body_mut() = Body::from_stream(futures_util::stream::unfold(tee, Tee::step));
        out
    }

    /// Forgets that this run has checked the hosted files with the site, after they were removed.
    pub fn forget_hosted(&self) {
        self.run().checked.retain(|name| !is_hosted_path(&format!("/{name}")));
    }

    /// Asks the site about the file at `url_path` (a URL path as a page writes it, percent-encoded) without reading
    /// it: what [`Self::keep_file`] would do for it.
    ///
    /// # Errors
    /// As [`Self::keep_file`].
    pub async fn probe_file(&self, url_path: &str) -> Result<Probe, KeepError> {
        let (name, uri, kept) = self.locate(url_path)?;
        let res = self.ask(&Method::HEAD, &uri, kept.as_ref()).await?;
        let status = res.status();
        if let Some(size) = self.still_current(&name, status, res.headers(), kept) {
            return Ok(Probe::Current(size));
        }
        match status {
            StatusCode::OK => Ok(Probe::Fetch(declared_size(res.headers()))),
            StatusCode::NOT_FOUND | StatusCode::GONE => Ok(Probe::Missing),
            other => Err(KeepError::Status(other.as_u16())),
        }
    }

    /// Brings the kept copy of the file at `url_path` up to date: downloaded to `tmp/` and renamed into place once
    /// whole, or left as it is when the site says it is current. `progress` hears each piece's size. Dropping the
    /// future cancels the download and removes the temporary file.
    ///
    /// # Errors
    /// When there is nowhere to keep it, the site is never asked (`--offline`) or can't be reached (the back-off then
    /// starts), it answers something else than the file, the download comes short or the disk won't take it.
    pub async fn keep_file(&self, url_path: &str, progress: &(dyn Fn(u64) + Send + Sync)) -> Result<Kept, KeepError> {
        let (name, uri, kept) = self.locate(url_path)?;
        let cache = self.cache.as_ref().ok_or(KeepError::NoCache)?;
        let res = self.ask(&Method::GET, &uri, kept.as_ref()).await?;
        let status = res.status();
        if let Some(size) = self.still_current(&name, status, res.headers(), kept) {
            return Ok(Kept::Current(size));
        }
        if status == StatusCode::NOT_FOUND || status == StatusCode::GONE {
            cache.drop_kept(&name);
            return Ok(Kept::Missing);
        }
        let (parts, mut body) = res.into_parts();
        if status != StatusCode::OK {
            return Err(KeepError::Status(status.as_u16()));
        }
        let h = &parts.headers;
        let encoded = h.get(header::CONTENT_ENCODING).is_some_and(|v| !v.as_bytes().eq_ignore_ascii_case(b"identity"));
        if !keepable(status, h) || encoded {
            return Err(KeepError::NotKeepable);
        }
        let (length, stated) = (content_length(h), header_str(h, &X_FILE_SIZE).and_then(|v| v.trim().parse::<u64>().ok()).filter(|n| *n > 0));
        let meta = KeptMeta {
            etag: header_str(h, &header::ETAG).unwrap_or_default().to_owned(),
            last_modified: header_str(h, &header::LAST_MODIFIED).unwrap_or_default().to_owned(),
            content_type: header_str(h, &header::CONTENT_TYPE).unwrap_or_default().to_owned(),
            ..KeptMeta::default()
        };
        let (file, path) = cache.create().map_err(|e| KeepError::Io(e.to_string()))?;
        // Declared before the file, so it is closed by the time the guard removes it
        let mut unfinished = RemoveOnDrop(Some(path));
        let mut file = tokio::fs::File::from_std(file);
        let mut n = 0u64;
        loop {
            let frame = match tokio::time::timeout(STALLED_AFTER, body.frame()).await {
                Err(_) => return Err(self.unreachable("the download stalled".to_owned())),
                Ok(None) => break,
                Ok(Some(Err(e))) => return Err(self.unreachable(e.to_string())),
                Ok(Some(Ok(frame))) => frame,
            };
            let Ok(data) = frame.into_data() else { continue };
            file.write_all(&data).await.map_err(|e| KeepError::Io(e.to_string()))?;
            n += data.len() as u64;
            progress(data.len() as u64);
        }
        file.flush().await.map_err(|e| KeepError::Io(e.to_string()))?;
        drop(file);
        if length.is_some_and(|l| l != n) || stated.is_some_and(|s| s != n) {
            return Err(KeepError::Short);
        }
        let Some(tmp) = unfinished.0.take() else { return Err(KeepError::Io("no temporary file".to_owned())) };
        cache.commit(&tmp, &name, meta).map_err(|e| KeepError::Io(e.to_string()))?;
        self.set_checked(&name);
        Ok(Kept::Downloaded(n))
    }

    /// The cache name, the request's URI and the kept record of the file at `url_path`.
    fn locate(&self, url_path: &str) -> Result<(String, Uri, Option<KeptMeta>), KeepError> {
        let cache = self.cache.as_ref().ok_or(KeepError::NoCache)?;
        if self.offline {
            return Err(KeepError::Offline);
        }
        let uri: Uri = url_path.parse().map_err(|_| KeepError::BadPath)?;
        let decoded = server::percent_decode(uri.path()).ok_or(KeepError::BadPath)?;
        let (segs, trailing) = server::split_path(&decoded).ok_or(KeepError::BadPath)?;
        let name = cache_name(&segs, trailing);
        let kept = cache.open(&name).map(|k| k.meta);
        Ok((name, uri, kept))
    }

    /// One request to the site for [`Self::probe_file`] and [`Self::keep_file`], minding the back-off.
    async fn ask(&self, method: &Method, uri: &Uri, kept: Option<&KeptMeta>) -> Result<hyper::Response<Incoming>, KeepError> {
        if self.is_down() {
            return Err(KeepError::Unreachable("the site was out of reach a moment ago".to_owned()));
        }
        match self.fetch(method, uri, &HeaderMap::new(), kept, false).await {
            Ok(res) => {
                self.mark_up();
                Ok(res)
            }
            Err(e) => Err(self.unreachable(e)),
        }
    }

    fn unreachable(&self, why: String) -> KeepError {
        self.mark_down(&why);
        KeepError::Unreachable(why)
    }

    /// The kept copy's size when the site's answer says it is the current one.
    fn still_current(&self, name: &str, status: StatusCode, headers: &HeaderMap, kept: Option<KeptMeta>) -> Option<u64> {
        let meta = kept?;
        let current = status == StatusCode::NOT_MODIFIED || (status == StatusCode::OK && same_version(headers, &meta));
        current.then(|| {
            self.set_checked(name);
            u64::try_from(meta.size).unwrap_or(0)
        })
    }

    /// Answers with the site's answer as it is (status, the headers a file needs, the body), keeping nothing.
    fn pass_on(&self, url_path: &str, head: bool, res: hyper::Response<Incoming>) -> Response {
        let (parts, body) = res.into_parts();
        let src = &parts.headers;
        let mut out = Response::new(if head { Body::empty() } else { Body::new(body) });
        *out.status_mut() = parts.status;
        let h = out.headers_mut();
        copy_headers(
            h,
            src,
            &[header::CONTENT_TYPE, header::CONTENT_RANGE, header::ACCEPT_RANGES, header::ETAG, header::LAST_MODIFIED, X_FILE_SIZE, header::CONTENT_ENCODING],
        );
        if let Some(n) = content_length(src) {
            h.insert(header::CONTENT_LENGTH, HeaderValue::from(n));
        }
        if let Some(loc) = header_str(src, &header::LOCATION).filter(|l| !l.is_empty()) {
            if let Ok(v) = HeaderValue::from_str(&self.local_location(loc)) {
                h.insert(header::LOCATION, v);
            }
        }
        let cc = if parts.status.is_success() { server::cache_control(url_path) } else { "no-store" };
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cc));
        out
    }
}

/// What [`Mirror::keep_file`] would do with a file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Probe {
    /// The kept copy is current (its size)
    Current(u64),
    /// It has to be downloaded (its size, when the site states it)
    Fetch(Option<u64>),
    /// The site has no such file
    Missing,
}

/// What [`Mirror::keep_file`] did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kept {
    /// The kept copy was current (its size)
    Current(u64),
    /// Downloaded and kept (its size)
    Downloaded(u64),
    /// The site has no such file (a kept one is dropped)
    Missing,
}

/// Why a file couldn't be kept.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum KeepError {
    /// There is no folder to keep it in
    NoCache,
    /// The launcher never contacts the site (`--offline`)
    Offline,
    /// Not a path on the site
    BadPath,
    /// The site can't be reached, or the download stalled or broke off
    Unreachable(String),
    /// The site answered something else than the file
    Status(u16),
    /// The site asks that it isn't stored, or sent it encoded
    NotKeepable,
    /// Shorter or longer than the site said
    Short,
    /// The disk won't take it
    Io(String),
}

/// Removes a temporary file unless it was taken out: a download cancelled or failed half way.
struct RemoveOnDrop(Option<PathBuf>);

impl Drop for RemoveOnDrop {
    fn drop(&mut self) {
        if let Some(p) = self.0.take() {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// A download on its way to the browser and to the cache.
struct Tee {
    mirror: Arc<Mirror>,
    body: Incoming,
    /// The temporary file and its path, while the download is being kept
    tmp: Option<(tokio::fs::File, PathBuf)>,
    /// Bytes so far
    n: u64,
    /// The site's Content-Length
    length: Option<u64>,
    /// The site's X-File-Size
    stated: Option<u64>,
    meta: KeptMeta,
    name: String,
    done: bool,
}

impl Tee {
    async fn step(mut self) -> Option<(io::Result<Bytes>, Self)> {
        if self.done {
            return None;
        }
        loop {
            match self.body.frame().await {
                None => {
                    self.done = true;
                    self.finish().await;
                    return None;
                }
                Some(Err(e)) => {
                    // A cut download: the browser must not take what came for the whole file, so the answer is cut too
                    self.done = true;
                    self.discard();
                    return Some((Err(io::Error::other(e)), self));
                }
                Some(Ok(frame)) => {
                    let Ok(data) = frame.into_data() else { continue };
                    self.n += data.len() as u64;
                    if let Some((f, _)) = self.tmp.as_mut() {
                        if f.write_all(&data).await.is_err() {
                            self.discard(); // a full disk: the browser still gets the file
                        }
                    }
                    // A body of known length is whole with its last byte, and the server stops asking for more once the
                    // browser has it all: it is kept now. Over HTTP/2 the end of the stream may only come in a frame of
                    // its own, which nothing then asks for, so the length the site stated says it as well
                    if hyper::body::Body::is_end_stream(&self.body) || self.length.is_some_and(|l| self.n >= l) {
                        self.done = true;
                        self.finish().await;
                    }
                    return Some((Ok(data), self));
                }
            }
        }
    }

    /// The whole answer came: kept when its length is the one the site stated.
    async fn finish(&mut self) {
        let Some((mut f, path)) = self.tmp.take() else { return };
        let flushed = f.flush().await.is_ok();
        drop(f);
        self.keep(&path, flushed);
    }

    /// Moves the download at `path` into the cache when it was written whole and its length is the one the site
    /// stated; else removes it.
    fn keep(&mut self, path: &Path, written: bool) {
        let short = self.length.is_some_and(|l| l != self.n) || self.stated.is_some_and(|s| s != self.n);
        let Some(cache) = self.mirror.cache.as_ref().filter(|_| written && !short) else {
            let _ = std::fs::remove_file(path);
            return;
        };
        if cache.commit(path, &self.name, std::mem::take(&mut self.meta)).is_ok() {
            self.mirror.set_checked(&self.name);
        }
    }

    fn discard(&mut self) {
        if let Some((f, path)) = self.tmp.take() {
            drop(f);
            let _ = std::fs::remove_file(path);
        }
    }
}

impl Drop for Tee {
    /// The browser went away before the end: nothing is kept.
    fn drop(&mut self) {
        self.discard();
    }
}

/// Answers with the kept copy, under the site's validators, with Range and the browser's own conditions handled.
async fn serve_kept(url_path: &str, headers: &HeaderMap, head: bool, kept: KeptFile) -> Response {
    let KeptFile { file, meta } = kept;
    let size = u64::try_from(meta.size).unwrap_or(0);
    let mut out = Response::new(Body::empty());
    let h = out.headers_mut();
    let ct = if meta.content_type.is_empty() { server::content_type(&meta.path).unwrap_or_default() } else { meta.content_type.as_str() };
    if let Ok(v) = HeaderValue::from_str(ct) {
        if !ct.is_empty() {
            h.insert(header::CONTENT_TYPE, v);
        }
    }
    for (k, v) in [(header::ETAG, &meta.etag), (header::LAST_MODIFIED, &meta.last_modified)] {
        if let Some(v) = Some(v).filter(|v| !v.is_empty()).and_then(|v| HeaderValue::from_str(v).ok()) {
            h.insert(k, v);
        }
    }
    h.insert(X_FILE_SIZE, HeaderValue::from(size));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(server::cache_control(url_path)));
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));

    if not_modified(headers, &meta) {
        *out.status_mut() = StatusCode::NOT_MODIFIED;
        return out;
    }
    let mut range = header_str(headers, &header::RANGE).map(|r| server::parse_range(r, size));
    // If-Range: the part only of the version the browser has, else the whole file
    if let Some(cond) = header_str(headers, &header::IF_RANGE) {
        let strong = !meta.etag.is_empty() && !meta.etag.starts_with("W/") && cond == meta.etag;
        if !strong && (meta.last_modified.is_empty() || cond != meta.last_modified) {
            range = None;
        }
    }
    let (start, len) = match range {
        None | Some(RangeAsk::Whole) => (0, size),
        Some(RangeAsk::Part(s, e)) => {
            if let Ok(v) = HeaderValue::from_str(&format!("bytes {s}-{e}/{size}")) {
                out.headers_mut().insert(header::CONTENT_RANGE, v);
            }
            *out.status_mut() = StatusCode::PARTIAL_CONTENT;
            (s, e - s + 1)
        }
        Some(RangeAsk::Unsatisfiable) => {
            if let Ok(v) = HeaderValue::from_str(&format!("bytes */{size}")) {
                out.headers_mut().insert(header::CONTENT_RANGE, v);
            }
            *out.status_mut() = StatusCode::RANGE_NOT_SATISFIABLE;
            return out;
        }
    };
    out.headers_mut().insert(header::CONTENT_LENGTH, HeaderValue::from(len));
    if head {
        return out;
    }
    match server::file_body(tokio::fs::File::from_std(file), start, len).await {
        Ok(body) => *out.body_mut() = body,
        Err(_) => return server::text(StatusCode::INTERNAL_SERVER_ERROR, "the kept copy can't be read".to_owned()),
    }
    out
}

/// Whether the browser's own validators (If-None-Match, else If-Modified-Since) match the kept copy.
fn not_modified(headers: &HeaderMap, meta: &KeptMeta) -> bool {
    if let Some(inm) = header_str(headers, &header::IF_NONE_MATCH) {
        if meta.etag.is_empty() {
            return false;
        }
        let ours = meta.etag.trim_start_matches("W/");
        return inm.trim() == "*" || inm.split(',').any(|t| t.trim().trim_start_matches("W/") == ours);
    }
    header_str(headers, &header::IF_MODIFIED_SINCE).is_some_and(|ims| !meta.last_modified.is_empty() && ims.trim() == meta.last_modified)
}

fn header_str<'a>(h: &'a HeaderMap, k: &HeaderName) -> Option<&'a str> {
    h.get(k).and_then(|v| v.to_str().ok())
}

fn content_length(h: &HeaderMap) -> Option<u64> {
    header_str(h, &header::CONTENT_LENGTH).and_then(|v| v.trim().parse().ok())
}

/// The whole file's size as the site states it: X-File-Size, else Content-Length.
fn declared_size(h: &HeaderMap) -> Option<u64> {
    header_str(h, &X_FILE_SIZE).and_then(|v| v.trim().parse::<u64>().ok()).filter(|n| *n > 0).or_else(|| content_length(h))
}

fn copy_headers(dst: &mut HeaderMap, src: &HeaderMap, names: &[HeaderName]) {
    for k in names {
        if let Some(v) = src.get(k).filter(|v| !v.is_empty()) {
            dst.insert(k.clone(), v.clone());
        }
    }
}

/// A whole answer the site lets be stored.
fn keepable(status: StatusCode, h: &HeaderMap) -> bool {
    status == StatusCode::OK && !header_str(h, &header::CACHE_CONTROL).is_some_and(|cc| cc.to_ascii_lowercase().contains("no-store"))
}

/// Whether a 200 is the kept copy again (weak and strong forms of one ETag are the same).
fn same_version(h: &HeaderMap, meta: &KeptMeta) -> bool {
    let a = header_str(h, &header::ETAG).unwrap_or_default();
    let b = meta.etag.as_str();
    if !a.is_empty() && !b.is_empty() {
        return a.trim_start_matches("W/") == b.trim_start_matches("W/");
    }
    let lm = header_str(h, &header::LAST_MODIFIED).unwrap_or_default();
    a.is_empty() && b.is_empty() && !lm.is_empty() && lm == meta.last_modified
}

/// A kept file's record, as `meta/<name>.json` holds it (the Go launcher's names, so a player's cache is reused).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeptMeta {
    /// The cache name, as asked: on a folder that ignores case, a name that differs only in case finds another
    /// path's file, and its record says so
    pub path: String,
    /// The site's ETag
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub etag: String,
    /// The site's Last-Modified
    #[serde(rename = "lastModified", default, skip_serializing_if = "String::is_empty")]
    pub last_modified: String,
    /// The site's Content-Type
    #[serde(rename = "contentType", default, skip_serializing_if = "String::is_empty")]
    pub content_type: String,
    /// The file's size when it was kept
    pub size: i64,
    /// The file's modification time when it was kept (Unix nanoseconds)
    pub mtime: i64,
}

/// An open kept file and its record.
#[derive(Debug)]
pub struct KeptFile {
    /// The file, opened once: what is served is what was checked
    pub file: File,
    /// Its record
    pub meta: KeptMeta,
}

/// The folder the site's files are kept in:
///
/// ```text
/// files/<name>       the file as the browser gets it
/// meta/<name>.json   its validators and type (KeptMeta)
/// tmp/               downloads in progress, emptied at start
/// ```
///
/// A record names the size and time of the file it describes, so a file replaced without its record (a crash between
/// the two renames) is never served under another version's validators.
#[derive(Debug)]
pub struct SiteCache {
    root: PathBuf,
    /// `root/files`, resolved, which no kept file may lead out of
    real_files: PathBuf,
    /// One commit or drop at a time, so two downloads of a file don't mix a file with the other's record
    lock: Mutex<()>,
}

impl SiteCache {
    /// Opens (making it if needed) the cache folder, only this user's, and empties its `tmp/`.
    ///
    /// # Errors
    /// When the folders can't be made or emptied.
    pub fn open_dir(dir: &Path) -> io::Result<Self> {
        make_dirs(dir)?;
        match std::fs::remove_dir_all(dir.join("tmp")) {
            Err(e) if e.kind() != ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        for d in ["files", "meta", "tmp"] {
            make_dirs(&dir.join(d))?;
        }
        let real_files = std::fs::canonicalize(dir.join("files"))?;
        Ok(Self { root: dir.to_path_buf(), real_files, lock: Mutex::new(()) })
    }

    /// The cache folder.
    #[must_use]
    pub fn dir(&self) -> &Path {
        &self.root
    }

    fn file_path(&self, name: &str) -> PathBuf {
        self.root.join("files").join(name)
    }

    fn record_path(&self, name: &str) -> PathBuf {
        self.root.join("meta").join(format!("{name}.json"))
    }

    /// The kept copy of `name` with its record, or `None` when there is none that can be trusted.
    #[must_use]
    pub fn open(&self, name: &str) -> Option<KeptFile> {
        let path = self.file_path(name);
        // A link inside the folder must not lead out of it (Go's os.Root)
        if !std::fs::canonicalize(&path).ok()?.starts_with(&self.real_files) {
            return None;
        }
        let file = File::open(&path).ok()?;
        let info = file.metadata().ok()?;
        if !info.is_file() {
            return None;
        }
        let raw = std::fs::read(self.record_path(name)).ok()?;
        let meta: KeptMeta = serde_json::from_slice(&raw).ok()?;
        if meta.path != name || u64::try_from(meta.size).ok()? != info.len() || meta.mtime != mtime_nanos(&info) {
            return None;
        }
        Some(KeptFile { file, meta })
    }

    /// A new temporary file in `tmp/`, and its path.
    ///
    /// # Errors
    /// When none can be made.
    pub fn create(&self) -> io::Result<(File, PathBuf)> {
        for _ in 0..5 {
            let path = self.root.join("tmp").join(crate::random_hex(12));
            let mut o = std::fs::OpenOptions::new();
            o.write(true).create_new(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
            match o.open(&path) {
                Ok(f) => return Ok((f, path)),
                Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e),
            }
        }
        Err(io::Error::other("no temporary name"))
    }

    /// Moves a whole download (`tmp`, from [`Self::create`]) into place as `name`, then writes its record (through a
    /// temporary file too).
    ///
    /// # Errors
    /// When a folder, the rename or the record fails; the download is then removed.
    pub fn commit(&self, tmp: &Path, name: &str, mut meta: KeptMeta) -> io::Result<()> {
        let _held = self.lock.lock().unwrap_or_else(PoisonError::into_inner);
        let (file, record) = (self.file_path(name), self.record_path(name));
        let moved = (|| {
            for p in [&file, &record] {
                if let Some(parent) = p.parent() {
                    make_dirs(parent)?;
                }
            }
            // The old record goes first: a file without its record is never served
            match std::fs::remove_file(&record) {
                Err(e) if e.kind() != ErrorKind::NotFound => return Err(e),
                _ => {}
            }
            std::fs::rename(tmp, &file)
        })();
        if let Err(e) = moved {
            let _ = std::fs::remove_file(tmp);
            return Err(e);
        }
        let info = std::fs::metadata(&file)?;
        meta.path = name.to_owned();
        meta.size = i64::try_from(info.len()).unwrap_or(i64::MAX);
        meta.mtime = mtime_nanos(&info);
        let raw = serde_json::to_vec(&meta).map_err(io::Error::other)?;
        let (mut f, meta_tmp) = self.create()?;
        let written = f.write_all(&raw).and_then(|()| f.flush());
        drop(f);
        let done = written.and_then(|()| std::fs::rename(&meta_tmp, &record));
        if done.is_err() {
            let _ = std::fs::remove_file(&meta_tmp);
        }
        done
    }

    /// How many of the site's hosted files are kept, and their size.
    #[must_use]
    pub fn hosted_usage(&self) -> (u64, u64) {
        fn walk(dir: &Path, total: &mut (u64, u64)) {
            let Ok(entries) = std::fs::read_dir(dir) else { return };
            for entry in entries.flatten() {
                // Not followed: a link in the folder is none of the site's files
                let Ok(kind) = entry.file_type() else { continue };
                if kind.is_dir() {
                    walk(&entry.path(), total);
                } else if kind.is_file() {
                    total.0 += 1;
                    total.1 += entry.metadata().map_or(0, |m| m.len());
                }
            }
        }
        let mut total = (0, 0);
        for folder in HOSTED_FOLDERS {
            walk(&self.root.join("files").join(folder), &mut total);
        }
        total
    }

    /// Removes the kept copies of the site's hosted files, and nothing else: the pages and scripts stay, and so does
    /// whatever else is in the data folder.
    ///
    /// # Errors
    /// When a folder can't be removed.
    pub fn remove_hosted(&self) -> io::Result<()> {
        let _held = self.lock.lock().unwrap_or_else(PoisonError::into_inner);
        for folder in HOSTED_FOLDERS {
            // The records first: a file without its record is never served
            for part in ["meta", "files"] {
                match std::fs::remove_dir_all(self.root.join(part).join(folder)) {
                    Err(e) if e.kind() != ErrorKind::NotFound => return Err(e),
                    _ => {}
                }
            }
        }
        Ok(())
    }

    /// Removes the kept copy of `name`, record first.
    pub fn drop_kept(&self, name: &str) {
        let _held = self.lock.lock().unwrap_or_else(PoisonError::into_inner);
        let _ = std::fs::remove_file(self.record_path(name));
        let _ = std::fs::remove_file(self.file_path(name));
    }
}

/// A folder and its parents, only this user's where the system has modes.
fn make_dirs(dir: &Path) -> io::Result<()> {
    let mut b = std::fs::DirBuilder::new();
    b.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
    b.create(dir)
}

/// A file's modification time in Unix nanoseconds (Go's `ModTime().UnixNano()`).
fn mtime_nanos(info: &Metadata) -> i64 {
    match info.modified().map(|t| t.duration_since(UNIX_EPOCH)) {
        Ok(Ok(d)) => i64::try_from(d.as_nanos()).unwrap_or(i64::MAX),
        Ok(Err(before)) => i64::try_from(before.duration().as_nanos()).map_or(i64::MIN, |n| -n),
        Err(_) => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let k = NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        std::env::temp_dir().join(format!("lc-mirror-{tag}-{}-{k}", std::process::id()))
    }

    #[test]
    fn cache_names() {
        for (p, want) in [
            ("/", "index.html"),
            ("/play", "play.html"),
            ("/play/", "play/index.html"),
            ("/play.html", "play.html"),
            ("/play/__next.play.txt", "play/__next.play.txt"),
            ("/tracks/ring/track.glb", "tracks/ring/track.glb"),
            ("/docs/setup", "docs/setup.html"),
        ] {
            let (segs, trailing) = server::split_path(p).unwrap();
            assert_eq!(cache_name(&segs, trailing), want, "{p}");
        }
    }

    #[test]
    fn hosted_paths() {
        for p in ["/cars/a/model/a.glb", "/tracks/x/track_data.json", "/lc26/audio/a.ogg", "/gt3/model/m.glb", "/music/air.mp3"] {
            assert!(is_hosted_path(p), "{p}");
        }
        for p in ["/cars", "/music", "/audio/ui/a.ogg", "/play", "/_next/static/a.js", "/wasm/a.wasm", "/carsx/a"] {
            assert!(!is_hosted_path(p), "{p}");
        }
    }

    #[test]
    fn hashed_models_are_immutable() {
        for n in ["tracks/las_vegas/las_vegas.25c79e3f.glb", "tracks/vir/vir.shared.1de325a9.glb", "tracks/monaco/monaco.ktx2.60cb8a7b.glb"] {
            assert!(content_hashed_model(n), "{n}");
        }
        for n in ["tracks/monaco/monaco.glb", "tracks/monaco/monaco.ktx2.glb", "cars/a/model/a.25c79e3f.glb", "tracks/x/x.abcdefg.glb", "tracks/x/x.zzzzzzzz.glb"] {
            assert!(!content_hashed_model(n), "{n}");
        }
    }

    #[test]
    fn kinds() {
        let none = HeaderMap::new();
        let mut nav = HeaderMap::new();
        nav.insert("sec-fetch-mode", HeaderValue::from_static("navigate"));
        assert_eq!(classify("/_next/static/chunks/a.js", "_next/static/chunks/a.js", &nav), SiteKind::Immutable);
        assert_eq!(classify("/tracks/ring/track.glb", "tracks/ring/track.glb", &nav), SiteKind::Page);
        assert_eq!(classify("/tracks/ring/track.glb", "tracks/ring/track.glb", &none), SiteKind::File);
        for (p, name) in [("/play", "play.html"), ("/play/__next.play.txt", "play/__next.play.txt"), ("/build.json", "build.json"), ("/sw.js", "sw.js")] {
            assert_eq!(classify(p, name, &none), SiteKind::Page, "{p}");
        }
        // Only the root's build files say which build is current
        assert_eq!(classify("/data/build.json", "data/build.json", &none), SiteKind::File);
    }

    #[test]
    fn sites() {
        let cases: [(&str, bool, bool, Result<&str, ()>); 10] = [
            ("", false, false, Ok(DEFAULT_SITE)),
            ("", false, true, Ok("")),
            ("https://staging.example.org", true, true, Ok("https://staging.example.org")),
            ("https://LibreCorsa.org/", true, false, Ok("https://librecorsa.org")),
            // Stricter than the Go launcher: http and local addresses are refused
            ("http://127.0.0.1:8787", true, false, Err(())),
            ("", true, false, Ok("")),
            ("librecorsa.org", true, false, Err(())),
            ("ftp://librecorsa.org", true, false, Err(())),
            ("https://librecorsa.org/play", true, false, Err(())),
            ("https://user@librecorsa.org", true, false, Err(())),
        ];
        for (value, given, clone, want) in cases {
            let got = resolve_site(value, given, clone);
            assert_eq!(got.as_deref().map_err(|_| ()), want, "resolve_site({value:?}, {given}, {clone}) = {got:?}");
        }
        for bad in [
            "http://librecorsa.org",
            "https://127.0.0.1",
            "https://localhost:8787",
            "https://api.localhost",
            "https://10.0.0.1",
            "https://192.168.1.2:443",
            "https://172.16.0.1",
            "https://169.254.169.254",
            "https://100.64.0.1",
            "https://0.0.0.0",
            "https://[::1]",
            "https://[fd00::1]",
            "https://[fe80::1]",
            "https://[::ffff:127.0.0.1]",
            "https://127.1",
            "https://2130706433",
            "https://0x7f000001",
            "https://librecorsa.org?x",
            "https://librecorsa.org#x",
            "https://librecorsa.org:notaport",
            "https://",
        ] {
            assert!(parse_site(bad, false).is_err(), "{bad} accepted");
        }
        assert_eq!(parse_site("https://librecorsa.org:8443", false).as_deref(), Ok("https://librecorsa.org:8443"));
        assert_eq!(parse_site("https://1.1.1.1", false).as_deref(), Ok("https://1.1.1.1"));
        // The tests' switch: http on loopback, and only there
        assert_eq!(parse_site("http://127.0.0.1:8787", true).as_deref(), Ok("http://127.0.0.1:8787"));
        assert_eq!(parse_site("http://localhost:8787/", true).as_deref(), Ok("http://localhost:8787"));
        assert!(parse_site("http://librecorsa.org", true).is_err());
        assert!(parse_site("http://10.0.0.1", true).is_err());
    }

    #[test]
    fn redirects_stay_local() {
        let m = Mirror::new(MirrorConfig::new(DEFAULT_SITE.to_owned(), None, true)).unwrap();
        assert_eq!(m.local_location("https://librecorsa.org/docs/"), "/docs/");
        assert_eq!(m.local_location("https://librecorsa.org"), "/");
        assert_eq!(m.local_location("https://librecorsa.org?x=1"), "/?x=1");
        assert_eq!(m.local_location("https://librecorsa.org.evil.example/x"), "https://librecorsa.org.evil.example/x");
        assert_eq!(m.local_location("https://discord.com/oauth2/authorize"), "https://discord.com/oauth2/authorize");
        assert_eq!(m.local_location("/play"), "/play");
    }

    #[test]
    fn versions() {
        let meta = KeptMeta { etag: "\"v1\"".to_owned(), ..KeptMeta::default() };
        let mut h = HeaderMap::new();
        h.insert(header::ETAG, HeaderValue::from_static("W/\"v1\""));
        assert!(same_version(&h, &meta));
        h.insert(header::ETAG, HeaderValue::from_static("\"v2\""));
        assert!(!same_version(&h, &meta));
        let lm = KeptMeta { last_modified: "Sun, 06 Nov 1994 08:49:37 GMT".to_owned(), ..KeptMeta::default() };
        let mut h = HeaderMap::new();
        h.insert(header::LAST_MODIFIED, HeaderValue::from_static("Sun, 06 Nov 1994 08:49:37 GMT"));
        assert!(same_version(&h, &lm));
        assert!(!same_version(&HeaderMap::new(), &KeptMeta::default()));
    }

    #[test]
    fn record_json_is_the_go_launchers() {
        let m = KeptMeta { path: "a/b.glb".to_owned(), etag: "\"x\"".to_owned(), size: 3, mtime: 1_700_000_000_123_456_789, ..KeptMeta::default() };
        assert_eq!(serde_json::to_string(&m).unwrap(), r#"{"path":"a/b.glb","etag":"\"x\"","size":3,"mtime":1700000000123456789}"#);
        let go = r#"{"path":"p.html","etag":"\"e\"","lastModified":"Sun, 06 Nov 1994 08:49:37 GMT","contentType":"text/html; charset=utf-8","size":5,"mtime":-1}"#;
        let back: KeptMeta = serde_json::from_str(go).unwrap();
        assert_eq!((back.last_modified.as_str(), back.content_type.as_str(), back.mtime), ("Sun, 06 Nov 1994 08:49:37 GMT", "text/html; charset=utf-8", -1));
    }

    // A stale record (a crash between the file's rename and its record's) is never served with the file
    #[test]
    fn record_must_match() {
        let dir = temp("record");
        let c = SiteCache::open_dir(&dir).unwrap();
        let write = |body: &str| {
            let (mut f, tmp) = c.create().unwrap();
            f.write_all(body.as_bytes()).unwrap();
            drop(f);
            c.commit(&tmp, "a/b.glb", KeptMeta { etag: "\"x\"".to_owned(), ..KeptMeta::default() }).unwrap();
        };
        write("one");
        let k = c.open("a/b.glb").expect("not kept");
        assert_eq!((k.meta.etag.as_str(), k.meta.size, k.meta.path.as_str()), ("\"x\"", 3, "a/b.glb"));
        drop(k);
        // Another body under the old record
        std::fs::write(dir.join("files/a/b.glb"), "other!").unwrap();
        assert!(c.open("a/b.glb").is_none(), "a file served under another file's record");
        // A record for another name (a folder that ignores case) is turned away
        write("two");
        assert!(c.open("a/b.glb").is_some());
        let rec = std::fs::read_to_string(dir.join("meta/a/b.glb.json")).unwrap();
        std::fs::write(dir.join("meta/a/b.glb.json"), rec.replace("a/b.glb", "a/B.glb")).unwrap();
        assert!(c.open("a/b.glb").is_none());
        // Dropped: file and record gone
        write("three");
        c.drop_kept("a/b.glb");
        assert!(!dir.join("files/a/b.glb").exists() && !dir.join("meta/a/b.glb.json").exists());
        // tmp/ is emptied when the cache opens
        std::fs::write(dir.join("tmp/left-over"), "x").unwrap();
        drop(SiteCache::open_dir(&dir).unwrap());
        assert_eq!(std::fs::read_dir(dir.join("tmp")).unwrap().count(), 0, "tmp/ not emptied");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_out_of_the_cache_is_not_served() {
        let dir = temp("link");
        let c = SiteCache::open_dir(&dir).unwrap();
        std::fs::write(dir.join("secret.txt"), "TOP SECRET").unwrap();
        std::os::unix::fs::symlink(dir.join("secret.txt"), dir.join("files/leak.txt")).unwrap();
        let info = std::fs::metadata(dir.join("secret.txt")).unwrap();
        let meta = KeptMeta { path: "leak.txt".to_owned(), size: 10, mtime: mtime_nanos(&info), ..KeptMeta::default() };
        std::fs::write(dir.join("meta/leak.txt.json"), serde_json::to_vec(&meta).unwrap()).unwrap();
        assert!(c.open("leak.txt").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
