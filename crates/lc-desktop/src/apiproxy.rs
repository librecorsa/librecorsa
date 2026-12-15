//! The game's online side, `/api`, passed on to the mirrored site (`launcher/apiproxy.go`).
//!
//! A production build calls `/api` on its own origin, which under the launcher is `http://127.0.0.1:<port>`, and opens
//! its WebSockets there too (`src/lib/net/online-config.ts` `onlineSocketUrl`), so the launcher passes `/api` on to
//! `<site>/api`, every method, request bodies streamed, never kept.
//!
//! - Origin: the API answers only its own origin (`cloudflare/api/index.ts` `allowedOrigin`), so the launcher's own
//!   (`http://127.0.0.1:<port>`, `http://localhost:<port>`) becomes the site's; any other is passed on as it is, and the
//!   site refuses it as it would on the web. Referer likewise.
//! - Cookies: the account cookies pass as they are, with only `Domain=` taken off. The launcher's own session cookies
//!   (any `librecorsa_launcher_<port>`) are never sent on, and the site can't set one.
//! - `X-Forwarded-*` and `Forwarded` aren't sent, nor `Host` (the site's own is); hop-by-hop headers are dropped both
//!   ways, except a WebSocket's Upgrade, which is carried through: both sides upgrade and the bytes are copied between
//!   them.
//! - The answer gets `X-Content-Type-Options: nosniff`, and loses the site's own isolation headers: the server sets
//!   the launcher's once on every answer, and a doubled value is no policy at all to a browser.

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::{HeaderMap, HeaderName, HeaderValue, Request, StatusCode, header};
use axum::response::{IntoResponse, Response};
use hyper_util::client::legacy::Client;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::{TokioExecutor, TokioIo};

use crate::mirror::Mirror;
use crate::net::{self, HttpClient};
use crate::server::allowed_host;

/// The game's online side.
pub const ONLINE_PREFIX: &str = "/api/";

/// How long the API has to start answering: the game gives every read 8 s (`online-config.ts` `CONFIG_TIMEOUT_MS`),
/// and a lap post may take longer.
pub const API_HEADER_TIMEOUT: Duration = Duration::from_secs(30);

/// What the launcher's session cookie's name starts with (`launcher/session.go`), followed by its port.
pub const SESSION_COOKIE_PREFIX: &str = "librecorsa_launcher_";

/// Whether `p` (a decoded path) is the API's, passed on to the site.
#[must_use]
pub fn is_online_path(p: &str) -> bool {
    p == "/api" || p.starts_with(ONLINE_PREFIX)
}

/// Passes `/api` on to the mirror's site.
pub struct ApiProxy {
    mirror: Arc<Mirror>,
    /// HTTP/1.1 and HTTP/2
    client: HttpClient,
    /// HTTP/1.1 only: a WebSocket's Upgrade can't ride an HTTP/2 connection
    upgrade_client: HttpClient,
    header_timeout: Duration,
}

impl std::fmt::Debug for ApiProxy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ApiProxy").field("site", &self.mirror.origin()).field("header_timeout", &self.header_timeout).finish_non_exhaustive()
    }
}

