//! The car check: the checks that found this week's faults, run on one car on V4. Run it on every car that is
//! converted, ported or re-calibrated (`docs/PORTING-CARS.md`, "Checking a car's physics"); `scripts/car-check.sh`
//! wraps it:
//!
//! ```sh
//! scripts/car-check.sh <car id | config.json> [--ref ref.json] [--circuit track_data.json lctg lctw] [--json out.json]
//! ```
//!
//! or directly, `LC_CAR_CHECK=<car id | path> cargo test -p lc-ai --release --test car_check -- --ignored --nocapture`.
//!
//! **The car.** An id is looked up in the exported fleet (`$LC_SIM_ORACLE_DIR/fleet`, else `target/lc-sim-oracle/fleet`,
//! written by `crates/lc-sim/tests/oracle/gen_sim.mts`). A path is a car config, or an envelope `{config, carId}`; a bare
//! config is registered without an id (so V4 applies no calibration to it) unless `LC_CAR_CHECK_ID` names one.
//!
//! **What it needs.** Nothing hosted: checks 1-10 run on flat ground and on a ring built here. Check 11 (and the lap
//! half of check 1) runs only with a circuit's files given (`LC_CAR_CHECK_CIRCUIT=<track_data.json>,<lctg>,<lctw>`);
//! without them it is reported `SKIP` (no circuit), never as a pass. A car with an energy store (the LC26, LC25 and
//! f12026) resets its lap energy only on a circuit: the ring is given one of its own length (check 9), and check 11's
//! circuit takes the page's circuit JSON (`LC_CAR_CHECK_CIRCUIT_JSON=<circuit.json>`), else its laps after the first
//! run on a drained store.
//!
//! Check 12 uses the requested circuit, or the ring only when no circuit was requested. Incomplete laps,
//! missing braking samples and invalid speed tables fail the check with any partial measurements retained.
//!
//! **The reference** (`LC_CAR_CHECK_REF`, optional): what the car is judged against, with the source string printed in
//! the header; without it the header says `none: parity only` and the reference halves of check 1 are `INFO`.
//!
//! ```json
//! {"judgedAgainst": "real lap | published figure | telemetry", "source": "https://…",
//!  "topSpeedKmh": 291, "topSpeedTolPct": 2, "lap": {"circuit": "sebring", "seconds": 118.2, "tolPct": 2}}
//! ```
//!
//! **Output.** One line per check: `PASS`, `FAIL`, `SKIP` or `INFO`, the number measured, the bound and the usual cause
//! when it fails. `LC_CAR_CHECK_JSON=<path>` writes the same as JSON. Any `FAIL` fails the test (a non-zero exit).
//!
//! **Parameters** (environment): `LC_CAR_CHECK_ABS_PCT` (5: how far below the best constant pedal the player's ABS may
//! stop; the AI's ABS is `INFO` until its own bound lands), `LC_CAR_CHECK_FACTORY_ABS` (1 or 0: whether the real car has
//! ABS, for a car not in the page's `FACTORY_PRO_DIALS`; check 3 runs the car's own ABS, or the game's added one on a
//! car without), `LC_CAR_CHECK_TORQUE_KMH` (150: a full-pedal stop may be
//! limited by brake torque rather than grip only above this speed), `LC_CAR_CHECK_DRIFT_PCT` (2: lap 3 against lap 1 on
//! the ring), `LC_CAR_CHECK_LAPS` (3), `LC_CAR_CHECK_LINE` (`roGt3` or `ro`; default: `roGt3` where the circuit has it),
//! `LC_CAR_CHECK_BRAKE_TEMP_PCT` (3: how far the table's braking read may fall with the discs at their lap temperature).

use std::sync::Arc;

use lc_ai::driver::{AiDriverConfig, ai_abs};
use lc_ai::ggv_tables_v4::{ggv_table_v4, ggv_table_v4_key, measured_on};
use lc_ai::planner::{CarLimits, DrivePlan, GgvTable};
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::abi::{self, InputCommand, SAB_TOTAL_BYTES};
use lc_sim::brush_tyre::brush_relaxation_length;
use lc_sim::suspension_kinematics::create_axle_kinematics_state;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, spring_force};
use lc_track::{FlatGroundQuery, GroundHit, GroundQuery};
use serde_json::{Value, json};

const DT: f64 = 0.002;
const G: f64 = 9.80665;
const CODE: u32 = 60;
/// The driver layer's semi-pro preset the drivability suite uses: TC 3, TC2 4, ABS 3, the keyboard's steering assist.
const SEMI_PRO: &str = r#"{"enabled": true, "tc_level": 3, "tc2_level": 4, "abs_level": 3}"#;
/// The AI driver's ABS threshold and rates (`driver.rs`, as `tests/v4_ggv_tables.rs` copies them).
const ABS_LOCK: f64 = 1.05;
const TC_SPIN: f64 = 0.12;
/// The game's plan grip share (`PLAN_GRIP`).
const PLAN_GRIP: f64 = 0.97;

fn env_f(k: &str, d: f64) -> f64 {
    std::env::var(k).ok().and_then(|s| s.parse().ok()).unwrap_or(d)
}

// ------------------------------------------------------------------------------------------------------------ the car

struct Car {
    /// The id the car is registered under (its V4 calibration and table), if any.
    id: Option<String>,
    label: String,
    /// The config as JSON.
    config: String,
    cfg: Value,
}

impl Car {
    fn load(arg: &str) -> Car {
        let path = std::path::Path::new(arg);
        let (text, id_default) = if path.is_file() {
            (std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{arg}: {e}")), std::env::var("LC_CAR_CHECK_ID").ok())
        } else {
            let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
                .map_or_else(|| std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into)
                .join("fleet");
            let p = dir.join(format!("{arg}.json"));
            let text = std::fs::read_to_string(&p).unwrap_or_else(|_| {
                panic!("{arg}: not a file, and not in the exported fleet ({}); export it with crates/lc-sim/tests/oracle/gen_sim.mts", p.display())
            });
            (text, Some(arg.to_string()))
        };
        let v: Value = serde_json::from_str(&text).unwrap_or_else(|e| panic!("{arg}: {e}"));
        let (cfg, id) = match v.get("config") {
            Some(c) => (c.clone(), v["carId"].as_str().map(str::to_string).or(id_default)),
            None => (v, id_default),
        };
        let label = id.clone().unwrap_or_else(|| path.file_stem().map_or_else(|| arg.to_string(), |s| s.to_string_lossy().into_owned()));
        Car { id, label, config: cfg.to_string(), cfg }
    }

    fn registration(&self) -> String {
        match &self.id {
            Some(id) => format!(r#"{{"config": {}, "carId": "{id}"}}"#, self.config),
            None => self.config.clone(),
        }
    }

    /// The same car with its mass scaled (the tyres' load with it) and no steer or toe compliance, so a wheel's slip
    /// is the slip the rig sets: the tyre's own relaxation alone (check 6's rig). Registered without its id: a V4
    /// calibration's mass would undo the scale. A V4 calibration's relaxation length (`v4_calibration.rs`) goes on
    /// the rig's config instead, for both models, so they stay like-for-like and the length checked is the one V4 runs.
    fn relaxation_rig(&self, k: f64) -> Car {
        let mut cfg = self.cfg.clone();
        if self.id.is_some() {
            let w = world(PhysicsModel::V4, self, 0.0, None);
            let v4 = serde_json::to_value(&w.cars()[0].vehicle.config.tyre_compounds).unwrap_or_else(|e| panic!("{}: {e}", self.label));
            for (name, data) in v4.as_object().into_iter().flatten() {
                let Some(c) = cfg["tyreCompounds"].get_mut(name) else { continue };
                c["modelData"]["relaxationLengthY"] = data["modelData"]["relaxationLengthY"].clone();
                let rear = &data["rearOverride"]["modelData"]["relaxationLengthY"];
                if rear.is_number() {
                    if !c["rearOverride"].is_object() {
                        c["rearOverride"] = json!({});
                    }
                    if !c["rearOverride"]["modelData"].is_object() {
                        c["rearOverride"]["modelData"] = json!({});
                    }
                    c["rearOverride"]["modelData"]["relaxationLengthY"] = rear.clone();
                }
            }
        }
        let m = cfg["chassis"]["totalMassKg"].as_f64().unwrap_or(1000.0);
        cfg["chassis"]["totalMassKg"] = json!(m * k);
        if cfg["chassis"].get("steerComplianceDegPerKN").is_some() {
            cfg["chassis"]["steerComplianceDegPerKN"] = json!(0.0);
        }
        for ax in ["front", "rear"] {
            for key in ["latToeComplianceDegPerKN", "longToeComplianceDegPerKN", "camberComplianceDegPerKN"] {
                if cfg["suspensions"][ax].get(key).is_some() {
                    cfg["suspensions"][ax][key] = json!(0.0);
                }
            }
        }
        Car { id: None, label: self.label.clone(), config: cfg.to_string(), cfg }
    }

    fn mass_kg(&self) -> f64 {
        self.cfg["chassis"]["totalMassKg"].as_f64().unwrap_or(1000.0)
    }

    /// A kart: under 250 kg.
    fn kart(&self) -> bool {
        self.mass_kg() < 250.0
    }
}

/// A flat-ground world with `car` registered and spawned at grid place 0 at `v` (m/s), its driver layer `aids`.
fn world(model: PhysicsModel, car: &Car, v: f64, aids: Option<&str>) -> SimWorld {
    let mut w = SimWorld::on_flat_ground().with_physics_model(model);
    w.register_car_config_json(CODE, &car.registration()).unwrap_or_else(|e| panic!("{}: {e}", car.label));
    if let Some(a) = aids {
        w.set_driver_aids(0, a).unwrap_or_else(|e| panic!("{}: {e}", car.label));
    }
    w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, v).unwrap_or_else(|e| panic!("{}: {e}", car.label));
    w
}

fn fwd(c: &VehiclePhysics) -> f64 {
    c.velocity.dot(c.ez)
}

fn beta(c: &VehiclePhysics) -> f64 {
    det64::atan2(c.velocity.dot(c.ex), fwd(c).abs().max(0.5))
}

/// The player's input frame through the shared image, as the page writes it: one call is 0.05 s.
struct Frame {
    sab: Vec<u8>,
}

impl Frame {
    fn new() -> Self {
        Self { sab: vec![0u8; SAB_TOTAL_BYTES] }
    }

