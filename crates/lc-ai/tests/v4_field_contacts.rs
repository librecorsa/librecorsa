//! The field's contact rate on a real circuit: 20 AMG GT3s from a standing start on Istanbul Park's grid, the page's
//! path (one line, GRID holds let go at lights-out with each driver's reaction, the drivers' own racecraft as on a
//! headless run), for the first minute, where the field's contacts were; and a 10-car race of 4 laps, which takes
//! minutes in a debug build, so it is run on request in release (`cargo test --release -p lc-ai --test
//! v4_field_contacts -- --ignored`).
//!
//! The TS field on the same grid has no contact in the first 120 s. Before 17 Dec the world logged a contact every
//! step two cars touched (one touch was dozens of incidents), the cars felt every step of it (one touch rolled the
//! puncture dice dozens of times), and a driver kept a pass whose side of the road closed into a corner.
//!
//! Here: one incident per contact episode on the standing start, and a 10-car race of 4 laps with a handful of
//! episodes and no puncture (this model's own bounds). How many episodes the drivers' own racecraft has on a 20-car
//! standing start swings over reaction-time seeds (3 to 28 before revision 5, 0 to 13 on its seeds 0..=12); its bound
//! comes with its follow rule.
//!
//! The circuit's files are not in git (as `ai_autonomous_race`'s): without them the tests are skipped with a note,
//! unless `LC_TRACK_REQUIRE_ISTANBUL=1`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use lc_ai::SimWorld;
use lc_sim::abi::{self, FieldFrame, SAB_TOTAL_BYTES, car_status_flag as flag};
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;
use serde_json::Value;
use sha2::{Digest, Sha256};

/// The circuit's files: kind, bytes, SHA-256 (as `ai_autonomous_race`).
const FILES: [(&str, usize, &str); 3] = [
    ("lctg", 8_561_912, "27dd77aaf17e999fd2d7515f80781449da29f06dbc2228af6102279ff42b9eba"),
    ("lctw", 619_296, "5ae293172fbb24c8a035734a543b0a8a835eeab6d671a5ebdd010c854f77c43e"),
    ("track_data.json", 446_322, "03750839058935c35ffb224ff44b43322f6e04a245e2cc335c50c93ecf9d540a"),
];

fn file_dir() -> PathBuf {
    std::env::var_os("LC_TRACK_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-track-oracle")), PathBuf::from)
}

fn load(dir: &Path, (kind, len, sha): (&str, usize, &str)) -> Result<Vec<u8>, String> {
    let path = dir.join(format!("istanbul_park.{kind}"));
    let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let digest: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if bytes.len() != len || digest != sha {
        return Err(format!("{} is not the Istanbul Park file these tests lock ({} bytes, sha256 {digest})", path.display(), bytes.len()));
    }
    Ok(bytes)
}

/// The circuit's files, or `None` (skip).
fn files() -> Option<[Vec<u8>; 3]> {
    let dir = file_dir();
    let got: Result<Vec<Vec<u8>>, String> = FILES.iter().map(|f| load(&dir, *f)).collect();
    match got {
        Ok(f) => Some(f.try_into().unwrap()),
        Err(why) => {
            assert!(std::env::var("LC_TRACK_REQUIRE_ISTANBUL").as_deref() != Ok("1"), "Istanbul Park files required: {why}");
            println!("SKIP  Istanbul Park files not here ({why})");
            None
        }
    }
}

/// What a race did: contact episodes (a pair, a new one after 1 s apart) with their peak closing speed, the world's
/// incident count, the cars punctured or retired, and each car's laps.
struct Outcome {
    episodes: Vec<(u64, u8, u8, f64)>,
    logged: u64,
    punctured: Vec<usize>,
    retired: Vec<usize>,
    laps: Vec<u32>,
}

/// The twenty-car start's reaction-time seed. Chosen at revision 5, whose start on seed 0 has no contact: this test
/// needs contact to exercise the incident log, so it takes the first seed with at least three contact episodes. A
/// future revision with a clean start on this seed should pick another one, never weaken the assertions.
const CONTACT_REACTION_SEED: usize = 1;

