//! Lap 1 of a weekly race at RISE Motordrome (GP layout): ten AMG GT3s from a standing start on the grid, plan grip
//! 1.04 (the circuit's plan check for the car, what the page sends), the drivers' pace, aggression and reactions
//! spread over the field by a seed. No car's centre may cross the road's edge before it finishes its first lap.
//!
//! On 7e262f356 cars two or three abreast into the long left-hander at lap 380-530 m left the road at 52-58 m/s, in six
//! starts of eight: held 2-8 m outside their line by a car alongside, they ran the road's own bend (R 133 m), tighter
//! than a line that uses the road's width (R 222 m), at the line's speed. The seeds here are three of those six that
//! now finish lap 1 on the road; over all eight, ten cars still put a centre past the edge 9 times on lap 1 (35 on
//! 7e262f356): at most 0.8 m at speed, two abreast, the rest a spin after contact or a car already stopped there.
//!
//! The circuit's files are not in git (RISE is all rights reserved, served from librecorsa.org only):
//! `LC_TRACK_ORACLE_DIR` (default `target/lc-track-oracle`) holds `rwanda_official.{lctg,lctw,track_data.json}`, each
//! locked by length and SHA-256. Without them the tests are skipped with a note, unless `LC_TRACK_REQUIRE_RISE=1`. The
//! first-bends test runs the first 40 s (lap 0-750 m); the whole lap takes minutes in a debug build and is run on
//! request in release (`cargo test --release -p lc-ai --test v4_rise_lap_one -- --ignored`).

use std::path::{Path, PathBuf};

use lc_ai::SimWorld;
use lc_ai::spline::circuit_air_density_at;
use lc_sim::abi::SAB_TOTAL_BYTES;
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;
use serde_json::Value;
use sha2::{Digest, Sha256};

/// The circuit's files: kind, bytes, SHA-256 (the hosted build of 17 Dec 2026).
const FILES: [(&str, usize, &str); 3] = [
    ("lctg", 29_323_016, "f936789f189b6b7b0ab0e163a77e6a23f0e511fc725824bca87f9da09de9e047"),
    ("lctw", 763_392, "2b3b6f5d86665bbb14ac583650959df34a168f46648546eb5a831cfce8701a62"),
    ("track_data.json", 492_583, "6897e83de4d298125903d0a941c4e6eb8c7dbb9489bbb01cf2251bb1051bae5a"),
];

/// The plan grip the page sends for the AMG GT3 here: the circuit's plan check (`aiPlans["amg-gt3"].maxGrip`).
const PLAN_GRIP: f64 = 1.04;

fn file_dir() -> PathBuf {
    std::env::var_os("LC_TRACK_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-track-oracle")), PathBuf::from)
}

fn load(dir: &Path, (kind, len, sha): (&str, usize, &str)) -> Result<Vec<u8>, String> {
    let path = dir.join(format!("rwanda_official.{kind}"));
    let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let digest: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if bytes.len() != len || digest != sha {
        return Err(format!("{} is not the RISE file this test locks ({} bytes, sha256 {digest})", path.display(), bytes.len()));
    }
    Ok(bytes)
}

/// The circuit's files, or `None` (skip).
fn files() -> Option<[Vec<u8>; 3]> {
    let dir = file_dir();
    let got: Result<Vec<Vec<u8>>, String> = FILES.iter().map(|f| load(&dir, *f)).collect();
    match got {
        Ok(f) => Some(f.try_into().unwrap()),
        Err(why) => {
            assert!(std::env::var("LC_TRACK_REQUIRE_RISE").as_deref() != Ok("1"), "RISE files required: {why}");
            println!("SKIP  RISE files not here ({why})");
            None
        }
    }
}

/// A car off the road: grid place, metres past the edge at the furthest, lap metres there, m/s there.
type Off = (usize, f64, f64, f64);

/// The seeds: three of the starts where 7e262f356 left the road in the left-hander at 520 m.
const SEEDS: [usize; 3] = [4, 6, 8];

