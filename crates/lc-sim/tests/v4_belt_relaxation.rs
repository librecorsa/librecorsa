//! V4's belt carries the tyre's relaxation length. A brush on a flexible carcass relaxes over the tread's length plus
//! the cornering stiffness times the carcass's lateral compliance; with the belt's springs from the sidewall rule
//! alone, V4 lagged 1.6–5.5 times longer than the TS model's length at small slip (the KA100 ran wide off Spielberg's
//! kerbs where V3 held on). The belt's lateral and roll springs are now tied so that, at each corner's static load and
//! small slip, V4's tread plus belt is the TS model's length, the belt keeping at least a quarter of it, its lateral
//! mode at most 250 Hz. Off the static load, on the same springs, V4's length stays within 0.7–1.4× the TS model's
//! from half to twice the load (it grows faster with the load: at twice it is the longer, never the stiffer).
//!
//! Every brush tyre of the built-in cars and the exported fleet (`$LC_SIM_ORACLE_DIR/fleet`, else
//! `target/lc-sim-oracle/fleet`; skipped without it unless `LC_SIM_REQUIRE_FLEET` is set): the tie is there, V4's
//! length at the static load is the TS model's (or the tread plus the belt's floor, where the tread alone is most of
//! it), and the belt's lateral mode is within its bound.

use std::path::PathBuf;

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26, builtin_config};
use lc_sim::vehicle::{VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

fn fleet() -> Vec<(String, CarPhysicsConfig)> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into)
        .join("fleet");
    let Ok(rd) = std::fs::read_dir(&dir) else {
        assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", dir.display());
        println!("SKIP  fleet: not exported here");
        return Vec::new();
    };
    let mut cars: Vec<(String, CarPhysicsConfig)> = rd
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .map(|p| {
            let id = p.file_stem().unwrap().to_string_lossy().into_owned();
            let cfg = CarPhysicsConfig::from_json_str(&std::fs::read_to_string(&p).unwrap()).unwrap_or_else(|e| panic!("{id}: {e:?}"));
            (id, cfg)
        })
        .collect();
    cars.sort_by(|a, b| a.0.cmp(&b.0));
    cars
}

fn check(id: &str, cfg: &CarPhysicsConfig) {
    let mut options = VehiclePhysicsOptions::new(cfg.clone());
    options.model = PhysicsModel::V4;
    let mut c = VehiclePhysics::new(options);
    c.reset(0.0, 0.0, 0.0, 0.0, false, &FlatGroundQuery::new(0.0), None);
    for (i, corner) in [(0usize, "front"), (2, "rear")] {
        let r = c.v4_belt_relaxation(i).unwrap_or_else(|| panic!("{id} {corner}: no tie"));
        println!(
            "{id:<18} {corner:<5} data {:>3.0} mm, TS {:>3.0} mm, tread {:>3.0} mm, V4 untied {:>3.0} → {:>3.0} mm (belt ×{:.2}, lateral {:.0} → {:.0} Hz)",
            r.data_m * 1e3,
            r.ts_m * 1e3,
            r.tread_m * 1e3,
            r.v4_untied_m * 1e3,
            r.v4_m * 1e3,
            r.scale,
            r.lateral_hz[0],
            r.lateral_hz[1]
        );
        assert!(r.v4_m.is_finite() && r.scale.is_finite() && r.lateral_hz[1].is_finite(), "{id} {corner}: not finite");
        assert!(r.lateral_hz[1] <= 250.0 + 1e-9, "{id} {corner}: the belt's lateral mode at {} Hz", r.lateral_hz[1]);
        assert!(r.scale >= 0.25 - 1e-12, "{id} {corner}: the belt {}× as stiff, below its floor", r.scale);
        // Unless a bound held the springs, V4's length is the TS model's, or the tread's plus the belt's floor
        let bound = r.scale <= 0.25 + 1e-9 || r.lateral_hz[1] >= 250.0 - 1e-6;
        if !bound {
            let want = r.ts_m.max(r.tread_m + 0.25 * r.ts_m);
            assert!((r.v4_m - want).abs() <= 1e-9 * want, "{id} {corner}: V4 relaxes over {} m, the TS model over {} m", r.v4_m, r.ts_m);
        }
        // Off the static load the springs stay where the tie set them: the length against the TS model's at half and
        // twice the load
        let mut line = format!("{id:<18} {corner:<5} V4 tied / TS");
        for share in [0.5, 1.0, 2.0] {
            let a = c.v4_belt_relaxation_at(i, share).unwrap_or_else(|| panic!("{id} {corner}: no tie at {share}×"));
            assert!(a.v4_m.is_finite() && a.ts_m.is_finite(), "{id} {corner}: not finite at {share}× load");
            // V4's length grows with the load through the cornering stiffness, the TS model's through its load gain:
            // they part off the static load, but by at most two fifths
            let ratio = a.v4_m / a.ts_m;
            assert!((0.7..=1.4).contains(&ratio), "{id} {corner}: at {share}× load V4 relaxes over {ratio:.2}× the TS model's length");
            line.push_str(&format!(" | {share}×: {:>3.0} / {:>3.0} mm ({:.2}, untied {:.2})", a.v4_m * 1e3, a.ts_m * 1e3, a.v4_m / a.ts_m, a.v4_untied_m / a.ts_m));
        }
        println!("{line}");
    }
}

#[test]
fn v4s_belt_carries_the_tyres_relaxation_length() {
    for (id, code) in [("amg-gt3 (built in)", VEHICLE_CODE_AMG_GT3), ("lc26 (built in)", VEHICLE_CODE_LC26)] {
        check(id, &builtin_config(code).unwrap().unwrap());
    }
    let cars = fleet();
    if std::env::var_os("LC_SIM_REQUIRE_FLEET").is_some() {
        assert_eq!(cars.len(), 36, "the fleet is 36 cars");
    }
    for (id, cfg) in &cars {
        check(id, cfg);
    }
}
