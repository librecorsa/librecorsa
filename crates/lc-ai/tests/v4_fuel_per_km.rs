//! What each car burns a kilometre on V4 (`src/lib/sim/v4-fuel-per-km.json`): what the page fills a race's cars from
//! until V4 has measured the car on the race's own circuit (`SimWorld::measure_lap`), and what its race setup checks a
//! distance against. A row is the highest burn of three circuits' flying laps by the AI's own driver at full pace on
//! the car's racing line, and its circuit; the page puts its margin on top.
//!
//! - `-- --ignored write` measures the fleet and writes the file: after the g-g-v tables (`v4_ggv_tables`), which the
//!   AI's pace comes from, and whenever a check here is red. `LC_FUEL_CARS=a,b` measures these cars only and keeps
//!   every other car's row as it is.
//! - Every fleet car has a row measured on the car it is now: its key ([`key_of`]) changes with all that
//!   [`measured_on`] covers (config, V4 calibration, tyres, V4's revision), its fuel flow and its g-g-v table.
//! - The AMG GT3's row is measured again every run, on its own circuit.
//!
//! The cars are the fleet the generator exported (`$LC_SIM_ORACLE_DIR/fleet`, else `target/lc-sim-oracle/fleet`), the
//! circuits `<circuit>.{lctg,lctw,track_data.json,circuit.json}` in `$LC_TRACK_ORACLE_DIR`, else
//! `target/lc-track-oracle`. Neither is in git: a check without its files skips, unless `LC_SIM_REQUIRE_FLEET` is set,
//! and `write` fails.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use lc_ai::SimWorld;
use lc_ai::ggv_tables_v4::{ggv_table_v4, measured_on};
use lc_ai::spline::circuit_air_density_at;
use lc_sim::PhysicsModel;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const TABLE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../src/lib/sim/v4-fuel-per-km.json");
const CODE: u32 = 60;
/// Fast and flowing, long with a slow end, and short and steep: 5.3, 5.9 and 4.3 km.
const CIRCUITS: [&str; 3] = ["istanbul_park", "rwanda_official", "spielberg"];
/// The cars on the single-seaters' racing line; the rest take the GT3s', as a road car does where a circuit has no line
/// of its own for it (none of these three has).
const F1_LINE: [&str; 6] = ["lc25", "lc26", "f12026-car", "f1-2007", "mclaren-mp4-13", "fr35-2014"];
/// Not raced on V4.
const LEFT_OUT: [&str; 1] = ["ka100"];
/// Fuel at the start of the measuring laps (kg), enough for the thirstiest car's two.
const START_KG: f64 = 30.0;
/// Bumped when how a row is measured changes.
const MEASURE_VERSION: u32 = 1;

fn dir_of(var: &str, fallback: &str) -> PathBuf {
    std::env::var_os(var).map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target")).join(fallback), PathBuf::from)
}

/// The fleet's raced cars and their configs; `None` (skip) when not exported, unless `LC_SIM_REQUIRE_FLEET` is set.
fn fleet() -> Option<Vec<(String, String)>> {
    let dir = dir_of("LC_SIM_ORACLE_DIR", "lc-sim-oracle").join("fleet");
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
        .filter(|(id, _)| !LEFT_OUT.contains(&id.as_str()))
        .collect();
    cars.sort();
    Some(cars)
}

