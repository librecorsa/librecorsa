//! Readers for the `tests/oracle/gen_sim.mts` vectors.

#![allow(dead_code)]

pub mod check;

use lc_sim::config::CarPhysicsConfig;
use serde_json::Value;

pub fn oracle(name: &str) -> String {
    std::fs::read_to_string(format!("{}/tests/oracle/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap_or_else(|e| panic!("{name}: {e}"))
}

pub fn hex_f64(h: &str) -> f64 {
    f64::from_bits(u64::from_str_radix(h, 16).unwrap_or_else(|_| panic!("bad hex {h}")))
}

pub fn hex_bytes(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

/// A number of the JSON, the three non-finite strings included.
pub fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => match s.as_str() {
            "Infinity" => Some(f64::INFINITY),
            "-Infinity" => Some(f64::NEG_INFINITY),
            "NaN" => Some(f64::NAN),
            _ => None,
        },
        _ => None,
    }
}

/// Every number, objects in key order (serde_json's map is sorted), arrays in order.
pub fn numbers_sorted(v: &Value, out: &mut Vec<f64>) {
    if let Some(x) = num(v) {
        out.push(x);
        return;
    }
    match v {
        Value::Array(a) => a.iter().for_each(|x| numbers_sorted(x, out)),
        Value::Object(m) => m.values().for_each(|x| numbers_sorted(x, out)),
        _ => {}
    }
}

/// `a` and `b` hold the same keys, strings and booleans, and the same numbers to the bit. Returns the leaves compared.
pub fn same_json(a: &Value, b: &Value, at: &str) -> usize {
    if let (Some(x), Some(y)) = (num(a), num(b)) {
        assert_eq!(x.to_bits(), y.to_bits(), "{at}: {x:e} vs {y:e}");
        return 1;
    }
    match (a, b) {
        (Value::Object(x), Value::Object(y)) => {
            let kx: Vec<&String> = x.keys().collect();
            let ky: Vec<&String> = y.keys().collect();
            assert_eq!(kx, ky, "{at}: keys");
            x.iter().map(|(k, v)| same_json(v, &y[k], &format!("{at}/{k}"))).sum()
        }
        (Value::Array(x), Value::Array(y)) => {
            assert_eq!(x.len(), y.len(), "{at}: length");
            x.iter().zip(y).enumerate().map(|(i, (p, q))| same_json(p, q, &format!("{at}/{i}"))).sum()
        }
        _ => {
            assert_eq!(a, b, "{at}");
            1
        }
    }
}

/// The JSON as read (`float_roundtrip`) and the typed config as written: the same document.
pub fn round_trips(json: &str, name: &str) -> (CarPhysicsConfig, usize) {
    let cfg = CarPhysicsConfig::from_json_str(json).unwrap_or_else(|e| panic!("{name}: {e}"));
    let typed = cfg.to_json_value().unwrap();
    let raw: Value = serde_json::from_str(json).unwrap();
    let leaves = same_json(&raw, &typed, name);
    (cfg, leaves)
}
