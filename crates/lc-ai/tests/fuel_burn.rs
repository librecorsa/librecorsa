//! Fuel burns step by step, lightens the car, and a dry tank stops the engine's power (`F12026CarSim`'s tick).
//!
//! On flat ground, flat out: the burn is the profile's flow × the engine map's share × throttle (on V4, the car's own:
//! `lc_ai::v4_calibration`, the LC26's by its engine's work), the car's mass falls by what is burnt, a car whose fuel use is off burns
//! nothing, and a dry tank gives no drive. A registration's `fuel` (the profile's fields) is read and checked, and
//! its `carId` brings V4's own flow over it.
//!
//! On Istanbul Park (the files of `v4_ffb_band`, `LC_TRACK_ORACLE_DIR`; skipped without them unless
//! `LC_TRACK_REQUIRE_ISTANBUL=1`): an AI lap's fuel, at the pace the TS measures a race's fuel at
//! (`RACE_FUEL_PACE`), within 5 % of the TS sim's own full-physics lap of it (`scripts/ai/measure-rail-fuel.ts`, the
//! car's line on its race-fuel plan grip): 3.240 kg in 112.9 s for the AMG GT3 and 2.130 kg in 91.7 s for the LC26,
//! scaled by the flow the lap runs at over the TS profile's (both cars run it at a constant flow × throttle: the LC26 at
//! its profile's, so the lap checks the driver's throttle and not V4's flow).

use std::path::PathBuf;
use std::sync::Arc;

use lc_ai::driver::AiDriverConfig;
use lc_ai::fuel::FuelFlow;
use lc_ai::planner::{CarLimits, DrivePlan, GgvTable};
use lc_ai::spline::{AiTrack, CenterlineSample, circuit_air_density_at, resample_periodic, sample_grid};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
use lc_sim::vehicle::VehicleInputs;
use serde_json::Value;

#[path = "support/circuit.rs"]
mod circuit;

const DT: f64 = 0.002;
/// `RACE_FUEL_PACE`: the pace the TS measures a race's fuel at.
const RACE_FUEL_PACE: f64 = 1.03;

/// The flow of the built-in car `code` on `model`: the TS profile's on V3, V4's own on V4.
fn flow_of(code: u32, model: PhysicsModel) -> FuelFlow {
    match (code == VEHICLE_CODE_AMG_GT3, model) {
        (true, PhysicsModel::V3) => FuelFlow::Constant(0.036),
        (false, PhysicsModel::V3) => FuelFlow::Constant(0.0278),
        (true, PhysicsModel::V4) => FuelFlow::Constant(0.028),
        // 421.3 kW at the crank from 3000 MJ/h of a 39.5 MJ/kg fuel
        (false, PhysicsModel::V4) => FuelFlow::EngineWork { fuel_j_per_kg: 421.3e3 / (3.0e9 / 3600.0) * 39.5e6, idle_kg_s: 0.0007 },
    }
}

fn flat_out(code: u32, model: PhysicsModel, fuel_use: bool, seconds: f64) -> (f64, f64, f64, f64) {
    let mut w = SimWorld::on_flat_ground().with_physics_model(model);
    w.set_fuel_use(0, fuel_use).unwrap();
    w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    let (fuel0, mass0) = (w.cars()[0].vehicle.fuel_mass_kg(), w.cars()[0].vehicle.total_mass_kg);
    let mut inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
    inputs[0].throttle = 1.0;
    // The expected burn, step by step from the car as it is (the TS formula, written out)
    let flow = flow_of(code, model);
    let mut expect = 0.0;
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    for _ in 0..(seconds / DT) as u32 {
        w.step_500hz(&inputs);
        let v = &w.cars()[0].vehicle;
        let map = [1.04, 1.0, 0.96, 0.90, 0.85];
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let m = map.get((v.engine_map as usize).wrapping_sub(1)).copied().unwrap_or(0.85);
        expect += match &flow {
            FuelFlow::Constant(kg_s) if v.telemetry.throttle > 0.01 => kg_s * m * v.telemetry.throttle * DT,
            FuelFlow::EngineWork { fuel_j_per_kg, idle_kg_s } => idle_kg_s.max(v.ice_mechanical_power_w / fuel_j_per_kg) * DT,
            _ => 0.0,
        };
    }
    let v = &w.cars()[0].vehicle;
    (fuel0 - v.fuel_mass_kg(), expect, mass0 - v.total_mass_kg, v.speed_ms())
}

