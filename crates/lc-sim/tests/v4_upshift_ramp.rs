//! V4: after an up-shift's cut a dog box's control unit gives the drive back over a ramp
//! (`VehiclePhysics::v4_upshift_ramp_s`), so the engine's own spin and its full torque don't reach the driven tyres
//! together. A seamless box, a driver who lifts and V3 keep what they had.

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26, builtin_car};
use lc_sim::v4::driveline_v4::UPSHIFT_RAMP_S;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{FIXED_DT, VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

/// Rolling in 2nd, flat out next, its control unit giving the drive back over `ramp_s`.
fn car(code: u32, model: PhysicsModel, speed_ms: f64, ramp_s: f64, lift: Option<bool>) -> VehiclePhysics {
    let mut cfg = CarPhysicsConfig::from_json_str(builtin_car(code).unwrap().json).unwrap();
    if lift.is_some() {
        cfg.gearbox.upshift_cut_lift = lift;
    }
    let mut options = VehiclePhysicsOptions::new(cfg);
    options.model = model;
    let mut c = VehiclePhysics::new(options);
    c.v4_upshift_ramp_s = ramp_s;
    c.reset(0.0, 0.0, 0.0, speed_ms, false, &FlatGroundQuery::new(0.0), None);
    c.gear = 2;
    c.auto_shift = true;
    c.auto_clutch = true;
    c
}

fn step(c: &mut VehiclePhysics) {
    let ground = FlatGroundQuery::new(0.0);
    let inputs = VehicleInputs { throttle: 1.0, ..VehicleInputs::default() };
    c.step(FIXED_DT, &inputs, &VehicleEnv::ground(&ground));
}

/// What the engine drove with over the last step (N·m at the crank).
fn crank_nm(c: &VehiclePhysics) -> f64 {
    c.ice_mechanical_power_w / c.engine_omega
}

/// The AMG flat out into 3rd: when its engine drives again after the cut and when it gives all it has (s after the
/// cut), and the driven tyres' slip over the 50 ms after the cut, the mean of the tyre that slips most. (The peak comes
/// a step or two before that, in the gear with the spark still cut: it is the engine's own spin, and no ramp takes it.)
fn into_third(ramp_s: f64) -> (f64, f64, f64) {
    let mut c = car(VEHICLE_CODE_AMG_GT3, PhysicsModel::V4, 32.0, ramp_s, None);
    let cut_s = c.config.gearbox.upshift_cut_s.unwrap();
    let neutral_s = c.config.gearbox.upshift_neutral_s.unwrap();
    let (mut drives, mut whole, mut slip, mut n) = (f64::NAN, f64::NAN, 0.0f64, 0.0f64);
    for _ in 0..4000 {
        step(&mut c);
        if c.gear != 3 {
            continue;
        }
        let full_nm = c.luts.power.evaluate(c.rpm()) * 1000.0 / c.engine_omega;
        if c.since_upshift_s > cut_s && c.since_upshift_s <= cut_s + 0.05 {
            slip += c.driven_wheels.iter().fold(0.0, |m: f64, &i| m.max(c.wheels[i].slip_ratio));
            n += 1.0;
        }
        if crank_nm(&c) > 0.0 && drives.is_nan() {
            drives = c.since_upshift_s - cut_s;
        }
        if crank_nm(&c) > 0.95 * full_nm && whole.is_nan() {
            whole = c.since_upshift_s - cut_s;
        }
        if c.since_upshift_s > neutral_s + 0.3 {
            return (drives, whole, slip / n);
        }
    }
    panic!("no up-shift");
}

#[test]
fn the_drive_comes_back_over_the_ramp() {
    let (_, at_once, before) = into_third(0.0);
    let (drives, whole, after) = into_third(UPSHIFT_RAMP_S);
    println!("whole {at_once:.3} s after the cut without a ramp, {whole:.3} with it; the slip after the cut {before:.3} and {after:.3}");
    assert!(at_once < 0.01, "{at_once}");
    assert!(drives > 0.0 && drives < 0.5 * UPSHIFT_RAMP_S, "{drives}");
    assert!((whole - UPSHIFT_RAMP_S).abs() < 0.02, "{whole}");
    assert!(after < 0.7 * before, "{after} against {before}");
}

/// Four seconds flat out from 2nd, through its up-shifts: the gear it ends in and the speed, engine and wheel speeds.
fn run(code: u32, model: PhysicsModel, ramp_s: f64, lift: Option<bool>) -> (i32, [u64; 6]) {
    let mut c = car(code, model, 32.0, ramp_s, lift);
    for _ in 0..2000 {
        step(&mut c);
    }
    let w = |i: usize| c.wheels[i].omega.to_bits();
    (c.gear, [c.velocity.length().to_bits(), c.engine_omega.to_bits(), w(0), w(1), w(2), w(3)])
}

#[test]
fn a_seamless_box_a_driver_who_lifts_and_v3_have_no_ramp() {
    for (code, model, lift) in [
        (VEHICLE_CODE_LC26, PhysicsModel::V4, None),
        (VEHICLE_CODE_AMG_GT3, PhysicsModel::V4, Some(true)),
        (VEHICLE_CODE_AMG_GT3, PhysicsModel::V3, None),
    ] {
        let short = run(code, model, 0.0, lift);
        assert!(short.0 > 2, "no up-shift");
        assert_eq!(short, run(code, model, 0.5, lift), "car {code} on {model:?}");
    }
    assert_ne!(run(VEHICLE_CODE_AMG_GT3, PhysicsModel::V4, 0.0, None), run(VEHICLE_CODE_AMG_GT3, PhysicsModel::V4, 0.5, None));
}

/// The engine's torque (N·m) `after_s` seconds from now, flat out.
fn drive_after(c: &mut VehiclePhysics, after_s: f64) -> f64 {
    for _ in 0..(after_s / FIXED_DT) as usize {
        step(c);
    }
    crank_nm(c)
}

#[test]
fn a_launch_and_a_down_shift_inside_the_ramp_have_none() {
    // Out of neutral into 1st: nothing to spin down
    let mut c = car(VEHICLE_CODE_AMG_GT3, PhysicsModel::V4, 15.0, 1.0, None);
    c.auto_shift = false;
    c.gear = 0;
    assert!(c.request_shift(1, false));
    assert!(drive_after(&mut c, 0.2) > 200.0);

    // Up into 4th and back at once: the blip and the drive after it don't wait for the up-shift's ramp
    let mut c = car(VEHICLE_CODE_AMG_GT3, PhysicsModel::V4, 40.0, 1.0, None);
    c.auto_shift = false;
    c.gear = 3;
    assert!(c.request_shift(4, false));
    let held = drive_after(&mut c, 0.2);
    assert!(held < 150.0, "in the ramp: {held}");
    assert!(c.request_shift(3, false));
    let back = drive_after(&mut c, 0.3);
    assert!(back > 300.0, "after the down-shift: {back}");
}
