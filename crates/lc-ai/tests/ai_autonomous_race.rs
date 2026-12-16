//! Twenty cars racing themselves round Istanbul Park: the real collider and barriers (`LCTG` / `LCTW`), the AI track
//! built from the circuit's own centreline samples, each car on its class's racing line from the same file with a
//! speed plan on its measured limits, the wake each car sheds on the cars behind, and contact.
//!
//! The tests share the binary's counting allocator, so they run one at a time (a lock), and only the thread test
//! counts, and only on the threads that step its races (its own and its pools'): not the harness's own allocations
//! (its note when a test runs past 60 s, waiting for the lock included).
//!
//! The circuit's files are not in git (as `v3_oracle_contact`'s): the collider blobs `gen_collider.mts istanbul` wrote
//! and the circuit's `track_data.json`, copied beside them as `istanbul_park.track_data.json`, each locked by length
//! and SHA-256. Without them the tests are skipped with a note, unless `LC_TRACK_REQUIRE_ISTANBUL=1`.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use lc_ai::driver::AiDriverConfig;
use lc_ai::planner::{CarLimits, DrivePlan, GgvTable};
use lc_ai::spline::{AiTrack, CenterlineSample, circuit_air_density_at, resample_periodic};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::PhysicsModel;
use lc_sim::vehicle::VehicleInputs;
use lc_track::SectorFlux64;
use lc_track::evolution::FLUX_SECTORS;
use serde_json::Value;
use sha2::{Digest, Sha256};

struct Counting;

static ALLOCS: AtomicUsize = AtomicUsize::new(0);

thread_local! {
    /// This thread steps the counted races, so its allocations count.
    static STEPPING: Cell<bool> = const { Cell::new(false) };
}

fn count() {
    if STEPPING.try_with(Cell::get).unwrap_or(false) {
        ALLOCS.fetch_add(1, Ordering::SeqCst);
    }
}

