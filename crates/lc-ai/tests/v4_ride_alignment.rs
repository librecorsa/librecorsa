//! Every ported car stands on V4 at the camber and toe its own data's suspension has at the static ride height
//! (`lc_ai::v4_calibration`, **Ride alignment**), whichever way its camber arrives: from its config, as an AI car's, or
//! from the page, as the player's (`set_tyres_json`). The garage's changes stay on top, nothing is added twice, and V3
//! stands where it did.
//!
//! [`AT_RIDE`] is each car's own geometry: `suspensions.ini`'s links solved as a rigid upright at the hub height the
//! springs hold it at, with the tie rod at its set length and the axle at `STATIC_CAMBER` where the links are drawn. The
//! cars are the fleet the generator exported (`$LC_SIM_ORACLE_DIR/fleet`, else `target/lc-sim-oracle/fleet`); without it
//! the fleet's part skips, unless `LC_SIM_REQUIRE_FLEET` is set.

use std::path::PathBuf;

use lc_ai::v4_calibration::{AppliedCalibration, ride_alignment, static_toe_deg};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, builtin_car};
use lc_sim::vehicle::VehicleInputs;

const CODE: u32 = 60;
/// How near a wheel has to stand to its own geometry (°).
const NEAR_DEG: f64 = 0.05;

/// Car, then camber and toe at the ride height, front and rear (°; + top out, + in).
const AT_RIDE: [(&str, [f64; 2], [f64; 2]); 23] = [
    ("aston-vantage-gte", [-2.77, -1.44], [0.09, 0.04]),
    ("audi-r8-hit", [-3.07, -2.38], [-0.03, 0.08]),
    ("bmw-m1-procar", [-1.61, 0.25], [-0.07, 0.10]),
    ("bmw-m6-gt3", [-3.49, -3.15], [-0.05, 0.03]),
    ("cat04", [-1.48, -1.30], [0.05, 0.04]),
    ("chaparral-2d", [-1.40, -1.11], [-0.11, 0.10]),
    ("chaparral-2d-67", [-1.38, -1.27], [-0.10, 0.22]),
    ("copa-montana", [-2.99, -2.63], [-0.20, -0.01]),
    ("f1-2007", [-3.13, -1.87], [-0.36, 0.25]),
    ("ferrari-488-gte", [-3.57, -3.08], [-0.08, 0.09]),
    // The rear's toe is Suzuki's setting, not the data's −0.05
    ("liana", [-0.42, 0.39], [-0.04, 0.125]),
    ("ligier-jsp4", [-3.06, -2.09], [-0.15, 0.17]),
    ("mtr-496r", [-2.14, -2.07], [-0.01, 0.26]),
    ("mx5-gt4", [-2.50, -2.03], [-0.02, 0.05]),
    ("nissan-gtr-gt1", [-2.35, -2.75], [-0.08, -0.21]),
    ("nissan-r32-jtcc", [-2.87, -1.79], [-0.21, -0.08]),
    ("nissan-r33-jgtc", [-3.70, -3.13], [0.22, 0.18]),
    ("oreca-07", [-3.01, -2.28], [-0.03, 0.15]),
    ("porsche-911-rsr", [-3.58, -3.09], [-0.08, 0.09]),
    ("porsche-934-rsr", [-1.43, -2.67], [-0.15, 0.00]),
    ("vanwall-680", [-3.01, -2.33], [-0.09, 0.01]),
    // The rear on its droop stop
    ("vw-scirocco-gtx", [0.28, -1.57], [-0.69, 0.09]),
    ("zonda-c12r", [-1.08, -1.21], [-0.39, 0.23]),
];

/// The cars whose own figures are at the ride height already, and the kart, whose axles don't travel.
const AS_THEY_ARE: [&str; 9] = ["amg-gt3", "bmw-m4-gt3", "lc-gt3", "lc-lmdh", "lc25", "lc26", "f12026-car", "ka100", "unlisted"];

/// The cars whose registration carries their toe (their profiles' `staticToeDeg`).
const REGISTERED_TOE: [(&str, [f64; 2]); 3] = [("audi-r8-hit", [-0.04, 0.06]), ("oreca-07", [0.0, 0.2]), ("vanwall-680", [-0.08, 0.0])];

