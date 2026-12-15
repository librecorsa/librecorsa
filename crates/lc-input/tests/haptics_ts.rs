//! The Rust haptics synth against the game's audio worklet: `tests/ts/dump-haptics.mjs` runs `WORKLET_SOURCE` in Node
//! through a script of parameter changes and pulses; `lc_input::haptics::HapticSynth` replays the script and both
//! channels must agree within 1e-9 (the sines and exponentials are `lc_math::det64`'s, not V8's).
//!
//! Skipped when Node is not installed, unless `LC_INPUT_REQUIRE_NODE=1`.

use std::path::Path;
use std::process::Command;

use lc_input::haptics::{HapticParams, HapticSynth, Pulse, Side};
use serde_json::Value;

const KEYS: [&str; 17] = [
    "gain", "kerbL", "kerbR", "kerbHz", "bumpL", "bumpR", "roughL", "roughR", "lockL", "lockR", "spinL", "spinR", "scrub",
    "slide", "impact", "engine", "engineHz",
];

#[test]
fn synth_matches_the_worklet() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/ts/dump-haptics.mjs");
    let out = match Command::new("node").arg(&script).arg(&root).output() {
        Ok(out) => out,
        Err(e) => {
            assert!(std::env::var_os("LC_INPUT_REQUIRE_NODE").is_none(), "node is required: {e}");
            eprintln!("skipped: node not found ({e})");
            return;
        }
    };
    assert!(out.status.success(), "dump-haptics.mjs failed: {}", String::from_utf8_lossy(&out.stderr));
    let ts: Value = serde_json::from_slice(&out.stdout).expect("JSON");
    let want_l: Vec<f64> = ts["left"].as_array().expect("left").iter().map(|v| v.as_f64().expect("f64")).collect();
    let want_r: Vec<f64> = ts["right"].as_array().expect("right").iter().map(|v| v.as_f64().expect("f64")).collect();

    let mut synth = HapticSynth::new(ts["sampleRate"].as_f64().expect("rate"));
    let (mut l, mut r) = (Vec::new(), Vec::new());
    for s in ts["steps"].as_array().expect("steps") {
        if let Some(p) = s.get("params") {
            synth.set_params(&HapticParams::from_array(std::array::from_fn(|i| p[KEYS[i]].as_f64().expect("param"))));
        }
        if let Some(p) = s.get("pulse") {
            let side = match p["side"].as_str() {
                Some("left") => Side::Left,
                Some("right") => Side::Right,
                _ => Side::Both,
            };
            let f = |k: &str| p[k].as_f64().expect("pulse");
            assert!(synth.pulse(&Pulse { side, seconds: f("seconds"), hz: f("hz"), amp: f("amp") }));
        }
        for _ in 0..s.get("render").and_then(Value::as_u64).unwrap_or(0) * 128 {
            let (a, b) = synth.next_frame();
            l.push(a);
            r.push(b);
        }
    }
    assert_eq!(l.len(), want_l.len());
    let mut worst: f64 = 0.0;
    for i in 0..l.len() {
        worst = worst.max((l[i] - want_l[i]).abs()).max((r[i] - want_r[i]).abs());
        assert!((l[i] - want_l[i]).abs() < 1e-9 && (r[i] - want_r[i]).abs() < 1e-9, "sample {i}: {} / {} vs {} / {}", l[i], r[i], want_l[i], want_r[i]);
    }
    let loud = want_l.iter().chain(&want_r).filter(|v| v.abs() > 0.05).count();
    assert!(loud > 1000, "the script must actually play: {loud}");
    eprintln!("haptics: {} stereo samples match the worklet, worst difference {worst:e}", l.len());
}
