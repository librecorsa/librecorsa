//! V4: a car whose rules ban inerters carries none, whatever its setup asks (`lc_ai::v4_calibration::inerters_banned`).

use lc_ai::SimWorld;
use lc_ai::world::MAX_GRID_CARS;
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::{VEHICLE_CODE_LC26, builtin_car};
use lc_sim::serde_json::{Value, json};
use lc_sim::vehicle::VehicleInputs;

/// The largest force (N) and inertance (kg) of the heave inerters of the LC26 known as `id`, its dial at `pct`, braking
/// hard: its nose goes down on the heave spring.
fn inerter(id: &str, pct: f64) -> (f64, f64) {
    let cfg: Value = lc_sim::serde_json::from_str(builtin_car(VEHICLE_CODE_LC26).unwrap().json).unwrap();
    let mut w = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
    w.register_car_config_json(70, &json!({"config": cfg, "carId": id}).to_string()).unwrap();
    w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 60.0).unwrap();
    w.cars_mut()[0].vehicle.set_v4_suspension_setup([pct; 2], [0.0; 2]);
    let mut input: [VehicleInputs; MAX_GRID_CARS] = std::array::from_fn(|_| VehicleInputs::default());
    let mut most = (0.0f64, 0.0f64);
    for step in 0..500 {
        input[0].brake = if step < 100 { 0.0 } else { 1.0 };
        w.step_500hz(&input);
        let d = &w.cars()[0].vehicle.v4_susp.dynamics;
        for k in 0..2 {
            most = (most.0.max(d.inerter_force_n[k].abs()), most.1.max(d.inertance_kg[k]));
        }
    }
    most
}

#[test]
fn a_banned_inerter_is_not_there_and_its_dial_does_nothing() {
    for id in ["lc26", "f12026-car", "lc25", "lc-lmdh", "oreca-07", "vanwall-680"] {
        for pct in [0.0, 100.0] {
            assert_eq!(inerter(id, pct), (0.0, 0.0), "{id} at {pct} %");
        }
    }
    let (force, kg) = inerter("f1-2007", 0.0);
    assert!(force > 10.0 && (kg - 35.0).abs() < 1e-9, "the 2007 car's inerters: {force:.0} N of {kg:.0} kg");
}
