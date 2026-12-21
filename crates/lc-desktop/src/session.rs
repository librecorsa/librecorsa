//! The launcher's session: what tells the game's own window from another program on the computer
//! (`launcher/session.go`). The server listens on 127.0.0.1, which every user of the computer can reach, and the
//! launcher's API ([`crate::api`]) starts programs and lists the player's folders, so it answers only a browser holding
//! this run's session cookie.
//!
//! The cookie is handed out once per opening: the launcher opens the game at `/__launcher/open?code=<code>`, a code
//! good for one use, whose answer sets the cookie (`HttpOnly`, `SameSite=Strict`, a value minted for this run) and moves
//! on to `/play`. A code is on the browser's command line, which other users can list, so it is spent on first use; one
//! used a second time means someone else got there too, and the session is ended for everyone (no cookie of this run
//! works after that) until the launcher starts again.

use std::collections::BTreeSet;
use std::sync::Mutex;

use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};

use crate::presence::valid_room_code;
use crate::server::IDENTITY_PATH;

/// Where a code is spent for the cookie.
pub const OPEN_PATH: &str = "/__launcher/open";
/// The start of the session cookie's name, which never goes on to the site ([`crate::apiproxy`]).
pub const SESSION_COOKIE_PREFIX: &str = "librecorsa_launcher_";
/// What a window opened again after a crash (`crash`) or a hang (`hang`) tells the game, as `?recovered=`.
pub const RECOVERED_FLAGS: [&str; 2] = ["crash", "hang"];
/// How long the browser keeps the cookie (with the profile: opening the game again while this launcher runs keeps it;
/// the next run mints another).
pub const COOKIE_MAX_AGE_S: u64 = 30 * 24 * 60 * 60;

const _: () = assert!(OPEN_PATH.len() > IDENTITY_PATH.len());

/// One run's session.
#[derive(Debug)]
pub struct Session {
    port: u16,
    inner: Mutex<Inner>,
}

#[derive(Debug)]
struct Inner {
    secret: String,
    /// Codes not used yet
    codes: BTreeSet<String>,
    /// Codes used once
    spent: BTreeSet<String>,
}

impl Session {
    /// A new session for the launcher on `port`.
    #[must_use]
    pub fn new(port: u16) -> Self {
        Self { port, inner: Mutex::new(Inner { secret: crate::random_hex(32), codes: BTreeSet::new(), spent: BTreeSet::new() }) }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Keeps the session of the launcher this one took over from after an update, so the game's window, still open,
    /// keeps converting. Anything but 64 lowercase hex digits is ignored.
    pub fn adopt(&self, secret: &str) {
        if secret.len() == 64 && secret.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f')) {
            self.lock().secret = secret.to_owned();
        }
    }

    /// The session's secret, for the launcher an update starts.
    #[must_use]
    pub fn current(&self) -> String {
        self.lock().secret.clone()
    }

    /// The cookie's name, per port: a browser sends a host's cookies to each of its ports, and another launcher
    /// (`--port`) has its own.
    #[must_use]
    pub fn cookie_name(&self) -> String {
        format!("{SESSION_COOKIE_PREFIX}{}", self.port)
    }

    /// An address that opens the game with this run's session, good once.
    #[must_use]
    pub fn open_url(&self, origin: &str) -> String {
        self.open_url_after(origin, None)
    }

    /// [`Session::open_url`] for a window opened again after a crash or a hang: `recovered` ([`RECOVERED_FLAGS`])
    /// goes on to the game as `/play?recovered=<it>`, so the page says what happened and starts on the safer path.
    #[must_use]
    pub fn open_url_after(&self, origin: &str, recovered: Option<&str>) -> String {
        self.open_url_for(origin, recovered, None)
    }

    /// [`Session::open_url`] for an app opened with a `librecorsa://join/<code>` link ([`crate::links`]): the room's
    /// code goes on to the game as `/play?room=<code>`, which joins it as an invite does. Only a room's code is taken.
    #[must_use]
    pub fn open_url_with_room(&self, origin: &str, room: Option<&str>) -> String {
        self.open_url_for(origin, None, room)
    }

    fn open_url_for(&self, origin: &str, recovered: Option<&str>, room: Option<&str>) -> String {
        let code = crate::random_hex(32);
        self.lock().codes.insert(code.clone());
        let mut url = format!("{origin}{OPEN_PATH}?code={code}");
        if let Some(r) = recovered.filter(|r| RECOVERED_FLAGS.contains(r)) {
            url.push_str(&format!("&recovered={r}"));
        }
        if let Some(room) = room.filter(|r| valid_room_code(r)) {
            url.push_str(&format!("&room={room}"));
        }
        url
    }

