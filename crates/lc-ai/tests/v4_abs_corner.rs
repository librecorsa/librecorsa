//! The driver's ABS on V4 brakes the rears with what the corner leaves of them: a level is a share of the tyre's peak
//! with the brakes and the slip angle together, as the wet TC's is with the engine. Its old guard took 8 % off at
//! 5 degrees of slip angle, where the tyre has nothing left, so the brakes and the corner together ran a rear past its
//! peak.
//!
//! The car is the built-in GT3 on ABS 3, full pedal from 180 km/h at a steer the tyres still follow.

use lc_ai::damage::DamageLevel;
use lc_ai::{CarSlot, Ground, SimWorld};
use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

/// Turned in for 1 s, then full pedal for 1.5 s: over that, the mean and the most of the outer rear's combined slip over
/// its peak, and the most slip angle of the car (degrees).
fn brake_in_a_corner(steer: f64) -> [f64; 3] {
    let ground = FlatGroundQuery::new(0.0);
    let mut options = VehiclePhysicsOptions::new(CarPhysicsConfig::amg_gt3());
    options.model = PhysicsModel::V4;
    let mut v = VehiclePhysics::new(options);
    v.reset(0.0, 0.0, 0.0, 50.0, false, &ground, None);
    let mut w = SimWorld::new(Ground::Flat(FlatGroundQuery::new(0.0)), None).with_physics_model(PhysicsModel::V4);
    w.add_car(CarSlot::new(v, "YOU", false, DamageLevel::Off)).unwrap();
    w.set_driver_aids(0, r#"{"enabled": true, "tc_level": 3, "tc2_level": 6, "abs_level": 3, "auto_shift": true, "auto_clutch": true}"#).unwrap();
    let mut inputs = std::array::from_fn(|_| VehicleInputs::default());
    inputs[0].steer = steer;
    inputs[0].throttle = 0.3;
    for _ in 0..500 {
        w.step_500hz(&inputs);
    }
    inputs[0].throttle = 0.0;
    inputs[0].brake = 1.0;
    let (mut sum, mut most, mut slide) = (0.0, 0.0f64, 0.0f64);
    for _ in 0..750 {
        w.step_500hz(&inputs);
        let c = &w.cars()[0].vehicle;
        let use_of_peak = if c.wheels[2].fz > c.wheels[3].fz { c.wheels[2].slip_of_peak } else { c.wheels[3].slip_of_peak };
        sum += use_of_peak;
        most = most.max(use_of_peak);
        slide = slide.max(det64::atan2(c.velocity.dot(c.ex), c.velocity.dot(c.ez)).abs().to_degrees());
    }
    [sum / 750.0, most, slide]
}

#[test]
fn a_rear_uses_no_more_of_its_tyre_braked_in_a_corner_than_in_a_straight_line() {
    let [straight, _, _] = brake_in_a_corner(0.0);
    for steer in [0.1, 0.15, 0.2] {
        let [mean, most, slide] = brake_in_a_corner(steer);
        println!("steer {steer}: {mean:.3} of the peak, {most:.3} at most, {slide:.1} degrees; straight on {straight:.3}");
        assert!(mean <= straight, "steer {steer}: {mean:.3} of the peak, {straight:.3} straight on");
    }
}
