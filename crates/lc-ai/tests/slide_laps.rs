//! What a tyre change does to V4's own driver: every fleet car's laps alone on a circuit, and a race from the grid, each
//! with its lap times, its seconds off the road, its spins and its locked wheels. A measuring rig, not a check: run it on two builds and
//! compare.
//!
//!   LAPS_OUT=laps.jsonl cargo test --release -p lc-ai --test slide_laps -- --ignored --nocapture
//!
//! `LAPS_TRACKS` (default `istanbul_park,spielberg`), `LAPS_CARS` (default the whole fleet), `LAPS_N` flying laps (2),
//! `LAPS_WATER` mm of standing water with `LAPS_COMPOUND` on, and `LAPS_RACE=20` for a race of that many of each car
//! instead (`LAPS_SEED` for the drivers' reactions). The cars are the exported fleet (`$LC_SIM_ORACLE_DIR/fleet`), the
//! circuits `<circuit>.{lctg,lctw,track_data.json,circuit.json}` in `$LC_TRACK_ORACLE_DIR`, as `v4_fuel_per_km`'s.

use std::io::Write as _;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use lc_ai::spline::circuit_air_density_at;
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::vehicle::VehicleInputs;
use serde_json::{Value, json};

const CODE: u32 = 60;
/// The cars on the single-seaters' racing line (`v4_fuel_per_km`); the rest take the GT3s'.
const F1_LINE: [&str; 6] = ["lc25", "lc26", "f12026-car", "f1-2007", "mclaren-mp4-13", "fr35-2014"];
/// A car this far round from the way it goes has spun (degrees); one past the second has slid.
const SPUN_DEG: f64 = 60.0;
const SLID_DEG: f64 = 12.0;
/// A wheel turning this much slower than the road passes is locked (slip ratio), above walking pace (m/s).
const LOCKED: (f64, f64) = (-0.5, 5.0);

fn env(k: &str, or: &str) -> String {
    std::env::var(k).unwrap_or_else(|_| or.into())
}

fn dir_of(k: &str, name: &str) -> PathBuf {
    std::env::var_os(k).map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target")).join(name), PathBuf::from)
}

/// The circuit with the GT3s' line as line 1 and the single-seaters' as line 2, and its grid.
fn circuit(id: &str) -> (SimWorld, Value) {
    let read = |kind: &str| std::fs::read(dir_of("LC_TRACK_ORACLE_DIR", "lc-track-oracle").join(format!("{id}.{kind}"))).unwrap_or_else(|e| panic!("{id}.{kind}: {e}"));
    let text = |kind: &str| String::from_utf8(read(kind)).unwrap();
    let mut w = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
    w.load_track_lctg(&read("lctg")).unwrap();
    w.load_walls_lctw(&read("lctw")).unwrap();
    let data = text("track_data.json");
    w.load_ai_track_json(&data).unwrap();
    w.load_circuit_json(&text("circuit.json")).unwrap();
    let data: Value = serde_json::from_str(&data).unwrap();
    w.set_air_density(circuit_air_density_at(data["metadata"]["baseAltitudeM"].as_f64().unwrap_or(0.0), 27.0));
    let samples = data["samples"].as_array().unwrap();
    for (line, key) in [(1, "roGt3"), (2, "ro")] {
        let offsets: Vec<f64> = samples.iter().flat_map(|s| [s["s"].as_f64().unwrap(), s[key].as_f64().unwrap()]).collect();
        w.load_ai_line(line, &offsets).unwrap();
    }
    (w, data)
}

/// What a car has done so far.
#[derive(Clone, Default)]
struct Seen {
    laps: u32,
    times: Vec<f64>,
    off_s: f64,
    /// Furthest past the road's edge (m), and where (m round the lap).
    off_m: f64,
    off_at: f64,
    most_deg: f64,
    slides: Vec<Value>,
    spins: u32,
    /// The slide it is in: its largest angle so far.
    sliding: Option<(f64, f64, f64)>,
    put_back: u32,
    /// Seconds with a wheel locked (front, rear), and how often one locked for longer than 0.1 s.
    lock_s: [f64; 2],
    locks: u32,
    locked_for: f64,
}

