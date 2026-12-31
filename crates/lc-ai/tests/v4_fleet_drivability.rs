//! The fleet on V4, car by car, the way a player drives it: settled at rest on flat ground and on a 5 % slope, with
//! the pose the renderer draws at the model's origin on the road; a flat-out standing start, a held keyboard turn at
//! 80 and 180 km/h and a stamp on the brakes through the player's driver layer (TC 3, TC2 4, ABS 3, the keyboard's
//! steering assist), the same run twice giving the same digest; and on the cars most prone to it, the throttle at
//! which the raw car, no aids, spins out of a half-lock 80 km/h corner on V4 against V3's. The held turn is also run
//! on V3, and V4 may slide no further and must straighten up as well.
//!
//! The cars are the fleet the generator exported (`$LC_SIM_ORACLE_DIR/fleet`, else `target/lc-sim-oracle/fleet`, as
//! `lc-sim`'s `v4_multiclass_calibration` reads them), registered on the world through `register_car_config_json`.
//! Without the export the suite skips, unless `LC_SIM_REQUIRE_FLEET` is set, which fails it instead; with it set all
//! 36 cars must be there. Release runs every scenario for its full length; debug (`cargo test` without `--release`)
//! runs them shorter and the power-on search on a coarser grid ([`Budget`]).

use std::path::PathBuf;

use lc_ai::SimWorld;
use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::abi::{self, CarPoseFrame, HudFrame, InputCommand, SAB_TOTAL_BYTES, hud_flag};
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::ground::{FlatGroundQuery, GroundHit, GroundQuery};

const DT: f64 = 0.002;

/// A failed check, kept so every car is tried before the test fails.
macro_rules! check {
    ($fails:expr, $cond:expr, $($msg:tt)+) => {
        let ok: bool = $cond;
        if !ok {
            $fails.push(format!($($msg)+));
        }
    };
}

/// Fails the test with every check that failed, one per line.
fn report(test: &str, fails: &[String]) {
    assert!(fails.is_empty(), "{test}: {} failed:\n  {}", fails.len(), fails.join("\n  "));
}
/// The code the suite registers each fleet car under.
const CODE: u32 = 60;
/// The driver layer's semi-pro preset: TC 3, TC2 4, ABS 3, the keyboard's steering assist.
const SEMI_PRO: &str = r#"{"enabled": true, "tc_level": 3, "tc2_level": 4, "abs_level": 3}"#;
/// The cars whose raw power-on limit is held to V3's.
const POWER_ON_CARS: [&str; 9] = ["lc26", "lc25", "amg-gt3", "lc-lmdh", "audi-r8-hit", "mtr-496r", "vanwall-680", "cat04", "chaparral-2d-67"];

/// Cars hidden from players (`CARS_ON_HOLD`, `src/lib/cars/cars-on-hold.ts`) whose held turn is measured and printed but
/// not held to V3's slide. One comes off this list before it comes off that one.
///
/// None now. The Legends car's β 0.194 rad on a key held at 180 km/h (0.150 allowed) came of its rear axle: on one that is
/// solid it is 0.085.
const HELD_CARS: [&str; 0] = [];

/// How long the scenarios run: release in full, debug shorter.
struct Budget {
    settle_s: f64,
    launch_s: f64,
    turn_s: f64,
    brake_s: f64,
    /// The power-on search stops when its bracket is this narrow.
    power_on_tol: f64,
}

const BUDGET: Budget = if cfg!(debug_assertions) {
    Budget { settle_s: 1.0, launch_s: 1.2, turn_s: 0.8, brake_s: 2.0, power_on_tol: 0.04 }
} else {
    Budget { settle_s: 2.0, launch_s: 3.0, turn_s: 1.5, brake_s: 6.0, power_on_tol: 0.01 }
};

fn steps(secs: f64) -> u32 {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let n = (secs / DT).round() as u32;
    n
}

fn fleet_dir() -> Option<PathBuf> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into)
        .join("fleet");
    if dir.is_dir() {
        Some(dir)
    } else {
        assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", dir.display());
        None
    }
}

