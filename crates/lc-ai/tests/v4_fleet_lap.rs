//! Every fleet car on V4 drives a full lap of Istanbul Park under the Rust AI: registered under its id as the game
//! registers it (so it carries its V4 calibration, or the record that it needs none), spawned rolling on the GT line
//! and driven on one plan for the whole fleet, the AMG GT3's limits at a margin every car can hold (half of them, about
//! 0.8 g in a slow corner: at 0.55 the Suzuki Liana, on its road tyres, runs 36 m wide near the end of the lap on V4
//! and on the TS model alike). The lap must close within its time, the car never non-finite, never stopped and never
//! further off the road's edge than a run onto the run-off.
//!
//! The plan is a check that the car drives, not a pace: a car faster than the plan runs the plan's speeds, a slower one
//! (the CAT04, the kart) runs its own.
//!
//! The circuit's files are not in git (as `ai_autonomous_race`'s, locked by length and SHA-256 the same way); without
//! them the test skips, unless `LC_TRACK_REQUIRE_ISTANBUL=1`. The cars are the fleet the generator exported
//! (`$LC_SIM_ORACLE_DIR/fleet`, else `target/lc-sim-oracle/fleet`); without it the test skips, unless
//! `LC_SIM_REQUIRE_FLEET` is set, which fails it instead and wants all 36 cars.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use lc_ai::driver::AiDriverConfig;
use lc_ai::planner::{CarLimits, DrivePlan, GgvTable};
use lc_ai::spline::{AiTrack, CenterlineSample, circuit_air_density_at, resample_periodic};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::PhysicsModel;
use lc_sim::vehicle::VehicleInputs;
use serde_json::Value;
use sha2::{Digest, Sha256};

const CODE: u32 = 60;
/// The share of the AMG GT3's limits the plan runs at.
const PLAN_GRIP: f64 = 0.50;
/// Where the lap starts: the main straight, past the grid.
const START_S: f64 = 150.0;
/// The longest a lap may take (s): the kart, the slowest car, laps in about 206 s.
const LAP_LIMIT_S: f64 = 240.0;
/// Below this speed (m/s) for [`STOPPED_S`] the car has stopped.
const STOPPED_MS: f64 = 2.0;
const STOPPED_S: f64 = 10.0;
/// Furthest past the road's edge (m) a car may run: Istanbul Park's run-off, short of its walls.
const OFF_ROAD_M: f64 = 12.0;

const FILES: [(&str, usize, &str); 3] = [
    ("lctg", 8_561_912, "27dd77aaf17e999fd2d7515f80781449da29f06dbc2228af6102279ff42b9eba"),
    ("lctw", 619_296, "5ae293172fbb24c8a035734a543b0a8a835eeab6d671a5ebdd010c854f77c43e"),
    ("track_data.json", 446_322, "03750839058935c35ffb224ff44b43322f6e04a245e2cc335c50c93ecf9d540a"),
];

fn load(dir: &Path, (kind, len, sha): (&str, usize, &str)) -> Result<Vec<u8>, String> {
    let path = dir.join(format!("istanbul_park.{kind}"));
    let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let digest: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if bytes.len() != len || digest != sha {
        return Err(format!("{} is not the Istanbul Park file this test locks ({} bytes, sha256 {digest})", path.display(), bytes.len()));
    }
    Ok(bytes)
}

/// The circuit as an empty V4 world with the AI track loaded, and the fleet's plan; `None` (skip) without its files.
fn circuit() -> Option<(SimWorld, Arc<DrivePlan>)> {
    let dir = std::env::var_os("LC_TRACK_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-track-oracle")), PathBuf::from);
    let mut files = match FILES.iter().map(|f| load(&dir, *f)).collect::<Result<Vec<_>, _>>() {
        Ok(f) => f,
        Err(why) => {
            assert!(std::env::var("LC_TRACK_REQUIRE_ISTANBUL").as_deref() != Ok("1"), "Istanbul Park files required: {why}");
            println!("SKIP  Istanbul Park files not here ({why})");
            return None;
        }
    };
    let data: Value = serde_json::from_slice(&files.pop().unwrap()).unwrap();
    let lctw = files.pop().unwrap();
    let lctg = files.pop().unwrap();
    let f = |v: &Value| v.as_f64().unwrap();
    let samples: Vec<CenterlineSample> = data["samples"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| CenterlineSample {
            x: f(&s["p"][0]),
            y: f(&s["p"][1]),
            z: f(&s["p"][2]),
            width: f(&s["w"]),
            bank_rad: f(&s["b"]),
            kerb_l: s["kL"].as_u64() == Some(1),
            kerb_r: s["kR"].as_u64() == Some(1),
        })
        .collect();
    let track = AiTrack::from_centerline(&samples, f(&data["metadata"]["lengthMeters"])).unwrap();
    let line: Vec<f64> = data["samples"].as_array().unwrap().iter().map(|s| f(&s["roGt3"])).collect();
    let plan = Arc::new(DrivePlan::new(&track, &resample_periodic(&line, &track), CarLimits::new(GgvTable::for_model("amg-gt3").unwrap(), PLAN_GRIP)));
    let mut w = SimWorld::on_flat_ground_v3().with_physics_model(PhysicsModel::V4);
    w.load_track_lctg(&lctg).unwrap();
    w.load_walls_lctw(&lctw).unwrap();
    w.set_air_density(circuit_air_density_at(f(&data["metadata"]["baseAltitudeM"]), 27.0));
    w.load_ai_track(track);
    Some((w, plan))
}

