//! The V4 g-g-v tables ([`lc_ai::ggv_tables_v4`]) are what the cars do on V4, measured as `scripts/ai/measure-ggv.ts`
//! measures V3's: on level ground with no wind, each car registered under its id (its V4 calibration on), at each
//! speed of its table:
//! - cornering: a slow steer ramp (none to full lock over 10 s) holding the speed, the best 1 s mean of the
//!   acceleration across the car, until the car slides (slip angle past 0.2 rad) or loses 30 % of its speed;
//! - braking: full pedal with the AI driver's own ABS, the mean deceleration from 0.15 s to 0.5 s;
//! - traction: full throttle with the AI driver's own TC, the mean acceleration from 0.15 s to 0.65 s.
//!
//! The AMG GT3 is measured again every run and must give its table to the printed precision. With the fleet exported
//! (`$LC_SIM_ORACLE_DIR/fleet`, else `target/lc-sim-oracle/fleet`) every fleet car must have a table measured on the
//! car it is now: its key ([`measured_on`]) changes with its config, V4 calibration, compound, curing and V4's
//! revision. `-- --ignored --nocapture print` measures them all and prints the tables and keys for `ggv_tables_v4.rs`.

use std::path::PathBuf;

use lc_ai::ggv_tables_v4::{ggv_table_v4, ggv_table_v4_key, measured_on};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::vehicle::VehicleInputs;

const DT: f64 = 0.002;
const G: f64 = 9.80665;
const CODE: u32 = 60;
/// The AI driver's ABS and TC thresholds (`driver.rs`).
const ABS_LOCK: f64 = 1.05;
const TC_SPIN: f64 = 0.12;

fn fleet_dir() -> PathBuf {
    std::env::var_os("LC_SIM_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into).join("fleet")
}

/// The fleet's car ids and configs; `None` (skip) when not exported, unless `LC_SIM_REQUIRE_FLEET` is set.
fn fleet() -> Option<Vec<(String, String)>> {
    let dir = fleet_dir();
    if !dir.is_dir() {
        assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", dir.display());
        println!("SKIP  fleet: not exported here");
        return None;
    }
    let mut cars: Vec<(String, String)> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .map(|p| (p.file_stem().unwrap().to_string_lossy().into_owned(), std::fs::read_to_string(&p).unwrap()))
        .collect();
    cars.sort();
    Some(cars)
}

fn speeds_of(id: &str) -> Vec<f64> {
    match id {
        "liana" => vec![10.0, 15.0, 20.0, 25.0, 30.0, 35.0, 40.0, 45.0, 50.0],
        "ka100" => vec![5.0, 8.0, 11.0, 14.0, 17.0, 20.0, 23.0, 26.0],
        "cat04" => vec![6.0, 9.0, 12.0, 15.0, 18.0, 21.0, 24.0, 27.0, 30.0],
        _ => vec![15.0, 25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 85.0],
    }
}

/// The car alone on flat ground at `v`, settled 1 s at that speed.
fn settled(id: &str, json: &str, v: f64) -> (SimWorld, Hold) {
    settled_for(id, json, v, 500)
}

fn settled_for(id: &str, json: &str, v: f64, steps: usize) -> (SimWorld, Hold) {
    let mut w = SimWorld::on_flat_ground();
    w.register_car_config_json(CODE, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).unwrap();
    w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, v).unwrap();
    w.start_race(1, 1);
    let mut hold = Hold { v, i: 0.3 };
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    for _ in 0..steps {
        (inp[0].throttle, inp[0].brake) = hold.pedals(w.cars()[0].vehicle.speed_ms());
        w.step_500hz(&inp);
    }
    (w, hold)
}

/// Holds a speed on the pedals (a PI on the speed error).
struct Hold {
    v: f64,
    i: f64,
}

