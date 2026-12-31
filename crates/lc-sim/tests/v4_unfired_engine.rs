//! V4: an engine with its throttle open and its spark cut drags (`driveline_v4::open_throttle_drag_nm`): between gears on
//! an up-shift, under the traction control's cut and on the limiter. V3 lets it spin on at its speed, as the TS sim, and
//! so does V4 in a car without a dog box (`VehiclePhysics::v4_dog_box`).

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26, builtin_car};
use lc_sim::v4::driveline_v4::{PUMPING_SHARE, open_throttle_drag_nm};
use lc_sim::vehicle::helpers::REV_LIMITER_BAND;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{FIXED_DT, VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

/// The AMG GT3's V8 (L).
const SIZE_L: f64 = 6.2;

fn amg(model: PhysicsModel, speed_ms: f64, gear: i32) -> VehiclePhysics {
    let cfg = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    let mut options = VehiclePhysicsOptions::new(cfg);
    options.model = model;
    let mut c = VehiclePhysics::new(options);
    c.v4_engine_size_l = Some(SIZE_L);
    c.reset(0.0, 0.0, 0.0, speed_ms, false, &FlatGroundQuery::new(0.0), None);
    c.gear = gear;
    c
}

fn step(c: &mut VehiclePhysics, inputs: &VehicleInputs) {
    let ground = FlatGroundQuery::new(0.0);
    c.step(FIXED_DT, inputs, &VehicleEnv::ground(&ground));
}

fn flat_out() -> VehicleInputs {
    VehicleInputs { throttle: 1.0, ..VehicleInputs::default() }
}

/// What the AMG's engine drags at `rpm` with its throttle open (N·m).
fn drag_nm(c: &VehiclePhysics, rpm: f64) -> f64 {
    open_throttle_drag_nm(c.luts.coast.evaluate(rpm), Some(SIZE_L))
}

#[test]
fn the_open_throttle_takes_the_pumping_off() {
    // One bar over 3.0 L each two turns is 23.9 N·m
    assert!((open_throttle_drag_nm(110.0, Some(3.0)) - 86.13).abs() < 0.01);
    assert_eq!(open_throttle_drag_nm(100.0, None), 100.0 - PUMPING_SHARE * 100.0);
    assert_eq!(open_throttle_drag_nm(20.0, Some(6.2)), 0.0, "it never drives");
}

/// How fast the engine loses speed between 2nd and 3rd, flat out (rpm a second), and how fast its drag alone takes it.
fn slows_in_the_gap(model: PhysicsModel) -> (f64, f64) {
    let mut c = amg(model, 32.0, 2);
    c.auto_shift = true;
    c.auto_clutch = true;
    let gap_steps = (c.config.gearbox.upshift_neutral_s.unwrap() / FIXED_DT) as usize;
    for _ in 0..4000 {
        step(&mut c, &flat_out());
        if c.gear == 3 {
            let mut rpm = Vec::new();
            for _ in 0..gap_steps - 1 {
                rpm.push(c.rpm());
                step(&mut c, &flat_out());
            }
            // The means of its first and last thirds: the let-go shaft swings about the engine's own speed
            let third = rpm.len() / 3;
            let mean = |r: &[f64]| r.iter().sum::<f64>() / r.len() as f64;
            let apart_s = (rpm.len() - third) as f64 * FIXED_DT;
            let slows = (mean(&rpm[..third]) - mean(&rpm[rpm.len() - third..])) / apart_s;
            return (slows, drag_nm(&c, rpm[0]) / c.config.engine.inertia * 30.0 / core::f64::consts::PI);
        }
    }
    panic!("no up-shift");
}

#[test]
fn the_engine_slows_on_its_own_drag_between_gears() {
    let (slows, alone) = slows_in_the_gap(PhysicsModel::V4);
    let (v3, _) = slows_in_the_gap(PhysicsModel::V3);
    println!("between 2nd and 3rd V4's engine slows by {slows:.0} rpm/s, V3's by {v3:.0}; its drag alone takes {alone:.0}");
    assert!(alone > 1000.0 && (slows / alone - 1.0).abs() < 0.1, "{slows} against {alone}");
    assert!(v3.abs() < 0.05 * alone, "V3's keeps its speed, as the TS sim's: {v3}");
}

#[test]
fn a_whole_spark_cut_with_the_pedal_down_slows_a_free_engine() {
    let mut c = amg(PhysicsModel::V4, 0.0, 0);
    c.auto_shift = false;
    c.engine_omega = 6000.0 * core::f64::consts::PI / 30.0;
    for _ in 0..100 {
        step(&mut c, &flat_out());
        c.engine_omega = 6000.0 * core::f64::consts::PI / 30.0;
    }
    let cut = VehicleInputs { ignition_cut: Some(0.0), ..flat_out() };
    let want = drag_nm(&c, 6000.0) * 0.05 / c.config.engine.inertia * 30.0 / core::f64::consts::PI;
    for _ in 0..25 {
        step(&mut c, &cut);
    }
    let lost = 6000.0 - c.rpm();
    assert!(want > 20.0 && (lost / want - 1.0).abs() < 0.1, "lost {lost:.1} rpm, its drag takes {want:.1}");
}

#[test]
fn a_seamless_box_and_a_driver_who_lifts_keep_what_they_had() {
    let dog_box = |code: u32, lift: Option<bool>| {
        let mut cfg = CarPhysicsConfig::from_json_str(builtin_car(code).unwrap().json).unwrap();
        cfg.gearbox.upshift_cut_lift = lift;
        let mut options = VehiclePhysicsOptions::new(cfg);
        options.model = PhysicsModel::V4;
        VehiclePhysics::new(options).v4_dog_box()
    };
    assert!(dog_box(VEHICLE_CODE_AMG_GT3, None));
    assert!(!dog_box(VEHICLE_CODE_AMG_GT3, Some(true)));
    assert!(!dog_box(VEHICLE_CODE_LC26, None));
}

#[test]
fn on_the_limiter_the_cylinders_that_fire_carry_the_others() {
    let mut c = amg(PhysicsModel::V4, 0.0, 0);
    c.auto_shift = false;
    let redline = c.config.gearbox.gears.redline_rpm;
    for _ in 0..1500 {
        step(&mut c, &flat_out());
    }
    // Level where the share that fires gives what the rest drags
    let full = c.luts.power.evaluate(redline) * 1000.0 / (redline * core::f64::consts::PI / 30.0);
    let drag = drag_nm(&c, redline);
    let want = redline - REV_LIMITER_BAND * redline * drag / (full + drag);
    println!("on the limiter at {:.1} rpm, {want:.1} by its torques, the limiter {redline}", c.rpm());
    assert!((c.rpm() - want).abs() < 1.0);
}
