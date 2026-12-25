//! Discord Rich Presence: what the player is doing (the circuit, the car, the session, the lap and place), shown on
//! their Discord profile while LibreCorsa runs. A client of Discord's local RPC over IPC, written from its documented
//! protocol (no SDK):
//!
//! - the socket is `discord-ipc-0` … `discord-ipc-9`: a named pipe on Windows (`\\?\pipe\…`), else a Unix socket in
//!   `$XDG_RUNTIME_DIR`, `$TMPDIR`, `$TMP`, `$TEMP` or `/tmp` (and the Flatpak and Snap folders inside them);
//! - each frame is an opcode and a length (both `u32`, little-endian), then that many bytes of JSON: `HANDSHAKE` (0)
//!   with `{"v":1,"client_id"}`, answered by a `FRAME` (1) with the `READY` event; `FRAME` for commands; `CLOSE` (2);
//!   `PING` (3), answered by `PONG` (4) with the same payload;
//! - `SET_ACTIVITY` with the process id and the activity sets it, and without an activity clears it;
//! - Discord takes at most five updates in 20 seconds, so updates are at least [`MIN_GAP`] apart, and only the newest
//!   waiting one is sent.
//!
//! It runs as its own task: the page's call only hands the newest activity over ([`Presence::set`]). When Discord isn't
//! running, or quits, the task tries again quietly with a growing wait, and shows the activity once Discord is back.
//! It clears the activity when the page asks to (the setting turned off) and when the launcher quits.
//!
//! It is on only in a build with a Discord application id (`LIBRECORSA_DISCORD_CLIENT_ID` at compile time). The page
//! builds the words in the player's language; nothing personal is sent (no name, no account).
//!
//! The activity may carry one button, "Join race", when the player asks for it and is in an online room anyone may join
//! with its code: a friend who sees the profile opens the site's invite link to that room. The page hands over the
//! room's code only; the link is built here ([`join_url`]), from the code checked against the room codes' alphabet and
//! length and the site's origin this build was made with (`LIBRECORSA_SITE_ORIGIN` at compile time). A build without
//! that origin, a fork's, shows no button. Discord shows a profile's buttons to other people only, never to the player.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncRead, AsyncReadExt as _, AsyncWrite, AsyncWriteExt as _, ReadHalf, WriteHalf};
use tokio::sync::{mpsc, watch};
use tokio::time::Instant;

/// The Discord application's id this build was made with, if any.
pub const BUILD_CLIENT_ID: Option<&str> = option_env!("LIBRECORSA_DISCORD_CLIENT_ID");

/// The build's application id when it is one (digits): presence is off without it.
#[must_use]
pub fn client_id() -> Option<&'static str> {
    BUILD_CLIENT_ID.map(str::trim).filter(|s| valid_client_id(s))
}

/// Whether `s` is a Discord application id (a snowflake: digits only).
#[must_use]
pub fn valid_client_id(s: &str) -> bool {
    (1..=20).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())
}

/// The site the Join button links to (`https://librecorsa.org` in builds of librecorsa/librecorsa), if any.
pub const BUILD_SITE_ORIGIN: Option<&str> = option_env!("LIBRECORSA_SITE_ORIGIN");

/// The build's site origin when it is one ([`valid_site_origin`]): no Join button without it.
#[must_use]
pub fn site_origin() -> Option<&'static str> {
    BUILD_SITE_ORIGIN.map(str::trim).filter(|s| valid_site_origin(s))
}

/// Whether `s` is an https origin: `https://` and a lower-case host name (labels of letters, digits and inner
/// hyphens), with no port, path, query or anything else.
#[must_use]
pub fn valid_site_origin(s: &str) -> bool {
    let Some(host) = s.strip_prefix("https://") else {
        return false;
    };
    let label = |l: &str| {
        (1..=63).contains(&l.len())
            && l.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            && !l.starts_with('-')
            && !l.ends_with('-')
    };
    (1..=253).contains(&host.len()) && host.contains('.') && host.split('.').all(label)
}

