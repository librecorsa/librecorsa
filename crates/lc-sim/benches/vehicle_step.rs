//! The car stepper at 500 Hz: one car on four 2 kHz sub-steps (the AMG GT3 and the LC26), and a 20-car grid stepped
//! in turn (the player car on four sub-steps, 19 AI-lite cars on two).

use std::hint::black_box;

use criterion::{Criterion, criterion_group, criterion_main};
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

const DT: f64 = 0.002;
const GRID: usize = 20;

fn car(config: CarPhysicsConfig, x: f64, ai_lite: bool, ground: &FlatGroundQuery) -> VehiclePhysics {
    let mut options = VehiclePhysicsOptions::new(config);
    options.air_density = Some(1.2);
    let mut c = VehiclePhysics::new(options);
    c.ai_lite_physics = ai_lite;
    c.reset(x, 0.0, 0.0, 180.0 / 3.6, false, ground, None);
    c
}

/// Part throttle and a slow steer weave, so every branch of a driven car runs.
fn inputs(i: u64) -> VehicleInputs {
    let phase = (i % 2000) as f64 / 2000.0;
    let steer = if phase < 0.5 { 0.1 * phase } else { 0.1 * (1.0 - phase) };
    VehicleInputs { throttle: 0.7, brake: 0.0, steer, ..Default::default() }
}

fn single(c: &mut Criterion, name: &str, config: fn() -> CarPhysicsConfig) {
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    let mut v = car(config(), 0.0, false, &ground);
    let mut i = 0u64;
    c.bench_function(name, |b| {
        b.iter(|| {
            i += 1;
            v.step(DT, black_box(&inputs(i)), &env);
            black_box(v.position.z)
        });
    });
}

fn bench(c: &mut Criterion) {
    single(c, "vehicle_step/amg_gt3_500hz_4_substeps", CarPhysicsConfig::amg_gt3);
    single(c, "vehicle_step/lc26_500hz_4_substeps", CarPhysicsConfig::lc26_tuned);

    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    let mut grid: Vec<VehiclePhysics> =
        (0..GRID).map(|k| car(CarPhysicsConfig::amg_gt3(), 10.0 * k as f64, k > 0, &ground)).collect();
    let mut i = 0u64;
    c.bench_function("vehicle_step/grid_20_cars_1x4_19x2_substeps", |b| {
        b.iter(|| {
            i += 1;
            let inp = inputs(i);
            for v in &mut grid {
                v.step(DT, black_box(&inp), &env);
            }
            black_box(grid[GRID - 1].position.z)
        });
    });
}

criterion_group!(benches, bench);
criterion_main!(benches);