/// The fleet's cars, `(id, config JSON)`, sorted by id; `None` when it is not exported here.
fn fleet() -> Option<Vec<(String, String)>> {
    let Some(dir) = fleet_dir() else {
        println!("SKIP  fleet: not exported here");
        return None;
    };
    let mut cars: Vec<(String, String)> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .map(|p| (p.file_stem().unwrap().to_string_lossy().into_owned(), std::fs::read_to_string(&p).unwrap()))
        .collect();
    cars.sort();
    if std::env::var_os("LC_SIM_REQUIRE_FLEET").is_some() {
        assert_eq!(cars.len(), 36, "the fleet is 36 cars");
    }
    Some(cars)
}

fn config(id: &str, json: &str) -> CarPhysicsConfig {
    CarPhysicsConfig::from_json_str(json).unwrap_or_else(|e| panic!("{id}: {e:?}"))
}

/// A flat-ground world with the car registered under its id, as the game's envelope does (so V4 gives it its own
/// values), and spawned at grid place 0, its driver layer `aids`.
fn world(model: PhysicsModel, id: &str, json: &str, speed_ms: f64, aids: Option<&str>) -> SimWorld {
    let mut w = SimWorld::on_flat_ground().with_physics_model(model);
    w.register_car_config_json(CODE, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).unwrap_or_else(|e| panic!("{id}: {e}"));
    if let Some(a) = aids {
        w.set_driver_aids(0, a).unwrap_or_else(|e| panic!("{id}: {e}"));
    }
    w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, speed_ms).unwrap_or_else(|e| panic!("{id}: {e}"));
    assert_eq!(w.v4_calibration(0).and_then(|k| k.physics_model.as_deref()), Some(id), "{id}: known by its physics model");
    w
}

/// The player's input frame through the shared image, as the page writes it.
struct Frame {
    sab: Vec<u8>,
}

impl Frame {
    fn new() -> Self {
        Self { sab: vec![0u8; SAB_TOTAL_BYTES] }
    }

    /// One 0.05 s call of `w.step_sab_image` with the player's pedals and keyboard steer.
    fn step(&mut self, w: &mut SimWorld, throttle: f32, brake: f32, kb_steer: f32) {
        let mut cmd = InputCommand::zeroed();
        cmd.throttle = throttle;
        cmd.brake = brake;
        cmd.steer = kb_steer;
        cmd.kb_steer = kb_steer;
        cmd.write_le(&mut self.sab[abi::sab_cmd_offset(0)..]);
        w.step_sab_image(&mut self.sab, 25).expect("steps");
    }

    fn pose(&self) -> CarPoseFrame {
        CarPoseFrame::read_le(&self.sab[abi::sab_pose_offset(0, 0)..])
    }

    fn hud(&self) -> HudFrame {
        HudFrame::read_le(&self.sab[abi::sab_hud_offset(0)..])
    }
}

fn fwd(c: &VehiclePhysics) -> f64 {
    c.velocity.dot(c.ez)
}

/// The body's slip angle, rad (0 below walking pace).
fn beta(c: &VehiclePhysics) -> f64 {
    det64::atan2(c.velocity.dot(c.ex), fwd(c).abs().max(0.5))
}

fn finite(c: &VehiclePhysics) -> bool {
    [c.position.x, c.position.y, c.position.z, c.velocity.x, c.velocity.y, c.velocity.z, c.angular_velocity.y].iter().all(|v| v.is_finite())
}

/// A plane rising `slope` per metre along +z, which the tyres envelope as they would a collider.
struct Slope {
    slope: f64,
    flat: FlatGroundQuery,
}

impl GroundQuery for Slope {
    fn query(&self, x: f64, z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
        let h = self.slope * z;
        if h > probe_y {
            return false;
        }
        self.flat.query(x, z, 1e9, out);
        let n = det64::sqrt(1.0 + self.slope * self.slope);
        out.height = h;
        out.nx = 0.0;
        out.ny = 1.0 / n;
        out.nz = -self.slope / n;
        true
    }

    fn smooth(&self) -> bool {
        false
    }

    fn stateless(&self) -> bool {
        true
    }
}

fn raw_car(cfg: &CarPhysicsConfig, model: PhysicsModel, v0: f64, g: &dyn GroundQuery) -> VehiclePhysics {
    let mut o = VehiclePhysicsOptions::new(cfg.clone());
    o.model = model;
    let mut c = VehiclePhysics::new(o);
    c.reset(0.0, 0.0, 0.0, v0, false, g, None);
    c
}