/// Whether `s` is a room code as the room server takes it (`ROOM_CODE_RE` in cloudflare/api/room.ts): three to six
/// capital letters and digits, nothing else (no invite prefix, no lower case, no spaces).
#[must_use]
pub fn valid_room_code(s: &str) -> bool {
    (3..=6).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

/// The invite link to `room` on the site at `origin`, as the game's own invites and `roomFromUrl` read it
/// (`<origin>/play?room=<code>`); `None` unless both are valid.
#[must_use]
pub fn join_url(origin: &str, room: &str) -> Option<String> {
    (valid_site_origin(origin) && valid_room_code(room)).then(|| format!("{origin}/play?room={room}"))
}

/// The Join button's label (Discord takes 1 to 32 characters).
pub const JOIN_LABEL: &str = "Join race";

/// The art asset the activity shows, uploaded with the Discord application.
pub const LARGE_IMAGE: &str = "logo";
/// Its hover text.
pub const LARGE_TEXT: &str = "LibreCorsa";
/// The least time between two updates: Discord takes five in 20 seconds.
pub const MIN_GAP: Duration = Duration::from_secs(4);
/// The longest a text field may be, in characters.
pub const MAX_TEXT_CHARS: usize = 128;
/// The largest frame read from Discord.
pub const MAX_FRAME_BYTES: u32 = 64 << 10;
/// The first wait before trying again when Discord isn't there, doubled each time up to [`RETRY_MAX`].
pub const RETRY_MIN: Duration = Duration::from_secs(5);
pub const RETRY_MAX: Duration = Duration::from_secs(60);
/// How long a connection, the handshake or a write may take.
pub const IO_TIMEOUT: Duration = Duration::from_secs(3);

pub const OP_HANDSHAKE: u32 = 0;
pub const OP_FRAME: u32 = 1;
pub const OP_CLOSE: u32 = 2;
pub const OP_PING: u32 = 3;
pub const OP_PONG: u32 = 4;

/// What the player is doing, as their profile shows it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Activity {
    /// The first line ("Race at Monza")
    pub details: String,
    /// The second line ("LC26 · Lap 3/10 · P4/20")
    pub state: String,
    /// When it started (Unix ms): Discord counts up from it
    pub start_ms: Option<i64>,
    /// The Join button's link, only ever made by [`join_url`] ([`Activity::with_join`])
    join: Option<String>,
}

impl Activity {
    /// An activity with its texts made fit ([`clean_text`]) and an unlikely start left out.
    #[must_use]
    pub fn new(details: &str, state: &str, start_ms: Option<i64>, now_ms: i64) -> Self {
        // Between 2020 and a day from now, in ms (a time in seconds is left out)
        let start_ms = start_ms.filter(|t| *t >= 1_577_836_800_000 && *t <= now_ms + 86_400_000);
        Self { details: clean_text(details), state: clean_text(state), start_ms, join: None }
    }

    /// The activity with a Join button to `room` on the site at `origin`; without one when there is no origin (a build
    /// without `LIBRECORSA_SITE_ORIGIN`) or either isn't valid.
    #[must_use]
    pub fn with_join(mut self, origin: Option<&str>, room: &str) -> Self {
        self.join = origin.and_then(|o| join_url(o, room));
        self
    }

    /// The Join button's link, when it has one.
    #[must_use]
    pub fn join_url(&self) -> Option<&str> {
        self.join.as_deref()
    }

    /// The activity object `SET_ACTIVITY` takes.
    #[must_use]
    pub fn to_json(&self) -> Value {
        let mut a = json!({
            "type": 0,
            "assets": {"large_image": LARGE_IMAGE, "large_text": LARGE_TEXT},
            "instance": false,
        });
        if !self.details.is_empty() {
            a["details"] = Value::from(self.details.as_str());
        }
        if !self.state.is_empty() {
            a["state"] = Value::from(self.state.as_str());
        }
        if let Some(t) = self.start_ms {
            a["timestamps"] = json!({"start": t});
        }
        if let Some(url) = &self.join {
            a["buttons"] = json!([{"label": JOIN_LABEL, "url": url}]);
        }
        a
    }
}

/// A text made fit for Discord: one line, trimmed, at most [`MAX_TEXT_CHARS`] characters; empty when shorter than
/// two characters, which Discord refuses.
#[must_use]
pub fn clean_text(s: &str) -> String {
    let one_line: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let t: String = one_line.trim().chars().take(MAX_TEXT_CHARS).collect();
    let t = t.trim_end().to_owned();
    if t.chars().count() < 2 { String::new() } else { t }
}

