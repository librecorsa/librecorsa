//! A world whose ground lies far below its AI track's heights (a ground built apart from its track data), or a car far
//! off to the side of the track: the world steps on at its usual cost. A car on a ground under the AI track is where it
//! is, not fallen through the world: it was put back every step (each put-back settles its springs, tens of
//! milliseconds a time), stalling the world.

use std::sync::Arc;
use std::time::Instant;

use lc_ai::driver::AiDriverConfig;
use lc_ai::planner::{CarLimits, DrivePlan, GgvTable};
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;
use lc_sim::vehicle::VehicleInputs;

const RADIUS_M: f64 = 160.0;

/// A round track of radius [`RADIUS_M`] about the origin, its centre line `y_m` high.
fn ring(y_m: f64) -> AiTrack {
    let n = 1000;
    let lap = 2.0 * core::f64::consts::PI * RADIUS_M;
    let samples: Vec<CenterlineSample> = (0..n)
        .map(|i| {
            let a = 2.0 * core::f64::consts::PI * f64::from(i) / f64::from(n);
            CenterlineSample { x: RADIUS_M * det64::cos(a), y: y_m, z: RADIUS_M * det64::sin(a), width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&samples, lap).unwrap()
}

/// Two AI-driven AMG GT3s on flat ground under a ring `y_m` high, one on the ring's line and one 300 m off to its side;
/// the time `steps` steps take, and each car's put-backs.
fn run(y_m: f64, steps: usize) -> (f64, [u32; 2]) {
    let track = ring(y_m);
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track.clone());
    let (x, _, z) = track.world_pos(0.0, 0.0);
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, y_m, z, track.heading_rad(0.0), 20.0).unwrap();
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, x + 300.0, 0.0, z, track.heading_rad(0.0), 20.0).unwrap();
    for k in 0..2 {
        let plan = Arc::new(DrivePlan::new(&track, &vec![0.0; track.n], CarLimits::new(GgvTable::for_model("amg-gt3").unwrap(), 0.9)));
        w.enable_ai_driver(k, plan, AiDriverConfig::default()).unwrap();
    }
    w.start_race(1, 1);
    let inp = [VehicleInputs::default(); MAX_GRID_CARS];
    let t0 = Instant::now();
    for _ in 0..steps {
        w.step_500hz(&inp);
    }
    let dt = t0.elapsed().as_secs_f64();
    assert!(w.cars().iter().all(|c| c.vehicle.state_is_sane()));
    (dt, [w.cars()[0].recoveries, w.cars()[1].recoveries])
}

#[test]
fn a_ground_far_below_the_ai_track_puts_no_car_back_and_the_world_steps_at_its_usual_cost() {
    let steps = 1500;
    let (base, base_rec) = run(0.0, steps);
    let (below, below_rec) = run(43.0, steps);
    println!("ground at the track: {:.3} ms a step, put-backs {base_rec:?}; 43 m below it: {:.3} ms a step, put-backs {below_rec:?}", base * 1e3 / 1500.0, below * 1e3 / 1500.0);
    assert_eq!(base_rec, [0, 0]);
    // Spawned onto the ground under its place, it never fell through the world
    assert_eq!(below_rec, [0, 0], "put back though on the ground it was spawned on");
    // A put-back every step was 30-70× a step's cost
    assert!(below < 3.0 * base + 0.5, "{below:.3} s against {base:.3} s on a ground at the track's height");
}
