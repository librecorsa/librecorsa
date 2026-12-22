//! One LibreCorsa at a time: a second start hands what it was opened with (a `librecorsa://` link) to the one running,
//! which brings its game window to the front, and then quits. It never starts a second server or a second window.
//!
//! - **The lock is the port.** A launcher holds `127.0.0.1:<port>` for its whole run; the system lets it go when the
//!   launcher ends, a crash included, so a crash never leaves a lock behind.
//! - **The hand-over is only for this user's launcher.** Straight after taking the port, a launcher writes a secret
//!   made for this run to `instance-<port>.json` in its config folder ([`InstanceFile`]): this user's alone (mode
//!   0600; on Windows the per-user local app data), written whole by a rename, removed when the launcher ends if it is
//!   still its own. The config folder never moves with the data folder. A second start reads the secret and sends it
//!   with `POST /__launcher/handover` ([`HANDOVER_PATH`]); another user of the computer can reach 127.0.0.1 but can't
//!   read the file. The route also refuses anything a browser sends (an `Origin` or a `Sec-Fetch-*` header), so a page
//!   can never call it, and it does nothing but take links and bring the window forward.
//! - **While the data folder moves**, the launcher moving it holds the port but doesn't answer yet. A second start
//!   that finds its secret waits for it ([`HANDOVER_WAIT`]), and starts itself instead if the port comes free.
//! - **Bringing the window forward** ([`focus_process`]): on macOS the browser's app is activated by its process; on
//!   Windows the second start, which the system lets take the foreground, brings the browser's window forward itself;
//!   on Linux nothing is done (Wayland refuses it, and X11 would need a tool that isn't always installed).

use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use axum::http::{HeaderMap, header};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::session::constant_time_eq;

/// Where a second start hands over.
pub const HANDOVER_PATH: &str = "/__launcher/handover";
/// The header carrying the run's hand-over secret.
pub const SECRET_HEADER: &str = "x-librecorsa-handover";
/// The most words a hand-over carries, and the longest one.
pub const MAX_WORDS: usize = 8;
pub const MAX_WORD_BYTES: usize = 512;
/// How long a second start waits for a launcher that holds the port and doesn't answer yet (it is moving the data
/// folder, or still starting).
pub const HANDOVER_WAIT: Duration = Duration::from_secs(120);
/// How long one hand-over call may take.
pub const CALL_TIMEOUT: Duration = Duration::from_secs(3);

/// The instance file's name for the launcher on `port`.
#[must_use]
pub fn instance_path(cfg: &Path, port: u16) -> PathBuf {
    cfg.join(format!("instance-{port}.json"))
}

/// What the instance file says.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InstanceRecord {
    pub port: u16,
    pub pid: u32,
    /// 64 lowercase hex digits
    pub secret: String,
}

impl InstanceRecord {
    /// Whether it is one a launcher wrote: a port, a process and a secret of the right form.
    #[must_use]
    pub fn valid(&self) -> bool {
        self.port != 0 && self.pid != 0 && self.secret.len() == 64 && self.secret.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
    }
}

/// Reads the instance file of the launcher on `port`; `None` when there is none, or it isn't one.
#[must_use]
pub fn read_instance(cfg: &Path, port: u16) -> Option<InstanceRecord> {
    let bytes = std::fs::read(instance_path(cfg, port)).ok()?;
    if bytes.len() > 4096 {
        return None;
    }
    serde_json::from_slice::<InstanceRecord>(&bytes).ok().filter(|r| r.valid() && r.port == port)
}

/// This run's instance file: removed when dropped, if it still holds this run's secret (a launcher an update or a
/// folder move started may have written its own by then).
#[derive(Debug)]
pub struct InstanceFile {
    path: PathBuf,
    secret: String,
}

impl InstanceFile {
    /// Mints this run's secret and writes it for the launcher on `port`.
    ///
    /// # Errors
    /// When the file can't be written: the launcher runs on, and a second start can't hand over to it.
    pub fn write(cfg: &Path, port: u16) -> io::Result<Self> {
        Self::write_with(cfg, port, std::process::id(), crate::random_hex(32))
    }

    /// [`InstanceFile::write`] with a given process and secret (tests).
    ///
    /// # Errors
    /// When the file can't be written.
    pub fn write_with(cfg: &Path, port: u16, pid: u32, secret: String) -> io::Result<Self> {
        let path = instance_path(cfg, port);
        let mut text = serde_json::to_vec(&InstanceRecord { port, pid, secret: secret.clone() }).map_err(io::Error::other)?;
        text.push(b'\n');
        crate::window::write_whole(&path, &text)?;
        Ok(Self { path, secret })
    }

    /// The run's secret.
    #[must_use]
    pub fn secret(&self) -> &str {
        &self.secret
    }
}