fn fleet() -> Option<Vec<(String, String)>> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into)
        .join("fleet");
    if !dir.is_dir() {
        assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", dir.display());
        println!("SKIP  fleet: not exported here");
        return None;
    }
    let mut cars: Vec<(String, String)> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .map(|p| (p.file_stem().unwrap().to_string_lossy().into_owned(), std::fs::read_to_string(&p).unwrap()))
        .collect();
    cars.sort();
    if std::env::var_os("LC_SIM_REQUIRE_FLEET").is_some() {
        assert_eq!(cars.len(), 36, "the fleet export has {} cars", cars.len());
    }
    Some(cars)
}

/// A closed lap: its time (s), its top speed (km/h) and its furthest past the road's edge (m); or what went wrong.
type Lap = Result<(f64, f64, f64), String>;

/// How car `id`'s lap went.
fn lap(empty: &SimWorld, plan: &Arc<DrivePlan>, id: &str, json: &str) -> Lap {
    let mut w = empty.clone();
    w.register_car_config_json(CODE, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).map_err(|e| format!("register: {e}"))?;
    let t = w.ai_track().unwrap().clone();
    let (x, y, z) = t.world_pos(START_S, lc_ai::spline::sample_grid(&plan.n, START_S, plan.ds));
    let roll = lc_ai::spline::sample_grid(&plan.v_expected, START_S, plan.ds).min(30.0);
    w.spawn_car(0, CODE, x, y, z, t.heading_rad(START_S), roll).map_err(|e| format!("spawn: {e}"))?;
    w.set_field_car(0, true).map_err(|e| format!("field car: {e}"))?;
    w.enable_ai_driver(0, Arc::clone(plan), AiDriverConfig::default()).map_err(|e| format!("driver: {e}"))?;
    let inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    let (mut travelled, mut last_s, mut slow_s, mut vmax, mut off_max) = (0.0, START_S, 0.0, 0.0f64, 0.0f64);
    let steps = (LAP_LIMIT_S / 0.002) as u32;
    for k in 1..=steps {
        w.step_500hz(&inputs);
        let p = w.car_projections()[0];
        let v = &w.cars()[0].vehicle;
        if ![v.position.x, v.position.y, v.position.z, v.velocity.x, v.velocity.y, v.velocity.z, p.s, p.lateral_m].iter().all(|x| x.is_finite()) {
            return Err(format!("non-finite at {travelled:.0} m"));
        }
        travelled += t.delta_s(last_s, p.s);
        last_s = p.s;
        vmax = vmax.max(p.speed_ms);
        off_max = off_max.max(p.lateral_m.abs() - 0.5 * t.at(&t.width, p.s));
        slow_s = if p.speed_ms < STOPPED_MS { slow_s + 0.002 } else { 0.0 };
        if slow_s > STOPPED_S {
            return Err(format!("stopped at {travelled:.0} m (s {:.0}, {:.1} m off the centre), gear {}", p.s, p.lateral_m, v.gear));
        }
        if travelled >= t.length_m {
            return Ok((f64::from(k) * 0.002, vmax * 3.6, off_max));
        }
    }
    Err(format!("no lap in {LAP_LIMIT_S} s: {travelled:.0} of {:.0} m", t.length_m))
}

#[test]
fn every_fleet_car_drives_a_lap_of_istanbul_on_v4() {
    let Some(cars) = fleet() else { return };
    let Some((empty, plan)) = circuit() else { return };
    println!("plan lap {:.1} s at {PLAN_GRIP} of the AMG GT3's limits", plan.lap_s);
    // One world per car, cloned from the loaded circuit, the cars run side by side on the machine's threads
    let threads = std::thread::available_parallelism().map_or(4, usize::from).min(8);
    let results: Vec<(String, Lap)> = std::thread::scope(|scope| {
        let chunks: Vec<_> = cars.chunks(cars.len().div_ceil(threads)).collect();
        let handles: Vec<_> = chunks
            .into_iter()
            .map(|chunk| {
                let (empty, plan) = (&empty, &plan);
                scope.spawn(move || chunk.iter().map(|(id, json)| (id.clone(), lap(empty, plan, id, json))).collect::<Vec<_>>())
            })
            .collect();
        handles.into_iter().flat_map(|h| h.join().unwrap()).collect()
    });
    let mut fails = Vec::new();
    for (id, r) in &results {
        match r {
            Ok((lap_s, vmax, off)) => {
                println!("{id:18} lap {lap_s:6.1} s  top {vmax:5.1} km/h  past the edge {off:4.1} m");
                if *off > OFF_ROAD_M {
                    fails.push(format!("{id}: {off:.1} m past the road's edge"));
                }
            }
            Err(why) => fails.push(format!("{id}: {why}")),
        }
    }
    assert!(fails.is_empty(), "{} of {} cars:\n  {}", fails.len(), results.len(), fails.join("\n  "));
}
