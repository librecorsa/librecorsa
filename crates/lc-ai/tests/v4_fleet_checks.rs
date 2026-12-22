//! Three checks every car of the fleet has to pass on V4, whatever its data says, since no real car can fail them:
//!
//! 1. **Inertia**: the body's three moments obey the triangle every body does (none more than the other two together),
//!    and its roll radius of gyration is at least 0.2 m. The body's yaw is the whole car's less its hubs', which V4
//!    turns with the car in yaw but moves on their own in pitch and roll.
//! 2. **Engine efficiency**: flat out at its power's peak, the crank gets 20–40 % of the fuel's energy (43 MJ/kg), up
//!    to 55 % on the hybrid F1 cars. A racing engine's best is about 31 %, a street turbo's 23 % (see
//!    `lc_ai::v4_calibration`, **Fuel**).
//! 3. **Dropped at any angle**: from rest, its wheels 1 m up, upright, on its side or upside down, the car never has
//!    more energy than it started with: nothing drives it.
//!
//! The cars are the fleet the generator exported (`$LC_SIM_ORACLE_DIR/fleet`, else `target/lc-sim-oracle/fleet`, as
//! `v4_fleet_drivability` reads them), under their ids, so with V4's own values. Without the export the suite skips,
//! unless `LC_SIM_REQUIRE_FLEET` is set, which fails it instead. The kart does not race on V4 and is left out.

use std::path::PathBuf;

use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics};
use lc_track::FlatGroundQuery;

const DT: f64 = 0.002;
const G: f64 = 9.80665;
/// The code the suite registers each fleet car under.
const CODE: u32 = 60;
/// The cars whose hybrid F1 engine may turn over 40 % of its fuel into work.
const F1_HYBRIDS: [&str; 3] = ["lc25", "lc26", "f12026-car"];

/// Fails the test with every check that failed, one per line.
fn report(test: &str, fails: &[String]) {
    assert!(fails.is_empty(), "{test}: {} failed:\n  {}", fails.len(), fails.join("\n  "));
}

/// The fleet's cars, `(id, config JSON)`, sorted by id, without the kart; `None` when it is not exported here.
fn fleet() -> Option<Vec<(String, String)>> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into)
        .join("fleet");
    let required = std::env::var_os("LC_SIM_REQUIRE_FLEET").is_some();
    if !dir.is_dir() {
        assert!(!required, "LC_SIM_REQUIRE_FLEET set but {} is missing", dir.display());
        println!("SKIP  fleet: not exported here");
        return None;
    }
    let mut cars: Vec<(String, String)> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .map(|p| (p.file_stem().unwrap().to_string_lossy().into_owned(), std::fs::read_to_string(&p).unwrap()))
        .filter(|(id, _)| id != "ka100")
        .collect();
    cars.sort();
    assert!(!required || cars.len() == 35, "the V4 fleet is 35 cars, not {}", cars.len());
    Some(cars)
}

/// The car on flat ground at `speed_ms`, as the game registers it.
fn world(id: &str, json: &str, speed_ms: f64) -> SimWorld {
    let mut w = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
    w.register_car_config_json(CODE, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).unwrap_or_else(|e| panic!("{id}: {e}"));
    w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, speed_ms).unwrap_or_else(|e| panic!("{id}: {e}"));
    w
}

#[test]
fn every_bodys_inertia_is_one_a_body_can_have() {
    let Some(cars) = fleet() else { return };
    let mut fails = Vec::new();
    for (id, json) in &cars {
        let mut w = world(id, json, 0.0);
        let v = &mut w.cars_mut()[0].vehicle;
        v.set_fuel_mass(0.0);
        let hubs: f64 = v.axles.iter().map(|a| 2.0 * a.unsprung_mass).sum();
        let hubs_yaw: f64 = v.wheels.iter().map(|w| v.axles[usize::from(!w.is_front)].unsprung_mass * (w.hardpoint.x * w.hardpoint.x + w.hardpoint.z * w.hardpoint.z)).sum();
        let (pitch, yaw, roll) = (v.inertia_body.x, v.inertia_body.y - hubs_yaw, v.inertia_body.z);
        let radius = det64::sqrt(roll / (v.total_mass_kg - hubs));
        println!("{id:18} body pitch {pitch:6.0} yaw {yaw:6.0} roll {roll:5.0} kg m2, roll radius {radius:.3} m");
        // Half a per cent for the figures' own rounding
        for (name, one, others) in [("yaw", yaw, pitch + roll), ("pitch", pitch, yaw + roll), ("roll", roll, yaw + pitch)] {
            if one > 1.005 * others {
                fails.push(format!("{id}: the body's {name} inertia {one:.0} kg m2 is over the other two's {others:.0}"));
            }
        }
        if radius < 0.2 {
            fails.push(format!("{id}: the body's roll radius of gyration is {radius:.3} m"));
        }
    }
    report("inertia", &fails);
}

