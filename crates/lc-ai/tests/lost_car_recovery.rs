//! A car that leaves the world is put back and the world steps on (`recoverIfLost` of `F12026CarSim`).
//!
//! A car driven off the edge of the ground falls with nothing under it; a car whose integration blew up has a state
//! that is not a number. Neither may panic the world (the AI track's projection of a NaN place once indexed its grid
//! at `usize::MAX`) or reach the cars around it: the lost car is put back on the AI track's centre at its last lap
//! distance, stopped, and the others step as they would have without it.
//!
//! The ground is the synthetic collider of `lc-track`'s oracle (`tests/oracle/collider_synth.txt`, read where it is):
//! a pad about 60 m by 40 m, x 0..60 and z 0..40, with an AI track that circles inside it.

use std::sync::Arc;

use lc_ai::driver::AiDriverConfig;
use lc_ai::planner::{CarLimits, DrivePlan, GgvTable};
use lc_ai::spline::{AiTrack, CenterlineSample};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
use lc_sim::vehicle::VehicleInputs;
use lc_track::{GroundHit, GroundQuery, TrackColliderQuery};

/// The circle the AI track runs: centre (x, z) and radius (m), inside the pad.
const CENTRE: (f64, f64) = (30.0, 20.0);
const RADIUS_M: f64 = 12.0;
/// 6 s at 500 Hz.
const STEPS: u32 = 3000;

fn synth_lctg() -> Vec<u8> {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../lc-track/tests/oracle/collider_synth.txt")).unwrap();
    let b64 = text.lines().find_map(|l| l.strip_prefix("lctg ")).expect("an lctg record");
    decode_base64(b64)
}

fn decode_base64(s: &str) -> Vec<u8> {
    let value = |c: u8| -> u32 {
        u32::from(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => panic!("not base64: {c}"),
        })
    };
    let digits: Vec<u8> = s.bytes().filter(|&c| c != b'=').collect();
    let mut out = Vec::with_capacity(digits.len() * 3 / 4);
    for chunk in digits.chunks(4) {
        let mut n = 0u32;
        for (i, &c) in chunk.iter().enumerate() {
            n |= value(c) << (18 - 6 * i);
        }
        for i in 0..chunk.len() - 1 {
            out.push(((n >> (16 - 8 * i)) & 0xff) as u8);
        }
    }
    out
}

/// The AI track: a circle on the pad, its height the ground's.
fn circle(lctg: &[u8]) -> AiTrack {
    let ground = TrackColliderQuery::from_lctg_bytes(lctg).unwrap();
    let m = 64;
    let samples: Vec<CenterlineSample> = (0..m)
        .map(|i| {
            let a = std::f64::consts::TAU * f64::from(i) / f64::from(m);
            let (x, z) = (CENTRE.0 + RADIUS_M * det64::sin(a), CENTRE.1 + RADIUS_M * det64::cos(a));
            let mut hit = GroundHit::default();
            assert!(ground.query(x, z, 1e4, &mut hit), "the circle is on the pad at ({x:.1}, {z:.1})");
            CenterlineSample { x, y: hit.height, z, width: 8.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
        })
        .collect();
    AiTrack::from_centerline(&samples, std::f64::consts::TAU * RADIUS_M).unwrap()
}

struct Run {
    world: SimWorld,
    /// The first step each car was put back on, by slot.
    first_recovery: [Option<u32>; 3],
}

/// The healthy car alone (`others` false), or with the car driven off the pad's far edge and an AI car whose state is
/// made NaN at `NAN_STEP`.
fn run(others: bool) -> Run {
    const NAN_STEP: u32 = 200;
    let lctg = synth_lctg();
    let track = circle(&lctg);
    let mut w = SimWorld::on_flat_ground();
    w.load_track_lctg(&lctg).unwrap();
    w.load_ai_track(track.clone());
    // Slot 0, the healthy car: parked on the brakes in the pad's corner, clear of the circle
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 6.0, 0.0, 6.0, 0.0, 0.0).unwrap();
    if others {
        // Slot 1: 12 m short of the far edge (z 40), heading at it (+z) flat out
        w.spawn_car(1, VEHICLE_CODE_AMG_GT3, 52.0, 0.0, 28.0, 0.0, 0.0).unwrap();
        // Slot 2: an AI car on the circle
        let (x, _, z) = track.world_pos(0.0, 0.0);
        w.spawn_car(2, VEHICLE_CODE_AMG_GT3, x, 0.0, z, track.heading_rad(0.0), 0.0).unwrap();
        let limits = CarLimits::new(GgvTable::for_model("amg-gt3").unwrap(), 0.9);
        let plan = Arc::new(DrivePlan::new(&track, &vec![0.0; track.n], limits));
        w.enable_ai_driver(2, plan, AiDriverConfig::default()).unwrap();
    }
    let mut first_recovery = [None; 3];
    for step in 0..STEPS {
        if others && step == NAN_STEP {
            let v = &mut w.cars_mut()[2].vehicle;
            v.position.x = f64::NAN;
            v.velocity.z = f64::NAN;
        }
        let mut inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
        inputs[0].brake = 1.0;
        // Slot 1 is driven flat out until it is put back, then held on the brakes
        if w.cars().get(1).is_some_and(|c| c.recoveries == 0) {
            inputs[1].throttle = 1.0;
        } else {
            inputs[1].brake = 1.0;
        }
        w.step_500hz(&inputs);
        for (i, c) in w.cars().iter().enumerate() {
            if c.recoveries > 0 && first_recovery[i].is_none() {
                first_recovery[i] = Some(step);
            }
        }
    }
    Run { world: w, first_recovery }
}