    #[allow(clippy::cast_possible_truncation)]
    fn step(&mut self, w: &mut SimWorld, throttle: f64, brake: f64, kb_steer: f64) {
        self.send(w, throttle, brake, kb_steer, kb_steer);
    }

    /// [`Frame::step`] with the steering on the analog channel only (a wheel's), not the keyboard's
    fn step_wheel(&mut self, w: &mut SimWorld, throttle: f64, brake: f64, steer: f64) {
        self.send(w, throttle, brake, steer, 0.0);
    }

    #[allow(clippy::cast_possible_truncation)]
    fn send(&mut self, w: &mut SimWorld, throttle: f64, brake: f64, steer: f64, kb_steer: f64) {
        let mut cmd = InputCommand::zeroed();
        cmd.throttle = throttle as f32;
        cmd.brake = brake as f32;
        cmd.steer = steer as f32;
        cmd.kb_steer = kb_steer as f32;
        cmd.write_le(&mut self.sab[abi::sab_cmd_offset(0)..]);
        w.step_sab_image(&mut self.sab, 25).expect("steps");
    }
}

/// Holds a speed on the pedals (a PI on the speed error), as `tests/v4_ggv_tables.rs`.
struct Hold {
    v: f64,
    i: f64,
}

impl Hold {
    fn pedals(&mut self, speed: f64, dt: f64) -> (f64, f64) {
        let e = self.v - speed;
        self.i = (self.i + 0.4 * e * dt).clamp(-0.5, 1.0);
        let u = 0.15 * e + self.i + 0.2;
        if u >= 0.0 { (u.min(1.0), 0.0) } else { (0.0, (-u).min(1.0)) }
    }
}

/// The car alone at `v`, held there 1 s (as `tests/v4_ggv_tables.rs` settles a car before it measures).
fn settled(car: &Car, v: f64) -> SimWorld {
    settled_held(car, v).0
}

/// [`settled`], with the pedals' hold as it stands after the second
fn settled_held(car: &Car, v: f64) -> (SimWorld, Hold) {
    let mut w = world(PhysicsModel::V4, car, v, None);
    w.start_race(1, 1);
    let mut hold = Hold { v, i: 0.3 };
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    for _ in 0..500 {
        (inp[0].throttle, inp[0].brake) = hold.pedals(w.cars()[0].vehicle.speed_ms(), DT);
        w.step_500hz(&inp);
    }
    (w, hold)
}

// ---------------------------------------------------------------------------------------------------------- results

#[derive(Clone, Copy, PartialEq, Eq)]
enum Status {
    Pass,
    Fail,
    Skip,
    Info,
}

impl Status {
    fn tag(self) -> &'static str {
        match self {
            Status::Pass => "PASS",
            Status::Fail => "FAIL",
            Status::Skip => "SKIP",
            Status::Info => "INFO",
        }
    }
}

struct Line {
    n: u8,
    name: String,
    status: Status,
    measured: String,
    bound: String,
    hint: String,
}

struct Report {
    lines: Vec<Line>,
}

impl Report {
    fn add(&mut self, n: u8, name: impl Into<String>, status: Status, measured: impl Into<String>, bound: impl Into<String>, hint: impl Into<String>) {
        self.record(Line { n, name: name.into(), status, measured: measured.into(), bound: bound.into(), hint: hint.into() });
    }

    fn record(&mut self, l: Line) {
        let hint = if l.status == Status::Fail || l.status == Status::Skip || l.status == Status::Info { format!(" | {}", l.hint) } else { String::new() };
        println!("{} {:>2} {:<34} {} | bound {}{hint}", l.status.tag(), l.n, l.name, l.measured, l.bound);
        self.lines.push(l);
    }

    /// PASS when `ok`, else FAIL.
    fn check(&mut self, n: u8, name: impl Into<String>, ok: bool, measured: impl Into<String>, bound: impl Into<String>, hint: impl Into<String>) {
        self.add(n, name, if ok { Status::Pass } else { Status::Fail }, measured, bound, hint);
    }
}

// ------------------------------------------------------------------------------------------------- 1: top speed, lap

/// Flat out through the aids from `v0` until the speed stops rising (under 0.1 km/h in 5 s) or 240 s: km/h. The driver
/// holds the car straight on the wheel, as one does: a rear-drive car near its peak drive slip has little cornering
/// stiffness left at the rear, so with the wheel let go its straight line is unstable (power oversteer) and it spins in
/// a low gear before it reaches its upshift (both Chaparrals). The hold, steer = 0.1 × (yaw rate + 2 × heading error)
/// in lock, needs under a thousandth of lock and moves no other fleet car's top speed by 0.01 km/h; at 0.5 it saws on
/// the quick-steering cars at the frame rate.
#[allow(clippy::cast_precision_loss)]
fn top_speed(car: &Car) -> f64 {
    let v0 = if car.kart() { 10.0 } else { 25.0 };
    let mut w = world(PhysicsModel::V4, car, v0, Some(SEMI_PRO));
    let mut f = Frame::new();
    let mut hist: Vec<f64> = Vec::new();
    for _ in 0..(240.0 / 0.05) as usize {
        let c = &w.cars()[0].vehicle;
        let steer = (0.1 * (c.angular_velocity.y + 2.0 * c.ez.x)).clamp(-1.0, 1.0);
        f.step_wheel(&mut w, 1.0, 0.0, steer);
        hist.push(w.cars()[0].vehicle.speed_ms() * 3.6);
        let n = hist.len();
        if n > 100 && hist[n - 1] - hist[n - 101] < 0.1 {
            break;
        }
    }
    hist.iter().copied().fold(0.0, f64::max)
}

// ----------------------------------------------------------------------------------------------------- 2, 3: stops

/// The mean deceleration (g) from 0.15 s to 0.5 s of a stop from `v` at a constant pedal, no ABS; and the deepest lock
/// of any wheel (slip ratio over the tyre's peak) meanwhile.
fn stop_const(car: &Car, v: f64, pedal: f64) -> (f64, f64) {
    let mut w = settled(car, v);
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    inp[0].brake = pedal;
    let (mut v15, mut lock) = (0.0, 0.0f64);
    for k in 0..250 {
        if k == 75 {
            v15 = w.cars()[0].vehicle.speed_ms();
        }
        w.step_500hz(&inp);
        let c = &w.cars()[0].vehicle;
        for wh in &c.wheels {
            lock = lock.max((-wh.slip_ratio).max(0.0) / wh.peak_brake_slip_ratio.max(0.02));
        }
    }
    ((v15 - w.cars()[0].vehicle.speed_ms()) / 0.35 / G, lock)
}

/// The same stop with the AI driver's ABS (its law as `tests/v4_ggv_tables.rs` copies it).
fn stop_ai_abs(car: &Car, v: f64) -> f64 {
    let mut w = settled(car, v);
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let mut abs = [1.0f64; 4];
    let mut v15 = 0.0;
    for k in 0..250 {
        let c = &w.cars()[0].vehicle;
        let speed = c.speed_ms();
        if k == 75 {
            v15 = speed;
        }
        for (a, wi) in abs.iter_mut().zip(c.wheels.iter()) {
            let lock = if speed > 3.0 { (-wi.slip_ratio).max(0.0) / wi.peak_brake_slip_ratio.max(0.02) } else { 0.0 };
            *a = if lock > ABS_LOCK { (*a - 25.0 * DT).max(0.25) } else { (*a + 8.0 * DT).min(1.0) };
        }
        inp[0] = VehicleInputs { brake: 1.0, brake_wheel_scale: Some(abs), ..VehicleInputs::default() };
        w.step_500hz(&inp);
    }
    (v15 - w.cars()[0].vehicle.speed_ms()) / 0.35 / G
}

/// The g-g-v table's braking read at `v` (`tests/v4_ggv_tables.rs`: settled 1 s, full pedal with the AI driver's own
/// ABS, the mean deceleration from 0.15 s to 0.5 s), with every disc and pad first set to `discs` (°C, front and rear)
/// where given, else at the car's start temperature as the table reads it.
fn table_brake_read(car: &Car, v: f64, discs: Option<[f64; 2]>) -> f64 {
    let mut w = settled(car, v);
    if let Some(d) = discs {
        let c = &mut w.cars_mut()[0].vehicle;
        for i in 0..4 {
            let t = d[i / 2];
            c.wheels[i].brake_disc.surface_temp_c = t;
            c.wheels[i].brake_disc.core_temp_c = t;
            c.v4_heat.corners[i].t_disc = t;
            c.v4_heat.corners[i].t_pad = t;
        }
    }
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let mut abs = [1.0f64; 4];
    let mut v15 = 0.0;
    for k in 0..250 {
        let c = &w.cars()[0].vehicle;
        let speed = c.speed_ms();
        if k == 75 {
            v15 = speed;
        }
        let a = ai_abs(&mut abs, &c.wheels, speed, c.model, DT);
        inp[0] = VehicleInputs { brake: 1.0, brake_wheel_scale: Some(a), ..VehicleInputs::default() };
        w.step_500hz(&inp);
    }
    (v15 - w.cars()[0].vehicle.speed_ms()) / 0.35 / G
}

/// The driver layer without ABS (the semi-pro preset's TC, ABS off): the player's constant-pedal stops.
const NO_ABS: &str = r#"{"enabled": true, "tc_level": 3, "tc2_level": 4, "abs_level": 0}"#;
/// The semi-pro preset on a car with no ABS of its own: the game's added ABS at the same level, as the page runs it
/// (`F12026CarSim.electronicAids`: no factory ABS when the car's Pro dial is 0).
const SEMI_PRO_ADDED_ABS: &str = r#"{"enabled": true, "tc_level": 3, "tc2_level": 4, "abs_level": 3, "is_non_factory_abs": true}"#;

