//! V4: the downforce a Formula 1 car loses behind another (`lc_ai::v4_calibration::dirty_air`), against the FIA's
//! figures. A car is known by its id, so the LC26's config stands in for each here.

use lc_ai::SimWorld;
use lc_ai::world::MAX_GRID_CARS;
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::{VEHICLE_CODE_LC26, builtin_car};
use lc_sim::serde_json::{Value, json};
use lc_sim::vehicle::VehicleInputs;

/// The share of its downforce the LC26 known as `id` loses `gap_m` behind another, centre to centre, at 70 m/s.
fn lost(id: &str, gap_m: f64) -> f64 {
    let cfg: Value = lc_sim::serde_json::from_str(builtin_car(VEHICLE_CODE_LC26).unwrap().json).unwrap();
    let mut w = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
    w.register_car_config_json(70, &json!({"config": cfg, "carId": id}).to_string()).unwrap();
    w.spawn_car(0, 70, 0.0, 0.0, gap_m, 0.0, 70.0).unwrap();
    w.spawn_car(1, 70, 0.0, 0.0, 0.0, 0.0, 70.0).unwrap();
    let input: [VehicleInputs; MAX_GRID_CARS] = std::array::from_fn(|_| VehicleInputs::default());
    // Until the car behind is in air the one ahead has been through
    for _ in 0..250 {
        w.step_500hz(&input);
    }
    let gap = w.cars()[0].vehicle.position.z - w.cars()[1].vehicle.position.z;
    assert!((gap - gap_m).abs() < 0.3, "{id}: {gap:.2} m apart, not {gap_m}");
    let m = w.cars()[1].vehicle.v4_wake;
    1.0 - (0.46 * m.front_downforce_multiplier + 0.54 * m.rear_downforce_multiplier)
}

#[test]
fn a_formula_1_car_loses_what_the_fia_says_it_does() {
    for (id, gap_m, want) in [
        ("lc26", 10.0, 0.20),
        ("lc26", 20.0, 0.10),
        ("f12026-car", 10.0, 0.20),
        ("f12026-car", 20.0, 0.10),
        ("lc25", 20.0, 0.20),
        ("f1-2007", 10.0, 0.45),
        ("f1-2007", 20.0, 0.35),
    ] {
        let got = lost(id, gap_m);
        assert!((got - want).abs() < 0.01, "{id}: loses {:.1} % at {gap_m} m, {:.0} % due", 100.0 * got, 100.0 * want);
    }
    // A class with no figure keeps V4's one wake: a quarter of this car's downforce at 20 m
    let far = lost("a-mod", 20.0);
    assert!((far - 0.25).abs() < 0.01, "{far:.3} lost at 20 m");
}
