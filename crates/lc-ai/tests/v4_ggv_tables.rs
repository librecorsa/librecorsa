//! The V4 g-g-v tables ([`lc_ai::ggv_tables_v4`]) are what the cars do on V4, measured as `scripts/ai/measure-ggv.ts`
//! measures V3's: on level ground with no wind, each car registered under its id (its V4 calibration on), at each
//! speed of its table:
//! - cornering: a slow steer ramp (none to full lock over 10 s) holding the speed, the best 1 s mean of the
//!   acceleration across the car, until the car slides (slip angle past 0.2 rad) or loses 30 % of its speed. Where that
//!   ramp ends in a slide, a closed loop is read as well (a steady turn of ever smaller radius, the steer held to the
//!   yaw rate) and taken if it is more than 1 % higher and its best second held the speed to within 3 %: a car whose
//!   understeer gradient turns negative at its limit needs less steer there, and the open ramp spins it short of its
//!   grip (`lateral_g`);
//! - braking: full pedal with the AI driver's own ABS, the mean deceleration from 0.15 s to 0.5 s;
//! - traction: full throttle with the AI driver's own TC, the mean acceleration from 0.15 s to 0.65 s.
//!
//! All of it needs the fleet's configs (`$LC_SIM_ORACLE_DIR/fleet`, else `target/lc-sim-oracle/fleet`; not in git).
//! Without them nothing here is checked, and a `SKIP` line says so even where the test runner hides what passing tests
//! print. With them:
//! - the AMG GT3 is measured again every run and must give its table to the printed precision;
//! - every fleet car's table must be one measured on the car it is now: its key ([`measured_on`]) changes with its
//!   config, V4 calibration, compound, curing and V4's revision;
//! - that key can't see a change in the code (a tyre law, the suspension, the ground), so four points of every car's
//!   table ([`SPOT_CHECKS`]) are measured again too.
//!
//! `-- --ignored --nocapture print` measures them all and prints the tables and keys for `ggv_tables_v4.rs`.

use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, Once};

use lc_ai::ggv_tables_v4::{ggv_table_v4, ggv_table_v4_key, ggv_tables_v4_cars, measured_on};
use lc_ai::driver::ai_abs;
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::vehicle::VehicleInputs;

const DT: f64 = 0.002;
const G: f64 = 9.80665;
const CODE: u32 = 60;
/// The AI driver's ABS and TC thresholds (`driver.rs`).
const TC_SPIN: f64 = 0.12;