/// Whether the real car has ABS: its factory Pro ABS dial over 0, read from the page's table (`FACTORY_PRO_DIALS` in
/// `src/lib/sim/effective-assists.ts`, which `scripts/verify/verify-assist-enforcement.ts` holds to every car's
/// profile), or `LC_CAR_CHECK_FACTORY_ABS` (1 or 0) for a car not in it. `None`: not known.
fn factory_abs(car: &Car) -> Option<bool> {
    if let Ok(s) = std::env::var("LC_CAR_CHECK_FACTORY_ABS") {
        return Some(s.trim() != "0");
    }
    let id = car.id.as_deref()?;
    let ts = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../src/lib/sim/effective-assists.ts")).ok()?;
    let block = ts.split("FACTORY_PRO_DIALS").nth(1)?.split("\n};").next()?;
    block.lines().find_map(|line| {
        let (key, rest) = line.trim().split_once(':')?;
        if key.trim_matches('"') != id {
            return None;
        }
        let level = rest.split("absLevel:").nth(1)?.trim_start();
        let digits: String = level.chars().take_while(char::is_ascii_digit).collect();
        Some(digits.parse::<u32>().ok()? > 0)
    })
}

/// A stop from `v` through the player's driver layer `aids` at a constant `pedal`, settled 1 s at `v` first: the mean
/// deceleration (g) from 0.15 s to 0.5 s and the deepest lock of any wheel (slip ratio over the tyre's peak) meanwhile.
fn stop_player(car: &Car, v: f64, pedal: f64, aids: &str) -> (f64, f64) {
    let mut w = world(PhysicsModel::V4, car, v, Some(aids));
    let mut f = Frame::new();
    let mut hold = Hold { v, i: 0.3 };
    for _ in 0..20 {
        let (t, b) = hold.pedals(w.cars()[0].vehicle.speed_ms(), 0.05);
        f.step(&mut w, t, b, 0.0);
    }
    let (mut v15, mut lock) = (0.0, 0.0f64);
    for k in 0..10 {
        f.step(&mut w, 0.0, pedal, 0.0);
        let c = &w.cars()[0].vehicle;
        if k == 2 {
            v15 = c.speed_ms();
        }
        for wh in &c.wheels {
            lock = lock.max((-wh.slip_ratio).max(0.0) / wh.peak_brake_slip_ratio.max(0.02));
        }
    }
    ((v15 - w.cars()[0].vehicle.speed_ms()) / 0.35 / G, lock)
}

// -------------------------------------------------------------------------------------------------- 4: held turn

/// A held right key at `kmh` through the semi-pro aids, throttle 0.3, 1.5 s, then let go 1.5 s: the largest slip angle,
/// and the yaw rate and slip angle once let go (as the drivability suite runs it).
fn key_turn(model: PhysicsModel, car: &Car, kmh: f64) -> (f64, f64, f64) {
    let mut w = world(model, car, kmh / 3.6, Some(SEMI_PRO));
    let mut f = Frame::new();
    let mut beta_max = 0.0f64;
    for i in 0..60 {
        f.step(&mut w, 0.3, 0.0, if i < 30 { 1.0 } else { 0.0 });
        beta_max = beta_max.max(beta(&w.cars()[0].vehicle).abs());
    }
    let c = &w.cars()[0].vehicle;
    (beta_max, c.angular_velocity.y, beta(c))
}

// ------------------------------------------------------------------------------------------ 5: step steer, lane change

/// One raw car on flat ground, its speed held on the throttle, tyres held at `hold` °C.
struct Run {
    c: VehiclePhysics,
    integ: f64,
    v0: f64,
    prev: (f64, f64),
}

impl Run {
    fn new(base: &VehiclePhysics, v0: f64, flat: &FlatGroundQuery) -> Run {
        let mut c = base.clone();
        let gear = base.gear;
        c.reset(0.0, 0.0, 0.0, v0, true, flat, None);
        c.gear = gear;
        let prev = (c.velocity.x, c.velocity.z);
        Run { c, integ: 0.0, v0, prev }
    }

    /// One step; the lateral acceleration (m/s², across the body).
    fn step(&mut self, steer: f64, env: &VehicleEnv<'_>) -> f64 {
        self.c.set_uniform_tyre_temps(85.0);
        let e = self.v0 - self.c.speed_ms();
        self.integ = (self.integ + 0.4 * e * DT).clamp(-1.0, 1.0);
        let inp = VehicleInputs { throttle: (0.5 + 0.25 * e + self.integ).clamp(0.0, 1.0), steer, ..VehicleInputs::default() };
        self.c.step(DT, &inp, env);
        let (vx, vz) = (self.c.velocity.x, self.c.velocity.z);
        let (ax, az) = ((vx - self.prev.0) / DT, (vz - self.prev.1) / DT);
        self.prev = (vx, vz);
        ax * self.c.ex.x + az * self.c.ex.z
    }
}

fn movmean(x: &[f64], n: usize) -> Vec<f64> {
    let mut o = vec![0.0; x.len()];
    let mut acc = 0.0;
    for (i, v) in x.iter().enumerate() {
        acc += v;
        if i >= n {
            acc -= x[i - n];
        }
        #[allow(clippy::cast_precision_loss)]
        let k = (i + 1).min(n) as f64;
        o[i] = acc / k;
    }
    o
}

/// The steady lateral g at steer `s` (mean of the last second of 4 s).
#[allow(clippy::cast_precision_loss)]
fn steady_g(base: &VehiclePhysics, v0: f64, s: f64) -> f64 {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let mut r = Run::new(base, v0, &flat);
    let (mut sum, mut k) = (0.0, 0.0);
    for i in 0..2000 {
        let ay = r.step(s, &env);
        if i >= 1500 {
            sum += ay;
            k += 1.0;
        }
    }
    (sum / k / G).abs()
}

/// Step steer to `target` g at `v0`: time to 90 % of the steady lateral g (s); and a 1 Hz lane change of the same
/// steer: the lag of the first lateral-g peak behind the steer's (s).
#[allow(clippy::cast_precision_loss)]
fn step_steer(car: &Car, v0: f64, target: f64) -> Option<(f64, f64)> {
    let mut w = world(PhysicsModel::V4, car, v0, None);
    {
        let c = &mut w.cars_mut()[0].vehicle;
        c.auto_shift = true;
        c.auto_clutch = true;
    }
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    let base = {
        let mut r = Run::new(&w.cars()[0].vehicle, v0, &flat);
        for _ in 0..500 {
            r.step(0.0, &env);
        }
        r.c
    };
    let (mut lo, mut hi) = (0.0f64, 0.02f64);
    while steady_g(&base, v0, hi) < target {
        lo = hi;
        hi *= 2.0;
        if hi > 1.0 {
            return None;
        }
    }
    for _ in 0..12 {
        let mid = 0.5 * (lo + hi);
        if steady_g(&base, v0, mid) < target { lo = mid } else { hi = mid }
    }
    let s = 0.5 * (lo + hi);
    let mut r = Run::new(&base, v0, &flat);
    for _ in 0..1500 {
        r.step(0.0, &env);
    }
    let ay: Vec<f64> = (0..1500).map(|_| r.step(s, &env)).collect();
    let ss = ay[1000..].iter().sum::<f64>() / 500.0;
    let m = movmean(&ay, 5);
    let t90 = m.iter().position(|&y| y / ss >= 0.9)? as f64 * DT;
    let mut r = Run::new(&base, v0, &flat);
    for _ in 0..1500 {
        r.step(0.0, &env);
    }
    let lc: Vec<f64> = (0..1000)
        .map(|i| {
            let t = i as f64 * DT;
            let st = if t < 1.0 { s * det64::sin(2.0 * core::f64::consts::PI * t) } else { 0.0 };
            r.step(st, &env)
        })
        .collect();
    let m = movmean(&lc, 5);
    let (ip, _) = m[..300].iter().enumerate().fold((0, f64::MIN), |b, (i, &y)| if y.abs() > b.1 { (i, y.abs()) } else { b });
    Some((t90, ip as f64 * DT - 0.004 - 0.25))
}

// ------------------------------------------------------------------------------------------------- 6: relaxation

/// The flat-track tester's belt: flat ground with no road micro-texture on it, so the tyre's transient is read on its
/// own (on the textured road the rolling patch keeps the axle's Fy/Fz moving, and its steady state is a mean over a
/// window instead of a settled value). Both models' runs use it.
struct SmoothPlank(FlatGroundQuery);

impl GroundQuery for SmoothPlank {
    fn query(&self, x: f64, z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
        self.0.query(x, z, probe_y, out)
    }

    fn smooth(&self) -> bool {
        self.0.smooth()
    }

    fn stateless(&self) -> bool {
        self.0.stateless()
    }

    fn micro_texture(&self) -> bool {
        false
    }
}

