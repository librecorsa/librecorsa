//! V4's own values for measured cars (`lc_ai::v4_calibration`) reach the car spawned on V4, by its id: a built-in's
//! model id or a registration's `carId`. A car without an id, another compound, or a V3 world get nothing.

use lc_ai::SimWorld;
use lc_ai::v4_calibration::cure_laws;
use lc_sim::config::PhysicsTyreCompound;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26, builtin_car};
use lc_sim::v4::thermal_v4::CureParams;

/// The cure law of grid place 0's tyres (front, rear) after spawning `code` on `compound`.
fn cure_of(w: &mut SimWorld, code: u32, compound: &str) -> [CureParams; 2] {
    w.set_tyres_json(0, &format!(r#"{{"compound": "{compound}"}}"#)).unwrap();
    w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    let v = &w.cars()[0].vehicle;
    [v.tyre(0).v4_cure, v.tyre(1).v4_cure]
}

fn law(id: &str, c: PhysicsTyreCompound) -> CureParams {
    cure_laws(id).into_iter().find(|(k, _)| *k == c).unwrap().1
}

#[test]
fn the_built_in_cars_cure_by_their_measured_law_on_v4() {
    let d = CureParams::default();
    let hard = law("lc26", PhysicsTyreCompound::F1Hard);
    assert_eq!((hard.pre_exp_per_s, hard.onset_c, hard.aged_loss), (1.9e8, 105.0, 0.03));
    assert_eq!((hard.activation_j_mol, hard.onset_width_c, hard.green_loss, hard.plateau), (d.activation_j_mol, d.onset_width_c, d.green_loss, d.plateau));
    let gt3 = law("amg-gt3", PhysicsTyreCompound::Gt3Medium);
    assert_eq!(gt3, CureParams { aged_loss: 0.04, ..d });

    let mut w = SimWorld::on_flat_ground();
    assert_eq!(cure_of(&mut w, VEHICLE_CODE_LC26, "hard"), [hard, hard]);
    assert_eq!(cure_of(&mut w, VEHICLE_CODE_LC26, "medium"), [d, d], "lc26 medium: no block");
    assert_eq!(cure_of(&mut w, VEHICLE_CODE_LC26, "soft"), [d, d]);
    assert_eq!(cure_of(&mut w, VEHICLE_CODE_AMG_GT3, "medium"), [gt3, gt3]);
    assert_eq!(cure_of(&mut w, VEHICLE_CODE_AMG_GT3, "hard"), [d, d]);

    // V3 has no curing: nothing is given
    let mut w = SimWorld::on_flat_ground_v3();
    assert_eq!(cure_of(&mut w, VEHICLE_CODE_LC26, "hard"), [d, d]);
    assert!(w.cars()[0].vehicle.v4_cure_by_compound.is_empty());
}

#[test]
fn a_registered_car_is_known_by_its_car_id() {
    let d = CureParams::default();
    let cfg = builtin_car(VEHICLE_CODE_LC26).unwrap().json;
    let hard = law("lc25", PhysicsTyreCompound::F1Hard);
    assert_eq!(law("lc25", PhysicsTyreCompound::F1Medium), hard, "lc25 medium runs the hard's law");
    let lmdh = law("lc-lmdh", PhysicsTyreCompound::ProtoMedium);
    assert_eq!(lmdh, CureParams { aged_loss: 0.015, ..d });

    let mut w = SimWorld::on_flat_ground();
    // Registered as lc25: its hard and medium
    w.register_car_config_json(70, &format!(r#"{{"config": {cfg}, "carId": "lc25"}}"#)).unwrap();
    assert_eq!(cure_of(&mut w, 70, "hard"), [hard, hard]);
    assert_eq!(cure_of(&mut w, 70, "medium"), [hard, hard]);
    assert_eq!(cure_of(&mut w, 70, "soft"), [d, d]);
    // No id, an unknown id, or a bare config: nothing, even on a code a built-in car also has
    for json in [format!(r#"{{"config": {cfg}}}"#), format!(r#"{{"config": {cfg}, "carId": "liana"}}"#), cfg.to_string()] {
        w.register_car_config_json(70, &json).unwrap();
        assert_eq!(cure_of(&mut w, 70, "hard"), [d, d], "{}", &json[..json.len().min(40)]);
        w.register_car_config_json(VEHICLE_CODE_LC26, &json).unwrap();
        assert_eq!(cure_of(&mut w, VEHICLE_CODE_LC26, "hard"), [d, d]);
    }
    for bad in [r#""carId": 25"#, r#""carId": """#] {
        assert!(w.register_car_config_json(71, &format!(r#"{{"config": {cfg}, {bad}}}"#)).is_err(), "{bad}");
    }
}
