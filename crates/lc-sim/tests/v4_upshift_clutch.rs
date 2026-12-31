//! V4: a control unit that slips the clutch on an up-shift (`VehiclePhysics::v4_upshift_clutch_nm`) lets it pass no more
//! than that until the engine turns with the new gear, so less of the engine's own spin goes into the driven tyres. The
//! AMG GT3 stands in for the F1 2007, the one car that has it (`lc_ai::v4_calibration::upshift_clutch_nm`), and for the
//! CAT04, whose clutch is let out over its own times (`upshift_clutch_s`).

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, builtin_car};
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{FIXED_DT, VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

/// Between what the AMG's engine makes, about 500 N·m, and what its clutch holds, 820 (N·m).
const HELD_NM: f64 = 650.0;

/// Flat out from 32 m/s in 2nd into 3rd: the most torque its half-shafts carry in the tenth of a second after the gear
/// is in, at the clutch (N·m), and how long its clutch slipped by the control unit's hand from the paddle on (s).
fn into_third(model: PhysicsModel, held_nm: Option<f64>) -> (f64, f64) {
    let cfg = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    let gb = cfg.gearbox.clone();
    let mut options = VehiclePhysicsOptions::new(cfg);
    options.model = model;
    let mut c = VehiclePhysics::new(options);
    c.v4_upshift_clutch_nm = held_nm;
    let ground = FlatGroundQuery::new(0.0);
    c.reset(0.0, 0.0, 0.0, 32.0, false, &ground, None);
    c.gear = 2;
    c.auto_shift = true;
    c.auto_clutch = true;
    let env = VehicleEnv::ground(&ground);
    let inputs = VehicleInputs { throttle: 1.0, ..VehicleInputs::default() };
    let (mut peak, mut slipped_s) = (0.0f64, 0.0);
    for _ in 0..4000 {
        c.step(FIXED_DT, &inputs, &env);
        assert!(c.gear == 3 || !c.v4_drive.upshift_slips, "only an up-shift slips it");
        if c.gear == 3 {
            let [l, r] = c.driven_wheels;
            let after = c.since_upshift_s - gb.upshift_neutral_s.unwrap();
            if after > 0.0 && after < 0.1 {
                peak = peak.max((c.wheels[l].drive_torque_nm + c.wheels[r].drive_torque_nm) / (gb.ratios[2] * gb.final_drive));
            }
            if c.v4_drive.upshift_slips {
                slipped_s += FIXED_DT;
            }
            if c.since_upshift_s > 0.4 {
                return (peak, slipped_s);
            }
        }
    }
    panic!("no up-shift");
}

#[test]
fn the_clutch_passes_what_it_is_held_to_until_the_engine_meets_the_gear() {
    let (home, never) = into_third(PhysicsModel::V4, None);
    let (held, slipped_s) = into_third(PhysicsModel::V4, Some(HELD_NM));
    println!("the most into 3rd: {home:.0} N·m with the clutch home, {held:.0} held to {HELD_NM}, slipping for {slipped_s:.3} s");
    assert_eq!(never, 0.0);
    assert!(held < 0.9 * home, "{held} against {home}");
    assert!(slipped_s > 0.05 && slipped_s < 0.3, "it lets go once the engine is there: {slipped_s}");
}

#[test]
fn v3_keeps_its_clutch_home() {
    assert_eq!(into_third(PhysicsModel::V3, Some(HELD_NM)), into_third(PhysicsModel::V3, None));
    assert_eq!(let_out(PhysicsModel::V3, Some([0.13, 0.23])), let_out(PhysicsModel::V3, None));
}

/// How far the AMG's clutch is home 40, 120, 180 and 240 ms after the paddle, up into 3rd at 40 m/s with its control
/// unit letting it out between `clutch_s` (s).
fn let_out(model: PhysicsModel, clutch_s: Option<[f64; 2]>) -> [f64; 4] {
    let cfg = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    let mut options = VehiclePhysicsOptions::new(cfg);
    options.model = model;
    let mut c = VehiclePhysics::new(options);
    c.v4_upshift_clutch_s = clutch_s;
    let ground = FlatGroundQuery::new(0.0);
    c.reset(0.0, 0.0, 0.0, 40.0, false, &ground, None);
    c.gear = 2;
    c.auto_shift = false;
    c.auto_clutch = true;
    let env = VehicleEnv::ground(&ground);
    let inputs = VehicleInputs { throttle: 1.0, ..VehicleInputs::default() };
    c.step(FIXED_DT, &inputs, &env);
    assert!(c.request_shift(3, false));
    [0.04, 0.12, 0.18, 0.24].map(|s| {
        while c.since_upshift_s < s {
            c.step(FIXED_DT, &inputs, &env);
        }
        c.clutch_engagement
    })
}

#[test]
fn a_control_unit_lets_its_clutch_out_over_its_own_times() {
    // The AMG's own: out for the 50 ms between gears, then home
    assert_eq!(let_out(PhysicsModel::V4, None), [0.0, 1.0, 1.0, 1.0]);
    // The CAT04's: out until 130 ms, home at 230
    let [gap, out, half, home] = let_out(PhysicsModel::V4, Some([0.13, 0.23]));
    assert_eq!((gap, out, home), (0.0, 0.0, 1.0));
    assert!((half - 0.5).abs() < 0.05, "{half}");
}
