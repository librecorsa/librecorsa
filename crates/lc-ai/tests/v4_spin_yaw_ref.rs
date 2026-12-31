//! A V4 driver's AI control reads a slide against the bend of the car's own line, not the road centre's.
//!
//! Through Spielberg's Turn 1 the open-wheel line (`ro`) cuts the corner: at lap m 325-330 the centre bends at
//! R 20 m, so 1.97 rad/s at the LC26's 39 m/s, while the car on its line turned at 0.36 rad/s. On c328f5eb0 that read
//! as 1.6 rad/s of slide, the control's spin limit: a lone LC26 braked to a stop on the run-off every lap and lost
//! ~17 s of it. The control now reads the slide against whichever of the two bends, its line's or the road's, is
//! nearer the car's own turn; a V3 car reads the road's alone. Read against its line within 2 m of it and the road's
//! further off, an LC26 held 2.5 m left of its line by the page ran the last corner (lap m 3868-3873) near the road's
//! centre at -0.05 to 0.23 rad/s against the centre's 1.64-1.82, and was read as a spin twice in two laps; one held
//! 3.5 m right at plan grip 1.0 followed the road's bend along the edge at Turn 1, 1.7 rad/s past its line's.
//!
//! The circuit's files are not in git (as RISE's, `v4_rise_lap_one`): `LC_TRACK_ORACLE_DIR` (default
//! `target/lc-track-oracle`) holds `spielberg.{lctg,lctw,track_data.json}` (the colliders `gen_collider.mts` writes and
//! the hosted `track_data.json`), each locked by length and SHA-256, and the LC26 is the exported fleet's
//! (`LC_SIM_ORACLE_DIR`, default `target/lc-sim-oracle`, `fleet/lc26.json`), as the page registers it. Without them the
//! test is skipped with a note, unless `LC_TRACK_REQUIRE_SPIELBERG=1` (or, for the fleet, `LC_SIM_REQUIRE_FLEET`).

use std::path::{Path, PathBuf};

use lc_ai::control::AiControlMode;
use lc_ai::obb::ObbCarState;
use lc_ai::world::FieldTargets;
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_ai::spline::{circuit_air_density_at, sample_grid};
use lc_math::det64;
use lc_sim::abi::SAB_TOTAL_BYTES;
use serde_json::Value;
use sha2::{Digest, Sha256};

#[path = "support/circuit.rs"]
mod circuit;

/// The circuit's files: kind, bytes, SHA-256 (`track_data.json` as hosted on 18 Dec 2026).
const FILES: [(&str, usize, &str); 3] = [
    ("lctg", 33_745_736, "63caad46d218ce88063bcc9075c9e6accea1832464e962d5efb3bff0c99fadd2"),
    ("lctw", 395_848, "e594073f4da74aed092c0129416016254dc96d1722d81f16ed99be1f7cb820e3"),
    ("track_data.json", 377_488, "69e14471bc32ad58004f4934aa2d21cc21cfad454924495b1d5e304c2b586253"),
];

/// The plan grip the page sends for the LC26 here (`aiPlans.lc26.maxGrip`).
const PLAN_GRIP: f64 = 1.08;
/// The registered code of the fleet's LC26.
const CODE: u32 = 70;
/// Turn 1: the stretch watched, lap m (the braking zone to the exit).
const T1: (f64, f64) = (250.0, 450.0);
/// How far off its line the car may be through Turn 1 (m): the driver's own `ROAD_WIDE_M`, where it stops following
/// its line's bend.
const OFF_LINE_MAX_M: f64 = 2.0;
/// The last corner: the stretch watched with the car held off its line, lap m.
const LAST_CORNER: (f64, f64) = (3840.0, 3900.0);

fn dir(var: &str, default: &str) -> PathBuf {
    std::env::var_os(var).map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/")).join(default), PathBuf::from)
}

