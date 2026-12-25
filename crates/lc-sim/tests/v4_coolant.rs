//! The engine coolant on V4: the AMG GT3 at race pace on a 35 °C day settles under the derate in clean air, and still
//! runs past it with its radiator taped up or in a long tow; V3 keeps the TS's sizing.

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, builtin_car};
use lc_sim::v4::wake_v4::{COOLING_FLOOR, WakeSampleV4};
use lc_sim::vehicle::helpers::{COOLANT_DERATE_FROM_C, COOLANT_HEAT_SHARE};
use lc_sim::vehicle::{VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

const DT: f64 = 0.002;
const AMBIENT_C: f64 = 35.0;
/// A GT3's lap at race pace, held steady: three quarters of the delivered power, 45 m/s, 85 % of the redline
const POWER_SHARE: f64 = 0.75;
const SPEED_MS: f64 = 45.0;
const RPM_SHARE: f64 = 0.85;

fn amg(model: PhysicsModel) -> VehiclePhysics {
    let cfg = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    let mut options = VehiclePhysicsOptions::new(cfg);
    options.model = model;
    let mut c = VehiclePhysics::new(options);
    c.reset(0.0, 0.0, 0.0, SPEED_MS, false, &FlatGroundQuery::new(0.0), None);
    c
}

/// The power the AMG delivers at its peak (W): its output cap's
fn delivered_w(c: &VehiclePhysics) -> f64 {
    c.config.engine.output_power_cap.as_ref().unwrap().curve.iter().fold(0.0, |m: f64, p| m.max(p[1])) * 1000.0
}

/// The coolant after 15 minutes at race pace (°C), with the radiator `steps` from its baseline and the wake's cooling
/// air share `air`.
fn settled(model: PhysicsModel, steps: f64, air: f64) -> f64 {
    let mut c = amg(model);
    assert!(c.coolant_model, "the AMG carries its radiator data");
    c.ambient_c = AMBIENT_C;
    c.cooling_steps.radiator = steps;
    c.set_v4_wake(WakeSampleV4 { cooling_airflow_multiplier: air, ..WakeSampleV4::default() });
    c.ice_mechanical_power_w = POWER_SHARE * delivered_w(&c);
    c.engine_omega = RPM_SHARE * c.config.gearbox.gears.redline_rpm * core::f64::consts::PI / 30.0;
    for _ in 0..(900.0 / DT) as usize {
        c.update_basis();
        c.step_coolant(DT);
    }
    c.coolant_temp_c
}

#[test]
fn a_gt3_at_race_pace_holds_its_coolant_under_the_derate_on_v4() {
    let clean = settled(PhysicsModel::V4, 0.0, 1.0);
    let taped = settled(PhysicsModel::V4, -5.0, 1.0);
    let tow = settled(PhysicsModel::V4, 0.0, COOLING_FLOOR);
    println!("V4 at {AMBIENT_C} °C: clean {clean:.1} °C, taped radiator {taped:.1}, long tow {tow:.1} (derate from {COOLANT_DERATE_FROM_C})");
    assert!((85.0..=100.0).contains(&clean), "clean air: {clean:.1} °C");
    assert!(taped > COOLANT_DERATE_FROM_C, "taped radiator: {taped:.1} °C");
    assert!(tow > COOLANT_DERATE_FROM_C, "long tow: {tow:.1} °C");
}

#[test]
fn v3_keeps_the_ts_radiator_sizing() {
    let c = amg(PhysicsModel::V3);
    let peak_w = c.config.engine.power_curve.iter().fold(0.0, |m: f64, p| m.max(p[1])) * 1000.0;
    // The TS's sizing: 80 K at full curve-peak power with the radiator at speed (v ≥ 80 m/s gives 1.45)
    let g = (COOLANT_HEAT_SHARE * peak_w) / (80.0 * 1.45) * (0.25 + 0.75 * (SPEED_MS / 50.0));
    let heat = COOLANT_HEAT_SHARE * POWER_SHARE * delivered_w(&c) + 0.04 * peak_w * RPM_SHARE;
    let v3 = settled(PhysicsModel::V3, 0.0, 1.0);
    println!("V3 at {AMBIENT_C} °C: {v3:.2} °C, the TS's steady state {:.2}", AMBIENT_C + heat / g);
    assert!((v3 - (AMBIENT_C + heat / g)).abs() < 0.05);
}
