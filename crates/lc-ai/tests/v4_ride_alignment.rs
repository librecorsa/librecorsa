//! Every ported car stands on V4 at the camber, the toe and the roll centre its own data's suspension has at the static
//! ride height (`lc_ai::v4_calibration`, **Ride height**), out of its links there, whichever way its camber arrives: from
//! its config, as an AI car's, or from the page, as the player's (`set_tyres_json`). The garage's changes stay on top,
//! nothing is added twice, the links close over the whole travel at any lock, and V3 stands where it did.
//!
//! [`AT_RIDE`] is each car's own geometry: `suspensions.ini`'s links solved as a rigid upright at the hub height the
//! springs hold it at, with the tie rod at its set length and the axle at `STATIC_CAMBER` where the links are drawn. The
//! cars are the fleet the generator exported (`$LC_SIM_ORACLE_DIR/fleet`, else `target/lc-sim-oracle/fleet`); without it
//! the fleet's part skips, unless `LC_SIM_REQUIRE_FLEET` is set. A car a document aligns at rest ([`FROM_A_DOCUMENT`])
//! stands at the document's camber and toe instead, on links that are still its data's.

use std::path::PathBuf;

use lc_ai::v4_calibration::{AppliedCalibration, camber_trim_deg, front_hardpoints, rear_hardpoints, ride_offset_m, static_toe_deg};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26, builtin_car};
use lc_sim::suspension_kinematics::create_axle_kinematics_state;
use lc_sim::v4::suspension_v4::WishboneAxleV4;
use lc_sim::vehicle::VehicleInputs;

const CODE: u32 = 60;
/// How near a wheel has to stand to its own geometry (°), what [`APART`] gives allowed for.
const NEAR_DEG: f64 = 0.05;

/// The same for a roll centre (mm).
const NEAR_MM: f64 = 2.0;

/// An axle pair's figures, front and rear.
type Ends = [f64; 2];

/// Car, then at the ride height, front and rear: camber and toe (°; + top out, + in), and the roll centre over the road
/// (mm; half the track times how far the contact patch moves out per unit of bump).
const AT_RIDE: [(&str, Ends, Ends, Ends); 28] = [
    ("aston-vantage-gte", [-2.77, -1.44], [0.09, 0.04], [67.0, 106.0]),
    ("audi-r8-hit", [-3.07, -2.38], [-0.03, 0.08], [126.0, 72.0]),
    ("bmw-m1-procar", [-1.61, 0.25], [-0.07, 0.10], [48.0, 142.0]),
    ("bmw-m6-gt3", [-3.49, -3.15], [-0.05, 0.03], [18.0, 128.0]),
    ("cat04", [-1.72, -1.39], [-0.03, 0.08], [93.0, 56.0]),
    ("chaparral-2d", [-1.40, -1.11], [-0.11, 0.10], [51.0, 62.0]),
    ("chaparral-2d-67", [-1.38, -1.27], [-0.10, 0.22], [52.0, 40.0]),
    ("copa-montana", [-2.99, -2.63], [-0.20, -0.01], [18.0, 90.0]),
    ("euronascar", [-2.19, 0.0], [-0.09, 0.0], [120.0, 260.0]),
    ("f1-2007", [-3.13, -1.87], [-0.36, 0.25], [29.0, 75.0]),
    ("ferrari-488-gte", [-3.57, -3.08], [-0.08, 0.09], [55.0, 38.0]),
    ("fr35-2014", [-3.59, -2.52], [-0.20, 0.05], [-4.3, 38.4]),
    ("legends-car", [-2.22, 0.0], [-0.73, 0.0], [-41.5, 222.5]),
    // The rear's toe is Suzuki's setting, not the data's −0.05
    ("liana", [-0.42, 0.39], [-0.04, 0.125], [72.0, 61.0]),
    ("ligier-jsp4", [-3.06, -2.09], [-0.15, 0.17], [20.0, 77.0]),
    ("mclaren-mp4-13", [-3.29, -1.10], [-0.10, 0.07], [7.8, -40.8]),
    ("mtr-496r", [-2.14, -2.07], [-0.01, 0.26], [48.0, 106.0]),
    ("mx5-cup", [-3.07, -4.01], [-0.20, -0.05], [59.1, 90.7]),
    ("mx5-gt4", [-2.50, -2.05], [-0.01, 0.05], [122.0, 184.0]),
    ("nissan-gtr-gt1", [-2.35, -2.75], [-0.08, -0.21], [-24.0, -46.0]),
    ("nissan-r32-jtcc", [-2.87, -1.79], [-0.21, -0.08], [105.0, 200.0]),
    ("nissan-r33-jgtc", [-3.70, -3.13], [0.22, 0.18], [33.0, -76.0]),
    ("oreca-07", [-3.01, -2.28], [-0.03, 0.15], [12.0, 73.0]),
    ("porsche-911-rsr", [-3.58, -3.09], [-0.08, 0.09], [54.0, 38.0]),
    // The front's roll centre on the car's 1481 mm track (track_widths_m), 97.0 on its data's 1430
    ("porsche-934-rsr", [-1.43, -2.67], [-0.15, 0.00], [100.5, 0.0]),
    ("vanwall-680", [-3.01, -2.33], [-0.09, 0.01], [47.0, 25.0]),
    // The rear on its droop stop; the front's toe is Volkswagen's setting, not the data's −0.69
    ("vw-scirocco-gtx", [0.28, -1.57], [-0.125, 0.09], [189.0, 35.0]),
    ("zonda-c12r", [-1.08, -1.21], [-0.39, 0.23], [6.0, 122.0]),
];

