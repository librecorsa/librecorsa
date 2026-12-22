//! The cockpit dials turned while driving (`SimWorld::set_live_controls_json`, the TS `setLiveTuner` patch) reach the
//! car at once and stay for the place: brake bias within the car's range, brake migration, engine map, ERS mode, a
//! prototype's motor deployment and regeneration, an electric drive's mode, the diff dials and the aid levels, the
//! controllers running on.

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

/// A car registered with an LMDh's hybrid dials (deploy 0–50 kW, 40 its own; regeneration 0–200 kW, 170 its own) on
/// the LC26's motor, at 40 m/s.
fn dialled_hybrid() -> SimWorld {
    let mut car: serde_json::Value = serde_json::from_str(lc_sim::config::builtin::builtin_car(VEHICLE_CODE_LC26).unwrap().json).unwrap();
    car["hybridDials"] = serde_json::json!({
        "deployStepsKw": [0, 10, 20, 30, 40, 50], "defaultDeployIndex": 4,
        "regenStepsKw": [0, 20, 40, 60, 80, 100, 120, 140, 160, 170, 180, 190, 200], "defaultRegenIndex": 9,
        "minDeploySpeedKmh": 0,
    });
    registered(&car)
}

/// A car registered with an electric drive of three modes: the motor off, a quarter and all of its output on the
/// throttle, the quarter its own; at 40 m/s.
fn electric_drive() -> SimWorld {
    let mut car: serde_json::Value = serde_json::from_str(lc_sim::config::builtin::builtin_car(VEHICLE_CODE_LC26).unwrap().json).unwrap();
    let mode = |name: &str, share: f64| serde_json::json!({"name": name, "crank": [{"input": "throttle", "combine": "add", "lut": [[0, 0], [1, share]], "min": 0, "max": 1}]});
    car["electricDrive"] = serde_json::json!({"modes": [mode("OFF", 0.0), mode("LOW", 0.25), mode("FULL", 1.0)], "defaultMode": 1});
    registered(&car)
}

fn registered(car: &serde_json::Value) -> SimWorld {
    let mut w = SimWorld::on_flat_ground();
    w.register_car_config_json(90, &car.to_string()).unwrap();
    w.spawn_car(0, 90, 0.0, 0.0, 0.0, 0.0, 40.0).unwrap();
    w
}

/// What `[throttle, brake]` for 0.4 s takes from the battery (J; + deployed), and the car's state to the bit after it.
fn drawn(w: &mut SimWorld, [throttle, brake]: [f64; 2]) -> (f64, [u64; 6]) {
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    (inputs[0].throttle, inputs[0].brake) = (throttle, brake);
    let before = w.cars()[0].vehicle.ers_energy_j;
    for _ in 0..200 {
        w.step_500hz(&inputs);
    }
    let v = &w.cars()[0].vehicle;
    let state = [v.position.x, v.position.z, v.velocity.x, v.velocity.z, v.angular_velocity.y, v.ers_energy_j].map(f64::to_bits);
    (before - v.ers_energy_j, state)
}

const POWER: [f64; 2] = [1.0, 0.0];
const STOP: [f64; 2] = [0.0, 0.5];

