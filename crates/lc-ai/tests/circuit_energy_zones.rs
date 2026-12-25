//! The circuit reaches the car: the lap's energy resets at the line, the flaps open only where the rules allow, and
//! the autopilot uses them (`F12026CarSim`'s `locateProgress`, `drsZones`, `straightZones`, `ersBrakeAheadAt` and
//! `ersCircuit`).
//!
//! An AI-driven LC26 laps a stadium oval on flat ground: two 500 m straights joined by 60 m half circles, 1377 m a
//! lap. The circuit is written here as the TS session would send it: a DRS zone on the first straight, a 2026
//! straight on the second, the distance to the braking point before each half circle, and a derived energy circuit
//! whose practice recharge (2 MJ a lap) the car meets well inside a lap, so the lap limit and its reset at the line
//! both show. Before the circuit could be given, the lap's harvest counted on across the line and the car ran out of
//! electric power for good once it reached the limit.

use std::sync::Arc;

use lc_ai::driver::AiDriverConfig;
use lc_ai::planner::{CarLimits, DrivePlan, GgvTable};
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
use lc_sim::vehicle::VehicleInputs;

const STRAIGHT_M: f64 = 500.0;
const RADIUS_M: f64 = 60.0;
/// Where braking for each half circle starts (m before it).
const BRAKE_BEFORE_M: f64 = 80.0;
/// Practice recharge a lap (J).
const RECHARGE_J: f64 = 2.0e6;

fn lap_m() -> f64 {
    2.0 * STRAIGHT_M + std::f64::consts::TAU * RADIUS_M
}

/// The centre line at lap distance `s`: up the right straight (+z), round the top, down the left, round the bottom.
fn centre(s: f64) -> (f64, f64) {
    let half = std::f64::consts::PI * RADIUS_M;
    let h = STRAIGHT_M / 2.0;
    if s < STRAIGHT_M {
        (RADIUS_M, -h + s)
    } else if s < STRAIGHT_M + half {
        let a = (s - STRAIGHT_M) / RADIUS_M;
        (RADIUS_M * det64::cos(a), h + RADIUS_M * det64::sin(a))
    } else if s < 2.0 * STRAIGHT_M + half {
        (-RADIUS_M, h - (s - STRAIGHT_M - half))
    } else {
        let a = (s - 2.0 * STRAIGHT_M - half) / RADIUS_M;
        (-RADIUS_M * det64::cos(a), -h - RADIUS_M * det64::sin(a))
    }
}

fn oval() -> AiTrack {
    let n = 1377;
    let samples: Vec<CenterlineSample> = (0..n)
        .map(|i| {
            let (x, z) = centre(lap_m() * f64::from(i) / f64::from(n));
            CenterlineSample { x, y: 0.0, z, width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&samples, lap_m()).unwrap()
}

/// The lap fractions the flaps may open on: the DRS zone on the first straight, the 2026 straight on the second.
const ZONE: (f64, f64) = (0.03, 0.30);
const STRAIGHT: (f64, f64) = (0.53, 0.80);

/// The circuit as the session sends it (`SimWorld::load_circuit_json`).
fn circuit_json() -> String {
    let lap = lap_m();
    let half = std::f64::consts::PI * RADIUS_M;
    let brakes = [STRAIGHT_M - BRAKE_BEFORE_M, 2.0 * STRAIGHT_M + half - BRAKE_BEFORE_M];
    // One sample a metre: the distance on to the next braking point
    let ahead: Vec<String> = (0..1377)
        .map(|i| {
            let s = f64::from(i);
            let d = brakes.iter().map(|&b| (b - s).rem_euclid(lap)).fold(f64::INFINITY, f64::min);
            format!("{d:.1}")
        })
        .collect();
    format!(
        r#"{{
  "lapLengthM": {lap},
  "drsZones": [{{"id": "ZONE_0", "detection": 0.98, "start": {z0}, "end": {z1}}}],
  "straightZones": [{{"start": {s0}, "end": {s1}}}],
  "brakeAheadM": [{ahead}],
  "ersCircuit": {{
    "source": "derived",
    "recharge": {{"race": {r}, "practice": {r}, "timeTrial": {r}}},
    "overtakeExtraJ": 500000, "curves": "base", "alt1": [], "bigCut": [], "reset": [],
    "cutRateWps": 100000, "detectionM": null, "activationM": null,
    "overtakeZones": [{{"fromM": 40, "toM": 410}}]
  }}
}}"#,
        z0 = ZONE.0,
        z1 = ZONE.1,
        s0 = STRAIGHT.0,
        s1 = STRAIGHT.1,
        ahead = ahead.join(","),
        r = RECHARGE_J
    )
}

fn in_window(p: f64, w: (f64, f64)) -> bool {
    p >= w.0 && p <= w.1
}