/// Cars a document aligns at rest, in place of their data's upright: camber and toe (°; + top out, + in), front and
/// rear, held as near as any car's own. Their roll centres and links stay their data's ([`AT_RIDE`]).
const FROM_A_DOCUMENT: [(&str, Ends, Ends); 1] = [
    // Flis Performance, "ND2 Mazda MX-5 Cup User Guide" (15 January 2026), section 14, recommended settings: camber −2.8
    // front, −3.0 rear ("a very good starting point"); toe 1.5 mm out a front wheel and 1 mm in a rear one. The guide
    // gives no diameter for the millimetres: read at the tyre's 610 mm [guess]; at the 17 in rim they would be −0.199
    // and +0.133, 0.06 and 0.04 more a wheel
    ("mx5-cup", [-2.8, -3.0], [-0.141, 0.094]),
];

/// An axle V4 holds more than [`NEAR_DEG`] or [`NEAR_MM`] from its data's own upright, by how much (camber and toe, °;
/// roll centre, mm) and why. The first two causes' figures are that upright's own, solved with the toe or the camber left
/// out and added after, as V4 does.
const APART: [(&str, usize, [f64; 3], &str); 14] = [
    ("copa-montana", 0, [-0.055, 0.0, 0.0], ROD),
    ("f1-2007", 1, [0.053, 0.0, 0.0], ROD),
    ("legends-car", 0, [-0.050, 0.0, 0.0], ROD),
    ("ligier-jsp4", 1, [-0.081, 0.0, 0.0], ROD),
    ("mtr-496r", 1, [-0.076, 0.0, 0.0], ROD),
    ("oreca-07", 1, [0.102, 0.0, 0.0], ROD),
    ("ferrari-488-gte", 0, [0.0, 0.047, 0.0], LEAN),
    ("ferrari-488-gte", 1, [0.0, -0.050, 0.0], LEAN),
    ("porsche-911-rsr", 0, [0.0, 0.048, 0.0], LEAN),
    ("porsche-911-rsr", 1, [0.0, -0.050, 0.0], LEAN),
    ("chaparral-2d", 0, [0.0, 0.0, 10.0], NO_BUMP_STEER),
    ("chaparral-2d-67", 0, [0.0, 0.0, 11.0], NO_BUMP_STEER),
    // The rod so decides its toe: the static toe alone at rest
    ("zonda-c12r", 0, [-0.07, 0.16, 30.0], NO_BUMP_STEER),
    ("vw-scirocco-gtx", 0, [0.07, 0.0, 5.5], "the data's strut runs through a point beside the lower ball joint, the config's through the joint"),
];
const ROD: &str = "the data lengthens the tie rod for its toe, which moves the camber about the leaning kingpin; V4 adds the toe outside the links";
const LEAN: &str = "the upright leans fore and aft on its way up and turns a cambered wheel; V4 adds the camber outside the links";
const NO_BUMP_STEER: &str = "the config moves the data's tie rod to where bump doesn't steer the wheel";