#[test]
fn a_prototypes_motor_dials_set_what_it_deploys_and_regenerates() {
    let kw = |w: &SimWorld| (w.cars()[0].vehicle.motor_deploy_kw, w.cars()[0].vehicle.regen_kw);
    let mut w = dialled_hybrid();
    assert_eq!(kw(&w), (Some(40.0), Some(170.0)));
    // Each to its nearest step, and only its own dial
    w.set_live_controls_json(0, r#"{"motorDeployKw": 24}"#).unwrap();
    assert_eq!(kw(&w), (Some(20.0), Some(170.0)));
    w.set_live_controls_json(0, r#"{"regenKw": 900}"#).unwrap();
    assert_eq!(kw(&w), (Some(20.0), Some(200.0)));
    w.set_live_controls_json(0, r#"{"motorDeployKw": -5, "regenKw": 61}"#).unwrap();
    assert_eq!(kw(&w), (Some(0.0), Some(60.0)));
    // A car spawned at the place later has them
    w.spawn_car(0, 90, 0.0, 0.0, 0.0, 0.0, 40.0).unwrap();
    assert_eq!(kw(&w), (Some(0.0), Some(60.0)));
    assert!(w.set_live_controls_json(0, r#"{"motorDeployKw": "20"}"#).is_err());

    // The motor follows them: nothing at 0 kW, more with each step
    let deployed = [0, 20, 50].map(|kw| {
        let mut w = dialled_hybrid();
        w.set_live_controls_json(0, &format!(r#"{{"motorDeployKw": {kw}}}"#)).unwrap();
        drawn(&mut w, POWER).0
    });
    assert!(deployed[0].abs() < 1.0 && deployed[1] > 4000.0 && deployed[2] > 2.0 * deployed[1], "{deployed:?}");
    let regenerated = [0, 60, 200].map(|kw| {
        let mut w = dialled_hybrid();
        // Room in the battery first
        w.set_live_controls_json(0, &format!(r#"{{"motorDeployKw": 50, "regenKw": {kw}}}"#)).unwrap();
        for _ in 0..6 {
            drawn(&mut w, POWER);
        }
        -drawn(&mut w, STOP).0
    });
    assert!(regenerated[0].abs() < 1.0 && regenerated[1] > 10_000.0 && regenerated[2] > 1.5 * regenerated[1], "{regenerated:?}");
}

#[test]
fn an_electric_drives_mode_dial_sets_its_motors_share() {
    let mode = |w: &SimWorld| w.cars()[0].vehicle.electric_drive_mode;
    let mut w = electric_drive();
    assert_eq!(mode(&w), 1);
    for (dial, index) in [("2", 2), ("0.4", 0), ("9", 2), ("-3", 0)] {
        w.set_live_controls_json(0, &format!(r#"{{"driveMode": {dial}}}"#)).unwrap();
        assert_eq!(mode(&w), index, "{dial}");
    }
    // A car spawned at the place later runs it
    w.spawn_car(0, 90, 0.0, 0.0, 0.0, 0.0, 40.0).unwrap();
    assert_eq!(mode(&w), 0);
    assert!(w.set_live_controls_json(0, r#"{"driveMode": "FULL"}"#).is_err());

    let deployed = [0, 1, 2].map(|m| {
        let mut w = electric_drive();
        w.set_live_controls_json(0, &format!(r#"{{"driveMode": {m}}}"#)).unwrap();
        drawn(&mut w, POWER).0
    });
    assert!(deployed[0].abs() < 1.0 && deployed[1] > 4000.0 && deployed[2] > 2.0 * deployed[1], "{deployed:?}");
}

#[test]
fn a_motor_dial_at_the_cars_own_step_or_on_a_car_without_it_changes_nothing() {
    let run = |w: fn() -> SimWorld, dials: Option<&str>| {
        let mut w = w();
        if let Some(d) = dials {
            w.set_live_controls_json(0, d).unwrap();
        }
        [POWER, STOP].map(|p| drawn(&mut w, p).1)
    };
    assert_eq!(run(dialled_hybrid, None), run(dialled_hybrid, Some(r#"{"motorDeployKw": 40, "regenKw": 170, "driveMode": 0}"#)));
    assert_eq!(run(electric_drive, None), run(electric_drive, Some(r#"{"driveMode": 1, "motorDeployKw": 10, "regenKw": 10}"#)));
    let all = Some(r#"{"motorDeployKw": 10, "regenKw": 10, "driveMode": 2}"#);
    for car in [(|| world(VEHICLE_CODE_LC26)) as fn() -> SimWorld, || world(VEHICLE_CODE_AMG_GT3)] {
        assert_eq!(run(car, None), run(car, all));
    }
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
