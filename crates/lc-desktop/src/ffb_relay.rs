//! The legacy force feedback relay on `ws://127.0.0.1:18500`, for pages that drive the wheel through a bridge (the
//! game in the player's own browser on librecorsa.org, or a page from this app before the sidecar). The messages are
//! the Go launcher's and the Node bridge's (`launcher/ffbrelay.go`, `scripts/ffb-bridge`):
//!
//! ```text
//! page  → relay  {"t":"f","f":…,"k":…,"a":…,"s":[…]}   force, kerb, ABS (and subframes)
//!                {"t":"test","inv":bool}                  the direction test
//!                {"t":"tel","port":n,"d":{…}}             telemetry → one UDP datagram to <host>:n
//! relay → page   {"type":"status","host":"launcher",ok,device,axes,error,code}
//!                {"type":"replaced"}                      to the old tab, when a newer one connects
//! ```
//!
//! A page is taken from this PC (localhost, 127.0.0.1), from `https://librecorsa.org` and `https://www.librecorsa.org`,
//! and from the origins in `FFB_ALLOW_ORIGIN`. `GET /` without an upgrade answers the bridge's status as JSON. The wheel
//! ([`crate::wheel`]) opens with the first force and is let go of 3 s after the force stops.

use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use axum::Router;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade, rejection::WebSocketUpgradeRejection};
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use lc_input::protocol::{self, BridgeHost, PageMessage};
use lc_input::ring::FfbSample;
use lc_input::udp::{TelemetrySend, TelemetrySender};
use tokio::net::TcpListener;
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};

use crate::wheel::{Feeder, Wheel};

/// The pages the app's relay takes on top of this PC's own.
pub const APP_ALLOWED_ORIGINS: &str = "https://librecorsa.org,https://www.librecorsa.org";

/// How the relay runs.
#[derive(Clone, Debug)]
pub struct RelayConfig {
    /// Extra origins (`FFB_ALLOW_ORIGIN`: commas, semicolons or spaces between them)
    pub allow_origin: String,
    /// `FFB_TELEMETRY_HOST`: 127.0.0.1 unless a private LAN IPv4
    pub telemetry_host: String,
}

struct Client {
    id: u64,
    out: UnboundedSender<Message>,
}

struct Relay {
    allowed: Vec<String>,
    port: u16,
    wheel: Arc<Wheel>,
    telemetry: Mutex<TelemetrySender>,
    current: Mutex<Option<Client>>,
    next_id: AtomicU64,
    log: Arc<dyn Fn(&str) + Send + Sync>,
}

/// A relay serving on a listener.
pub struct RunningRelay {
    /// Where it listens
    pub addr: SocketAddr,
    task: tokio::task::JoinHandle<()>,
}

impl RunningRelay {
    /// Stops serving.
    pub fn abort(&self) {
        self.task.abort();
    }
}

/// Serves the relay on `listener` (bound by the caller: 127.0.0.1:18500, or port 0 in tests).
///
/// # Errors
/// When the listener's address can't be read.
pub fn serve(listener: TcpListener, config: &RelayConfig, wheel: Arc<Wheel>, log: Arc<dyn Fn(&str) + Send + Sync>) -> std::io::Result<RunningRelay> {
    let addr = listener.local_addr()?;
    let (allowed, rejected) = protocol::parse_allowed_origins(&format!("{APP_ALLOWED_ORIGINS},{}", config.allow_origin));
    for bad in rejected {
        log(&format!("ffb: FFB_ALLOW_ORIGIN: {bad:?} is not a web address (such as https://librecorsa.org); left out."));
    }
    let (telemetry, host_rejected) = TelemetrySender::from_env_value(&config.telemetry_host);
    if host_rejected {
        log(&format!(
            "ffb: FFB_TELEMETRY_HOST={} is not a private LAN IPv4 address (10.x, 172.16-31.x, 192.168.x); telemetry stays on 127.0.0.1.",
            config.telemetry_host.trim()
        ));
    }
    log(&format!("ffb: force feedback bridge on ws://{addr}. Pages it takes: {}.", protocol::describe_allowed(&allowed)));
    let relay = Arc::new(Relay {
        allowed,
        port: addr.port(),
        wheel: Arc::clone(&wheel),
        telemetry: Mutex::new(telemetry),
        current: Mutex::new(None),
        next_id: AtomicU64::new(1),
        log,
    });

    // The wheel's status goes to the page connected
    let mut changes = wheel.subscribe();
    let watcher = Arc::clone(&relay);
    tokio::spawn(async move {
        while changes.changed().await.is_ok() {
            let text = changes.borrow_and_update().relay_status_json().to_string();
            if let Some(c) = watcher.current.lock().unwrap_or_else(PoisonError::into_inner).as_ref() {
                let _ = c.out.send(Message::Text(text.into()));
            }
        }
    });

    let app = Router::new().fallback(handle).with_state(relay);
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Ok(RunningRelay { addr, task })
}

