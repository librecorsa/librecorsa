//! One 500 Hz step of a full 20-car grid on Rayon's pool: hybrid (the player on four 2 kHz substeps, nineteen
//! AI-lite cars on two 1 kHz ones, the web build's split) and full 2 kHz (all twenty on four, the native sidecar's).
//! The target is under 350 µs a step.
//!
//! The grid is `determinism_threads`'s rolling pack: two columns 2.2 m apart on flat ground, the back rows faster and
//! every car weaving towards its neighbour, so the step pays for contact and damage (the bench prints how many
//! contacts a grid has). A fresh grid replaces it every 400 steps, outside the timed window.

use std::time::{Duration, Instant};

use criterion::{Criterion, criterion_group, criterion_main};
use lc_ai::damage::DamageLevel;
use lc_ai::{CarSlot, Ground, MAX_GRID_CARS, SimWorld};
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
    let mut g = c.benchmark_group("grid_20");
    g.bench_function("hybrid_1x4_19x2", |b| b.iter_custom(|iters| run(iters, false)));
    g.bench_function("full_2khz_20x4", |b| b.iter_custom(|iters| run(iters, true)));
    g.finish();
}

criterion_group!(benches, bench);
criterion_main!(benches);