/// The hop-by-hop headers (RFC 9110 7.6.1, and the ones older proxies used), which are for one connection only.
const HOP_BY_HOP: [&str; 9] = ["connection", "proxy-connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];

impl ApiProxy {
    /// A proxy to `mirror`'s site.
    ///
    /// # Errors
    /// When the HTTP clients can't be made.
    pub fn new(mirror: Arc<Mirror>) -> Result<Self, String> {
        let client = net::client().map_err(|e| e.to_string())?;
        let mut http = HttpConnector::new();
        http.enforce_http(false);
        http.set_connect_timeout(Some(net::CONNECT_TIMEOUT));
        http.set_nodelay(true);
        let https = hyper_rustls::HttpsConnectorBuilder::new()
            .with_provider_and_webpki_roots(Arc::new(net::crypto_provider(net::tls_provider())))
            .map_err(|e| e.to_string())?
            .https_or_http()
            .enable_http1()
            .wrap_connector(http);
        let upgrade_client = Client::builder(TokioExecutor::new()).build(https);
        Ok(Self { mirror, client, upgrade_client, header_timeout: API_HEADER_TIMEOUT })
    }

    /// Passes a request for `/api` on to the site, or says it is offline (`--offline`). `port` is the launcher's, whose
    /// origin is rewritten to the site's.
    pub async fn serve(&self, port: u16, mut req: Request<Body>) -> Response {
        if self.mirror.offline() {
            return online_error(StatusCode::SERVICE_UNAVAILABLE, "Offline");
        }
        let upgrade = upgrade_protocol(req.headers());
        let browser_side = upgrade.is_some().then(|| hyper::upgrade::on(&mut req));
        let (parts, body) = req.into_parts();
        let pq = parts.uri.path_and_query().map_or("/api", |p| p.as_str());
        let Ok(uri) = format!("{}{pq}", self.mirror.origin()).parse::<axum::http::Uri>() else {
            return online_error(StatusCode::BAD_REQUEST, "Bad address");
        };

        let mut headers = without_hop_by_hop(&parts.headers);
        headers.remove(header::HOST);
        headers.remove("forwarded");
        let forwarded: Vec<HeaderName> = headers.keys().filter(|k| k.as_str().starts_with("x-forwarded-")).cloned().collect();
        for k in forwarded {
            headers.remove(k);
        }
        if te_trailers(&parts.headers) {
            headers.insert(header::TE, HeaderValue::from_static("trailers"));
        }
        if let Some(proto) = &upgrade {
            headers.insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
            headers.insert(header::UPGRADE, proto.clone());
        }
        let site = self.mirror.origin();
        if let Some(o) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
            if own_origin(o, port) {
                if let Ok(v) = HeaderValue::from_str(site) {
                    headers.insert(header::ORIGIN, v);
                }
            }
        }
        if let Some(rest) = headers.get(header::REFERER).and_then(|v| v.to_str().ok()).and_then(|r| trim_own_origin(r, port)) {
            if let Ok(v) = HeaderValue::from_str(&format!("{site}{rest}")) {
                headers.insert(header::REFERER, v);
            }
        }
        without_launcher_cookies(&mut headers);

        let mut out = hyper::Request::new(body);
        *out.method_mut() = parts.method;
        *out.uri_mut() = uri;
        *out.headers_mut() = headers;
        let client = if upgrade.is_some() { &self.upgrade_client } else { &self.client };
        let mut res = match tokio::time::timeout(self.header_timeout, client.request(out)).await {
            Ok(Ok(res)) => res,
            Ok(Err(e)) => return self.unreachable(&net::error_chain(&e)),
            Err(_) => return self.unreachable("no answer in time"),
        };
        self.mirror.mark_up();

        let switching = res.status() == StatusCode::SWITCHING_PROTOCOLS;
        if let (true, Some(browser_side), Some(proto)) = (switching, browser_side, &upgrade) {
            let site_side = hyper::upgrade::on(&mut res);
            tokio::spawn(async move {
                if let (Ok(b), Ok(s)) = (browser_side.await, site_side.await) {
                    let _ = tokio::io::copy_bidirectional(&mut TokioIo::new(b), &mut TokioIo::new(s)).await;
                }
            });
            let (mut parts, _) = res.into_parts();
            let res_upgrade = parts.headers.get(header::UPGRADE).filter(|v| !v.is_empty()).cloned();
            parts.headers = without_hop_by_hop(&parts.headers);
            parts.headers.insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
            let proto = res_upgrade.unwrap_or_else(|| proto.clone());
            parts.headers.insert(header::UPGRADE, proto);
            parts.headers = rewrite_answer(&self.mirror, parts.headers);
            return Response::from_parts(parts, Body::empty());
        }
        let (mut parts, body) = res.into_parts();
        parts.headers = rewrite_answer(&self.mirror, without_hop_by_hop(&parts.headers));
        Response::from_parts(parts, Body::new(body))
    }

    /// A network error: the site is taken as down, and the game told the online side is out of reach.
    fn unreachable(&self, err: &str) -> Response {
        self.mirror.mark_down(err);
        online_error(StatusCode::BAD_GATEWAY, "The online side can't be reached")
    }
}

