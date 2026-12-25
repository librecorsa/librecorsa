//! V4: where a car's mass is, by what its config's figures are of ([`lc_ai::v4_calibration::mass_figures`]). A car is
//! known by its id, so the AMG's config stands in for each here.

use lc_ai::SimWorld;
use lc_ai::v4_calibration::mass_figures;
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26, builtin_car};
use lc_sim::serde_json::{Value, json};
use lc_sim::v4::mass_v4::InertiaFigure;
use lc_sim::vehicle::VehiclePhysics;

/// The AMG's config known as `id`, its front hubs heavy and its tank at the centre of gravity, standing.
fn standing(id: &str, model: PhysicsModel) -> VehiclePhysics {
    let mut cfg: Value = lc_sim::serde_json::from_str(builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json).unwrap();
    cfg["chassis"]["unsprungMassFront"] = json!(90.0);
    cfg["chassis"]["unsprungMassRear"] = json!(30.0);
    cfg["chassis"]["fuelTank"] = json!({"y": 0.0, "z": 0.0});
    let mut w = SimWorld::on_flat_ground().with_physics_model(model);
    w.register_car_config_json(70, &json!({"config": cfg, "carId": id}).to_string()).unwrap();
    w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    w.cars()[0].vehicle.clone()
}

fn front_share(v: &VehiclePhysics) -> f64 {
    let f = |i: usize| v.wheels[i].fz;
    (f(0) + f(1)) / (f(0) + f(1) + f(2) + f(3))
}

/// A car whose data gives its whole weight's balance stands on its wheels with that balance; one whose data gives the
/// sprung mass's has its hubs on top. V3 reads every car the second way.
#[test]
fn a_car_known_by_its_whole_weight_stands_on_it() {
    // The hubs on top of the sprung mass's balance: 180 kg of 1470 in front, 60 behind
    for (id, model, want) in [
        ("porsche-934-rsr", PhysicsModel::V4, None),
        ("cat04", PhysicsModel::V4, None),
        ("amg-gt3", PhysicsModel::V4, Some(180.0)),
        ("porsche-934-rsr", PhysicsModel::V3, Some(180.0)),
    ] {
        let v = standing(id, model);
        let whole = v.config.chassis.total_mass_kg + v.fuel_mass_kg();
        let f = v.config.chassis.front_weight_fraction;
        let want = want.map_or(f, |front_hubs| ((whole - 240.0) * f + front_hubs) / whole);
        let got = front_share(&v);
        assert!((got - want).abs() < 0.002, "{id} on {model:?}: {got:.4} of its weight in front, {want:.4} due");
    }
}

/// The body's inertia without its hubs is the figure for the sprung mass's share of the car, and the hubs turn with the
/// car in yaw: the LC26's 881 kg m² is 1176 on its wheels.
#[test]
fn the_lc26_turns_with_its_hubs() {
    let mut w = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
    w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    let v = &w.cars()[0].vehicle;
    let ch = &v.config.chassis;
    let hubs = [2.0 * ch.unsprung_mass_front, 2.0 * ch.unsprung_mass_rear];
    let ahead = [ch.wheelbase * (1.0 - ch.front_weight_fraction), ch.wheelbase * ch.front_weight_fraction];
    let out = [0.5 * ch.track_width_front, 0.5 * ch.track_width_rear];
    let body = ch.inertia.yaw * (ch.total_mass_kg - hubs[0] - hubs[1]) / ch.total_mass_kg;
    let fuel = v.fuel_mass_kg() * ch.fuel_tank.as_ref().map_or(0.0, |t| t.z * t.z);
    let want = body + (0..2).map(|k| hubs[k] * (ahead[k] * ahead[k] + out[k] * out[k])).sum::<f64>() + fuel;
    assert!((want - fuel - 1176.0).abs() < 2.0, "{want}");
    assert!((v.inertia_body.y - want).abs() < 0.01, "{} kg m², {want} due", v.inertia_body.y);
}

