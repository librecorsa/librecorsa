//! What a controller's help does when the rears step out (issue #702): the full trigger at the exit of a corner, no TC,
//! the stick held in until 0.2 s after the slide shows. The wheels jumped from their 7-12 degrees to nearly full lock INTO
//! the turn within a tenth, which threw the car round; now they stay where the grip limit has them, and the slide is
//! caught once the stick is let go of or turned against it.

use lc_ai::driver_aids::DriverDevices;
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;
use lc_sim::vehicle::VehicleInputs;

const DT: f64 = 0.002;
const DEG: f64 = 180.0 / core::f64::consts::PI;

struct Slide {
    /// The road wheels before the throttle, their most into the turn after it while the stick is held in, and their most
    /// against it (deg)
    before: f64,
    most_in: f64,
    most_against: f64,
    /// The rears' largest slip angle, and the car's at the end (deg)
    largest: f64,
    end: f64,
}

/// The AMG in a right-hand turn at `kmh` with the stick full over, then the throttle flat; `then`: the stick from 0.2 s
/// after the rears are 3 degrees further out
fn throttle_slide(kmh: f64, then: f64) -> Slide {
    let mut w = SimWorld::on_flat_ground();
    let aids = r#"{"version": 1, "auto_shift": true, "levels": {"tc": 0, "abs": 0}, "steering": {"gamepad_assist": true, "controller": {"steering_rate": 0.5, "pad_free_wheel": 1}}}"#;
    w.set_driver_aids(0, aids).unwrap();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, kmh / 3.6).unwrap();
    w.start_race(1, 1);
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    let (mut x, mut foot, mut throttle, mut hands) = (0.0_f64, 0.1_f64, 0.0_f64, f64::MAX);
    let mut out = Slide { before: 0.0, most_in: f64::MIN, most_against: f64::MIN, largest: 0.0, end: 0.0 };
    let mut rear_before = 0.0;
    for step in 0..3000 {
        let t = f64::from(step) * DT;
        let v = &w.cars()[0].vehicle;
        let wheels = -0.5 * (v.wheels[0].steer_rad + v.wheels[1].steer_rad) * DEG;
        // (the rear axle's direction of travel in the body frame, + right)
        let right = v.angular_velocity.dot(v.ey) * v.cg_to_rear_m - v.velocity.dot(v.ex);
        let rear = det64::atan2(right, v.velocity.dot(v.ez).max(1.0)) * DEG;
        if t < 2.5 {
            x = (x + 2.5 * DT).min(1.0);
            let e = kmh / 3.6 - v.speed_ms();
            foot = (foot + 0.4 * e * DT).clamp(0.0, 1.0);
            throttle = (foot + 0.6 * e).clamp(0.0, 1.0);
            (out.before, rear_before) = (wheels, rear);
        } else {
            if hands == f64::MAX && rear.abs() > rear_before.abs() + 3.0 {
                hands = t + 0.2;
            }
            if t < hands {
                throttle = (throttle + 5.0 * DT).min(1.0);
                out.most_in = out.most_in.max(wheels);
            } else {
                throttle = (throttle - 5.0 * DT).max(0.25);
                x += (then - x).clamp(-10.0 * DT, 10.0 * DT);
                out.most_against = out.most_against.max(-wheels);
            }
            out.largest = out.largest.max(rear.abs());
            out.end = rear.abs();
        }
        inputs[0] = VehicleInputs { steer: x, throttle, ..VehicleInputs::default() };
        w.set_driver_devices(0, DriverDevices { steer: x, pad_steer: if x == 0.0 { 1e-9 } else { x }, ..Default::default() }).unwrap();
        w.step_500hz(&inputs);
    }
    out
}

#[test]
fn the_wheels_do_not_jump_into_the_turn_and_the_slide_is_caught() {
    for kmh in [60.0, 77.0, 100.0] {
        for then in [0.0, -0.5] {
            let s = throttle_slide(kmh, then);
            let what = format!(
                "{kmh} km/h, then the stick at {then}: wheels {:.1} deg, {:.1} into the turn as the rears went, {:.1} against; rears {:.1} deg, {:.1} at the end",
                s.before, s.most_in, s.most_against, s.largest, s.end
            );
            println!("{what}");
            assert!(s.largest > 6.0, "no slide: {what}");
            assert!(s.most_in < 1.1 * s.before, "{what}");
            assert!(s.largest < 45.0 && s.end < 6.0, "{what}");
            // By itself no further than the slider lets it, and no further than the rears are out
            assert!(then < 0.0 || s.most_against < s.largest.min(25.0), "{what}");
        }
    }
}