/// `n` AMG GT3s from the grid, standing, for `seconds` after lights-out, the drivers' reactions from `seed`.
fn race(f: &[Vec<u8>; 3], n: usize, seconds: f64, seed: usize) -> Outcome {
    let td: Value = serde_json::from_slice(&f[2]).unwrap();
    let mut w = SimWorld::on_flat_ground();
    w.load_track_lctg(&f[0]).unwrap();
    w.load_walls_lctw(&f[1]).unwrap();
    w.load_ai_track_json(std::str::from_utf8(&f[2]).unwrap()).unwrap();
    let samples = td["samples"].as_array().unwrap();
    let line: Vec<f64> = samples.iter().flat_map(|s| [s["s"].as_f64().unwrap(), s["roGt3"].as_f64().unwrap()]).collect();
    w.load_ai_line(1, &line).unwrap();
    let grid = td["spawnGrid"].as_array().unwrap();
    for (i, g) in grid.iter().enumerate().take(n) {
        let p: Vec<f64> = g["position"].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect();
        w.spawn_car(i, VEHICLE_CODE_AMG_GT3, p[0], p[1], p[2], g["yawRad"].as_f64().unwrap(), 0.0).unwrap();
        #[allow(clippy::cast_precision_loss)]
        let (skill, aggr) = (0.95 + 0.01 * ((i * 7) % 6) as f64, 0.2 + 0.6 * ((i * 3) % 7) as f64 / 6.0);
        w.enable_ai_driver_on_line(i, 1, &format!(r#"{{"skill":{skill},"aggression":{aggr}}}"#)).unwrap();
        w.set_car_hold(i, 1, 0).unwrap();
    }
    w.start_race(7, 1);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    for _ in 0..20 {
        w.step_sab_image(&mut sab, 50).unwrap();
    }
    // Lights out: each driver's reaction, 0.15..0.39 s
    for i in 0..n {
        #[allow(clippy::cast_possible_truncation)]
        w.set_car_hold(i, 0, 75 + ((i * 37 + seed * 11) % 13) as u32 * 10).unwrap();
    }
    let t0 = w.steps();
    let mut seen = 0u64;
    let mut last: BTreeMap<(u8, u8), u64> = BTreeMap::new();
    let mut episodes: Vec<(u64, u8, u8, f64)> = Vec::new();
    let (mut punctured, mut retired) = (Vec::new(), Vec::new());
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let total = (seconds / 0.002) as u64;
    while w.steps() - t0 < total {
        w.step_sab_image(&mut sab, 10).unwrap();
        // Every touch of the batch, read off the cars' contact flags and closing speed through the incident ring
        let c = w.incident_count();
        let fresh: Vec<_> = w.incidents().filter(|i| i.step + 10 >= w.steps()).map(|i| (i.step, i.a, i.b, i.impact_ms)).collect();
        let k = usize::try_from(c - seen).unwrap();
        seen = c;
        for &(st, a, b, imp) in &fresh[fresh.len().saturating_sub(k)..] {
            let key = (a.min(b), a.max(b));
            if last.get(&key).is_none_or(|&l| st > l + 500) {
                episodes.push((st - t0, key.0, key.1, imp));
            }
            last.insert(key, st);
        }
        let ff = FieldFrame::read_le(&sab[abi::sab_field_offset(0)..]);
        for (i, car) in ff.cars.iter().enumerate().take(n) {
            if car.flags & flag::PUNCTURE_ANY != 0 && !punctured.contains(&i) {
                punctured.push(i);
            }
            if car.flags & flag::RETIRED != 0 && !retired.contains(&i) {
                retired.push(i);
            }
        }
    }
    Outcome { episodes, logged: w.incident_count(), punctured, retired, laps: w.cars().iter().map(|c| c.lap.laps).collect() }
}

fn report(what: &str, o: &Outcome) {
    eprintln!("{what}: {} contact episodes ({} logged), punctured {:?}, retired {:?}, laps {:?}", o.episodes.len(), o.logged, o.punctured, o.retired, o.laps);
    for e in &o.episodes {
        #[allow(clippy::cast_precision_loss)]
        let t = e.0 as f64 * 0.002;
        eprintln!("  {t:.2} s: places {}-{} at {:.2} m/s", e.1, e.2, e.3);
    }
}

#[test]
fn twenty_gt3s_from_a_standing_start_log_one_incident_per_contact() {
    let Some(f) = files() else { return };
    let o = race(&f, 20, 60.0, CONTACT_REACTION_SEED);
    report("20 cars, 60 s", &o);
    assert!(!o.episodes.is_empty(), "a start with contact in it");
    assert_eq!(o.logged, o.episodes.len() as u64, "one incident logged per contact episode");
}

#[test]
#[ignore = "minutes in a debug build: run in release with --ignored"]
fn a_ten_car_race_of_four_laps_runs_clean() {
    let Some(f) = files() else { return };
    // Four laps of about 2:30 from the grid and the start
    let o = race(&f, 10, 4.0 * 150.0 + 30.0, 0);
    report("10 cars, 4 laps", &o);
    assert!(o.episodes.len() <= 4, "{} contact episodes", o.episodes.len());
    assert!(o.punctured.is_empty() && o.retired.is_empty());
    assert!(o.laps.iter().all(|&l| l >= 3), "every car on its way round: {:?}", o.laps);
}
