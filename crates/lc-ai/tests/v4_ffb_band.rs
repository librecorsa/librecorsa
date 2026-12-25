//! The V4 steering torque over a real road is no rougher than the V3's.
//!
//! An AI-driven AMG GT3 on Istanbul Park's real ground (the collider the game builds), once on each physics: the
//! `ffb_torque_norm` the wheel is sent, every 500 Hz step. Its 30-120 Hz content (fourth-order Butterworth sections) stays within 1.5 times
//! the V3's, and what the driver steers by, below 12 Hz, within 20 % of it. The V4 rack once read the belt
//! rim's yaw moment, which carries the spinning belt's roll-yaw precession: 30-120 Hz five times the V3's.
//!
//! The circuit's files are not in git (as `v4_soak`'s): `LC_TRACK_ORACLE_DIR` (default `target/lc-track-oracle`) holds
//! `istanbul_park.{lctg,lctw,track_data.json}`; without them the test is skipped, unless `LC_TRACK_REQUIRE_ISTANBUL=1`.

use std::path::PathBuf;
use std::sync::Arc;

use lc_ai::driver::AiDriverConfig;
use lc_ai::planner::{CarLimits, DrivePlan, GgvTable};
use lc_ai::spline::{AiTrack, CenterlineSample, circuit_air_density_at, resample_periodic, sample_grid};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;
use lc_sim::vehicle::VehicleInputs;
use serde_json::Value;

const DT: f64 = 0.002;
/// Lap distance the car starts at (m) and the seconds it drives: the run to turn 1, the turn 1-2 complex, turn 3 and
/// the climb to turn 4, kerbs on both sides.
const START_S_M: f64 = 50.0;
const SECONDS: f64 = 40.0;
/// The start of the run left out of the bands (the car settling from its spawn).
const SETTLE_S: f64 = 3.0;

fn file_dir() -> PathBuf {
    std::env::var_os("LC_TRACK_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-track-oracle")), PathBuf::from)
}

struct Circuit {
    lctg: Vec<u8>,
    lctw: Vec<u8>,
    data: Value,
    track: AiTrack,
}

fn circuit() -> Option<Circuit> {
    let dir = file_dir();
    let read = |kind: &str| std::fs::read(dir.join(format!("istanbul_park.{kind}"))).map_err(|e| format!("{}/istanbul_park.{kind}: {e}", dir.display()));
    let files = (|| Ok::<_, String>((read("lctg")?, read("lctw")?, read("track_data.json")?)))();
    let (lctg, lctw, json) = match files {
        Ok(f) => f,
        Err(why) => {
            assert!(std::env::var("LC_TRACK_REQUIRE_ISTANBUL").as_deref() != Ok("1"), "Istanbul Park files required: {why}");
            println!("SKIP  Istanbul Park files not here ({why})");
            return None;
        }
    };
    let data: Value = serde_json::from_slice(&json).unwrap();
    let f = |v: &Value| v.as_f64().unwrap();
    let samples: Vec<CenterlineSample> = data["samples"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| CenterlineSample {
            x: f(&s["p"][0]),
            y: f(&s["p"][1]),
            z: f(&s["p"][2]),
            width: f(&s["w"]),
            bank_rad: f(&s["b"]),
            kerb_l: s["kL"].as_u64() == Some(1),
            kerb_r: s["kR"].as_u64() == Some(1),
        })
        .collect();
    let track = AiTrack::from_centerline(&samples, f(&data["metadata"]["lengthMeters"])).unwrap();
    Some(Circuit { lctg, lctw, data, track })
}

/// The wheel's torque, every step, of an AI-driven AMG GT3 from [`START_S_M`] for [`SECONDS`].
fn ffb_trace(c: &Circuit, model: PhysicsModel) -> Vec<f64> {
    let ro: Vec<f64> = c.data["samples"].as_array().unwrap().iter().map(|s| s["roGt3"].as_f64().unwrap()).collect();
    let grip = c.data["metadata"]["racingLineGt3"]["planGrip"].as_f64().unwrap();
    let plan = Arc::new(DrivePlan::new(&c.track, &resample_periodic(&ro, &c.track), CarLimits::new(GgvTable::for_model("amg-gt3").unwrap(), grip)));
    let mut w = SimWorld::on_flat_ground().with_physics_model(model);
    w.load_track_lctg(&c.lctg).unwrap();
    w.load_walls_lctw(&c.lctw).unwrap();
    w.set_air_density(circuit_air_density_at(c.data["metadata"]["baseAltitudeM"].as_f64().unwrap(), 27.0));
    w.load_ai_track(c.track.clone());
    let t = w.ai_track().unwrap();
    let (x, y, z) = t.world_pos(START_S_M, sample_grid(&plan.n, START_S_M, plan.ds));
    let (yaw, v0) = (t.heading_rad(START_S_M), sample_grid(&plan.v_expected, START_S_M, plan.ds).min(40.0));
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, y, z, yaw, v0).unwrap();
    w.enable_ai_driver(0, plan, AiDriverConfig::default()).unwrap();
    let inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let steps = (SECONDS / DT) as usize;
    let mut out = Vec::with_capacity(steps);
    for _ in 0..steps {
        w.step_500hz(&inputs);
        out.push(w.cars()[0].vehicle.telemetry.ffb_torque_norm);
    }
    out
}

