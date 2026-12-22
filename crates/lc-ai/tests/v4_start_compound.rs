//! The dry tyre each car starts on when V4 drives it and the page has told it none, as an AI car: the one the player's
//! car starts on (`v4StartCompoundSlot`, F12026CarConfig.ts). The page's `v4-start-compound-test.ts` reads
//! [`START`] and holds it to its own for every car. V3 keeps the soft, as the TS sim.
//!
//! The fleet the generator exported (`$LC_SIM_ORACLE_DIR/fleet`, else `target/lc-sim-oracle/fleet`); without it the test
//! skips, unless `LC_SIM_REQUIRE_FLEET` is set, which fails it instead.

use lc_ai::SimWorld;
use lc_sim::PhysicsModel;
use lc_sim::config::PhysicsTyreCompound::{self, F1Medium, F1Soft, F1SuperSoft, Gt3Hard, Gt3Medium, Gt3Soft, KartSlick, ProtoHard, ProtoMedium, ProtoSoft, RoadStreet};

const CODE: u32 = 90;

/// `(car, slot, compound)`
const START: [(&str, &str, PhysicsTyreCompound); 36] = [
    ("amg-gt3", "medium", Gt3Medium),
    ("aston-vantage-gte", "medium", Gt3Medium),
    ("audi-r8-hit", "medium", ProtoMedium),
    ("bmw-m1-procar", "soft", Gt3Medium),
    ("bmw-m6-gt3", "soft", Gt3Hard),
    ("cat04", "soft", ProtoSoft),
    ("chaparral-2d-67", "soft", Gt3Medium),
    ("chaparral-2d", "soft", Gt3Medium),
    ("copa-montana", "soft", Gt3Hard),
    ("euronascar", "soft", Gt3Hard),
    ("f1-2007", "supersoft", F1SuperSoft),
    ("f12026-car", "soft", F1Soft),
    ("ferrari-488-gte", "soft", Gt3Hard),
    ("fr35-2014", "soft", F1Medium),
    ("ka100", "soft", KartSlick),
    ("lamborghini-diablo-se30-jota", "soft", RoadStreet),
    ("lc-gt3", "medium", Gt3Medium),
    ("lc-lmdh", "medium", ProtoMedium),
    ("lc25", "soft", F1Soft),
    ("lc26", "soft", F1Soft),
    ("legends-car", "soft", Gt3Hard),
    ("liana", "soft", RoadStreet),
    ("ligier-jsp4", "soft", ProtoHard),
    ("mclaren-mp4-13", "soft", F1Soft),
    ("mtr-496r", "medium", ProtoMedium),
    ("mx5-cup", "soft", Gt3Hard),
    ("mx5-gt4", "soft", Gt3Hard),
    ("nissan-gtr-gt1", "medium", Gt3Medium),
    ("nissan-r32-jtcc", "medium", Gt3Medium),
    ("nissan-r33-jgtc", "medium", Gt3Medium),
    ("oreca-07", "soft", ProtoMedium),
    ("porsche-911-rsr", "medium", Gt3Medium),
    ("porsche-934-rsr", "soft", Gt3Soft),
    ("vanwall-680", "soft", ProtoMedium),
    ("vw-scirocco-gtx", "soft", RoadStreet),
    ("zonda-c12r", "soft", ProtoSoft),
];

#[test]
fn an_ai_car_starts_on_the_players_compound() {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into)
        .join("fleet");
    if !dir.is_dir() {
        assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", dir.display());
        println!("SKIP  fleet: not exported here");
        return;
    }
    let mut wrong = Vec::new();
    for (id, slot, want) in START {
        let json = std::fs::read_to_string(dir.join(format!("{id}.json"))).unwrap_or_else(|e| panic!("{id}: {e}"));
        let on = |model: PhysicsModel| {
            let mut w = SimWorld::on_flat_ground().with_physics_model(model);
            w.register_car_config_json(CODE, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).unwrap_or_else(|e| panic!("{id}: {e}"));
            w.spawn_car(1, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap_or_else(|e| panic!("{id}: {e}"));
            let v = &w.cars()[0].vehicle;
            (v.compound, v.config.compound_slots.soft, v.config.v4_start_slot())
        };
        let (got, soft, start) = on(PhysicsModel::V4);
        if got != want || format!("{start:?}").to_lowercase() != slot {
            wrong.push(format!("{id}: {got:?} ({start:?}), not {want:?} ({slot})"));
        }
        assert_eq!(on(PhysicsModel::V3).0, soft, "{id} on V3");
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// A stop's compound still wins over the start's, and stays the place's.
#[test]
fn a_told_compound_wins() {
    let mut w = SimWorld::on_flat_ground();
    w.spawn_car(1, lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert_eq!(w.cars()[0].vehicle.compound, Gt3Medium);
    w.set_tyres_json(1, r#"{"compound": "soft"}"#).unwrap();
    assert_eq!(w.cars()[0].vehicle.compound, Gt3Soft);
    w.spawn_car(1, lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert_eq!(w.cars()[0].vehicle.compound, Gt3Soft);
}