/// The site's answer as the browser gets it: no launcher session cookie set, no cookie `Domain=`, a redirect to the
/// site's own pages kept on the launcher, `nosniff`, and none of the site's isolation headers.
fn rewrite_answer(mirror: &Mirror, mut h: HeaderMap) -> HeaderMap {
    let cookies: Vec<HeaderValue> = h.get_all(header::SET_COOKIE).iter().cloned().collect();
    h.remove(header::SET_COOKIE);
    for c in cookies {
        let Ok(s) = c.to_str() else { continue };
        let name = s.split_once('=').map_or(s, |(n, _)| n);
        if name.trim().starts_with(SESSION_COOKIE_PREFIX) {
            continue;
        }
        if let Ok(v) = HeaderValue::from_str(&without_domain(s)) {
            h.append(header::SET_COOKIE, v);
        }
    }
    if let Some(loc) = h.get(header::LOCATION).and_then(|v| v.to_str().ok()).filter(|l| !l.is_empty()) {
        if let Ok(v) = HeaderValue::from_str(&mirror.local_location(loc)) {
            h.insert(header::LOCATION, v);
        }
    }
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert("cross-origin-resource-policy", HeaderValue::from_static("same-origin"));
    h.remove("cross-origin-opener-policy");
    h.remove("cross-origin-embedder-policy");
    h
}

/// The protocol a request asks to switch to (`Connection: upgrade` with an `Upgrade`), if any.
fn upgrade_protocol(h: &HeaderMap) -> Option<HeaderValue> {
    let asks = h.get_all(header::CONNECTION).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(',')).any(|t| t.trim().eq_ignore_ascii_case("upgrade"));
    if asks { h.get(header::UPGRADE).filter(|v| !v.is_empty()).cloned() } else { None }
}

/// Whether a request says it takes trailers (`TE: trailers`), the one TE value passed on.
fn te_trailers(h: &HeaderMap) -> bool {
    h.get_all(header::TE).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(',')).any(|t| t.split(';').next().unwrap_or_default().trim().eq_ignore_ascii_case("trailers"))
}

/// `h` without the hop-by-hop headers and the ones its `Connection` names.
fn without_hop_by_hop(h: &HeaderMap) -> HeaderMap {
    let named: Vec<String> = h.get_all(header::CONNECTION).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(',')).map(|t| t.trim().to_ascii_lowercase()).filter(|t| !t.is_empty()).collect();
    let mut out = HeaderMap::with_capacity(h.len());
    for (k, v) in h {
        let name = k.as_str();
        if HOP_BY_HOP.contains(&name) || named.iter().any(|n| n == name) {
            continue;
        }
        out.append(k.clone(), v.clone());
    }
    out
}