/// The car rolling at 5 m/s with its velocity swung by 1° at once and held there (no pedals), its body then held where
/// it settled (height, roll, pitch, yaw: a flat-track rig holds the hub, so the force measured is the tyre's, not the
/// body's roll and load transfer swinging the wheels' loads): each axle's lateral force builds over the distance its
/// tyres relax over. Per axle: that distance (m), the TS model's relaxation length at the axle's load (m; `None`: no
/// brush data), the load (N), and whether Fy/Fz settled within 1 % (else its plateau is the 4-6 lengths window).
#[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn relaxation(car: &Car, model: PhysicsModel) -> [(f64, Option<f64>, f64, bool); 2] {
    let v = 5.0;
    let w = world(model, car, v, None);
    let flat = SmoothPlank(FlatGroundQuery::new(0.0));
    let env = VehicleEnv::ground(&flat);
    let mut c = w.cars()[0].vehicle.clone();
    c.reset(0.0, 0.0, 0.0, v, true, &flat, None);
    c.auto_shift = false;
    c.auto_clutch = false;
    c.gear = 0;
    let inp = VehicleInputs::default();
    let b = 1.0f64.to_radians();
    let (sb, cb) = det64::sin_cos(b);
    let mut fy = [Vec::new(), Vec::new()];
    let mut fz = [0.0f64; 2];
    let mut f0 = [0.0f64; 2];
    let mut held = (c.position.y, c.quaternion);
    for i in 0..(1.5 / DT) as usize {
        c.set_uniform_tyre_temps(85.0);
        let on = i >= 250;
        if on {
            (c.position.y, c.quaternion) = held;
            c.update_basis();
            c.velocity.y = 0.0;
            c.angular_velocity.x = 0.0;
            c.angular_velocity.z = 0.0;
        }
        let (f, r) = ((c.ez.x, c.ez.z), (c.ex.x, c.ex.z));
        let nf = det64::hypot(f.0, f.1).max(1e-9);
        let nr = det64::hypot(r.0, r.1).max(1e-9);
        let (s, k) = if on { (sb, cb) } else { (0.0, 1.0) };
        c.velocity.x = v * (k * f.0 / nf + s * r.0 / nr);
        c.velocity.z = v * (k * f.1 / nf + s * r.1 / nr);
        c.angular_velocity.y = 0.0;
        c.step(DT, &inp, &env);
        let mu = |ax: usize| {
            let (a, b) = (&c.wheels[2 * ax], &c.wheels[2 * ax + 1]);
            (a.fy + b.fy) / (a.fz + b.fz).max(1.0)
        };
        if on {
            for (ax, f) in fy.iter_mut().enumerate() {
                f.push(mu(ax));
            }
        }
        if i == 249 {
            fz = [c.wheels[0].fz + c.wheels[1].fz, c.wheels[2].fz + c.wheels[3].fz];
            f0 = [mu(0), mu(1)];
            held = (c.position.y, c.quaternion);
        }
    }
    let tyres = &c.tyre_by_compound[c.tyre_index].1;
    core::array::from_fn(|ax| {
        let f = &fy[ax];
        let ts = tyres[ax].brush.as_ref().map(|bt| brush_relaxation_length(bt, 0.5 * fz[ax], 0.0));
        // The relaxation length as defined (Pacejka, Tire and Vehicle Dynamics, ch. 7; SAE J670): the distance rolled
        // until the response to the step in slip covers 1 − 1/e of its way to its steady state, here the axle's
        // Fy/Fz (the transient slip's, not the load's), the steady state its settled tail (the last 0.25 s; settled
        // when every 0.05 s mean there is within 1 % of the step of it)
        let n = f.len();
        let mean = |a: usize, b: usize| f[a..b].iter().sum::<f64>() / (b - a) as f64;
        let crossing = |plat: f64| {
            let target = f0[ax] + (1.0 - 1.0 / core::f64::consts::E) * (plat - f0[ax]);
            let k = f.iter().position(|y| (y - target) * (plat - f0[ax]).signum() >= 0.0).unwrap_or(n - 1);
            let prev = if k == 0 { f0[ax] } else { f[k - 1] };
            let frac = if (f[k] - prev).abs() > 1e-9 { (target - prev) / (f[k] - prev) } else { 1.0 };
            v * DT * ((k as f64) + frac.clamp(0.0, 1.0))
        };
        let plat = mean(n - 125, n);
        let settled = f[n - 125..].chunks(25).all(|w| (w.iter().sum::<f64>() / 25.0 - plat).abs() <= 0.01 * (plat - f0[ax]).abs());
        let mut d = crossing(plat);
        if !settled {
            // A tail that has not settled (the road's texture under the rolling tyre): the steady state is the mean
            // from 4 to 6 relaxation lengths after the step, sized on this model's own reading, the window re-sized
            // once on the reading it gives
            for _ in 0..2 {
                let a = ((4.0 * d / (v * DT)) as usize).min(n - 1);
                let b = ((6.0 * d / (v * DT)) as usize).clamp(a + 1, n);
                d = crossing(mean(a, b));
            }
        }
        (d, ts, 0.5 * fz[ax], settled)
    })
}

// ------------------------------------------------------------------------------------------------- 7: wheel rate

/// Per axle at ride height and +25 mm: the wheel rate the car runs (N/m), the data's (its springs at the wheel, times
/// the progression it states, none where it states none), and the rocker progression in use (/m) with whether the
/// data states it.
fn wheel_rates(car: &Car) -> [([f64; 2], [f64; 2], f64, bool); 2] {
    let mut w = world(PhysicsModel::V4, car, 0.0, None);
    w.step_500hz(&[VehicleInputs::default(); MAX_GRID_CARS]);
    let c = &w.cars()[0].vehicle;
    core::array::from_fn(|ax| {
        let wh = &c.wheels[ax * 2];
        let springs = &c.axles[ax].spec.springs;
        let pre = wh.spring_preload;
        let used = if ax == 0 { c.front_susp_hardpoints.rocker_progressivity_per_m } else { c.rear_susp_hardpoints.rocker_progressivity_per_m };
        let susp = if ax == 0 { &c.config.suspensions.front } else { &c.config.suspensions.rear };
        let stated = susp.rocker_progressivity_per_m;
        let v4ax = c.v4_susp.params.as_ref().and_then(|q| q.axles[ax].wishbone());
        let r = wh.loaded_radius.max(0.2);
        let mr_sim = |z: f64| -> f64 {
            match v4ax {
                Some(a) => {
                    let mut st = create_axle_kinematics_state();
                    a.solve_corner(z, 0.0, true, r, &mut st.left).map_or(f64::NAN, |_| st.left.motion_ratio_norm)
                }
                None => (1.0 + used * z).clamp(0.85, 1.28),
            }
        };
        let rs = stated.unwrap_or(0.0);
        let mr_data = |z: f64| (1.0 + rs * z).clamp(0.85, 1.28);
        let rate = |mr: &dyn Fn(f64) -> f64, z: f64| {
            let f = |q: f64| mr(q) * mr(q) * spring_force(pre + q, springs);
            (f(z + 0.001) - f(z - 0.001)) / 0.002
        };
        ([rate(&mr_sim, 0.0), rate(&mr_sim, 0.025)], [rate(&mr_data, 0.0), rate(&mr_data, 0.025)], used, stated.is_some())
    })
}

// --------------------------------------------------------------------------------------------- 8: fresh vs scrubbed

/// The best 1 s of lateral g on a slow steer ramp at `v` (as the V4 tables are measured), the tyres' cure held at
/// `xi` where given.
#[allow(clippy::cast_precision_loss)]
fn lateral_g(car: &Car, v: f64, xi: Option<f64>) -> f64 {
    let mut w = settled(car, v);
    let mut hold = Hold { v, i: 0.3 };
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let n = 5000;
    let mut ay = Vec::with_capacity(n);
    let mut prev = (w.cars()[0].vehicle.velocity.x, w.cars()[0].vehicle.velocity.z);
    for k in 0..n {
        if let Some(x) = xi {
            for c in &mut w.cars_mut()[0].vehicle.v4_heat.corners {
                c.xi_cure = x;
            }
        }
        (inp[0].throttle, inp[0].brake) = hold.pedals(w.cars()[0].vehicle.speed_ms(), DT);
        inp[0].steer = -(k as f64 / n as f64);
        w.step_500hz(&inp);
        let c = &w.cars()[0].vehicle;
        let (vx, vz) = (c.velocity.x, c.velocity.z);
        ay.push((((vx - prev.0) * c.ex.x + (vz - prev.1) * c.ex.z) / DT).abs());
        prev = (vx, vz);
        if c.speed_ms() < 0.7 * v || beta(c).abs() > 0.2 {
            break;
        }
    }
    let win = 500.min(ay.len());
    let mut best = 0.0f64;
    let mut sum: f64 = ay.iter().take(win).sum();
    for i in win..ay.len() {
        best = best.max(sum / win as f64);
        sum += ay[i] - ay[i - win];
    }
    best / G
}

// ------------------------------------------------------------------------------------- 10: the table's cornering read

/// How far below the speed it is read for a closed read's best second may run and still count (a share of that speed),
/// as `tests/v4_ggv_tables.rs` holds it
const SLOWED: f64 = 0.03;

/// One cornering read as `tests/v4_ggv_tables.rs` takes it: the best 1 s mean across the car (g), whether the run ended
/// in a slide past 0.2 rad, and the mean speed over that best second as a share of the speed read for.
struct LatRead {
    g: f64,
    spun: bool,
    speed_share: f64,
}