async fn handle(State(relay): State<Arc<Relay>>, headers: HeaderMap, upgrade: Result<WebSocketUpgrade, WebSocketUpgradeRejection>) -> Response {
    let Ok(upgrade) = upgrade else {
        let body = protocol::http_status_of(BridgeHost::Launcher, relay.port, &relay.wheel.state().status);
        return ([(header::CONTENT_TYPE, "application/json")], serde_json::to_string(&body).unwrap_or_default()).into_response();
    };
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()).unwrap_or_default().to_owned();
    if !protocol::origin_allowed(&origin, &relay.allowed) {
        let said = if origin.is_empty() { "a page that gave no origin".to_owned() } else { origin.clone() };
        let mut line = format!("ffb: refused a connection from {said}: the bridge takes {}.", protocol::describe_allowed(&relay.allowed));
        if let Some(o) = protocol::normalise_origin(&origin) {
            line.push_str(&format!(" To allow it, set FFB_ALLOW_ORIGIN={o} before starting the app."));
        }
        (relay.log)(&line);
        return (StatusCode::FORBIDDEN, "forbidden").into_response();
    }
    upgrade.on_upgrade(move |socket| page(socket, relay, origin))
}

/// One page, until it goes or a newer one takes over.
async fn page(socket: WebSocket, relay: Arc<Relay>, origin: String) {
    use futures_util::{SinkExt, StreamExt};
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = unbounded_channel::<Message>();
    let id = relay.next_id.fetch_add(1, Ordering::SeqCst);

    // One sim at a time: a new tab takes over, and the old one is told so it does not reconnect and take it back
    let first = relay.wheel.state().relay_status_json().to_string();
    let _ = tx.send(Message::Text(first.into()));
    let old = relay.current.lock().unwrap_or_else(PoisonError::into_inner).replace(Client { id, out: tx.clone() });
    if let Some(old) = old {
        let _ = old.out.send(Message::Text(r#"{"type":"replaced"}"#.into()));
        let _ = old.out.send(Message::Close(Some(CloseFrame { code: 1000, reason: "replaced".into() })));
    }
    (relay.log)(&format!("ffb: sim connected ({origin})."));
    drop(tx);

    let writer = tokio::spawn(async move {
        while let Some(m) = rx.recv().await {
            let last = matches!(m, Message::Close(_));
            if sink.send(m).await.is_err() || last {
                break;
            }
        }
        let _ = sink.close().await;
    });

    while let Some(Ok(msg)) = stream.next().await {
        match msg {
            Message::Text(t) => on_message(&relay, t.as_str()),
            Message::Close(_) => break,
            _ => {}
        }
        if !is_current(&relay, id) {
            break;
        }
    }

    let gone = {
        let mut cur = relay.current.lock().unwrap_or_else(PoisonError::into_inner);
        if cur.as_ref().is_some_and(|c| c.id == id) {
            *cur = None;
            true
        } else {
            false
        }
    };
    if gone {
        relay.wheel.zero();
        (relay.log)("ffb: sim disconnected.");
    }
    if gone {
        writer.abort();
    } else {
        let _ = writer.await;
    }
}

fn is_current(relay: &Relay, id: u64) -> bool {
    relay.current.lock().unwrap_or_else(PoisonError::into_inner).as_ref().is_some_and(|c| c.id == id)
}

fn on_message(relay: &Relay, text: &str) {
    match protocol::parse_page_message(text) {
        Some(PageMessage::Force(f)) => {
            // The subframes reach the wheel only with the 500 Hz playout on (the packet's force otherwise)
            #[allow(clippy::cast_possible_truncation)]
            relay.wheel.push_packet(Feeder::Relay, f.force as f32, f.kerb as f32, f.abs as f32, &f.subframes);
        }
        Some(PageMessage::Test { inverted }) => {
            let flags = FfbSample::FLAG_TEST | if inverted { FfbSample::FLAG_TEST_INVERTED } else { 0 };
            relay.wheel.push(Feeder::Relay, FfbSample { flags, ..FfbSample::default() });
        }
        Some(PageMessage::Telemetry { port, body }) => {
            let mut tel = relay.telemetry.lock().unwrap_or_else(PoisonError::into_inner);
            let before = tel.last_port();
            let sent = tel.send(&port, &body);
            if let TelemetrySend::Sent(p) = sent {
                if before != Some(p) {
                    (relay.log)(&format!("ffb: telemetry → udp://{}:{p}", tel.host()));
                }
            }
        }
        None => {}
    }
}
