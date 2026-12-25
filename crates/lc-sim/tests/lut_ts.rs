//! `Lut` against the TS `Lut` (`tests/oracle/lut_ts.txt`): every table of the
//! two presets, read from the typed config by JSON pointer, and synthetic
//! tables (one point, unsorted, tied and signed-zero x, NaN and infinite y,
//! infinite x, extreme slopes), at their knots, a ulp either side, between
//! them, outside them and at ±0, ±∞ and NaN: `evaluate`, `minX`, `maxX` and
//! `maxY` to the bit.

mod common;

use common::{hex_f64, oracle};
use lc_sim::config::CarPhysicsConfig;
use lc_sim::lut::{Lut, LutError};
use serde_json::Value;

fn pairs(s: &str) -> Vec<[f64; 2]> {
    s.split(' ').map(|p| {
        let (x, y) = p.split_once(':').unwrap();
        [hex_f64(x), hex_f64(y)]
    }).collect()
}

fn same(what: &str, got: f64, want: f64) {
    assert_eq!(got.to_bits(), want.to_bits(), "{what}: Rust {got:e}, TS {want:e}");
}

/// `<minX> <maxX> <maxY>` then the `e` line's `x:y` answers. Returns the answers checked.
fn check(ctx: &str, lut: &Lut, head: &[&str], evals: &str) -> usize {
    same(&format!("{ctx} minX"), lut.min_x(), hex_f64(head[0]));
    same(&format!("{ctx} maxX"), lut.max_x(), hex_f64(head[1]));
    same(&format!("{ctx} maxY"), lut.max_y(), hex_f64(head[2]));
    let e = evals.strip_prefix("e ").unwrap_or_else(|| panic!("{ctx}: no e line"));
    let answers = pairs(e);
    for [x, y] in &answers {
        same(&format!("{ctx} evaluate({x:e})"), lut.evaluate(*x), *y);
    }
    answers.len()
}

/// The `[x, y]` points at a pointer of a typed config's JSON.
fn table(v: &Value, ptr: &str) -> Vec<[f64; 2]> {
    v.pointer(ptr).and_then(Value::as_array).unwrap_or_else(|| panic!("no table at {ptr}")).iter().map(|p| {
        let p = p.as_array().unwrap();
        [p[0].as_f64().unwrap(), p[1].as_f64().unwrap()]
    }).collect()
}

#[test]
fn luts_answer_as_the_ts() {
    let text = oracle("lut_ts.txt");
    let presets = [
        ("amg_gt3", CarPhysicsConfig::amg_gt3().to_json_value().unwrap()),
        ("lc26_tuned", CarPhysicsConfig::lc26_tuned().to_json_value().unwrap()),
    ];
    let mut lines = text.lines().filter(|l| !l.starts_with('#'));
    let (mut tables, mut distinct, mut synth, mut answers) = (0, 0, 0, 0);
    while let Some(l) = lines.next() {
        let f: Vec<&str> = l.split(' ').collect();
        match f[0] {
            "L" => {
                let v = &presets.iter().find(|(n, _)| *n == f[1]).unwrap().1;
                let pts = table(v, f[2]);
                let lut = Lut::new(&pts).unwrap();
                let ctx = format!("{}{}", f[1], f[2]);
                if f[3] == "=" {
                    same(&format!("{ctx} maxY"), lut.max_y(), hex_f64(f[4]));
                } else {
                    answers += check(&ctx, &lut, &f[3..6], lines.next().unwrap());
                    distinct += 1;
                }
                tables += 1;
            }
            "S" => {
                let pts = pairs(l.split_once(' ').unwrap().1.split_once(' ').unwrap().1);
                let r: Vec<&str> = lines.next().unwrap().split(' ').collect();
                assert_eq!(r[0], "r");
                let lut = Lut::new(&pts).unwrap();
                answers += check(&format!("synthetic {}", f[1]), &lut, &r[1..4], lines.next().unwrap());
                synth += 1;
            }
            "empty_throws" => {
                let msg: String = serde_json::from_str(l.split_once(' ').unwrap().1).unwrap();
                assert_eq!(Lut::new(&[]).unwrap_err().to_string(), msg);
            }
            _ => panic!("line {l}"),
        }
    }
    println!("{tables} preset tables ({distinct} distinct), {synth} synthetic: {answers} answers and every minX/maxX/maxY to the bit");
    assert!(tables >= 150 && distinct >= 100 && synth >= 18);
}

#[test]
fn nan_x_is_refused_where_the_ts_sorts_it_somewhere() {
    assert_eq!(Lut::new(&[[1.0, 0.0], [f64::NAN, 1.0]]), Err(LutError::NanX { index: 1 }));
}

#[test]
fn typed_curves_are_the_tables() {
    let c = CarPhysicsConfig::lc26_tuned();
    let lut = Lut::new(&c.engine.power_curve).unwrap();
    assert_eq!(lut.len(), c.engine.power_curve.len());
    assert_eq!(lut.evaluate(lut.min_x() - 1.0).to_bits(), lut.ys()[0].to_bits());
    // −0 at the coast curve's first point is held below it
    let coast = Lut::new(&c.engine.coast_curve).unwrap();
    assert!(coast.evaluate(-5.0).is_sign_negative() && coast.evaluate(-5.0) == 0.0);
}
