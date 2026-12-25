//! V4 keeps the tyre's vertical damping. The tyre's data gives one rate and one damper for the whole tyre (V3 puts
//! both between the hub and the road); V4 splits the tyre into the tread and the sidewall in series, its belt
//! between them. With the whole damper on the tread and only the belt's own 8 % on the sidewall, the body's bounce
//! lost much of the tyre's damping: on the KA100, whose springs are its chassis (300 kN/m) with little damping of
//! their own, the body's mode fell from about 0.19 of critical to 0.08, its wheel loads swung twice as wide over a
//! Spielberg lap, and the kart slid off where V3's held on. Each part now takes the tyre's damping in the share it
//! takes of the rate, so the two in series are the tyre's own.
//!
//! Each car is dropped 15 mm onto flat ground at rest and left: the body's heave after the first bounce settles
//! about as fast on V4 as on V3.

use std::path::PathBuf;

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, builtin_car};
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{FIXED_DT, VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

fn fleet(id: &str) -> Option<CarPhysicsConfig> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into)
        .join("fleet");
    match std::fs::read_to_string(dir.join(format!("{id}.json"))) {
        Ok(json) => Some(CarPhysicsConfig::from_json_str(&json).unwrap_or_else(|e| panic!("{id}: {e:?}"))),
        Err(_) => {
            assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {id} is missing");
            None
        }
    }
}

/// The body's heave (m) about where it settles, every step for 1.5 s after a 15 mm drop at rest.
fn drop_heave(cfg: &CarPhysicsConfig, model: PhysicsModel) -> Vec<f64> {
    let mut options = VehiclePhysicsOptions::new(cfg.clone());
    options.model = model;
    let mut c = VehiclePhysics::new(options);
    let ground = FlatGroundQuery::new(0.0);
    c.reset(0.0, 0.0, 0.0, 0.0, false, &ground, None);
    c.set_uniform_tyre_temps(60.0);
    c.update_basis();
    let env = VehicleEnv::ground(&ground);
    let inputs = VehicleInputs { brake: 1.0, ..VehicleInputs::default() };
    // Settle, then drop the body 15 mm
    for _ in 0..(2.0 / FIXED_DT) as usize {
        c.step(FIXED_DT, &inputs, &env);
    }
    let rest = c.position.y;
    c.position.y += 0.015;
    let mut y = Vec::new();
    for _ in 0..(1.5 / FIXED_DT) as usize {
        c.step(FIXED_DT, &inputs, &env);
        y.push(c.position.y);
    }
    let end = y[y.len() - 1];
    assert!((end - rest).abs() < 0.003, "{model:?} settled {:.4} m from where it rested", end - rest);
    y.iter().map(|v| v - end).collect()
}

/// The RMS of the heave from the first bounce's end (the first time it returns through its rest after the drop's
/// fall) over the next 0.5 s: how much the bounce still rings.
fn ringing(y: &[f64]) -> f64 {
    let first_up = y.iter().position(|&v| v < 0.0).expect("the body fell through its rest");
    let back = first_up + y[first_up..].iter().position(|&v| v > 0.0).expect("the body came back up");
    let n = (0.5 / FIXED_DT) as usize;
    let w = &y[back..(back + n).min(y.len())];
    (w.iter().map(|v| v * v).sum::<f64>() / w.len() as f64).sqrt()
}

fn check(id: &str, cfg: &CarPhysicsConfig) {
    let v3 = ringing(&drop_heave(cfg, PhysicsModel::V3));
    let v4 = ringing(&drop_heave(cfg, PhysicsModel::V4));
    eprintln!("{id}: body heave RMS after the first bounce V3 {:.3} mm, V4 {:.3} mm", v3 * 1e3, v4 * 1e3);
    assert!(v4 < 1.3 * v3, "{id}: V4's body rings {:.2}× V3's after a drop", v4 / v3);
}

#[test]
fn the_ka100s_body_settles_on_v4_as_on_v3() {
    if let Some(cfg) = fleet("ka100") {
        check("ka100", &cfg);
    }
}

#[test]
fn the_amgs_body_settles_on_v4_as_on_v3() {
    let cfg = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    check("amg-gt3", &cfg);
}
