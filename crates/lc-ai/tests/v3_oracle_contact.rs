//! The fourth locked `.lcv3` oracle, `ai_race_contact`: the player and seven AI cars on Istanbul Park's back straight,
//! the player running into the car ahead.
//!
//! What this checks, and what it cannot yet:
//!
//! * the fixture is the one the manifest locks, 8 cars × 750 frames × 84 channels, and the contact fingerprints the
//!   manifest records (first contact at frame 299 between YOU and AIC, closing speed, each car's change of velocity
//!   over frames 289..319, 15 contact incidents) are what the trace itself shows;
//! * the Istanbul Park colliders (`target/lc-track-oracle`, or `$LC_TRACK_ORACLE_DIR`) are the ones the TS used;
//!   with `LC_TRACK_REQUIRE_ISTANBUL=1` a missing or stale blob fails the test, otherwise it is skipped;
//! * a best-effort replay of the recorded inputs through [`SimWorld`] on those colliders, with each car's causal
//!   stage errors and first divergence printed.
//!
//! The replay does not pass and does not claim to: the oracle's cars are stepped by `F12026CarSim` /
//! `AiOpponentField`, which feed `VehiclePhysics` values the trace does not record and this workspace does not port
//! yet (a dump of the TS run lists them): each car's placement on the circuit spline (`teleportToDistance`), its race
//! fuel (`raceStartFuel`), the aero wake of the cars ahead (cars 0-6 from frame 1), the track evolution and track
//! temperature (every car from frame 1), the autopilot's per-wheel brake scaling (cars 2-4), DRS presses (cars 1, 5,
//! 6, 7; `in_drs_press` is recorded as false) and an energy-mode switch (cars 2-4 at frame 300).
//!
//! It runs the oracle's car (the fleet's `f12026-car` config, outside git like the colliders; 35 kg of fuel makes
//! the 804 kg the TS cars weighed) and starts each car from its recorded frame-0 position, heading and speed, as
//! `reset()` places a car: settled, without the recorded pitch, roll, wheel speeds or suspension state. So every car
//! parts from the trace at frame 1, and the stage errors it prints are a best-effort measure, not attributable to any
//! one missing input. The contact physics itself is proven bit-exact against this scenario's own contacts in
//! `obb_damage_control_ts.rs`.

use std::path::{Path, PathBuf};

use lc_ai::damage::DamageLevel;
use lc_ai::{CarSlot, Ground, MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_oracle::{DiffReport, Lcv3Trace, Stage, Tolerance, diff_traces, verify_manifest};
use lc_sim::config::CarPhysicsConfig;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::collider::TrackColliderQuery;
use lc_track::walls::TrackWallQuery;
use sha2::{Digest, Sha256};

const ID: &str = "ai_race_contact";
const DT: f64 = 0.002;
const CARS: usize = 8;
const FRAMES: usize = 750;
/// The air the oracle's cars ran in (Istanbul Park's altitude and the session's weather), as the TS field set it:
/// read off the cars in a dump of the TS run, not recorded in the trace.
const AIR_DENSITY: f64 = 1.206_571_113_123_999_1;
const AMBIENT_C: f64 = 27.509_675_520_414_792;
/// The collider blobs `gen_collider.mts istanbul` wrote: kind, bytes, SHA-256 (as `lc-track`'s Istanbul test locks them).
const BLOBS: [(&str, usize, &str); 2] = [
    ("lctg", 8_561_912, "27dd77aaf17e999fd2d7515f80781449da29f06dbc2228af6102279ff42b9eba"),
    ("lctw", 619_296, "5ae293172fbb24c8a035734a543b0a8a835eeab6d671a5ebdd010c854f77c43e"),
];

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tests/oracle-fixtures")
}

fn blob_dir() -> PathBuf {
    std::env::var_os("LC_TRACK_ORACLE_DIR").map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-track-oracle")), PathBuf::from)
}

