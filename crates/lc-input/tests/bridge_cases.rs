//! Every case in `scripts/ffb-bridge/bridge-cases.json`, which the Node bridge (`scripts/verify/verify-ffb-bridge.ts`)
//! and the desktop relay (`launcher/ffbrelay_test.go`) are checked on too, answered by `lc_input::protocol`, and the
//! telemetry sender delivering to a loopback socket under its rate cap.

use std::net::{Ipv4Addr, UdpSocket};
use std::time::{Duration, Instant};

use lc_input::protocol::*;
use lc_input::udp::{TelemetrySend, TelemetrySender};
use serde_json::Value;

fn cases() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../scripts/ffb-bridge/bridge-cases.json");
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn arr<'a>(v: &'a Value, key: &str) -> &'a Vec<Value> {
    v[key].as_array().unwrap_or_else(|| panic!("bridge-cases.json has no {key}"))
}

fn strs(v: &Value) -> Vec<String> {
    v.as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_owned()).collect()
}

fn status(v: &Value) -> HelperStatus {
    serde_json::from_value(v.clone()).unwrap()
}

#[test]
fn every_bridge_case() {
    let c = cases();
    let mut n = 0usize;
    for k in arr(&c, "origins") {
        let got = normalise_origin(k["raw"].as_str().unwrap());
        assert_eq!(got.as_deref(), k["want"].as_str(), "normalise_origin({})", k["raw"]);
        n += 1;
    }
    for k in arr(&c, "allowList") {
        let (o, r) = parse_allowed_origins(k["raw"].as_str().unwrap());
        assert_eq!((o, r), (strs(&k["origins"]), strs(&k["rejected"])), "parse_allowed_origins({})", k["raw"]);
        n += 1;
    }
    for k in arr(&c, "allowed") {
        let (allowed, _) = parse_allowed_origins(k["allow"].as_str().unwrap());
        assert_eq!(origin_allowed(k["origin"].as_str().unwrap(), &allowed), k["want"].as_bool().unwrap(), "origin_allowed({}) with {}", k["origin"], k["allow"]);
        n += 1;
    }
    for k in arr(&c, "codes") {
        let s = status(&k["status"]);
        let b = bridge_status(&s);
        assert_eq!(b.code.as_str(), k["code"].as_str().unwrap(), "{:?}", s.error);
        let want = if k["busyWording"].as_bool() == Some(true) { Some(WHEEL_BUSY_MESSAGE.to_owned()) } else { s.error.clone() };
        assert_eq!(b.error, want, "{:?}", s.error);
        n += 1;
    }
    for k in arr(&c, "notes") {
        assert_eq!(is_optional_property_note(k["line"].as_str().unwrap()), k["optional"].as_bool().unwrap(), "{}", k["line"]);
        n += 1;
    }
    for k in arr(&c, "lines") {
        assert_eq!(helper_line_of(&k["msg"]).as_deref(), k["line"].as_str(), "helper_line_of({})", k["msg"]);
        n += 1;
    }
    for k in arr(&c, "telemetryHosts") {
        let (host, rejected) = parse_telemetry_host(k["raw"].as_str().unwrap());
        assert_eq!((host.as_str(), rejected), (k["host"].as_str().unwrap(), k["rejected"].as_bool().unwrap()), "parse_telemetry_host({})", k["raw"]);
        n += 1;
    }
    for k in arr(&c, "bridgePorts") {
        assert_eq!(u64::from(parse_bridge_port(k["raw"].as_str().unwrap())), k["want"].as_u64().unwrap(), "parse_bridge_port({})", k["raw"]);
        n += 1;
    }
    for k in arr(&c, "telemetryPayloads") {
        let body = serde_json::to_string(&k["d"]).unwrap();
        assert_eq!(telemetry_payload_of(&k["port"], &body).is_some(), k["valid"].as_bool().unwrap(), "telemetry_payload_of({}, {body})", k["port"]);
        n += 1;
    }
    let oversize = format!(r#"{{"pad":"{}"}}"#, "x".repeat(TEL_MAX_BYTES));
    assert!(telemetry_payload_of(&serde_json::json!(20777), &oversize).is_none(), "an oversized payload is refused");
    for k in arr(&c, "httpStatus") {
        let host: BridgeHost = serde_json::from_value(k["host"].clone()).unwrap();
        let port = u16::try_from(k["port"].as_u64().unwrap()).unwrap();
        let got = serde_json::to_value(http_status_of(host, port, &status(&k["status"]))).unwrap();
        assert_eq!(got, k["want"], "http_status_of({host:?}, {port})");
        n += 1;
    }
    let sections = c.as_object().unwrap().keys().filter(|k| *k != "about").count();
    println!("bridge-cases.json: {n} cases in {sections} sections, all answered alike");
    assert_eq!(sections, 10, "a new section in bridge-cases.json needs a check here");
}

#[test]
fn telemetry_reaches_a_loopback_port_under_the_rate_cap() {
    let rx = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    rx.set_read_timeout(Some(Duration::from_millis(500))).unwrap();
    let port = serde_json::json!(rx.local_addr().unwrap().port());
    let (mut tx, rejected) = TelemetrySender::from_env_value("");
    assert!(!rejected && tx.host() == Ipv4Addr::LOCALHOST);
    let t0 = Instant::now();
    let body = r#"{"v":1,"speedKmh":120.5,"gear":4}"#;
    let mut sent = 0;
    let mut limited = 0;
    // One second of a page at 60 Hz, then a burst of 200 in the same instant
    for i in 0..60u64 {
        match tx.send_at(t0 + Duration::from_micros(i * 16_667), &port, body) {
            TelemetrySend::Sent(_) => sent += 1,
            other => panic!("{other:?}"),
        }
    }
    let burst_at = t0 + Duration::from_secs(1);
    for _ in 0..200 {
        match tx.send_at(burst_at, &port, body) {
            TelemetrySend::Sent(_) => sent += 1,
            TelemetrySend::RateLimited => limited += 1,
            other => panic!("{other:?}"),
        }
    }
    assert_eq!(tx.send_at(burst_at, &serde_json::json!(80), body), TelemetrySend::Invalid);
    assert_eq!(tx.send_at(burst_at, &port, "[1]"), TelemetrySend::Invalid);
    let mut buf = [0u8; 1024];
    let mut got = 0;
    while let Ok(len) = rx.recv(&mut buf) {
        assert_eq!(&buf[..len], body.as_bytes(), "forwarded byte for byte");
        got += 1;
        if got == sent {
            break;
        }
    }
    println!("telemetry: {sent} datagrams sent and {got} received on 127.0.0.1:{port}, {limited} dropped by the 120/s bucket");
    assert_eq!(got, sent);
    assert!((179..=181).contains(&sent) && limited > 0, "sent {sent}, limited {limited}");
}