/// The circuit as an empty V4 world with the GT3s' line as line 1 and the single-seaters' as line 2.
fn circuit(id: &str) -> Result<SimWorld, String> {
    let dir = dir_of("LC_TRACK_ORACLE_DIR", "lc-track-oracle");
    let read = |kind: &str| {
        let path = dir.join(format!("{id}.{kind}"));
        std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))
    };
    let (ground, walls, data) = (read("lctg")?, read("lctw")?, String::from_utf8(read("track_data.json")?).map_err(|e| e.to_string())?);
    let mut w = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
    w.load_track_lctg(&ground).map_err(|e| format!("{id}: {e:?}"))?;
    w.load_walls_lctw(&walls).map_err(|e| format!("{id}: {e:?}"))?;
    w.load_ai_track_json(&data).map_err(|e| format!("{id}: {e}"))?;
    // Its rules: a lap's energy limit counts from its start line
    let rules = String::from_utf8(read("circuit.json")?).map_err(|e| e.to_string())?;
    w.load_circuit_json(&rules).map_err(|e| format!("{id}: {e:?}"))?;
    let data: Value = serde_json::from_str(&data).map_err(|e| e.to_string())?;
    w.set_air_density(circuit_air_density_at(data["metadata"]["baseAltitudeM"].as_f64().unwrap_or(0.0), 27.0));
    let samples = data["samples"].as_array().ok_or("no samples")?;
    for (line, key) in [(1, "roGt3"), (2, "ro")] {
        let offsets: Vec<f64> = samples.iter().flat_map(|s| [s["s"].as_f64().unwrap(), s[key].as_f64().unwrap()]).collect();
        w.load_ai_line(line, &offsets).map_err(|e| format!("{id}: {e}"))?;
    }
    Ok(w)
}