fn load_blob(dir: &Path, (kind, len, sha): (&str, usize, &str)) -> Result<Vec<u8>, String> {
    let path = dir.join(format!("istanbul_park.{kind}"));
    let bytes = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let digest: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if bytes.len() != len || digest != sha {
        return Err(format!("{} is not the Istanbul Park collider the oracle used ({} bytes, sha256 {digest})", path.display(), bytes.len()));
    }
    Ok(bytes)
}

/// The manifest's entry for this scenario.
fn manifest_entry() -> serde_json::Value {
    let text = std::fs::read_to_string(fixtures().join("manifest.sha256.json")).unwrap();
    let m: serde_json::Value = serde_json::from_str(&text).unwrap();
    m["scenarios"].as_array().unwrap().iter().find(|s| s["file"] == format!("{ID}.lcv3")).cloned().expect("manifest names ai_race_contact.lcv3")
}

fn f(v: &serde_json::Value) -> f64 {
    v.as_f64().unwrap()
}

/// `r6`: the exporter's rounding to six decimals.
fn r6(x: f64) -> f64 {
    (x * 1e6).round() / 1e6
}

fn vel(t: &Lcv3Trace, frame: usize, car: usize) -> [f64; 3] {
    let c = |n: &str| t.channel_index(n).unwrap();
    [t.get(frame, car, c("vel_x")), t.get(frame, car, c("vel_y")), t.get(frame, car, c("vel_z"))]
}

/// The contact fingerprints the manifest records, recomputed from the trace.
#[test]
fn manifest_and_contact_fingerprints() {
    let report = verify_manifest(fixtures().join("manifest.sha256.json")).unwrap();
    assert!(report.all_ok(), "fixtures differ from their manifest");
    let t = Lcv3Trace::from_file(fixtures().join(format!("{ID}.lcv3"))).unwrap();
    let h = &t.header;
    assert_eq!((h.car_count, h.frame_count, h.channel_count, h.scenario_id.as_str()), (CARS, FRAMES, 84, ID));
    let fp = &manifest_entry()["fingerprints"];
    let order: Vec<&str> = fp["carOrder"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
    assert_eq!(order, ["YOU", "AIC", "AI2", "AI3", "AI4", "AI5", "AI6", "AI7"]);

    let frame = usize::try_from(fp["contactFrame"].as_u64().unwrap()).unwrap();
    assert_eq!(frame, 299);
    assert_eq!(fp["contactCars"], serde_json::json!(["YOU", "AIC"]));
    let window = fp["contactDeltaVWindowFrames"].as_array().unwrap();
    let (w0, w1) = (usize::try_from(window[0].as_u64().unwrap()).unwrap(), usize::try_from(window[1].as_u64().unwrap()).unwrap());
    assert_eq!((w0, w1), (frame - 10, frame + 20));
    let dv = |car: usize| {
        let (a, b) = (vel(&t, w0, car), vel(&t, w1, car));
        let d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        r6(det64::sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]))
    };
    let (dv_you, dv_aic) = (dv(0), dv(1));
    println!(
        "{ID}: first contact frame {frame} (YOU, AIC), closing {} m/s, delta-V YOU {dv_you} m/s, AIC {dv_aic} m/s over frames {w0}..{w1}, {} contact incidents",
        f(&fp["contactClosingSpeedMs"]),
        fp["contactIncidents"]
    );
    assert_eq!(dv_you, f(&fp["contactDeltaVMs"]["YOU"]));
    assert_eq!(dv_aic, f(&fp["contactDeltaVMs"]["AIC"]));
    assert_eq!(f(&fp["contactClosingSpeedMs"]), 19.777_446);
    assert_eq!(fp["contactIncidents"], 15);

    // The cars close before the frame and part after it: YOU and AIC are nearest at about the contact
    let gap = |fr: usize| {
        let c = |n: &str| t.channel_index(n).unwrap();
        let (dx, dz) = (t.get(fr, 0, c("pos_x")) - t.get(fr, 1, c("pos_x")), t.get(fr, 0, c("pos_z")) - t.get(fr, 1, c("pos_z")));
        det64::sqrt(dx * dx + dz * dz)
    };
    println!("{ID}: YOU-AIC centre gap {:.3} m at frame 0, {:.3} m at {frame}, {:.3} m at {}", gap(0), gap(frame), gap(w1), w1);
    // Centre to centre: nose to tail is about one car length (5.1 m)
    assert!(gap(0) > 15.0 && gap(frame) < 5.5, "the trace's cars do not close on each other");
}

