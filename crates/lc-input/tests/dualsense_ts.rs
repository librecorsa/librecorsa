//! The Rust DualSense reports against the game's TypeScript: `tests/ts/dump-dualsense.mjs` builds 300 output reports,
//! 100 slope-feedback zone sets and 40 Bluetooth haptics reports with `dualsense-protocol.ts` and prints them with
//! their inputs; each must come out of `lc_input::dualsense` byte for byte.
//!
//! Skipped when Node is not installed, unless `LC_INPUT_REQUIRE_NODE=1`.

use std::path::Path;
use std::process::Command;

use lc_input::dualsense::{
    CommonBlockOptions, DualSenseOutput, LedBrightness, MicLed, Transport, TriggerEffect, build_bt_haptics_report,
    build_common_block, build_output_report, slope_zones,
};
use serde_json::Value;

fn f(v: &Value) -> f64 {
    v.as_f64().expect("number")
}

fn effect(v: &Value) -> Option<TriggerEffect> {
    if v.is_null() {
        return None;
    }
    Some(match v["mode"].as_str().expect("mode") {
        "off" => TriggerEffect::Off,
        "feedback" => TriggerEffect::Feedback { position: f(&v["position"]), strength: f(&v["strength"]) },
        "zones" => {
            let z = v["strengths"].as_array().expect("strengths");
            TriggerEffect::Zones(std::array::from_fn(|i| z.get(i).map_or(0.0, f)))
        }
        "vibration" => TriggerEffect::Vibration {
            position: f(&v["position"]),
            amplitude: f(&v["amplitude"]),
            frequency_hz: f(&v["frequencyHz"]),
        },
        m => panic!("mode {m}"),
    })
}

fn output(v: &Value) -> DualSenseOutput {
    DualSenseOutput {
        rumble: (!v["rumble"].is_null()).then(|| (f(&v["rumble"]["low"]), f(&v["rumble"]["high"]))),
        right_trigger: effect(&v["rightTrigger"]),
        left_trigger: effect(&v["leftTrigger"]),
        lightbar: v["lightbar"].as_array().map(|a| [f(&a[0]), f(&a[1]), f(&a[2])]),
        player_leds: v["playerLeds"].as_i64(),
        led_brightness: v["ledBrightness"].as_str().map(|s| match s {
            "high" => LedBrightness::High,
            "medium" => LedBrightness::Medium,
            _ => LedBrightness::Low,
        }),
        mic_led: v["micLed"].as_str().map(|s| match s {
            "off" => MicLed::Off,
            "on" => MicLed::On,
            _ => MicLed::Pulse,
        }),
    }
}

fn bytes(v: &Value) -> Vec<u8> {
    v.as_array().expect("bytes").iter().map(|b| u8::try_from(b.as_u64().expect("byte")).expect("byte")).collect()
}

fn length(v: &Value) -> Option<usize> {
    v.as_u64().map(|n| usize::try_from(n).expect("length"))
}

#[test]
fn reports_match_the_typescript() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/ts/dump-dualsense.mjs");
    let out = match Command::new("node").arg(&script).arg(&root).output() {
        Ok(out) => out,
        Err(e) => {
            assert!(std::env::var_os("LC_INPUT_REQUIRE_NODE").is_none(), "node is required: {e}");
            eprintln!("skipped: node not found ({e})");
            return;
        }
    };
    assert!(out.status.success(), "dump-dualsense.mjs failed: {}", String::from_utf8_lossy(&out.stderr));
    let ts: Value = serde_json::from_slice(&out.stdout).expect("JSON");

    let reports = ts["reports"].as_array().expect("reports");
    for (i, c) in reports.iter().enumerate() {
        let opts = CommonBlockOptions {
            vibration_v2: c["options"]["vibrationV2"].as_bool().unwrap_or(false),
            lightbar_setup: c["options"]["lightbarSetup"].as_bool().unwrap_or(false),
            bt_haptics_init: c["options"]["btHapticsInit"].as_bool().unwrap_or(false),
        };
        let transport = if c["transport"] == "usb" { Transport::Usb } else { Transport::Bluetooth };
        let seq = u8::try_from(c["seq"].as_u64().expect("seq")).expect("seq");
        let common = build_common_block(&output(&c["output"]), &opts);
        let r = build_output_report(&common, transport, seq, length(&c["length"]));
        assert_eq!(u64::from(r.report_id), c["reportId"].as_u64().expect("id"), "report {i}");
        assert_eq!(r.data, bytes(&c["data"]), "report {i}: {c}");
    }

    let slopes = ts["slopes"].as_array().expect("slopes");
    for (i, c) in slopes.iter().enumerate() {
        let a = c["args"].as_array().expect("args");
        let z = slope_zones(f(&a[0]), f(&a[1]), f(&a[2]), f(&a[3]));
        let want: Vec<f64> = c["zones"].as_array().expect("zones").iter().map(f).collect();
        assert_eq!(z.to_vec(), want, "slope {i}: {c}");
    }

    let haptics = ts["haptics"].as_array().expect("haptics");
    for (i, c) in haptics.iter().enumerate() {
        // The TypeScript masks the sequence (& 0x0f, & 0xff): pass it as the byte the report holds
        let seq = u8::try_from(c["seq"].as_u64().expect("seq") & 0xff).expect("seq");
        let r = build_bt_haptics_report(seq, &bytes(&c["samples"]), length(&c["length"]));
        assert_eq!(r.data, bytes(&c["data"]), "haptics {i}");
    }
    eprintln!(
        "dualsense: {} output reports, {} slope zone sets and {} haptics reports match the TypeScript byte for byte",
        reports.len(),
        slopes.len(),
        haptics.len()
    );
}
