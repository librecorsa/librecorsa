//! The cockpit dials turned while driving (`SimWorld::set_live_controls_json`, the TS `setLiveTuner` patch) reach the
//! car at once and stay for the place: brake bias within the car's range, engine map, ERS mode, the diff dials and the aid levels,
//! the controllers running on.

use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::config::PerformanceModeName;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
use lc_sim::vehicle::VehicleInputs;

const SEMI_PRO: &str = r#"{"enabled": true, "tc_level": 3, "tc2_level": 4, "abs_level": 3}"#;

fn world(code: u32) -> SimWorld {
    let mut w = SimWorld::on_flat_ground();
    w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, 30.0).unwrap();
    w
}

fn bias(w: &SimWorld) -> f64 {
    w.cars()[0].vehicle.brake_bias()
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

#[test]
fn the_bias_goes_on_at_once_within_the_cars_range_and_stays_for_the_place() {
    let mut w = world(VEHICLE_CODE_AMG_GT3);
    w.set_live_controls_json(0, r#"{"brakeBiasPct": 60}"#).unwrap();
    assert!(close(bias(&w), 0.60), "{}", bias(&w));
    // The sim's own limits, then the car's range, which clamps every later bias
    w.set_live_controls_json(0, r#"{"brakeBiasPct": 95}"#).unwrap();
    assert!(close(bias(&w), 0.88));
    w.set_live_controls_json(0, r#"{"brakeBiasPct": 70, "brakeBiasRangePct": [53, 62]}"#).unwrap();
    assert!(close(bias(&w), 0.62));
    w.set_live_controls_json(0, r#"{"brakeBiasPct": 50}"#).unwrap();
    assert!(close(bias(&w), 0.53));

    // The brakes use it on the next step
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    inputs[0].brake = 0.3;
    w.step_500hz(&inputs);
    assert!(close(w.cars()[0].vehicle.telemetry.brake_bias, 0.53), "{}", w.cars()[0].vehicle.telemetry.brake_bias);

    // A car spawned at the place later gets the dialled bias
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert!(close(bias(&w), 0.53));
}

#[test]
fn the_engine_map_and_the_ers_mode_go_on_where_the_car_has_them() {
    let mut w = world(VEHICLE_CODE_LC26);
    w.set_live_controls_json(0, r#"{"engineMap": 2.6, "ersMode": "BAL"}"#).unwrap();
    let v = &w.cars()[0].vehicle;
    assert_eq!((v.engine_map, v.performance_mode), (3.0, PerformanceModeName::Bal));
    w.set_live_controls_json(0, r#"{"engineMap": 9}"#).unwrap();
    assert_eq!(w.cars()[0].vehicle.engine_map, 5.0);
    assert_eq!(w.cars()[0].vehicle.performance_mode, PerformanceModeName::Bal, "a call changes only its own fields");

    // A car with no ERS deploy keeps its mode
    let mut w = world(VEHICLE_CODE_AMG_GT3);
    let before = w.cars()[0].vehicle.performance_mode;
    w.set_live_controls_json(0, r#"{"ersMode": "PSH"}"#).unwrap();
    assert!(w.cars()[0].vehicle.config.ers.ers_max_deploy <= 0.0);
    assert_eq!(w.cars()[0].vehicle.performance_mode, before);
}

#[test]
fn the_aid_levels_change_without_resetting_the_controllers() {
    let mut w = SimWorld::on_flat_ground();
    w.set_driver_aids(0, SEMI_PRO).unwrap();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 55.0).unwrap();
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    inputs[0].brake = 1.0;
    let mut steps = 0;
    while w.cars()[0].aids.as_ref().unwrap().activity().abs_cut >= 0.98 && steps < 2000 {
        w.step_500hz(&inputs);
        steps += 1;
    }
    let cut = w.cars()[0].aids.as_ref().unwrap().activity().abs_cut;
    assert!(cut < 0.98, "the ABS acts in a full stop from 200 km/h");

    w.set_live_controls_json(0, r#"{"tcLevel": 5.4, "tc2Level": 0, "tcSlipAngleLevel": 7, "absLevel": 6}"#).unwrap();
    let a = w.cars()[0].aids.as_ref().unwrap();
    assert_eq!((a.config.tc_level, a.config.tc2_level, a.config.tc_slip_angle_level, a.config.abs_level), (5.0, 1.0, Some(7.0), 6.0));
    assert_eq!(a.activity().abs_cut, cut, "the ABS runs on");

    // Kept for a car spawned at the place, until the driver layer is set anew
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert_eq!(w.cars()[0].aids.as_ref().unwrap().config.abs_level, 6.0);
    w.set_driver_aids(0, SEMI_PRO).unwrap();
    assert_eq!(w.cars()[0].aids.as_ref().unwrap().config.abs_level, 3.0);
}

#[test]
fn a_bad_call_changes_nothing() {
    let mut w = world(VEHICLE_CODE_LC26);
    w.set_live_controls_json(0, r#"{"brakeBiasPct": 57}"#).unwrap();
    for bad in [
        r#"{"brakeBiasPct": 60, "bias": 1}"#,
        r#"{"brakeBiasPct": "60"}"#,
        r#"{"brakeBiasRangePct": [62, 53]}"#,
        r#"{"brakeBiasRangePct": [53]}"#,
        r#"{"ersMode": "QUALI"}"#,
        "[]",
    ] {
        assert!(w.set_live_controls_json(0, bad).is_err(), "{bad}");
        assert!(close(bias(&w), 0.57), "{bad}");
    }
    assert!(w.set_live_controls_json(MAX_GRID_CARS, "{}").is_err());
    // A place with no car keeps the dials for the car that comes
    w.set_live_controls_json(3, r#"{"brakeBiasPct": 61}"#).unwrap();
    w.spawn_car(3, VEHICLE_CODE_LC26, 20.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    let v = w.cars().iter().find(|s| s.car_index == 3).unwrap();
    assert!(close(v.vehicle.brake_bias(), 0.61));
}

#[test]
fn the_diff_dials_go_on_where_the_cockpit_has_them() {
    let dials = |w: &SimWorld| {
        let v = &w.cars()[0].vehicle;
        (v.diff_entry_level, v.diff_mid_level, v.diff_exit_level)
    };
    let mut w = world(VEHICLE_CODE_LC26);
    let (entry, _, exit) = dials(&w);
    w.set_live_controls_json(0, r#"{"diffMid": 9.4}"#).unwrap();
    assert_eq!(dials(&w), (entry, 9.0, exit), "rounded, and only its own dial");
    w.set_live_controls_json(0, r#"{"diffEntry": 0, "diffExit": 15}"#).unwrap();
    assert_eq!(dials(&w), (1.0, 9.0, 12.0), "within 1–12");
    assert!(w.set_live_controls_json(0, r#"{"diffMid": "4"}"#).is_err());
    assert_eq!(dials(&w), (1.0, 9.0, 12.0));
    // Kept for a car spawned at the place
    w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert_eq!(dials(&w), (1.0, 9.0, 12.0));

    // A car with no diff in the cockpit keeps its garage's
    let mut w = world(VEHICLE_CODE_AMG_GT3);
    let before = dials(&w);
    w.set_live_controls_json(0, r#"{"diffEntry": 3, "diffMid": 3, "diffExit": 3}"#).unwrap();
    assert_eq!(dials(&w), before);
}
