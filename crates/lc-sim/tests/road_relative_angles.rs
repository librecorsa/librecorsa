//! The body's pitch and roll against the road under it (`VehiclePhysics::road_relative_pitch_roll_rad`, the HUD's
//! `road_pitch_rad` / `road_roll_rad`): on flat ground the world-frame angles, on a slope and a bank the slope and the
//! banking taken out.

use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::{FlatGroundQuery, GroundHit, GroundQuery};

/// A plane rising `gx` along X and `gz` along Z.
struct Plane {
    gx: f64,
    gz: f64,
}

impl GroundQuery for Plane {
    fn query(&self, x: f64, z: f64, _probe_y: f64, out: &mut GroundHit) -> bool {
        let len = lc_math::det64::sqrt(self.gx * self.gx + 1.0 + self.gz * self.gz);
        *out = GroundHit { height: self.gx * x + self.gz * z, nx: -self.gx / len, ny: 1.0 / len, nz: -self.gz / len, ..GroundHit::default() };
        true
    }
}

/// The AMG held on `ground` at rest for 3 s, brakes on, then (pitch, roll) world-frame and road-relative.
fn settle(ground: &dyn GroundQuery, brake: f64, speed: f64) -> ([f64; 2], [f64; 2]) {
    let mut v = VehiclePhysics::new(VehiclePhysicsOptions::new(CarPhysicsConfig::amg_gt3()));
    v.reset(0.0, 0.0, 0.0, speed, false, ground, None);
    let env = VehicleEnv { ground, walls: None, locate_progress: None, drs_eligible_at_detection: None, flaps_barred: None, ers_brake_ahead_at: None };
    let inputs = VehicleInputs { brake, ..VehicleInputs::default() };
    for _ in 0..if speed > 0.0 { 250 } else { 1500 } {
        v.step(0.002, &inputs, &env);
    }
    let world = [lc_math::det64::asin(-v.ez.y), lc_math::det64::asin(v.ex.y)];
    let (p, r) = v.road_relative_pitch_roll_rad();
    (world, [p, r])
}

#[test]
fn on_flat_ground_they_are_the_body_angles() {
    // Braking hard from 150 km/h: the nose dives
    let (world, road) = settle(&FlatGroundQuery::new(0.0), 1.0, 150.0 / 3.6);
    assert!(world[0] > 0.002, "the nose is down under braking: {world:?}");
    assert!((road[0] - world[0]).abs() < 1e-9 && (road[1] - world[1]).abs() < 1e-9, "{world:?} {road:?}");
}

#[test]
fn on_a_slope_and_a_bank_they_take_the_road_out() {
    let plane = Plane { gx: 0.06, gz: 0.10 };
    let (world, road) = settle(&plane, 1.0, 0.0);
    let (slope, bank) = (lc_math::det64::atan(0.10), lc_math::det64::atan(0.06));
    // World frame: the slope's nose-up pitch (negative) and the bank's roll
    assert!((world[0] + slope).abs() < 0.02, "world pitch {} against the slope {slope}", world[0]);
    // The bank rises to +x, the car's left (heading +z): left side up, a positive roll
    assert!((world[1] - bank).abs() < 0.02, "world roll {} against the bank {bank}", world[1]);
    // Against the road only the suspension's own few milliradians are left
    assert!(road[0].abs() < 0.01 && road[1].abs() < 0.01, "road-relative {road:?}");
}