/// The `SET_ACTIVITY` command: `activity` set, or cleared when `None`.
#[must_use]
pub fn set_activity(pid: u32, activity: Option<&Activity>, nonce: u64) -> Value {
    let mut args = json!({"pid": pid});
    if let Some(a) = activity {
        args["activity"] = a.to_json();
    }
    json!({"cmd": "SET_ACTIVITY", "args": args, "nonce": nonce.to_string()})
}

/// The handshake's payload.
#[must_use]
pub fn handshake(client_id: &str) -> Value {
    json!({"v": 1, "client_id": client_id})
}

/// One frame on the wire.
#[must_use]
pub fn encode_frame(op: u32, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + payload.len());
    out.extend_from_slice(&op.to_le_bytes());
    out.extend_from_slice(&u32::try_from(payload.len()).unwrap_or(u32::MAX).to_le_bytes());
    out.extend_from_slice(payload);
    out
}

/// A frame's opcode and length.
#[must_use]
pub fn decode_header(h: [u8; 8]) -> (u32, u32) {
    (u32::from_le_bytes([h[0], h[1], h[2], h[3]]), u32::from_le_bytes([h[4], h[5], h[6], h[7]]))
}

/// Where Discord's socket may be, in the order Discord itself picks: on Windows the pipes, else each folder of
/// `$XDG_RUNTIME_DIR`, `$TMPDIR`, `$TMP`, `$TEMP` and `/tmp`, itself and its Flatpak and Snap folders, each with
/// `discord-ipc-0` … `discord-ipc-9`.
#[must_use]
pub fn endpoints(windows: bool, getenv: &dyn Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    if windows {
        return (0..10).map(|n| PathBuf::from(format!(r"\\?\pipe\discord-ipc-{n}"))).collect();
    }
    let mut bases: Vec<PathBuf> = Vec::new();
    for b in ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"].iter().filter_map(|k| getenv(k)).chain(std::iter::once("/tmp".to_owned())) {
        let p = PathBuf::from(b.trim_end_matches('/'));
        if !b.is_empty() && p.is_absolute() && !bases.contains(&p) {
            bases.push(p);
        }
    }
    let mut out = Vec::new();
    for base in bases {
        for sub in [base.clone(), base.join("app").join("com.discordapp.Discord"), base.join("snap.discord")] {
            for n in 0..10 {
                out.push(sub.join(format!("discord-ipc-{n}")));
            }
        }
    }
    out
}

/// This system's endpoints.
#[must_use]
pub fn system_endpoints() -> Vec<PathBuf> {
    endpoints(cfg!(windows), &|k| std::env::var(k).ok())
}

/// How the task runs.
#[derive(Clone, Debug)]
pub struct PresenceConfig {
    /// The Discord application's id
    pub client_id: String,
    /// Where to look for Discord, in order
    pub endpoints: Vec<PathBuf>,
    /// The least time between updates
    pub min_gap: Duration,
    /// The first wait before trying to reach Discord again
    pub retry_min: Duration,
    pub retry_max: Duration,
    /// The process id Discord ties the activity to
    pub pid: u32,
    /// The site the Join button links to; no button without it
    pub join_origin: Option<String>,
}

impl PresenceConfig {
    /// The launcher's: this system's endpoints, Discord's limits and the build's site origin.
    #[must_use]
    pub fn new(client_id: &str) -> Self {
        Self {
            client_id: client_id.to_owned(),
            endpoints: system_endpoints(),
            min_gap: MIN_GAP,
            retry_min: RETRY_MIN,
            retry_max: RETRY_MAX,
            pid: std::process::id(),
            join_origin: site_origin().map(str::to_owned),
        }
    }
}

/// The presence task's handle.
pub struct Presence {
    want: watch::Sender<Option<Activity>>,
    stop: watch::Sender<bool>,
    task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    join_origin: Option<String>,
}

impl std::fmt::Debug for Presence {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Presence").finish_non_exhaustive()
    }
}

