//! The V4 AI driver's braking on its own ABS ([`lc_ai::driver::ai_abs`]).
//!
//! - On a straight, told to slow from 60 to 30 m/s (a page cap), an AI-driven AMG GT3 brakes to the full and holds its
//!   line: within 0.3 m of it, its yaw rate within 0.05 rad/s (this test's own bounds).
//! - Steered into a turn and braked to the full (a trail-braking entry), the fronts stay at their peak slip, not locked,
//!   and the car keeps 80 % or more of its combined grip (its table's braking and cornering at grip 1, as an ellipse).
//! - In a straight stop at 25-65 m/s the ABS stops the AMG GT3 and the LC26 no more than 2 % short of their best
//!   constant pedal; with the fleet exported, two road cars too.

use std::path::PathBuf;

use lc_ai::driver::ai_abs;
use lc_ai::ggv_tables_v4::ggv_table_v4;
use lc_ai::planner::CarLimits;
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::world::FieldTargets;
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
use lc_sim::vehicle::VehicleInputs;

const DT: f64 = 0.002;
const G: f64 = 9.80665;
const CODE: u32 = 60;

/// Two 2 km straights joined by 150 m radius turns, 14 m wide.
fn long_stadium() -> AiTrack {
    const PI: f64 = core::f64::consts::PI;
    let (ls, rs, m) = (2000.0, 150.0, 1200u32);
    let length = 2.0 * ls + 2.0 * PI * rs;
    let arc = PI * rs;
    let points: Vec<CenterlineSample> = (0..m)
        .map(|i| {
            let u = f64::from(i) * length / f64::from(m);
            let (x, z) = if u < ls {
                (0.0, u)
            } else if u < ls + arc {
                let a = (u - ls) / rs;
                (rs - rs * det64::cos(a), ls + rs * det64::sin(a))
            } else if u < 2.0 * ls + arc {
                (2.0 * rs, ls - (u - ls - arc))
            } else {
                let a = (u - 2.0 * ls - arc) / rs;
                (rs + rs * det64::cos(a), -rs * det64::sin(a))
            };
            CenterlineSample { x, y: 0.0, z, width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&points, length).unwrap()
}

#[test]
fn full_ai_braking_on_a_straight_holds_its_line() {
    let track = long_stadium();
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track.clone());
    let line: Vec<f64> = (0..track.n).flat_map(|i| [f64::from(u32::try_from(i).unwrap()) * track.ds, 0.0]).collect();
    w.load_ai_line(1, &line).unwrap();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 200.0, track.heading_rad(200.0), 60.0).unwrap();
    w.set_field_car(0, true).unwrap();
    w.enable_ai_driver_on_line(0, 1, r#"{"skill": 1.0, "gripScale": 1.0}"#).unwrap();
    w.start_race(1, 1);
    let mut targets = FieldTargets { cap_ms: [f32::NAN; MAX_GRID_CARS], line_bias_m: [f32::NAN; MAX_GRID_CARS] };
    // Settled on its line at about 60 m/s
    targets.cap_ms[0] = 60.0;
    w.apply_field_command(&targets);
    let inp = [VehicleInputs::default(); MAX_GRID_CARS];
    for _ in 0..500 {
        w.step_500hz(&inp);
    }
    let v0 = w.cars()[0].vehicle.speed_ms();
    assert!(v0 > 57.0, "settled at {v0:.1} m/s");
    targets.cap_ms[0] = 30.0;
    w.apply_field_command(&targets);
    let (mut worst_n, mut worst_yaw, mut brake_sum, mut steps, mut hard) = (0.0f64, 0.0f64, 0.0, 0u32, 0u32);
    while w.cars()[0].vehicle.speed_ms() > 30.0 {
        w.step_500hz(&inp);
        let c = &w.cars()[0];
        worst_n = worst_n.max(c.road.lateral_m.abs());
        worst_yaw = worst_yaw.max(c.vehicle.angular_velocity.y.abs());
        if c.vehicle.speed_ms() > 40.0 {
            brake_sum += c.vehicle.last_inputs.brake;
            hard += 1;
        }
        steps += 1;
        assert!(steps < 2000, "still above 30 m/s after 4 s");
    }
    let t = f64::from(steps) * DT;
    let decel_g = (v0 - 30.0) / t / G;
    println!(
        "{v0:.1} -> 30 m/s in {t:.2} s ({decel_g:.2} g, mean brake above 40 m/s {:.2}): at most {worst_n:.3} m off its line, yaw rate at most {worst_yaw:.4} rad/s",
        brake_sum / f64::from(hard)
    );
    assert!(brake_sum / f64::from(hard) > 0.95, "not braked to the full above 40 m/s");
    assert!(worst_n <= 0.3, "{worst_n:.3} m off its line");
    assert!(worst_yaw <= 0.05, "yaw rate {worst_yaw:.4} rad/s");
}

/// A car settled at `v` on flat ground, its speed held on the pedals.
fn settled(code: u32, v: f64) -> SimWorld {
    let mut w = SimWorld::on_flat_ground();
    w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, v).unwrap();
    w.start_race(1, 1);
    let (mut i, mut inp) = (0.3, [VehicleInputs::default(); MAX_GRID_CARS]);
    for _ in 0..500 {
        let e = v - w.cars()[0].vehicle.speed_ms();
        i = (i + 0.4 * e * DT).clamp(-0.5, 1.0);
        let u = 0.15 * e + i + 0.2;
        (inp[0].throttle, inp[0].brake) = if u >= 0.0 { (u.min(1.0), 0.0) } else { (0.0, (-u).min(1.0)) };
        w.step_500hz(&inp);
    }
    w
}