/// The cars drawn at the ride height already, and the kart, whose axles don't travel.
const AS_THEY_ARE: [&str; 9] = ["amg-gt3", "bmw-m4-gt3", "lc-gt3", "lc-lmdh", "lc25", "lc26", "f12026-car", "ka100", "unlisted"];

/// The cars whose registration carries their toe (their profiles' `staticToeDeg`).
const REGISTERED_TOE: [(&str, [f64; 2]); 6] = [
    ("audi-r8-hit", [-0.04, 0.06]),
    ("oreca-07", [0.0, 0.2]),
    ("vanwall-680", [-0.08, 0.0]),
    ("mclaren-mp4-13", [-0.07, 0.1]),
    ("fr35-2014", [-0.21, 0.05]),
    ("legends-car", [-0.4, 0.0]),
];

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

/// A car at rest, front and rear (°; + top out, + in).
struct Standing {
    camber: [f64; 2],
    toe: [f64; 2],
    /// What its links give of each.
    link_camber: [f64; 2],
    link_toe: [f64; 2],
    /// Its roll centre over the road (mm).
    roll_centre: [f64; 2],
}

/// Holds the car still on its brakes for 2 s, then each axle's mean over its two wheels.
fn standing(w: &mut SimWorld) -> Standing {
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    inputs[0].brake = 1.0;
    for _ in 0..1000 {
        w.step_500hz(&inputs);
    }
    let v = &w.cars()[0].vehicle;
    let mean = |axle: usize, f: &dyn Fn(usize, f64) -> f64| 0.5 * (f(2 * axle, 1.0) + f(2 * axle + 1, -1.0)).to_degrees();
    let camber = [0, 1].map(|a| mean(a, &|i, side| side * v.wheels[i].camber_left_rad));
    let toe = [0, 1].map(|a| mean(a, &|i, side| -side * (v.wheels[i].steer_rad - v.wheels[i].rear_toe_compliance_rad)));
    let kin = [&v.front_kin, &v.rear_kin];
    let link_camber = kin.map(|k| 0.5 * (k.left.upright_camber_rad + k.right.upright_camber_rad).to_degrees());
    let link_toe = kin.map(|k| 0.5 * (k.right.wheel_steer_rad - k.left.wheel_steer_rad).to_degrees());
    let ch = &v.config.chassis;
    let slope = kin.map(|k| 0.5 * (k.left.contact_inboard_per_bump + k.right.contact_inboard_per_bump));
    let roll_centre = [-500.0 * ch.track_width_front * slope[0], -500.0 * ch.track_width_rear * slope[1]];
    Standing { camber, toe, link_camber, link_toe, roll_centre }
}

fn off(a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - b[0]).abs().max((a[1] - b[1]).abs())
}