#[test]
fn every_car_settles_at_rest_with_its_pose_on_the_road() {
    let Some(cars) = fleet() else { return };
    let mut fails = Vec::new();
    for (id, json) in &cars {
        // Flat: through the world and the shared image, the pose the renderer gets
        let mut w = world(PhysicsModel::V4, id, json, 0.0, None);
        let mut f = Frame::new();
        let mut last_y = f64::NAN;
        for _ in 0..steps(BUDGET.settle_s) / 25 {
            last_y = f.pose().pos[1];
            f.step(&mut w, 0.0, 1.0, 0.0);
        }
        let c = &w.cars()[0].vehicle;
        let y = f.pose().pos[1];
        let w_abs = det64::sqrt(c.angular_velocity.dot(c.angular_velocity));
        println!("{id:<18} flat: |v| {:.4} m/s, |ω| {w_abs:.4} rad/s, pose y {y:+.4} m (moved {:+.5} m in the last 0.05 s)", c.speed_ms(), y - last_y);
        assert!(finite(c), "{id}: not finite at rest");
        check!(fails, c.speed_ms() < 0.05 && w_abs < 0.05, "{id}: still moving on flat ground ({} m/s, {w_abs} rad/s)", c.speed_ms());
        check!(fails, y.abs() < 0.15, "{id}: the model origin sits {y} m off the road");
        check!(fails, (y - last_y).abs() < 1e-3, "{id}: the pose still moves {} m per 0.05 s", y - last_y);

        // 5 % up a slope, the brakes on: held where it stands, the origin on the slope's surface
        let g = Slope { slope: 0.05, flat: FlatGroundQuery::new(0.0) };
        let env = VehicleEnv::ground(&g);
        let mut c = raw_car(&config(id, json), PhysicsModel::V4, 0.0, &g);
        let brake = VehicleInputs { brake: 1.0, ..VehicleInputs::default() };
        let z0 = c.position.z;
        for _ in 0..steps(BUDGET.settle_s) {
            c.step(DT, &brake, &env);
        }
        let m = c.model_position;
        let above = m.y - 0.05 * m.z;
        let w_abs = det64::sqrt(c.angular_velocity.dot(c.angular_velocity));
        println!("{id:<18} 5 %: |v| {:.4} m/s, |ω| {w_abs:.4} rad/s, crept {:+.4} m, origin {above:+.4} m off the slope", c.speed_ms(), c.position.z - z0);
        assert!(finite(&c), "{id}: not finite on the slope");
        check!(fails, c.speed_ms() < 0.05 && w_abs < 0.05, "{id}: still moving on the slope ({} m/s, {w_abs} rad/s)", c.speed_ms());
        check!(fails, (c.position.z - z0).abs() < 0.1, "{id}: crept {} m down the slope", c.position.z - z0);
        check!(fails, above.abs() < 0.15, "{id}: the model origin sits {above} m off the slope");
    }
    report("every_car_settles_at_rest_with_its_pose_on_the_road", &fails);
}

#[test]
fn every_car_launches_flat_out_through_the_aids_without_yawing() {
    let Some(cars) = fleet() else { return };
    let mut fails = Vec::new();
    for (id, json) in &cars {
        let mut w = world(PhysicsModel::V4, id, json, 0.0, Some(SEMI_PRO));
        let mut f = Frame::new();
        let (mut yaw_max, mut beta_max, mut tc_lit) = (0.0f64, 0.0f64, false);
        for _ in 0..steps(BUDGET.launch_s) / 25 {
            f.step(&mut w, 1.0, 0.0, 0.0);
            let c = &w.cars()[0].vehicle;
            assert!(finite(c), "{id}: not finite on the launch");
            yaw_max = yaw_max.max(c.angular_velocity.y.abs());
            if fwd(c) > 3.0 {
                beta_max = beta_max.max(beta(c).abs());
            }
            tc_lit |= f.hud().flag_bits & hud_flag::TC_ACTIVE != 0;
        }
        let v = w.cars()[0].vehicle.speed_ms() * 3.6;
        println!("{id:<18} launch {:.1} s: {v:5.1} km/h, |yaw rate| ≤ {yaw_max:.3} rad/s, |β| ≤ {beta_max:.3}, TC lit {tc_lit}", BUDGET.launch_s);
        check!(fails, yaw_max < 1.0, "{id}: yawed at {yaw_max} rad/s on a straight launch");
        check!(fails, beta_max < 0.15, "{id}: slid to β {beta_max} on a straight launch");
        // 15 km/h by 3 s (the kart's clutch takes up slowest)
        check!(fails, v > 5.0 * BUDGET.launch_s, "{id}: only {v} km/h after {} s flat out", BUDGET.launch_s);
    }
    report("every_car_launches_flat_out_through_the_aids_without_yawing", &fails);
}

