//! The Rust wheel tables against the game's TypeScript: `tests/ts/dump-devices.mjs` loads `wheel-devices.ts` and
//! `wheel-support.ts` in Node and prints them as JSON; `lc_input::devices::ts_tables_json` must equal it.
//!
//! Skipped when Node is not installed, unless `LC_INPUT_REQUIRE_NODE=1` (CI sets it).

use std::path::Path;
use std::process::Command;

use serde_json::Value;

#[test]
fn rust_tables_match_the_typescript() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/ts/dump-devices.mjs");
    let out = match Command::new("node").arg(&script).arg(&root).output() {
        Ok(out) => out,
        Err(e) => {
            assert!(std::env::var_os("LC_INPUT_REQUIRE_NODE").is_none(), "node is required: {e}");
            eprintln!("skipped: node not found ({e})");
            return;
        }
    };
    assert!(out.status.success(), "dump-devices.mjs failed: {}", String::from_utf8_lossy(&out.stderr));
    let ts: Value = serde_json::from_slice(&out.stdout).expect("dump-devices.mjs printed JSON");
    let rust = lc_input::devices::ts_tables_json();

    let ts_rows = ts["knownDevices"].as_array().expect("knownDevices");
    let rust_rows = rust["knownDevices"].as_array().expect("knownDevices");
    for (i, (r, t)) in rust_rows.iter().zip(ts_rows).enumerate() {
        assert_eq!(r, t, "KNOWN_DEVICES row {i} differs");
    }
    assert_eq!(rust_rows.len(), ts_rows.len(), "KNOWN_DEVICES row count");
    for key in ts.as_object().expect("object").keys() {
        assert_eq!(rust[key], ts[key], "{key} differs");
    }
    assert_eq!(rust.as_object().map(|o| o.len()), ts.as_object().map(|o| o.len()), "table count");
    eprintln!("devices: {} KNOWN_DEVICES rows and {} force-feedback lists match the TypeScript", rust_rows.len(), ts.as_object().map_or(0, |o| o.len() - 1));
}