#[test]
fn every_ported_car_stands_on_its_own_geometry_at_the_ride_height() {
    let mut fails = Vec::new();
    let mut seen = 0;
    for (id, data_camber, data_toe, roll_centre) in AT_RIDE {
        let (camber, toe) = FROM_A_DOCUMENT.iter().find(|c| c.0 == id).map_or((data_camber, data_toe), |c| (c.1, c.2));
        let trim = camber_trim_deg(id).unwrap_or_default();
        let Some(config) = fleet_config(id) else { continue };
        seen += 1;
        let garage = REGISTERED_TOE.iter().find(|c| c.0 == id).map_or(String::new(), |(_, [f, r])| format!(r#", "garage": {{"static_toe_deg": [{f}, {r}]}}"#));
        // An AI car's: the config's camber
        let mut ai = world(true, id, &config, "");
        ai.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        let own_camber = config_camber(&ai);
        // The player's: the page sends the config's camber as a figure of its own, before the car is out and again after
        let mut player = world(true, id, &config, &garage);
        player.set_tyres_json(0, &camber_json(own_camber)).unwrap();
        player.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        player.set_tyres_json(0, &camber_json(own_camber)).unwrap();
        let (at_ai, at_player) = (standing(&mut ai), standing(&mut player));
        println!("{id:18} camber {:+.3} {:+.3} (own {:+.2} {:+.2}), toe {:+.3} {:+.3} (own {:+.2} {:+.2}), roll centre {:.1} {:.1} mm (own {:.0} {:.0})", at_ai.camber[0], at_ai.camber[1], camber[0], camber[1], at_ai.toe[0], at_ai.toe[1], toe[0], toe[1], at_ai.roll_centre[0], at_ai.roll_centre[1], roll_centre[0], roll_centre[1]);
        let static_toe = [ai.cars()[0].vehicle.static_toe_rad.front, ai.cars()[0].vehicle.static_toe_rad.rear].map(f64::to_degrees);
        for (path, at) in [("config", &at_ai), ("page", &at_player)] {
            for (axle, end) in ["front", "rear"].into_iter().enumerate() {
                let (by, why) = APART.iter().find(|a| (a.0, a.1) == (id, axle)).map_or(([0.0; 3], ""), |a| (a.2, a.3));
                for (what, got, own, by, near) in [
                    ("camber", at.camber[axle], camber[axle], by[0], NEAR_DEG),
                    ("toe", at.toe[axle], toe[axle], by[1], NEAR_DEG),
                    ("roll centre", at.roll_centre[axle], roll_centre[axle], by[2], NEAR_MM),
                ] {
                    if (got - own - by).abs() > near {
                        fails.push(format!("{id} {end} ({path}): {what} {got:.3} against its own {own} and {by} ({why})"));
                    }
                }
                // Under a document's camber the links still give the data's own
                let links = at.camber[axle] - trim[axle];
                if trim[axle] != 0.0 && (links - data_camber[axle] - by[0]).abs() > NEAR_DEG {
                    fails.push(format!("{id} {end} ({path}): camber {links:.3} without the trim against its data's {}", data_camber[axle]));
                }
                // The wheel has the drawn position's setting, its trim and what the links gained since, each once
                let (c, t) = (at.camber[axle] - own_camber[axle] - trim[axle] - at.link_camber[axle], at.toe[axle] - static_toe[axle] - at.link_toe[axle]);
                if c.abs() > 0.02 || t.abs() > 0.02 {
                    fails.push(format!("{id} {end} ({path}): {c:.3}° of camber and {t:.3}° of toe from neither its setting nor its links"));
                }
            }
        }
        if off(at_ai.camber, at_player.camber) > 1e-9 || off(at_ai.toe, at_player.toe) > 1e-9 {
            fails.push(format!("{id}: the player's car stands at {:?} {:?}, an AI car at {:?} {:?}", at_player.camber, at_player.toe, at_ai.camber, at_ai.toe));
        }
        // The garage shows the data's own figure
        if config_camber(&player) != own_camber {
            fails.push(format!("{id}: the garage's camber reads {:?}, not {own_camber:?}", config_camber(&player)));
        }
    }
    if seen == 0 {
        println!("SKIP  the fleet is not exported here");
    }
    assert!(fails.is_empty(), "{} failed:\n  {}", fails.len(), fails.join("\n  "));
}

/// Two cars stand on their makers' own toe, and inside the rest of the makers' tables. Suzuki's for the Liana is both
/// wheels' on a gauge at the 185/65 R14 tyre's 596 mm: in 2.6 ± 2 mm at the rear, 0 ± 2 mm at the front (camber +0°36′ and
/// +0°10′, ± 1°). Volkswagen's for the Mk1 Scirocco, both wheels' too: −15′ +10′/−15′ at the front, +20′ ± 20′ at the rear
/// (camber +20′ ± 30′ and −1°15′ ± 35′).
#[test]
fn the_liana_and_the_scirocco_stand_on_their_makers_toe() {
    let at_rest = |id: &str| {
        let config = fleet_config(id)?;
        let mut w = world(true, id, &config, "");
        w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        Some(standing(&mut w))
    };
    let Some((liana, scirocco)) = at_rest("liana").zip(at_rest("vw-scirocco-gtx")) else { return };
    let gauge_mm = |deg: f64| 2.0 * 596.1 * lc_math::det64::sin(deg.to_radians());
    let [front, rear] = liana.toe.map(gauge_mm);
    assert!((rear - 2.6).abs() < 0.1 && front.abs() < 2.0, "the Liana's total toe is {front} and {rear} mm");
    assert!((liana.camber[1] - 0.6).abs() < 1.0 && (liana.camber[0] - 0.17).abs() < 1.0, "{:?}", liana.camber);
    let [front, rear] = scirocco.toe.map(|deg| 2.0 * 60.0 * deg);
    // (Volkswagen gives +10′ and −15′ about its −15′. The standing tyres push the steering's own give about 1′ in: the
    // links and the static toe alone are at −15.4′)
    assert!((front + 15.0).abs() < 2.0 && (rear - 20.0).abs() < 20.0, "the Scirocco's total toe is {front}′ and {rear}′");
    assert!((60.0 * scirocco.camber[0] - 20.0).abs() < 30.0 && (60.0 * scirocco.camber[1] + 75.0).abs() < 35.0, "{:?}", scirocco.camber);
}

#[test]
fn what_the_links_gain_goes_under_the_garages_camber_once() {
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
        (standing(&mut w), shown)
    };
    for (id, ..) in AT_RIDE {
        for set in [[-3.0, -2.0], [-3.6, -1.5]] {
            let (once, shown) = spawned(id, &[set]);
            let trim = camber_trim_deg(id).unwrap_or_default();
            let gained = [once.camber[0] - set[0] - trim[0], once.camber[1] - set[1] - trim[1]];
            assert!(off(gained, once.link_camber) < 0.02, "{id} on {set:?}: gained {gained:?}, its links {:?}", once.link_camber);
            assert_eq!(shown, set, "{id}");
            // Loaded again, over another figure: the last one and the links' part once
            let (again, shown) = spawned(id, &[[-1.0, -1.0], [-2.0, -2.5], set, set]);
            assert!(off(again.camber, once.camber) < 1e-3, "{id} on {set:?}: {:?} loaded again, {:?} once", again.camber, once.camber);
            assert_eq!(shown, set, "{id}");
        }
    }
}

/// From full droop to the bump stop's end and at either full lock, every car's links close at the lengths they are drawn
/// with. Three cars' stops lie past where the links' table ends (0.13 m of the lower ball joint's rise from its drawn
/// height); a wheel gets that far only under over three times its share of the car, and keeps the pose of the table's end.
#[test]
fn every_axle_closes_from_droop_to_the_bump_stops_end_at_any_lock() {
    let builtin = [VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26].map(|c| builtin_car(c).unwrap());
    let cars: Vec<(String, String)> = AT_RIDE
        .iter()
        .map(|c| c.0)
        .chain(["lc-gt3", "lc-lmdh", "lc25", "f12026-car", "ka100"])
        .filter_map(|id| Some((id.to_string(), fleet_config(id)?)))
        .chain(builtin.iter().map(|b| (b.model_id.to_string(), b.json.to_string())))
        .collect();
    let (mut fails, mut short) = (Vec::new(), Vec::new());
    for (id, config) in &cars {
        let mut w = world(true, id, config, "");
        w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        w.step_500hz(&[VehicleInputs::default(); MAX_GRID_CARS]);
        let v = &w.cars()[0].vehicle;
        let axles = &v.v4_susp.params.as_ref().unwrap().axles;
        for (axle, (hp, susp)) in [(&v.front_susp_hardpoints, &v.config.suspensions.front), (&v.rear_susp_hardpoints, &v.config.suspensions.rear)].into_iter().enumerate() {
            let who = format!("{id} {}", ["front", "rear"][axle]);
            // V4's own wishbones on every axle but a strut
            let links = axles[axle].wishbone();
            if links.is_some() == hp.is_strut {
                fails.push(format!("{who}: strut {}, on the wishbones {}", hp.is_strut, links.is_some()));
                continue;
            }
            let table = links.map_or([-0.16, 0.16].map(|z| z - v.v4_ride_offset_m[axle]), WishboneAxleV4::rise_range_m);
            let droop = -susp.droop_travel;
            let stop = susp.bump_stop.hard_stop.as_ref().map_or(susp.bump_stop.range, |h| h.range);
            if table[0] > droop {
                fails.push(format!("{who}: the table starts at {:.4}, its droop stop at {droop:.4}", table[0]));
            }
            if table[1] < stop {
                let (rate, load) = (susp.springs.wheel_rate, v.wheels[2 * axle].spring_preload * susp.springs.wheel_rate);
                let times = (load + rate * table[1]) / load;
                short.push(who.clone());
                if times < 3.0 {
                    fails.push(format!("{who}: the table ends at {:.4}, its bump stop at {stop:.4}, under {times:.1} times its load", table[1]));
                }
            }
            let end = stop.min(table[1]);
            let lock = if axle == 0 { v.max_steer_rad } else { 0.0 };
            let rack = links.map_or(0.0, |a| lock * a.rack_per_rad());
            // Nowhere does the wheel jump, and it answers the rack at every height
            let mut last: Option<[[f64; 2]; 3]> = None;
            for k in 0..=200 {
                let z = droop + (end - droop) * f64::from(k) / 200.0;
                for r in [-rack, 0.0, rack] {
                    if let Some(a) = links {
                        let pose = a.solve_corner(z, r, true, 0.33, &mut create_axle_kinematics_state().left);
                        let off_m = pose.map(|p| a.wishbone().residuals(&p, r).iter().fold(0.0, |m: f64, e| m.max(e.abs())));
                        if off_m.is_none_or(|e| e.is_nan() || e > 1e-12) {
                            fails.push(format!("{who}: links {off_m:?} m off at {z:.4}, rack {r:.4}"));
                        }
                    }
                }
                let pose = [-lock, 0.0, lock].map(|steer| {
                    let mut o = create_axle_kinematics_state();
                    axles[axle].solve_axle([z; 2], steer, 1.6, [0.33; 2], &mut o);
                    [o.left.wheel_steer_rad, o.left.upright_camber_rad].map(f64::to_degrees)
                });
                if axle == 0 && !(pose[0][0] < pose[1][0] - 0.5 * lock.to_degrees() && pose[2][0] > pose[1][0] + 0.5 * lock.to_degrees()) {
                    fails.push(format!("{who}: steers to {:.2}°, {:.2}°, {:.2}° at {z:.4}", pose[0][0], pose[1][0], pose[2][0]));
                }
                let jump = last.map_or(0.0, |l| (0..3).flat_map(|i| [0, 1].map(|j| (pose[i][j] - l[i][j]).abs())).fold(0.0, f64::max));
                if jump.is_nan() || jump > 0.25 {
                    fails.push(format!("{who}: turns {jump:.2}° in a two-hundredth of its travel at {z:.4}"));
                }
                last = Some(pose);
            }
        }
    }
    println!("{} cars; the table ends before the bump stop on {short:?}", cars.len());
    fails.truncate(40);
    assert!(fails.is_empty(), "{} failed:\n  {}", fails.len(), fails.join("\n  "));
}

/// A front corner's figures out of V4's own solve, on a tyre of 0.340 m.
struct Front {
    caster: f64,
    /// Kingpin inclination (°), scrub and trail (mm), camber and toe (°) at rest.
    at_rest: [f64; 5],
    /// The roll centre (mm), the contact patch's way forward per metre of bump (mm), and the camber (+ top out) and toe-in
    /// gained per metre of bump (°, over ± 20 mm).
    in_bump: [f64; 4],
    /// The left wheel at the rack's 16° to either side (°).
    at_16: [f64; 2],
}

fn front_of(w: &mut SimWorld) -> Front {
    w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    w.step_500hz(&[VehicleInputs::default(); MAX_GRID_CARS]);
    let v = &w.cars()[0].vehicle;
    let axle = v.v4_susp.params.as_ref().unwrap().axles[0].wishbone().unwrap();
    let at = |z: f64, steer_deg: f64| {
        let mut o = create_axle_kinematics_state().left;
        axle.solve_corner(z, steer_deg.to_radians() * axle.rack_per_rad(), true, 0.34, &mut o).unwrap();
        o
    };
    let (rest, up, down) = (at(0.0, 0.0), at(0.02, 0.0), at(-0.02, 0.0));
    let per_m = |f: &dyn Fn(&lc_sim::suspension_kinematics::CornerKinematicsState) -> f64| (f(&up) - f(&down)).to_degrees() / 0.04;
    Front {
        caster: rest.caster_rad.to_degrees(),
        at_rest: [rest.kpi_rad.to_degrees(), 1e3 * rest.kingpin_scrub_m, 1e3 * rest.kingpin_trail_m, rest.upright_camber_rad.to_degrees(), rest.wheel_steer_rad.to_degrees()],
        in_bump: [
            -500.0 * v.config.chassis.track_width_front * rest.contact_inboard_per_bump,
            1e3 * rest.contact_forward_per_bump,
            per_m(&|k| k.upright_camber_rad),
            per_m(&|k| -k.wheel_steer_rad),
        ],
        at_16: [16.0, -16.0].map(|deg| at(0.0, deg).wheel_steer_rad.to_degrees()),
    }
}

/// The AMG's front steering axis leans back 11.0° on V4, not its config's 5.3° (`lc_ai::v4_calibration`, **Front caster**),
/// and so do those of the two cars on its suspension; the rest of their fronts is the config's. No other car's moves, and
/// V3's keep the config's points.
#[test]
fn the_amg_and_its_like_have_their_road_cars_caster_and_the_rest_of_their_front() {
    let amg = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
    for (id, ..) in AT_RIDE {
        assert_eq!(front_hardpoints(id), None, "{id}");
    }
    for (id, config) in [("amg-gt3", Some(amg.to_string())), ("bmw-m4-gt3", Some(amg.to_string())), ("lc-gt3", fleet_config("lc-gt3"))] {
        let Some(config) = config else {
            println!("SKIP  {id}'s own config: the fleet is not exported here");
            continue;
        };
        let (own, v4) = (front_of(&mut world(true, "unlisted", &config, "")), front_of(&mut world(true, id, &config, "")));
        println!("{id}: caster {:.2} -> {:.2}, at rest {:.2?} -> {:.2?}, in bump {:.2?} -> {:.2?}, at 16 {:.2?} -> {:.2?}", own.caster, v4.caster, own.at_rest, v4.at_rest, own.in_bump, v4.in_bump, own.at_16, v4.at_16);
        assert!((own.caster - 5.34).abs() < 0.01 && (v4.caster - 11.0).abs() < 0.05, "{id}: {}° for {}°", v4.caster, own.caster);
        for (what, own, v4, near) in [
            ("kingpin inclination, scrub, trail, camber, toe", &own.at_rest[..], &v4.at_rest[..], 0.1),
            ("roll centre, anti-dive, camber gain, bump steer", &own.in_bump[..], &v4.in_bump[..], 0.2),
            ("steer at 16°", &own.at_16[..], &v4.at_16[..], 0.03),
        ] {
            assert!(own.iter().zip(v4).all(|(a, b)| (a - b).abs() < near), "{id}: {what} {v4:?} for {own:?}");
        }
        let points = |v4: bool| {
            let mut w = world(v4, id, &config, "");
            w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
            w.cars()[0].vehicle.config.suspensions.front.hardpoints.clone().unwrap()
        };
        assert_eq!(points(true), front_hardpoints(id).unwrap().to_vec(), "{id}");
        assert_eq!(points(false)[4], [0.088, 0.142, -0.014], "{id} on V3");
        // Standing on its tyres
        let mut w = world(true, id, &config, "");
        w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        let stands = standing(&mut w);
        let k = &w.cars()[0].vehicle.front_kin.left;
        println!("{id} standing: caster {:.2}, trail {:.1} mm, camber {:.3?}, toe {:.3?}", k.caster_rad.to_degrees(), 1e3 * k.kingpin_trail_m, stands.camber, stands.toe);
    }
}

#[test]
fn only_the_ported_cars_have_one_and_only_on_v4() {
    for id in AS_THEY_ARE {
        assert_eq!((ride_offset_m(id), rear_hardpoints(id), camber_trim_deg(id)), (None, None, None), "{id}");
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
        let ride = ride_offset_m(id).unwrap();
        // The static toe is the drawn position's, the table's or the registration's: the links add theirs to it
        assert!(near(toe_of(true, id, ""), static_toe_deg(id).unwrap_or_default()), "{id}");
        assert!(near(toe_of(true, id, r#", "garage": {"static_toe_deg": [-0.12, 0.2]}"#), [-0.12, 0.2]), "{id}");
        let json = AppliedCalibration::of(Some(id), PhysicsModel::V4).to_json();
        assert_eq!(json["rideOffsetM"][1].as_f64(), Some(ride[1]), "{id}");
        assert_eq!(json["rearHardpoints"].is_null(), id != "vw-scirocco-gtx", "{id}");
        let json = AppliedCalibration::of(Some(id), PhysicsModel::V3).to_json();
        assert!(json["rideOffsetM"].is_null() && json["rearHardpoints"].is_null() && json["camberTrimDeg"].is_null(), "{id}");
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
}
