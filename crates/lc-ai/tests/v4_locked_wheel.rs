//! What a locked wheel keeps of the braking a wheel held at its best slip has, on the whole car: the sliding law
//! (`lc_sim::v4::slide_v4`) against what it was measured from. Stops from 100 km/h on flat ground, read from 80 to
//! 10 km/h.
//!
//! The road tyres are two road cars' of the fleet the generator exported (`$LC_SIM_ORACLE_DIR/fleet`, else
//! `target/lc-sim-oracle/fleet`); without it that test skips, unless `LC_SIM_REQUIRE_FLEET` is set. The slick and the
//! period tyre are on the GT3 preset. A wet road is held against its source in the law's own test (`slide_v4`): on a
//! car the compound's wet temperature multiplier also reads sliding speed and heat, so a stop there is not the law's.

use lc_ai::v4_calibration::{apply_grip_and_brakes, apply_mass};
use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::v4::belt::TyreConstruction;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

const DT: f64 = 0.002;
/// The slip ratios the brakes are held at, the best of which is the car's braking with a turning wheel.
const HELD_SLIPS: [f64; 6] = [-0.07, -0.085, -0.10, -0.115, -0.13, -0.15];

/// How a stop is set up: the tyres' temperature (°C) and construction.
#[derive(Clone, Copy)]
struct Setup {
    tyre_c: f64,
    built: TyreConstruction,
}

const SLICKS: Setup = Setup { tyre_c: 80.0, built: TyreConstruction::RadialSlick };

/// The mean braking (g) from 80 to 10 km/h: pedal to the floor, or with each wheel's brake trimmed to hold `slip`.
fn stop(cfg: &CarPhysicsConfig, setup: Setup, slip: Option<f64>) -> f64 {
    let mut cfg = cfg.clone();
    // Torque enough to lock all four wheels
    cfg.brakes.max_torque_nm *= 3.0;
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    let mut options = VehiclePhysicsOptions::new(cfg);
    options.model = PhysicsModel::V4;
    let mut c = VehiclePhysics::new(options);
    c.set_v4_tyre_construction(setup.built);
    c.reset(0.0, 0.0, 0.0, 30.0, false, &ground, None);
    c.set_uniform_tyre_temps(setup.tyre_c);
    let coast = VehicleInputs { neutral: Some(true), ..Default::default() };
    for _ in 0..5000 {
        if c.speed_ms() <= 100.0 / 3.6 {
            break;
        }
        c.step(DT, &coast, &env);
    }
    let mut scale = [if slip.is_some() { 0.15 } else { 1.0_f64 }; 4];
    let (mut from, mut to, mut dist) = (None, 0.0, 0.0);
    for _ in 0..20_000 {
        if c.speed_ms() < 10.0 / 3.6 {
            break;
        }
        if let Some(target) = slip {
            for (s, w) in scale.iter_mut().zip(&c.wheels) {
                *s = (*s + ((w.slip_ratio - target) * 0.08).clamp(-0.02, 0.004)).clamp(0.02, 1.0);
            }
        }
        c.step(DT, &VehicleInputs { brake: 1.0, brake_wheel_scale: Some(scale), ..Default::default() }, &env);
        if c.speed_ms() <= 80.0 / 3.6 {
            from.get_or_insert(c.speed_ms());
            to = c.speed_ms();
            dist += c.speed_ms() * DT;
        }
    }
    let from: f64 = from.expect("the car never slowed to 80 km/h");
    (from * from - to * to) / (2.0 * dist) / 9.81
}

/// A locked wheel's braking as a share of the best a held slip gives.
fn locked_share(name: &str, cfg: &CarPhysicsConfig, setup: Setup) -> f64 {
    let best = HELD_SLIPS.iter().map(|&s| stop(cfg, setup, Some(s))).fold(0.0, f64::max);
    let locked = stop(cfg, setup, None);
    println!("{name}: locked {locked:.3} g, held at its best slip {best:.3} g: {:.3}", locked / best);
    locked / best
}

#[test]
fn a_road_cars_locked_wheels_keep_what_was_measured() {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), std::path::PathBuf::from)
        .join("fleet");
    for id in ["liana", "vw-scirocco-gtx"] {
        let Ok(json) = std::fs::read_to_string(dir.join(format!("{id}.json"))) else {
            assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "{id} is missing from {}", dir.display());
            println!("SKIP  fleet: {id} not exported here");
            return;
        };
        let mut cfg = CarPhysicsConfig::from_json_str(&json).unwrap();
        apply_grip_and_brakes(id, &mut cfg);
        apply_mass(id, &mut cfg);
        // On dry roads 20 late cars stop about 12 % harder with ABS than locked (SAE 2023-01-0616): 0.82 to 0.87 of
        // their peak locked
        for tyre_c in [30.0, 75.0] {
            let got = locked_share(&format!("{id} at {tyre_c} C"), &cfg, Setup { tyre_c, ..SLICKS });
            assert!((0.82..=0.87).contains(&got), "{id} at {tyre_c} C: {got}");
        }
    }
}

#[test]
fn a_locked_slick_and_a_period_tyre_keep_what_was_measured() {
    let slick = CarPhysicsConfig::amg_gt3();
    // A slick's level along its slip, 0.70, is stated with the slide's heat in it
    let got = locked_share("slick", &slick, SLICKS);
    assert!((0.66..=0.76).contains(&got), "slick {got}");
    // Road rubber on a 1960s cross-ply: 0.88 of the peak locked (TRB Research Record 621), a car of 1964 0.82
    // (Texas Transportation Institute 163-2F)
    let mut road_rubber = slick.clone();
    for t in road_rubber.tyre_compounds.values_mut() {
        t.thermal_data.surface_heat_capacity = 1200.0;
        t.model_data.dy0 = 1.2;
    }
    let got = locked_share("period", &road_rubber, Setup { built: TyreConstruction::BiasSlick, ..SLICKS });
    assert!((0.82..=0.91).contains(&got), "period {got}");
}