/// Column indices `record()` writes.
struct Cols {
    seg: usize,
    t_s: usize,
    inputs: [usize; 5],
    named: Vec<(usize, String)>,
    wheel0: usize,
    stride: usize,
}

impl Cols {
    fn of(t: &Lcv3Trace) -> Self {
        let c = |n: &str| t.channel_index(n).unwrap_or_else(|| panic!("channel {n} missing"));
        let wheel0 = c("lf_slip_ratio");
        let stride = c("rf_slip_ratio") - wheel0;
        let named = t
            .header
            .channels
            .iter()
            .enumerate()
            .filter(|(i, n)| !n.starts_with("in_") && n.as_str() != "seg" && n.as_str() != "t_s" && !(wheel0..wheel0 + 4 * stride).contains(i))
            .map(|(i, n)| (i, n.clone()))
            .collect();
        Self { seg: c("seg"), t_s: c("t_s"), inputs: ["in_throttle", "in_brake", "in_steer", "in_water_mm", "in_drs_press"].map(c), named, wheel0, stride }
    }
}

/// One car's frame, as the exporter's `record()` writes it.
fn record(rec: &mut [f64], cols: &Cols, v: &VehiclePhysics, t_s: f64, inp: [f64; 5], prev: [f64; 3]) {
    rec.fill(0.0);
    for (i, name) in &cols.named {
        rec[*i] = match name.as_str() {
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
            "drs_open" => f64::from(u8::from(v.telemetry.drs_open)),
            "downforce_n" => v.telemetry.downforce_n,
            "drag_n" => v.telemetry.drag_n,
            #[allow(clippy::cast_precision_loss)]
            "substeps" => v.active_substeps() as f64,
            "lod_tier" => {
                if v.ai_lite_physics {
                    f64::from(v.ai_lod_tier)
                } else {
                    1.0
                }
            }
            other => panic!("channel {other} not recorded"),
        };
    }
    rec[cols.seg] = 0.0;
    rec[cols.t_s] = t_s;
    for (k, &i) in cols.inputs.iter().enumerate() {
        rec[i] = inp[k];
    }
    for (i, w) in v.wheels.iter().enumerate() {
        let o = cols.wheel0 + i * cols.stride;
        rec[o..o + 11].copy_from_slice(&[
            w.slip_ratio,
            w.slip_angle_rad,
            w.fx,
            w.fy,
            w.fz,
            w.mz,
            w.compression,
            w.compression_vel,
            w.suspension_force,
            w.omega,
            w.grip_state,
        ]);
    }
}

/// The field's slot of trace car `k`: the AI cars first, then the player, as `AiOpponentField` orders `cars`.
const fn slot_of(k: usize) -> usize {
    (k + CARS - 1) % CARS
}

/// The fuel that brings the profile car's 769 kg to the 804 kg the TS cars weighed (kg).
const RACE_FUEL_KG: f64 = 35.0;

/// The oracle's car, `F12026_SIM_PROFILE`'s config as the fleet export wrote it.
fn profile_car() -> Result<CarPhysicsConfig, String> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), PathBuf::from)
        .join("fleet/f12026-car.json");
    let json = std::fs::read_to_string(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    CarPhysicsConfig::from_json_str(&json).map_err(|e| format!("{}: {e:?}", dir.display()))
}

