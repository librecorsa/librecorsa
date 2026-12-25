//! The Legends car's solid rear axle on a car spawned through the world (`v4_solid_axle.rs` sets it on a car of its own):
//! on the spawn that settles the car, on one that takes the car kept from it, and on one settled ahead.

use lc_ai::SimWorld;
use lc_ai::v4_calibration::solid_rear_axle;
use lc_ai::world::SpawnPlace;
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, builtin_car};

const CODE: u32 = 60;

#[test]
fn a_spawned_car_has_its_solid_rear_axle() {
    let json = builtin_car(VEHICLE_CODE_AMG_GT3).expect("the GT3 is built in").json;
    let mut w = SimWorld::on_flat_ground();
    w.set_physics_model(PhysicsModel::V4);
    // The id decides the axle; the GT3's config stands in for the car's, which the page registers
    w.register_car_config_json(CODE, &format!(r#"{{"config": {json}, "carId": "legends-car"}}"#)).expect("registers");
    let want = solid_rear_axle("legends-car").map(|a| a.spring_base);
    assert!(want.is_some());
    for spawn in ["settled", "kept"] {
        w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).expect("spawns");
        assert_eq!(w.cars()[0].vehicle.v4_solid_rear_axle, want, "{spawn}");
    }
    assert_eq!(w.settled_cars(), 1);
    let place = SpawnPlace { car_idx: 1, vehicle_code: CODE, x: 6.0, z: 0.0, yaw_rad: 0.0, speed_ms: 0.0 };
    while w.settle_ahead(&[place]) > 0 {}
    w.spawn_car(1, CODE, 6.0, 0.0, 0.0, 0.0, 0.0).expect("spawns");
    assert_eq!(w.cars()[1].vehicle.v4_solid_rear_axle, want, "settled ahead");
}