#[test]
fn fuel_burns_at_the_profiles_flow_and_lightens_the_car() {
    for model in [PhysicsModel::V3, PhysicsModel::V4] {
        for (code, name) in [(VEHICLE_CODE_AMG_GT3, "amg-gt3"), (VEHICLE_CODE_LC26, "lc26")] {
            let (burnt, expect, lighter, _) = flat_out(code, model, true, 10.0);
            println!("{name} {model:?}: 10 s flat out burnt {burnt:.4} kg (the formula {expect:.4} kg), {lighter:.4} kg lighter");
            assert!(burnt > 0.15, "{name} burns");
            assert!((burnt - expect).abs() < 1e-9, "{name} {model:?}: {burnt} kg against the formula's {expect}");
            assert!((lighter - burnt).abs() < 1e-9, "{name}: the car is lighter by what it burnt");
            let (none, ..) = flat_out(code, model, false, 10.0);
            assert!(none.abs() < 1e-12, "{name}: fuel use off burns nothing ({none})");
        }
    }
}

#[test]
fn a_dry_tank_gives_no_drive() {
    let run = |fuel_use: bool| {
        let mut w = SimWorld::on_flat_ground();
        w.set_fuel_use(0, fuel_use).unwrap();
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        w.cars_mut()[0].vehicle.set_fuel_mass(0.0);
        let mut inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
        inputs[0].throttle = 1.0;
        for _ in 0..1500 {
            w.step_500hz(&inputs);
        }
        w.cars()[0].vehicle.speed_ms()
    };
    let (dry, unburnt) = (run(true), run(false));
    println!("3 s flat out on an empty tank: {dry:.2} m/s burning fuel, {unburnt:.2} m/s with fuel use off");
    assert!(dry < 0.5, "an empty tank that burns gives no drive ({dry:.2} m/s)");
    assert!(unburnt > 10.0, "fuel use off: the tank's level does not matter ({unburnt:.2} m/s)");
}

