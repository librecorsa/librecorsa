//! The classic Logitech commands against the game's WebHID driver: `tests/ts/dump-lg4ff.mjs` drives
//! `webhid-ffb.ts` through a fake G29 (set-up for several rotations, teardown, one force per session) and the Rust
//! builders must give the same bytes.
//!
//! Skipped when Node is not installed, unless `LC_INPUT_REQUIRE_NODE=1`.

use std::path::Path;
use std::process::Command;

use lc_input::backend::lg4ff::{Command as Lg, autocenter, constant_force, leds, level_for_force, range};
use serde_json::Value;

fn bytes(v: &Value) -> Vec<Vec<u8>> {
    v.as_array()
        .expect("sends")
        .iter()
        .map(|s| {
            assert_eq!(s[0].as_u64(), Some(0), "report id");
            s[1].as_array().expect("data").iter().map(|b| u8::try_from(b.as_u64().expect("byte")).expect("byte")).collect()
        })
        .collect()
}

fn vecs(cmds: &[Lg]) -> Vec<Vec<u8>> {
    cmds.iter().map(|c| c.to_vec()).collect()
}

/// The range the driver applies: rounded, 40..900 or none.
fn applied(deg: Option<f64>) -> Option<u16> {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    deg.map(|d| (d + 0.5).floor() as i64).filter(|d| (40..=900).contains(d)).map(|d| d as u16)
}

#[test]
fn lg4ff_commands_match_the_typescript() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/ts/dump-lg4ff.mjs");
    let out = match Command::new("node").args(["--experimental-transform-types", "--no-warnings"]).arg(&script).arg(&root).output() {
        Ok(out) => out,
        Err(e) => {
            assert!(std::env::var_os("LC_INPUT_REQUIRE_NODE").is_none(), "node is required: {e}");
            eprintln!("skipped: node not found ({e})");
            return;
        }
    };
    assert!(out.status.success(), "dump-lg4ff.mjs failed: {}", String::from_utf8_lossy(&out.stderr));
    let dump: Value = serde_json::from_slice(&out.stdout).expect("JSON");

    let mut n = 0;
    for s in dump["setups"].as_array().expect("setups") {
        let r = applied(s["rotationDeg"].as_f64());
        let mut want = vecs(&autocenter(0));
        want.extend(r.map(|d| range(d).to_vec()));
        assert_eq!(bytes(&s["setup"]), want, "set-up for {}", s["rotationDeg"]);
        let mut rel = vec![constant_force(0x80).to_vec(), leds(0).to_vec()];
        rel.extend(r.map(|_| range(900).to_vec()));
        rel.extend(vecs(&autocenter(0xffff)));
        assert_eq!(bytes(&s["teardown"]), rel, "teardown for {}", s["rotationDeg"]);
        n += want.len() + rel.len();
    }
    for c in dump["forces"].as_array().expect("forces") {
        let f = c["force"].as_f64().unwrap_or(f64::NAN);
        let sent = bytes(&c["sent"]);
        let level = level_for_force(f);
        // A fresh session has sent nothing yet, so even no force goes out
        let want = vec![constant_force(level).to_vec()];
        assert_eq!(sent, want, "force {f}");
        n += sent.len();
    }
    eprintln!("lg4ff: {n} commands match");
    assert!(n > 150);
}