fn load(dir: &Path, (kind, len, sha): (&str, usize, &str)) -> Result<Vec<u8>, String> {
    let path = dir.join(format!("spielberg.{kind}"));
    let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let digest: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if bytes.len() != len || digest != sha {
        return Err(format!("{} is not the Spielberg file this test locks ({} bytes, sha256 {digest})", path.display(), bytes.len()));
    }
    Ok(bytes)
}

/// The circuit's files and the LC26's config, or `None` (skip).
fn files() -> Option<([Vec<u8>; 3], String)> {
    let got: Result<Vec<Vec<u8>>, String> = FILES.iter().map(|f| load(&dir("LC_TRACK_ORACLE_DIR", "lc-track-oracle"), *f)).collect();
    let f = match got {
        Ok(f) => f.try_into().unwrap(),
        Err(why) => {
            assert!(std::env::var("LC_TRACK_REQUIRE_SPIELBERG").as_deref() != Ok("1"), "Spielberg files required: {why}");
            println!("SKIP  Spielberg files not here ({why})");
            return None;
        }
    };
    let fleet = dir("LC_SIM_ORACLE_DIR", "lc-sim-oracle").join("fleet").join("lc26.json");
    let Ok(cfg) = std::fs::read_to_string(&fleet) else {
        assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", fleet.display());
        println!("SKIP  fleet not exported here ({})", fleet.display());
        return None;
    };
    Some((f, cfg))
}