impl Hold {
    fn pedals(&mut self, speed: f64) -> (f64, f64) {
        let e = self.v - speed;
        self.i = (self.i + 0.4 * e * DT).clamp(-0.5, 1.0);
        let u = 0.15 * e + self.i + 0.2;
        if u >= 0.0 { (u.min(1.0), 0.0) } else { (0.0, (-u).min(1.0)) }
    }
}

#[allow(clippy::cast_precision_loss)]
fn lateral_g(id: &str, json: &str, v: f64) -> f64 {
    let (mut w, mut hold) = settled(id, json, v);
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let n = 5000;
    let mut ay = Vec::with_capacity(n);
    let mut prev = (w.cars()[0].vehicle.velocity.x, w.cars()[0].vehicle.velocity.z);
    for k in 0..n {
        (inp[0].throttle, inp[0].brake) = hold.pedals(w.cars()[0].vehicle.speed_ms());
        // To the left, full lock at the end
        inp[0].steer = -(k as f64 / n as f64);
        w.step_500hz(&inp);
        let c = &w.cars()[0].vehicle;
        let q = c.quaternion;
        // The body's left and forward axes on the ground
        let (lx, lz) = (1.0 - 2.0 * (q.y * q.y + q.z * q.z), 2.0 * (q.x * q.z - q.w * q.y));
        let (fx, fz) = (2.0 * (q.x * q.z + q.w * q.y), 1.0 - 2.0 * (q.x * q.x + q.y * q.y));
        let (vx, vz) = (c.velocity.x, c.velocity.z);
        ay.push((((vx - prev.0) * lx + (vz - prev.1) * lz) / DT).abs());
        prev = (vx, vz);
        let beta = det64::atan2(vx * lx + vz * lz, (vx * fx + vz * fz).max(1.0));
        if c.speed_ms() < 0.7 * v || beta.abs() > 0.2 {
            break;
        }
    }
    let win = 500;
    let mut best = 0.0f64;
    let mut sum: f64 = ay.iter().take(win).sum();
    for i in win..ay.len() {
        best = best.max(sum / win as f64);
        sum += ay[i] - ay[i - win];
    }
    best / G
}

/// The mean acceleration (m/s², − braking) over the window after 0.15 s of full brake (with the AI's ABS) or full
/// throttle (with its TC).
fn straight_g(id: &str, json: &str, v: f64, brake: bool) -> f64 {
    let (mut w, _) = settled(id, json, v);
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let window = if brake { 0.35 } else { 0.5 };
    let (start, steps) = (75, 75 + if brake { 175 } else { 250 });
    let (mut abs, mut tc) = ([1.0f64; 4], 1.0f64);
    let mut v0 = 0.0;
    for k in 0..steps {
        let c = &w.cars()[0].vehicle;
        let speed = c.speed_ms();
        if k == start {
            v0 = speed;
        }
        for (a, wi) in abs.iter_mut().zip(c.wheels.iter()) {
            let lock = if speed > 3.0 { (-wi.slip_ratio).max(0.0) / wi.peak_brake_slip_ratio.max(0.02) } else { 0.0 };
            *a = if lock > ABS_LOCK { (*a - 25.0 * DT).max(0.25) } else { (*a + 8.0 * DT).min(1.0) };
        }
        let [dl, dr] = c.driven_wheels;
        let spin = if speed > 3.0 { c.wheels[dl].slip_ratio.max(c.wheels[dr].slip_ratio) } else { 0.0 };
        tc = if spin > TC_SPIN { (tc - 12.0 * DT).max(0.2) } else { (tc + 4.0 * DT).min(1.0) };
        inp[0] = VehicleInputs::default();
        if brake {
            inp[0].brake = 1.0;
            inp[0].brake_wheel_scale = Some(abs);
        } else {
            inp[0].throttle = tc;
        }
        w.step_500hz(&inp);
    }
    (w.cars()[0].vehicle.speed_ms() - v0) / window / G
}

struct Measured {
    speeds: Vec<f64>,
    lat: Vec<f64>,
    brake: Vec<f64>,
    accel: Vec<f64>,
}