/// A held right key at `kmh` through the aids, throttle 0.3, then let go: the mean yaw rate while held, the largest
/// slip angle over the run, and the yaw rate and slip angle once let go.
struct Turn {
    rack: f64,
    yaw_mean: f64,
    beta_max: f64,
    yaw_after: f64,
    beta_after: f64,
}

fn key_turn(model: PhysicsModel, id: &str, json: &str, kmh: f64) -> Turn {
    let mut w = world(model, id, json, kmh / 3.6, Some(SEMI_PRO));
    let mut f = Frame::new();
    let (mut beta_max, mut yaw_sum, mut n) = (0.0f64, 0.0f64, 0u32);
    for _ in 0..steps(BUDGET.turn_s) / 25 {
        f.step(&mut w, 0.3, 0.0, 1.0);
        let c = &w.cars()[0].vehicle;
        assert!(finite(c), "{id} {kmh} {model:?}: not finite in the turn");
        beta_max = beta_max.max(beta(c).abs());
        yaw_sum += c.angular_velocity.y;
        n += 1;
    }
    let rack = w.cars()[0].last_steer;
    for _ in 0..steps(BUDGET.turn_s) / 25 {
        f.step(&mut w, 0.3, 0.0, 0.0);
        let c = &w.cars()[0].vehicle;
        assert!(finite(c), "{id} {kmh} {model:?}: not finite on the way out");
        beta_max = beta_max.max(beta(c).abs());
    }
    let c = &w.cars()[0].vehicle;
    Turn { rack, yaw_mean: yaw_sum / f64::from(n), beta_max, yaw_after: c.angular_velocity.y, beta_after: beta(c) }
}

#[test]
fn every_car_turns_right_on_a_held_key_and_recovers() {
    let Some(cars) = fleet() else { return };
    let mut fails = Vec::new();
    for (id, json) in &cars {
        for kmh in [80.0, 180.0] {
            let v4 = key_turn(PhysicsModel::V4, id, json, kmh);
            let v3 = key_turn(PhysicsModel::V3, id, json, kmh);
            println!(
                "{id:<18} {kmh:>3} km/h: rack {:.3}, mean yaw {:+.3} rad/s, |β| ≤ {:.3} (V3 {:.3}); let go: yaw {:+.3}, β {:+.3} (V3 {:+.3}, {:+.3})",
                v4.rack, v4.yaw_mean, v4.beta_max, v3.beta_max, v4.yaw_after, v4.beta_after, v3.yaw_after, v3.beta_after
            );
            // Right is − yaw about +y
            check!(fails, v4.yaw_mean < -0.05, "{id} {kmh}: mean yaw {} on a right turn", v4.yaw_mean);
            // No spin, and no more slide than V3's on the same run
            check!(fails, v4.beta_max < 0.35, "{id} {kmh}: spun (β {})", v4.beta_max);
            let bound = v3.beta_max.max(0.1) + 0.05;
            if HELD_CARS.contains(&id.as_str()) {
                println!("HELD  {id} {kmh} km/h: |β| ≤ {:.3} rad, {bound:.3} allowed, not held to the bound", v4.beta_max);
            } else {
                check!(fails, v4.beta_max <= bound, "{id} {kmh}: slid to β {} where V3 reached {}", v4.beta_max, v3.beta_max);
            }
            // Straightened up once let go, as well as V3 does
            check!(
                fails,
                v4.beta_after.abs() <= v3.beta_after.abs().max(0.05) + 0.05 && v4.yaw_after.abs() <= v3.yaw_after.abs().max(0.2) + 0.1,
                "{id} {kmh}: did not recover (yaw {}, β {}; V3 {}, {})",
                v4.yaw_after,
                v4.beta_after,
                v3.yaw_after,
                v3.beta_after
            );
        }
    }
    report("every_car_turns_right_on_a_held_key_and_recovers", &fails);
}

