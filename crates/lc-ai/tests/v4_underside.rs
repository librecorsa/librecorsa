//! Which cars meet the road with the ends of their underside, and where ([`lc_ai::v4_underside`]).

use lc_ai::SimWorld;
use lc_ai::v4_calibration::AppliedCalibration;
use lc_ai::v4_underside::underside;
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, builtin_car};
use lc_sim::vehicle::body_ground::FRONT_WING;

const WITH: [&str; 19] = [
    "amg-gt3", "aston-vantage-gte", "audi-r8-hit", "bmw-m1-procar", "bmw-m4-gt3", "bmw-m6-gt3", "copa-montana", "f1-2007", "fr35-2014",
    "lamborghini-diablo-se30-jota", "lc-gt3", "lc25", "lc26", "legends-car", "ligier-jsp4", "mclaren-mp4-13", "mtr-496r", "mx5-cup", "nissan-gtr-gt1",
];
/// Cars whose own model gives no sure heights, or whose heights no real figure bears out.
const WITHOUT: [&str; 17] = [
    "cat04", "chaparral-2d", "chaparral-2d-67", "euronascar", "ferrari-488-gte", "ka100", "lc-lmdh", "liana", "mx5-gt4", "nissan-r32-jtcc",
    "nissan-r33-jgtc", "oreca-07", "porsche-911-rsr", "porsche-934-rsr", "vanwall-680", "vw-scirocco-gtx", "zonda-c12r",
];

#[test]
fn each_part_is_where_its_name_says() {
    for id in WITH {
        let u = underside(id).unwrap_or_else(|| panic!("{id}: no underside"));
        for (part, [x, y, z]) in [("nose", u.nose), ("front sill", u.sill_front), ("rear sill", u.sill_rear), ("tail", u.tail)] {
            assert!((0.0..1.1).contains(&x), "{id}: its {part} is {x} m out");
            // At most 6 mm under the floor its ride height is measured to; the highest is a front wing
            assert!((-0.006..0.09).contains(&y), "{id}: its {part} is {y} m over its floor");
            let ahead = matches!(part, "nose" | "rear sill");
            assert!(if ahead { z > 0.0 } else { z < 0.0 } && z.abs() < 1.25, "{id}: its {part} is {z} m from its axle");
        }
        let single_seater = ["f1-2007", "fr35-2014", "lc25", "lc26", "mclaren-mp4-13"].contains(&id);
        assert_eq!(u.nose_give == FRONT_WING, single_seater, "{id}");
    }
    for id in WITHOUT {
        assert_eq!(underside(id), None, "{id}");
    }
}

#[test]
fn a_car_gets_its_own_on_v4_and_the_readout_says_so() {
    let amg = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
    let of = |model: PhysicsModel, id: &str| {
        let mut w = SimWorld::on_flat_ground().with_physics_model(model);
        w.register_car_config_json(60, &format!(r#"{{"config": {amg}, "carId": "{id}"}}"#)).unwrap();
        w.spawn_car(0, 60, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        w.cars()[0].vehicle.v4_underside
    };
    for id in ["amg-gt3", "bmw-m4-gt3", "mx5-cup", "zonda-c12r"] {
        assert_eq!(of(PhysicsModel::V4, id), underside(id), "{id}");
        assert_eq!(of(PhysicsModel::V3, id), None, "{id}");
        assert_eq!(AppliedCalibration::of(Some(id), PhysicsModel::V4).to_json()["underside"], underside(id).is_some(), "{id}");
    }
    assert_ne!(underside("bmw-m4-gt3"), underside("amg-gt3"));
}