/// The table's open-loop read (the steer ramped to full lock over 10 s at the held speed) or, with `closed`, its
/// closed-loop one (a steady turn tightening 0.25 g a second from 0.2 g, the yaw rate held by a PI steer): the same
/// run as `tests/v4_ggv_tables.rs`'s `lateral_run`, so check 10 compares the table with what made it.
#[allow(clippy::cast_precision_loss)]
fn lateral_run(car: &Car, v: f64, closed: bool) -> LatRead {
    let (mut w, mut hold) = settled_held(car, v);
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
    let mut integral = 0.0f64;
    for k in 0..n {
        let c = &w.cars()[0].vehicle;
        let speed = c.speed_ms();
        (inp[0].throttle, inp[0].brake) = hold.pedals(speed, DT);
        inp[0].steer = if closed {
            let target = G * (0.2 + 0.25 * k as f64 * DT) / v;
            let e = target - c.angular_velocity.y;
            let gain = wheelbase / speed.max(1.0);
            let delta = gain * (target + 1.5 * e + 3.0 * integral);
            if delta.abs() < lock {
                integral += e * DT;
            }
            -(delta / lock).clamp(-1.0, 1.0)
        } else {
            -(k as f64 / n as f64)
        };
        w.step_500hz(&inp);
        let c = &w.cars()[0].vehicle;
        let q = c.quaternion;
        let (lx, lz) = (1.0 - 2.0 * (q.y * q.y + q.z * q.z), 2.0 * (q.x * q.z - q.w * q.y));
        let (fx, fz) = (2.0 * (q.x * q.z + q.w * q.y), 1.0 - 2.0 * (q.x * q.x + q.y * q.y));
        let (vx, vz) = (c.velocity.x, c.velocity.z);
        ay.push((((vx - prev.0) * lx + (vz - prev.1) * lz) / DT).abs());
        speeds.push(c.speed_ms());
        prev = (vx, vz);
        let b = det64::atan2(vx * lx + vz * lz, (vx * fx + vz * fz).max(1.0));
        if c.speed_ms() < 0.7 * v || b.abs() > 0.2 {
            spun = b.abs() > 0.2;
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
    LatRead { g: best / G, spun, speed_share }
}

/// The car's cornering at `v` the table's way: the open read, unless the open ramp spun the car and the closed loop
/// holds more than 1 % more without its best second running slow; then the closed read. Which one is named.
fn lateral_table_way(car: &Car, v: f64) -> (f64, &'static str) {
    let open = lateral_run(car, v, false);
    if !open.spun {
        return (open.g, "open");
    }
    let closed = lateral_run(car, v, true);
    if closed.speed_share >= 1.0 - SLOWED && closed.g > 1.01 * open.g { (closed.g, "closed") } else { (open.g, "open") }
}

// ------------------------------------------------------------------------------------------------ 9, 11: AI laps

/// The built-in ring: a 600 × 300 m rounded rectangle on flat ground, 14 m wide, its corners of 30, 120, 60 and 90 m
/// radius (a hairpin, a fast sweeper and two in between), 1671 m round.
#[allow(clippy::cast_precision_loss)]
fn ring() -> AiTrack {
    let (wd, ht): (f64, f64) = (600.0, 300.0);
    let radii: [f64; 4] = [30.0, 120.0, 60.0, 90.0];
    // Straights: top, right, bottom, left (each side less its two corners)
    let straights = [wd - radii[0] - radii[1], ht - radii[1] - radii[2], wd - radii[2] - radii[3], ht - radii[3] - radii[0]];
    let (mut x, mut z, mut h) = (radii[0], 0.0, 0.0f64);
    let mut pts = vec![(x, z)];
    let step: f64 = 2.0;
    for side in 0..4 {
        let n = (straights[side] / step).round() as usize;
        let ds = straights[side] / n as f64;
        for _ in 0..n {
            let (s, c) = det64::sin_cos(h);
            x += c * ds;
            z += s * ds;
            pts.push((x, z));
        }
        let r = radii[(side + 1) % 4];
        let arc = 0.5 * core::f64::consts::PI * r;
        let n = (arc / step).round() as usize;
        let ds = arc / n as f64;
        for _ in 0..n {
            // Midpoint rule along the arc
            let (s, c) = det64::sin_cos(h + 0.5 * ds / r);
            x += c * ds;
            z += s * ds;
            h += ds / r;
            pts.push((x, z));
        }
    }
    pts.pop();
    let len: f64 = pts.windows(2).map(|p| det64::hypot(p[1].0 - p[0].0, p[1].1 - p[0].1)).sum::<f64>()
        + det64::hypot(pts[0].0 - pts[pts.len() - 1].0, pts[0].1 - pts[pts.len() - 1].1);
    let samples: Vec<CenterlineSample> =
        pts.iter().map(|&(x, z)| CenterlineSample { x, y: 0.0, z, width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }).collect();
    AiTrack::from_centerline(&samples, len).expect("the ring")
}

/// A V4 table measured now, for a car with none stored (as `tests/v4_ggv_tables.rs` measures them, on fewer speeds).
#[allow(clippy::cast_precision_loss)]
fn table_now(car: &Car, top_kmh: f64) -> &'static GgvTable {
    let vmax = (0.85 * top_kmh / 3.6).max(12.0);
    let speeds: Vec<f64> = (0..6).map(|i| 0.3 * vmax + (vmax - 0.3 * vmax) * i as f64 / 5.0).collect();
    let lat: Vec<f64> = speeds.iter().map(|&v| lateral_g(car, v, None)).collect();
    let brake: Vec<f64> = speeds.iter().map(|&v| stop_ai_abs(car, v)).collect();
    let accel: Vec<f64> = speeds
        .iter()
        .map(|&v| {
            let mut w = settled(car, v);
            let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
            let mut tc = 1.0f64;
            let mut v15 = 0.0;
            for k in 0..325 {
                let c = &w.cars()[0].vehicle;
                if k == 75 {
                    v15 = c.speed_ms();
                }
                let [dl, dr] = c.driven_wheels;
                let spin = c.wheels[dl].slip_ratio.max(c.wheels[dr].slip_ratio);
                tc = if spin > TC_SPIN { (tc - 12.0 * DT).max(0.2) } else { (tc + 4.0 * DT).min(1.0) };
                inp[0] = VehicleInputs { throttle: tc, ..VehicleInputs::default() };
                w.step_500hz(&inp);
            }
            ((w.cars()[0].vehicle.speed_ms() - v15) / 0.5 / G).max(0.05)
        })
        .collect();
    let lock = car.cfg["chassis"]["maxRoadWheelDeg"].as_f64().unwrap_or(20.0);
    let wb = car.cfg["chassis"]["wheelbase"].as_f64().unwrap_or(2.6);
    Box::leak(Box::new(GgvTable {
        speeds_ms: Box::leak(speeds.into_boxed_slice()),
        lat_g: Box::leak(lat.into_boxed_slice()),
        brake_g: Box::leak(brake.into_boxed_slice()),
        accel_g: Box::leak(accel.into_boxed_slice()),
        compression_gain: ggv_table_v4("amg-gt3").map_or(0.5, |t| t.compression_gain),
        lock_road_deg: lock,
        wheelbase_m: wb,
    }))
}

/// What a lone AI run did.
#[derive(Default)]
struct Laps {
    plan_lap_s: f64,
    laps: Vec<f64>,
    /// Mean surface temperature over each lap, front and rear (°C).
    temps: Vec<[f64; 2]>,
    /// Mean brake disc surface temperature, front and rear, while the brake pedal is past half over the timed laps (°C).
    brake_discs: Option<[f64; 2]>,
    exits: Vec<(f64, f64)>,
    walls: Vec<f64>,
    spins: Vec<f64>,
    punctures: Vec<f64>,
    recoveries: u32,
    guard_s: f64,
    fault: Option<String>,
}

/// The car alone on the world's AI track and line 1 at plan grip `grip`, pace 1.0, `n` timed laps after a run-in and
/// `out_laps` whole laps that are not timed (their temperatures not counted either).
/// With `own` (a car with no stored V4 table), it plans on that table instead of the game's line plan.
#[allow(clippy::too_many_lines, clippy::cast_precision_loss)]
fn ai_laps(mut w: SimWorld, car: &Car, grip: f64, n: usize, out_laps: usize, own: Option<&'static GgvTable>) -> Laps {
    let track = w.ai_track().expect("an AI track").clone();
    let len = track.length_m;
    w.register_car_config_json(CODE, &car.registration()).expect("registers");
    let s0 = len - 600.0f64.min(0.4 * len);
    let (x, y, z) = track.world_pos(s0, 0.0);
    w.spawn_car(0, CODE, x, y, z, track.heading_rad(s0), 20.0).expect("spawns");
    w.set_field_car(0, true).expect("field car");
    match own {
        None => w.enable_ai_driver_on_line(0, 1, &format!(r#"{{"skill": 1.0, "gripScale": {grip}}}"#)).expect("driver"),
        Some(t) => {
            let line: Vec<f64> = vec![0.0; track.n];
            let cfg = w.cars()[0].vehicle.config.clone();
            let plan = Arc::new(DrivePlan::new(&track, &line, CarLimits::new(t, grip).with_lock_of(&cfg)));
            w.enable_ai_driver(0, plan, AiDriverConfig::default()).expect("driver");
        }
    }
    w.start_race(1, 1);
    let plan = Arc::clone(&w.cars()[0].driver.as_ref().expect("a driver").plan);
    let mut out = Laps { plan_lap_s: plan.lap_s, ..Laps::default() };
    let inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    let rec0 = w.cars()[0].recoveries;
    let (mut t, mut t_start, mut last_s, mut slow) = (0.0, f64::NAN, f64::NAN, 0.0);
    let (mut was_wall, mut was_spin, mut punct) = (false, false, [false; 4]);
    let mut exit: Option<(f64, f64)> = None;
    let (mut tsum, mut tk) = ([0.0f64; 2], 0.0);
    let (mut dsum, mut dk) = ([0.0f64; 2], 0.0);
    let t_max = (plan.lap_s * 2.5).max(60.0) * ((n + out_laps) as f64 + 1.0);
    let mut out_left = out_laps;
    while t < t_max {
        let guard = {
            let tr = w.ai_track().expect("track");
            let cars = w.car_projections();
            let v = &w.cars()[0].vehicle;
            let d = w.cars()[0].driver.as_ref().expect("driver");
            if d.slows_for_its_line {
                let (mut on, mut off) = (d.clone(), d.clone());
                off.slows_for_its_line = false;
                let a = on.compute_ai_input(tr, v, 0, cars, f64::INFINITY, DT);
                let b = off.compute_ai_input(tr, v, 0, cars, f64::INFINITY, DT);
                (a.throttle - b.throttle).abs() + (a.brake - b.brake).abs() > 1e-6
            } else {
                false
            }
        };
        w.step_500hz(&inputs);
        t += DT;
        let v = &w.cars()[0].vehicle;
        if !(v.position.x.is_finite() && v.velocity.x.is_finite()) {
            out.fault = Some(format!("non-finite at t {t:.1} s"));
            break;
        }
        let p = w.car_projections()[0];
        let half = 0.5 * track.at(&track.width, p.s);
        if t_start.is_finite() {
            out.guard_s += if guard { DT } else { 0.0 };
            for ax in 0..2 {
                tsum[ax] += 0.5 * (v.wheels[2 * ax].surface_temp_c + v.wheels[2 * ax + 1].surface_temp_c);
            }
            tk += 1.0;
            if v.telemetry.brake > 0.5 {
                for ax in 0..2 {
                    dsum[ax] += 0.5 * (v.wheels[2 * ax].brake_disc.surface_temp_c + v.wheels[2 * ax + 1].brake_disc.surface_temp_c);
                }
                dk += 1.0;
            }
        }
        slow = if p.speed_ms < 2.0 { slow + DT } else { 0.0 };
        if slow > 15.0 {
            out.fault = Some(format!("stuck at s {:.0} ({:.1} m off the centre, gear {})", p.s, p.lateral_m, v.gear));
            break;
        }
        if last_s.is_finite() && last_s > len - 0.2 * len.min(400.0) && p.s < 0.2 * len.min(400.0) {
            if t_start.is_finite() && out_left > 0 {
                out_left -= 1;
                (tsum, tk, dsum, dk) = ([0.0; 2], 0.0, [0.0; 2], 0.0);
                out.guard_s = 0.0;
            } else if t_start.is_finite() {
                out.laps.push(t - t_start);
                out.temps.push([tsum[0] / tk, tsum[1] / tk]);
                (tsum, tk) = ([0.0; 2], 0.0);
                if out.laps.len() >= n {
                    break;
                }
            }
            t_start = t;
        }
        last_s = p.s;
        let past = p.lateral_m.abs() - half;
        if past > 1.0 {
            exit = Some(exit.map_or((p.s, past), |(s, m)| (s, m.max(past))));
        } else if past < 0.5
            && let Some(e) = exit.take()
        {
            out.exits.push(e);
        }
        if v.wall_contact_now && !was_wall {
            out.walls.push(p.s);
        }
        was_wall = v.wall_contact_now;
        let b = beta(v);
        if b.abs() > 1.0 && p.speed_ms > 5.0 && !was_spin {
            out.spins.push(p.s);
            was_spin = true;
        } else if b.abs() < 0.3 {
            was_spin = false;
        }
        for (i, c) in v.v4_heat.corners.iter().enumerate() {
            if !punct[i] && c.leak_per_s > 0.0 {
                punct[i] = true;
                out.punctures.push(p.s);
            }
        }
    }
    if let Some(e) = exit {
        out.exits.push(e);
    }
    out.recoveries = w.cars()[0].recoveries - rec0;
    if dk > 0.0 {
        out.brake_discs = Some([dsum[0] / dk, dsum[1] / dk]);
    }
    if out.fault.is_none() && out.laps.len() < n {
        out.fault = Some(format!("only {} of {n} laps in {t_max:.0} s", out.laps.len()));
    }
    out
}

/// Check 12 uses one run throughout. A partial run can explain a braking deficit, but cannot
/// certify the requested laps. The braking comparison is independent of check 11's incidents.
fn lap_braking(
    laps: &Laps,
    source: &str,
    requested: usize,
    speeds: &[f64],
    start: f64,
    temp_pct: f64,
    read: impl Fn(f64, Option<[f64; 2]>) -> f64,
) -> Line {
    let mut line = Line {
        n: 12,
        name: "braking read at lap disc temperature".into(),
        status: Status::Fail,
        measured: format!("{source}: {}/{requested} laps", laps.laps.len()),
        bound: format!("≥ −{temp_pct} % (LC_CAR_CHECK_BRAKE_TEMP_PCT)"),
        hint: "insufficient evidence: complete the requested laps with braking samples and a valid speed table".into(),
    };
    if let Some(fault) = &laps.fault {
        line.measured.push_str(&format!(" ({fault})"));
    }
    let Some(d) = laps.brake_discs else {
        line.measured.push_str("; no braking samples above half pedal");
        return line;
    };
    line.measured.push_str(&format!("; discs braking on {source}: F {:.0} °C, R {:.0} °C (table read at {start:.0} °C)", d[0], d[1]));
    if !d.iter().all(|t| t.is_finite()) {
        line.measured.push_str("; invalid disc temperature");
        return line;
    }
    if speeds.is_empty() || !speeds.iter().all(|v| v.is_finite() && *v > 0.0) || speeds.windows(2).any(|w| w[0] >= w[1]) {
        line.measured.push_str("; missing or invalid speed table");
        return line;
    }
    let mut worst = (0.0, f64::INFINITY);
    let mut readings = Vec::new();
    for &v in speeds {
        let hot = read(v, Some(d));
        let cold = read(v, None);
        let ratio = hot / cold;
        if !ratio.is_finite() || cold <= 0.0 || !cold.is_finite() {
            line.measured.push_str(&format!("; invalid braking read at {v:.0} m/s"));
            return line;
        }
        readings.push(format!("{v:.0}: {:+.1} %", (ratio - 1.0) * 100.0));
        if ratio < worst.1 {
            worst = (v, ratio);
        }
    }
    line.measured = format!("worst {:+.1} % at {:.0} m/s; {}; {}", (worst.1 - 1.0) * 100.0, worst.0, line.measured, readings.join(", "));
    if laps.fault.is_none() && laps.laps.len() == requested && requested > 0 {
        line.status = if worst.1 >= 1.0 - temp_pct / 100.0 { Status::Pass } else { Status::Fail };
        line.hint = "the brakes are short of torque and the pads are cooler on a lap than when the table was read: the plan brakes later than the car can (brakes.maxTorqueNm against the hardware, or the discs' cooling)".into();
    } else {
        line.measured.push_str("; incomplete run, diagnostic only");
    }
    line
}

#[test]
fn lap_braking_needs_complete_laps_from_the_requested_run() {
    let mut laps = Laps { laps: vec![90.0; 3], brake_discs: Some([290.0, 250.0]), ..Laps::default() };
    let check = |laps: &Laps, on: &str, speeds: &[f64], ratio: f64| {
        lap_braking(laps, on, 3, speeds, 380.0, 3.0, |_, discs| if discs.is_some() { ratio } else { 1.0 })
    };
    let speeds = &[15.0, 25.0];
    assert!(check(&laps, "the ring", speeds, 0.97).status == Status::Pass);
    let deficit = check(&laps, "circuit", speeds, 0.96);
    assert!(deficit.status == Status::Fail && deficit.hint.contains("short of torque"));
    assert!(check(&laps, "circuit", &[], 1.0).status == Status::Fail);
    assert!(check(&laps, "circuit", &[f64::NAN], 1.0).status == Status::Fail);
    assert!(check(&laps, "circuit", speeds, f64::NAN).status == Status::Fail);
    let zero_reference = lap_braking(&laps, "circuit", 3, speeds, 380.0, 3.0, |_, _| 0.0);
    assert!(zero_reference.status == Status::Fail && zero_reference.measured.contains("invalid braking read"));
    laps.laps.truncate(1);
    let partial = check(&laps, "circuit", speeds, 0.99);
    assert!(partial.status == Status::Fail && partial.hint.contains("insufficient evidence"));
    assert!(partial.measured.contains("circuit: 1/3 laps") && partial.measured.contains("worst -1.0 %"));
    laps.laps.clear();
    assert!(check(&laps, "circuit", speeds, 0.96).status == Status::Fail);
    laps.laps = vec![90.0; 3];
    laps.brake_discs = None;
    let dry = check(&laps, "circuit", speeds, 1.0);
    assert!(dry.status == Status::Fail && dry.measured.contains("no braking samples"));
    laps.brake_discs = Some([f64::NAN, 300.0]);
    assert!(check(&laps, "circuit", speeds, 1.0).status == Status::Fail);
}

/// The circuit given: its AI track, line 1 (`roGt3` where it has it, else `ro`, or `LC_CAR_CHECK_LINE`), its
/// collider and walls; and the line's plan grip (the circuit's, else the game's).
fn circuit(spec: &str) -> (SimWorld, f64, String) {
    let parts: Vec<&str> = spec.split(',').collect();
    assert!(parts.len() == 3, "LC_CAR_CHECK_CIRCUIT is <track_data.json>,<lctg>,<lctw>");
    let data: Value = serde_json::from_str(&std::fs::read_to_string(parts[0]).expect("track_data.json")).expect("track_data.json");
    let f = |v: &Value| v.as_f64().unwrap_or(0.0);
    let samples: Vec<CenterlineSample> = data["samples"]
        .as_array()
        .expect("samples")
        .iter()
        .map(|s| CenterlineSample {
            x: f(&s["p"][0]),
            y: f(&s["p"][1]),
            z: f(&s["p"][2]),
            width: f(&s["w"]),
            bank_rad: f(&s["b"]),
            kerb_l: s["kL"].as_u64() == Some(1),
            kerb_r: s["kR"].as_u64() == Some(1),
        })
        .collect();
    let track = AiTrack::from_centerline(&samples, f(&data["metadata"]["lengthMeters"])).expect("the circuit's track");
    let has = |k: &str| data["samples"][0].get(k).is_some();
    let want = std::env::var("LC_CAR_CHECK_LINE").unwrap_or_else(|_| "roGt3".into());
    let line = if has(&want) { want } else if has("ro") { "ro".into() } else { "roGt3".into() };
    let meta = if line == "roGt3" { "racingLineGt3" } else { "racingLine" };
    let grip = data["metadata"][meta]["planGrip"].as_f64().unwrap_or(PLAN_GRIP);
    let s_n: Vec<f64> = data["samples"].as_array().expect("samples").iter().flat_map(|s| [f(&s["s"]), s[line.as_str()].as_f64().unwrap_or(0.0)]).collect();
    let mut w = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
    w.load_track_lctg(&std::fs::read(parts[1]).expect("lctg")).expect("lctg");
    w.load_walls_lctw(&std::fs::read(parts[2]).expect("lctw")).expect("lctw");
    w.set_air_density(1.16);
    w.load_ai_track(track);
    w.load_ai_line(1, &s_n).expect("line");
    if let Ok(p) = std::env::var("LC_CAR_CHECK_CIRCUIT_JSON") {
        w.load_circuit_json(&std::fs::read_to_string(&p).expect("the circuit JSON")).expect("the circuit JSON");
    }
    let id = data["metadata"]["id"].as_str().unwrap_or("circuit").to_string();
    (w, grip, format!("{id} {line}"))
}

// -------------------------------------------------------------------------------------------------------- the check

#[test]
#[ignore = "the car check: LC_CAR_CHECK=<car id | path> (see this file's doc, or scripts/car-check.sh)"]
#[allow(clippy::too_many_lines, clippy::cast_precision_loss)]
fn car_check() {
    let Ok(arg) = std::env::var("LC_CAR_CHECK") else {
        println!("SKIP  no car: set LC_CAR_CHECK=<car id | config.json>");
        return;
    };
    let car = Car::load(&arg);
    let reference: Option<Value> = std::env::var("LC_CAR_CHECK_REF").ok().map(|p| serde_json::from_str(&std::fs::read_to_string(&p).expect("the reference file")).expect("the reference file"));
    let circuit_spec = std::env::var("LC_CAR_CHECK_CIRCUIT").ok();
    let n_laps = env_f("LC_CAR_CHECK_LAPS", 3.0).max(1.0) as usize;
    let against = reference.as_ref().map_or_else(
        || "none: parity only".to_string(),
        |r| format!("{} ({})", r["judgedAgainst"].as_str().unwrap_or("a stated reference"), r["source"].as_str().unwrap_or("no source given")),
    );
    let w0 = world(PhysicsModel::V4, &car, 0.0, None);
    let calibrated = w0.v4_calibration(0).map(|k| k.to_json());
    println!("car check: {} on V4 (revision {})", car.label, lc_sim::V4_PHYSICS_REVISION);
    println!("  judged against: {against}");
    println!(
        "  identified: {} | V4 calibration: {}",
        car.id.as_deref().unwrap_or("no (registered without an id: no calibration, no stored table)"),
        calibrated.map_or_else(|| "none".to_string(), |j| if j["calibrated"].as_bool() == Some(true) { "applied".to_string() } else if j["tsParity"].as_bool() == Some(true) { "none (TS parity)".to_string() } else { "none".to_string() })
    );
    let mut rep = Report { lines: Vec::new() };
    let kart = car.kart();

    // 1. Top speed (and the circuit lap, with check 11) against the reference
    let top = top_speed(&car);
    match reference.as_ref().and_then(|r| r["topSpeedKmh"].as_f64()) {
        Some(want) => {
            let tol = reference.as_ref().and_then(|r| r["topSpeedTolPct"].as_f64()).unwrap_or(2.0);
            let d = (top / want - 1.0) * 100.0;
            rep.check(1, "top speed vs reference", d.abs() <= tol, format!("{top:.1} km/h ({d:+.1} % vs {want:.0})"), format!("±{tol} %"), "drag, power or gearing off the data, or the reference is for other conditions");
        }
        None => rep.add(1, "top speed", Status::Info, format!("{top:.1} km/h"), "no reference", "give topSpeedKmh in the reference file"),
    }

    // 2. Full-pedal stops: grip-limited or brake-torque-limited
    let torque_kmh = env_f("LC_CAR_CHECK_TORQUE_KMH", 150.0);
    let speeds: Vec<f64> = [60.0, 100.0, 150.0, 200.0, 250.0].into_iter().filter(|&s| s <= 0.9 * top).collect();
    let pedals = [0.6, 0.7, 0.8, 0.85, 0.9, 0.95, 1.0];
    let mut best_const = Vec::new();
    let mut limited = Vec::new();
    let mut summary = Vec::new();
    for &kmh in &speeds {
        let runs: Vec<(f64, f64)> = pedals.iter().map(|&p| stop_const(&car, kmh / 3.6, p)).collect();
        let (ib, best) = runs.iter().enumerate().fold((0, f64::MIN), |b, (i, r)| if r.0 > b.1 { (i, r.0) } else { b });
        // Torque-limited: the deceleration still rises at full pedal and no wheel reaches its peak slip
        let torque = ib == pedals.len() - 1 && runs[ib].0 > runs[ib - 1].0 * 1.002 && runs[ib].1 < 1.0;
        // The same constant pedals through the player's driver layer with its ABS off, for check 3
        let player_best = pedals.iter().map(|&p| stop_player(&car, kmh / 3.6, p, NO_ABS).0).fold(f64::MIN, f64::max);
        best_const.push((best, player_best));
        summary.push(format!("{kmh:.0}: {best:.2} g @ {:.2}{}", pedals[ib], if torque { " T" } else { "" }));
        if torque {
            limited.push(kmh);
        }
    }
    let bad: Vec<f64> = limited.iter().copied().filter(|&k| k <= torque_kmh).collect();
    rep.check(
        2,
        "full-pedal stops: grip or torque",
        bad.is_empty(),
        format!("{} (T = brake-torque-limited)", summary.join(", ")),
        format!("grip-limited up to {torque_kmh:.0} km/h"),
        "brakes.maxTorqueNm too low for the tyres' grip: the car cannot lock its wheels at full pedal",
    );

    // 3. The same stops through the player's ABS and the AI's, against the best constant pedal
    //    The ABS a player has on this car: its own, or (the real car has none) the game's added one
    let abs_pct = env_f("LC_CAR_CHECK_ABS_PCT", 5.0);
    let own_abs = factory_abs(&car);
    let (player_abs, abs_kind) = match own_abs {
        Some(true) => (SEMI_PRO, "the car's own ABS"),
        Some(false) => (SEMI_PRO_ADDED_ABS, "the added ABS: the real car has none"),
        None => (SEMI_PRO, "the car's own ABS: factory ABS not known, set LC_CAR_CHECK_FACTORY_ABS"),
    };
    let (mut p_worst, mut a_worst) = ((0.0, f64::INFINITY), (0.0, f64::INFINITY));
    let mut psum = Vec::new();
    for (k, &kmh) in speeds.iter().enumerate() {
        let p = stop_player(&car, kmh / 3.6, 1.0, player_abs).0 / best_const[k].1;
        let a = stop_ai_abs(&car, kmh / 3.6) / best_const[k].0;
        psum.push(format!("{kmh:.0}: player {:+.1} % AI {:+.1} %", (p - 1.0) * 100.0, (a - 1.0) * 100.0));
        if p < p_worst.1 {
            p_worst = (kmh, p);
        }
        if a < a_worst.1 {
            a_worst = (kmh, a);
        }
    }
    rep.check(
        3,
        "player ABS vs best constant pedal",
        p_worst.1 >= 1.0 - abs_pct / 100.0,
        format!("worst {:+.1} % at {:.0} km/h ({abs_kind})", (p_worst.1 - 1.0) * 100.0, p_worst.0),
        format!("≥ −{abs_pct} % (LC_CAR_CHECK_ABS_PCT)"),
        "the ABS releases too much or too late for this tyre's peak slip",
    );
    rep.add(
        3,
        "AI ABS vs best constant pedal",
        Status::Info,
        format!("worst {:+.1} % at {:.0} km/h ({})", (a_worst.1 - 1.0) * 100.0, a_worst.0, psum.join(", ")),
        "pending the AI braking test's bound",
        "reported only until that bound lands",
    );

    // 4. Held turn at 80 and 180 km/h (70 % of top speed for a slow car)
    let fast: f64 = if top >= 220.0 { 180.0 } else { (0.7 * top).round() };
    let slow = 80.0f64.min((0.5 * top).round());
    for kmh in [slow, fast] {
        let (b, yaw, b_after) = key_turn(PhysicsModel::V4, &car, kmh);
        let (b3, _, _) = key_turn(PhysicsModel::V3, &car, kmh);
        let ok = b < 0.35 && b_after.abs() <= 0.10 && yaw.abs() <= 0.30;
        rep.check(
            4,
            format!("held turn {kmh:.0} km/h"),
            ok,
            format!("max β {b:.3}, let go: β {b_after:+.3}, yaw {yaw:+.3} rad/s (old physics β {b3:.3})"),
            "β < 0.35; straight again: |β| ≤ 0.10, |yaw| ≤ 0.30",
            "rear past its peak: too little rear grip or too much rear roll stiffness (check 7's springs first)",
        );
    }

    // 5. Step steer and a 1 Hz lane change
    let v5 = 120.0f64.min(0.6 * top);
    match step_steer(&car, v5 / 3.6, 0.4) {
        Some((t90, lag)) => rep.check(
            5,
            format!("step steer, lane change {v5:.0} km/h"),
            (0.005..=0.6).contains(&t90) && (-0.02..=0.3).contains(&lag),
            format!("0.4 g: 90 % in {:.0} ms; 1 Hz lane change lag {:.0} ms", t90 * 1e3, lag * 1e3),
            "90 % in 5-600 ms; lag −20 to 300 ms",
            "slow or no response: tyre relaxation (check 6), steering ratio or the rack's lag",
        ),
        None => rep.add(5, "step steer", Status::Fail, "0.4 g not reached", "0.4 g steady", "the car cannot hold 0.4 g at this speed: grip or steering lock"),
    }

    // 6. Tyre relaxation length at half, once and twice the static load. The old physics carries the tyre data's length
    // exactly (the brush model's at the load), so the same rig run on it is the reference. The rig holds the body, so
    // what it measures is the tyres' lag (and their suspension's), not the body's roll.
    let (lo, hi) = if kart { (0.02, 0.4) } else { (0.1, 0.7) };
    for (k, ld) in [(0.5, "0.5×"), (1.0, "1×"), (2.0, "2×")] {
        let c = car.relaxation_rig(k);
        let v4 = relaxation(&c, PhysicsModel::V4);
        let v3 = relaxation(&c, PhysicsModel::V3);
        let mut fails = false;
        let mut parts = Vec::new();
        for ax in 0..2 {
            let (d, data, _, settled) = v4[ax];
            let ratio = d / v3[ax].0;
            // Only the rig's ratio to the old physics' is the tyre's against its data (the rig adds the wheel's
            // compliance); the data's own length is held to the sanity range
            fails |= !(0.7..=1.4).contains(&ratio) || (k == 1.0 && data.is_some_and(|t| !(lo..=hi).contains(&t)));
            parts.push(format!(
                "{} {ratio:.2}× (rig: {:.0} mm, old physics {:.0} mm{}{})",
                if ax == 0 { "F" } else { "R" },
                d * 1e3,
                v3[ax].0 * 1e3,
                data.map_or_else(|| "; no brush data".to_string(), |t| format!("; tyre data {:.0} mm", t * 1e3)),
                match (settled, v3[ax].3) {
                    (true, true) => "",
                    (false, true) => "; V4's plateau over 4-6 lengths, its Fy/Fz not settled within 1 %",
                    (true, false) => "; the old physics' plateau over 4-6 lengths, its Fy/Fz not settled within 1 %",
                    (false, false) => "; both plateaus over 4-6 lengths, Fy/Fz not settled within 1 %",
                }
            ));
        }
        rep.check(
            6,
            format!("relaxation length {ld} load"),
            !fails,
            parts.join(", "),
            format!("0.7-1.4× the old physics on the same rig (it carries the data's length); the data's {:.0}-{:.0} mm at 1×", lo * 1e3, hi * 1e3),
            "the tyre's lateral force lags its slip: the carcass/belt compliance, or the tyre data's relaxation length",
        );
    }

    // 7. Wheel rate against the data at ride height and +25 mm
    for (ax, (sim, data, used, stated)) in wheel_rates(&car).into_iter().enumerate() {
        let r0 = sim[0] / data[0];
        let r25 = sim[1] / data[1];
        let ok = (r0 - 1.0).abs() <= 0.03 && (r25 - 1.0).abs() <= 0.03;
        let default_note = if stated { String::new() } else if used != 0.0 { format!("built-in rocker progression {used:.2}/m applied: the data states none") } else { "data states no progression".into() };
        rep.check(
            7,
            format!("wheel rate {}", if ax == 0 { "front" } else { "rear" }),
            ok,
            format!("{:.0} / {:.0} kN/m at 0 / +25 mm ({:+.1} % / {:+.1} % vs data){}", sim[0] / 1e3, sim[1] / 1e3, (r0 - 1.0) * 100.0, (r25 - 1.0) * 100.0, if default_note.is_empty() { String::new() } else { format!("; {default_note}") }),
            "±3 % of the data's springs × the progression it states",
            if !default_note.is_empty() && used != 0.0 { default_note.clone() } else { "a motion ratio or progression on top of the data's wheel rates".into() },
        );
    }

    // 8. Fresh against scrubbed tyres
    let v8 = if kart { 15.0 } else { 30.0 };
    let fresh = lateral_g(&car, v8, None);
    let scrubbed = lateral_g(&car, v8, Some(0.5));
    rep.add(8, "fresh vs scrubbed grip", Status::Info, format!("{fresh:.3} g fresh, {scrubbed:.3} g scrubbed ({:+.1} %) at {v8:.0} m/s", (fresh / scrubbed - 1.0) * 100.0), "information", "the green-tyre loss of V4's curing law");

    // 10 (before the laps, which plan on it). The V4 g-g-v table: stored, measured on this car, and what it does
    let stored = car.id.as_deref().and_then(ggv_table_v4);
    let own = match (car.id.as_deref(), stored) {
        (Some(id), Some(t)) => {
            let now = measured_on(&w0.cars()[0].vehicle, id);
            let key = ggv_table_v4_key(id);
            let i = t.speeds_ms.len() / 2;
            // Read as the table was: the open ramp, or the closed loop where the ramp spins the car short of its grip
            let (lat, how) = lateral_table_way(&car, t.speeds_ms[i]);
            let d = (lat / t.lat_g[i] - 1.0) * 100.0;
            rep.check(
                10,
                "V4 g-g-v table current",
                key == Some(now.as_str()) && d.abs() <= 1.0,
                format!("key {} (now {now}); lateral at {:.0} m/s {lat:.3} g ({how} read) vs table {:.3} ({d:+.2} %)", key.unwrap_or("none"), t.speeds_ms[i], t.lat_g[i]),
                "same key, within 1 %",
                "the car changed since its table was measured: re-measure (cargo test -p lc-ai --release --test v4_ggv_tables -- --ignored print)",
            );
            None
        }
        _ => {
            rep.add(10, "V4 g-g-v table", Status::Fail, "none stored", "a table measured on this car", "measure one (tests/v4_ggv_tables.rs print) and add it to ggv_tables_v4.rs; the laps below plan on one measured now");
            Some(table_now(&car, top))
        }
    };

    // 9. Three laps of the built-in ring after an out-lap: lap-time drift and tyre temperature against the compound's
    //    window. The ring is a circuit of its own length (no DRS or straight zones), so a hybrid's lap energy resets
    //    each lap as on any circuit; the timed laps start from the state a lap leaves the car in (its store settled),
    //    not from the spawn's
    let drift_pct = env_f("LC_CAR_CHECK_DRIFT_PCT", 2.0);
    let mut rw = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
    let track = ring();
    let s_n: Vec<f64> = (0..track.n).flat_map(|i| [i as f64 * track.ds, 0.0]).collect();
    let ring_json = json!({"lapLengthM": track.length_m, "drsZones": [], "straightZones": [], "brakeAheadM": []}).to_string();
    rw.load_ai_track(track);
    rw.load_ai_line(1, &s_n).expect("ring line");
    rw.load_circuit_json(&ring_json).expect("the ring's circuit JSON");
    let r = ai_laps(rw, &car, PLAN_GRIP, n_laps, 1, own);
    let window = {
        let c = &w0.cars()[0].vehicle;
        let t = &c.tyre_by_compound[c.tyre_index].1;
        [t[0].data.thermal_data.optimal_temp_c, t[1].data.thermal_data.optimal_temp_c]
    };
    match (&r.fault, r.laps.first(), r.laps.last(), r.temps.last()) {
        (None, Some(&l1), Some(&ln), Some(tl)) => {
            let d = (ln / l1 - 1.0) * 100.0;
            rep.check(9, format!("ring: lap {} vs lap 1", r.laps.len()), d <= drift_pct, format!("{l1:.2} → {ln:.2} s ({d:+.2} %)"), format!("≤ +{drift_pct} % (LC_CAR_CHECK_DRIFT_PCT)"), "the car slows lap on lap: tyres over their window, wear, a brake or engine temperature, or a hybrid's battery running down");
            let hot = (0..2).any(|ax| tl[ax] > window[ax][1] + 10.0);
            rep.check(
                9,
                "ring: tyre temperature",
                !hot,
                format!("last lap F {:.0} °C (window {:.0}-{:.0}), R {:.0} °C (window {:.0}-{:.0})", tl[0], window[0][0], window[0][1], tl[1], window[1][0], window[1][1]),
                "not over the window's top + 10 °C",
                "the tyres overheat: too much slip (balance, toe, pressure) or the thermal data",
            );
        }
        _ => rep.add(9, "ring laps", Status::Fail, r.fault.clone().unwrap_or_else(|| "no laps".into()), "laps", "the car did not lap the ring: see check 11's causes"),
    }

    // 11. A circuit: the AI alone
    let (brake_laps, source) = match circuit_spec.as_deref() {
        None => {
            rep.add(11, "circuit: AI lone laps", Status::Skip, "skipped: no circuit", "LC_CAR_CHECK_CIRCUIT", "give a circuit's track_data.json, collider and walls to run it");
            if reference.as_ref().is_some_and(|r| r["lap"].is_object()) {
                rep.add(1, "lap vs reference", Status::Skip, "skipped: no circuit", "a circuit", "the reference lap needs its circuit");
            }
            (r, "the ring".to_owned())
        }
        Some(spec) => {
            let (cw, grip, name) = circuit(spec);
            let r = ai_laps(cw, &car, grip, n_laps, 0, own);
            let best = r.laps.iter().copied().fold(f64::INFINITY, f64::min);
            let clean = r.fault.is_none() && r.exits.is_empty() && r.walls.is_empty() && r.spins.is_empty() && r.punctures.is_empty() && r.recoveries == 0;
            let fmt = |v: &[f64]| v.iter().map(|s| format!("{s:.0}")).collect::<Vec<_>>().join(",");
            rep.check(
                11,
                format!("circuit {name}"),
                clean,
                format!(
                    "laps {:?}; exits {} [{}], walls {} [{}], spins {} [{}], punctures {}, recoveries {}{}",
                    r.laps.iter().map(|t| format!("{t:.2}")).collect::<Vec<_>>(),
                    r.exits.len(),
                    r.exits.iter().map(|e| format!("s {:.0} {:.1} m", e.0, e.1)).collect::<Vec<_>>().join(", "),
                    r.walls.len(),
                    fmt(&r.walls),
                    r.spins.len(),
                    fmt(&r.spins),
                    r.punctures.len(),
                    r.recoveries,
                    r.fault.as_ref().map_or_else(String::new, |f| format!("; {f}"))
                ),
                "no exit, wall, spin, puncture, recovery or stop",
                "an exit at plan speed: the table or plan is optimistic there; a spin under brakes: entry balance; stuck: off into a wall",
            );
            if best.is_finite() {
                rep.add(11, "circuit: best lap vs plan lap", Status::Info, format!("{best:.2} s vs plan {:.2} s ({:.3}×) at plan grip {grip}", r.plan_lap_s, best / r.plan_lap_s), "information", "over 1.05: the driver cannot run its plan here");
                rep.add(11, "circuit: line guard active", Status::Info, format!("{:.1} s a lap", r.guard_s / r.laps.len().max(1) as f64), "information", "the guard slowing the car back onto its line");
                if let Some(l) = reference.as_ref().map(|r| &r["lap"]).filter(|l| l.is_object()) {
                    let want = l["seconds"].as_f64().unwrap_or(f64::NAN);
                    let tol = l["tolPct"].as_f64().unwrap_or(2.0);
                    let d = (best / want - 1.0) * 100.0;
                    let same = l["circuit"].as_str().is_some_and(|c| name.starts_with(c));
                    if same {
                        rep.check(1, "lap vs reference", d.abs() <= tol, format!("AI best {best:.2} s ({d:+.1} % vs {want:.2})"), format!("±{tol} %"), "grip, power or aero off the reference; or the AI not at the limit here (see best vs plan)");
                    } else {
                        rep.add(1, "lap vs reference", Status::Skip, "skipped: the reference lap is for another circuit", "same circuit", "give the reference's circuit");
                    }
                }
            }
            (r, name)
        }
    };

    // 12. Compare the lap temperatures with the start temperature used to measure the table.
    let temp_pct = env_f("LC_CAR_CHECK_BRAKE_TEMP_PCT", 3.0);
    // A table estimated for the lap planner cannot certify the stored braking data.
    let speeds = stored.map_or(&[][..], |t| t.speeds_ms);
    let start = w0.cars()[0].vehicle.brake_start_temp_c;
    rep.record(lap_braking(&brake_laps, &source, n_laps, speeds, start, temp_pct, |v, discs| table_brake_read(&car, v, discs)));

    let fails = rep.lines.iter().filter(|l| l.status == Status::Fail).count();
    println!("{} checks: {} PASS, {fails} FAIL, {} SKIP, {} INFO", rep.lines.len(), rep.lines.iter().filter(|l| l.status == Status::Pass).count(), rep.lines.iter().filter(|l| l.status == Status::Skip).count(), rep.lines.iter().filter(|l| l.status == Status::Info).count());
    if let Ok(p) = std::env::var("LC_CAR_CHECK_JSON") {
        let out = json!({
            "car": car.label,
            "identified": car.id,
            "physicsRevision": lc_sim::V4_PHYSICS_REVISION,
            "judgedAgainst": against,
            "checks": rep.lines.iter().map(|l| json!({"n": l.n, "name": l.name, "status": l.status.tag(), "measured": l.measured, "bound": l.bound, "hint": l.hint})).collect::<Vec<_>>(),
            "fails": fails,
        });
        std::fs::write(&p, serde_json::to_string_pretty(&out).expect("json")).unwrap_or_else(|e| panic!("{p}: {e}"));
    }
    assert!(fails == 0, "{}: {fails} check(s) failed", car.label);
}
