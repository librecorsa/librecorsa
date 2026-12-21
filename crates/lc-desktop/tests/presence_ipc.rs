//! Discord presence against a stand-in Discord on a Unix socket: the handshake, the activity sent, updates kept apart
//! with only the newest sent, the ping answered, the activity shown again after Discord restarts, and cleared when the
//! launcher quits.

#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use lc_desktop::presence::{Activity, OP_FRAME, OP_HANDSHAKE, OP_PING, OP_PONG, Presence, PresenceConfig, decode_header, encode_frame};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{UnixListener, UnixStream};

/// A short folder (a Unix socket's path is limited to about 100 bytes).
fn short_dir() -> PathBuf {
    let d = PathBuf::from("/tmp").join(format!("lcp-{}", lc_desktop::random_hex(4)));
    std::fs::create_dir_all(&d).unwrap();
    d
}

async fn read_frame(s: &mut UnixStream) -> Option<(u32, Value)> {
    let mut h = [0u8; 8];
    tokio::time::timeout(Duration::from_secs(10), s.read_exact(&mut h)).await.ok()?.ok()?;
    let (op, len) = decode_header(h);
    let mut body = vec![0u8; len as usize];
    s.read_exact(&mut body).await.ok()?;
    Some((op, serde_json::from_slice(&body).unwrap_or(Value::Null)))
}

async fn write_frame(s: &mut UnixStream, op: u32, v: &Value) {
    s.write_all(&encode_frame(op, v.to_string().as_bytes())).await.unwrap();
}

/// Accepts one connection and answers the handshake as Discord does.
async fn accept(l: &UnixListener) -> UnixStream {
    let (mut s, _) = tokio::time::timeout(Duration::from_secs(10), l.accept()).await.expect("presence never connected").unwrap();
    let (op, hello) = read_frame(&mut s).await.expect("a handshake");
    assert_eq!(op, OP_HANDSHAKE);
    assert_eq!(hello, json!({"v": 1, "client_id": "123456789012345678"}));
    write_frame(&mut s, OP_FRAME, &json!({"cmd": "DISPATCH", "evt": "READY", "data": {"v": 1}})).await;
    s
}

/// The next `SET_ACTIVITY`'s activity (`Null` when it clears it), and when it came.
async fn next_activity(s: &mut UnixStream) -> (Value, Instant) {
    loop {
        let (op, v) = read_frame(s).await.expect("a SET_ACTIVITY");
        if op == OP_FRAME && v["cmd"] == "SET_ACTIVITY" {
            assert_eq!(v["args"]["pid"], 4242);
            return (v["args"].get("activity").cloned().unwrap_or(Value::Null), Instant::now());
        }
    }
}

fn config(sock: &Path) -> PresenceConfig {
    let mut c = PresenceConfig::new("123456789012345678");
    // A missing endpoint first: the next one is tried
    c.endpoints = vec![sock.with_file_name("discord-ipc-9"), sock.to_path_buf()];
    c.min_gap = Duration::from_millis(400);
    c.retry_min = Duration::from_millis(100);
    c.retry_max = Duration::from_millis(400);
    c.pid = 4242;
    c
}

fn race(lap: u32) -> Activity {
    Activity::new("Race at Monza", &format!("LC26 · Lap {lap}/10 · P4/20"), Some(1_766_300_000_000), 1_766_300_060_000)
}