fn measure(id: &str, json: &str) -> Measured {
    let speeds = speeds_of(id);
    let lat = speeds.iter().map(|&v| lateral_g(id, json, v)).collect();
    let brake = speeds.iter().map(|&v| -straight_g(id, json, v, true)).collect();
    let accel = speeds.iter().map(|&v| straight_g(id, json, v, false)).collect();
    Measured { speeds, lat, brake, accel }
}

fn assert_table(id: &str, m: &Measured) {
    let t = ggv_table_v4(id).unwrap_or_else(|| panic!("{id} has no V4 g-g-v table"));
    assert_eq!(t.speeds_ms, &m.speeds[..], "{id}: speeds");
    for (what, table, got) in [("lat", t.lat_g, &m.lat), ("brake", t.brake_g, &m.brake), ("accel", t.accel_g, &m.accel)] {
        for (k, (a, b)) in table.iter().zip(got.iter()).enumerate() {
            // The table holds three decimals
            assert!((a - b).abs() <= 0.000_501, "{id} {what}[{k}] at {} m/s: table {a}, measured {b:.4}: re-measure (see this file's doc)", m.speeds[k]);
        }
    }
}

#[test]
fn the_amg_gt3_corners_brakes_and_drives_as_its_v4_table_says() {
    let Some(cars) = fleet() else { return };
    let (id, json) = cars.iter().find(|c| c.0 == "amg-gt3").expect("the fleet has the AMG GT3");
    assert_table(id, &measure(id, json));
}

#[test]
fn every_fleet_car_has_a_v4_table_on_its_own_speeds() {
    let Some(cars) = fleet() else { return };
    for (id, _) in &cars {
        let t = ggv_table_v4(id).unwrap_or_else(|| panic!("{id} has no V4 g-g-v table"));
        assert_eq!(t.speeds_ms, &speeds_of(id)[..], "{id}");
        assert!(t.lat_g.iter().chain(t.brake_g).all(|g| *g > 0.3 && *g < 6.0), "{id}: {t:?}");
    }
}

/// The key of the car `id` is now.
fn key_of(id: &str, json: &str) -> String {
    let (w, _) = settled_for(id, json, 20.0, 0);
    measured_on(&w.cars()[0].vehicle, id)
}

#[test]
fn every_fleet_cars_v4_table_was_measured_on_the_car_it_is_now() {
    let Some(cars) = fleet() else { return };
    let stale: Vec<String> = cars.iter().filter_map(|(id, json)| {
        let key = key_of(id, json);
        (ggv_table_v4_key(id) != Some(key.as_str())).then(|| format!("{id} (now {key}, table {:?})", ggv_table_v4_key(id)))
    }).collect();
    assert!(stale.is_empty(), "V4 g-g-v tables measured on another car: {stale:?}; re-measure (see this file's doc)");
}

/// Measures the whole fleet and prints `ggv_tables_v4.rs`'s numbers; fails where a car's table is not what it measures.
#[test]
#[ignore = "measures every fleet car: minutes in a debug build"]
fn print() {
    let Some(cars) = fleet() else { return };
    let mut stale = Vec::new();
    for (id, json) in &cars {
        let m = measure(id, json);
        println!("{id} key: {}", key_of(id, json));
        let f = |x: &[f64]| x.iter().map(|g| format!("{g:.3}")).collect::<Vec<_>>().join(", ");
        println!("{id}\n  speeds_ms: [{}]\n  lat_g: [{}]\n  brake_g: [{}]\n  accel_g: [{}]", f(&m.speeds), f(&m.lat), f(&m.brake), f(&m.accel));
        if ggv_table_v4_key(id) != Some(key_of(id, json).as_str()) || std::panic::catch_unwind(|| assert_table(id, &m)).is_err() {
            stale.push(id.clone());
        }
    }
    assert!(stale.is_empty(), "tables to re-measure: {stale:?}");
}
