//! V4's hits between cars: what one car's impulse gives the other, in one world and across two worlds online.

use lc_ai::SimWorld;
use lc_ai::obb::{ObbCarState, RigidBodyCollisionCar, fill_obb};
use lc_ai::world::{MAX_GRID_CARS, MAX_REMOTE_CARS, RemoteBody};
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

/// Car 0 of `w` as its player's page would send it.
fn packet(w: &SimWorld, tag: u32) -> RemoteBody {
    let c = &w.cars()[0];
    let o = ObbCarState::of(&c.vehicle);
    let mut b = RigidBodyCollisionCar::default();
    fill_obb(&o, &c.contact_box, &mut b);
    RemoteBody {
        tag,
        pos: [b.x, b.y, b.z],
        fwd: [b.fwd_x, b.fwd_z],
        vel: [b.vx, c.vehicle.velocity.y, b.vz],
        yaw_rate_right: o.yaw_rate_rad_s,
        half_length_m: b.half_length_m,
        half_width_m: b.half_width_m,
        centre_ahead_m: b.centre_ahead_m,
        mass_kg: b.mass_kg,
        yaw_inertia_kg_m2: b.yaw_inertia_kg_m2,
        age_s: 0.0,
    }
}

/// A run's two cars: the speed each gained along the road (m/s) and the most it turned (rad/s).
type Pair = [[f64; 2]; 2];

/// Car A at the origin at `v` m/s and car B at (`x`, `z`) `closing` faster, 0.6 s with no driver, in one world (`None`)
/// or each in its own player's, sent the other 60 times a second `delay` steps late.
fn hit(v: f64, x: f64, z: f64, closing: f64, delay: Option<usize>) -> Pair {
    let input = coast();
    let mut out = [[0.0f64; 2]; 2];
    let place = |w: &mut SimWorld, slot: usize, b: bool| {
        let (x, z, v) = if b { (x, z, v + closing) } else { (0.0, 0.0, v) };
        w.spawn_car(slot, VEHICLE_CODE_AMG_GT3, x, 0.0, z, 0.0, v).unwrap();
    };
    let Some(delay) = delay else {
        let mut w = world();
        place(&mut w, 0, false);
        place(&mut w, 1, true);
        for _ in 0..300 {
            w.step_500hz(&input);
            for (o, c) in out.iter_mut().zip(w.cars()) {
                o[1] = o[1].max(c.vehicle.angular_velocity.y.abs());
            }
        }
        for (k, c) in w.cars().iter().enumerate() {
            out[k][0] = c.vehicle.velocity.z - if k == 0 { v } else { v + closing };
        }
        return out;
    };
    let mut worlds = [world(), world()];
    place(&mut worlds[0], 0, false);
    place(&mut worlds[1], 0, true);
    let mut sent: [Vec<RemoteBody>; 2] = [Vec::new(), Vec::new()];
    for step in 0..300usize {
        for k in 0..2 {
            #[allow(clippy::cast_possible_truncation)]
            sent[k].push(packet(&worlds[k], k as u32 + 1));
        }
        if step % 8 == 0 {
            let taken = step.saturating_sub(delay);
            for k in 0..2 {
                let mut feed = [None; MAX_REMOTE_CARS];
                #[allow(clippy::cast_precision_loss)]
                let age_s = (step - taken) as f64 * 0.002;
                feed[0] = Some(RemoteBody { age_s, ..sent[1 - k][taken] });
                worlds[k].apply_remote_cars(&feed);
            }
        }
        for (o, w) in out.iter_mut().zip(&mut worlds) {
            w.step_500hz(&input);
            o[1] = o[1].max(w.cars()[0].vehicle.angular_velocity.y.abs());
        }
    }
    for (k, w) in worlds.iter().enumerate() {
        out[k][0] = w.cars()[0].vehicle.velocity.z - if k == 0 { v } else { v + closing };
    }
    out
}

/// Online each player's world hits the other's car. Each must give its own car what one shared world would: its end of
/// one impulse, not the whole closing speed again and again off a car that never gives way.
///
/// The road speeds keep clear of 50 m/s: a coasting AMG's automatic box shifts down there, and a hit that comes 0.1 s
/// later has the shift, and the engine braking it brings, on its other side. That is the box's difference, not the hit's.
#[test]
fn an_online_hit_gives_each_car_its_own_end_of_the_impulse() {
    for v in [45.0, 52.0, 55.0] {
        for (scene, x, z, closing) in [
            ("rear-end at 2 m/s", 0.0, -4.95, 2.0),
            ("rear-end at 5 m/s", 0.0, -5.3, 5.0),
            ("rear-end at 10 m/s", 0.0, -5.8, 10.0),
            ("rear corner at 5 m/s", 1.4, -5.3, 5.0),
        ] {
            let one = hit(v, x, z, closing, None);
            for delay in [0, 25, 50, 75] {
                let two = hit(v, x, z, closing, Some(delay));
                for (k, who) in ["the car in front", "the car behind"].iter().enumerate() {
                    let at = format!("{scene} on a car at {v} m/s, {} ms late: {who}", 2 * delay);
                    let (d, want) = (two[k][0], one[k][0]);
                    assert!((d - want).abs() < 0.1 * closing, "{at} gains {d:.2} m/s, {want:.2} in one world");
                    let (y, want) = (two[k][1], one[k][1]);
                    assert!((y - want).abs() < 0.1, "{at} turns {y:.2} rad/s, {want:.2} in one world");
                }
            }
        }
    }
}
