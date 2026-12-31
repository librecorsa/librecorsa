//! Which V4 parts each car runs (`SimWorld::v4_coverage`), pinned at today's list, so a car that starts or stops
//! falling back to a V3 part shows up here rather than silently.
//!
//! The LC26 runs every part but the heave inerters its rules ban; the AMG GT3 has no heave spring to carry one. The fleet the
//! generator exported (`$LC_SIM_ORACLE_DIR/fleet`, else `target/lc-sim-oracle/fleet`, as `v4_fleet_drivability`
//! reads it) is held to [`FLEET`]; without the export that part skips, unless `LC_SIM_REQUIRE_FLEET` is set, which
//! fails it instead.
//!
//! A row reads `T` tyre, `A` 4D aero map, `W` wishbones, `D` implicit driveline, `H` heave inerters: `1` runs the
//! V4 part, `0` falls back (front then rear where there are two).

use std::path::PathBuf;

use lc_ai::SimWorld;
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
use lc_sim::v4::coverage::V4Coverage;

const CODE: u32 = 90;

/// Today's list: `(car, row)`. No car falls back on the tyre. The 4D aero map gives way to the car's own ride-height
/// map on four; the front wishbone to a strut on three; the implicit driveline to four-wheel drive on one; and only
/// the cars with a working heave spring whose rules don't ban inerters (three) carry them.
const FLEET: [(&str, &str); 36] = [
    ("amg-gt3", "T11 A1 W11 D1 H00"),
    ("aston-vantage-gte", "T11 A1 W11 D1 H00"),
    ("audi-r8-hit", "T11 A0 W11 D1 H11"),
    ("bmw-m1-procar", "T11 A1 W11 D1 H00"),
    ("bmw-m6-gt3", "T11 A1 W11 D1 H00"),
    ("cat04", "T11 A1 W11 D1 H00"),
    ("chaparral-2d", "T11 A1 W11 D1 H00"),
    ("chaparral-2d-67", "T11 A1 W11 D1 H00"),
    ("copa-montana", "T11 A1 W11 D1 H00"),
    ("euronascar", "T11 A1 W11 D1 H00"),
    ("f1-2007", "T11 A1 W11 D1 H11"),
    ("f12026-car", "T11 A0 W11 D1 H00"),
    ("ferrari-488-gte", "T11 A1 W11 D1 H00"),
    ("fr35-2014", "T11 A1 W11 D1 H00"),
    ("ka100", "T11 A1 W11 D1 H00"),
    // Not calibrated yet, so hidden from the game: it runs its config as given
    ("lamborghini-diablo-se30-jota", "T11 A1 W11 D1 H00"),
    ("lc-gt3", "T11 A1 W11 D1 H00"),
    ("lc-lmdh", "T11 A1 W11 D1 H00"),
    ("lc25", "T11 A0 W11 D1 H00"),
    ("lc26", "T11 A1 W11 D1 H00"),
    ("legends-car", "T11 A1 W11 D1 H00"),
    ("liana", "T11 A1 W01 D1 H00"),
    ("ligier-jsp4", "T11 A1 W11 D1 H00"),
    ("mclaren-mp4-13", "T11 A1 W11 D1 H00"),
    ("mtr-496r", "T11 A1 W11 D1 H11"),
    ("mx5-cup", "T11 A1 W11 D1 H00"),
    ("mx5-gt4", "T11 A1 W11 D1 H00"),
    ("nissan-gtr-gt1", "T11 A1 W11 D1 H00"),
    ("nissan-r32-jtcc", "T11 A1 W11 D0 H00"),
    ("nissan-r33-jgtc", "T11 A0 W11 D1 H00"),
    ("oreca-07", "T11 A1 W11 D1 H00"),
    ("porsche-911-rsr", "T11 A1 W11 D1 H00"),
    ("porsche-934-rsr", "T11 A1 W01 D1 H00"),
    ("vanwall-680", "T11 A1 W11 D1 H00"),
    ("vw-scirocco-gtx", "T11 A1 W01 D1 H00"),
    ("zonda-c12r", "T11 A1 W11 D1 H00"),
];

fn row(c: &V4Coverage) -> String {
    let b = |x: bool| if x { '1' } else { '0' };
    format!(
        "T{}{} A{} W{}{} D{} H{}{}",
        b(c.tyre[0]),
        b(c.tyre[1]),
        b(c.aero_map_4d),
        b(c.wishbone[0]),
        b(c.wishbone[1]),
        b(c.driveline_cn),
        b(c.heave_inerter[0]),
        b(c.heave_inerter[1])
    )
}

