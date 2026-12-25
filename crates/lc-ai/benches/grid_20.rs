//! One 500 Hz step of a full 20-car grid on Rayon's pool: hybrid (the player on four 2 kHz substeps, nineteen
//! AI-lite cars on two 1 kHz ones, the web build's split) and full 2 kHz (all twenty on four, the native sidecar's).
//! The target is under 350 µs a step.
//!
//! The rolling-pack and oval grids run V3 (the baseline); the Istanbul Park grids run V4.
//!
//! The grid is `determinism_threads`'s rolling pack: two columns 2.2 m apart on flat ground, the back rows faster and
//! every car weaving towards its neighbour, so the step pays for contact and damage (the bench prints how many
//! contacts a grid has). A fresh grid replaces it every 400 steps, outside the timed window.
//!
//! The autonomous runs race the same twenty cars on a flat 14 m wide stadium oval (two 200 m straights, two 80 m
//! bends) with the AI track loaded: every step pays for the projections, the wake between cars, each car's own driver
//! (traffic, lane, pursuit, pedals and aids) and contact. A fresh rolling grid replaces it every 2,000 steps.
//!
//! The Istanbul Park runs race twenty V4 cars from the circuit's grid on its real collider and barriers, each class on
//! its racing line (as `ai_autonomous_race`), with the V4 wakes and the live track evolution, every step inside
//! `pool.install` on a pool of `LC_BENCH_THREADS` threads (10 unless set: two cars a thread). They need the circuit's
//! files in `target/lc-track-oracle` (or `LC_TRACK_ORACLE_DIR`) and are skipped without them, unless
//! `LC_TRACK_REQUIRE_ISTANBUL=1`. A fresh grid replaces it every 2,000 steps, outside the timed window.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use criterion::{Criterion, criterion_group, criterion_main};
use lc_ai::damage::DamageLevel;
use lc_ai::driver::AiDriverConfig;
use lc_ai::planner::{CarLimits, DrivePlan, GgvTable};
use lc_ai::spline::{AiTrack, CenterlineSample, circuit_air_density_at, resample_periodic};
use lc_ai::{CarSlot, Ground, MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;
use serde_json::Value;
use sha2::{Digest, Sha256};

const STEPS_PER_GRID: u64 = 400;

fn grid(full_2khz: bool) -> SimWorld {
    let flat = FlatGroundQuery::new(0.0);
    let mut w = SimWorld::new(Ground::Flat(FlatGroundQuery::new(0.0)), None).with_physics_model(PhysicsModel::V3);
    w.all_full_2khz = full_2khz;
    for k in 0..MAX_GRID_CARS {
        let config = if k % 3 == 1 { CarPhysicsConfig::amg_gt3() } else { CarPhysicsConfig::lc26_tuned() };
        let mut options = VehiclePhysicsOptions::new(config);
        options.air_density = Some(1.2);
        options.model = PhysicsModel::V3;
        let mut v = VehiclePhysics::new(options);
        #[allow(clippy::cast_precision_loss)]
        let (row, col) = ((k / 2) as f64, (k % 2) as f64);
        v.reset((col - 0.5) * 2.2, 120.0 - row * 5.6, 0.0, 40.0 + row * 1.6 + col * 0.7, false, &flat, None);
        w.add_car(CarSlot::new(v, &format!("C{k:02}"), k > 0, DamageLevel::Full)).unwrap();
    }
    w.start_race(7, 1);
    w
}

fn inputs(step: u64, out: &mut [VehicleInputs; MAX_GRID_CARS]) {
    for (k, inp) in out.iter_mut().enumerate() {
        #[allow(clippy::cast_precision_loss)]
        let phase = (step as f64 * 0.002 * 1.7 + k as f64 * 0.37) % 2.0;
        let tri = if phase < 1.0 { phase } else { 2.0 - phase };
        let toward = if k % 2 == 0 { -1.0 } else { 1.0 };
        inp.throttle = if k < 6 { 0.3 } else { 1.0 };
        inp.brake = 0.0;
        inp.steer = toward * (0.02 + 0.06 * tri);
    }
}

/// `iters` timed steps, the grid rebuilt (untimed) every [`STEPS_PER_GRID`].
fn run(iters: u64, full_2khz: bool) -> Duration {
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let mut w = grid(full_2khz);
    let mut step = 0u64;
    let mut timed = Duration::ZERO;
    for _ in 0..iters {
        if step == STEPS_PER_GRID {
            w = grid(full_2khz);
            step = 0;
        }
        inputs(step, &mut inp);
        let t0 = Instant::now();
        w.step_500hz(&inp);
        timed += t0.elapsed();
        step += 1;
    }
    timed
}

const OVAL_STRAIGHT_M: f64 = 200.0;
const OVAL_RADIUS_M: f64 = 80.0;
const AUTONOMOUS_STEPS_PER_GRID: u64 = 2000;

/// The stadium oval's centreline, 1 m apart, anticlockwise from the start of the first straight.
#[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn oval() -> AiTrack {
    let (a, r) = (OVAL_STRAIGHT_M, OVAL_RADIUS_M);
    let bend = core::f64::consts::PI * r;
    let length = 2.0 * (a + bend);
    let m = length as usize;
    let samples: Vec<CenterlineSample> = (0..m)
        .map(|i| {
            let u = i as f64 * length / m as f64;
            let (x, z) = if u < a {
                (0.0, u)
            } else if u < a + bend {
                let th = (u - a) / r;
                (r - r * det64::cos(th), a + r * det64::sin(th))
            } else if u < 2.0 * a + bend {
                (2.0 * r, a - (u - a - bend))
            } else {
                let th = (u - 2.0 * a - bend) / r;
                (r + r * det64::cos(th), -r * det64::sin(th))
            };
            CenterlineSample { x, y: 0.0, z, width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&samples, length).unwrap()
}

/// Each car code's plan on the oval: the centreline, at its measured grip.
fn oval_plans(t: &AiTrack) -> [Arc<DrivePlan>; 2] {
    let line = vec![0.0; t.n];
    let plan = |model: &str| Arc::new(DrivePlan::new(t, &line, CarLimits::new(GgvTable::for_model(model).unwrap(), 1.0)));
    [plan("lc26"), plan("amg-gt3")]
}

/// Twenty autonomous cars rolling two by two down the first straight, every third one a GT3.
fn autonomous_grid(t: &AiTrack, plans: &[Arc<DrivePlan>; 2], full_2khz: bool) -> SimWorld {
    let mut w = SimWorld::on_flat_ground_v3();
    w.all_full_2khz = full_2khz;
    w.set_air_density(1.2);
    w.load_ai_track(t.clone());
    for k in 0..MAX_GRID_CARS {
        #[allow(clippy::cast_precision_loss)]
        let (row, col, kf) = ((k / 2) as f64, (k % 2) as f64, k as f64);
        let s = 180.0 - row * 9.0;
        let lateral = (col - 0.5) * 5.0;
        let (x, y, z) = t.world_pos(s, lateral);
        let code = u32::from(k % 3 == 1);
        w.spawn_car(k, code, x, y, z, t.heading_rad(s), 30.0).unwrap();
        let cfg = AiDriverConfig { skill: 0.92 + 0.012 * ((k * 7) % 10) as f64, aggression: 0.2 + 0.04 * kf, ..AiDriverConfig::default() };
        w.enable_ai_driver(k, Arc::clone(&plans[code as usize]), cfg).unwrap();
    }
    w.start_race(7, 1);
    w
}

/// `iters` timed autonomous steps, the grid rebuilt (untimed) every [`AUTONOMOUS_STEPS_PER_GRID`].
fn run_autonomous(iters: u64, t: &AiTrack, plans: &[Arc<DrivePlan>; 2], full_2khz: bool) -> Duration {
    let inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let mut w = autonomous_grid(t, plans, full_2khz);
    let mut step = 0u64;
    let mut timed = Duration::ZERO;
    for _ in 0..iters {
        if step == AUTONOMOUS_STEPS_PER_GRID {
            w = autonomous_grid(t, plans, full_2khz);
            step = 0;
        }
        let t0 = Instant::now();
        w.step_500hz(&inp);
        timed += t0.elapsed();
        step += 1;
    }
    timed
}

/// Istanbul Park's files (as `ai_autonomous_race` locks them): kind, bytes, SHA-256.
const ISTANBUL_FILES: [(&str, usize, &str); 3] = [
    ("lctg", 8_561_912, "27dd77aaf17e999fd2d7515f80781449da29f06dbc2228af6102279ff42b9eba"),
    ("lctw", 619_296, "5ae293172fbb24c8a035734a543b0a8a835eeab6d671a5ebdd010c854f77c43e"),
    ("track_data.json", 446_322, "03750839058935c35ffb224ff44b43322f6e04a245e2cc335c50c93ecf9d540a"),
];

struct Istanbul {
    lctg: Vec<u8>,
    lctw: Vec<u8>,
    data: Value,
    track: AiTrack,
    plans: [Arc<DrivePlan>; 2],
}

fn load_istanbul_file(dir: &Path, (kind, len, sha): (&str, usize, &str)) -> Result<Vec<u8>, String> {
    let path = dir.join(format!("istanbul_park.{kind}"));
    let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let digest: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if bytes.len() != len || digest != sha {
        return Err(format!("{} is not the locked Istanbul Park file ({} bytes, sha256 {digest})", path.display(), bytes.len()));
    }
    Ok(bytes)
}

/// The circuit with both classes' plans, or `None` (skip) when its files are not here.
fn istanbul() -> Option<Istanbul> {
    let dir = std::env::var_os("LC_TRACK_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-track-oracle")), PathBuf::from);
    let got: Result<Vec<Vec<u8>>, String> = ISTANBUL_FILES.iter().map(|f| load_istanbul_file(&dir, *f)).collect();
    let mut files = match got {
        Ok(f) => f,
        Err(why) => {
            assert!(std::env::var("LC_TRACK_REQUIRE_ISTANBUL").as_deref() != Ok("1"), "Istanbul Park files required: {why}");
            println!("grid_20 istanbul: SKIP, files not here ({why})");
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
    let plan = |key: &str, model: &str, meta: &str| {
        let ro: Vec<f64> = data["samples"].as_array().unwrap().iter().map(|s| s[key].as_f64().unwrap()).collect();
        let grip = data["metadata"][meta]["planGrip"].as_f64().unwrap();
        Arc::new(DrivePlan::new(&track, &resample_periodic(&ro, &track), CarLimits::new(GgvTable::for_model(model).unwrap(), grip)))
    };
    let plans = [plan("ro", "lc26", "racingLine"), plan("roGt3", "amg-gt3", "racingLineGt3")];
    Some(Istanbul { lctg, lctw, data, track, plans })
}

/// The V4 grid on Istanbul Park: the circuit's 20 grid slots, every third car an AMG GT3, rolling at up to 30 m/s.
fn istanbul_grid(c: &Istanbul, full_2khz: bool) -> SimWorld {
    let mut w = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
    w.load_track_lctg(&c.lctg).unwrap();
    w.load_walls_lctw(&c.lctw).unwrap();
    w.set_air_density(circuit_air_density_at(c.data["metadata"]["baseAltitudeM"].as_f64().unwrap(), 27.0));
    w.load_ai_track(c.track.clone());
    w.all_full_2khz = full_2khz;
    for (k, slot) in c.data["spawnGrid"].as_array().unwrap().iter().enumerate() {
        let code = u32::from(k % 3 == 1);
        #[allow(clippy::cast_precision_loss)]
        let kf = k as f64;
        let cfg = AiDriverConfig { skill: 0.92 + 0.012 * ((k * 7) % 10) as f64, aggression: 0.2 + 0.04 * kf, ..AiDriverConfig::default() };
        let (s, lateral) = (slot["s"].as_f64().unwrap(), slot["lateral"].as_f64().unwrap());
        let (x, y, z) = c.track.world_pos(s, lateral);
        let plan = &c.plans[code as usize];
        let speed = 30.0f64.min(lc_ai::spline::sample_grid(&plan.v_expected, s, plan.ds) * cfg.skill);
        w.spawn_car(k, code, x, y, z, c.track.heading_rad(s), speed).unwrap();
        w.enable_ai_driver(k, Arc::clone(plan), cfg).unwrap();
    }
    w.start_race(7, 1);
    w
}

fn bench_threads() -> usize {
    std::env::var("LC_BENCH_THREADS").ok().and_then(|v| v.parse().ok()).filter(|&n| n > 0).unwrap_or(10)
}

/// `iters` timed Istanbul steps inside `pool.install`, the grid rebuilt (untimed) every
/// [`AUTONOMOUS_STEPS_PER_GRID`].
fn run_istanbul(iters: u64, c: &Istanbul, pool: &rayon::ThreadPool, full_2khz: bool) -> Duration {
    let inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let mut w = istanbul_grid(c, full_2khz);
    pool.install(|| {
        let mut step = 0u64;
        let mut timed = Duration::ZERO;
        for _ in 0..iters {
            if step == AUTONOMOUS_STEPS_PER_GRID {
                w = istanbul_grid(c, full_2khz);
                step = 0;
            }
            let t0 = Instant::now();
            w.step_500hz(&inp);
            timed += t0.elapsed();
            step += 1;
        }
        timed
    })
}

fn bench(c: &mut Criterion) {
    for full in [false, true] {
        let mut w = grid(full);
        let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
        for s in 0..STEPS_PER_GRID {
            inputs(s, &mut inp);
            w.step_500hz(&inp);
        }
        println!("grid_20 ({}): {} contact incidents over one grid's {STEPS_PER_GRID} steps", if full { "full 2 kHz" } else { "hybrid" }, w.incident_count());
    }
    let t = oval();
    let plans = oval_plans(&t);
    for full in [false, true] {
        let mut w = autonomous_grid(&t, &plans, full);
        let inp = [VehicleInputs::default(); MAX_GRID_CARS];
        for _ in 0..AUTONOMOUS_STEPS_PER_GRID {
            w.step_500hz(&inp);
        }
        let wake = w.cars().iter().filter(|c| c.wake.is_some_and(|k| k.drag_multiplier < 0.995)).count();
        let ahead = w.car_projections().iter().take(w.cars().len()).map(|p| p.s).fold(0.0, f64::max);
        println!(
            "grid_20 autonomous ({}): {:.0} m oval, {} contact incidents over one grid's {AUTONOMOUS_STEPS_PER_GRID} steps, {wake} cars in a tow at the end, leader at s = {ahead:.0} m",
            if full { "full 2 kHz" } else { "hybrid" },
            t.length_m,
            w.incident_count()
        );
    }
    let ist = istanbul();
    let threads = bench_threads();
    let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap();
    if let Some(ist) = &ist {
        for full in [false, true] {
            let mut w = istanbul_grid(ist, full);
            let inp = [VehicleInputs::default(); MAX_GRID_CARS];
            pool.install(|| {
                for _ in 0..AUTONOMOUS_STEPS_PER_GRID {
                    w.step_500hz(&inp);
                }
            });
            let wake = w.cars().iter().filter(|c| c.wake.is_some_and(|k| k.drag_multiplier < 0.995)).count();
            let v4 = w.cars().iter().filter(|c| c.vehicle.model == PhysicsModel::V4).count();
            println!(
                "grid_20 istanbul V4 ({}): {v4} V4 cars on a pool of {threads}, {} contact incidents over one grid's {AUTONOMOUS_STEPS_PER_GRID} steps, {wake} cars in a tow at the end, track evolution {}",
                if full { "full 2 kHz" } else { "hybrid" },
                w.incident_count(),
                if w.track_evolution.is_some() { "live" } else { "off" }
            );
        }
    }
    let mut g = c.benchmark_group("grid_20");
    g.bench_function("hybrid_1x4_19x2", |b| b.iter_custom(|iters| run(iters, false)));
    g.bench_function("full_2khz_20x4", |b| b.iter_custom(|iters| run(iters, true)));
    g.bench_function("autonomous_hybrid_1x4_19x2", |b| b.iter_custom(|iters| run_autonomous(iters, &t, &plans, false)));
    g.bench_function("autonomous_full_2khz_20x4", |b| b.iter_custom(|iters| run_autonomous(iters, &t, &plans, true)));
    if let Some(ist) = &ist {
        g.bench_function("istanbul_v4_hybrid_1x4_19x2", |b| b.iter_custom(|iters| run_istanbul(iters, ist, &pool, false)));
        g.bench_function("istanbul_v4_full_2khz_20x4", |b| b.iter_custom(|iters| run_istanbul(iters, ist, &pool, true)));
    }
    g.finish();
}

criterion_group!(benches, bench);
criterion_main!(benches);
