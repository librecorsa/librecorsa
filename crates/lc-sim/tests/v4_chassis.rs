//! V4's rigid body and its contacts with the road: where each force acts, and that nothing blows up when the car is
//! not on its wheels.

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::{FlatGroundQuery, GroundQuery};

const DT: f64 = 0.002;

type CarCase = (&'static str, fn() -> CarPhysicsConfig);
const CARS: [CarCase; 2] = [("LC26", CarPhysicsConfig::lc26_tuned), ("AMG GT3", CarPhysicsConfig::amg_gt3)];

fn car(config: CarPhysicsConfig, v0: f64, ground: &dyn GroundQuery) -> VehiclePhysics {
    let mut options = VehiclePhysicsOptions::new(config);
    options.air_density = Some(1.2);
    options.model = PhysicsModel::V4;
    let mut c = VehiclePhysics::new(options);
    c.reset(0.0, 0.0, 0.0, v0, false, ground, None);
    c
}

/// Lifts the whole car, hubs and all, by `dy`.
fn lift(c: &mut VehiclePhysics, dy: f64) {
    c.position.y += dy;
    for w in &mut c.wheels {
        w.hub_y += dy;
        w.hardpoint_world.y += dy;
    }
}

// ---- a car past 90°

/// Rolling over in the air, nothing touching, each hub stays on its suspension: nothing but gravity, the springs and
/// the air act, so no travel can pass a few centimetres beyond the stops.
#[test]
fn a_car_rolling_over_in_the_air_keeps_its_wheels() {
    let flat = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&flat);
    for (name, cfg) in CARS {
        let mut c = car(cfg(), 0.0, &flat);
        lift(&mut c, 60.0);
        c.angular_velocity.set(0.0, 0.0, 4.0);
        let mut least_up = 1.0f64;
        let mut most_travel = 0.0f64;
        for _ in 0..1250 {
            c.step(DT, &VehicleInputs::default(), &env);
            least_up = least_up.min(c.ey.y);
            for w in &c.wheels {
                assert!(w.compression.is_finite() && w.hub_vy.is_finite(), "{name}: not a number at {} up", c.ey.y);
                most_travel = most_travel.max(w.compression.abs());
            }
        }
        assert!(least_up < -0.99, "{name}: only rolled to {least_up}");
        assert!(most_travel < 0.25, "{name}: a hub travelled {most_travel} m");
    }
}