/// Steps `w` until every car has done `laps` timed laps or `limit_s` has passed.
fn drive(w: &mut SimWorld, laps: u32, limit_s: f64) -> Vec<Seen> {
    let inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
    let mut seen = vec![Seen::default(); w.cars().len()];
    let dt = 0.002;
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let steps = (limit_s / dt) as u64;
    for _ in 0..steps {
        w.step_500hz(&inputs);
        let t = w.ai_track().unwrap();
        for (car, s) in w.cars().iter().zip(&mut seen) {
            if car.retired {
                continue;
            }
            if car.lap.laps > s.laps {
                s.laps = car.lap.laps;
                s.times.push(car.lap.last_s);
            }
            s.put_back = car.marshal_recoveries;
            let past = car.road.lateral_m.abs() - 0.5 * t.at(&t.width, car.road.s_m);
            if past > 0.0 {
                s.off_s += dt;
                if past > s.off_m {
                    (s.off_m, s.off_at) = (past, car.road.s_m);
                }
            }
            let c = &car.vehicle;
            let (vf, vl) = (c.velocity.dot(c.ez), c.velocity.dot(c.ex));
            let beta = if vf * vf + vl * vl > 25.0 { det64::atan2(vl, vf).abs().to_degrees() } else { 0.0 };
            s.most_deg = s.most_deg.max(beta);
            let locked = |k: usize| c.speed_ms() > LOCKED.1 && c.wheels[2 * k..2 * k + 2].iter().any(|w| w.slip_ratio < LOCKED.0);
            for (k, lock_s) in s.lock_s.iter_mut().enumerate() {
                *lock_s += dt * f64::from(u8::from(locked(k)));
            }
            s.locked_for = if locked(0) || locked(1) { s.locked_for + dt } else { 0.0 };
            s.locks += u32::from(s.locked_for > 0.1 && s.locked_for - dt <= 0.1);
            if beta > SLID_DEG {
                let (most, at, kmh) = s.sliding.get_or_insert((0.0, car.road.s_m, c.speed_ms() * 3.6));
                let _ = (at, kmh);
                *most = most.max(beta);
            } else if beta < 5.0 && let Some((most, at, kmh)) = s.sliding.take() {
                s.spins += u32::from(most > SPUN_DEG);
                if s.slides.len() < 40 {
                    s.slides.push(json!([most.round(), at.round(), kmh.round()]));
                }
            }
        }
        if seen.iter().zip(w.cars()).all(|(s, c)| s.laps >= laps || c.retired) {
            break;
        }
    }
    for s in &mut seen {
        if let Some((most, at, kmh)) = s.sliding.take() {
            s.spins += u32::from(most > SPUN_DEG);
            s.slides.push(json!([most.round(), at.round(), kmh.round()]));
        }
    }
    seen
}

fn row(s: &Seen) -> Value {
    json!({ "laps": s.times, "off_s": s.off_s, "off_m": s.off_m, "off_at": s.off_at, "most_deg": s.most_deg, "spins": s.spins, "slides": s.slides, "put_back": s.put_back, "lock_s": s.lock_s, "locks": s.locks })
}