/// The mean deceleration (g) from 0.15 s to 0.5 s after the pedal goes down, steered at `steer`: on the AI's ABS
/// (`pedal` `None`), or a constant pedal with no ABS. With `seen`, each step's front lock (slip over peak) and the car's
/// (longitudinal, lateral) acceleration over the window.
fn stop(w: &mut SimWorld, pedal: Option<f64>, steer: f64, mut seen: Option<&mut Vec<(f64, f64, f64)>>) -> f64 {
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let mut state = [1.0f64; 4];
    let mut v0 = 0.0;
    for k in 0..250 {
        let c = &w.cars()[0].vehicle;
        let speed = c.speed_ms();
        if k == 75 {
            v0 = speed;
        }
        let (vx, vz) = (c.velocity.x, c.velocity.z);
        inp[0] = VehicleInputs { steer, ..VehicleInputs::default() };
        match pedal {
            Some(b) => inp[0].brake = b,
            None => {
                inp[0].brake = 1.0;
                inp[0].brake_wheel_scale = Some(ai_abs(&mut state, &c.wheels, speed, c.model, DT));
            }
        }
        w.step_500hz(&inp);
        if k >= 75
            && let Some(s) = seen.as_deref_mut()
        {
            let c = &w.cars()[0].vehicle;
            let (ax, az) = ((c.velocity.x - vx) / DT, (c.velocity.z - vz) / DT);
            let (ux, uz) = (vx / speed, vz / speed);
            let lock = (0..2).map(|i| (-c.wheels[i].slip_ratio).max(0.0) / c.wheels[i].peak_brake_slip_ratio.max(0.02)).fold(0.0f64, f64::max);
            s.push((lock, -(ax * ux + az * uz), (ax * uz - az * ux).abs()));
        }
    }
    -(w.cars()[0].vehicle.speed_ms() - v0) / 0.35 / G
}