/// What one lap showed.
#[derive(Debug, Default, Clone, Copy)]
struct Lap {
    harvest_j: f64,
    deploy_j: f64,
    mguk_kw_max: f64,
    flaps_opened: u32,
    flaps_open_outside: u32,
}

/// The world: the oval, its circuit (when `with_circuit`), and slot 0 an AI-driven car of `code` racing to `rules`.
fn world(code: u32, rules: &str, with_circuit: bool) -> SimWorld {
    let track = oval();
    let mut w = SimWorld::on_flat_ground();
    w.load_ai_track(track.clone());
    if with_circuit {
        w.load_circuit_json(&circuit_json()).unwrap();
    }
    w.set_overtaking_rules(0, rules).unwrap();
    let (x, _, z) = track.world_pos(20.0, 0.0);
    w.spawn_car(0, code, x, 0.0, z, track.heading_rad(20.0), 30.0).unwrap();
    let model = if code == VEHICLE_CODE_LC26 { "lc26" } else { "amg-gt3" };
    let plan = Arc::new(DrivePlan::new(&track, &vec![0.0; track.n], CarLimits::new(GgvTable::for_model(model).unwrap(), 0.9)));
    w.enable_ai_driver(0, plan, AiDriverConfig::default()).unwrap();
    w
}

/// `laps` laps from the first line crossing.
fn drive(w: &mut SimWorld, laps: usize) -> Vec<Lap> {
    let inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
    let lap = lap_m();
    let mut out: Vec<Lap> = Vec::new();
    let mut cur = Lap::default();
    let mut prev_s = f64::NAN;
    let mut was_open = false;
    for _ in 0..(laps as u32 + 2) * 40_000 {
        w.step_500hz(&inputs);
        let s = w.car_projections()[0].s;
        let v = &w.cars()[0].vehicle;
        if prev_s.is_finite() && prev_s > 0.9 * lap && s < 0.1 * lap {
            out.push(cur);
            cur = Lap::default();
            if out.len() > laps {
                break;
            }
        }
        prev_s = s;
        let p = s / lap;
        cur.harvest_j = cur.harvest_j.max(v.lap_harvest_j);
        cur.deploy_j = cur.deploy_j.max(v.lap_deploy_j);
        cur.mguk_kw_max = cur.mguk_kw_max.max(v.telemetry.mguk_power / 1000.0);
        if v.drs_open {
            if !was_open {
                cur.flaps_opened += 1;
            }
            // A step's grace: the flaps shut on the step after the car leaves the stretch
            if !in_window(p, ZONE) && !in_window(p, STRAIGHT) && !in_window(p - 0.002, ZONE) && !in_window(p - 0.002, STRAIGHT) {
                cur.flaps_open_outside += 1;
            }
        }
        was_open = v.drs_open;
    }
    // The first entry is the part lap from the spawn
    out.into_iter().skip(1).take(laps).collect()
}

#[test]
fn a_2026_car_keeps_its_electric_power_lap_after_lap_and_opens_its_flaps_only_where_the_rules_allow() {
    let mut w = world(VEHICLE_CODE_LC26, "straight-mode-2026", true);
    let laps = drive(&mut w, 3);
    for (i, l) in laps.iter().enumerate() {
        println!(
            "lap {}: harvest {:.2} MJ, deploy {:.2} MJ, MGU-K peak {:.0} kW, flaps opened {}, open outside a stretch {} steps",
            i + 1,
            l.harvest_j / 1e6,
            l.deploy_j / 1e6,
            l.mguk_kw_max,
            l.flaps_opened,
            l.flaps_open_outside
        );
    }
    assert_eq!(laps.len(), 3, "three full laps");
    for (i, l) in laps.iter().enumerate() {
        let n = i + 1;
        // The lap's harvest resets at the line and stops at the circuit's limit
        assert!(l.harvest_j <= RECHARGE_J + 1.0, "lap {n}: harvest {:.3} MJ over the 2 MJ limit", l.harvest_j / 1e6);
        assert!(l.harvest_j > 0.8 * RECHARGE_J, "lap {n}: the car harvests again after the line ({:.3} MJ)", l.harvest_j / 1e6);
        // ... and it deploys on every lap
        assert!(l.deploy_j > 0.8 * RECHARGE_J, "lap {n}: the car deploys ({:.3} MJ)", l.deploy_j / 1e6);
        assert!(l.mguk_kw_max > 200.0, "lap {n}: the MGU-K drives ({:.0} kW)", l.mguk_kw_max);
        // Its autopilot opens the flaps on both stretches, and never off them
        assert!(l.flaps_opened >= 2, "lap {n}: the autopilot opens the flaps on both stretches ({})", l.flaps_opened);
        assert_eq!(l.flaps_open_outside, 0, "lap {n}: the flaps open only on a zone or straight");
    }
}

