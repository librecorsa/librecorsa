//! The legacy force feedback relay over a real WebSocket: who may connect, force and the direction test to the
//! (dry-run) wheel, a newer tab replacing an older one, telemetry out as UDP, and the wheel let go of when force stops.

mod common;

use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use lc_desktop::ffb_relay::{self, RelayConfig};
use lc_desktop::wheel::{Wheel, WheelSource};
use lc_input::backend::dry_run::{DryEvent, DryRunBackend};
use serde_json::Value;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

struct Relay {
    port: u16,
    backend: Arc<DryRunBackend>,
    _wheel: Arc<Wheel>,
    relay: ffb_relay::RunningRelay,
}

impl Drop for Relay {
    fn drop(&mut self) {
        self.relay.abort();
    }
}

async fn relay(allow: &str) -> Relay {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let backend = Arc::new(DryRunBackend::default());
    let wheel = Wheel::new(WheelSource::DryRun(Arc::clone(&backend)), |_| {});
    wheel.spawn_poller();
    let config = RelayConfig { allow_origin: allow.to_owned(), telemetry_host: String::new() };
    let relay = ffb_relay::serve(listener, &config, Arc::clone(&wheel), Arc::new(|_: &str| {})).unwrap();
    Relay { port: relay.addr.port(), backend, _wheel: wheel, relay }
}

async fn connect(port: u16, origin: Option<&str>) -> Result<Ws, tokio_tungstenite::tungstenite::Error> {
    let mut req = format!("ws://127.0.0.1:{port}").into_client_request().unwrap();
    if let Some(o) = origin {
        req.headers_mut().insert("origin", o.parse().unwrap());
    }
    tokio_tungstenite::connect_async(req).await.map(|(ws, _)| ws)
}

async fn next_text(ws: &mut Ws) -> Value {
    loop {
        let m = tokio::time::timeout(Duration::from_secs(10), ws.next()).await.expect("nothing in 10 s").expect("ended").expect("error");
        if let Message::Text(t) = m {
            return serde_json::from_str(t.as_str()).unwrap();
        }
    }
}

async fn wait_status(ws: &mut Ws, want: impl Fn(&Value) -> bool) -> Value {
    loop {
        let v = next_text(ws).await;
        if v["type"] == "status" && want(&v) {
            return v;
        }
    }
}