impl Presence {
    /// Starts the task on the current tokio runtime; `log` takes its few log lines.
    #[must_use]
    pub fn start(config: PresenceConfig, log: impl Fn(&str) + Send + Sync + 'static) -> Arc<Self> {
        let (want, want_rx) = watch::channel(None);
        let (stop, stop_rx) = watch::channel(false);
        let join_origin = config.join_origin.clone().filter(|o| valid_site_origin(o));
        let task = tokio::spawn(run(config, want_rx, stop_rx, Arc::new(log)));
        Arc::new(Self { want, stop, task: Mutex::new(Some(task)), join_origin })
    }

    /// The site the Join button links to: `None` in a build without one, which shows no button.
    #[must_use]
    pub fn join_origin(&self) -> Option<&str> {
        self.join_origin.as_deref()
    }

    /// Shows `activity` (`None` clears it): handed to the task, which sends the newest one when it may.
    pub fn set(&self, activity: Option<Activity>) {
        self.want.send_if_modified(|cur| {
            if *cur == activity {
                return false;
            }
            *cur = activity;
            true
        });
    }

    /// Clears the activity and ends the task, waiting at most `wait`.
    pub async fn shutdown(&self, wait: Duration) {
        let _ = self.stop.send(true);
        let task = self.task.lock().ok().and_then(|mut t| t.take());
        if let Some(t) = task {
            let _ = tokio::time::timeout(wait, t).await;
        }
    }
}

/// A stream to Discord.
trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

type Stream = Box<dyn Io>;

/// What came from Discord.
enum Inbound {
    Frame(Value),
    Ping(Vec<u8>),
}

struct Conn {
    writer: WriteHalf<Stream>,
    inbound: mpsc::Receiver<Inbound>,
    reader: tokio::task::JoinHandle<()>,
    nonce: u64,
}

impl Drop for Conn {
    fn drop(&mut self) {
        self.reader.abort();
    }
}

impl Conn {
    async fn send(&mut self, op: u32, payload: &Value) -> std::io::Result<()> {
        let bytes = encode_frame(op, payload.to_string().as_bytes());
        match tokio::time::timeout(IO_TIMEOUT, async {
            self.writer.write_all(&bytes).await?;
            self.writer.flush().await
        })
        .await
        {
            Ok(r) => r,
            Err(_) => Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "Discord didn't take the message")),
        }
    }

    async fn set_activity(&mut self, pid: u32, activity: Option<&Activity>) -> std::io::Result<()> {
        self.nonce += 1;
        let cmd = set_activity(pid, activity, self.nonce);
        self.send(OP_FRAME, &cmd).await
    }
}

async fn open(endpoint: &PathBuf) -> std::io::Result<Stream> {
    #[cfg(windows)]
    {
        let pipe = tokio::net::windows::named_pipe::ClientOptions::new().open(endpoint)?;
        Ok(Box::new(pipe))
    }
    #[cfg(unix)]
    {
        if !endpoint.exists() {
            return Err(std::io::ErrorKind::NotFound.into());
        }
        let s = tokio::net::UnixStream::connect(endpoint).await?;
        Ok(Box::new(s))
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = endpoint;
        Err(std::io::ErrorKind::Unsupported.into())
    }
}

/// Reads frames until the stream ends or a frame is bad: `PING` and `FRAME` go to the task; `CLOSE` ends it.
async fn read_frames(mut r: ReadHalf<Stream>, tx: mpsc::Sender<Inbound>, log: Arc<dyn Fn(&str) + Send + Sync>) {
    loop {
        let mut h = [0u8; 8];
        if r.read_exact(&mut h).await.is_err() {
            return;
        }
        let (op, len) = decode_header(h);
        if len > MAX_FRAME_BYTES {
            return;
        }
        let mut body = vec![0u8; len as usize];
        if r.read_exact(&mut body).await.is_err() {
            return;
        }
        let msg = match op {
            OP_PING => Inbound::Ping(body),
            OP_FRAME => match serde_json::from_slice::<Value>(&body) {
                Ok(v) => Inbound::Frame(v),
                Err(_) => continue,
            },
            OP_CLOSE => {
                let v: Value = serde_json::from_slice(&body).unwrap_or_default();
                log(&format!("presence: Discord closed the connection: {}", v["message"].as_str().unwrap_or("no reason given")));
                return;
            }
            _ => continue,
        };
        if tx.send(msg).await.is_err() {
            return;
        }
    }
}