/// The replay; `None` when the Istanbul Park blobs or the fleet's car are not here (and not required).
fn replay(expected: &Lcv3Trace) -> Option<Lcv3Trace> {
    let config = match profile_car() {
        Ok(c) => c,
        Err(why) => {
            assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "the fleet's f12026-car required: {why}");
            println!("SKIP  {ID} replay: the fleet's f12026-car not here ({why}); run crates/lc-sim/tests/oracle/gen_sim.mts with a fleet directory");
            return None;
        }
    };
    let dir = blob_dir();
    let blobs: Result<Vec<Vec<u8>>, String> = BLOBS.iter().map(|&b| load_blob(&dir, b)).collect();
    let blobs = match blobs {
        Ok(b) => b,
        Err(why) => {
            assert!(std::env::var("LC_TRACK_REQUIRE_ISTANBUL").as_deref() != Ok("1"), "Istanbul Park blobs required: {why}");
            println!("SKIP  {ID} replay: Istanbul Park blobs not here ({why}); run crates/lc-track/tests/oracle/gen_collider.mts istanbul");
            return None;
        }
    };
    let ground = TrackColliderQuery::from_lctg_bytes(&blobs[0]).unwrap();
    let walls = TrackWallQuery::from_lctw_bytes(&blobs[1]).unwrap();
    let cols = Cols::of(expected);
    let ch = |n: &str| expected.channel_index(n).unwrap();
    let codes = ["YOU", "AIC", "AI2", "AI3", "AI4", "AI5", "AI6", "AI7"];

    let mut world = SimWorld::new(
        Ground::Collider(std::sync::Arc::new(TrackColliderQuery::from_lctg_bytes(&blobs[0]).unwrap())),
        Some(TrackWallQuery::from_lctw_bytes(&blobs[1]).unwrap()),
    )
    .with_physics_model(lc_sim::PhysicsModel::V3);
    for slot in 0..CARS {
        let k = (slot + 1) % CARS;
        let mut options = VehiclePhysicsOptions::new(config.clone());
        options.air_density = Some(AIR_DENSITY);
        options.ambient_c = Some(AMBIENT_C);
        options.model = lc_sim::PhysicsModel::V3;
        let mut v = VehiclePhysics::new(options);
        v.set_fuel_mass(RACE_FUEL_KG);
        v.refresh_static_geometry();
        assert_eq!(v.total_mass_kg, 804.0, "the oracle's cars weighed 804 kg");
        // The recorded frame-0 pose: heading from the body's forward axis, speed along it
        let (qx, qy, qz, qw) = (expected.get(0, k, ch("quat_x")), expected.get(0, k, ch("quat_y")), expected.get(0, k, ch("quat_z")), expected.get(0, k, ch("quat_w")));
        let (fx, fz) = (2.0 * (qx * qz + qw * qy), 1.0 - 2.0 * (qx * qx + qy * qy));
        let yaw = det64::atan2(fx, fz);
        v.reset(expected.get(0, k, ch("pos_x")), expected.get(0, k, ch("pos_z")), yaw, expected.get(0, k, ch("speed_ms")), false, &ground, Some(&walls));
        let mut car = CarSlot::new(v, codes[k], k != 0, DamageLevel::Full);
        // The recorded inputs are what `VehiclePhysics` was given, the AI's overrides included
        car.control = None;
        world.add_car(car).unwrap();
    }
    world.start_race(7, 1);

    let (n, per_frame) = (expected.header.channel_count, CARS * expected.header.channel_count);
    let mut data = vec![0.0; expected.data.len()];
    data[..per_frame].copy_from_slice(&expected.data[..per_frame]);
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    for fr in 1..FRAMES {
        let mut prev = [[0.0; 3]; CARS];
        let mut inp = [[0.0; 5]; CARS];
        for k in 0..CARS {
            let v = &world.cars()[slot_of(k)].vehicle;
            prev[k] = [v.velocity.x, v.velocity.y, v.velocity.z];
            inp[k] = cols.inputs.map(|i| expected.get(fr, k, i));
            inputs[slot_of(k)] = VehicleInputs { throttle: inp[k][0], brake: inp[k][1], steer: inp[k][2], drs: Some(inp[k][4] != 0.0), ..Default::default() };
        }
        world.step_500hz(&inputs);
        for k in 0..CARS {
            let o = fr * per_frame + k * n;
            #[allow(clippy::cast_precision_loss)]
            let t_s = (fr + 1) as f64 * DT;
            record(&mut data[o..o + n], &cols, &world.cars()[slot_of(k)].vehicle, t_s, inp[k], prev[k]);
        }
    }
    match world.incidents().next() {
        Some(i) => println!(
            "{ID}: replay's first contact at frame {} between {} and {}, closing {:.6} m/s, {} contact incidents (the oracle: frame 299, YOU and AIC, 19.777446 m/s, 15)",
            i.step,
            world.cars()[usize::from(i.a)].code(),
            world.cars()[usize::from(i.b)].code(),
            i.impact_ms,
            world.incident_count()
        ),
        None => println!("{ID}: the replay has no contact (the oracle: frame 299, YOU and AIC, 19.777446 m/s, 15 incidents)"),
    }
    Some(Lcv3Trace { header: expected.header.clone(), data })
}

