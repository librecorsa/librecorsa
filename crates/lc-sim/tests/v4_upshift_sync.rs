//! The auto box on V4 upshifts on the engine's own speed only once the clutch has brought the engine to the driven
//! side's speed in the new gear. A quick box (a 25 ms shift through neutral, as the Pagani Zonda C12R's) ends its
//! shift with the engine still at the gear before's speed, over its upshift point; V4 reported the clutch home in that
//! same step, and the box took that speed for the new gear's and shifted again: 3rd to 4th to 5th back to back, 4th
//! skipped. V3 keeps the TS's reading.

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, builtin_car};
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{FIXED_DT, VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

const RPM2RADS: f64 = core::f64::consts::PI / 30.0;

/// The AMG GT3 on a quick box: the Zonda C12R's 25 ms shift, 25 ms in neutral and 25 ms of cut.
fn quick_box(model: PhysicsModel, speed_ms: f64) -> VehiclePhysics {
    let mut cfg = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    cfg.gearbox.shift_time_s = 0.025;
    cfg.gearbox.downshift_time_s = Some(0.025);
    cfg.gearbox.upshift_neutral_s = Some(0.025);
    cfg.gearbox.upshift_cut_s = Some(0.025);
    let mut options = VehiclePhysicsOptions::new(cfg);
    options.model = model;
    let mut c = VehiclePhysics::new(options);
    c.reset(0.0, 0.0, 0.0, speed_ms, false, &FlatGroundQuery::new(0.0), None);
    c.auto_shift = true;
    c.auto_clutch = true;
    c.set_uniform_tyre_temps(80.0);
    c.update_basis();
    c
}

/// The car's state the step its upshift ends: gear 3, the wheels rolling with the road at `road_rpm` in 3rd, the
/// clutch home and the engine at `engine_rpm`.
fn just_shifted(model: PhysicsModel, road_rpm: f64, engine_rpm: f64) -> VehiclePhysics {
    let probe = quick_box(model, 40.0);
    let speed = 40.0 * road_rpm / probe.road_rpm(3, None);
    let mut c = quick_box(model, speed);
    c.gear = 3;
    for i in c.driven_wheels {
        c.wheels[i].omega = speed / c.wheels[i].rolling_radius;
    }
    c.engine_omega = engine_rpm * RPM2RADS;
    c.clutch_engagement = 1.0;
    c.shift_timer = 0.0;
    c
}

/// The upshift point of the quick box.
fn upshift_rpm() -> f64 {
    quick_box(PhysicsModel::V4, 40.0).config.gearbox.gears.upshift_rpm
}

#[test]
fn v4_does_not_upshift_on_an_engine_the_clutch_has_not_brought_down() {
    // The road at 80 % of the upshift point in 3rd, the engine still 60 rpm over it: the speed 2nd left it at
    let u = upshift_rpm();
    let mut c = just_shifted(PhysicsModel::V4, 0.8 * u, u + 60.0);
    c.auto_shift_for(1.0, 0.0);
    assert_eq!(c.gear, 3, "V4 upshifted on the gear before's engine speed");
}

#[test]
fn v4_upshifts_once_the_engine_turns_with_the_driven_side() {
    let u = upshift_rpm();
    let mut c = just_shifted(PhysicsModel::V4, u + 60.0, u + 60.0);
    c.auto_shift_for(1.0, 0.0);
    assert_eq!(c.gear, 4, "V4 must upshift at the upshift point with the clutch locked");
}

#[test]
fn v3_keeps_the_ts_reading() {
    // The TS box reads a clutch at 0.99 or more as closed, the engine capped at 1.3 times the road
    let u = upshift_rpm();
    let mut c = just_shifted(PhysicsModel::V3, 0.8 * u, u + 60.0);
    c.auto_shift_for(1.0, 0.0);
    assert_eq!(c.gear, 4);
}

/// The gears a flat-out run from 30 m/s goes through on `model`, each with the time it was held (s).
fn flat_out(model: PhysicsModel) -> Vec<(i32, f64)> {
    let mut c = quick_box(model, 30.0);
    c.gear = 2;
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    let inputs = VehicleInputs { throttle: 1.0, ..VehicleInputs::default() };
    let mut held = vec![(c.gear, 0.0)];
    for _ in 0..(12.0 / FIXED_DT) as usize {
        c.step(FIXED_DT, &inputs, &env);
        if c.gear == held.last().unwrap().0 {
            held.last_mut().unwrap().1 += FIXED_DT;
        } else {
            held.push((c.gear, 0.0));
        }
    }
    held
}

#[test]
fn a_quick_box_goes_through_every_gear_on_v4() {
    let held = flat_out(PhysicsModel::V4);
    let gears: Vec<i32> = held.iter().map(|g| g.0).collect();
    let top = i32::try_from(quick_box(PhysicsModel::V4, 30.0).config.gearbox.ratios.len()).unwrap();
    assert_eq!(gears, (2..=gears.last().copied().unwrap().min(top)).collect::<Vec<_>>(), "{held:?}");
    assert!(gears.len() >= 4, "the run reached {gears:?}");
    // Every gear but the last is held long enough to pull through it
    for &(g, s) in &held[..held.len() - 1] {
        assert!(s > 0.2, "gear {g} held {s:.3} s: {held:?}");
    }
}