#[test]
fn a_car_off_the_edge_or_blown_up_is_put_back_and_the_world_steps_on() {
    let alone = run(false);
    let with = run(true);
    let cars = with.world.cars();
    assert_eq!(cars.len(), 3);
    assert_eq!(with.world.steps(), u64::from(STEPS), "the world stepped on");
    for (i, c) in cars.iter().enumerate() {
        let v = &c.vehicle;
        println!(
            "slot {i}: recoveries {} (first at step {:?}), at ({:.2}, {:.2}, {:.2}), {:.3} m/s",
            c.recoveries,
            with.first_recovery[i],
            v.position.x,
            v.position.y,
            v.position.z,
            v.velocity.length()
        );
        assert!(v.state_is_sane(), "slot {i} ends in a sane state");
    }

    // The car driven off the edge fell and was put back once, on the circle, and stands there on its brakes
    let fell = &cars[1];
    assert_eq!(fell.recoveries, 1, "the car off the edge is put back once");
    let track = with.world.ai_track().unwrap();
    let p = track.project(fell.vehicle.position.x, fell.vehicle.position.z, None);
    assert!(p.lateral_m.abs() < 1.0, "it stands on the AI track's centre ({:.2} m across)", p.lateral_m);
    assert!(fell.vehicle.velocity.length() < 0.05, "it stands still");
    assert!(fell.vehicle.position.y > -1.0 && fell.vehicle.position.y < 2.0, "on the ground, not falling ({:.2} m)", fell.vehicle.position.y);

    // The car made NaN is put back on the step it blew up and drives on
    let blown = &cars[2];
    assert_eq!(blown.recoveries, 1, "the NaN car is put back once");
    assert_eq!(with.first_recovery[2], Some(200), "on the step its state stopped being a number");
    assert!(blown.vehicle.velocity.length() > 1.0, "its AI drives it on after ({:.2} m/s)", blown.vehicle.velocity.length());

    // The healthy car is where it would have been without them
    let (a, b) = (&alone.world.cars()[0].vehicle, &cars[0].vehicle);
    assert_eq!(cars[0].recoveries, 0);
    let (dx, dy, dz) = (a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z);
    let d = (dx * dx + dy * dy + dz * dz).sqrt();
    assert!(d < 1e-6, "the healthy car is not moved by the lost cars ({d:.3e} m)");
    assert!(b.velocity.length() < 0.01);
}

#[test]
fn a_nan_place_projects_onto_the_track() {
    let track = circle(&synth_lctg());
    for hint in [None, Some(10.0), Some(f64::NAN)] {
        for (x, z) in [(f64::NAN, 20.0), (30.0, f64::INFINITY), (f64::NAN, f64::NAN)] {
            let p = track.project(x, z, hint);
            assert!(p.s.is_finite() && p.lateral_m.is_finite(), "({x}, {z}) hint {hint:?}: s {} lateral {}", p.s, p.lateral_m);
            assert!(p.lateral_m.abs() < 1e-6, "a NaN place projects onto the centre");
        }
    }
}

#[test]
fn without_an_ai_track_a_car_off_the_edge_goes_back_to_where_it_last_stood_on_the_ground() {
    let mut w = SimWorld::on_flat_ground();
    w.load_track_lctg(&synth_lctg()).unwrap();
    // 12 m short of the far edge (z 40), heading at it flat out until it is put back, then on the brakes
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 30.0, 0.0, 28.0, 0.0, 0.0).unwrap();
    let mut first = None;
    // 10 s: off the edge by about 4 s, then 6 s more where it was put
    for step in 0..STEPS * 5 / 3 {
        let mut inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
        if w.cars()[0].recoveries == 0 {
            inputs[0].throttle = 1.0;
        } else {
            inputs[0].brake = 1.0;
        }
        w.step_500hz(&inputs);
        if first.is_none() && w.cars()[0].recoveries > 0 {
            first = Some(step);
        }
    }
    let c = &w.cars()[0];
    let v = &c.vehicle;
    println!("recoveries {} (first at step {first:?}), at ({:.2}, {:.2}, {:.2}), {:.3} m/s", c.recoveries, v.position.x, v.position.y, v.position.z, v.velocity.length());
    // Where it last had all four wheels on the pad: at the edge, its front wheels at the brink
    assert_eq!(c.recoveries, 1, "put back once, where it stays");
    assert!(v.state_is_sane());
    assert!(v.wheels[2].grounded && v.wheels[3].grounded, "it stands on the pad");
    assert!(v.position.z > 30.0 && v.position.z < 40.0, "at the edge it went over ({:.2} m)", v.position.z);
    assert!(v.velocity.length() < 0.05, "stopped ({:.3} m/s)", v.velocity.length());
}