fn stage_report(r: &DiffReport) {
    for stage in Stage::ALL {
        let (mut abs, mut rel, mut fails, mut worst) = (0.0f64, 0.0f64, 0u64, "");
        for c in r.channels.iter().filter(|c| c.stage == stage) {
            if c.max_abs_err > abs {
                worst = &c.channel;
            }
            abs = abs.max(c.max_abs_err);
            rel = rel.max(c.max_rel_err);
            fails += c.failures;
        }
        println!("{ID} {stage}: worst abs {abs:.3e} rel {rel:.3e} ({worst}), {fails} outside");
    }
}

/// Each car's first frame and channel outside the tolerance, in causal order.
fn per_car_divergence(expected: &Lcv3Trace, actual: &Lcv3Trace, tol: Tolerance) {
    let channels = &expected.header.channels;
    let mut order: Vec<usize> = (0..channels.len()).collect();
    order.sort_by_key(|&i| (lc_oracle::stage_of(&channels[i]).unwrap_or(Stage::Meta), i));
    for k in 0..CARS {
        let hit = (1..FRAMES).find_map(|fr| {
            order.iter().find_map(|&c| {
                let (e, a) = (expected.get(fr, k, c), actual.get(fr, k, c));
                let d = (e - a).abs();
                (d > tol.abs && d > tol.rel * e.abs()).then(|| (fr, channels[c].clone(), e, a))
            })
        });
        match hit {
            Some((fr, c, e, a)) => println!("{ID} car {k}: first divergence frame {fr} {c} ({}): expected {e} actual {a}", lc_oracle::stage_of(&c).unwrap_or(Stage::Meta)),
            None => println!("{ID} car {k}: within tolerance on every frame"),
        }
    }
}

/// The best-effort replay and where it parts from the trace. Not a pass/fail on the trace: see the module notes.
#[test]
fn replay_fingerprint() {
    let expected = Lcv3Trace::from_file(fixtures().join(format!("{ID}.lcv3"))).unwrap();
    let Some(actual) = replay(&expected) else { return };
    let tol = Tolerance::default();
    let report = diff_traces(&expected, &actual, tol).unwrap();
    stage_report(&report);
    per_car_divergence(&expected, &actual, tol);
    if let Some(d) = &report.first_divergence {
        println!(
            "{ID} FIRST DIVERGENCE frame {} car {} {} {}: expected {} actual {} (abs {:.3e} rel {:.3e})",
            d.frame, d.car, d.stage, d.channel, d.expected, d.actual, d.abs_err, d.rel_err
        );
    }
    println!(
        "{ID}: NOT PASSED: a best-effort replay; it starts from reset() at the recorded frame-0 pose and lacks the field's spline placement, aero wake, track evolution and temperature, brake scaling, DRS presses and energy mode, none of them in the trace"
    );
    assert_eq!(report.frames, FRAMES);
    assert_eq!(report.cars, CARS);
}
