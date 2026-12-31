//! A V4 launch: the auto clutch holds the engine in its bite window as the V3 one does, without chattering.
//!
//! Every fleet car with a launch rpm, from rest on flat ground, flat out with the driver aids on (traction control,
//! auto clutch, auto gearbox): until the clutch first locks, its engagement never jumps by more than half between two
//! steps (it once flipped between open and shut hundreds of times a launch on four of them, the V4 engine's own speed
//! carrying the driveline's torsion mode through the bite window), and 0-100 km/h is within 10 % of the V3 car's.
//! A car whose V3 config is no yardstick is held to its published time instead, within 10 % either way
//! (`PUBLISHED_0_100_S`, with the sources).
//! The jumps after the first lock, still in first gear (the driven wheels' speed crossing the lock rpm under traction
//! control), are printed, not held.
//!
//! The fleet's configs are exported by the oracle (`LC_SIM_ORACLE_DIR`, default `target/lc-sim-oracle`); without
//! them the test is skipped, unless `LC_SIM_REQUIRE_FLEET` is set.

use std::path::PathBuf;

use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::PhysicsModel;
use lc_sim::vehicle::VehicleInputs;
use serde_json::Value;

/// The grid place's vehicle code the fleet car is registered under.
const CODE: u32 = 70;
/// Steps (500 Hz) watched: 100 km/h is reached in under 6 s by every launch car.
const STEPS: u32 = 3500;
/// Cars held to their published 0-100 km/h (s) instead of the V3 car's.
///
/// The 934: its V3 config makes 395.6 kW where Porsche's figure is 357 and takes its four ratios from two different
/// gearboxes. Published 0-60 mph is about 5.6 s (<https://www.stuttcars.com/porsche-934/>,
/// <https://www.supercars.net/blog/1976-porsche-934/>); 100 km/h is 3.4 km/h more, about 5.8 s.
const PUBLISHED_0_100_S: [(&str, f64); 1] = [("porsche-934-rsr", 5.8)];

fn fleet_dir() -> Option<PathBuf> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into)
        .join("fleet");
    if dir.is_dir() {
        Some(dir)
    } else {
        assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", dir.display());
        None
    }
}

/// The fleet's cars with a launch rpm, `(id, config JSON)`, sorted by id.
fn launch_cars(dir: &PathBuf) -> Vec<(String, String)> {
    let mut cars: Vec<(String, String)> = std::fs::read_dir(dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .map(|p| (p.file_stem().unwrap().to_string_lossy().into_owned(), std::fs::read_to_string(&p).unwrap()))
        .filter(|(_, json)| serde_json::from_str::<Value>(json).unwrap()["clutch"]["launchRpm"].is_number())
        .collect();
    cars.sort();
    cars
}

/// Engagement jumps over 0.5 between steps before the clutch first locks and after it (first gear), and seconds to
/// 100 km/h.
fn launch(id: &str, json: &str, model: PhysicsModel) -> (u32, u32, f64) {
    let mut w = SimWorld::on_flat_ground().with_physics_model(model);
    // Under its id, as the game's envelope registers it, so V4 gives it its own values
    w.register_car_config_json(CODE, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).unwrap();
    w.set_driver_aids(0, r#"{"enabled": true, "tc_level": 3, "tc2_level": 4, "abs_level": 3, "auto_shift": true, "auto_clutch": true}"#).unwrap();
    w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    let mut inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
    // A second at idle, then flat out
    for _ in 0..500 {
        w.step_500hz(&inputs);
    }
    inputs[0].throttle = 1.0;
    let (mut jumps, mut after, mut locked, mut prev) = (0, 0, false, w.cars()[0].vehicle.telemetry.clutch_engagement);
    for k in 0..STEPS {
        w.step_500hz(&inputs);
        let v = &w.cars()[0].vehicle;
        let e = v.telemetry.clutch_engagement;
        if v.telemetry.gear == 1 && (e - prev).abs() > 0.5 {
            if locked {
                after += 1;
            } else {
                jumps += 1;
            }
        }
        locked |= e >= 1.0;
        prev = e;
        if v.speed_ms() * 3.6 >= 100.0 {
            return (jumps, after, f64::from(k + 1) * 0.002);
        }
    }
    (jumps, after, f64::INFINITY)
}

#[test]
fn a_v4_launch_holds_the_bite_window_without_chatter() {
    let Some(dir) = fleet_dir() else {
        println!("SKIP  fleet: not exported here");
        return;
    };
    let cars = launch_cars(&dir);
    if std::env::var_os("LC_SIM_REQUIRE_FLEET").is_some() {
        assert!(cars.len() >= 10, "the fleet has its launch cars ({})", cars.len());
    }
    let mut bad = Vec::new();
    for (id, json) in &cars {
        let (j3, a3, t3) = launch(id, json, PhysicsModel::V3);
        let (j4, a4, t4) = launch(id, json, PhysicsModel::V4);
        println!("{id:16} engagement jumps to the first lock V3 {j3:3} V4 {j4:3}, after it V3 {a3} V4 {a4}; 0-100 km/h V3 {t3:.2} s V4 {t4:.2} s");
        // One jump is the clutch locking when the wheels catch up with the window
        if j4 > j3 + 1 {
            bad.push(format!("{id}: V4's clutch chatters ({j4} jumps, V3 {j3})"));
        }
        match PUBLISHED_0_100_S.iter().find(|(car, _)| car == id) {
            Some(&(_, t)) if !(0.9 * t..=1.1 * t).contains(&t4) => {
                bad.push(format!("{id}: V4 0-100 km/h {t4:.2} s against the published {t:.2} s"));
            }
            None if t4.is_nan() || t4 > 1.1 * t3 => {
                bad.push(format!("{id}: V4 0-100 km/h {t4:.2} s against V3's {t3:.2} s"));
            }
            _ => {}
        }
    }
    assert!(bad.is_empty(), "{}", bad.join("\n"));
}