/// Puts a NaN somewhere in a car.
type Poison = fn(&mut lc_sim::vehicle::VehiclePhysics);

/// Two cars of `code` rolling on flat ground, the first given a NaN by `poison` after half a second, and a second more.
fn poisoned(code: u32, config: Option<&str>, poison: Poison) -> SimWorld {
    let mut w = SimWorld::on_flat_ground();
    if let Some(json) = config {
        w.register_car_config_json(code, json).unwrap();
    }
    for (i, x) in [(0, 0.0), (1, 60.0)] {
        w.set_fuel_use(i, true).unwrap();
        w.spawn_car(i, code, x, 0.0, 0.0, 0.0, 30.0).unwrap();
    }
    let inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs { throttle: 0.3, ..VehicleInputs::default() });
    for step in 0..750 {
        if step == 250 {
            poison(&mut w.cars_mut()[0].vehicle);
        }
        w.step_500hz(&inputs);
    }
    assert_eq!(w.cars()[1].recoveries, 0, "the other car drives on");
    assert!(w.cars()[1].vehicle.speed_ms() > 20.0);
    w
}

#[test]
fn a_nan_on_a_car_with_a_one_point_pad_table_does_not_stop_the_world() {
    // The Vantage's, the Liana's and the kart's table: one share at every temperature
    let mut config: serde_json::Value = serde_json::from_str(lc_sim::config::AMG_GT3_JSON).unwrap();
    config["brakes"]["padMuCurve"] = serde_json::json!([[0, 1]]);
    let config = config.to_string();
    let faults: [(&str, Poison); 3] = [
        ("velocity", |v| v.velocity.x = f64::NAN),
        ("wheel speed", |v| v.wheels[0].omega = f64::NAN),
        ("disc face", |v| v.wheels[0].brake_disc.surface_temp_c = f64::NAN),
    ];
    for (what, poison) in faults {
        let w = poisoned(70, Some(&config), poison);
        let c = &w.cars()[0];
        assert!(c.vehicle.state_is_sane() && c.vehicle.tyre_state_sane(), "{what}: put back whole");
        assert_eq!(c.recoveries, 1, "{what}");
    }
}

#[test]
fn a_recovery_leaves_no_nan_in_the_steering() {
    let faults: [(&str, Poison); 2] = [("core", |v| v.wheels[0].core_temp_c = f64::NAN), ("gas", |v| v.wheels[0].gas_temp_c = f64::NAN)];
    for (what, poison) in faults {
        let mut w = poisoned(VEHICLE_CODE_AMG_GT3, None, poison);
        assert_eq!(w.cars()[0].recoveries, 1, "{what}");
        let v = &mut w.cars_mut()[0].vehicle;
        assert!(v.telemetry.ffb_torque_norm.is_finite(), "{what}: the wheel's torque");
        assert!(v.ffb_subframe_samples.iter().all(|x| x.is_finite()), "{what}: the sub-step samples");
        assert!(v.take_ffb_average().is_finite(), "{what}: the frame's mean");
        let (mut hits, mut hz) = ([0.0; 4], [0.0; 2]);
        v.read_kerb_hits(&mut hits, &mut hz);
        assert!(hits.iter().chain(&hz).all(|x| x.is_finite()), "{what}: the kerbs' rumble");
    }
}

#[test]
fn a_nan_in_the_tank_or_the_battery_is_noticed_and_cleared() {
    let clean = poisoned(VEHICLE_CODE_LC26, None, |_| {});
    let tank = poisoned(VEHICLE_CODE_LC26, None, |v| v.fuel_kg = f64::NAN);
    let c = &tank.cars()[0];
    assert_eq!(c.recoveries, 1, "a tank that is not a number is noticed");
    let (kg, want) = (c.vehicle.fuel_mass_kg(), clean.cars()[0].vehicle.fuel_mass_kg());
    assert!((kg - want).abs() < 0.05, "it keeps the fuel it had: {kg:.3} kg against {want:.3} kg");
    assert!((c.vehicle.total_mass_kg - c.vehicle.config.chassis.total_mass_kg - kg).abs() < 1e-9, "and weighs it");

    let battery = poisoned(VEHICLE_CODE_LC26, None, |v| v.ers_energy_j = f64::NAN);
    let c = &battery.cars()[0];
    assert_eq!(c.recoveries, 1, "a battery that is not a number is noticed");
    assert!(c.vehicle.ers_energy_j.is_finite() && c.vehicle.telemetry.ers_charge.is_finite());
}