#[test]
fn every_car_stops_straight_on_abs() {
    let Some(cars) = fleet() else { return };
    let mut fails = Vec::new();
    for (id, json) in &cars {
        let mut w = world(PhysicsModel::V4, id, json, 150.0 / 3.6, Some(SEMI_PRO));
        let mut f = Frame::new();
        let (mut lock, mut beta_max, mut abs_lit, mut t) = (0.0f64, 0.0f64, false, 0.0);
        while t < BUDGET.brake_s && w.cars()[0].vehicle.speed_ms() > 5.0 {
            f.step(&mut w, 0.0, 1.0, 0.0);
            t += 0.05;
            let c = &w.cars()[0].vehicle;
            assert!(finite(c), "{id}: not finite under braking");
            if c.speed_ms() > 10.0 {
                lock = lock.max(-c.wheels[0].slip_ratio).max(-c.wheels[1].slip_ratio);
                beta_max = beta_max.max(beta(c).abs());
            }
            abs_lit |= f.hud().flag_bits & hud_flag::ABS_ACTIVE != 0;
        }
        let v = w.cars()[0].vehicle.speed_ms() * 3.6;
        println!("{id:<18} ABS 3 from 150 km/h: {v:5.1} km/h after {t:.2} s, front lock ≤ {lock:.3}, |β| ≤ {beta_max:.3}, ABS lit {abs_lit}");
        check!(fails, lock < 0.3, "{id}: the fronts reached slip {lock} on ABS 3");
        check!(fails, beta_max < 0.05, "{id}: slewed to β {beta_max} under braking");
    }
    report("every_car_stops_straight_on_abs", &fails);
}

#[test]
fn the_same_run_twice_gives_the_same_digest_with_the_aids_on() {
    let Some(cars) = fleet() else { return };
    let mut fails = Vec::new();
    let run = |id: &str, json: &str| {
        let mut w = world(PhysicsModel::V4, id, json, 25.0, Some(SEMI_PRO));
        let mut f = Frame::new();
        for k in 0..20 {
            // Flat out, a key either way, then the brakes
            let (th, br, st) = match k {
                0..=7 => (1.0, 0.0, if k % 4 < 2 { 1.0 } else { -1.0 }),
                8..=13 => (0.6, 0.0, 0.0),
                _ => (0.0, 1.0, 0.0),
            };
            f.step(&mut w, th, br, st);
        }
        (w.state_sha256_hex(), f.sab)
    };
    for (id, json) in &cars {
        let (a, sab_a) = run(id, json);
        let (b, sab_b) = run(id, json);
        check!(fails, a == b, "{id}: two runs gave two digests");
        check!(fails, sab_a == sab_b, "{id}: two runs wrote two images");
    }
    println!("{} cars: 1 s of keys and pedals through the aids, twice, one digest each", cars.len());
    report("the_same_run_twice_gives_the_same_digest_with_the_aids_on", &fails);
}

/// How far (rad) the raw car swings with the wheel held where it corners at four fifths of its best at `kmh`, on 30 % of
/// the brake for 1.5 s. `None`: it can't hold the speed, or spins before the brake.
fn brake_in_a_corner(id: &str, json: &str, kmh: f64) -> Option<f64> {
    let v = kmh / 3.6;
    let run = |w: &mut SimWorld, steer: f64, brake: f64| {
        let speed = fwd(&w.cars()[0].vehicle);
        let throttle = if brake > 0.0 { 0.0 } else { (0.8 * (v - speed)).clamp(0.0, 1.0) };
        w.step_500hz(&[VehicleInputs { throttle, brake, steer, ..VehicleInputs::default() }; lc_ai::MAX_GRID_CARS]);
        let c = &w.cars()[0].vehicle;
        (c.angular_velocity.y.abs() * fwd(c), beta(c).abs())
    };
    // The wheel wound on over 12 s: its best cornering, and where it first reaches four fifths of that
    let mut w = world(PhysicsModel::V4, id, json, v, None);
    let mut turned: Vec<(f64, f64)> = Vec::new();
    let mut corner = 0.0;
    for k in 0..steps(12.0) {
        let steer = f64::from(k) / f64::from(steps(12.0));
        let (ay, slide) = run(&mut w, steer, 0.0);
        corner += 0.02 * (ay - corner);
        if slide > 0.2 {
            break;
        }
        turned.push((steer, corner));
    }
    let best = turned.iter().fold(0.0, |a: f64, t| a.max(t.1));
    let steer = turned.iter().find(|t| t.1 >= 0.8 * best)?.0;
    let mut w = world(PhysicsModel::V4, id, json, v, None);
    for _ in 0..steps(4.0) {
        let (_, slide) = run(&mut w, steer, 0.0);
        if slide > 0.2 {
            return None;
        }
    }
    Some((0..steps(1.5)).map(|_| run(&mut w, steer, 0.3).1).fold(0.0, f64::max))
}