/// A second-order section (the audio cookbook's), run over `x`.
struct Biquad {
    b: [f64; 3],
    a: [f64; 2],
}

impl Biquad {
    /// High-pass, Butterworth, `fc` Hz.
    fn high_pass(fc: f64) -> Self {
        let w0 = std::f64::consts::TAU * fc * DT;
        let (alpha, c) = (det64::sin(w0) / std::f64::consts::SQRT_2, det64::cos(w0));
        let a0 = 1.0 + alpha;
        Self { b: [(1.0 + c) / (2.0 * a0), -(1.0 + c) / a0, (1.0 + c) / (2.0 * a0)], a: [-2.0 * c / a0, (1.0 - alpha) / a0] }
    }

    /// Low-pass, Butterworth, `fc` Hz.
    fn low_pass(fc: f64) -> Self {
        let w0 = std::f64::consts::TAU * fc * DT;
        let (alpha, c) = (det64::sin(w0) / std::f64::consts::SQRT_2, det64::cos(w0));
        let a0 = 1.0 + alpha;
        Self { b: [(1.0 - c) / (2.0 * a0), (1.0 - c) / a0, (1.0 - c) / (2.0 * a0)], a: [-2.0 * c / a0, (1.0 - alpha) / a0] }
    }

    fn run(&self, x: &[f64]) -> Vec<f64> {
        let (mut x1, mut x2, mut y1, mut y2) = (0.0, 0.0, 0.0, 0.0);
        x.iter()
            .map(|&x0| {
                let y0 = self.b[0] * x0 + self.b[1] * x1 + self.b[2] * x2 - self.a[0] * y1 - self.a[1] * y2;
                (x2, x1, y2, y1) = (x1, x0, y1, y0);
                y0
            })
            .collect()
    }
}

/// `x` through each section in turn.
fn filter(x: &[f64], sections: &[Biquad]) -> Vec<f64> {
    sections.iter().fold(x.to_vec(), |y, s| s.run(&y))
}

/// Root mean square of `x` after [`SETTLE_S`].
fn rms(x: &[f64]) -> f64 {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let tail = &x[(SETTLE_S / DT) as usize..];
    #[allow(clippy::cast_precision_loss)]
    let n = tail.len() as f64;
    (tail.iter().map(|v| v * v).sum::<f64>() / n).sqrt()
}

#[test]
fn v4_steering_torque_over_a_real_road_is_no_rougher_than_v3() {
    let Some(c) = circuit() else { return };
    let v3 = ffb_trace(&c, PhysicsModel::V3);
    let v4 = ffb_trace(&c, PhysicsModel::V4);
    // 30-120 Hz: two high-pass and two low-pass sections (fourth order each side); below 12 Hz: two low-pass
    let band = [Biquad::high_pass(30.0), Biquad::high_pass(30.0), Biquad::low_pass(120.0), Biquad::low_pass(120.0)];
    let low = [Biquad::low_pass(12.0), Biquad::low_pass(12.0)];
    let (b3, b4) = (rms(&filter(&v3, &band)), rms(&filter(&v4, &band)));
    let (l3, l4) = (rms(&filter(&v3, &low)), rms(&filter(&v4, &low)));
    println!("30-120 Hz rms: V3 {b3:.4}, V4 {b4:.4} (x{:.2}); below 12 Hz: V3 {l3:.4}, V4 {l4:.4} (x{:.2})", b4 / b3, l4 / l3);
    assert!(b4 <= 1.5 * b3, "V4's 30-120 Hz steering torque {b4:.4} is over 1.5 x the V3's {b3:.4}");
    assert!((l4 / l3 - 1.0).abs() <= 0.2, "V4's steering torque below 12 Hz {l4:.4} is not within 20 % of the V3's {l3:.4}");
}