/// Reaches Discord at the first endpoint that answers, and shakes hands. `Ok(None)` when no endpoint is there.
async fn connect(config: &PresenceConfig, log: &Arc<dyn Fn(&str) + Send + Sync>) -> std::io::Result<Option<Conn>> {
    for ep in &config.endpoints {
        let Ok(Ok(stream)) = tokio::time::timeout(IO_TIMEOUT, open(ep)).await else {
            continue;
        };
        let (r, writer) = tokio::io::split(stream);
        let (tx, inbound) = mpsc::channel(16);
        let reader = tokio::spawn(read_frames(r, tx, Arc::clone(log)));
        let mut conn = Conn { writer, inbound, reader, nonce: 0 };
        conn.send(OP_HANDSHAKE, &handshake(&config.client_id)).await?;
        let ready = tokio::time::timeout(IO_TIMEOUT, async {
            while let Some(m) = conn.inbound.recv().await {
                if let Inbound::Frame(v) = m {
                    return v["evt"] == "READY";
                }
            }
            false
        })
        .await;
        if ready != Ok(true) {
            return Err(std::io::Error::other("Discord didn't answer the handshake"));
        }
        return Ok(Some(conn));
    }
    Ok(None)
}

/// What woke the task.
enum Event {
    /// The handle is gone
    Gone,
    /// A change wanted, the stop, or a wait over
    Wake,
    /// A frame from Discord, or `None` when its connection ended
    Inbound(Option<Inbound>),
}