/// The cars that swung round on a light brake in a corner, no aids, and at what speed (km/h).
const BRAKED_IN_A_CORNER: &[(&str, f64)] = &[("euronascar", 140.0)];

#[test]
fn a_light_brake_in_a_corner_does_not_swing_the_raw_car_round() {
    let Some(cars) = fleet() else { return };
    let mut fails = Vec::new();
    for &(id, kmh) in BRAKED_IN_A_CORNER {
        let Some((_, json)) = cars.iter().find(|(c, _)| c == id) else {
            assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "{id} is not in the fleet");
            continue;
        };
        let swing = brake_in_a_corner(id, json, kmh);
        println!("{id:<18} {kmh} km/h, 30 % brake at four fifths of its cornering: {swing:.3?} rad");
        check!(fails, swing.is_some_and(|b| b < 0.14), "{id} at {kmh} km/h: {swing:?} rad");
    }
    report("a_light_brake_in_a_corner_does_not_swing_the_raw_car_round", &fails);
}

/// The lowest throttle at which the raw car, tyres warm, spins (|β| > 0.35 rad) out of a half-lock corner entered at
/// 80 km/h within 2.6 s; `None` when it holds on at full throttle.
fn power_on_limit(cfg: &CarPhysicsConfig, model: PhysicsModel) -> Option<f64> {
    let g = Slope { slope: 0.0, flat: FlatGroundQuery::new(0.0) };
    let env = VehicleEnv::ground(&g);
    let spins = |throttle: f64| {
        let mut c = raw_car(cfg, model, 80.0 / 3.6, &g);
        c.set_uniform_tyre_temps(80.0);
        let inp = VehicleInputs { throttle, steer: 0.5, ..VehicleInputs::default() };
        (0..1300).any(|_| {
            c.step(DT, &inp, &env);
            fwd(&c) > 3.0 && beta(&c).abs() > 0.35
        })
    };
    if !spins(1.0) {
        return None;
    }
    if spins(0.0) {
        return Some(0.0);
    }
    let (mut lo, mut hi) = (0.0, 1.0);
    while hi - lo > BUDGET.power_on_tol {
        let mid = 0.5 * (lo + hi);
        if spins(mid) {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    Some(hi)
}

#[test]
fn the_raw_power_on_limit_on_v4_holds_v3s() {
    let Some(cars) = fleet() else { return };
    let mut fails = Vec::new();
    for id in POWER_ON_CARS {
        let Some((_, json)) = cars.iter().find(|(c, _)| c == id) else {
            assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "{id} is not in the fleet");
            continue;
        };
        let mut cfg = config(id, json);
        // Both on a combined-slip exponent of 2, where their tyres slide alike. Over it V3's sliding tyre has more than
        // its friction on a diagonal (3.5 % on the 496R, 4.5 % on the Vanwall) and V4's has not, so the 496R's own tyre
        // spins from 0.375 on V4 and 0.430 on V3, and from 0.383 on V3 with that one line corrected
        for c in cfg.tyre_compounds.values_mut() {
            c.model_data.combined_exponent = Some(2.0);
            if let Some(m) = c.rear_override.as_mut().and_then(|r| r.model_data.as_mut()) {
                m.combined_exponent = Some(2.0);
            }
        }
        let v3 = power_on_limit(&cfg, PhysicsModel::V3);
        let v4 = power_on_limit(&cfg, PhysicsModel::V4);
        let fmt = |x: Option<f64>| x.map_or_else(|| "holds".to_owned(), |t| format!("{t:.3}"));
        println!("{id:<18} spins from throttle: V3 {}, V4 {}", fmt(v3), fmt(v4));
        let (Some(v3), Some(v4)) = (v3, v4) else {
            check!(fails, v4.is_none() || v3.is_some(), "{id}: V4 spins at {v4:?} where V3 holds on");
            continue;
        };
        check!(fails, v4 > 0.0, "{id}: V4 spins off the throttle");
        // Within 0.025 throttle of V3's limit (and the search's own step), not the 0.4 of a single probe
        check!(fails, v4 >= v3 - 0.025 - BUDGET.power_on_tol, "{id}: V4 spins from {v4}, V3 from {v3}");
    }
    report("the_raw_power_on_limit_on_v4_holds_v3s", &fails);
}