impl Drop for InstanceFile {
    fn drop(&mut self) {
        let ours = std::fs::read(&self.path)
            .ok()
            .and_then(|b| serde_json::from_slice::<InstanceRecord>(&b).ok())
            .is_some_and(|r| r.secret == self.secret);
        if ours {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// Why a hand-over call is refused, and its code (as [`crate::api::check_call`] says it); `None` when it isn't.
#[must_use]
pub fn check_handover(secret: &str, headers: &HeaderMap) -> Option<(&'static str, &'static str)> {
    let get = |k: &str| headers.get(k).and_then(|v| v.to_str().ok()).unwrap_or_default();
    if get(crate::api::API_HEADER) != "1" {
        return Some(("forbidden", "missing the X-LibreCorsa-Launcher header"));
    }
    // A browser marks every request it sends with these; a launcher started again sends none of them
    if headers.contains_key(header::ORIGIN) || headers.keys().any(|k| k.as_str().starts_with("sec-fetch-")) {
        return Some(("forbidden", "not from LibreCorsa started again"));
    }
    if secret.is_empty() || !constant_time_eq(get(SECRET_HEADER).as_bytes(), secret.as_bytes()) {
        return Some(("handover", "not from this user's LibreCorsa"));
    }
    None
}

/// What a second start sends.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HandoverBody {
    /// The words it was opened with (after its options): a link, each checked by the launcher running
    #[serde(default)]
    pub words: Vec<String>,
    /// It wasn't started with `--no-browser`: the game's window should be up
    #[serde(default)]
    pub open: bool,
}

impl HandoverBody {
    /// Whether it is within [`MAX_WORDS`] and [`MAX_WORD_BYTES`].
    #[must_use]
    pub fn within_limits(&self) -> bool {
        self.words.len() <= MAX_WORDS && self.words.iter().all(|w| w.len() <= MAX_WORD_BYTES)
    }
}

/// What the launcher running answers.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoverAnswer {
    /// The game's window is open, and was asked to come forward
    #[serde(default)]
    pub window: bool,
    /// The launcher has a window of its own (it may be opening it again just now)
    #[serde(default)]
    pub managed: bool,
    /// The browser's process, for the second start to bring forward where only it may (Windows)
    #[serde(default)]
    pub browser_pid: Option<u32>,
    /// How many links it took
    #[serde(default)]
    pub links: usize,
}

/// How a hand-over went.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Handover {
    /// The launcher running took it
    Done(HandoverAnswer),
    /// It answered no: the secret is another run's, or the launcher is an older one without the hand-over
    Refused(u16, String),
    /// Nothing answered in time
    NoAnswer,
}

/// Hands `body` to the launcher on `port` with `secret`, waiting at most [`CALL_TIMEOUT`].
pub async fn hand_over(port: u16, secret: &str, body: &HandoverBody) -> Handover {
    match tokio::time::timeout(CALL_TIMEOUT, call(port, secret, body)).await {
        Ok(Some((200, text))) => serde_json::from_str::<HandoverAnswer>(&text).map_or_else(|_| Handover::Refused(200, "a bad answer".to_owned()), Handover::Done),
        Ok(Some((status, text))) => {
            let why = serde_json::from_str::<serde_json::Value>(&text).ok().and_then(|v| v["error"].as_str().map(str::to_owned)).unwrap_or_default();
            Handover::Refused(status, why)
        }
        Ok(None) | Err(_) => Handover::NoAnswer,
    }
}

async fn call(port: u16, secret: &str, body: &HandoverBody) -> Option<(u16, String)> {
    let mut s = TcpStream::connect(("127.0.0.1", port)).await.ok()?;
    let json = serde_json::to_string(body).ok()?;
    let req = format!(
        "POST {HANDOVER_PATH} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{}: 1\r\n{SECRET_HEADER}: {secret}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}",
        crate::api::API_HEADER,
        json.len()
    );
    s.write_all(req.as_bytes()).await.ok()?;
    let mut buf = Vec::new();
    (&mut s).take(16 << 10).read_to_end(&mut buf).await.ok()?;
    let text = String::from_utf8_lossy(&buf);
    let (head, body) = text.split_once("\r\n\r\n")?;
    let status = head.split(' ').nth(1)?.parse().ok()?;
    Some((status, body.to_owned()))
}

/// Brings the game's window, the browser `pid`'s, to the front where this system lets a program do it; false when it
/// couldn't, or this system has no way.
#[must_use]
pub fn focus_process(pid: u32) -> bool {
    focus::bring_forward(pid)
}

#[cfg(target_os = "macos")]
mod focus {
    use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication};

    /// Activates the browser's app by its process: the game's window comes forward with it.
    pub fn bring_forward(pid: u32) -> bool {
        let Ok(pid) = i32::try_from(pid) else { return false };
        NSRunningApplication::runningApplicationWithProcessIdentifier(pid).is_some_and(|app| app.activateWithOptions(NSApplicationActivationOptions::ActivateAllWindows))
    }
}

#[cfg(windows)]
mod focus {
    use winsafe::{self as w, co};

