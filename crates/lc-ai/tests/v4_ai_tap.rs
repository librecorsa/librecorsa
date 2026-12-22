//! A tap from another car doesn't end a V4 AI car's race. A lone AMG GT3 on its line at RISE Motordrome is hit by a
//! second one at 3 to 6 m/s from behind and from the side, at Turn 1's entry, in Turn 1, on the straight and at Turn
//! 8's entry: it keeps to the road, touches nothing and is back on its line within seconds.
//!
//! On 58e7eb79c two GT3s that touched at 4.7 m/s on the way into Turn 1 caught the slide, and the swing back through
//! straight ahead (1.6 rad/s of yaw at 0.09 rad of slip) read as a spin: both feet in on locked wheels, they ran off
//! the road into the barrier, then raced on at full pace with a flat front tyre until V4 put them out.
//!
//! Hit behind its rear axle at over 4 m/s the car really spins (1.2 to 1.5 rad/s from the hit, 0.33 rad of slip by the
//! end of the driver's reaction): printed by the full matrix, held to nothing.
//!
//! The circuit's files are not in git (as `v4_rise_lap_one`'s, the same three): without them the tests are skipped
//! with a note, unless `LC_TRACK_REQUIRE_RISE=1`.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use lc_ai::control::AiControlMode;
use lc_ai::damage::{DamageImpact, ImpactSource};
use lc_ai::SimWorld;
use lc_ai::spline::{circuit_air_density_at, sample_grid};
use lc_sim::abi::SAB_TOTAL_BYTES;
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;
use serde_json::Value;
use sha2::{Digest, Sha256};

/// The circuit's files: kind, bytes, SHA-256 (the hosted build of 17 Dec 2026).
const FILES: [(&str, usize, &str); 3] = [
    ("lctg", 29_323_016, "f936789f189b6b7b0ab0e163a77e6a23f0e511fc725824bca87f9da09de9e047"),
    ("lctw", 763_392, "2b3b6f5d86665bbb14ac583650959df34a168f46648546eb5a831cfce8701a62"),
    ("track_data.json", 492_583, "6897e83de4d298125903d0a941c4e6eb8c7dbb9489bbb01cf2251bb1051bae5a"),
];

/// The plan grip the page sends for the AMG GT3 here: the circuit's plan check (`aiPlans["amg-gt3"].maxGrip`).
const PLAN_GRIP: f64 = 1.04;

fn file_dir() -> PathBuf {
    std::env::var_os("LC_TRACK_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-track-oracle")), PathBuf::from)
}

fn load(dir: &Path, (kind, len, sha): (&str, usize, &str)) -> Result<Vec<u8>, String> {
    let path = dir.join(format!("rwanda_official.{kind}"));
    let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let digest: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if bytes.len() != len || digest != sha {
        return Err(format!("{} is not the RISE file this test locks ({} bytes, sha256 {digest})", path.display(), bytes.len()));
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
            assert!(std::env::var("LC_TRACK_REQUIRE_RISE").as_deref() != Ok("1"), "RISE files required: {why}");
            println!("SKIP  RISE files not here ({why})");
            None
        }
    }
}

fn rise_world(f: &[Vec<u8>; 3]) -> SimWorld {
    let text = std::str::from_utf8(&f[2]).unwrap();
    let td: Value = serde_json::from_str(text).unwrap();
    let mut w = SimWorld::on_flat_ground();
    w.load_track_lctg(&f[0]).unwrap();
    w.load_walls_lctw(&f[1]).unwrap();
    w.set_air_density(circuit_air_density_at(td["metadata"]["baseAltitudeM"].as_f64().unwrap(), 27.0));
    w.load_ai_track_json(text).unwrap();
    let line: Vec<f64> = td["samples"].as_array().unwrap().iter().flat_map(|s| [s["s"].as_f64().unwrap(), s["roGt3"].as_f64().unwrap()]).collect();
    w.load_ai_line(1, &line).unwrap();
    w
}


/// Where the other car's centre is from the hit car's (m, forward and right) and how fast it closes (m/s, the same).
struct Tap {
    name: &'static str,
    ahead: f64,
    right: f64,
    v_ahead: f64,
    v_right: f64,
    /// Behind the hit car's rear axle, from the side.
    rear_corner: bool,
}

struct Outcome {
    contact_ms: f64,
    past_edge_m: f64,
    spins: u32,
    lost_s: f64,
    /// From when on the car was on its line and racing for half a second.
    back_s: Option<f64>,
    damaged: bool,
}

/// The run-up to the place of the hit (m).
fn run_up_m(s0: f64) -> f64 {
    if s0 == T1.1 { 250.0 } else { 150.0 }
}
const T1: (&str, f64) = ("Turn 1", 540.0);
const T1_ENTRY: (&str, f64) = ("Turn 1's entry", 450.0);