#[test]
fn every_engine_gets_a_believable_share_of_its_fuel_to_the_crank() {
    let Some(cars) = fleet() else { return };
    let mut fails = Vec::new();
    for (id, json) in &cars {
        let mut w = world(id, json, 20.0);
        w.set_fuel_use(0, true).unwrap();
        let mut inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
        inputs[0].throttle = 1.0;
        // The crank's peak power through the gears, and the fuel it burns there (W, J/s of 43 MJ/kg)
        let mut peak = (0.0, 1.0);
        for _ in 0..5000 {
            let kg = w.cars()[0].vehicle.fuel_mass_kg();
            w.step_500hz(&inputs);
            let v = &w.cars()[0].vehicle;
            if v.telemetry.throttle > 0.99 && v.ice_mechanical_power_w > peak.0 {
                peak = (v.ice_mechanical_power_w, (kg - v.fuel_mass_kg()) / DT * 43e6);
            }
        }
        let share = peak.0 / peak.1;
        let most = if F1_HYBRIDS.contains(&id.as_str()) { 0.55 } else { 0.40 };
        println!("{id:18} {:.0} kW at the crank from {:.1} g/s: {:.1} %", peak.0 / 1e3, peak.1 / 43e3, 100.0 * share);
        if !(0.20..=most).contains(&share) {
            fails.push(format!("{id}: {:.1} % of the fuel's energy reaches the crank ({:.0} kW from {:.1} g/s)", 100.0 * share, peak.0 / 1e3, peak.1 / 43e3));
        }
    }
    report("engine efficiency", &fails);
}

/// The car's energy (J/kg): its body's and its hubs', moving, turning and lifted. The springs and tyres are left out:
/// they start as good as empty, so what they hold later can only be missing from this.
fn energy_j_kg(v: &VehiclePhysics) -> f64 {
    let mut to_body = v.quaternion;
    to_body.invert();
    let mut w = v.angular_velocity;
    w.apply_quaternion(to_body);
    let i = v.inertia_body;
    let turning = 0.5 * (i.x * w.x * w.x + i.y * w.y * w.y + i.z * w.z * w.z);
    let level = 0.5 * v.total_mass_kg * (v.velocity.x * v.velocity.x + v.velocity.z * v.velocity.z);
    let mut upright = v.sprung_mass_kg * (0.5 * v.velocity.y * v.velocity.y + G * v.position.y);
    for wheel in &v.wheels {
        upright += v.axles[usize::from(!wheel.is_front)].unsprung_mass * (0.5 * wheel.hub_vy * wheel.hub_vy + G * wheel.hub_y);
    }
    (turning + level + upright) / v.total_mass_kg
}

/// `v` held still in the air, rolled over by `roll_deg`, until its wheels hang still, then lowered until the lowest
/// tyre is 1 m up.
fn hang(v: &mut VehiclePhysics, roll_deg: f64, env: &VehicleEnv<'_>) {
    let half = 0.5 * roll_deg.to_radians();
    let up = v.position.y + 6.0;
    for w in &mut v.wheels {
        w.hub_y += 6.0;
        w.contact_y = f64::NAN;
    }
    for _ in 0..750 {
        v.quaternion.set(0.0, 0.0, det64::sin(half), det64::cos(half));
        v.position.set(0.0, up, 0.0);
        v.velocity.set(0.0, 0.0, 0.0);
        v.angular_velocity.set(0.0, 0.0, 0.0);
        v.step(DT, &VehicleInputs::default(), env);
    }
    v.quaternion.set(0.0, 0.0, det64::sin(half), det64::cos(half));
    v.velocity.set(0.0, 0.0, 0.0);
    v.angular_velocity.set(0.0, 0.0, 0.0);
    let lowest = v.wheels.iter().map(|w| w.hub_y - w.rolling_radius).fold(v.position.y, f64::min);
    v.position.y -= lowest - 1.0;
    for w in &mut v.wheels {
        w.hub_y -= lowest - 1.0;
        w.hub_vy = 0.0;
    }
}

#[test]
fn a_car_dropped_at_any_angle_gains_no_energy() {
    let Some(cars) = fleet() else { return };
    let flat = FlatGroundQuery::default();
    let env = VehicleEnv::ground(&flat);
    let mut fails = Vec::new();
    for (id, json) in &cars {
        let mut worst = (0.0f64, 0.0);
        for roll_deg in [0.0, 45.0, 85.0, 95.0, 135.0, 180.0] {
            let mut v = world(id, json, 0.0).cars()[0].vehicle.clone();
            hang(&mut v, roll_deg, &env);
            let start = energy_j_kg(&v);
            let mut most = 0.0f64;
            for step in 0..1500 {
                v.step(DT, &VehicleInputs::default(), &env);
                let gain = energy_j_kg(&v) - start;
                if !gain.is_finite() || !v.state_is_sane() {
                    fails.push(format!("{id} at {roll_deg} deg: not a state a car can have after {:.3} s", f64::from(step) * DT));
                    most = f64::INFINITY;
                    break;
                }
                most = most.max(gain);
            }
            if most > 0.5 && most.is_finite() {
                fails.push(format!("{id} at {roll_deg} deg: {most:.1} J/kg over its start"));
            }
            if most > worst.0 {
                worst = (most, roll_deg);
            }
        }
        println!("{id:18} at most {:.3} J/kg over its start, at {} deg", worst.0, worst.1);
    }
    report("dropped at any angle", &fails);
}
