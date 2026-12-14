//! One 500 Hz step of a full 20-car grid on Rayon's pool: hybrid (the player on four 2 kHz substeps, nineteen
//! AI-lite cars on two 1 kHz ones, the web build's split) and full 2 kHz (all twenty on four, the native sidecar's).
//! The target is under 350 µs a step.
//!
//! The grid is `determinism_threads`'s rolling pack: two columns 2.2 m apart on flat ground, the back rows faster and
//! every car weaving towards its neighbour, so the step pays for contact and damage (the bench prints how many
//! contacts a grid has). A fresh grid replaces it every 400 steps, outside the timed window.
//!
//! The autonomous runs race the same twenty cars on a flat 14 m wide stadium oval (two 200 m straights, two 80 m
//! bends) with the AI track loaded: every step pays for the projections, the wake between cars, each car's own driver
//! (traffic, lane, pursuit, pedals and aids) and contact. A fresh rolling grid replaces it every 2,000 steps.

use std::sync::Arc;
use std::time::{Duration, Instant};

use criterion::{Criterion, criterion_group, criterion_main};
use lc_ai::damage::DamageLevel;
use lc_ai::driver::AiDriverConfig;
use lc_ai::planner::{CarLimits, DrivePlan, GgvTable};
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::{CarSlot, Ground, MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

const STEPS_PER_GRID: u64 = 400;

fn grid(full_2khz: bool) -> SimWorld {
    let flat = FlatGroundQuery::new(0.0);
    let mut w = SimWorld::new(Ground::Flat(FlatGroundQuery::new(0.0)), None);
    w.all_full_2khz = full_2khz;
    for k in 0..MAX_GRID_CARS {
        let config = if k % 3 == 1 { CarPhysicsConfig::amg_gt3() } else { CarPhysicsConfig::lc26_tuned() };
        let mut options = VehiclePhysicsOptions::new(config);
        options.air_density = Some(1.2);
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
    let mut w = SimWorld::on_flat_ground();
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
    let mut g = c.benchmark_group("grid_20");
    g.bench_function("hybrid_1x4_19x2", |b| b.iter_custom(|iters| run(iters, false)));
    g.bench_function("full_2khz_20x4", |b| b.iter_custom(|iters| run(iters, true)));
    g.bench_function("autonomous_hybrid_1x4_19x2", |b| b.iter_custom(|iters| run_autonomous(iters, &t, &plans, false)));
    g.bench_function("autonomous_full_2khz_20x4", |b| b.iter_custom(|iters| run_autonomous(iters, &t, &plans, true)));
    g.finish();
}

criterion_group!(benches, bench);
criterion_main!(benches);
