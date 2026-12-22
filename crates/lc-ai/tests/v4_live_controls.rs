//! The cockpit dials turned while driving (`SimWorld::set_live_controls_json`, the TS `setLiveTuner` patch) reach the
//! car at once and stay for the place: brake bias within the car's range, brake migration, engine map, ERS mode, the diff dials and the aid levels,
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

/// The front's share of the brake at `pedal`, on the step after.
fn share_at(w: &mut SimWorld, pedal: f64) -> f64 {
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    inputs[0].brake = pedal;
    w.step_500hz(&inputs);
    w.cars()[0].vehicle.dynamic_brake_bias
}

#[test]
fn the_brake_migration_moves_the_front_share_with_the_pressure() {
    // The LC26's own: 6 points forward by full pedal, along the pedal
    let mut w = world(VEHICLE_CODE_LC26);
    let base = bias(&w);
    assert!(close(share_at(&mut w, 1.0), base + 0.06));
    for (pct, full) in [(4.0, 0.04), (0.0, 0.0), (9.0, 0.06), (-1.0, 0.0)] {
        w.set_live_controls_json(0, &format!(r#"{{"brakeMigrationPct": {pct}}}"#)).unwrap();
        for pedal in [0.25, 0.5, 1.0] {
            let got = share_at(&mut w, pedal);
            assert!(close(got, base + full * pedal), "{pct} % at {pedal}: {got}");
        }
    }
    // It goes with the bias, and a car spawned at the place later has it
    w.set_live_controls_json(0, r#"{"brakeBiasPct": 58, "brakeMigrationPct": 2.5}"#).unwrap();
    w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 30.0).unwrap();
    assert!(close(share_at(&mut w, 1.0), 0.605));
    assert!(w.set_live_controls_json(0, r#"{"brakeMigrationPct": "4"}"#).is_err());
}

#[test]
fn a_brake_migration_at_the_cars_own_setting_changes_nothing() {
    for code in [VEHICLE_CODE_LC26, VEHICLE_CODE_AMG_GT3] {
        let stop = |dial: bool| {
            let mut w = world(code);
            let own = w.cars()[0].vehicle.live_brake_migration_amount;
            if dial {
                w.set_live_controls_json(0, &format!(r#"{{"brakeMigrationPct": {:.1}}}"#, own * 100.0)).unwrap();
            }
            let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
            (inputs[0].brake, inputs[0].steer) = (0.7, 0.05);
            for _ in 0..300 {
                w.step_500hz(&inputs);
            }
            let v = &w.cars()[0].vehicle;
            [v.position.x, v.position.z, v.velocity.x, v.velocity.z, v.angular_velocity.y, v.dynamic_brake_bias].map(f64::to_bits)
        };
        assert_eq!(stop(false), stop(true), "code {code}");
    }
}

#[test]
fn a_mechanical_balance_has_no_migration_to_dial() {
    let mut car: serde_json::Value = serde_json::from_str(lc_sim::config::builtin::builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    car["brakes"]["brakeByWire"] = false.into();
    car["brakes"]["migration"] = serde_json::json!({"amount": 0, "rampStart": 0});
    let mut w = SimWorld::on_flat_ground();
    w.register_car_config_json(90, &car.to_string()).unwrap();
    w.spawn_car(0, 90, 0.0, 0.0, 0.0, 0.0, 30.0).unwrap();
    w.set_live_controls_json(0, r#"{"brakeMigrationPct": 6}"#).unwrap();
    let base = bias(&w);
    assert!(close(share_at(&mut w, 1.0), base));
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