    /// Whether a request carries this run's session cookie.
    #[must_use]
    pub fn valid(&self, headers: &HeaderMap) -> bool {
        let Some(value) = cookie(headers, &self.cookie_name()) else { return false };
        let secret = self.current();
        constant_time_eq(value.as_bytes(), secret.as_bytes())
    }

    /// Spends a code (the query's `code`): a good one sets the session cookie; any answer moves on to the game, which
    /// runs either way (only converting needs the session).
    #[must_use]
    pub fn serve_open(&self, query: Option<&str>) -> Response {
        let code = query_value(query.unwrap_or_default(), "code").unwrap_or_default();
        // Only a word of the list, and a room's code, go on to the game: the address is on the browser's command line
        let mut on: Vec<String> = Vec::new();
        if let Some(r) = query_value(query.unwrap_or_default(), "recovered").filter(|r| RECOVERED_FLAGS.contains(&r.as_str())) {
            on.push(format!("recovered={r}"));
        }
        if let Some(room) = query_value(query.unwrap_or_default(), "room").filter(|r| valid_room_code(r)) {
            on.push(format!("room={room}"));
        }
        let to = if on.is_empty() { "/play".to_owned() } else { format!("/play?{}", on.join("&")) };
        let mut set_cookie = None;
        {
            let mut inner = self.lock();
            if inner.codes.remove(&code) {
                inner.spent.insert(code);
                set_cookie = Some(format!(
                    "{}={}; Path=/; Max-Age={COOKIE_MAX_AGE_S}; HttpOnly; SameSite=Strict",
                    self.cookie_name(),
                    inner.secret
                ));
            } else if inner.spent.contains(&code) {
                // Its first use may not have been the game's window: nobody's cookie works from now on
                inner.secret = crate::random_hex(32);
                eprintln!("The address that opens the game was used twice, so converting is switched off until LibreCorsa starts again.");
            }
        }
        let mut res = (StatusCode::SEE_OTHER, format!("<a href=\"{to}\">See Other</a>.\n\n")).into_response();
        let h = res.headers_mut();
        if let Ok(v) = HeaderValue::from_str(&to) {
            h.insert(header::LOCATION, v);
        }
        h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
        if let Some(c) = set_cookie.and_then(|c| HeaderValue::from_str(&c).ok()) {
            h.insert(header::SET_COOKIE, c);
        }
        res
    }
}

/// The value of the cookie `name` among a request's `Cookie` headers (the first one, as Go's `Request.Cookie`).
#[must_use]
pub fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers.get_all(header::COOKIE).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(';')).find_map(|part| {
        let (k, v) = part.trim().split_once('=')?;
        (k.trim() == name).then(|| v.trim().trim_matches('"').to_owned())
    })
}

/// A query parameter's value, percent-decoded (`+` is a space, as in a form).
#[must_use]
pub fn query_value(query: &str, key: &str) -> Option<String> {
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        (k == key).then(|| crate::server::percent_decode(&v.replace('+', " ")).unwrap_or_default())
    })
}