/// The task: keeps Discord showing the newest activity wanted, as often as it may.
async fn run(config: PresenceConfig, mut want: watch::Receiver<Option<Activity>>, mut stop: watch::Receiver<bool>, log: Arc<dyn Fn(&str) + Send + Sync>) {
    let mut conn: Option<Conn> = None;
    // What Discord shows; None while that isn't known (a new connection), so it is sent again
    let mut shown: Option<Option<Activity>> = Some(None);
    let mut last_sent: Option<Instant> = None;
    let mut retry_at: Option<Instant> = None;
    let mut backoff = config.retry_min;
    let mut said_missing = false;
    loop {
        if *stop.borrow() {
            break;
        }
        let wanted = want.borrow_and_update().clone();
        let now = Instant::now();
        let mut wake: Option<Instant> = None;
        if shown.as_ref() != Some(&wanted) {
            if wanted.is_none() && conn.is_none() {
                // Nothing to clear: a closed connection shows nothing
                shown = Some(None);
                continue;
            }
            let next_send = last_sent.map(|t| t + config.min_gap).filter(|t| *t > now);
            if let Some(t) = next_send {
                wake = Some(t);
            } else if conn.is_none() {
                if let Some(t) = retry_at.filter(|t| *t > now) {
                    wake = Some(t);
                } else {
                    match connect(&config, &log).await {
                        Ok(Some(c)) => {
                            log("presence: connected to Discord");
                            conn = Some(c);
                            shown = None;
                            retry_at = None;
                            backoff = config.retry_min;
                            said_missing = false;
                        }
                        result => {
                            if let Err(e) = result {
                                log(&format!("presence: {e}"));
                            } else if !said_missing {
                                log("presence: Discord isn't running; trying again now and then");
                                said_missing = true;
                            }
                            retry_at = Some(Instant::now() + backoff);
                            backoff = (backoff * 2).min(config.retry_max);
                        }
                    }
                    continue;
                }
            } else if let Some(c) = conn.as_mut() {
                let sent = c.set_activity(config.pid, wanted.as_ref()).await;
                last_sent = Some(Instant::now());
                match sent {
                    Ok(()) => {
                        shown = Some(wanted.clone());
                        if wanted.is_none() {
                            // Cleared: nothing more to show until the page wants something again
                            let _ = c.send(OP_CLOSE, &json!({})).await;
                            conn = None;
                        }
                    }
                    Err(_) => {
                        conn = None;
                        shown = None;
                        retry_at = Some(Instant::now() + config.retry_min);
                    }
                }
                continue;
            }
        }
        let event = {
            let sleep = async {
                match wake {
                    Some(t) => tokio::time::sleep_until(t).await,
                    None => std::future::pending().await,
                }
            };
            let inbound = async {
                match conn.as_mut() {
                    Some(c) => c.inbound.recv().await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                changed = want.changed() => if changed.is_err() { Event::Gone } else { Event::Wake },
                _ = stop.changed() => Event::Wake,
                () = sleep => Event::Wake,
                msg = inbound => Event::Inbound(msg),
            }
        };
        match event {
            Event::Gone => break,
            Event::Wake => {}
            Event::Inbound(Some(Inbound::Ping(p))) => {
                if let Some(c) = conn.as_mut() {
                    let v: Value = serde_json::from_slice(&p).unwrap_or_default();
                    if c.send(OP_PONG, &v).await.is_err() {
                        conn = None;
                        shown = None;
                    }
                }
            }
            Event::Inbound(Some(Inbound::Frame(v))) => {
                if v["evt"] == "ERROR" {
                    log(&format!("presence: Discord refused an update: {}", v["data"]["message"].as_str().unwrap_or("no reason given")));
                }
            }
            Event::Inbound(None) => {
                // Discord quit or restarted: tried again shortly, then the activity is shown again
                log("presence: lost Discord");
                conn = None;
                shown = None;
                retry_at = Some(Instant::now() + config.retry_min);
                backoff = config.retry_min;
            }
        }
    }
    if let Some(mut c) = conn {
        let _ = c.set_activity(config.pid, None).await;
        let _ = c.send(OP_CLOSE, &json!({})).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames() {
        let f = encode_frame(OP_HANDSHAKE, br#"{"v":1,"client_id":"123456789012345678"}"#);
        assert_eq!(&f[..8], &[0, 0, 0, 0, 40, 0, 0, 0]);
        assert_eq!(decode_header(f[..8].try_into().unwrap()), (0, 40));
        assert_eq!(decode_header([1, 0, 0, 0, 0, 1, 0, 0]), (OP_FRAME, 256));
    }

    #[test]
    fn client_ids() {
        assert!(valid_client_id("123456789012345678"));
        assert!(!valid_client_id(""));
        assert!(!valid_client_id("12ab"));
        assert!(!valid_client_id(&"1".repeat(21)));
    }

    #[test]
    fn texts_fit() {
        assert_eq!(clean_text("  Race at Monza \n"), "Race at Monza");
        assert_eq!(clean_text("a"), "");
        assert_eq!(clean_text(&"é".repeat(200)).chars().count(), MAX_TEXT_CHARS);
        assert_eq!(clean_text("line\none"), "line one");
    }

    #[test]
    fn activity_payloads() {
        let now = 1_766_300_000_000;
        let a = Activity::new("Race at Monza", "LC26 · Lap 3/10 · P4/20", Some(now - 60_000), now);
        let v = set_activity(42, Some(&a), 7);
        assert_eq!(v["cmd"], "SET_ACTIVITY");
        assert_eq!(v["nonce"], "7");
        assert_eq!(v["args"]["pid"], 42);
        let act = &v["args"]["activity"];
        assert_eq!((act["details"].as_str(), act["state"].as_str()), (Some("Race at Monza"), Some("LC26 · Lap 3/10 · P4/20")));
        assert_eq!(act["timestamps"]["start"], now - 60_000);
        assert_eq!(act["assets"]["large_image"], LARGE_IMAGE);
        assert_eq!(act["type"], 0);
        // Cleared: no activity at all
        let clear = set_activity(42, None, 8);
        assert!(clear["args"].get("activity").is_none(), "{clear}");
        // A start in seconds, or far ahead, is left out; a short text too
        let b = Activity::new("x", "", Some(1_766_300_000), now);
        assert_eq!(b, Activity { details: String::new(), state: String::new(), start_ms: None, join: None });
        assert!(b.to_json().get("details").is_none() && b.to_json().get("timestamps").is_none());
        assert_eq!(Activity::new("ok", "ok", Some(now + 2 * 86_400_000), now).start_ms, None);
    }

    const ORIGIN: &str = "https://librecorsa.org";

    #[test]
    fn join_button_payload() {
        let now = 1_766_300_000_000;
        let race = Activity::new("Online race at Monza", "LC26 · Lap 2/8 · P7/16", Some(now - 60_000), now);
        // Without the button: no buttons at all
        assert!(race.to_json().get("buttons").is_none(), "{}", race.to_json());
        assert_eq!(race.join_url(), None);
        // With it: one button, its link built here from the code
        let joined = race.clone().with_join(Some(ORIGIN), "K7Q2XD");
        assert_eq!(joined.join_url(), Some("https://librecorsa.org/play?room=K7Q2XD"));
        let v = set_activity(42, Some(&joined), 9);
        let buttons = &v["args"]["activity"]["buttons"];
        assert_eq!(buttons, &json!([{"label": "Join race", "url": "https://librecorsa.org/play?room=K7Q2XD"}]));
        // Discord's limits: at most two buttons, a label of 1 to 32 characters, a link of 1 to 512
        assert!((1..=32).contains(&JOIN_LABEL.chars().count()));
        assert!(joined.join_url().unwrap().len() <= 512);
        // The rest of the activity is as it was without the button
        let mut without = v["args"]["activity"].clone();
        without.as_object_mut().unwrap().remove("buttons");
        assert_eq!(without, race.to_json());
        // A button changes the activity: it is sent again when the button comes or goes
        assert_ne!(joined, race);
    }

    #[test]
    fn join_needs_the_builds_origin() {
        let a = Activity::new("Online race at Monza", "LC26", None, 1_766_300_000_000);
        // A build without LIBRECORSA_SITE_ORIGIN (a fork's): no button, whatever the code
        let none = a.clone().with_join(None, "K7Q2XD");
        assert_eq!(none.join_url(), None);
        assert!(none.to_json().get("buttons").is_none());
        // An origin that isn't one is no origin
        for bad in ["", "http://librecorsa.org", "https://librecorsa.org/", "https://librecorsa.org/play", "https://LibreCorsa.org", "https://librecorsa.org:8443", "https://user@librecorsa.org", "https://evil.example?x=", "https://-a.org", "https://localhost", "javascript:alert(1)"] {
            assert!(!valid_site_origin(bad), "{bad}");
            assert_eq!(a.clone().with_join(Some(bad), "K7Q2XD").join_url(), None, "{bad}");
        }
        assert!(valid_site_origin(ORIGIN) && valid_site_origin("https://play.my-fork.example"));
        // The workflow's fork case sets the variable empty: the same as none
        assert!(!valid_site_origin(""));
    }

    #[test]
    fn room_codes() {
        for good in ["ABC", "K7Q2XD", "LC2026", "123"] {
            assert!(valid_room_code(good), "{good}");
            assert_eq!(join_url(ORIGIN, good), Some(format!("{ORIGIN}/play?room={good}")));
        }
        // Bad characters, the wrong length, empty, and anything that would add to the link
        for bad in ["", "AB", "ABCDEFG", "abc123", "LC-ABC", "K7Q 2X", "K7Q2X\n", "K7&x=1", "ÄBC", "ABC/..", "https://evil.example", "AB%20C", "ABC#"] {
            assert!(!valid_room_code(bad), "{bad:?}");
            assert_eq!(join_url(ORIGIN, bad), None, "{bad:?}");
            assert_eq!(Activity::default().with_join(Some(ORIGIN), bad).join_url(), None, "{bad:?}");
        }
    }

    #[test]
    fn endpoint_order() {
        let env = |k: &str| match k {
            "XDG_RUNTIME_DIR" => Some("/run/user/1000".to_owned()),
            "TMPDIR" => Some("/tmp/".to_owned()),
            "TMP" => Some("relative".to_owned()),
            _ => None,
        };
        let e = endpoints(false, &env);
        assert_eq!(e[0], PathBuf::from("/run/user/1000/discord-ipc-0"));
        assert_eq!(e[9], PathBuf::from("/run/user/1000/discord-ipc-9"));
        assert_eq!(e[10], PathBuf::from("/run/user/1000/app/com.discordapp.Discord/discord-ipc-0"));
        assert_eq!(e[20], PathBuf::from("/run/user/1000/snap.discord/discord-ipc-0"));
        assert_eq!(e[30], PathBuf::from("/tmp/discord-ipc-0"));
        // /tmp once, the relative folder skipped
        assert_eq!(e.len(), 60);
        let w = endpoints(true, &env);
        assert_eq!((w.len(), w[0].to_string_lossy().into_owned()), (10, r"\\?\pipe\discord-ipc-0".to_owned()));
    }
}
