//! V4's own values for measured cars (`lc_ai::v4_calibration`) reach the car spawned on V4, by its id: a built-in's
//! model id or a registration's `carId`. A car without an id, another compound, or a V3 world get nothing.

use lc_ai::SimWorld;
use lc_ai::v4_calibration::{GripScale, brake_torque_nm, cure_laws, grip_scale};
use lc_sim::config::{CarPhysicsConfig, PhysicsTyreCompound};
use lc_sim::vehicle::FFB_REFERENCE_NM;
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

/// Car `id`'s config as spawned on `world` (registered under `id`, on the AMG's config).
fn spawned_config(mut w: SimWorld, id: &str) -> (CarPhysicsConfig, f64) {
    let cfg = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
    w.register_car_config_json(70, &format!(r#"{{"config": {cfg}, "carId": "{id}"}}"#)).unwrap();
    w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    let v = &w.cars()[0].vehicle;
    (v.config.clone(), v.ffb_reference_nm)
}

#[test]
fn the_gte_cars_get_their_v4_grip_and_brakes_on_v4_only() {
    let base = CarPhysicsConfig::from_json_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    assert_eq!(base.chassis.ffb_reference_nm, None);
    for (id, ky, kx, nm) in [("ferrari-488-gte", 1.33, 1.00, 5200.0), ("porsche-911-rsr", 1.21, 0.95, 5200.0), ("aston-vantage-gte", 1.16, 0.94, 5800.0)] {
        assert_eq!((grip_scale(id), brake_torque_nm(id)), (Some(GripScale { lateral: ky, longitudinal: kx }), Some(nm)));
        let (c, ffb) = spawned_config(SimWorld::on_flat_ground(), id);
        assert_eq!(c.brakes.max_torque_nm, nm, "{id}");
        assert_eq!(ffb, FFB_REFERENCE_NM * ky, "{id}: the wheel weighs the same share of the grip");
        let mut scaled_rear = 0;
        for (compound, t) in &c.tyre_compounds {
            let b = &base.tyre_compounds[compound];
            let wet = matches!(compound, PhysicsTyreCompound::Gt3Intermediate | PhysicsTyreCompound::Gt3Wet);
            let (fy, fx) = if wet { (1.0, 1.0) } else { (ky, kx) };
            let (m, bm) = (&t.model_data, &b.model_data);
            assert_eq!((m.dy0, m.dx0), (bm.dy0 * fy, bm.dx0 * fx), "{id} {compound:?}");
            for (curve, base_curve, f) in [(&m.dy_curve, &bm.dy_curve, fy), (&m.dx_curve, &bm.dx_curve, fx)] {
                let pts: Vec<[f64; 2]> = base_curve.iter().flatten().map(|p| [p[0], p[1] * f]).collect();
                assert_eq!(curve.clone().unwrap_or_default(), pts, "{id} {compound:?}");
            }
            // Everything else in the force model is the config's
            assert_eq!((m.fz0, m.ls_exp_y, m.p_ky2), (bm.fz0, bm.ls_exp_y, bm.p_ky2));
            let (r, br) = (t.rear_override.as_ref().and_then(|r| r.model_data.as_ref()), b.rear_override.as_ref().and_then(|r| r.model_data.as_ref()));
            if let (Some(r), Some(br)) = (r, br) {
                assert_eq!((r.dy0, r.dx0), (br.dy0.map(|d| d * fy), br.dx0.map(|d| d * fx)), "{id} {compound:?} rear");
                scaled_rear += usize::from(br.dy0.is_some() && !wet);
            }
        }
        assert!(scaled_rear > 0, "the AMG's rear overrides have their own Dy0");

        // V3 keeps the config the TS sim has, as a car with an id not listed
        assert_eq!(spawned_config(SimWorld::on_flat_ground_v3(), id), spawned_config(SimWorld::on_flat_ground_v3(), "unlisted"), "{id} on V3");
    }
    // Any other car keeps its config
    let (unlisted, ffb) = spawned_config(SimWorld::on_flat_ground(), "unlisted");
    assert_eq!((unlisted.brakes.max_torque_nm, unlisted.tyre_compounds.clone(), ffb), (base.brakes.max_torque_nm, base.tyre_compounds, FFB_REFERENCE_NM));
    for id in ["amg-gt3", "oreca-07", "ferrari-488"] {
        assert_eq!((grip_scale(id), brake_torque_nm(id)), (None, None));
        assert_eq!(spawned_config(SimWorld::on_flat_ground(), id), (unlisted.clone(), ffb), "{id}");
    }
}