/// Compares two byte strings in time that depends only on their lengths.
#[must_use]
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_cookie(v: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(header::COOKIE, HeaderValue::from_str(v).unwrap());
        h
    }

    fn code_of(url: &str) -> String {
        url.rsplit_once("code=").unwrap().1.to_owned()
    }

    fn set_cookie(res: &Response) -> Option<String> {
        res.headers().get(header::SET_COOKIE).map(|v| v.to_str().unwrap().to_owned())
    }

    #[test]
    fn a_code_opens_the_session_once() {
        let s = Session::new(47826);
        let url = s.open_url("http://127.0.0.1:47826");
        assert!(url.starts_with("http://127.0.0.1:47826/__launcher/open?code="));
        let code = code_of(&url);
        assert_eq!(code.len(), 64);

        let res = s.serve_open(Some(&format!("code={code}")));
        assert_eq!(res.status(), StatusCode::SEE_OTHER);
        assert_eq!(res.headers()[header::LOCATION], "/play");
        assert_eq!(res.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(res.headers()[header::REFERRER_POLICY], "no-referrer");
        let c = set_cookie(&res).unwrap();
        assert_eq!(c, format!("librecorsa_launcher_47826={}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Strict", s.current()));
        assert!(s.valid(&with_cookie(&format!("other=1; librecorsa_launcher_47826={}", s.current()))));
        assert!(!s.valid(&with_cookie("librecorsa_launcher_47826=00")));
        assert!(!s.valid(&with_cookie(&format!("librecorsa_launcher_1={}", s.current()))));
        assert!(!s.valid(&HeaderMap::new()));
    }

    #[test]
    fn a_code_used_twice_ends_the_session() {
        let s = Session::new(1);
        let code = code_of(&s.open_url("http://127.0.0.1:1"));
        let _ = s.serve_open(Some(&format!("code={code}")));
        let before = s.current();
        let again = s.serve_open(Some(&format!("code={code}")));
        // Still moves on to the game, without a cookie, and the old cookie no longer works
        assert_eq!(again.status(), StatusCode::SEE_OTHER);
        assert!(set_cookie(&again).is_none());
        assert_ne!(s.current(), before);
        assert!(!s.valid(&with_cookie(&format!("librecorsa_launcher_1={before}"))));
    }

    #[test]
    fn a_reopened_window_takes_only_a_known_flag_to_the_game() {
        let s = Session::new(1);
        let url = s.open_url_after("http://127.0.0.1:1", Some("crash"));
        let (code, flag) = url.split_once("code=").unwrap().1.split_once('&').unwrap();
        assert_eq!(flag, "recovered=crash");
        let res = s.serve_open(Some(&format!("code={code}&recovered=crash")));
        assert_eq!(res.headers()[header::LOCATION], "/play?recovered=crash");
        assert!(set_cookie(&res).is_some());
        assert!(!s.open_url_after("http://127.0.0.1:1", Some("https://example.com")).contains("recovered"));
        for q in ["recovered=hang", "code=x&recovered=hang"] {
            assert_eq!(s.serve_open(Some(q)).headers()[header::LOCATION], "/play?recovered=hang");
        }
        for q in ["recovered=//evil.example", "recovered=crash%0d%0aSet-Cookie:x=1", "recovered=", "recovered=Crash"] {
            assert_eq!(s.serve_open(Some(q)).headers()[header::LOCATION], "/play", "{q}");
        }
    }

    #[test]
    fn a_link_takes_only_a_rooms_code_to_the_game() {
        let s = Session::new(1);
        let url = s.open_url_with_room("http://127.0.0.1:1", Some("K7Q2XD"));
        let (code, room) = url.split_once("code=").unwrap().1.split_once('&').unwrap();
        assert_eq!(room, "room=K7Q2XD");
        let res = s.serve_open(Some(&format!("code={code}&room=K7Q2XD")));
        assert_eq!(res.headers()[header::LOCATION], "/play?room=K7Q2XD");
        assert!(set_cookie(&res).is_some());
        // Nothing that isn't a room's code reaches the URL, nor the game
        for bad in ["k7q2xd", "LC-K7Q2XD", "K7Q2XD&x=1", "//evil.example", "AB", "ABCDEFG", ""] {
            assert!(!s.open_url_with_room("http://127.0.0.1:1", Some(bad)).contains("room="), "{bad}");
        }
        for q in ["room=k7q2xd", "room=K7Q%26x%3D1", "room=K7Q2XD%0d%0aSet-Cookie:x=1", "room=%2F%2Fevil", "room=", "room=ABCDEFGH"] {
            assert_eq!(s.serve_open(Some(q)).headers()[header::LOCATION], "/play", "{q}");
        }
        // With a recovery flag too
        assert_eq!(s.serve_open(Some("recovered=crash&room=ABC")).headers()[header::LOCATION], "/play?recovered=crash&room=ABC");
        assert!(!s.open_url("http://127.0.0.1:1").contains("room="));
    }

    #[test]
    fn an_unknown_code_sets_nothing() {
        let s = Session::new(1);
        let before = s.current();
        for q in [None, Some(""), Some("code="), Some("code=abc")] {
            let res = s.serve_open(q);
            assert_eq!(res.status(), StatusCode::SEE_OTHER);
            assert!(set_cookie(&res).is_none());
        }
        assert_eq!(s.current(), before);
    }

    #[test]
    fn adopt_takes_only_a_secret() {
        let s = Session::new(1);
        let before = s.current();
        s.adopt("short");
        s.adopt(&"A".repeat(64));
        assert_eq!(s.current(), before);
        let good = "0123456789abcdef".repeat(4);
        s.adopt(&good);
        assert_eq!(s.current(), good);
    }

    #[test]
    fn helpers() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"ab"));
        assert_eq!(query_value("a=1&code=x%20y", "code").as_deref(), Some("x y"));
        assert_eq!(query_value("a=1", "code"), None);
        assert_eq!(cookie(&with_cookie("a=1; b=\"2\""), "b").as_deref(), Some("2"));
    }
}