#[test]
fn braked_to_the_full_in_a_turn_the_fronts_stay_at_their_peak_and_keep_the_combined_grip() {
    let v = 35.0;
    let limits = CarLimits::new(ggv_table_v4("amg-gt3").expect("the AMG GT3 has a V4 table"), 1.0);
    let (bx, by) = (limits.braking(v, G), limits.lateral(v, G));
    let mut worst_lock = 0.0f64;
    let mut least_share = f64::INFINITY;
    for steer in [-0.12, -0.2, -0.3] {
    println!("steer {steer}:");
    let mut seen = Vec::new();
    let mut w = settled(VEHICLE_CODE_AMG_GT3, v);
    stop(&mut w, None, steer, Some(&mut seen));
    // 0.15-0.5 s in, averaged over 50 ms (the per-step accelerations ring with the suspension)
    for chunk in seen.chunks(25) {
        #[allow(clippy::cast_precision_loss)]
        let n = chunk.len() as f64;
        let (lock, ax, ay) = chunk.iter().fold((0.0, 0.0, 0.0), |a, c| (a.0 + c.0 / n, a.1 + c.1 / n, a.2 + c.2 / n));
        let share = ((ax / bx) * (ax / bx) + (ay / by) * (ay / by)).sqrt();
        println!("  front lock {lock:.2}, {:.2} g braking of {:.2}, {:.2} g cornering of {:.2}: {:.0} % of the ellipse", ax / G, bx / G, ay / G, by / G, 100.0 * share);
        worst_lock = worst_lock.max(lock);
        least_share = least_share.min(share);
    }
    }
    assert!(worst_lock < 1.2, "a front past its peak: {worst_lock:.2} of its peak slip");
    assert!(least_share >= 0.8, "only {:.0} % of its combined grip", 100.0 * least_share);
}

/// The AI's ABS stop against the best constant pedal (0.5 to 1 in 0.05 steps), at each speed: (speed, best, ABS).
fn stops(new: &dyn Fn(f64) -> SimWorld) -> Vec<(f64, f64, f64)> {
    [25.0, 35.0, 45.0, 55.0, 65.0]
        .iter()
        .map(|&v| {
            let best = (10..=20).map(|k| stop(&mut new(v), Some(f64::from(k) * 0.05), 0.0, None)).fold(0.0f64, f64::max);
            (v, best, stop(&mut new(v), None, 0.0, None))
        })
        .collect()
}

fn check(id: &str, rows: &[(f64, f64, f64)]) {
    for &(v, best, abs) in rows {
        let d = abs / best - 1.0;
        println!("{id:10} {v:4.0} m/s: best constant pedal {best:.3} g, AI ABS {abs:.3} g ({:+.1} %)", 100.0 * d);
        assert!(d >= -0.02, "{id} at {v} m/s: {:+.1} % short of its best constant pedal", 100.0 * d);
    }
}

#[test]
fn the_ai_abs_stops_within_two_percent_of_the_best_constant_pedal() {
    // Past it is fine: wheel by wheel the ABS can beat any one pedal (the LC26's by 7-10 %, its bias)
    check("amg-gt3", &stops(&|v| settled(VEHICLE_CODE_AMG_GT3, v)));
    check("lc26", &stops(&|v| settled(VEHICLE_CODE_LC26, v)));
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into).join("fleet");
    if !dir.is_dir() {
        assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", dir.display());
        println!("SKIP  road cars: fleet not exported here");
        return;
    }
    for id in ["liana", "vw-scirocco-gtx"] {
        let json = std::fs::read_to_string(dir.join(format!("{id}.json"))).unwrap();
        let new = |v: f64| {
            let mut w = SimWorld::on_flat_ground();
            w.register_car_config_json(CODE, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).unwrap();
            w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, v).unwrap();
            w.start_race(1, 1);
            let (mut i, mut inp) = (0.3, [VehicleInputs::default(); MAX_GRID_CARS]);
            for _ in 0..500 {
                let e = v - w.cars()[0].vehicle.speed_ms();
                i = (i + 0.4 * e * DT).clamp(-0.5, 1.0);
                let u = 0.15 * e + i + 0.2;
                (inp[0].throttle, inp[0].brake) = if u >= 0.0 { (u.min(1.0), 0.0) } else { (0.0, (-u).min(1.0)) };
                w.step_500hz(&inp);
            }
            w
        };
        check(id, &stops(&new));
    }
}