// SAFETY: forwards every call to the system allocator unchanged; only counts.
#[allow(unsafe_code)]
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count();
        // SAFETY: the caller's contract is passed through.
        unsafe { System.alloc(layout) }
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count();
        // SAFETY: as above.
        unsafe { System.alloc_zeroed(layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        count();
        // SAFETY: as above.
        unsafe { System.realloc(ptr, layout, new_size) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: as above.
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static GLOBAL: Counting = Counting;

/// One test at a time: they share the allocator count.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

fn serial() -> std::sync::MutexGuard<'static, ()> {
    ONE_AT_A_TIME.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The circuit's files: kind, bytes, SHA-256.
const FILES: [(&str, usize, &str); 3] = [
    ("lctg", 8_561_912, "27dd77aaf17e999fd2d7515f80781449da29f06dbc2228af6102279ff42b9eba"),
    ("lctw", 619_296, "5ae293172fbb24c8a035734a543b0a8a835eeab6d671a5ebdd010c854f77c43e"),
    ("track_data.json", 446_322, "03750839058935c35ffb224ff44b43322f6e04a245e2cc335c50c93ecf9d540a"),
];

fn file_dir() -> PathBuf {
    std::env::var_os("LC_TRACK_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-track-oracle")), PathBuf::from)
}

fn load(dir: &Path, (kind, len, sha): (&str, usize, &str)) -> Result<Vec<u8>, String> {
    let path = dir.join(format!("istanbul_park.{kind}"));
    let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let digest: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if bytes.len() != len || digest != sha {
        return Err(format!("{} is not the Istanbul Park file these tests lock ({} bytes, sha256 {digest})", path.display(), bytes.len()));
    }
    Ok(bytes)
}

/// The circuit, or `None` (skip) when its files are not here.
struct Circuit {
    lctg: Vec<u8>,
    lctw: Vec<u8>,
    data: Value,
    track: AiTrack,
}

fn circuit() -> Option<Circuit> {
    let dir = file_dir();
    let got: Result<Vec<Vec<u8>>, String> = FILES.iter().map(|f| load(&dir, *f)).collect();
    let mut files = match got {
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
    Some(Circuit { lctg, lctw, data, track })
}

impl Circuit {
    /// A class's racing line from the file (`ro`, the single-seaters'; `roGt3`, the GT3s'), on the AI grid.
    fn line(&self, key: &str) -> Vec<f64> {
        let ro: Vec<f64> = self.data["samples"].as_array().unwrap().iter().map(|s| s[key].as_f64().unwrap()).collect();
        resample_periodic(&ro, &self.track)
    }
}

#[test]
fn istanbul_plans_time_near_the_file_s_model_laps() {
    let _one = serial();
    let Some(c) = circuit() else { return };
    let rho = circuit_air_density_at(c.data["metadata"]["baseAltitudeM"].as_f64().unwrap(), 27.0);
    println!("istanbul: {} grid points {:.4} m apart, air {rho:.4} kg/m³", c.track.n, c.track.ds);
    for (key, model, meta) in [("ro", "lc26", "racingLine"), ("roGt3", "amg-gt3", "racingLineGt3")] {
        let grip = c.data["metadata"][meta]["planGrip"].as_f64().unwrap();
        let file_lap = c.data["metadata"][meta]["modelLapS"].as_f64().unwrap();
        let limits = CarLimits::new(lc_ai::planner::GgvTable::for_model(model).unwrap(), grip);
        let plan = DrivePlan::new(&c.track, &c.line(key), limits);
        let vmin = plan.v_expected.iter().copied().fold(f64::INFINITY, f64::min);
        let vmax = plan.v_expected.iter().copied().fold(0.0, f64::max);
        println!("istanbul {model} on {key}: plan lap {:.3} s (file's model lap {file_lap} s), {:.0}..{:.0} km/h", plan.lap_s, vmin * 3.6, vmax * 3.6);
        assert!((plan.lap_s - file_lap).abs() < 0.05 * file_lap, "{model}: {} s against {file_lap} s", plan.lap_s);
    }
}

/// The race's air: Istanbul Park's altitude on the reference day.
fn air(c: &Circuit) -> f64 {
    circuit_air_density_at(c.data["metadata"]["baseAltitudeM"].as_f64().unwrap(), 27.0)
}

/// The two classes' plans: the single-seater line for the LC26 (vehicle code 0), the GT3 line for the AMG (code 1).
fn plans(c: &Circuit) -> [Arc<DrivePlan>; 2] {
    let plan = |key: &str, model: &str, meta: &str| {
        let grip = c.data["metadata"][meta]["planGrip"].as_f64().unwrap();
        Arc::new(DrivePlan::new(&c.track, &c.line(key), CarLimits::new(GgvTable::for_model(model).unwrap(), grip)))
    };
    [plan("ro", "lc26", "racingLine"), plan("roGt3", "amg-gt3", "racingLineGt3")]
}

/// A V3 world on the circuit with the AI track loaded and no cars.
fn empty_world(c: &Circuit) -> SimWorld {
    empty_world_on(c, PhysicsModel::V3)
}

/// A world of `model` on the circuit with the AI track loaded and no cars (a V4 world starts its track evolution with
/// the AI track).
fn empty_world_on(c: &Circuit, model: PhysicsModel) -> SimWorld {
    let mut w = SimWorld::on_flat_ground_v3().with_physics_model(model);
    w.load_track_lctg(&c.lctg).unwrap();
    w.load_walls_lctw(&c.lctw).unwrap();
    w.set_air_density(air(c));
    w.load_ai_track(c.track.clone());
    w
}

/// A car of `code` at grid place `place`, `lateral` across the road at lap distance `s`, rolling at its plan's speed
/// there (at most `roll_ms`), driven by an autonomous driver.
#[allow(clippy::too_many_arguments)]
fn spawn(w: &mut SimWorld, plans: &[Arc<DrivePlan>; 2], place: usize, code: u32, s: f64, lateral: f64, roll_ms: f64, cfg: AiDriverConfig) {
    let t = w.ai_track().unwrap();
    let (x, y, z) = t.world_pos(s, lateral);
    let yaw = t.heading_rad(s);
    let plan = &plans[code as usize];
    let speed = roll_ms.min(lc_ai::spline::sample_grid(&plan.v_expected, s, plan.ds) * cfg.skill);
    w.spawn_car(place, code, x, y, z, yaw, speed).unwrap();
    w.enable_ai_driver(place, Arc::clone(plan), cfg).unwrap();
}

#[test]
fn one_car_alone_tracks_its_line() {
    let _one = serial();
    let Some(c) = circuit() else { return };
    let plans = plans(&c);
    for code in [0u32, 1] {
        let mut w = empty_world(&c);
        spawn(&mut w, &plans, 0, code, 150.0, 0.0, 40.0, AiDriverConfig::default());
        let inputs = [VehicleInputs::default(); MAX_GRID_CARS];
        let steps = if cfg!(debug_assertions) { 4000 } else { 10_000 };
        let (mut travelled, mut last_s) = (0.0, f64::NAN);
        let mut worst = 0.0f64;
        let mut worst_at = 0.0;
        for k in 0..steps {
            w.step_500hz(&inputs);
            let p = w.car_projections()[0];
            if last_s.is_finite() {
                travelled += c.track.delta_s(last_s, p.s);
            }
            last_s = p.s;
            let plan = &plans[code as usize];
            let err = (p.lateral_m - lc_ai::spline::sample_grid(&plan.n, p.s, plan.ds)).abs();
            if k > 1000 && err > worst {
                worst = err;
                worst_at = p.s;
            }
            if k % 500 == 0 {
                let car = &w.cars()[0];
                println!(
                    "alone {code} t={:5.2}s s={:7.1} lat={:6.2} line={:6.2} v={:5.1} km/h plan {:5.1} gear {} thr {:.2} brk {:.2} mode {:?}",
                    k as f64 * 0.002,
                    p.s,
                    p.lateral_m,
                    lc_ai::spline::sample_grid(&plan.n, p.s, plan.ds),
                    p.speed_ms * 3.6,
                    lc_ai::spline::sample_grid(&plan.v, p.s, plan.ds) * 3.6,
                    car.vehicle.gear,
                    car.vehicle.telemetry.throttle,
                    car.vehicle.telemetry.brake,
                    car.control.as_ref().map(|c| c.mode)
                );
            }
        }
        println!("alone {code}: {travelled:.0} m in {:.1} s, worst line error {worst:.2} m at s={worst_at:.0}", f64::from(steps) * 0.002);
        assert!(worst < 2.0, "car {code} strayed {worst} m off its line");
    }
}

/// The grid: the circuit's 20 grid slots (staggered two by two), every third car an AMG GT3 on the GT3 line and the
/// rest LC26s on theirs, rolling at up to 30 m/s; place 0 the hybrid world's 2 kHz car. Skill and aggression vary
/// across the field.
fn grid_race(c: &Circuit, plans: &[Arc<DrivePlan>; 2], full_2khz: bool) -> SimWorld {
    grid_race_on(c, plans, full_2khz, PhysicsModel::V3)
}

fn grid_race_on(c: &Circuit, plans: &[Arc<DrivePlan>; 2], full_2khz: bool, model: PhysicsModel) -> SimWorld {
    let mut w = empty_world_on(c, model);
    w.all_full_2khz = full_2khz;
    for (k, slot) in c.data["spawnGrid"].as_array().unwrap().iter().enumerate() {
        let code = u32::from(k % 3 == 1);
        #[allow(clippy::cast_precision_loss)]
        let kf = k as f64;
        let cfg = AiDriverConfig { skill: 0.92 + 0.012 * ((k * 7) % 10) as f64, aggression: 0.2 + 0.04 * kf, ..AiDriverConfig::default() };
        spawn(&mut w, plans, k, code, slot["s"].as_f64().unwrap(), slot["lateral"].as_f64().unwrap(), 30.0, cfg);
    }
    w.start_race(7, 1);
    w
}

/// What a race did: per car its distance, its furthest off the road's centre beyond the road's half width, and
/// whether it ever went non-finite; and how many car-steps saw a wake behind another car.
#[derive(Debug, Default)]
struct RaceStats {
    travelled_m: [f64; MAX_GRID_CARS],
    off_road_m: [f64; MAX_GRID_CARS],
    non_finite: u32,
    wake_car_steps: u64,
    min_drag_mult: f64,
}

fn run(w: &mut SimWorld, steps: u32, stats: &mut RaceStats) {
    let inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    let t = w.ai_track().unwrap().clone();
    let n = w.cars().len();
    let mut last = [f64::NAN; MAX_GRID_CARS];
    stats.min_drag_mult = 1.0;
    for _ in 0..steps {
        w.step_500hz(&inputs);
        for (i, p) in w.car_projections().iter().enumerate() {
            let car = &w.cars()[i];
            let v = &car.vehicle;
            if ![v.position.x, v.position.y, v.position.z, v.velocity.x, v.velocity.z, p.s, p.lateral_m].iter().all(|x| x.is_finite()) {
                stats.non_finite += 1;
            }
            if last[i].is_finite() {
                stats.travelled_m[i] += t.delta_s(last[i], p.s);
            }
            last[i] = p.s;
            let off = p.lateral_m.abs() - 0.5 * t.at(&t.width, p.s);
            stats.off_road_m[i] = stats.off_road_m[i].max(off);
            if let Some(wk) = car.wake {
                if wk.drag_multiplier < 0.995 {
                    stats.wake_car_steps += 1;
                }
                stats.min_drag_mult = stats.min_drag_mult.min(wk.drag_multiplier);
            }
        }
    }
    assert_eq!(n, w.cars().len());
}

#[test]
fn istanbul_20car_autonomous_race() {
    let _one = serial();
    let Some(c) = circuit() else { return };
    let plans = plans(&c);
    let mut w = grid_race(&c, &plans, false);
    // 10 s of racing, debug and release alike
    let steps = 5000;
    let mut stats = RaceStats::default();
    run(&mut w, steps, &mut stats);
    let n = w.cars().len();
    #[allow(clippy::cast_precision_loss)]
    let mean = stats.travelled_m[..n].iter().sum::<f64>() / n as f64;
    let retired = w.cars().iter().filter(|c| c.retired).count();
    let damaged = w.cars().iter().filter(|c| !c.damage.pristine()).count();
    let off = stats.off_road_m[..n].iter().copied().fold(f64::NEG_INFINITY, f64::max);
    println!(
        "istanbul 20 cars, {steps} steps ({:.0} s): mean {mean:.0} m (min {:.0}, max {:.0}), {} contact incidents, {damaged} damaged, {retired} retired, \
         furthest {off:.2} m past a road edge, wake on {} car-steps (deepest tow: drag × {:.3}), {} non-finite",
        f64::from(steps) * 0.002,
        stats.travelled_m[..n].iter().copied().fold(f64::INFINITY, f64::min),
        stats.travelled_m[..n].iter().copied().fold(0.0, f64::max),
        w.incident_count(),
        stats.wake_car_steps,
        stats.min_drag_mult,
        stats.non_finite
    );
    for inc in w.incidents() {
        println!("  contact step {:>4} ({:.2} s): {} – {} at {:.2} m/s", inc.step, inc.step as f64 * 0.002, w.cars()[usize::from(inc.a)].code(), w.cars()[usize::from(inc.b)].code(), inc.impact_ms);
    }
    for (i, car) in w.cars().iter().enumerate() {
        println!(
            "  {} {:>5.0} m  off-road {:5.2} m  mode {:?}  damage {:.2}",
            car.code(),
            stats.travelled_m[i],
            stats.off_road_m[i],
            car.control.as_ref().map(|c| c.mode),
            car.damage.overall()
        );
    }
    assert_eq!(n, 20);
    assert_eq!(stats.non_finite, 0, "a car went non-finite");
    assert!(mean > 300.0, "the field covered {mean} m on average");
    assert!(off < 8.0, "a car went {off} m past a road edge");
    assert!(stats.wake_car_steps > 0 && stats.min_drag_mult < 0.95, "no car ran in another's tow");
    assert_eq!(retired, 0, "{retired} cars retired");
    // Clean racing: no real knock, no car damaged, and every car still racing at the end (none spun or stopped)
    let hardest = w.incidents().map(|i| i.impact_ms).fold(0.0, f64::max);
    assert!(hardest < 3.0, "a contact at {hardest} m/s");
    assert_eq!(damaged, 0, "{damaged} cars damaged");
    let not_racing = w.cars().iter().filter(|c| c.control.as_ref().is_some_and(|c| c.mode != lc_ai::control::AiControlMode::Racing)).count();
    assert_eq!(not_racing, 0, "{not_racing} cars not racing at the end");
}

/// The same grid under V4 on every car: the V4 tyres, suspension, driveline and aero, the cars' wakes as trails of
/// parcels, and the track evolution laying rubber and heating the asphalt as the field passes. 10 s of racing.
#[test]
fn istanbul_20car_autonomous_race_v4() {
    let _one = serial();
    let Some(c) = circuit() else { return };
    let plans = plans(&c);
    let mut w = grid_race_on(&c, &plans, false, PhysicsModel::V4);
    assert!(w.cars().iter().all(|car| car.vehicle.model == PhysicsModel::V4));
    let evo = w.track_evolution.as_ref().expect("a V4 world with an AI track evolves its track");
    let mut flux = [SectorFlux64::default(); FLUX_SECTORS];
    evo.downsample_flux_64(0.0, &mut flux);
    let rubber_before = flux.iter().map(|f| f.rubber_line).fold(0.0, f32::max);
    let steps = 5000;
    let mut stats = RaceStats::default();
    run(&mut w, steps, &mut stats);
    let n = w.cars().len();
    #[allow(clippy::cast_precision_loss)]
    let mean = stats.travelled_m[..n].iter().sum::<f64>() / n as f64;
    let retired = w.cars().iter().filter(|c| c.retired).count();
    let damaged = w.cars().iter().filter(|c| !c.damage.pristine()).count();
    let off = stats.off_road_m[..n].iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let hardest = w.incidents().map(|i| i.impact_ms).fold(0.0, f64::max);
    let not_racing = w.cars().iter().filter(|c| c.control.as_ref().is_some_and(|c| c.mode != lc_ai::control::AiControlMode::Racing)).count();
    let evo = w.track_evolution.as_ref().unwrap();
    evo.downsample_flux_64(0.0, &mut flux);
    let rubber_after = flux.iter().map(|f| f.rubber_line).fold(0.0, f32::max);
    let warmest = flux.iter().map(|f| f.track_temp_c).fold(f32::NEG_INFINITY, f32::max);
    println!(
        "istanbul V4 20 cars, {steps} steps ({:.0} s): mean {mean:.0} m (min {:.0}, max {:.0}), {} contact incidents (hardest {hardest:.2} m/s), \
         {damaged} damaged, {retired} retired, {not_racing} not racing, furthest {off:.2} m past a road edge, wake on {} car-steps \
         (deepest tow: drag × {:.3}), {} non-finite; line rubber {rubber_before:.6} -> {rubber_after:.6}, warmest sector {warmest:.3} °C",
        f64::from(steps) * 0.002,
        stats.travelled_m[..n].iter().copied().fold(f64::INFINITY, f64::min),
        stats.travelled_m[..n].iter().copied().fold(0.0, f64::max),
        w.incident_count(),
        stats.wake_car_steps,
        stats.min_drag_mult,
        stats.non_finite
    );
    for (i, car) in w.cars().iter().enumerate() {
        println!(
            "  {} {:>5.0} m  off-road {:5.2} m  mode {:?}  damage {:.2}",
            car.code(),
            stats.travelled_m[i],
            stats.off_road_m[i],
            car.control.as_ref().map(|c| c.mode),
            car.damage.overall()
        );
    }
    assert_eq!(n, 20);
    assert_eq!(stats.non_finite, 0, "a car went non-finite");
    assert!(mean > 300.0, "the field covered {mean} m on average");
    assert!(off < 8.0, "a car went {off} m past a road edge");
    assert!(stats.wake_car_steps > 0 && stats.min_drag_mult < 0.95, "no car ran in another's tow");
    assert_eq!(retired, 0, "{retired} cars retired");
    assert!(hardest < 3.0, "a contact at {hardest} m/s");
    assert_eq!(damaged, 0, "{damaged} cars damaged");
    assert_eq!(not_racing, 0, "{not_racing} cars not racing at the end");
    assert!(rubber_after > rubber_before, "the field laid no rubber ({rubber_before} -> {rubber_after})");
}

/// The thread race: the grid for [`DIGEST_STEPS`] steps, under V3 and under V4; each digest the same on 1, 2, 4 and 8
/// threads and with the `parallel` feature off (`cargo test -p lc-ai --no-default-features --test ai_autonomous_race`).
const DIGEST_STEPS: u32 = 1500;
const DIGESTS: [(PhysicsModel, &str); 2] = [
    (PhysicsModel::V3, "01f941f313ec9997d23d3a74f3b1a6cb895e89013bdc27cdd5eb678199da1f67"),
    (PhysicsModel::V4, "3480e28bb29eb575b18c988156bee4ffbc79d09a7b86f8407742d5d18081eff2"),
];

#[test]
fn autonomous_race_thread_determinism() {
    let _one = serial();
    let Some(c) = circuit() else { return };
    let plans = plans(&c);
    println!("parallel feature: {}", cfg!(feature = "parallel"));
    STEPPING.set(true);
    let inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    // The counted race: allocations over its steps alone (the world is built before the count starts)
    let counted = |w: &mut SimWorld| -> usize {
        let before = ALLOCS.load(Ordering::SeqCst);
        for _ in 0..DIGEST_STEPS {
            w.step_500hz(&inputs);
        }
        ALLOCS.load(Ordering::SeqCst) - before
    };
    for (model, digest) in DIGESTS {
        let mut digests = Vec::new();
        #[cfg(feature = "parallel")]
        for threads in [1, 2, 4, 8] {
            let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).start_handler(|_| STEPPING.set(true)).build().unwrap();
            // A throwaway race on the pool, then a pause with the pool idle: every worker has slept once (its first
            // sleep boxes a mutex, a once-per-thread cost of the pool), the one that ran the race included
            let mut warm = grid_race_on(&c, &plans, false, model);
            pool.install(|| {
                for _ in 0..60 {
                    warm.step_500hz(&inputs);
                }
            });
            std::thread::sleep(std::time::Duration::from_millis(60));
            let mut w = grid_race_on(&c, &plans, false, model);
            let allocs = pool.install(|| counted(&mut w));
            let d = w.state_sha256_hex();
            println!("autonomous {model:?} {threads} thread(s): {d}  {} contact incidents, {allocs} allocations over {DIGEST_STEPS} steps", w.incident_count());
            assert_eq!(allocs, 0, "{model:?}: steady-state steps allocated on {threads} thread(s)");
            digests.push(d);
        }
        #[cfg(not(feature = "parallel"))]
        {
            let mut w = grid_race_on(&c, &plans, false, model);
            let allocs = counted(&mut w);
            let d = w.state_sha256_hex();
            println!("autonomous {model:?} sequential: {d}  {} contact incidents, {allocs} allocations over {DIGEST_STEPS} steps", w.incident_count());
            assert_eq!(allocs, 0, "{model:?}: steady-state steps allocated");
            digests.push(d);
        }
        for d in &digests {
            assert_eq!(d, &digests[0], "{model:?}: the thread count changed the result");
            assert_eq!(d, digest, "{model:?}: not the locked digest");
        }
    }
}