async fn eventually(what: &str, secs: u64, ok: impl Fn() -> bool) {
    let until = Instant::now() + Duration::from_secs(secs);
    while !ok() {
        assert!(Instant::now() < until, "{what}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn origins() {
    let r = relay("https://friend.example").await;
    for bad in [Some("https://evil.example"), Some("https://librecorsa.org.evil.example"), Some("null"), None] {
        assert!(connect(r.port, bad).await.is_err(), "{bad:?}");
    }
    for good in ["https://librecorsa.org", "https://www.librecorsa.org", "http://127.0.0.1:47826", "http://localhost:47826", "https://friend.example"] {
        let mut ws = connect(r.port, Some(good)).await.unwrap_or_else(|e| panic!("{good}: {e}"));
        let s = next_text(&mut ws).await;
        assert_eq!((s["type"].as_str(), s["host"].as_str(), s["code"].as_str()), (Some("status"), Some("launcher"), Some("waiting")), "{s}");
    }
    // GET / answers the bridge's status
    let a = common::raw(r.port, &format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n", r.port)).await;
    let body: Value = serde_json::from_slice(&a.body).unwrap();
    assert_eq!((body["bridge"].as_str(), body["host"].as_str(), body["port"].as_u64()), (Some("librecorsa-ffb"), Some("launcher"), Some(u64::from(r.port))));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn force_drives_the_wheel_and_idle_lets_it_go() {
    let r = relay("").await;
    let mut ws = connect(r.port, Some("https://librecorsa.org")).await.unwrap();
    wait_status(&mut ws, |v| v["code"] == "waiting").await;
    for _ in 0..40 {
        ws.send(Message::text(r#"{"t":"f","f":0.6,"k":0,"a":0,"s":[0.6,0.6]}"#)).await.unwrap();
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let s = wait_status(&mut ws, |v| v["code"] == "driving").await;
    assert_eq!((s["ok"].as_bool(), s["device"].as_str()), (Some(true), Some("Dry run (no wheel)")));
    let log = r.backend.log().unwrap();
    eventually("no force reached the wheel", 5, || log.forces().iter().any(|f| *f > 0.0)).await;

    // No force for 3 s: zeroed and let go of, and the page told
    wait_status(&mut ws, |v| v["code"] == "waiting").await;
    assert_eq!(log.events().last(), Some(&DryEvent::StopAndZero));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_playout_takes_each_packets_subframes() {
    let r = relay("").await;
    r._wheel.set_playout(true);
    let mut ws = connect(r.port, Some("http://127.0.0.1:47826")).await.unwrap();
    wait_status(&mut ws, |v| v["code"] == "waiting").await;
    // A page at 60 fps: about eight 2 ms physics steps a packet
    for k in 0..30 {
        let s: Vec<String> = (0..8).map(|i| format!("{:.3}", 0.2 + 0.01 * f64::from(i + k % 3))).collect();
        ws.send(Message::text(format!(r#"{{"t":"f","f":0.3,"k":0,"a":0,"s":[{}]}}"#, s.join(",")))).await.unwrap();
        tokio::time::sleep(Duration::from_millis(16)).await;
    }
    wait_status(&mut ws, |v| v["code"] == "driving").await;
    let w = Arc::clone(&r._wheel);
    eventually("every subframe queued", 5, || w.playout_stats().pushed == 240).await;
    let st = w.playout_stats();
    assert!(st.on && st.played > 0, "{st:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn direction_test_pulls_left_first_when_inverted() {
    let r = relay("").await;
    let mut ws = connect(r.port, Some("http://127.0.0.1:47826")).await.unwrap();
    next_text(&mut ws).await;
    ws.send(Message::text(r#"{"t":"test","inv":true}"#)).await.unwrap();
    wait_status(&mut ws, |v| v["code"] == "driving").await;
    eventually("the test never pulled", 5, || r.backend.log().is_some_and(|l| l.forces().iter().any(|f| *f != 0.0))).await;
    let first = r.backend.log().unwrap().forces().into_iter().find(|f| *f != 0.0).unwrap();
    assert!(first < 0.0, "inverted test pulled {first} first");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_newer_tab_replaces_the_older() {
    let r = relay("").await;
    let mut old = connect(r.port, Some("https://librecorsa.org")).await.unwrap();
    next_text(&mut old).await;
    let mut new = connect(r.port, Some("https://librecorsa.org")).await.unwrap();
    next_text(&mut new).await;
    assert_eq!(next_text(&mut old).await, serde_json::json!({"type": "replaced"}));
    let end = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match old.next().await {
                None | Some(Err(_) | Ok(Message::Close(_))) => return,
                Some(Ok(_)) => {}
            }
        }
    })
    .await;
    assert!(end.is_ok(), "the old tab's socket stayed open");
    // The new one still drives
    for _ in 0..20 {
        new.send(Message::text(r#"{"t":"f","f":-0.4,"k":0,"a":0}"#)).await.unwrap();
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    wait_status(&mut new, |v| v["code"] == "driving").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn telemetry_goes_out_as_udp() {
    let r = relay("").await;
    let udp = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let port = udp.local_addr().unwrap().port();
    let mut ws = connect(r.port, Some("https://librecorsa.org")).await.unwrap();
    next_text(&mut ws).await;
    let d = r#"{"speed":41.5,"gear":3,"rpm":7200}"#;
    ws.send(Message::text(format!(r#"{{"t":"tel","port":{port},"d":{d}}}"#))).await.unwrap();
    let mut buf = [0u8; 2048];
    let (n, from) = tokio::time::timeout(Duration::from_secs(5), udp.recv_from(&mut buf)).await.expect("no datagram").unwrap();
    assert_eq!(std::str::from_utf8(&buf[..n]).unwrap(), d, "forwarded byte for byte");
    assert!(from.ip().is_loopback() || from.ip().is_unspecified());
    // A port that isn't one sends nothing
    ws.send(Message::text(r#"{"t":"tel","port":0,"d":{"x":1}}"#)).await.unwrap();
    assert!(tokio::time::timeout(Duration::from_millis(300), udp.recv_from(&mut buf)).await.is_err());
}