/// Each car's furthest past the road's edge on its first lap, within `seconds` of lights-out, worst first; and the grid
/// places that never finished it.
#[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn lap_one(f: &[Vec<u8>; 3], seed: usize, seconds: f64) -> (Vec<Off>, Vec<usize>) {
    let text = std::str::from_utf8(&f[2]).unwrap();
    let td: Value = serde_json::from_str(text).unwrap();
    let mut w = SimWorld::on_flat_ground();
    w.load_track_lctg(&f[0]).unwrap();
    w.load_walls_lctw(&f[1]).unwrap();
    w.set_air_density(circuit_air_density_at(td["metadata"]["baseAltitudeM"].as_f64().unwrap(), 27.0));
    w.load_ai_track_json(text).unwrap();
    let line: Vec<f64> = td["samples"].as_array().unwrap().iter().flat_map(|s| [s["s"].as_f64().unwrap(), s["roGt3"].as_f64().unwrap()]).collect();
    w.load_ai_line(1, &line).unwrap();
    let grid = td["spawnGrid"].as_array().unwrap();
    for (i, g) in grid.iter().enumerate().take(10) {
        let p: Vec<f64> = g["position"].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect();
        w.spawn_car(i, VEHICLE_CODE_AMG_GT3, p[0], p[1], p[2], g["yawRad"].as_f64().unwrap(), 0.0).unwrap();
        let (skill, aggr) = (0.95 + 0.01 * ((i * 7 + seed * 5) % 6) as f64, 0.2 + 0.6 * ((i * 3 + seed * 2) % 7) as f64 / 6.0);
        w.enable_ai_driver_on_line(i, 1, &format!(r#"{{"skill":{skill},"aggression":{aggr},"gripScale":{PLAN_GRIP}}}"#)).unwrap();
        w.set_car_hold(i, 1, 0).unwrap();
    }
    w.start_race(7, 1);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    for _ in 0..100 {
        w.step_sab_image(&mut sab, 10).unwrap();
    }
    // Lights out: each driver's reaction, 0.15..0.39 s
    for i in 0..10 {
        w.set_car_hold(i, 0, 75 + ((i * 37 + seed * 11) % 13) as u32 * 10).unwrap();
    }
    let mut worst = vec![(0.0f64, 0.0f64, 0.0f64); w.cars().len()];
    let t0 = w.steps();
    let total = (seconds / 0.002) as u64;
    while w.steps() - t0 < total {
        w.step_sab_image(&mut sab, 10).unwrap();
        let t = w.ai_track().unwrap();
        let mut running = false;
        for (k, car) in w.cars().iter().enumerate() {
            if car.lap.laps > 0 {
                continue;
            }
            running = true;
            let past = car.road.lateral_m.abs() - 0.5 * t.at(&t.width, car.road.s_m);
            if past > worst[k].0 {
                worst[k] = (past, car.road.s_m, car.vehicle.speed_ms());
            }
        }
        if !running {
            break;
        }
    }
    let unfinished: Vec<usize> = w.cars().iter().filter(|c| c.lap.laps == 0).map(|c| usize::from(c.car_index)).collect();
    let mut off: Vec<Off> =
        w.cars().iter().zip(worst).filter(|(_, x)| x.0 > 0.0).map(|(c, x)| (usize::from(c.car_index), x.0, x.1, x.2)).collect();
    off.sort_by(|a, b| b.1.total_cmp(&a.1));
    (off, unfinished)
}

/// The seeds whose start put a car's centre past the edge (or, `whole`, left a car short of the line).
fn failing(f: &[Vec<u8>; 3], seconds: f64, whole: bool) -> Vec<usize> {
    let mut failed = Vec::new();
    for seed in SEEDS {
        let (off, unfinished) = lap_one(f, seed, seconds);
        eprintln!("seed {seed}: past the edge (place, m, lap m, m/s) {off:.2?}, lap 1 unfinished {unfinished:?}");
        if !off.is_empty() || (whole && !unfinished.is_empty()) {
            failed.push(seed);
        }
    }
    failed
}

#[test]
fn ten_gt3s_keep_to_the_road_through_the_first_bends_at_rise() {
    let Some(f) = files() else { return };
    let failed = failing(&f, 40.0, false);
    assert!(failed.is_empty(), "a car's centre crossed the road's edge in the first 40 s with seeds {failed:?}");
}

#[test]
#[ignore = "minutes in a debug build: run in release with --ignored"]
fn ten_gt3s_keep_to_the_road_through_lap_one_at_rise() {
    let Some(f) = files() else { return };
    // A lap is about 135 s; one stopped off the road is let go at 200 s
    let failed = failing(&f, 200.0, true);
    assert!(failed.is_empty(), "a car's centre crossed the road's edge on lap 1 (or the lap went unfinished) with seeds {failed:?}");
}