/// A world on Spielberg with the `ro` line loaded and the fleet's LC26 on pole, driven on it at plan grip, held on the
/// grid; the page's order (`registerCarConfig`, spawn, `enableAiDriverOnLine`).
fn lc26_on_pole(f: &[Vec<u8>; 3], cfg: &str) -> SimWorld {
    let text = std::str::from_utf8(&f[2]).unwrap();
    let td: Value = serde_json::from_str(text).unwrap();
    let mut w = SimWorld::on_flat_ground();
    w.load_track_lctg(&f[0]).unwrap();
    w.load_walls_lctw(&f[1]).unwrap();
    w.set_air_density(circuit_air_density_at(td["metadata"]["baseAltitudeM"].as_f64().unwrap(), 27.0));
    w.load_ai_track_json(text).unwrap();
    // The circuit as the page loads it: the LC26's lap energy resets at the line
    w.load_circuit_json(&circuit::circuit_json(&dir("LC_TRACK_ORACLE_DIR", "lc-track-oracle"), "spielberg", &td).0).unwrap();
    let line: Vec<f64> = td["samples"].as_array().unwrap().iter().flat_map(|s| [s["s"].as_f64().unwrap(), s["ro"].as_f64().unwrap()]).collect();
    w.load_ai_line(1, &line).unwrap();
    w.register_car_config_json(CODE, &format!(r#"{{"config": {cfg}, "carId": "lc26"}}"#)).unwrap();
    let g = &td["spawnGrid"][0];
    let p: Vec<f64> = g["position"].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect();
    w.spawn_car(0, CODE, p[0], p[1], p[2], g["yawRad"].as_f64().unwrap(), 0.0).unwrap();
    w.set_field_car(0, true).unwrap();
    w.enable_ai_driver_on_line(0, 1, &format!(r#"{{"skill":1.0,"aggression":0.5,"gripScale":{PLAN_GRIP}}}"#)).unwrap();
    w.set_car_hold(0, 1, 0).unwrap();
    w.start_race(7, 1);
    w
}

/// Lights out after 2 s on the grid, the car let go 0.15 s later.
fn lights_out(w: &mut SimWorld, sab: &mut [u8]) {
    for _ in 0..100 {
        w.step_sab_image(sab, 10).unwrap();
    }
    w.set_car_hold(0, 0, 150).unwrap();
}

/// Whether the control is reading a spin (or has stopped the car after one).
fn spinning(w: &SimWorld) -> bool {
    matches!(w.cars()[0].control.as_ref().unwrap().mode, AiControlMode::Spinning | AiControlMode::Stopped)
}

/// How far the car is off its line (m).
fn off_line(w: &SimWorld) -> f64 {
    let car = &w.cars()[0];
    let d = car.driver.as_ref().unwrap();
    (car.road.lateral_m - sample_grid(&d.plan.n, car.road.s_m, d.plan.ds)).abs()
}

#[test]
fn a_lone_lc26_on_its_line_through_spielbergs_turn_one_is_not_read_as_a_spin() {
    let Some((f, cfg)) = files() else { return };
    let mut w = lc26_on_pole(&f, &cfg);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    lights_out(&mut w, &mut sab);
    // Lap 0 from the grid, then lap 1 at race speed, each to Turn 1's exit (at most 150 s)
    let mut off = [(0.0f64, 0.0f64); 2];
    let mut spun = None;
    for _ in 0..7500 {
        w.step_sab_image(&mut sab, 10).unwrap();
        let (laps, r) = (w.cars()[0].lap.laps, w.cars()[0].road);
        if spun.is_none() && spinning(&w) {
            spun = Some((laps, r.s_m, w.cars()[0].vehicle.speed_ms()));
        }
        if laps < 2 && r.s_m >= T1.0 && r.s_m <= T1.1 {
            let k = laps as usize;
            let gap = off_line(&w);
            if gap > off[k].0 {
                off[k] = (gap, r.s_m);
            }
        }
        if laps >= 2 || (laps == 1 && r.s_m > T1.1 + 50.0) {
            break;
        }
    }
    eprintln!("spin (lap, lap m, m/s) {spun:?}; furthest off its line through Turn 1 (m, lap m): lap 0 {:.2?}, lap 1 {:.2?}", off[0], off[1]);
    assert!(w.cars()[0].lap.laps >= 1 && w.cars()[0].road.s_m > T1.1, "the car never got through Turn 1 on lap 1");
    assert!(spun.is_none(), "the control read a spin (lap, lap m, m/s) {spun:?}");
    for (lap, (gap, s)) in off.iter().enumerate() {
        assert!(*gap <= OFF_LINE_MAX_M, "lap {lap}: {gap:.2} m off its line at lap m {s:.0} through Turn 1");
    }
}

/// Held off its line by the page (2.5 m left, as race control or a pass may hold it), the car runs the last corner
/// (lap m 3840-3900) near the road's centre, turning far less than the centre's bend, as its line does: not a spin.
#[test]
fn a_lone_lc26_held_wide_of_its_line_through_spielbergs_last_corner_is_not_read_as_a_spin() {
    let Some((f, cfg)) = files() else { return };
    let mut w = lc26_on_pole(&f, &cfg);
    w.set_page_racecraft(0, true).unwrap();
    let mut held = FieldTargets { cap_ms: [f32::NAN; MAX_GRID_CARS], line_bias_m: [f32::NAN; MAX_GRID_CARS] };
    held.line_bias_m[0] = -2.5;
    w.apply_field_command(&held);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    lights_out(&mut w, &mut sab);
    let mut spun = None;
    let mut wide = f64::INFINITY;
    // Lap 0 from the grid to the line (at most 150 s)
    for _ in 0..7500 {
        w.step_sab_image(&mut sab, 10).unwrap();
        let (laps, r) = (w.cars()[0].lap.laps, w.cars()[0].road);
        if spun.is_none() && spinning(&w) {
            spun = Some((laps, r.s_m, w.cars()[0].vehicle.speed_ms()));
        }
        if laps == 0 && r.s_m >= LAST_CORNER.0 && r.s_m <= LAST_CORNER.1 {
            wide = wide.min(off_line(&w));
        }
        if laps >= 1 && r.s_m > 50.0 {
            break;
        }
    }
    eprintln!("held 2.5 m left: spin (lap, lap m, m/s) {spun:?}; nearest its line through the last corner {wide:.2} m");
    assert!(w.cars()[0].lap.laps >= 1, "the car never finished lap 0");
    assert!(wide > 2.0 && wide.is_finite(), "not held off its line through the last corner ({wide:.2} m at least)");
    assert!(spun.is_none(), "the control read a spin (lap, lap m, m/s) {spun:?}");
}

/// The LC26 on the run to Turn 1, on its line at lap m 150 with the line nearly straight under it, then kicked by `yaw`
/// rad/s of yaw. With the world and its image: the lap m, speed (m/s) and distance off its line (m) at the kick.
fn kicked_on_its_line(f: &[Vec<u8>; 3], cfg: &str, yaw: f64) -> (SimWorld, Vec<u8>, f64, f64, f64) {
    let mut w = lc26_on_pole(f, cfg);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    lights_out(&mut w, &mut sab);
    while w.cars()[0].road.s_m < 150.0 || w.cars()[0].road.s_m > 1000.0 {
        w.step_sab_image(&mut sab, 10).unwrap();
        assert!(w.steps() < 30_000, "the car never reached lap m 150");
    }
    let (s, v, gap) = (w.cars()[0].road.s_m, w.cars()[0].vehicle.speed_ms(), off_line(&w));
    assert!(!spinning(&w) && gap < 1.0, "not on its line before the kick ({gap:.2} m off)");
    w.cars_mut()[0].vehicle.angular_velocity.y += yaw;
    (w, sab, s, v, gap)
}

/// The step, of the next `steps`, at which the control reads a spin, if it does.
fn read_as_spin_within(w: &mut SimWorld, sab: &mut [u8], steps: usize) -> Option<usize> {
    (0..steps).find(|_| {
        w.step_sab_image(sab, 1).unwrap();
        spinning(w)
    })
}

/// A car that really rotates is still read as a spin on its line: kicked by 6 rad/s of yaw, this LC26 slides past
/// 0.5 rad and does not come back, even with its driver left to catch it. The kick was 3 rad/s while yaw alone was a
/// spin; since 3dbccfe50c a V4 car's spin needs a slip over 0.2 rad that is still growing, and after 3 rad/s this
/// car's peaks at 0.10.
#[test]
fn a_car_rotating_on_its_line_at_spielberg_still_spins() {
    let Some((f, cfg)) = files() else { return };
    let (mut w, mut sab, s, v, gap) = kicked_on_its_line(&f, &cfg, 6.0);
    let caught = read_as_spin_within(&mut w, &mut sab, 50);
    eprintln!("6 rad/s at lap m {s:.0}, {v:.1} m/s, {gap:.2} m off its line: read as a spin after {caught:?} steps");
    assert!(caught.is_some(), "6 rad/s of yaw on its line was not read as a spin");
}

/// The other half of that rule: 3 rad/s of yaw is the driver's to catch. No spin is read in the half second after the
/// kick, and the car is straight again.
#[test]
fn a_yaw_kick_the_driver_catches_at_spielberg_is_not_read_as_a_spin() {
    let Some((f, cfg)) = files() else { return };
    let (mut w, mut sab, s, v, gap) = kicked_on_its_line(&f, &cfg, 3.0);
    let caught = read_as_spin_within(&mut w, &mut sab, 250);
    let car = ObbCarState::of(&w.cars()[0].vehicle);
    let (slip, yaw) = (det64::atan2(car.vy_ms, car.vx_ms).abs(), car.yaw_rate_rad_s);
    eprintln!("3 rad/s at lap m {s:.0}, {v:.1} m/s, {gap:.2} m off its line: spin {caught:?}; then slip {slip:.3} rad, yaw {yaw:.2} rad/s");
    assert!(caught.is_none(), "3 rad/s of yaw, which the driver catches, was read as a spin after {caught:?} steps");
    assert!(slip < 0.05 && yaw.abs() < 0.3, "not straight again after 3 rad/s: slip {slip:.3} rad, yaw {yaw:.2} rad/s");
}
