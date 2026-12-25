//! V4's engine health (`vehicle::engine_health`), switched on (it is off by default, and then inert): a car held on its limiter takes no harm; the road driving the engine
//! past its over-rev allowance bends a valve and then breaks the engine; boiling coolant breaks it; a blocked radiator
//! runs hotter; a failed engine gives no drive; V3's engine never wears.

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26, builtin_car};
use lc_sim::vehicle::engine_health::{
    COOLANT_BOIL_C, EngineFailure, OVERHEAT_FAIL_DOSE_KS, OVERREV_BENT_DOSE, OVERREV_FAIL_DOSE, OVERREV_POWER_LOSS,
};
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{FIXED_DT, VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

fn car(code: u32, model: PhysicsModel, speed_ms: f64) -> VehiclePhysics {
    let cfg = CarPhysicsConfig::from_json_str(builtin_car(code).unwrap().json).unwrap();
    let mut options = VehiclePhysicsOptions::new(cfg);
    options.model = model;
    let mut c = VehiclePhysics::new(options);
    c.engine_wear = true;
    c.reset(0.0, 0.0, 0.0, speed_ms, false, &FlatGroundQuery::new(0.0), None);
    c
}

fn drive(c: &mut VehiclePhysics, inputs: &VehicleInputs, seconds: f64, mut each: impl FnMut(&mut VehiclePhysics)) {
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    for _ in 0..(seconds / FIXED_DT) as usize {
        c.step(FIXED_DT, inputs, &env);
        each(c);
    }
}

#[test]
fn a_car_held_on_its_limiter_takes_no_harm() {
    for code in [VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26] {
        let mut c = car(code, PhysicsModel::V4, 15.0);
        c.auto_shift = false;
        c.gear = 2;
        let flat_out = VehicleInputs { throttle: 1.0, ..VehicleInputs::default() };
        let mut top = 0.0f64;
        drive(&mut c, &flat_out, 10.0, |c| top = top.max(c.rpm()));
        println!("{code}: 10 s flat out in 2nd, top {top:.0} rpm, redline {}, limit {}", c.config.gearbox.gears.redline_rpm, c.overrev_limit_rpm());
        assert!(top > 0.97 * c.config.gearbox.gears.redline_rpm, "{code}: on the limiter: {top}");
        assert_eq!(c.engine_health.overrev_dose, 0.0, "{code}: the limiter holds it under the allowance");
        assert_eq!(c.engine_health.power_share(), 1.0);
    }
}

#[test]
fn the_road_driving_the_engine_past_its_allowance_bends_a_valve_then_breaks_it() {
    let mut c = car(VEHICLE_CODE_AMG_GT3, PhysicsModel::V4, 60.0);
    // A gear far too low at 216 km/h (no guard: forced), the clutch in: the road spins the engine past its limit
    c.auto_shift = false;
    c.gear = 2;
    let lift = VehicleInputs::default();
    let mut bent_at = None;
    let mut failed_at = None;
    let mut top = 0.0f64;
    let mut t = 0.0;
    drive(&mut c, &lift, 2.0, |c| {
        t += FIXED_DT;
        top = top.max(c.rpm());
        if bent_at.is_none() && c.engine_health.power_loss > 0.0 {
            bent_at = Some(t);
        }
        if failed_at.is_none() && c.engine_health.failed.is_some() {
            failed_at = Some(t);
        }
    });
    println!("2nd at 216 km/h: top {top:.0} rpm over a limit of {}, bent at {bent_at:?} s, failed at {failed_at:?} s", c.overrev_limit_rpm());
    assert!(top > c.overrev_limit_rpm());
    let (bent, failed) = (bent_at.expect("a valve bends"), failed_at.expect("the engine fails"));
    assert!(bent < failed);
    assert!(c.engine_health.overrev_dose >= OVERREV_FAIL_DOSE && OVERREV_BENT_DOSE < OVERREV_FAIL_DOSE);
    assert_eq!(c.engine_health.failed, Some(EngineFailure::OverRev));
    assert_eq!(c.power_mult(), 0.0);
    assert_eq!(c.engine_health.health(), 0.0);
}

#[test]
fn a_bent_valve_costs_power_and_a_failed_engine_gives_no_drive() {
    let flat_out = VehicleInputs { throttle: 1.0, ..VehicleInputs::default() };
    let pull = |setup: &dyn Fn(&mut VehiclePhysics)| {
        let mut c = car(VEHICLE_CODE_AMG_GT3, PhysicsModel::V4, 30.0);
        setup(&mut c);
        drive(&mut c, &flat_out, 3.0, |_| {});
        c.speed_ms()
    };
    let healthy = pull(&|_| {});
    let bent = pull(&|c| {
        c.engine_health.overrev_dose = OVERREV_BENT_DOSE;
        c.engine_health.power_loss = OVERREV_POWER_LOSS;
    });
    let failed = pull(&|c| c.engine_health.failed = Some(EngineFailure::Overheat));
    println!("3 s flat out from 108 km/h: healthy {:.2}, bent valve {:.2}, failed {:.2} m/s", healthy, bent, failed);
    assert!(bent < healthy - 0.2 && bent > 30.0, "a bent valve costs some power: {bent} against {healthy}");
    assert!(failed < 30.0, "no drive: {failed}");
}

#[test]
fn boiling_coolant_breaks_the_engine() {
    let mut c = car(VEHICLE_CODE_AMG_GT3, PhysicsModel::V4, 0.0);
    assert!(c.coolant_model);
    // 11 K over the boil, held: 600 K·s is 54.5 s
    let mut t = 0.0;
    while c.engine_health.failed.is_none() && t < 120.0 {
        c.coolant_temp_c = COOLANT_BOIL_C + 11.0;
        c.step_engine_health(FIXED_DT);
        t += FIXED_DT;
    }
    println!("11 K over the boil: failed after {t:.2} s");
    assert!((t - OVERHEAT_FAIL_DOSE_KS / 11.0).abs() < 0.01, "{t}");
    assert_eq!(c.engine_health.failed, Some(EngineFailure::Overheat));
    // Under the boil: the derate only, no dose
    let mut c = car(VEHICLE_CODE_AMG_GT3, PhysicsModel::V4, 0.0);
    c.coolant_temp_c = COOLANT_BOIL_C - 1.0;
    for _ in 0..10_000 {
        c.step_engine_health(FIXED_DT);
    }
    assert_eq!(c.engine_health.overheat_dose_ks, 0.0);
    assert!(c.coolant_derate() < 1.0);
    // A car without a coolant model cannot boil
    let mut c = car(VEHICLE_CODE_LC26, PhysicsModel::V4, 0.0);
    assert!(!c.coolant_model);
    c.coolant_temp_c = 200.0;
    c.step_engine_health(FIXED_DT);
    assert_eq!(c.engine_health.overheat_dose_ks, 0.0);
}

#[test]
fn a_blocked_radiator_runs_hotter() {
    let part = VehicleInputs { throttle: 0.7, ..VehicleInputs::default() };
    let run = |block: f64| {
        let mut c = car(VEHICLE_CODE_AMG_GT3, PhysicsModel::V4, 40.0);
        c.radiator_block = block;
        c.auto_shift = true;
        drive(&mut c, &part, 60.0, |_| {});
        c.coolant_temp_c
    };
    let (clear, half, most) = (run(0.0), run(0.5), run(0.8));
    println!("a minute at 0.7 throttle: radiator clear {clear:.1}, half blocked {half:.1}, 80 % blocked {most:.1} °C");
    assert!(clear < half && half < most, "{clear} {half} {most}");
}

#[test]
fn v3_never_wears() {
    let mut c = car(VEHICLE_CODE_AMG_GT3, PhysicsModel::V3, 60.0);
    c.auto_shift = false;
    c.gear = 2;
    c.radiator_block = 0.8;
    drive(&mut c, &VehicleInputs::default(), 1.0, |c| c.coolant_temp_c = COOLANT_BOIL_C + 20.0);
    assert_eq!(c.engine_health, Default::default());
    assert_eq!(c.power_mult(), c.damage_power_mult);
}

#[test]
fn switched_off_the_engine_is_inert() {
    // The same forced over-rev, boil and blocked radiator as above, the switch off (its default): nothing at all
    let mut c = car(VEHICLE_CODE_AMG_GT3, PhysicsModel::V4, 60.0);
    c.engine_wear = false;
    c.radiator_block = 0.8;
    c.auto_shift = false;
    c.gear = 2;
    drive(&mut c, &VehicleInputs::default(), 1.0, |c| c.coolant_temp_c = COOLANT_BOIL_C + 20.0);
    assert!(c.rpm() > c.overrev_limit_rpm() || c.speed_ms() > 0.0);
    assert_eq!(c.engine_health, Default::default());
    assert_eq!(c.power_mult(), c.damage_power_mult);
}