#[tokio::test]
async fn presence_talks_to_discord() {
    let dir = short_dir();
    let sock = dir.join("discord-ipc-0");
    let listener = UnixListener::bind(&sock).unwrap();
    let p = Presence::start(config(&sock), |_| {});

    // Nothing wanted: nothing connects
    tokio::time::sleep(Duration::from_millis(150)).await;
    p.set(Some(race(1)));
    let mut s = accept(&listener).await;
    let (a, first_at) = next_activity(&mut s).await;
    assert_eq!((a["details"].as_str(), a["state"].as_str()), (Some("Race at Monza"), Some("LC26 · Lap 1/10 · P4/20")));
    assert_eq!((a["timestamps"]["start"].as_i64(), a["assets"]["large_image"].as_str()), (Some(1_766_300_000_000), Some("logo")));

    // Three quick changes: after the gap, only the newest goes
    p.set(Some(race(2)));
    p.set(Some(race(3)));
    p.set(Some(race(4)));
    let (a, at) = next_activity(&mut s).await;
    assert_eq!(a["state"].as_str(), Some("LC26 · Lap 4/10 · P4/20"));
    assert!(at.duration_since(first_at) >= Duration::from_millis(350), "{:?}", at.duration_since(first_at));

    // A ping is answered with its payload
    write_frame(&mut s, OP_PING, &json!({"n": 7})).await;
    let (op, v) = read_frame(&mut s).await.unwrap();
    assert_eq!((op, v), (OP_PONG, json!({"n": 7})));

    // Discord restarts: the activity is shown again once it is back
    drop(s);
    drop(listener);
    std::fs::remove_file(&sock).unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    let listener = UnixListener::bind(&sock).unwrap();
    let mut s = accept(&listener).await;
    let (a, _) = next_activity(&mut s).await;
    assert_eq!(a["state"].as_str(), Some("LC26 · Lap 4/10 · P4/20"));

    // The launcher quits: cleared
    let quit = Arc::clone(&p);
    let done = tokio::spawn(async move { quit.shutdown(Duration::from_secs(5)).await });
    let (a, _) = next_activity(&mut s).await;
    assert_eq!(a, Value::Null);
    done.await.unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn the_join_button_comes_and_goes() {
    let dir = short_dir();
    let sock = dir.join("discord-ipc-0");
    let listener = UnixListener::bind(&sock).unwrap();
    let mut cfg = config(&sock);
    cfg.join_origin = Some("https://librecorsa.org".to_owned());
    let p = Presence::start(cfg, |_| {});
    assert_eq!(p.join_origin(), Some("https://librecorsa.org"));
    p.set(Some(race(1).with_join(p.join_origin(), "K7Q2XD")));
    let mut s = accept(&listener).await;
    let (a, _) = next_activity(&mut s).await;
    assert_eq!(a["buttons"], json!([{"label": "Join race", "url": "https://librecorsa.org/play?room=K7Q2XD"}]));
    assert_eq!(a["state"].as_str(), Some("LC26 · Lap 1/10 · P4/20"));
    // The room is no longer open (a password, streamer mode, the setting off): the next update has no button
    p.set(Some(race(1)));
    let (a, _) = next_activity(&mut s).await;
    assert!(a.get("buttons").is_none(), "{a}");
    assert_eq!(a["state"].as_str(), Some("LC26 · Lap 1/10 · P4/20"));
    p.shutdown(Duration::from_secs(2)).await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn turning_presence_off_clears_it_and_lets_discord_go() {
    let dir = short_dir();
    let sock = dir.join("discord-ipc-0");
    let listener = UnixListener::bind(&sock).unwrap();
    let p = Presence::start(config(&sock), |_| {});
    p.set(Some(race(1)));
    let mut s = accept(&listener).await;
    let _ = next_activity(&mut s).await;
    p.set(None);
    let (a, _) = next_activity(&mut s).await;
    assert_eq!(a, Value::Null);
    // The connection is closed after the clear: Discord sees it end
    let mut rest = Vec::new();
    let ended = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let mut b = [0u8; 256];
            match s.read(&mut b).await {
                Ok(0) | Err(_) => return,
                Ok(n) => rest.extend_from_slice(&b[..n]),
            }
        }
    })
    .await;
    assert!(ended.is_ok(), "the connection stayed open");
    p.shutdown(Duration::from_secs(2)).await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn no_discord_is_no_problem() {
    let dir = short_dir();
    let p = Presence::start(config(&dir.join("discord-ipc-0")), |_| {});
    p.set(Some(race(1)));
    tokio::time::sleep(Duration::from_millis(300)).await;
    // Quitting doesn't wait on a Discord that isn't there
    let started = Instant::now();
    p.shutdown(Duration::from_secs(5)).await;
    assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
    let _ = std::fs::remove_dir_all(&dir);
}
