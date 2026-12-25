//! The pit limiter through the shared buffer: the command's `PIT_LIMITER` holds the player's car at the circuit's
//! `pitLimitKmh` (80 km/h when the circuit does not say) under full throttle, the HUD shows it on, and the pose's
//! `IN_PIT` follows the pit lane's surface under the car.

use lc_ai::{Ground, SimWorld};
use lc_sim::abi::{self, CarPoseFrame, HudFrame, InputCommand, SAB_TOTAL_BYTES, hud_flag, input_flag, pose_flag};
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
use lc_track::{FlatGroundQuery, SurfaceKind};

const AIDS: &str = r#"{"version": 1, "levels": {"tc": 3, "tc2": 4, "tc_slip_angle": 0, "abs": 3}, "auto_shift": true, "auto_clutch": true,
    "steering": {"gamepad_assist": false, "rim_speed_deg_s": 900, "steer_ratio": 12.6}, "car": {"factory_tc": true}}"#;

/// The player's car on a flat `surface`, rolling at `speed_ms`, with the driver layer's automatic gearbox and clutch.
fn rolling(code: u32, surface: SurfaceKind, circuit: Option<&str>, speed_ms: f64) -> SimWorld {
    let mut w = SimWorld::new(Ground::Flat(FlatGroundQuery::with_surface(0.0, surface)), None);
    if let Some(c) = circuit {
        w.load_circuit_json(c).unwrap();
    }
    w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, speed_ms).unwrap();
    w.set_driver_aids(0, AIDS).unwrap();
    w
}

/// `seconds` at full throttle, the limiter `on`: the speed (km/h) each half second, and the last HUD and pose.
fn drive(w: &mut SimWorld, on: bool, seconds: f64) -> (Vec<f64>, HudFrame, CarPoseFrame) {
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    let mut cmd = InputCommand::zeroed();
    cmd.throttle = 1.0;
    cmd.flags = if on { input_flag::PIT_LIMITER } else { 0 };
    cmd.write_le(&mut sab[abi::sab_cmd_offset(0)..]);
    let mut speeds = Vec::new();
    for _ in 0..(seconds / 0.5) as usize {
        w.step_sab_image(&mut sab, 250).unwrap();
        speeds.push(w.cars()[0].vehicle.speed_ms() * 3.6);
    }
    (speeds, HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]), CarPoseFrame::read_le(&sab[abi::sab_pose_offset(0, 0)..]))
}

#[test]
fn the_limiter_holds_the_lanes_limit_flat_out() {
    for (code, name) in [(VEHICLE_CODE_AMG_GT3, "amg-gt3"), (VEHICLE_CODE_LC26, "lc26")] {
        for (circuit, limit) in [(None, 80.0), (Some(r#"{"lapLengthM": 4000, "pitLimitKmh": 60}"#), 60.0)] {
            // From under the limit: up to it and no further
            let mut w = rolling(code, SurfaceKind::Pitlane, circuit, 10.0);
            let (speeds, hud, pose) = drive(&mut w, true, 12.0);
            let held = &speeds[speeds.len() - 8..];
            println!("{name} limit {limit}: {:?}", speeds.iter().map(|s| (s * 10.0).round() / 10.0).collect::<Vec<_>>());
            assert!(held.iter().all(|s| (limit - 3.0..=limit + 0.5).contains(s)), "{name} at {limit}: held {held:?}");
            assert_ne!(hud.flag_bits & hud_flag::PIT_LIMITER, 0, "{name}: the HUD shows it on");
            assert_ne!(pose.flags & pose_flag::IN_PIT, 0, "{name}: on the pit lane");
            // From over the limit (a car arriving too fast): down to it
            let mut w = rolling(code, SurfaceKind::Pitlane, circuit, (limit + 30.0) / 3.6);
            let (speeds, _, _) = drive(&mut w, true, 12.0);
            let held = &speeds[speeds.len() - 8..];
            assert!(held.iter().all(|s| (limit - 3.0..=limit + 0.5).contains(s)), "{name} from over {limit}: held {held:?}");
        }
        // Off: on past the limit, not in the pit lane on the road, and the HUD flag off
        let mut w = rolling(code, SurfaceKind::Road, None, 10.0);
        let (speeds, hud, pose) = drive(&mut w, false, 12.0);
        assert!(speeds.last().copied().unwrap() > 100.0, "{name}: {speeds:?}");
        assert_eq!(hud.flag_bits & hud_flag::PIT_LIMITER, 0);
        assert_eq!(pose.flags & pose_flag::IN_PIT, 0);
    }
}

#[test]
fn a_bad_pit_limit_is_refused() {
    let mut w = SimWorld::on_flat_ground();
    for bad in [r#"{"lapLengthM": 4000, "pitLimitKmh": 0}"#, r#"{"lapLengthM": 4000, "pitLimitKmh": "80"}"#, r#"{"lapLengthM": 4000, "pitLimitKmh": 1000}"#] {
        assert!(w.load_circuit_json(bad).is_err(), "{bad}");
    }
    w.load_circuit_json(r#"{"lapLengthM": 4000, "pitLimitKmh": null}"#).unwrap();
    assert_eq!(w.circuit().unwrap().pit_limit_kmh, 80.0);
}