fn fleet_dir() -> PathBuf {
    std::env::var_os("LC_SIM_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into).join("fleet")
}

/// The fleet's car ids and configs; `None` (skip) when not exported, unless `LC_SIM_REQUIRE_FLEET` is set.
fn fleet() -> Option<Vec<(String, String)>> {
    let dir = fleet_dir();
    if !dir.is_dir() {
        assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", dir.display());
        static SAID: Once = Once::new();
        SAID.call_once(|| {
            // Straight to the terminal: the test runner hides what a passing test prints with `println!`
            let _ = writeln!(
                std::io::stderr(),
                "SKIP  v4_ggv_tables: the fleet is not exported here ({}), so NONE of the {} V4 g-g-v tables is checked and every test below passes empty",
                dir.display(),
                ggv_tables_v4_cars().count()
            );
        });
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
        "liana" | "legends-car" => vec![10.0, 15.0, 20.0, 25.0, 30.0, 35.0, 40.0, 45.0, 50.0],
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

/// How far below the speed it is read for a cornering read's best second may run before it is a read at another speed
/// (a share of that speed): the pedals hold the speed to within ~1 % until the tyres' drag in the turn outgrows the
/// engine; past 3 % a car with wings has lost ~6 % of its downforce (with the square of the speed), more than the 1 %
/// margin a closed read needs to replace the open one.
const SLOWED: f64 = 0.03;

/// One cornering read at a speed: the best 1 s mean across the car (g), whether the run ended in a slide past 0.2 rad,
/// the understeer gradient near the limit (road-wheel degrees per g, + understeer; closed loop only, else NaN), and the
/// mean speed over that best second as a share of the speed read for.
#[derive(Clone, Copy, Debug)]
struct LatRead {
    g: f64,
    spun: bool,
    gradient: f64,
    speed_share: f64,
}

impl LatRead {
    /// Whether its best second ran more than [`SLOWED`] below the speed it is read for.
    fn slowed(&self) -> bool {
        self.speed_share < 1.0 - SLOWED
    }
}

/// The open-loop cornering read: the steer ramped from none to full lock over 10 s at the held speed.
fn lateral_open(id: &str, json: &str, v: f64) -> LatRead {
    lateral_run(id, json, v, false)
}

/// The closed-loop cornering read: a steady turn of ever smaller radius at the held speed, the target yaw rate `a/v`
/// ramped 0.25 g a second from 0.2 g and held by a PI steer on the yaw rate (its kinematic angle `L r / v` ahead).
/// A car whose understeer gradient turns negative near its limit (a kart lifting its inside rear off its locked axle)
/// needs less steer for more grip there; the open ramp spins it there, this holds it.
fn lateral_closed(id: &str, json: &str, v: f64) -> LatRead {
    lateral_run(id, json, v, true)
}

#[allow(clippy::cast_precision_loss)]
fn lateral_run(id: &str, json: &str, v: f64, closed: bool) -> LatRead {
    let (mut w, mut hold) = settled(id, json, v);
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let (lock, wheelbase) = {
        let c = &w.cars()[0].vehicle;
        (c.max_steer_rad, c.config.chassis.wheelbase)
    };
    let n = if closed { 10_000 } else { 5000 };
    let mut ay = Vec::with_capacity(n);
    let mut speeds = Vec::with_capacity(n);
    let mut prev = (w.cars()[0].vehicle.velocity.x, w.cars()[0].vehicle.velocity.z);
    let mut spun = false;
    // The closed loop's yaw-rate integral (rad/s·s), and 0.1 s means of (across-car g, road-wheel angle °)
    let mut integral = 0.0f64;
    let (mut seg_ay, mut seg_delta, mut seg_n) = (0.0f64, 0.0f64, 0u32);
    let mut curve: Vec<(f64, f64)> = Vec::new();
    for k in 0..n {
        let c = &w.cars()[0].vehicle;
        let speed = c.speed_ms();
        (inp[0].throttle, inp[0].brake) = hold.pedals(speed);
        inp[0].steer = if closed {
            // To the left: + yaw about +y
            let target = G * (0.2 + 0.25 * k as f64 * DT) / v;
            let e = target - c.angular_velocity.y;
            let gain = wheelbase / speed.max(1.0);
            let delta = gain * (target + 1.5 * e + 3.0 * integral);
            if delta.abs() < lock {
                integral += e * DT;
            }
            -(delta / lock).clamp(-1.0, 1.0)
        } else {
            // To the left, full lock at the end
            -(k as f64 / n as f64)
        };
        w.step_500hz(&inp);
        let c = &w.cars()[0].vehicle;
        let q = c.quaternion;
        // The body's left and forward axes on the ground
        let (lx, lz) = (1.0 - 2.0 * (q.y * q.y + q.z * q.z), 2.0 * (q.x * q.z - q.w * q.y));
        let (fx, fz) = (2.0 * (q.x * q.z + q.w * q.y), 1.0 - 2.0 * (q.x * q.x + q.y * q.y));
        let (vx, vz) = (c.velocity.x, c.velocity.z);
        let a = (((vx - prev.0) * lx + (vz - prev.1) * lz) / DT).abs();
        ay.push(a);
        speeds.push(c.speed_ms());
        prev = (vx, vz);
        seg_ay += a / G;
        seg_delta += -inp[0].steer * lock.to_degrees();
        seg_n += 1;
        if seg_n == 50 {
            curve.push((seg_ay / 50.0, seg_delta / 50.0));
            (seg_ay, seg_delta, seg_n) = (0.0, 0.0, 0);
        }
        let beta = det64::atan2(vx * lx + vz * lz, (vx * fx + vz * fz).max(1.0));
        if c.speed_ms() < 0.7 * v || beta.abs() > 0.2 {
            spun = beta.abs() > 0.2;
            break;
        }
    }
    let win = 500;
    let (mut best, mut best_at) = (0.0f64, 0usize);
    let mut sum: f64 = ay.iter().take(win).sum();
    for i in win..ay.len() {
        if sum / win as f64 > best {
            (best, best_at) = (sum / win as f64, i - win);
        }
        sum += ay[i] - ay[i - win];
    }
    let speed_share = speeds.get(best_at..best_at + win).map_or(f64::NAN, |s| s.iter().sum::<f64>() / win as f64 / v);
    let g = best / G;
    // The least-squares slope of steer on grip from 60 % to 95 % of the best
    let pts: Vec<&(f64, f64)> = curve.iter().filter(|p| p.0 >= 0.6 * g && p.0 <= 0.95 * g).collect();
    let gradient = if closed && pts.len() >= 3 {
        let m = pts.len() as f64;
        let (sx, sy) = pts.iter().fold((0.0, 0.0), |(a, b), p| (a + p.0, b + p.1));
        let (mx, my) = (sx / m, sy / m);
        let (num, den) = pts.iter().fold((0.0, 0.0), |(a, b), p| (a + (p.0 - mx) * (p.1 - my), b + (p.0 - mx) * (p.0 - mx)));
        if den > 0.0 { num / den } else { f64::NAN }
    } else {
        f64::NAN
    };
    LatRead { g, spun, gradient, speed_share }
}

/// The table's cornering value at a speed: the open-loop read, unless the open ramp spun the car and the closed loop
/// holds it more than 1 % higher at that speed; then the closed-loop read. A closed read whose best second ran slow
/// ([`LatRead::slowed`]: the pedals could no longer hold the speed in the tightening turn) is another speed's grip and
/// never replaces the open read.
fn lateral_g(id: &str, json: &str, v: f64) -> f64 {
    let open = lateral_open(id, json, v);
    if !open.spun {
        return open.g;
    }
    let closed = lateral_closed(id, json, v);
    if takes_closed(&open, &closed) { closed.g } else { open.g }
}

fn takes_closed(open: &LatRead, closed: &LatRead) -> bool {
    open.spun && !closed.slowed() && closed.g > 1.01 * open.g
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
        let abs_now = ai_abs(&mut abs, &c.wheels, speed, c.model, DT);
        let [dl, dr] = c.driven_wheels;
        let spin = if speed > 3.0 { c.wheels[dl].slip_ratio.max(c.wheels[dr].slip_ratio) } else { 0.0 };
        tc = if spin > TC_SPIN { (tc - 12.0 * DT).max(0.2) } else { (tc + 4.0 * DT).min(1.0) };
        inp[0] = VehicleInputs::default();
        if brake {
            inp[0].brake = 1.0;
            inp[0].brake_wheel_scale = Some(abs_now);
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

/// The table holds three decimals.
const PRINTED: f64 = 0.000_501;

fn assert_table(id: &str, m: &Measured) {
    let t = ggv_table_v4(id).unwrap_or_else(|| panic!("{id} has no V4 g-g-v table"));
    assert_eq!(t.speeds_ms, &m.speeds[..], "{id}: speeds");
    for (what, table, got) in [("lat", t.lat_g, &m.lat), ("brake", t.brake_g, &m.brake), ("accel", t.accel_g, &m.accel)] {
        for (k, (a, b)) in table.iter().zip(got.iter()).enumerate() {
            assert!((a - b).abs() <= PRINTED, "{id} {what}[{k}] at {} m/s: table {a}, measured {b:.4}: re-measure (see this file's doc)", m.speeds[k]);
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

/// The points of every car's table measured again each run: which column, and which of its speeds (the fourth and
/// seventh in a corner, the third on the brakes and on the throttle; 126, 270 and 90 km/h for most cars).
const SPOT_CHECKS: [(&str, usize); 4] = [("lat", 3), ("lat", 6), ("brake", 2), ("accel", 2)];

#[test]
fn every_fleet_car_still_does_what_its_v4_table_says() {
    let Some(cars) = fleet() else { return };
    let next = AtomicUsize::new(0);
    let off = Mutex::new(Vec::new());
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                while let Some((id, json)) = cars.get(next.fetch_add(1, Ordering::Relaxed)) {
                    let Some(t) = ggv_table_v4(id) else { continue };
                    for (what, k) in SPOT_CHECKS {
                        let v = t.speeds_ms[k];
                        let (table, now) = match what {
                            "lat" => (t.lat_g[k], lateral_g(id, json, v)),
                            "brake" => (t.brake_g[k], -straight_g(id, json, v, true)),
                            _ => (t.accel_g[k], straight_g(id, json, v, false)),
                        };
                        if (table - now).abs() > PRINTED {
                            off.lock().unwrap().push(format!("{id} {what} at {v} m/s: table {table}, now {now:.4}"));
                        }
                    }
                }
            });
        }
    });
    let mut off = off.into_inner().unwrap();
    off.sort();
    assert!(off.is_empty(), "V4 g-g-v tables that are not what the cars do now; re-measure (see this file's doc):\n{}", off.join("\n"));
}

/// Measures the fleet, or the cars named in `LC_GGV_CAR` (`a,b`), and prints `ggv_tables_v4.rs`'s numbers; fails where a
/// car's table is not what it measures.
#[test]
#[ignore = "measures every fleet car: minutes in a debug build"]
fn print() {
    let Some(cars) = fleet() else { return };
    let only = std::env::var("LC_GGV_CAR").ok();
    let mut stale = Vec::new();
    for (id, json) in cars.iter().filter(|c| only.as_deref().is_none_or(|o| o.split(',').any(|o| o == c.0))) {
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

/// Both cornering reads of every fleet car at each table speed: the open ramp's (and whether it spun), the closed
/// loop's with the speed it held over its best second and its understeer gradient near the limit, and which one the
/// table takes.
#[test]
#[ignore = "reads every fleet car twice: minutes in a debug build"]
fn compare_lateral_reads() {
    let Some(cars) = fleet() else { return };
    let only = std::env::var("LC_GGV_CAR").ok();
    for (id, json) in cars.iter().filter(|c| only.as_deref().is_none_or(|o| o == c.0)) {
        for v in speeds_of(id) {
            let (open, closed) = (lateral_open(id, json, v), lateral_closed(id, json, v));
            let diff = closed.g / open.g - 1.0;
            let take = if takes_closed(&open, &closed) { "closed" } else { "open" };
            println!(
                "{id:<18} {v:>4.0} m/s  open {:.3}{}  closed {:.3}{} at {:5.1} % of the speed{}  {:+6.1} %  gradient {:+.2} °/g  table: {take}",
                open.g,
                if open.spun { " (spun)" } else { "       " },
                closed.g,
                if closed.spun { " (spun)" } else { "       " },
                100.0 * closed.speed_share,
                if closed.slowed() { " (slowed)" } else { "         " },
                100.0 * diff,
                closed.gradient
            );
        }
    }
}
