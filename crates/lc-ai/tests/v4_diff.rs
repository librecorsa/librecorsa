//! V4: how hard a car's differential locks, by what its data's figure is of (`lc_ai::v4_calibration::diff_share`).
//! A car is known by its id, so the AMG's config stands in for each here.

use lc_ai::SimWorld;
use lc_ai::world::MAX_GRID_CARS;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, builtin_car};
use lc_sim::serde_json::{Value, json};
use lc_sim::vehicle::VehicleInputs;
use lc_sim::PhysicsModel;

/// The half-shafts' torques of the AMG known as `id`, with the differential `settings`, driven round a tight turn: the
/// outer wheel turns faster, so the differential slips and passes on all it locks. The mean difference between the two
/// half-shafts and their mean sum, N·m.
fn round_a_hairpin(id: &str, settings: &Value) -> (f64, f64) {
    let mut cfg: Value = lc_sim::serde_json::from_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    cfg["differential"]["settings"] = settings.clone();
    let mut w = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
    w.register_car_config_json(70, &json!({"config": cfg, "carId": id}).to_string()).unwrap();
    w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 12.0).unwrap();
    let mut input: [VehicleInputs; MAX_GRID_CARS] = std::array::from_fn(|_| VehicleInputs::default());
    let (mut difference, mut sum, mut n) = (0.0, 0.0, 0.0);
    for step in 0..3000 {
        let u = w.cars()[0].vehicle.velocity;
        let speed = (u.x * u.x + u.z * u.z).sqrt();
        input[0].steer = 0.6;
        input[0].throttle = (0.12 + 0.1 * (12.0 - speed)).clamp(0.05, 0.6);
        w.step_500hz(&input);
        let ws = &w.cars()[0].vehicle.wheels;
        if step >= 2000 {
            assert!((ws[2].omega - ws[3].omega).abs() > 0.5, "{id}: the differential doesn't slip");
            difference += (ws[2].drive_torque_nm - ws[3].drive_torque_nm).abs();
            sum += ws[2].drive_torque_nm + ws[3].drive_torque_nm;
            n += 1.0;
        }
    }
    (difference / n, sum / n)
}

/// A car whose data calls 1.0 a full lock: at 0.3 the half-shafts differ by 30 % of the torque they carry. Data that
/// doesn't say so is read as each side's.
#[test]
fn a_ramp_of_30_percent_moves_30_percent_of_the_torque() {
    let ramps = json!({"power": 0.3, "coast": 0.3, "preload": 0.0, "friction_faces": 1.0, "power_ramp_deg": 45.0, "coast_ramp_deg": 45.0});
    for (id, want) in [("nissan-gtr-gt1", 0.3), ("ferrari-488-gte", 0.3), ("a-mod", 0.6)] {
        let (difference, sum) = round_a_hairpin(id, &ramps);
        assert!(sum > 100.0 && (difference / sum - want).abs() < 0.01, "{id}: {difference:.0} of {sum:.0} N·m, {want} due");
    }
}

/// The AMG, and the cars set from it, on their data's figures: 30 % of the torque on drive, plus the preload at each side.
#[test]
fn the_amg_locks_with_its_datas_figures() {
    let own = json!({"power": 0.3, "coast": 0.58, "preload": 60.0, "friction_faces": 1.0, "power_ramp_deg": 45.0, "coast_ramp_deg": 45.0});
    for id in ["amg-gt3", "bmw-m4-gt3", "lc-gt3"] {
        let (difference, sum) = round_a_hairpin(id, &own);
        let due = 0.30 * sum + 2.0 * 98.0;
        assert!(sum > 100.0 && (difference / due - 1.0).abs() < 0.03, "{id}: {difference:.0} N·m over {sum:.0}, {due:.0} due");
    }
}

/// The LMDh rules' differential (Art. 9.11): the full difference is 30 % of the torque on drive, plus 90 N·m.
#[test]
fn the_lmdh_locks_as_its_rules_say() {
    let own = json!({"power": 0.075, "coast": 0.075, "preload": 90.0, "friction_faces": 6.0, "power_ramp_deg": 56.0, "coast_ramp_deg": 34.7});
    let (difference, sum) = round_a_hairpin("lc-lmdh", &own);
    let due = 0.30 * sum + 90.0;
    assert!(sum > 100.0 && (difference / due - 1.0).abs() < 0.03, "{difference:.0} N·m over {sum:.0}, {due:.0} due");
}
