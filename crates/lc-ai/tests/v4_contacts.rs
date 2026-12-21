//! V4's hits between cars: what one car's impulse gives the other, in one world and across two worlds online.

use lc_ai::SimWorld;
use lc_ai::obb::ObbCarState;
use lc_ai::world::MAX_GRID_CARS;
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics};

fn world() -> SimWorld {
    SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4)
}

fn coast() -> [VehicleInputs; MAX_GRID_CARS] {
    std::array::from_fn(|_| VehicleInputs::default())
}

/// A car's angular momentum about the world's vertical axis through the origin (kg m²/s).
fn angular_momentum(v: &VehiclePhysics) -> f64 {
    let o = ObbCarState::of(v);
    o.yaw_inertia_kg_m2 * v.angular_velocity.y + o.mass_kg * (v.position.z * v.velocity.x - v.position.x * v.velocity.z)
}

/// A hit is one impulse with two ends: whatever turn it gives one car it takes from the other and from their
/// movement past each other. A cap on either end's yaw rate alone leaves angular momentum over.
#[test]
fn a_hit_between_two_cars_keeps_their_angular_momentum() {
    // Car 1's place, heading and speed; car 0 stands at the origin facing +z
    for (scene, x, z, yaw_deg, speed) in [
        ("rear corner at 10 m/s", 1.4, -5.3, 0.0, 10.0f64),
        ("side behind the axle at 5 m/s", 3.5, -1.6, -90.0, 5.0),
        ("T-bone at the rear wheel at 10 m/s", 4.3, -1.4, -90.0, 10.0),
    ] {
        let mut w = world();
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        w.spawn_car(1, VEHICLE_CODE_AMG_GT3, x, 0.0, z, f64::to_radians(yaw_deg), speed).unwrap();
        // In the air, so that no tyre pushes back: the hit is all there is
        for c in w.cars_mut() {
            c.vehicle.position.y += 5.0;
            for w in &mut c.vehicle.wheels {
                w.hub_y += 5.0;
                w.hardpoint_world.y += 5.0;
            }
        }
        let input = coast();
        let (mut error, mut turned, mut hits) = (0.0f64, 0.0f64, 0);
        for _ in 0..300 {
            let before: f64 = w.cars().iter().map(|c| angular_momentum(&c.vehicle)).sum();
            let (yaw0, n0) = (w.cars()[0].vehicle.angular_velocity.y, w.cars()[0].contact_steps);
            w.step_500hz(&input);
            if w.cars()[0].contact_steps > n0 {
                let after: f64 = w.cars().iter().map(|c| angular_momentum(&c.vehicle)).sum();
                error += after - before;
                turned += w.cars()[0].vehicle.angular_velocity.y - yaw0;
                hits += 1;
            }
        }
        assert!(hits > 0 && turned.abs() > 0.4, "{scene}: no hit worth the name ({hits} steps, {turned:.2} rad/s)");
        // What car 0's turn alone is worth. Pushing the overlapping cars apart by a few centimetres shifts 1-2 % of it
        let given = ObbCarState::of(&w.cars()[0].vehicle).yaw_inertia_kg_m2 * turned.abs();
        println!("{scene}: {error:.1} kg m²/s made over {hits} steps, car 0 turned {turned:.2} rad/s, {given:.0} kg m²/s");
        assert!(error.abs() < 0.03 * given, "{scene}: {error:.0} kg m²/s made of car 0's {given:.0}");
    }
}
