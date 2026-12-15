//! A car without its own ABS (the game's added one) on V4: a full-pedal dry stop is no longer than with the ABS off
//! at any level, higher levels act sooner, and no wheel stays locked (V3's values braked 12 % longer at level 3).

use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::config::builtin::VEHICLE_CODE_LC26;
use lc_sim::vehicle::VehicleInputs;

struct Stop {
    dist_m: f64,
    first_abs_step: Option<usize>,
    /// The longest run of steps with a wheel locked above 15 km/h.
    longest_lock_steps: usize,
}

/// Full pedal from 200 to 10 km/h, straight, at ABS `level` (0 is off).
fn stop(level: u32) -> Stop {
    let mut w = SimWorld::on_flat_ground();
    let aids = format!(r#"{{"enabled": true, "tc_level": 3, "tc2_level": 4, "abs_level": {level}, "is_non_factory_abs": true}}"#);
    w.set_driver_aids(0, &aids).unwrap();
    w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 200.0 / 3.6).unwrap();
    assert!(!w.cars()[0].aids.as_ref().unwrap().config.factory_abs, "the added ABS, not the car's own");
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    inputs[0].brake = 1.0;
    let mut s = Stop { dist_m: 0.0, first_abs_step: None, longest_lock_steps: 0 };
    let (mut step, mut run) = (0, 0);
    while w.cars()[0].vehicle.speed_ms() > 10.0 / 3.6 && step < 10_000 {
        let p = w.cars()[0].vehicle.position;
        w.step_500hz(&inputs);
        let c = &w.cars()[0];
        let q = c.vehicle.position;
        s.dist_m += lc_math::det64::hypot(q.x - p.x, q.z - p.z);
        if c.aids.as_ref().is_some_and(|a| a.activity().abs_cut < 0.98) {
            s.first_abs_step.get_or_insert(step);
        }
        let locked = c.vehicle.speed_ms() > 15.0 / 3.6 && c.vehicle.wheels.iter().any(|wh| wh.omega.abs() < 0.5);
        run = if locked { run + 1 } else { 0 };
        s.longest_lock_steps = s.longest_lock_steps.max(run);
        step += 1;
    }
    s
}

#[test]
fn no_level_stops_longer_than_the_abs_off_and_none_locks() {
    let off = stop(0);
    let mut first = Vec::new();
    for level in [1, 3, 6, 12] {
        let s = stop(level);
        let ratio = s.dist_m / off.dist_m;
        assert!(ratio <= 1.01, "ABS {level}: {:.2} m against {:.2} m off ({ratio:.4})", s.dist_m, off.dist_m);
        assert!(s.longest_lock_steps < 25, "ABS {level}: a wheel locked for {} steps", s.longest_lock_steps);
        first.push(s.first_abs_step.unwrap_or(usize::MAX));
    }
    // A higher level acts no later
    assert!(first.windows(2).all(|p| p[1] <= p[0]), "first ABS step by level {first:?}");
}