#[test]
fn a_registrations_fuel_is_read_and_checked() {
    let lc26 = lc_sim::config::builtin::builtin_car(VEHICLE_CODE_LC26).unwrap().json;
    let mut w = SimWorld::on_flat_ground();
    for fuel in [
        r#"{"fuelLPerS1000Rpm": 0.003}"#,
        r#"{"fuelFlowCurveKgS": [[0, 0.001], [6000, 0.02], [12000, 0.03]]}"#,
        r#"{"fuelFlowKgS": 0.03}"#,
        r#"{"fuelFromEngineWork": {"brakeThermalEfficiency": 0.37, "lowerHeatingValueMJPerKg": 43.5, "idleKgS": 0.0007}}"#,
        "{}",
    ] {
        w.register_car_config_json(70, &format!(r#"{{"config": {lc26}, "fuel": {fuel}}}"#)).unwrap();
        w.set_fuel_use(0, true).unwrap();
        w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        let fuel0 = w.cars()[0].vehicle.fuel_mass_kg();
        let mut inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
        inputs[0].throttle = 1.0;
        for _ in 0..1000 {
            w.step_500hz(&inputs);
        }
        let burnt = fuel0 - w.cars()[0].vehicle.fuel_mass_kg();
        println!("{fuel}: {burnt:.4} kg in 2 s");
        assert!(burnt > 0.0 && burnt < 0.2, "{fuel}: {burnt} kg");
    }
    for bad in [r#"{"fuelFlowKgS": -1}"#, r#"{"fuelFlow": 0.03}"#, r#"{"fuelFlowCurveKgS": [[0]]}"#, r#"{"fuelFromEngineWork": {"idleKgS": 0.001}}"#] {
        assert!(w.register_car_config_json(71, &format!(r#"{{"config": {lc26}, "fuel": {bad}}}"#)).is_err(), "{bad}");
    }
}

#[test]
fn a_measured_car_burns_v4s_own_flow_over_its_profiles() {
    let lc26 = lc_sim::config::builtin::builtin_car(VEHICLE_CODE_LC26).unwrap().json;
    let profile = r#"{"fuelLPerS1000Rpm": 0.002}"#;
    let flow = |model: PhysicsModel, id: &str| {
        let mut w = SimWorld::on_flat_ground().with_physics_model(model);
        let id = if id.is_empty() { String::new() } else { format!(r#", "carId": "{id}""#) };
        w.register_car_config_json(70, &format!(r#"{{"config": {lc26}, "fuel": {profile}{id}}}"#)).unwrap();
        w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        w.cars()[0].fuel_flow.clone()
    };
    // The LMP2's profile burns 60 % short; on V4 its id brings its own flow, on V3 the profile's stays
    assert_eq!(flow(PhysicsModel::V4, "oreca-07"), FuelFlow::PerRpm(0.005));
    assert_eq!(flow(PhysicsModel::V3, "oreca-07"), FuelFlow::PerRpm(0.002));
    assert_eq!(flow(PhysicsModel::V4, ""), FuelFlow::PerRpm(0.002), "no id: the profile's");
    assert_eq!(flow(PhysicsModel::V4, "lc25"), FuelFlow::PerRpm(0.002), "lc25: its profile's");
    // The built-in cars
    for (code, model, want) in [
        (VEHICLE_CODE_LC26, PhysicsModel::V4, flow_of(VEHICLE_CODE_LC26, PhysicsModel::V4)),
        (VEHICLE_CODE_AMG_GT3, PhysicsModel::V4, FuelFlow::Constant(0.028)),
        (VEHICLE_CODE_LC26, PhysicsModel::V3, FuelFlow::default()),
        (VEHICLE_CODE_AMG_GT3, PhysicsModel::V3, FuelFlow::Constant(0.036)),
    ] {
        let mut w = SimWorld::on_flat_ground().with_physics_model(model);
        w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        assert_eq!(w.cars()[0].fuel_flow, want, "{code} {model:?}");
    }
}

fn istanbul() -> Option<(Vec<u8>, Value, AiTrack)> {
    let dir = std::env::var_os("LC_TRACK_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-track-oracle")), PathBuf::from);
    let (Ok(lctg), Ok(json)) = (std::fs::read(dir.join("istanbul_park.lctg")), std::fs::read(dir.join("istanbul_park.track_data.json"))) else {
        assert!(std::env::var("LC_TRACK_REQUIRE_ISTANBUL").as_deref() != Ok("1"), "Istanbul Park files required in {}", dir.display());
        println!("SKIP  Istanbul Park files not here");
        return None;
    };
    let data: Value = serde_json::from_slice(&json).unwrap();
    let f = |v: &Value| v.as_f64().unwrap();
    let samples: Vec<CenterlineSample> = data["samples"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| CenterlineSample { x: f(&s["p"][0]), y: f(&s["p"][1]), z: f(&s["p"][2]), width: f(&s["w"]), bank_rad: f(&s["b"]), kerb_l: s["kL"].as_u64() == Some(1), kerb_r: s["kR"].as_u64() == Some(1) })
        .collect();
    let track = AiTrack::from_centerline(&samples, f(&data["metadata"]["lengthMeters"])).unwrap();
    Some((lctg, data, track))
}

/// The flow the lap against the TS sim's runs at: V4's own for the AMG, the profile's for the LC26.
fn lap_flow(code: u32) -> FuelFlow {
    flow_of(code, if code == VEHICLE_CODE_AMG_GT3 { PhysicsModel::V4 } else { PhysicsModel::V3 })
}

/// kg burnt and seconds taken over the AI's second lap.
fn lap_fuel(lctg: &[u8], data: &Value, track: &AiTrack, code_in: u32, model: &str, line: &str, grip: f64) -> (f64, f64) {
    // The AMG as the TS lap drove it (its 1365 kg config, not V4's real weight, which the baked plan does not know) and
    // with V4's own flow: its config and tables, registered with no carId and the flow V4 gives the car
    let code = if code_in == VEHICLE_CODE_AMG_GT3 {
        let garage = r#"{"wing_click_deg":[0.4,0.6],"fuel_default_kg":30,"fuel_min_kg":5,"fuel_max_kg":74,"steer_ratio_base":12.6,"static_toe_deg":[0,0],"cockpit_diff":false}"#;
        let FuelFlow::Constant(flow) = lap_flow(code_in) else { unreachable!() };
        Some((70, format!(r#"{{"config": {}, "garage": {garage}, "fuel": {{"fuelFlowKgS": {flow}}}}}"#, lc_sim::config::AMG_GT3_JSON)))
    } else {
        None
    };
    let ro: Vec<f64> = data["samples"].as_array().unwrap().iter().map(|s| s[line].as_f64().unwrap()).collect();
    let plan = Arc::new(DrivePlan::new(track, &resample_periodic(&ro, track), CarLimits::new(GgvTable::for_model(model).unwrap(), grip)));
    let mut w = SimWorld::on_flat_ground();
    let code = match code {
        Some((c, json)) => {
            w.register_car_config_json(c, &json).unwrap();
            c
        }
        None => code_in,
    };
    w.load_track_lctg(lctg).unwrap();
    w.set_air_density(circuit_air_density_at(data["metadata"]["baseAltitudeM"].as_f64().unwrap(), 27.0));
    w.load_ai_track(track.clone());
    // The circuit as the page loads it, so a hybrid's lap energy resets at the line
    let dir = std::env::var_os("LC_TRACK_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-track-oracle")), PathBuf::from);
    w.load_circuit_json(&circuit::circuit_json(&dir, "istanbul_park", data).0).unwrap();
    w.set_fuel_use(0, true).unwrap();
    // (the TS sim's road left a tyre all of its grip)
    w.hold_full_grip(true);
    let s0 = 30.0;
    let t = w.ai_track().unwrap();
    let (x, y, z) = t.world_pos(s0, sample_grid(&plan.n, s0, plan.ds));
    w.spawn_car(0, code, x, y, z, t.heading_rad(s0), sample_grid(&plan.v_expected, s0, plan.ds).min(40.0)).unwrap();
    w.cars_mut()[0].fuel_flow = lap_flow(code_in);
    w.enable_ai_driver(0, plan, AiDriverConfig { skill: RACE_FUEL_PACE, ..AiDriverConfig::default() }).unwrap();
    let inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
    let len = track.length_m;
    let (mut prev, mut crossings, mut at) = (f64::NAN, 0, (0.0, 0u32));
    for step in 0..200_000u32 {
        w.step_500hz(&inputs);
        let s = w.car_projections()[0].s;
        if prev > 0.9 * len && s < 0.1 * len {
            crossings += 1;
            let fuel = w.cars()[0].vehicle.fuel_mass_kg();
            if crossings == 1 {
                at = (fuel, step);
            } else {
                assert!(w.lap_energy_without_circuit().is_none(), "a lap ran with no circuit loaded");
                return (at.0 - fuel, f64::from(step - at.1) * DT);
            }
        }
        prev = s;
    }
    panic!("no lap");
}

#[test]
fn an_ai_laps_fuel_is_the_ts_sims() {
    let Some((lctg, data, track)) = istanbul() else { return };
    // The TS full-physics lap at Istanbul Park: (kg, s), and the plan grip it drove
    for (code, model, line, grip, ts) in [(VEHICLE_CODE_AMG_GT3, "amg-gt3", "roGt3", 1.0, (3.240, 112.9)), (VEHICLE_CODE_LC26, "lc26", "ro", 1.04, (2.130, 91.7))] {
        let (FuelFlow::Constant(at), FuelFlow::Constant(profile)) = (lap_flow(code), flow_of(code, PhysicsModel::V3)) else { unreachable!() };
        let ts = (ts.0 * at / profile, ts.1);
        let (kg, s) = lap_fuel(&lctg, &data, &track, code, model, line, grip);
        println!("{model}: {kg:.3} kg in {s:.2} s; TS at this flow {:.3} kg in {:.2} s: x{:.3}", ts.0, ts.1, kg / ts.0);
        assert!((kg / ts.0 - 1.0).abs() <= 0.05, "{model}: {kg:.3} kg a lap against the TS lap's {:.3}", ts.0);
    }
}

#[test]
fn field_respawn_restores_even_the_last_fraction_of_a_kilogram() {
    let mut w = SimWorld::on_flat_ground();
    for kg in [0.25, 0.0, 80.0] {
        w.spawn_car(5, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        w.set_car_fuel(5, kg, true).unwrap();
        assert_eq!(w.cars()[0].vehicle.fuel_mass_kg(), kg.min(74.0));
        assert!(w.cars()[0].burns_fuel);
    }
    for (idx, kg) in [(0, 1.0), (1, 1.0), (5, f64::NAN), (5, f64::INFINITY), (5, -1.0)] {
        assert!(w.set_car_fuel(idx, kg, false).is_err());
        assert_eq!(w.cars()[0].vehicle.fuel_mass_kg(), 74.0);
        assert!(w.cars()[0].burns_fuel);
    }
    w.set_car_fuel(5, 1.0, false).unwrap();
    assert!(!w.cars()[0].burns_fuel);
}

#[test]
fn every_car_stops_when_dry() {
    for model in [PhysicsModel::V3, PhysicsModel::V4] {
        for idx in [0, 5] {
            let mut w = SimWorld::on_flat_ground().with_physics_model(model);
            w.spawn_car(idx, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
            w.set_fuel_use(idx, true).unwrap();
            w.cars_mut()[0].vehicle.set_fuel_mass(0.0);
            let mut inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
            inputs[0].throttle = 1.0;
            for _ in 0..1500 {
                w.step_500hz(&inputs);
            }
            let v = &w.cars()[0].vehicle;
            assert_eq!(v.fuel_mass_kg(), 0.0);
            assert!(v.speed_ms() < 0.5, "{model:?}, place {idx}: {} m/s", v.speed_ms());
            assert!(!w.cars()[0].retired, "no driver on it: nobody retires it");
        }
    }
}