#[test]
fn the_built_in_cars_run_todays_v4_parts() {
    let expect = [
        (VEHICLE_CODE_LC26, "lc26", "T11 A1 W11 D1 H00", r#"{"v4":true,"tyre":[true,true],"aeroMap4d":true,"wishbone":[true,true],"drivelineCn":true,"heaveInerter":[false,false],"pitLimiter":true,"inPit":true,"calibration":{"aeroKit":null,"bodyBoxM":null,"brakeDiscMaterial":null,"brakeDiscStartTempC":300.0,"brakeFrontShare":null,"brakeTorqueNm":null,"calibrated":true,"crankTorqueData":false,"cureCompounds":["F1Hard","F1Medium","F1Soft"],"diffShare":null,"dirtyAir":{"decayM":14.426950408889635,"loss10m":0.2},"discGeometry":null,"dragScale":null,"engineSizeL":1.6,"fuelFlow":"19.97 MJ/kg at the crank, idle 0.0007 kg/s","fuelTankAheadM":null,"identified":true,"inertersBanned":true,"lateral":null,"liftScale":null,"loadCurve":null,"longitudinal":null,"massFigures":{"balance":"sprung","inertia":"body"},"massKg":null,"physicsModel":"lc26","powerScale":null,"rearHardpoints":null,"relaxationLengthY":null,"rideOffsetM":null,"rotatingInertia":null,"staticToeDeg":null,"tsParity":false,"tyreConstruction":"f1Slick","tyreDxCurve":false,"tyreMassKg":null,"tyreSize":null,"underside":true,"unsprungMassKg":null,"upshiftClutchNm":null,"upshiftClutchS":null,"upshiftRampS":null,"upshiftRpm":null,"wheelbaseM":null,"wholeCarInertiaKgM2":null}}"#),
        (VEHICLE_CODE_AMG_GT3, "amg-gt3", "T11 A1 W11 D1 H00", r#"{"v4":true,"tyre":[true,true],"aeroMap4d":true,"wishbone":[true,true],"drivelineCn":true,"heaveInerter":[false,false],"pitLimiter":true,"inPit":true,"calibration":{"aeroKit":null,"aeroYawGain":-0.1,"bodyBoxM":null,"brakeDiscMaterial":null,"brakeFrontShare":null,"brakeTorqueNm":null,"calibrated":true,"crankTorqueData":false,"cureCompounds":["Gt3Medium"],"diffCoastPreload":[0.45,98.0],"diffShare":[0.5,1.0],"dirtyAir":null,"discGeometry":null,"dragScale":1.07,"engineSizeL":6.2,"frontHardpoints":[[0.44,0.0796,0.1484],[0.44,-0.0082,-0.1936],[0.487,-0.1667,0.1944],[0.487,-0.1899,-0.1756],[0.088,0.142,-0.0626],[0.052,-0.136,-0.0086],[0.447,-0.156,0.1243],[0.097,-0.112,0.1151]],"fuelFlow":"0.028 kg/s x throttle","fuelTankAheadM":null,"gearRatios":{"finalDrive":3.1,"ratios":[3.0,2.125,1.667,1.381,1.208,1.083]},"gtCamberGrip":[1.65,-14.0],"gtTyre":1.1,"identified":true,"inertersBanned":false,"lateral":null,"liftScale":null,"loadCurve":null,"longitudinal":null,"massFigures":{"balance":"sprung","inertia":"body"},"massKg":1470.0,"physicsModel":"amg-gt3","powerScale":null,"rearHardpoints":null,"relaxationLengthY":null,"rideOffsetM":null,"rotatingInertia":null,"slickPeaks":[[6.12,1.05],[6.06,1.05]],"staticToeDeg":null,"steerComplianceDegPerKN":0.22,"tsParity":false,"tyreConstruction":"radialSlick","tyreDxCurve":false,"tyreMassKg":null,"tyreSize":null,"underside":true,"unsprungMassKg":null,"upshiftClutchNm":null,"upshiftClutchS":null,"upshiftRampS":null,"upshiftRpm":null,"wheelbaseM":null,"wholeCarInertiaKgM2":null}}"#),
    ];
    for (code, name, want, json) in expect {
        let mut w = SimWorld::on_flat_ground();
        w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        let c = w.v4_coverage(0).unwrap();
        println!("{name}: {}", row(&c));
        assert_eq!(row(&c), want, "{name}");
        assert!(!c.full(), "{name}");
        assert_eq!(w.v4_coverage_json(0).unwrap(), json, "{name}");
    }
}

#[test]
fn a_v3_car_and_an_empty_place_report_as_such() {
    let mut w = SimWorld::on_flat_ground_v3();
    w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert_eq!(w.v4_coverage(0), Some(V4Coverage::default()));
    assert_eq!(w.v4_coverage(1), None);
    assert!(w.v4_coverage_json(1).is_err());
    assert!(w.v4_coverage_json(99).is_err());
}

fn fleet() -> Option<Vec<(String, String)>> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into)
        .join("fleet");
    if !dir.is_dir() {
        assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", dir.display());
        println!("SKIP  fleet: not exported here");
        return None;
    }
    let mut cars: Vec<(String, String)> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .map(|p| (p.file_stem().unwrap().to_string_lossy().into_owned(), std::fs::read_to_string(&p).unwrap()))
        .collect();
    cars.sort();
    Some(cars)
}

#[test]
fn the_fleet_runs_todays_v4_parts() {
    let Some(cars) = fleet() else { return };
    let mut got = Vec::new();
    for (id, json) in &cars {
        let mut w = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
        // Under its id, as the game's envelope registers it: every fleet car is known by its physics model
        w.register_car_config_json(CODE, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).unwrap_or_else(|e| panic!("{id}: {e}"));
        w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap_or_else(|e| panic!("{id}: {e}"));
        let k = w.v4_calibration(0).unwrap();
        assert_eq!(k.physics_model.as_deref(), Some(id.as_str()), "{id}");
        println!("    {id}: calibration {}", k.to_json());
        let r = row(&w.v4_coverage(0).unwrap());
        println!("    (\"{id}\", \"{r}\"),");
        got.push((id.clone(), r));
    }
    let want: Vec<(String, String)> = FLEET.iter().map(|(a, b)| ((*a).to_string(), (*b).to_string())).collect();
    assert_eq!(got, want, "the fleet's V4 coverage moved from today's list");
}
