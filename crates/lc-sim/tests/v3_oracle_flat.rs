//! The flat-ground `.lcv3` oracle: the Rust stepper replays the recorded inputs of `gt3_valencia_motec`,
//! `lc26_standing_aero` and `wet_aquaplaning` (`scripts/oracle/export-v3-traces.ts`) and records every channel as its
//! `record()` does; every channel must match the TS within the default tolerance (abs 1e-6, rel 1e-5).

use std::path::PathBuf;

use lc_oracle::{DiffReport, Lcv3Trace, Stage, Tolerance, diff_traces, verify_manifest};
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::FlatGroundQuery;

/// `RHO`: sea-level air.
const AIR_DENSITY: f64 = 1.2;
/// `LCV3_FIXED_DT_S`.
const DT: f64 = 0.002;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tests/oracle-fixtures")
}

/// One scenario: its car, fuel, tyre temperature after each placement, and each segment's start speed.
struct Scenario {
    id: &'static str,
    config: fn() -> CarPhysicsConfig,
    fuel_kg: f64,
    tyre_temp_c: Option<f64>,
    v0_ms: &'static [f64],
}

/// `flatCar`: a car on flat ground at sea-level air, placed at the origin heading +Z at `v0`.
fn flat_car(s: &Scenario, v0: f64, ground: &FlatGroundQuery) -> VehiclePhysics {
    let mut options = VehiclePhysicsOptions::new((s.config)());
    options.air_density = Some(AIR_DENSITY);
    // The oracle is the TypeScript sim's: V3
    options.model = lc_sim::PhysicsModel::V3;
    let mut car = VehiclePhysics::new(options);
    if s.fuel_kg != 0.0 {
        car.set_fuel_mass(s.fuel_kg);
        car.refresh_static_geometry();
    }
    car.reset(0.0, 0.0, 0.0, v0, false, ground, None);
    if let Some(t) = s.tyre_temp_c {
        car.set_uniform_tyre_temps(t);
    }
    car
}