#[test]
fn every_car_says_what_its_figures_are_of() {
    let whole = |id: &str| mass_figures(id).whole_car_balance;
    for id in ["lc26", "lc25", "f12026-car", "lc-lmdh", "amg-gt3", "lc-gt3", "a-mod"] {
        assert!(!whole(id), "{id}");
    }
    for id in [
        "aston-vantage-gte", "nissan-gtr-gt1", "audi-r8-hit", "bmw-m6-gt3", "mtr-496r", "nissan-r32-jtcc", "bmw-m1-procar", "porsche-934-rsr",
        "vw-scirocco-gtx", "liana", "chaparral-2d", "chaparral-2d-67", "ferrari-488-gte", "oreca-07", "porsche-911-rsr", "vanwall-680",
        "nissan-r33-jgtc", "mx5-gt4", "copa-montana", "ligier-jsp4", "zonda-c12r", "f1-2007", "cat04",
        "mx5-cup", "mclaren-mp4-13", "fr35-2014", "euronascar", "legends-car",
    ] {
        assert!(whole(id), "{id}");
        assert_eq!(mass_figures(id).inertia, if id == "vw-scirocco-gtx" { InertiaFigure::WholeCar } else { InertiaFigure::Body }, "{id}");
    }
    assert_eq!(mass_figures("lc-lmdh").inertia, InertiaFigure::WholeCar);
    assert_eq!(mass_figures("ka100").inertia, InertiaFigure::BodyWithHubYaw);
}

/// The four cars whose corners were a third of their weight, and the 911 RSR's tank, on V4 only.
#[test]
fn the_corners_and_the_tank_are_a_real_cars_on_v4_only() {
    for (id, hubs, tank) in [
        ("vw-scirocco-gtx", Some([36.0, 27.0]), None),
        ("liana", Some([36.0, 27.0]), None),
        ("chaparral-2d", Some([40.0, 47.0]), None),
        ("chaparral-2d-67", Some([40.0, 47.0]), None),
        ("porsche-911-rsr", None, Some(1.35)),
        ("lc-gt3", None, None),
    ] {
        for model in [PhysicsModel::V4, PhysicsModel::V3] {
            let ch = &standing(id, model).config.chassis;
            let on = |v: Option<[f64; 2]>| if model == PhysicsModel::V4 { v } else { None };
            assert_eq!([ch.unsprung_mass_front, ch.unsprung_mass_rear], on(hubs).unwrap_or([90.0, 30.0]), "{id} on {model:?}");
            assert_eq!(ch.fuel_tank.as_ref().unwrap().z, if model == PhysicsModel::V4 { tank.unwrap_or(0.0) } else { 0.0 }, "{id} on {model:?}");
        }
    }
}

/// A solid body turns no harder about one axis than about the other two together: Σ m (x² + z²) is at most
/// Σ m (y² + z²) + Σ m (x² + y²). Three cars' data has 1.8 to 2.7 times that in yaw. No body is all on its own axis
/// either: over 0.2 m of radius in roll, a third of a car's width.
#[test]
fn every_cars_body_is_a_solid_one() {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), std::path::PathBuf::from)
        .join("fleet");
    let Ok(cars) = std::fs::read_dir(&dir) else {
        assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "{} is missing", dir.display());
        println!("SKIP  fleet: not exported here");
        return;
    };
    let mut wrong = Vec::new();
    for path in cars.filter_map(Result::ok).map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "json")) {
        let id = path.file_stem().unwrap().to_string_lossy().into_owned();
        let cfg = std::fs::read_to_string(&path).unwrap();
        let mut w = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
        w.register_car_config_json(70, &format!(r#"{{"config":{cfg},"carId":"{id}"}}"#)).unwrap();
        w.spawn_car(0, 70, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        let v = &w.cars()[0].vehicle;
        // The body with its fuel: what turns with the car less the hubs'
        let ch = &v.config.chassis;
        let hubs = [2.0 * ch.unsprung_mass_front, 2.0 * ch.unsprung_mass_rear];
        let mut sideways = 0.0;
        for k in 0..2 {
            let (x, z) = (v.wheels[2 * k].hardpoint.x, v.wheels[2 * k].hardpoint.z);
            sideways += hubs[k] * (x * x + z * z);
        }
        let i = v.inertia_body;
        let yaw = i.y - sideways;
        let radius = (i.z / (v.total_mass_kg - hubs[0] - hubs[1])).sqrt();
        println!("{id}: body pitch {:.0}, yaw {yaw:.0}, roll {:.0} kg m², whole yaw {:.0}, {radius:.2} m in roll", i.x, i.z, i.y);
        if yaw > i.x + i.z || i.x > yaw + i.z || i.z > yaw + i.x || radius < 0.2 {
            wrong.push(id);
        }
    }
    assert!(wrong.is_empty(), "no solid body: {wrong:?}");
}
