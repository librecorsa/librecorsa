//! A world's clone is the whole world as it stands: stepped with the same inputs, the clone and the original stay on
//! the same bits.
//!
//! Eight V4 cars on a flat stadium with its AI track, a track evolution and contact. Seven drive themselves on the
//! classical plan; the player's car is driven by the test's inputs through its own driver layer. The world steps 200
//! times and is cloned. Then both step 300 more and their `state_sha256_hex()` must match. A clone left behind must
//! not follow the original, so it shares no state that a step changes.

use std::sync::Arc;

use lc_ai::driver::AiDriverConfig;
use lc_ai::planner::{CarLimits, DrivePlan, GgvTable};
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
use lc_sim::vehicle::VehicleInputs;

/// A 300 m straight, 80 m radius stadium.
fn stadium() -> AiTrack {
    const PI: f64 = core::f64::consts::PI;
    let (ls, rs, m) = (300.0, 80.0, 360);
    let length = 2.0 * ls + 2.0 * PI * rs;
    let arc = PI * rs;
    #[allow(clippy::cast_precision_loss)]
    let points: Vec<CenterlineSample> = (0..m)
        .map(|i| {
            let u = i as f64 * length / m as f64;
            let (x, z) = if u < ls {
                (0.0, u)
            } else if u < ls + arc {
                let a = (u - ls) / rs;
                (rs - rs * det64::cos(a), ls + rs * det64::sin(a))
            } else if u < 2.0 * ls + arc {
                (2.0 * rs, ls - (u - ls - arc))
            } else {
                let a = (u - 2.0 * ls - arc) / rs;
                (rs + rs * det64::cos(a), -rs * det64::sin(a))
            };
            CenterlineSample { x, y: 0.0, z, width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&points, length).unwrap()
}

fn world() -> SimWorld {
    let track = stadium();
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track.clone());
    w.init_track_evolution(track.length_m, 30.0);
    let zeros = vec![0.0; track.n];
    for k in 0..8 {
        let (code, table) = if k % 2 == 0 { (VEHICLE_CODE_AMG_GT3, "amg-gt3") } else { (VEHICLE_CODE_LC26, "lc26") };
        #[allow(clippy::cast_precision_loss)]
        let (row, col) = ((k / 2) as f64, (k % 2) as f64);
        w.spawn_car(k, code, (col - 0.5) * 3.0, 0.0, 200.0 - row * 7.0, 0.0, 30.0 + row * 1.5).unwrap();
        if k > 0 {
            let limits = CarLimits::new(GgvTable::for_model(table).unwrap(), 0.9);
            w.enable_ai_driver(k, Arc::new(DrivePlan::new(&track, &zeros, limits)), AiDriverConfig::default()).unwrap();
        }
    }
    w.start_race(11, 1);
    w
}

/// The player's car weaves towards its neighbour, flat out.
fn inputs(step: u32) -> [VehicleInputs; MAX_GRID_CARS] {
    let mut out = [VehicleInputs::default(); MAX_GRID_CARS];
    let t = f64::from(step) * 0.002;
    let phase = (t * 1.3) % 2.0;
    let tri = if phase < 1.0 { phase } else { 2.0 - phase };
    out[0].throttle = 1.0;
    out[0].steer = 0.01 + 0.05 * tri;
    out
}

#[test]
fn a_cloned_world_steps_on_the_same_bits() {
    let mut w = world();
    for s in 0..200 {
        w.step_500hz(&inputs(s));
    }
    let mut c = w.clone();
    let left = w.clone();
    assert_eq!(c.state_sha256_hex(), w.state_sha256_hex(), "a clone is the world as it stands");
    for s in 200..500 {
        let inp = inputs(s);
        w.step_500hz(&inp);
        c.step_500hz(&inp);
    }
    assert_eq!(c.state_sha256_hex(), w.state_sha256_hex(), "the clone went on as the original did");
    assert_ne!(left.state_sha256_hex(), w.state_sha256_hex(), "a clone left behind does not move with the original");
    assert!(w.cars().iter().all(|car| car.vehicle.position.x.is_finite()));
}