/// Column indices of the trace's channels.
struct Columns {
    seg: usize,
    t_s: usize,
    in_throttle: usize,
    in_brake: usize,
    in_steer: usize,
    in_water_mm: usize,
    in_drs_press: usize,
    named: Vec<(usize, &'static str)>,
    wheel0: usize,
    wheel_stride: usize,
}

const NAMED: [&str; 33] = [
    "pos_x",
    "pos_y",
    "pos_z",
    "quat_x",
    "quat_y",
    "quat_z",
    "quat_w",
    "vel_x",
    "vel_y",
    "vel_z",
    "angvel_x",
    "angvel_y",
    "angvel_z",
    "accel_x",
    "accel_y",
    "accel_z",
    "lon_g",
    "lat_g",
    "speed_ms",
    "ffb_torque_norm",
    "lf_mz_rack_nm",
    "rf_mz_rack_nm",
    "lf_mz_twist_rack_nm",
    "rf_mz_twist_rack_nm",
    "lf_gyro_steer_nm",
    "rf_gyro_steer_nm",
    "gear",
    "rpm",
    "drs_open",
    "downforce_n",
    "drag_n",
    "substeps",
    "lod_tier",
];

impl Columns {
    fn of(t: &Lcv3Trace) -> Self {
        let c = |n: &str| t.channel_index(n).unwrap_or_else(|| panic!("channel {n} missing"));
        let wheel0 = c("lf_slip_ratio");
        Self {
            seg: c("seg"),
            t_s: c("t_s"),
            in_throttle: c("in_throttle"),
            in_brake: c("in_brake"),
            in_steer: c("in_steer"),
            in_water_mm: c("in_water_mm"),
            in_drs_press: c("in_drs_press"),
            named: NAMED.iter().map(|&n| (c(n), n)).collect(),
            wheel0,
            wheel_stride: c("rf_slip_ratio") - wheel0,
        }
    }
}

/// `record()`: one frame of one car into `rec` (every channel of the trace's layout).
#[allow(clippy::too_many_arguments)]
fn record(rec: &mut [f64], cols: &Columns, v: &VehiclePhysics, seg: f64, t_s: f64, inp: [f64; 5], prev: [f64; 3]) {
    rec.fill(0.0);
    for &(i, name) in &cols.named {
        rec[i] = match name {
            "pos_x" => v.position.x,
            "pos_y" => v.position.y,
            "pos_z" => v.position.z,
            "quat_x" => v.quaternion.x,
            "quat_y" => v.quaternion.y,
            "quat_z" => v.quaternion.z,
            "quat_w" => v.quaternion.w,
            "vel_x" => v.velocity.x,
            "vel_y" => v.velocity.y,
            "vel_z" => v.velocity.z,
            "angvel_x" => v.angular_velocity.x,
            "angvel_y" => v.angular_velocity.y,
            "angvel_z" => v.angular_velocity.z,
            "accel_x" => (v.velocity.x - prev[0]) / DT,
            "accel_y" => (v.velocity.y - prev[1]) / DT,
            "accel_z" => (v.velocity.z - prev[2]) / DT,
            "lon_g" => v.telemetry.lon_g,
            "lat_g" => v.telemetry.lat_g,
            "speed_ms" => v.speed_ms(),
            "ffb_torque_norm" => v.telemetry.ffb_torque_norm,
            "lf_mz_rack_nm" => v.wheels[0].mz_rack,
            "rf_mz_rack_nm" => v.wheels[1].mz_rack,
            "lf_mz_twist_rack_nm" => v.wheels[0].mz_twist_rack,
            "rf_mz_twist_rack_nm" => v.wheels[1].mz_twist_rack,
            "lf_gyro_steer_nm" => v.wheels[0].gyro_steer_nm,
            "rf_gyro_steer_nm" => v.wheels[1].gyro_steer_nm,
            "gear" => f64::from(v.gear),
            "rpm" => v.telemetry.rpm,
            "drs_open" => {
                if v.telemetry.drs_open {
                    1.0
                } else {
                    0.0
                }
            }
            "downforce_n" => v.telemetry.downforce_n,
            "drag_n" => v.telemetry.drag_n,
            "substeps" => v.active_substeps() as f64,
            "lod_tier" => {
                if v.ai_lite_physics {
                    f64::from(v.ai_lod_tier)
                } else {
                    1.0
                }
            }
            _ => 0.0,
        };
    }
    rec[cols.seg] = seg;
    rec[cols.t_s] = t_s;
    rec[cols.in_throttle] = inp[0];
    rec[cols.in_brake] = inp[1];
    rec[cols.in_steer] = inp[2];
    rec[cols.in_water_mm] = inp[3];
    rec[cols.in_drs_press] = inp[4];
    for (i, w) in v.wheels.iter().enumerate() {
        let o = cols.wheel0 + i * cols.wheel_stride;
        rec[o] = w.slip_ratio;
        rec[o + 1] = w.slip_angle_rad;
        rec[o + 2] = w.fx;
        rec[o + 3] = w.fy;
        rec[o + 4] = w.fz;
        rec[o + 5] = w.mz;
        rec[o + 6] = w.compression;
        rec[o + 7] = w.compression_vel;
        rec[o + 8] = w.suspension_force;
        rec[o + 9] = w.omega;
        rec[o + 10] = w.grip_state;
    }
}

/// Replays a scenario's recorded inputs, a fresh car at each new segment, recording each frame.
fn replay(s: &Scenario, expected: &Lcv3Trace) -> Lcv3Trace {
    let h = &expected.header;
    assert_eq!(h.car_count, 1, "{}: one car", s.id);
    let n = h.channel_count;
    let cols = Columns::of(expected);
    let ground = FlatGroundQuery::new(0.0);
    let env = VehicleEnv::ground(&ground);
    let mut data = vec![0.0; h.frame_count * n];
    let mut car: Option<VehiclePhysics> = None;
    let mut seg_now = f64::NAN;
    let mut seg_index = 0usize;
    let mut seg_frame = 0usize;
    for f in 0..h.frame_count {
        let row = &expected.data[f * n..(f + 1) * n];
        let seg = row[cols.seg];
        if seg != seg_now {
            if !seg_now.is_nan() {
                seg_index += 1;
            }
            seg_now = seg;
            seg_frame = 0;
            car = Some(flat_car(s, s.v0_ms[seg_index], &ground));
        }
        let c = car.as_mut().expect("a car per segment");
        let inp = [row[cols.in_throttle], row[cols.in_brake], row[cols.in_steer], row[cols.in_water_mm], row[cols.in_drs_press]];
        let prev = [c.velocity.x, c.velocity.y, c.velocity.z];
        c.water_mm = inp[3];
        let vin = VehicleInputs { throttle: inp[0], brake: inp[1], steer: inp[2], drs: Some(inp[4] != 0.0), ..Default::default() };
        c.step(DT, &vin, &env);
        seg_frame += 1;
        record(&mut data[f * n..(f + 1) * n], &cols, c, seg, seg_frame as f64 * DT, inp, prev);
    }
    assert_eq!(seg_index + 1, s.v0_ms.len(), "{}: segments", s.id);
    Lcv3Trace { header: h.clone(), data }
}

/// The worst abs / rel error of each causal stage.
fn stage_report(id: &str, r: &DiffReport) {
    for stage in Stage::ALL {
        let (mut abs, mut rel, mut fails) = (0.0f64, 0.0f64, 0u64);
        let mut worst = "";
        for c in r.channels.iter().filter(|c| c.stage == stage) {
            if c.max_abs_err > abs {
                worst = &c.channel;
            }
            abs = abs.max(c.max_abs_err);
            rel = rel.max(c.max_rel_err);
            fails += c.failures;
        }
        println!("{id} {stage}: worst abs {abs:.3e} rel {rel:.3e} ({worst}), {fails} outside");
    }
    if let Some(d) = &r.first_divergence {
        println!(
            "{id} FIRST DIVERGENCE frame {} {} {}: expected {} actual {} (abs {:.3e} rel {:.3e})",
            d.frame, d.stage, d.channel, d.expected, d.actual, d.abs_err, d.rel_err
        );
    }
}

fn check(s: &Scenario) {
    let expected = Lcv3Trace::from_file(fixtures().join(format!("{}.lcv3", s.id))).unwrap();
    let actual = replay(s, &expected);
    let report = diff_traces(&expected, &actual, Tolerance::default()).unwrap();
    stage_report(s.id, &report);
    assert!(report.passed(), "{}: diverges from the TS oracle", s.id);
}

#[test]
fn manifest_matches() {
    let report = verify_manifest(fixtures().join("manifest.sha256.json")).unwrap();
    assert!(report.all_ok(), "fixtures differ from their manifest");
}

#[test]
fn gt3_valencia_motec() {
    check(&Scenario {
        id: "gt3_valencia_motec",
        config: CarPhysicsConfig::amg_gt3,
        fuel_kg: 25.0,
        tyre_temp_c: Some(77.0),
        v0_ms: &[117.0 / 3.6, 189.0 / 3.6, 63.0 / 3.6],
    });
}

#[test]
fn lc26_standing_aero() {
    check(&Scenario { id: "lc26_standing_aero", config: CarPhysicsConfig::lc26_tuned, fuel_kg: 50.0, tyre_temp_c: None, v0_ms: &[0.0, 250.0 / 3.6] });
}

#[test]
fn wet_aquaplaning() {
    check(&Scenario { id: "wet_aquaplaning", config: CarPhysicsConfig::lc26_tuned, fuel_kg: 50.0, tyre_temp_c: None, v0_ms: &[320.0 / 3.6] });
}