fn fleet_config(id: &str) -> Option<String> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into);
    let file = dir.join("fleet").join(format!("{id}.json"));
    let json = std::fs::read_to_string(&file).ok();
    assert!(json.is_some() || std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", file.display());
    json
}

fn world(v4: bool, id: &str, config: &str, garage: &str) -> SimWorld {
    let mut w = if v4 { SimWorld::on_flat_ground() } else { SimWorld::on_flat_ground_v3() };
    w.register_car_config_json(CODE, &format!(r#"{{"config": {config}, "carId": "{id}"{garage}}}"#)).unwrap();
    w
}

fn camber_json([front, rear]: [f64; 2]) -> String {
    format!(r#"{{"camberDeg": {{"front": {front}, "rear": {rear}}}}}"#)
}

/// The config's own static camber, front and rear (°), as the garage shows it.
fn config_camber(w: &SimWorld) -> [f64; 2] {
    let s = &w.cars()[0].vehicle.config.suspensions;
    [s.front.static_camber, s.rear.static_camber]
}

/// Holds the car still on its brakes for 2 s, then each axle's camber and toe over its two wheels (°), and the camber its
/// linkage adds there.
fn standing(w: &mut SimWorld) -> ([f64; 2], [f64; 2], [f64; 2]) {
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    inputs[0].brake = 1.0;
    for _ in 0..1000 {
        w.step_500hz(&inputs);
    }
    let v = &w.cars()[0].vehicle;
    let mean = |axle: usize, f: &dyn Fn(usize, f64) -> f64| 0.5 * (f(2 * axle, 1.0) + f(2 * axle + 1, -1.0)).to_degrees();
    let camber = [0, 1].map(|a| mean(a, &|i, side| side * v.wheels[i].camber_left_rad));
    let toe = [0, 1].map(|a| mean(a, &|i, side| -side * (v.wheels[i].steer_rad - v.wheels[i].rear_toe_compliance_rad)));
    let linkage = [&v.front_kin, &v.rear_kin].map(|k| 0.5 * (k.left.upright_camber_rad + k.right.upright_camber_rad).to_degrees());
    (camber, toe, linkage)
}

fn off(a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - b[0]).abs().max((a[1] - b[1]).abs())
}

#[test]
fn every_ported_car_stands_on_its_own_geometry_at_the_ride_height() {
    let mut fails = Vec::new();
    let mut seen = 0;
    for (id, camber, toe) in AT_RIDE {
        let Some(config) = fleet_config(id) else { continue };
        seen += 1;
        let garage = REGISTERED_TOE.iter().find(|c| c.0 == id).map_or(String::new(), |(_, [f, r])| format!(r#", "garage": {{"static_toe_deg": [{f}, {r}]}}"#));
        // An AI car's: the config's camber
        let mut ai = world(true, id, &config, "");
        ai.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        let own = config_camber(&ai);
        // The player's: the page sends the config's camber as a figure of its own, before the car is out and again after
        let mut player = world(true, id, &config, &garage);
        player.set_tyres_json(0, &camber_json(own)).unwrap();
        player.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        player.set_tyres_json(0, &camber_json(own)).unwrap();
        let (at_ai, at_player) = (standing(&mut ai), standing(&mut player));
        println!("{id:18} camber {:+.3} {:+.3} (own {:+.2} {:+.2}), toe {:+.3} {:+.3} (own {:+.2} {:+.2})", at_ai.0[0], at_ai.0[1], camber[0], camber[1], at_ai.1[0], at_ai.1[1], toe[0], toe[1]);
        for (path, at) in [("config", at_ai), ("page", at_player)] {
            if off(at.0, camber) > NEAR_DEG {
                fails.push(format!("{id} ({path}): camber {:.3?} against its own {camber:?}", at.0));
            }
            if off(at.1, toe) > NEAR_DEG {
                fails.push(format!("{id} ({path}): toe {:.3?} against its own {toe:?}", at.1));
            }
            // V4's linkage starts from the ride height, so it has none of the change already
            if off(at.2, [0.0; 2]) > 0.03 {
                fails.push(format!("{id} ({path}): its linkage adds {:.3?} at rest", at.2));
            }
        }
        if off(at_ai.0, at_player.0) > 1e-9 || off(at_ai.1, at_player.1) > 1e-9 {
            fails.push(format!("{id}: the player's car stands at {at_player:?}, an AI car at {at_ai:?}"));
        }
        // The garage shows the data's own figure
        if config_camber(&player) != own {
            fails.push(format!("{id}: the garage's camber reads {:?}, not {own:?}", config_camber(&player)));
        }
    }
    if seen == 0 {
        println!("SKIP  the fleet is not exported here");
    }
    assert!(fails.is_empty(), "{} failed:\n  {}", fails.len(), fails.join("\n  "));
}

#[test]
fn the_change_goes_under_the_garages_camber_and_is_added_once() {
    let amg = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
    let spawned = |id: &str, tyres: &[[f64; 2]]| {
        let mut w = world(true, id, amg, "");
        for (i, &c) in tyres.iter().enumerate() {
            if i == 1 {
                w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
            }
            w.set_tyres_json(0, &camber_json(c)).unwrap();
        }
        if tyres.len() < 2 {
            w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        }
        let shown = config_camber(&w);
        (standing(&mut w).0, shown)
    };
    for (id, ..) in AT_RIDE {
        let ride = ride_alignment(id).unwrap_or_else(|| panic!("{id} has a change")).camber_deg;
        // The same car without an entry, on the same camber: the change is all there is between them
        for set in [[-3.0, -2.0], [-3.6, -1.5]] {
            let ((plain, _), (once, shown)) = (spawned("unlisted", &[set]), spawned(id, &[set]));
            let gained = [once[0] - plain[0], once[1] - plain[1]];
            assert!(off(gained, ride) < 0.02, "{id} on {set:?}: gained {gained:?}, its change is {ride:?}");
            assert_eq!(shown, set, "{id}");
            // Loaded again, over another figure: the last one and the change once
            let (again, shown) = spawned(id, &[[-1.0, -1.0], [-2.0, -2.5], set, set]);
            assert!(off(again, once) < 1e-3, "{id} on {set:?}: {again:?} loaded again, {once:?} once");
            assert_eq!(shown, set, "{id}");
        }
    }
}

#[test]
fn only_the_ported_cars_have_one_and_only_on_v4() {
    for id in AS_THEY_ARE {
        assert_eq!(ride_alignment(id), None, "{id}");
    }
    let near = |a: [f64; 2], b: [f64; 2]| off(a, b) < 1e-12;
    let amg = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
    let toe_of = |v4: bool, id: &str, garage: &str| {
        let mut w = world(v4, id, amg, garage);
        w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        let t = w.cars()[0].vehicle.static_toe_rad;
        [t.front, t.rear].map(f64::to_degrees)
    };
    for (id, ..) in AT_RIDE {
        let ride = ride_alignment(id).unwrap();
        let own = static_toe_deg(id).unwrap_or_default();
        assert!(near(toe_of(true, id, ""), [own[0] + ride.toe_deg[0], own[1] + ride.toe_deg[1]]), "{id}");
        // The toe a registration gives is the data's too
        assert!(near(toe_of(true, id, r#", "garage": {"static_toe_deg": [-0.12, 0.2]}"#), [ride.toe_deg[0] - 0.12, ride.toe_deg[1] + 0.2]), "{id}");
        let json = AppliedCalibration::of(Some(id), PhysicsModel::V4).to_json();
        assert_eq!(json["rideAlignment"]["camberDeg"][1].as_f64(), Some(ride.camber_deg[1]), "{id}");
        assert!(AppliedCalibration::of(Some(id), PhysicsModel::V3).to_json()["rideAlignment"].is_null(), "{id}");
        // V3: bit for bit a car without an entry
        let run = |id: &str| {
            let mut w = world(false, id, amg, "");
            w.set_tyres_json(0, &camber_json([-3.1, -2.2])).unwrap();
            w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 30.0).unwrap();
            let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
            (inputs[0].steer, inputs[0].throttle) = (0.2, 0.4);
            for _ in 0..250 {
                w.step_500hz(&inputs);
            }
            w.state_sha256_hex()
        };
        assert_eq!(run(id), run("unlisted"), "{id} on V3");
        assert_eq!(toe_of(false, id, ""), [0.0; 2], "{id} on V3");
    }
    // The Liana's rear toe is its maker's at the ride height
    assert_eq!(ride_alignment("liana").unwrap().toe_deg[1], 0.0);
}