    /// Brings the browser's visible window forward (restored when minimised). Windows lets only the program the player
    /// just started do it, so the second start calls this; it lets the browser take the foreground too.
    pub fn bring_forward(pid: u32) -> bool {
        let _ = w::AllowSetForegroundWindow(Some(pid));
        let mut found: Option<w::HWND> = None;
        let _ = w::EnumWindows(|h: w::HWND| {
            let mine = h.GetWindowThreadProcessId().1 == pid && h.IsWindowVisible() && h.GetWindowTextLength().is_ok_and(|n| n > 0);
            if mine {
                found = Some(h);
            }
            !mine
        });
        let Some(h) = found else { return false };
        if h.IsIconic() {
            h.ShowWindow(co::SW::RESTORE);
        }
        h.SetForegroundWindow()
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod focus {
    /// Linux: nothing (Wayland refuses a program bringing another's window forward).
    pub fn bring_forward(_pid: u32) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use axum::http::HeaderValue;

    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("lc-desktop-instance-{tag}-{}-{}", std::process::id(), crate::random_hex(4)));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn the_file_is_this_users_and_goes_with_its_run() {
        let cfg = temp("file");
        let f = InstanceFile::write(&cfg, 47905).unwrap();
        let r = read_instance(&cfg, 47905).unwrap();
        assert_eq!((r.port, r.pid, r.secret.as_str()), (47905, std::process::id(), f.secret()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(instance_path(&cfg, 47905)).unwrap().permissions().mode() & 0o777, 0o600);
        }
        // Another port's launcher has its own
        assert_eq!(read_instance(&cfg, 47906), None);
        drop(f);
        assert_eq!(read_instance(&cfg, 47905), None);
        assert!(!instance_path(&cfg, 47905).exists());
        let _ = std::fs::remove_dir_all(&cfg);
    }

    #[test]
    fn a_newer_runs_file_is_left_alone() {
        let cfg = temp("newer");
        let old = InstanceFile::write(&cfg, 1).unwrap();
        let new = InstanceFile::write(&cfg, 1).unwrap();
        drop(old);
        assert_eq!(read_instance(&cfg, 1).map(|r| r.secret), Some(new.secret().to_owned()));
        drop(new);
        assert_eq!(read_instance(&cfg, 1), None);
        let _ = std::fs::remove_dir_all(&cfg);
    }

    #[test]
    fn a_file_that_isnt_one_is_ignored() {
        let cfg = temp("bad");
        for text in ["", "{", "{\"port\":1,\"pid\":2,\"secret\":\"short\"}", &format!("{{\"port\":2,\"pid\":2,\"secret\":\"{}\"}}", "a".repeat(64)), &format!("{{\"port\":1,\"pid\":0,\"secret\":\"{}\"}}", "a".repeat(64))] {
            std::fs::write(instance_path(&cfg, 1), text).unwrap();
            assert_eq!(read_instance(&cfg, 1), None, "{text}");
        }
        std::fs::write(instance_path(&cfg, 1), format!("{{\"port\":1,\"pid\":2,\"secret\":\"{}\"}}", "a".repeat(64))).unwrap();
        assert!(read_instance(&cfg, 1).is_some());
        let _ = std::fs::remove_dir_all(&cfg);
    }

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.insert(*k, HeaderValue::from_str(v).unwrap());
        }
        h
    }

    #[test]
    fn only_this_runs_secret_from_outside_a_browser_hands_over() {
        let secret = "ab".repeat(32);
        let good = [(crate::api::API_HEADER, "1"), (SECRET_HEADER, secret.as_str())];
        assert_eq!(check_handover(&secret, &headers(&good)), None);
        // No secret, another run's, or none set here
        assert_eq!(check_handover(&secret, &headers(&good[..1])).map(|c| c.0), Some("handover"));
        assert_eq!(check_handover(&secret, &headers(&[good[0], (SECRET_HEADER, &"cd".repeat(32))])).map(|c| c.0), Some("handover"));
        assert_eq!(check_handover("", &headers(&[good[0], (SECRET_HEADER, "")])).map(|c| c.0), Some("handover"));
        // No launcher header
        assert_eq!(check_handover(&secret, &headers(&good[1..])).map(|c| c.0), Some("forbidden"));
        // Anything a browser sends
        for extra in [("origin", "http://127.0.0.1:47826"), ("origin", "null"), ("sec-fetch-site", "same-origin"), ("sec-fetch-mode", "cors")] {
            let mut h = good.to_vec();
            h.push(extra);
            assert_eq!(check_handover(&secret, &headers(&h)).map(|c| c.0), Some("forbidden"), "{extra:?}");
        }
    }

    #[test]
    fn a_body_is_kept_small() {
        assert!(HandoverBody { words: vec!["x".to_owned(); MAX_WORDS], open: true }.within_limits());
        assert!(!HandoverBody { words: vec!["x".to_owned(); MAX_WORDS + 1], open: true }.within_limits());
        assert!(!HandoverBody { words: vec!["x".repeat(MAX_WORD_BYTES + 1)], open: true }.within_limits());
        // Unknown fields are refused
        assert!(serde_json::from_str::<HandoverBody>(r#"{"words":[],"open":true,"data":"/x"}"#).is_err());
    }

    #[tokio::test]
    async fn nothing_answering_is_no_answer() {
        // A port nothing listens on
        let l = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = l.local_addr().unwrap().port();
        drop(l);
        assert_eq!(hand_over(port, &"a".repeat(64), &HandoverBody::default()).await, Handover::NoAnswer);
    }
}