fn register(w: &mut SimWorld, id: &str, config: &str) {
    w.register_car_config_json(CODE, &format!(r#"{{"config": {config}, "carId": "{id}"}}"#)).unwrap_or_else(|e| panic!("{id}: {e}"));
}

/// The car's flying lap on the circuit: kg burnt per km, and its mean speed (km/h).
fn burn(circuit: &SimWorld, id: &str, config: &str) -> Result<(f64, f64), String> {
    let mut w = circuit.clone();
    register(&mut w, id, config);
    let km = w.ai_track().ok_or("no AI track")?.length_m / 1000.0;
    let lap = w.measure_lap(CODE, if F1_LINE.contains(&id) { 2 } else { 1 }, &json!({ "fuelKg": START_KG }).to_string())?;
    let lap: Value = serde_json::from_str(&lap).map_err(|e| e.to_string())?;
    let (kg, s) = (lap["fuelKgPerLap"].as_f64().ok_or("no fuel")?, lap["lapS"].as_f64().ok_or("no time")?);
    Ok((kg / km, km / s * 3600.0))
}

/// What car `id` is now, for its row: all that decides its burn but the AI's driving and the circuits' files.
fn key_of(id: &str, config: &str) -> String {
    let mut w = SimWorld::on_flat_ground();
    register(&mut w, id, config);
    w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 20.0).unwrap_or_else(|e| panic!("{id}: {e}"));
    let car = &w.cars()[0];
    let what = format!("lc-ai fuel per km v4 {MEASURE_VERSION}|{}|{:?}|{:?}|{CIRCUITS:?}", measured_on(&car.vehicle, id), car.fuel_flow, ggv_table_v4(id));
    Sha256::digest(what.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect()
}

fn table() -> Value {
    serde_json::from_str(&std::fs::read_to_string(TABLE).unwrap_or_else(|e| panic!("{TABLE}: {e}"))).unwrap()
}

/// To the nearest 1/`parts`: the file holds burns to 0.1 g a km, speeds to 0.1 km/h.
fn rounded(x: f64, parts: f64) -> f64 {
    (x * parts).round() / parts
}

#[test]
fn every_fleet_cars_row_was_measured_on_the_car_it_is_now() {
    let Some(cars) = fleet() else { return };
    let t = table();
    let stale: Vec<String> = cars
        .iter()
        .filter_map(|(id, config)| {
            let (key, row) = (key_of(id, config), &t["cars"][id]);
            (row["key"].as_str() != Some(key.as_str())).then(|| format!("{id} (now {key}, row {})", row["key"]))
        })
        .collect();
    assert!(stale.is_empty(), "V4 fuel rows measured on another car: {stale:?}; measure again (see this file's doc)");
    let rows = t["cars"].as_object().unwrap();
    assert_eq!(rows.len(), cars.len(), "a row for each raced car, no more");
    for (id, row) in rows {
        let (kg, kmh) = (row["kgPerKm"].as_f64().unwrap(), row["kmh"].as_f64().unwrap());
        assert!(kg > 0.02 && kg < 1.0 && kmh > 60.0 && kmh < 300.0, "{id}: {row}");
        assert!(CIRCUITS.contains(&row["circuit"].as_str().unwrap()), "{id}: {row}");
    }
}

#[test]
fn the_amg_gt3_burns_what_its_row_says() {
    let Some(cars) = fleet() else { return };
    let row = table()["cars"]["amg-gt3"].clone();
    let world = match circuit(row["circuit"].as_str().unwrap()) {
        Ok(w) => w,
        Err(why) => return println!("SKIP  circuit: not here ({why})"),
    };
    let (id, config) = cars.iter().find(|c| c.0 == "amg-gt3").expect("the fleet has the AMG GT3");
    let (kg, _) = burn(&world, id, config).unwrap();
    assert_eq!(Some(rounded(kg, 1e4)), row["kgPerKm"].as_f64(), "measure again (see this file's doc)");
}

/// Measures every raced car (or `LC_FUEL_CARS`') on the three circuits, on four threads, and writes the file.
#[test]
#[ignore = "drives every fleet car on three circuits: minutes in a release build"]
fn write() {
    let mut cars = fleet().expect("the fleet's configs");
    let mut kept = BTreeMap::new();
    if let Ok(only) = std::env::var("LC_FUEL_CARS") {
        cars.retain(|c| only.split(',').any(|o| o == c.0));
        let was = table();
        assert_eq!(was["physicsRevision"], json!(lc_sim::V4_PHYSICS_REVISION), "the other cars' rows are another revision's: measure every car");
        kept.extend(was["cars"].as_object().unwrap().iter().map(|(id, row)| (id.clone(), row.clone())));
    }
    let circuits: Vec<(&str, SimWorld)> = CIRCUITS.iter().map(|id| (*id, circuit(id).unwrap())).collect();
    let rows = Mutex::new(kept);
    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                while let Some((id, config)) = cars.get(next.fetch_add(1, Ordering::Relaxed)) {
                    let mut laps = Vec::new();
                    for (circuit, world) in &circuits {
                        match burn(world, id, config) {
                            Ok((kg, kmh)) => laps.push((kg, kmh, *circuit)),
                            Err(why) => println!("{id} at {circuit}: {why}"),
                        }
                    }
                    println!("{id}: {}", laps.iter().map(|(kg, kmh, c)| format!("{c} {kg:.4} kg/km at {kmh:.1} km/h")).collect::<Vec<_>>().join(", "));
                    let Some(top) = laps.iter().max_by(|a, b| a.0.total_cmp(&b.0)) else { continue };
                    let fastest = laps.iter().map(|l| l.1).fold(0.0, f64::max);
                    let row = json!({ "kgPerKm": rounded(top.0, 1e4), "circuit": top.2, "laps": laps.len(), "kmh": rounded(fastest, 10.0), "key": key_of(id, config) });
                    rows.lock().unwrap().insert(id.clone(), row);
                }
            });
        }
    });
    let rows = rows.into_inner().unwrap();
    let missing: Vec<&String> = cars.iter().map(|c| &c.0).filter(|id| !rows.contains_key(*id)).collect();
    let about = "Fuel each car burns on V4: the most of the circuits' flying laps (kgPerKm, on circuit), how many of them it drove and its fastest one's mean speed (kmh). Written by crates/lc-ai/tests/v4_fuel_per_km.rs (-- --ignored write), never by hand.";
    let mut text = format!("{{\n  \"about\": {},\n  \"physicsRevision\": {},\n  \"circuits\": {},\n  \"cars\": {{\n", json!(about), lc_sim::V4_PHYSICS_REVISION, json!(CIRCUITS));
    text += &rows.iter().map(|(id, row)| format!("    {}: {row}", json!(id))).collect::<Vec<_>>().join(",\n");
    text += "\n  }\n}\n";
    std::fs::write(TABLE, text).unwrap();
    assert!(missing.is_empty(), "no lap on any circuit: {missing:?}");
}