/// Answers like the API does when it fails (`{ ok: false, error }`), which the game reads as a server out of reach.
#[must_use]
pub fn online_error(status: StatusCode, msg: &str) -> Response {
    let body = serde_json::json!({ "ok": false, "error": msg }).to_string() + "\n";
    (
        status,
        [
            (header::CONTENT_TYPE, "application/json; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (HeaderName::from_static("cross-origin-resource-policy"), "same-origin"),
        ],
        body,
    )
        .into_response()
}

/// Whether an Origin is the launcher's own (`http://127.0.0.1:<port>` or `http://localhost:<port>`).
#[must_use]
pub fn own_origin(origin: &str, port: u16) -> bool {
    origin.strip_prefix("http://").is_some_and(|host| !host.is_empty() && !host.contains(['/', '?', '#']) && allowed_host(host, port))
}

/// What follows the launcher's own origin in an address (`/play?x`), if it starts with it.
#[must_use]
pub fn trim_own_origin(addr: &str, port: u16) -> Option<String> {
    let rest = addr.strip_prefix("http://")?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    if !allowed_host(&rest[..end], port) {
        return None;
    }
    let tail = &rest[end..];
    Some(if tail.starts_with('/') { tail.to_owned() } else { format!("/{tail}") })
}

/// Takes the launchers' session cookies (any port's: a browser sends a host's cookies to each of its ports) out of a
/// request's Cookie headers, which become one.
pub fn without_launcher_cookies(h: &mut HeaderMap) {
    if !h.contains_key(header::COOKIE) {
        return;
    }
    let mut kept = Vec::new();
    for v in h.get_all(header::COOKIE) {
        // A Cookie that isn't text is dropped whole: it can't be checked
        let Ok(v) = v.to_str() else { continue };
        for part in v.split(';').map(str::trim) {
            let name = part.split_once('=').map_or(part, |(n, _)| n);
            if part.is_empty() || name.trim().starts_with(SESSION_COOKIE_PREFIX) {
                continue;
            }
            kept.push(part);
        }
    }
    let joined = kept.join("; ");
    h.remove(header::COOKIE);
    if !joined.is_empty() {
        if let Ok(v) = HeaderValue::from_str(&joined) {
            h.insert(header::COOKIE, v);
        }
    }
}

/// A Set-Cookie value without its `Domain` attribute: the site's domain isn't the launcher's, and a browser refuses a
/// cookie for another domain.
#[must_use]
pub fn without_domain(set_cookie: &str) -> String {
    let mut parts = set_cookie.split(';');
    let mut out = vec![parts.next().unwrap_or_default()];
    out.extend(parts.filter(|a| !a.split_once('=').map_or(*a, |(k, _)| k).trim().eq_ignore_ascii_case("domain")));
    out.join(";")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn online_paths() {
        assert!(is_online_path("/api") && is_online_path("/api/config") && is_online_path("/api/"));
        assert!(!is_online_path("/apix") && !is_online_path("/play") && !is_online_path("/x/api/"));
    }

    #[test]
    fn own_origins() {
        for (o, want) in [
            ("http://127.0.0.1:47826", true),
            ("http://localhost:47826", true),
            ("http://LOCALHOST:47826", true),
            ("https://127.0.0.1:47826", false),
            ("http://127.0.0.1:47827", false),
            ("http://127.0.0.1:47826/play", false),
            ("http://127.0.0.1", false),
            ("null", false),
            ("", false),
        ] {
            assert_eq!(own_origin(o, 47_826), want, "{o:?}");
        }
        assert_eq!(trim_own_origin("http://127.0.0.1:47826/play?x=1", 47_826).as_deref(), Some("/play?x=1"));
        assert_eq!(trim_own_origin("http://localhost:47826", 47_826).as_deref(), Some("/"));
        assert_eq!(trim_own_origin("http://localhost:47826?q", 47_826).as_deref(), Some("/?q"));
        assert_eq!(trim_own_origin("https://evil.example/page", 47_826), None);
        assert_eq!(trim_own_origin("http://evil.example:47826/", 47_826), None);
    }

    #[test]
    fn cookies() {
        let mut h = HeaderMap::new();
        h.append(header::COOKIE, HeaderValue::from_static("librecorsa_launcher_47826=secret; __Host-lc_session=s1; librecorsa_launcher_9999=x"));
        h.append(header::COOKIE, HeaderValue::from_static("a=1"));
        without_launcher_cookies(&mut h);
        assert_eq!(h.get_all(header::COOKIE).iter().collect::<Vec<_>>(), [HeaderValue::from_static("__Host-lc_session=s1; a=1")]);
        let mut h = HeaderMap::new();
        h.insert(header::COOKIE, HeaderValue::from_static("librecorsa_launcher_47826=secret"));
        without_launcher_cookies(&mut h);
        assert!(!h.contains_key(header::COOKIE));

        assert_eq!(without_domain("other=1; Domain=librecorsa.org; Path=/; Secure"), "other=1; Path=/; Secure");
        assert_eq!(without_domain("x=1;domain=.a.b"), "x=1");
        assert_eq!(
            without_domain("__Host-lc_auth=state123; Path=/; Max-Age=600; HttpOnly; SameSite=Lax; Secure"),
            "__Host-lc_auth=state123; Path=/; Max-Age=600; HttpOnly; SameSite=Lax; Secure"
        );
    }

    #[test]
    fn hop_by_hop() {
        let mut h = HeaderMap::new();
        h.insert(header::CONNECTION, HeaderValue::from_static("keep-alive, X-Hop"));
        h.insert("x-hop", HeaderValue::from_static("1"));
        h.insert(header::TRANSFER_ENCODING, HeaderValue::from_static("chunked"));
        h.insert(header::ACCEPT, HeaderValue::from_static("*/*"));
        let out = without_hop_by_hop(&h);
        assert_eq!(out.keys().map(HeaderName::as_str).collect::<Vec<_>>(), ["accept"]);
        assert!(upgrade_protocol(&h).is_none());
        let mut ws = HeaderMap::new();
        ws.insert(header::CONNECTION, HeaderValue::from_static("keep-alive, Upgrade"));
        ws.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
        assert_eq!(upgrade_protocol(&ws), Some(HeaderValue::from_static("websocket")));
        let mut te = HeaderMap::new();
        te.insert(header::TE, HeaderValue::from_static("gzip, trailers"));
        assert!(te_trailers(&te));
    }

    #[test]
    fn errors_are_the_apis() {
        let r = online_error(StatusCode::BAD_GATEWAY, "The online side can't be reached");
        assert_eq!(r.status(), StatusCode::BAD_GATEWAY);
        assert_eq!(r.headers()[header::CONTENT_TYPE], "application/json; charset=utf-8");
        assert_eq!(r.headers()[header::CACHE_CONTROL], "no-store");
    }
}