#[test]
fn flaps_stay_shut_without_the_rules_or_the_circuit() {
    // A GT3 (no flaps), an LC26 racing to no rules, and an LC26 on a circuit the world was never given
    for (code, rules, with_circuit, what) in [
        (VEHICLE_CODE_AMG_GT3, "none", true, "amg-gt3 on the circuit"),
        (VEHICLE_CODE_LC26, "none", true, "lc26 racing to no rules"),
        (VEHICLE_CODE_LC26, "straight-mode-2026", false, "lc26 without a circuit"),
    ] {
        let mut w = world(code, rules, with_circuit);
        let inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
        let mut available = 0;
        for _ in 0..30_000 {
            w.step_500hz(&inputs);
            let t = &w.cars()[0].vehicle.telemetry;
            available += u32::from(t.drs_available || t.drs_open);
        }
        assert_eq!(available, 0, "{what}: the flaps never become available");
    }
}

#[test]
fn a_car_given_the_circuit_after_its_spawn_is_the_car_spawned_on_it() {
    let track = oval();
    let run = |before: bool| {
        let mut w = SimWorld::on_flat_ground();
        w.load_ai_track(track.clone());
        if before {
            w.load_circuit_json(&circuit_json()).unwrap();
            w.set_overtaking_rules(0, "straight-mode-2026").unwrap();
        }
        let (x, _, z) = track.world_pos(20.0, 0.0);
        w.spawn_car(0, VEHICLE_CODE_LC26, x, 0.0, z, track.heading_rad(20.0), 30.0).unwrap();
        if !before {
            w.set_overtaking_rules(0, "straight-mode-2026").unwrap();
            w.load_circuit_json(&circuit_json()).unwrap();
        }
        let plan = Arc::new(DrivePlan::new(&track, &vec![0.0; track.n], CarLimits::new(GgvTable::for_model("lc26").unwrap(), 0.9)));
        w.enable_ai_driver(0, plan, AiDriverConfig::default()).unwrap();
        let inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
        for _ in 0..5000 {
            w.step_500hz(&inputs);
        }
        w.state_sha256_hex()
    };
    assert_eq!(run(true), run(false));
}

#[test]
fn a_circuit_that_is_not_one_is_refused() {
    let mut w = SimWorld::on_flat_ground();
    for bad in [
        "[]",
        r#"{"lapLengthM": 0}"#,
        r#"{"lapLengthM": 1000, "drsZones": [{"id": "Z", "detection": 0.1, "start": 1.5, "end": 0.2}]}"#,
        r#"{"lapLengthM": 1000, "brakeAheadM": [-1]}"#,
        r#"{"lapLengthM": 1000, "ersCircuit": {"source": "fia-2026"}}"#,
    ] {
        assert!(w.load_circuit_json(bad).is_err(), "{bad}");
    }
    assert!(w.circuit().is_none());
    assert!(w.set_overtaking_rules(0, "drs").is_err());
    assert!(w.load_circuit_json(r#"{"lapLengthM": 1000}"#).is_ok());
}

#[test]
fn the_sheets_own_figures_are_read_when_sent() {
    let with = |extra: &str| circuit_json().replacen(r#""cutRateWps": 100000,"#, &format!(r#""cutRateWps": 100000, {extra}"#), 1);
    let mut w = SimWorld::on_flat_ground();
    w.load_circuit_json(&circuit_json()).unwrap();
    let c = w.circuit().unwrap().ers_circuit.clone().unwrap();
    assert!(c.threshold.is_empty() && c.recharge_out_lap_j.is_none() && c.detection_gap_s.is_none(), "left out: none");

    let json = with(r#""threshold": [{"fromM": 450, "toM": 620, "kmh": 240}], "detectionGapS": 1.0,"#)
        .replacen(r#""timeTrial": 2000000}"#, r#""timeTrial": 2000000, "outLap": 9000000}"#, 1);
    w.load_circuit_json(&json).unwrap();
    let c = w.circuit().unwrap().ers_circuit.clone().unwrap();
    assert_eq!((c.threshold.len(), c.threshold[0].kmh, c.threshold[0].stretch.to_m), (1, 240.0, 620.0));
    assert_eq!((c.recharge_out_lap_j, c.detection_gap_s), (Some(9.0e6), Some(1.0)));

    for bad in [r#""threshold": [{"fromM": 450, "toM": 620}],"#, r#""threshold": [{"fromM": 450, "toM": 620, "kmh": 0}],"#, r#""detectionGapS": -1,"#] {
        assert!(w.load_circuit_json(&with(bad)).is_err(), "{bad}");
    }
}
