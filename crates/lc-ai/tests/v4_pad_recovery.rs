//! Warm full-stick reversals, including a slow rack with no traction control.
use lc_ai::driver_aids::DriverDevices;
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::vehicle::VehicleInputs;
use std::path::PathBuf;

#[test]
fn pad_reversals_keep_rotation_and_allow_a_correction_and_lift() {
    let fleet = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(
            || {
                PathBuf::from(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../../target/lc-sim-oracle"
                ))
            },
            Into::into,
        )
        .join("fleet");
    if !fleet.is_dir() && std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none() {
        return;
    }
    for (id, ratio, tc, auto, wet, lift) in [
        ("porsche-911-rsr", 11.5, 3, false, false, false),
        ("porsche-911-rsr", 11.5, 3, true, false, true),
        ("porsche-934-rsr", 16.9, 0, true, false, false),
        ("porsche-934-rsr", 16.9, 0, true, true, false),
    ] {
        let mut w = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
        let json = std::fs::read_to_string(fleet.join(format!("{id}.json"))).unwrap();
        w.register_car_config_json(60, &format!(r#"{{"config":{json},"carId":"{id}"}}"#))
            .unwrap();
        let aids = format!(
            r#"{{"version":1,"auto_shift":{auto},"levels":{{"tc":{tc},"tc2":6}},"steering":{{"steer_ratio":{ratio},"controller":{{"steering_rate":0.5}}}}}}"#
        );
        w.set_driver_aids(0, &aids).unwrap();
        let speed = 95.0 / 3.6;
        w.spawn_car(0, 60, 0.0, 0.0, 0.0, 0.0, speed).unwrap();
        w.start_race(1, 1);
        if wet {
            w.set_weather_json(0, r#"{"waterMm":1.0,"wetness":0.917915,"ambientC":27}"#)
                .unwrap();
        }
        let v = &mut w.cars_mut()[0].vehicle;
        if !auto {
            v.gear = 2;
            v.engine_omega = v.road_rpm(2, Some(speed)) * core::f64::consts::PI / 30.0;
        }
        v.set_uniform_tyre_temps(85.0);
        for wheel in &mut v.wheels {
            wheel.gas_temp_c = 85.0;
        }
        let lock = v.config.chassis.max_road_wheel_deg * ratio;
        let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
        let (mut peak, mut stick, mut last) = (0.0_f64, 0.0_f64, 0.0_f64);
        let mut shifted = false;
        for tick in 0..2400 {
            // Six 700 ms holds, or lift on the third reversal and give half opposite stick for 300 ms.
            let target = if lift && tick >= 1050 {
                if tick < 1200 { -0.5 } else { 0.0 }
            } else if tick >= 2100 {
                0.0
            } else if tick % 700 < 350 {
                1.0
            } else {
                -1.0
            };
            stick += (target - stick).clamp(-0.04, 0.04);
            inputs[0].throttle = if lift && tick >= 1050 { 0.0 } else { 1.0 };
            inputs[0].steer = stick;
            w.set_driver_devices(
                0,
                DriverDevices {
                    steer: stick,
                    pad_steer: stick,
                    ..Default::default()
                },
            )
            .unwrap();
            w.step_500hz(&inputs);
            let slot = &w.cars()[0];
            assert!((slot.last_steer - last).abs() * lock <= 900.0 * 0.002 + 1e-9);
            last = slot.last_steer;
            let v = &slot.vehicle;
            shifted |= v.gear != 2;
            let beta = det64::atan2(v.velocity.dot(v.ex), v.velocity.dot(v.ez))
                .to_degrees()
                .abs();
            peak = peak.max(beta);
            assert!(
                beta < 45.0,
                "{id} auto={auto} wet={wet} tick={tick} beta={beta}"
            );
            if tick == 2399 && lift {
                assert!(beta < 3.0, "after lift {beta}");
            }
        }
        assert_eq!(shifted, auto);
        if !wet {
            assert!(peak > 7.0, "{id} auto={auto} peak={peak}");
        }
    }
}