/// A GT3 on its line, hit by `tap` at lap m `s0`; and how far it has driven by each step of the 9 s after.
#[allow(clippy::cast_precision_loss)]
fn run(f: &[Vec<u8>; 3], s0: f64, tap: Option<&Tap>) -> (Outcome, Vec<f64>) {
    let mut w = rise_world(f);
    let start = s0 - run_up_m(s0);
    let td: Value = serde_json::from_slice(&f[2]).unwrap();
    let sample = td["samples"].as_array().unwrap().iter().find(|q| q["s"].as_f64().unwrap() >= start).unwrap();
    let t = w.ai_track().unwrap();
    let (x, y, z) = t.world_pos(start, sample["roGt3"].as_f64().unwrap());
    let (yaw, lap_m) = (t.heading_rad(start), t.ds * t.n as f64);
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, x, y, z, yaw, f64::min(0.8 * sample["v"].as_f64().unwrap(), 70.0)).unwrap();
    w.enable_ai_driver_on_line(1, 1, &format!(r#"{{"skill":0.99,"aggression":0.5,"gripScale":{PLAN_GRIP}}}"#)).unwrap();
    w.start_race(7, 1);
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let place = |w: &SimWorld, k: u8| w.cars().iter().position(|c| c.car_index == k).unwrap();
    while w.cars()[place(&w, 1)].road.s_m < s0 {
        w.step_sab_image(&mut sab, 1).unwrap();
        assert!(w.steps() < 20_000);
    }
    if let Some(p) = tap {
        let c = &w.cars()[place(&w, 1)];
        let (pos, vel) = (c.vehicle.position, c.vehicle.velocity);
        let h = c.control_state().heading_err_rad + c.road.heading_rad;
        let (fx, fz) = (lc_math::det64::sin(h), lc_math::det64::cos(h));
        let (rx, rz) = (-fz, fx);
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, pos.x + fx * p.ahead + rx * p.right, pos.y, pos.z + fz * p.ahead + rz * p.right, h, 10.0).unwrap();
        let k = place(&w, 0);
        let v = &mut w.cars_mut()[k].vehicle;
        v.velocity.x = vel.x + fx * p.v_ahead + rx * p.v_right;
        v.velocity.z = vel.z + fz * p.v_ahead + rz * p.v_right;
        for q in &mut v.wheels {
            q.omega = (vel.x * fx + vel.z * fz) / 0.34;
        }
    }
    let n0 = w.steps();
    let mut o = Outcome { contact_ms: 0.0, past_edge_m: 0.0, spins: 0, lost_s: 0.0, back_s: None, damaged: false };
    let (mut on_line, mut driven, mut last_s, mut dist) = (0u64, 0.0, w.cars()[place(&w, 1)].road.s_m, Vec::new());
    for k in 1..=4500u64 {
        w.step_sab_image(&mut sab, 1).unwrap();
        assert_eq!(w.steps() - n0, k);
        if tap.is_some() && k == 100 {
            o.contact_ms = w.incidents().fold(0.0, |m, i| f64::max(m, i.impact_ms));
            // Out of the way: this is about the car that was hit
            w.place_car(0, 5000.0, 0.0, 5000.0, 0.0, 0.0).unwrap();
        }
        let (car, t) = (&w.cars()[place(&w, 1)], w.ai_track().unwrap());
        let d = car.road.s_m - last_s;
        last_s = car.road.s_m;
        driven += if d < -0.5 * lap_m { d + lap_m } else { d };
        dist.push(driven);
        o.past_edge_m = o.past_edge_m.max(car.road.lateral_m.abs() - 0.5 * sample_grid(&t.width, car.road.s_m, t.ds));
        o.damaged |= !car.damage.pristine();
        let control = car.control.as_ref().unwrap();
        o.spins = control.spins;
        let on = control.mode == AiControlMode::Racing && (car.road.lateral_m - car.road.racing_line_lat_m).abs() < 1.5;
        on_line = if on { on_line + 1 } else { 0 };
        if on_line == 250 && o.back_s.is_none() {
            o.back_s = Some((k - 250) as f64 * 0.002);
        }
    }
    (o, dist)
}