#[test]
#[ignore = "a measuring rig: minutes in a release build"]
fn slide_laps() {
    let fleet = dir_of("LC_SIM_ORACLE_DIR", "lc-sim-oracle").join("fleet");
    let only = env("LAPS_CARS", "");
    let mut cars: Vec<(String, String)> = std::fs::read_dir(&fleet)
        .expect("the fleet's configs")
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .map(|p| (p.file_stem().unwrap().to_string_lossy().into_owned(), std::fs::read_to_string(&p).unwrap()))
        .filter(|(id, _)| only.is_empty() || only.split(',').any(|o| o == id))
        .collect();
    cars.sort();
    let tracks = env("LAPS_TRACKS", "istanbul_park,spielberg");
    let circuits: Vec<(&str, SimWorld, Value)> = tracks.split(',').map(|id| (id, circuit(id))).map(|(id, (w, d))| (id, w, d)).collect();
    let laps: u32 = env("LAPS_N", "2").parse().unwrap();
    let water: f64 = env("LAPS_WATER", "0").parse().unwrap();
    let compound = env("LAPS_COMPOUND", "");
    let race: usize = env("LAPS_RACE", "0").parse().unwrap();
    let seed: usize = env("LAPS_SEED", "1").parse().unwrap();
    let threads: usize = env("LAPS_THREADS", "4").parse().unwrap();
    let out = Mutex::new(std::fs::File::create(env("LAPS_OUT", "/dev/stdout")).unwrap());
    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| {
                loop {
                    let k = next.fetch_add(1, Ordering::Relaxed);
                    let Some((id, config)) = cars.get(k / circuits.len()) else { break };
                    let (track, world, data) = &circuits[k % circuits.len()];
                    let mut w = world.clone();
                    w.register_car_config_json(CODE, &format!(r#"{{"config": {config}, "carId": "{id}"}}"#)).unwrap_or_else(|e| panic!("{id}: {e}"));
                    if water > 0.0 {
                        w.set_water_mm(water);
                    }
                    let line = if F1_LINE.contains(&id.as_str()) { 2 } else { 1 };
                    let track_len = w.ai_track().unwrap().length_m;
                    let tyres = |w: &mut SimWorld, i: usize| {
                        if !compound.is_empty() {
                            w.set_tyres_json(i, &format!(r#"{{"compound": "{compound}"}}"#)).unwrap();
                        }
                    };
                    if race == 0 {
                        let t = w.ai_track().unwrap();
                        let samples = data["samples"].as_array().unwrap();
                        let lateral = samples.iter().min_by(|a, b| (a["s"].as_f64().unwrap() - 30.0).abs().total_cmp(&(b["s"].as_f64().unwrap() - 30.0).abs())).unwrap()
                            [if line == 2 { "ro" } else { "roGt3" }]
                        .as_f64()
                        .unwrap();
                        let ((x, y, z), heading) = (t.world_pos(30.0, lateral), t.heading_rad(30.0));
                        tyres(&mut w, 1);
                        w.spawn_car(1, CODE, x, y, z, heading, 20.0).unwrap();
                        w.set_car_fuel(1, 30.0, true).unwrap();
                        w.enable_ai_driver_on_line(1, line, r#"{"skill":1.03}"#).unwrap();
                        let s = drive(&mut w, laps + 1, f64::from(laps + 1) * track_len / 12.0);
                        writeln!(out.lock().unwrap(), "{}", json!({ "car": id, "track": track, "r": row(&s[0]) })).unwrap();
                    } else {
                        for (i, g) in data["spawnGrid"].as_array().unwrap().iter().enumerate().take(race) {
                            let p: Vec<f64> = g["position"].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect();
                            tyres(&mut w, i);
                            w.spawn_car(i, CODE, p[0], p[1], p[2], g["yawRad"].as_f64().unwrap(), 0.0).unwrap();
                            // (the first place is the player's, which keeps its own tank)
                            if i > 0 {
                                w.set_car_fuel(i, 40.0, true).unwrap();
                            }
                            #[allow(clippy::cast_precision_loss)]
                            let (skill, aggr) = (0.95 + 0.01 * ((i * 7 + seed * 5) % 6) as f64, 0.2 + 0.6 * ((i * 3 + seed * 2) % 7) as f64 / 6.0);
                            w.enable_ai_driver_on_line(i, line, &format!(r#"{{"skill":{skill},"aggression":{aggr}}}"#)).unwrap();
                            w.set_car_hold(i, 1, 0).unwrap();
                        }
                        w.start_race(7, 1);
                        for i in 0..w.cars().len() {
                            #[allow(clippy::cast_possible_truncation)]
                            w.set_car_hold(i, 0, 75 + ((i * 37 + seed * 11) % 13) as u32 * 10).unwrap();
                        }
                        let s = drive(&mut w, laps, f64::from(laps) * track_len / 20.0 + 60.0);
                        let mut hits = 0u64;
                        let mut last = std::collections::BTreeMap::new();
                        for i in w.incidents() {
                            let key = (i.a.min(i.b), i.a.max(i.b));
                            hits += u64::from(last.insert(key, i.step).is_none_or(|l| i.step > l + 500));
                        }
                        let retired = w.cars().iter().filter(|c| c.retired).count();
                        writeln!(out.lock().unwrap(), "{}", json!({ "car": id, "track": track, "n": race, "seed": seed, "incidents": w.incident_count(), "pairs": hits, "retired": retired, "cars": s.iter().map(row).collect::<Vec<_>>() })).unwrap();
                    }
                    eprintln!("{id} at {track}");
                }
            });
        }
    });
}