/// Every hit at `places` and `speeds`: run on four threads, printed, and those the driver has to catch held to it.
#[allow(clippy::cast_precision_loss)]
fn hits(places: &[(&str, f64)], speeds: &[f64]) {
    let Some(f) = files() else { return };
    let mut jobs = Vec::new();
    for (k, &(place, s0)) in places.iter().enumerate() {
        for &dv in speeds {
            for (name, ahead, right, v_ahead, v_right) in [
                ("behind", -4.75, 0.3, dv, 0.0),
                ("behind, half over", -4.75, 1.0, dv, 0.0),
                ("beside, level", 0.0, 2.05, 0.0, -dv),
                ("beside, at the front", 2.4, -2.05, 0.0, dv),
                ("right rear corner", -2.4, 2.05, 0.0, -dv),
                ("left rear corner", -2.4, -2.05, 0.0, dv),
            ] {
                jobs.push((k, place, s0, dv, Tap { name, ahead, right, v_ahead, v_right, rear_corner: name.ends_with("corner") }));
            }
        }
    }
    let free: Vec<Vec<f64>> = places.iter().map(|&(_, s0)| run(&f, s0, None).1).collect();
    let next = AtomicUsize::new(0);
    let bad: Mutex<Vec<String>> = Mutex::default();
    std::thread::scope(|sc| {
        for _ in 0..4 {
            sc.spawn(|| {
                while let Some((k, place, s0, dv, tap)) = jobs.get(next.fetch_add(1, Ordering::Relaxed)) {
                    let (mut o, dist) = run(&f, *s0, Some(tap));
                    let reach = free[*k].iter().position(|x| x >= dist.last().unwrap()).unwrap_or(dist.len());
                    o.lost_s = (dist.len() - reach) as f64 * 0.002;
                    let line = format!(
                        "{place}, {dv} m/s {}: hit at {:.1} m/s, {} spins, {:.2} m past the edge, {:.2} s lost, back on its line after {:?} s, damaged {}",
                        tap.name, o.contact_ms, o.spins, o.past_edge_m, o.lost_s, o.back_s, o.damaged
                    );
                    println!("{line}");
                    let caught = o.contact_ms > 0.5 * dv && o.spins == 0 && o.past_edge_m <= 0.0 && !o.damaged && o.lost_s < 1.0 && o.back_s.is_some_and(|b| b < 3.0);
                    if !caught && !(tap.rear_corner && o.contact_ms > 4.0) {
                        bad.lock().unwrap().push(line);
                    }
                }
            });
        }
    });
    let bad = bad.into_inner().unwrap();
    assert!(bad.is_empty(), "not caught:\n{}", bad.join("\n"));
}

#[test]
fn a_tap_into_turn_one_at_rise_is_caught() {
    hits(&[T1_ENTRY, T1], &[4.5]);
}

#[test]
#[ignore = "a minute in release: run with --ignored"]
fn a_tap_anywhere_at_rise_is_caught() {
    hits(&[T1_ENTRY, T1, ("Turn 1's exit", 640.0), ("the straight", 2300.0), ("Turn 8's entry", 2790.0)], &[3.0, 4.5, 6.0]);
}

/// With any one tyre flat it drives slowly enough to stay on the road for a lap, and finishes it.
#[test]
#[ignore = "15 s in release: run with --ignored"]
fn a_car_with_a_flat_tyre_keeps_to_the_road_at_rise() {
    let Some(f) = files() else { return };
    for wheel in 0..4 {
        let mut w = rise_world(&f);
        let t = w.ai_track().unwrap();
        let (x, y, z) = t.world_pos(100.0, 0.0);
        let yaw = t.heading_rad(100.0);
        w.spawn_car(1, VEHICLE_CODE_AMG_GT3, x, y, z, yaw, 30.0).unwrap();
        w.enable_ai_driver_on_line(1, 1, &format!(r#"{{"skill":0.99,"aggression":0.5,"gripScale":{PLAN_GRIP}}}"#)).unwrap();
        w.start_race(7, 1);
        // A scrape on the nose has the car read its damage again
        let c = &mut w.cars_mut()[0];
        c.damage.punctured[wheel] = true;
        assert!(c.damage.register_impact(&DamageImpact { local_x: 0.0, local_z: 2.3, speed_ms: 3.2, source: ImpactSource::Wall }).is_some());
        let mut sab = vec![0u8; SAB_TOTAL_BYTES];
        let (mut worst, mut at) = (0.0f64, 0.0);
        while w.cars()[0].lap.laps == 0 && w.steps() < 130_000 {
            w.step_sab_image(&mut sab, 10).unwrap();
            let (r, t) = (&w.cars()[0].road, w.ai_track().unwrap());
            let past = r.lateral_m.abs() - 0.5 * sample_grid(&t.width, r.s_m, t.ds);
            if past > worst {
                (worst, at) = (past, r.s_m);
            }
        }
        let c = &w.cars()[0];
        println!("grip {:?}: a lap in {} steps, {worst:.2} m past the edge at {at:.0} m", c.vehicle.damage_grip, w.steps());
        assert!(c.vehicle.damage_grip.iter().any(|&g| g < 0.5), "no flat tyre");
        assert!(c.lap.laps == 1 && !c.retired && worst <= 0.0, "laps {}, retired {}, {worst:.2} m past the edge at {at:.0} m", c.lap.laps, c.retired);
    }
}
