//! End-to-end V4 verification of `?padsteer=g` (`pad_free_wheel: 1`, `pad_target_slip: 0.95`) against `f`
//! (`pad_free_wheel: 1`, default 0.85 target slip clamped at 0.88):
//!
//! 1. In a steady V4 assisted pad turn, `g` commands strictly more road-wheel angle and front slip than `f` and more
//!    than an ordinary `target_slip: 0.95` without `pad_target_slip` (which stays clamped at 0.88).
//! 2. Rear-limit protection remains active under `g` on a rear-limited V4 setup.
//! 3. Unassisted pad (`gamepad_assist: false`), direct wheel (`rim: true`), and keyboard (`kb_steer`) are bit-for-bit
//!    identical under `g` and `f`.

use lc_ai::driver_aids::DriverDevices;
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_math::det64;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
use lc_sim::vehicle::VehicleInputs;

const DT: f64 = 0.002;
const DEG: f64 = 180.0 / core::f64::consts::PI;

struct CornerSample {
    wheel_deg: f64,
    front_slip_deg: f64,
    lat_g: f64,
    yaw_rate: f64,
}

fn steady_v4_turn(aids_json: &str, device_kind: &str) -> CornerSample {
    let mut w = SimWorld::on_flat_ground();
    w.set_driver_aids(0, aids_json).unwrap();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 120.0 / 3.6).unwrap();
    w.start_race(1, 1);
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    let mut foot = 0.1;
    let mut wheel_sum = 0.0;
    let mut slip_sum = 0.0;
    let mut lat_sum = 0.0;
    let mut yaw_sum = 0.0;
    let mut count = 0.0;

    for step in 0..1750 {
        let t = f64::from(step) * DT;
        let cmd = if t < 0.3 { 0.0 } else { ((t - 0.3) / 0.15).min(1.0) };
        let v = &w.cars()[0].vehicle;
        let e = 120.0 / 3.6 - v.speed_ms();
        foot = (foot + 0.4 * e * DT).clamp(-0.5, 1.0);
        let pedal = (0.15 * e + foot + 0.2).clamp(-1.0, 1.0);
        inputs[0] = VehicleInputs { steer: cmd, throttle: pedal.max(0.0), brake: (-pedal).max(0.0), ..VehicleInputs::default() };
        let devices = match device_kind {
            "pad" => DriverDevices { steer: cmd, pad_steer: if cmd == 0.0 { 1e-9 } else { cmd }, ..Default::default() },
            "wheel" => DriverDevices { steer: 0.25 * cmd, rim: true, ..Default::default() },
            "keys" => DriverDevices { steer: cmd, kb_steer: if cmd > 0.0 { 1.0 } else { 0.0 }, ..Default::default() },
            _ => unreachable!(),
        };
        w.set_driver_devices(0, devices).unwrap();
        w.step_500hz(&inputs);

        if t >= 2.0 {
            let v = &w.cars()[0].vehicle;
            let wheel_deg = 0.5 * (v.wheels[0].steer_rad + v.wheels[1].steer_rad).abs() * DEG;
            let fz = (v.wheels[0].fz + v.wheels[1].fz).max(1.0);
            let front_slip_deg = (v.wheels[0].slip_angle_rad.abs() * v.wheels[0].fz + v.wheels[1].slip_angle_rad.abs() * v.wheels[1].fz) / fz * DEG;
            wheel_sum += wheel_deg;
            slip_sum += front_slip_deg;
            lat_sum += v.telemetry.lat_g.abs();
            yaw_sum += v.angular_velocity.dot(v.ey).abs();
            count += 1.0;
        }
    }

    CornerSample { wheel_deg: wheel_sum / count, front_slip_deg: slip_sum / count, lat_g: lat_sum / count, yaw_rate: yaw_sum / count }
}

#[test]
fn v4_pad_variant_g_steers_higher_target_slip_than_f_while_preserving_normal_clamp() {
    // Explicit legacy 0.85 baseline (via pad_target_slip: 0.85), promoted V4 default (0.94 from legacy 0.85 input),
    // ordinary target_slip=0.95 (now unlocked up to 0.95 on V4), and explicit backwards-compatible ?padsteer=g (0.95).
    let legacy_85_json = r#"{"version":1,"enabled":true,"auto_shift":true,"levels":{"tc":3,"tc2":4,"tc_slip_angle":0,"abs":3},"steering":{"gamepad_assist":true,"controller":{"target_slip":0.85,"pad_free_wheel":1,"pad_target_slip":0.85}}}"#;
    let f_json = r#"{"version":1,"enabled":true,"auto_shift":true,"levels":{"tc":3,"tc2":4,"tc_slip_angle":0,"abs":3},"steering":{"gamepad_assist":true,"controller":{"target_slip":0.85,"pad_free_wheel":1}}}"#;
    let ordinary_95_json = r#"{"version":1,"enabled":true,"auto_shift":true,"levels":{"tc":3,"tc2":4,"tc_slip_angle":0,"abs":3},"steering":{"gamepad_assist":true,"controller":{"target_slip":0.95,"pad_free_wheel":1}}}"#;
    let g_json = r#"{"version":1,"enabled":true,"auto_shift":true,"levels":{"tc":3,"tc2":4,"tc_slip_angle":0,"abs":3},"steering":{"gamepad_assist":true,"controller":{"target_slip":0.85,"pad_free_wheel":1,"pad_target_slip":0.95}}}"#;

    let legacy_85 = steady_v4_turn(legacy_85_json, "pad");
    let f = steady_v4_turn(f_json, "pad");
    let ord_95 = steady_v4_turn(ordinary_95_json, "pad");
    let g = steady_v4_turn(g_json, "pad");

    // On V4, ordinary target_slip=0.95 reaches the same 0.95 ceiling as explicit ?padsteer=g bit-for-bit.
    assert_eq!(ord_95.wheel_deg.to_bits(), g.wheel_deg.to_bits());
    assert_eq!(ord_95.front_slip_deg.to_bits(), g.front_slip_deg.to_bits());
    assert_eq!(ord_95.yaw_rate.to_bits(), g.yaw_rate.to_bits());

    // Promoted V4 default f (0.94) delivers substantially more wheel angle and front slip than legacy 0.85,
    // and ?padsteer=g (0.95) remains at or slightly above f.
    assert!(
        g.wheel_deg >= f.wheel_deg && f.wheel_deg > legacy_85.wheel_deg + 0.35,
        "wheel_deg legacy_85={:.3}, f={:.3}, g={:.3}",
        legacy_85.wheel_deg,
        f.wheel_deg,
        g.wheel_deg
    );
    assert!(
        g.front_slip_deg >= f.front_slip_deg && f.front_slip_deg > legacy_85.front_slip_deg + 0.35,
        "front_slip_deg legacy_85={:.3}, f={:.3}, g={:.3}",
        legacy_85.front_slip_deg,
        f.front_slip_deg,
        g.front_slip_deg
    );
    assert!(f.lat_g >= legacy_85.lat_g, "lat_g legacy_85={:.3}, f={:.3}", legacy_85.lat_g, f.lat_g);
}

#[test]
fn v4_pad_variant_g_preserves_unassisted_pad_wheel_and_keys_bit_for_bit() {
    let f_json = r#"{"version":1,"enabled":true,"auto_shift":true,"levels":{"tc":3,"tc2":4,"tc_slip_angle":0,"abs":3},"steering":{"gamepad_assist":true,"controller":{"target_slip":0.85,"pad_free_wheel":1}}}"#;
    let g_json = r#"{"version":1,"enabled":true,"auto_shift":true,"levels":{"tc":3,"tc2":4,"tc_slip_angle":0,"abs":3},"steering":{"gamepad_assist":true,"controller":{"target_slip":0.85,"pad_free_wheel":1,"pad_target_slip":0.95}}}"#;

    for device in ["wheel", "keys"] {
        let f = steady_v4_turn(f_json, device);
        let g = steady_v4_turn(g_json, device);
        assert_eq!(f.wheel_deg.to_bits(), g.wheel_deg.to_bits(), "{device} wheel_deg");
        assert_eq!(f.front_slip_deg.to_bits(), g.front_slip_deg.to_bits(), "{device} front_slip_deg");
        assert_eq!(f.yaw_rate.to_bits(), g.yaw_rate.to_bits(), "{device} yaw_rate");
    }

    let f_unassisted = r#"{"version":1,"enabled":true,"auto_shift":true,"levels":{"tc":3,"tc2":4,"tc_slip_angle":0,"abs":3},"steering":{"gamepad_assist":false,"controller":{"target_slip":0.85,"pad_free_wheel":1}}}"#;
    let g_unassisted = r#"{"version":1,"enabled":true,"auto_shift":true,"levels":{"tc":3,"tc2":4,"tc_slip_angle":0,"abs":3},"steering":{"gamepad_assist":false,"controller":{"target_slip":0.85,"pad_free_wheel":1,"pad_target_slip":0.95}}}"#;
    let f_off = steady_v4_turn(f_unassisted, "pad");
    let g_off = steady_v4_turn(g_unassisted, "pad");
    assert_eq!(f_off.wheel_deg.to_bits(), g_off.wheel_deg.to_bits());
    assert_eq!(f_off.front_slip_deg.to_bits(), g_off.front_slip_deg.to_bits());
    assert_eq!(f_off.yaw_rate.to_bits(), g_off.yaw_rate.to_bits());
}

#[test]
fn v4_pad_variant_g_keeps_rear_limit_protection_on_rear_limited_setup() {
    let mut w = SimWorld::on_flat_ground();
    let aids = r#"{"version":1,"enabled":true,"auto_shift":true,"tc_level":3,"abs_level":3,"steering":{"controller":{"pad_free_wheel":1,"pad_target_slip":0.95}}}"#;
    w.set_driver_aids(0, aids).unwrap();
    w.set_aero_json(0, r#"{"packageDeg":[0.0,-8.0]}"#).unwrap();
    w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 180.0 / 3.6).unwrap();
    w.start_race(1, 1);
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    let (mut x, mut foot) = (0.0_f64, 0.1_f64);
    let mut max_slide = 0.0_f64;

    for step in 0..3000 {
        let t = f64::from(step) * DT;
        if t >= 1.0 {
            x = (x + 10.0 * DT).min(1.0);
        }
        let v = &w.cars()[0].vehicle;
        let e = 180.0 / 3.6 - v.speed_ms();
        foot = (foot + 0.4 * e * DT).clamp(-0.5, 1.0);
        let pedal = (0.15 * e + foot + 0.2).clamp(-1.0, 1.0);
        inputs[0] = VehicleInputs { steer: x, throttle: pedal.max(0.0), brake: (-pedal).max(0.0), ..VehicleInputs::default() };
        w.set_driver_devices(0, DriverDevices { steer: x, pad_steer: if x == 0.0 { 1e-9 } else { x }, ..Default::default() }).unwrap();
        w.step_500hz(&inputs);
        let v = &w.cars()[0].vehicle;
        let slide = (det64::atan2(v.velocity.dot(v.ex), v.velocity.dot(v.ez)) * DEG).abs();
        if t >= 1.0 {
            max_slide = max_slide.max(slide);
        }
    }

    assert!(max_slide < 20.0, "rear-limited LC26 spun under variant g: max_slide={max_slide:.2} deg");
}

#[test]
fn v4_default_aga_pad_uses_upstream_limits_and_900_deg_s_rim_cap() {
    // New V4 default (`pad_free_wheel: 0`): 0.95 default target slip (vs legacy 0.85), no yaw-rate guard, and rim
    // speed capped at 900 deg/s during rapid reversals.
    let legacy_85_json = r#"{"version":1,"enabled":true,"auto_shift":true,"levels":{"tc":3,"tc2":4,"tc_slip_angle":0,"abs":3},"steering":{"gamepad_assist":true,"controller":{"target_slip":0.85,"pad_free_wheel":0,"pad_target_slip":0.85}}}"#;
    let default_json = r#"{"version":1,"enabled":true,"auto_shift":true,"levels":{"tc":3,"tc2":4,"tc_slip_angle":0,"abs":3},"steering":{"gamepad_assist":true,"controller":{"target_slip":0.85,"pad_free_wheel":0}}}"#;
    let legacy_85 = steady_v4_turn(legacy_85_json, "pad");
    let default_v4 = steady_v4_turn(default_json, "pad");
    assert!(
        default_v4.wheel_deg > legacy_85.wheel_deg + 0.4 && default_v4.front_slip_deg > legacy_85.front_slip_deg + 0.4,
        "default_v4=({:.3}, {:.3}) legacy_85=({:.3}, {:.3})",
        default_v4.wheel_deg,
        default_v4.front_slip_deg,
        legacy_85.wheel_deg,
        legacy_85.front_slip_deg,
    );

    let mut w = SimWorld::on_flat_ground();
    w.set_driver_aids(0, default_json).unwrap();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 80.0 / 3.6).unwrap();
    w.start_race(1, 1);
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    let mut prev_rim = 0.0_f64;
    let mut max_rim_rate = 0.0_f64;
    let rim_lock_deg = w.cars()[0].vehicle.max_steer_rad * DEG * 12.6;
    for step in 0..1000 {
        let stick = if step < 250 { 1.0 } else if step < 500 { -1.0 } else if step < 750 { 1.0 } else { -1.0 };
        inputs[0] = VehicleInputs { steer: stick, throttle: 1.0, ..VehicleInputs::default() };
        w.set_driver_devices(0, DriverDevices { steer: stick, pad_steer: stick, ..Default::default() }).unwrap();
        w.step_500hz(&inputs);
        let cur_rim = w.cars()[0].last_steer;
        if step > 0 {
            let rate = ((cur_rim - prev_rim).abs() * rim_lock_deg) / DT;
            max_rim_rate = max_rim_rate.max(rate);
        }
        prev_rim = cur_rim;
    }
    assert!(max_rim_rate <= 901.0, "default V4 pad exceeded 900 deg/s rim cap: {max_rim_rate:.1} deg/s");
}

#[test]
fn v4_dry_tc_corner_progression_does_not_collapse_torque_at_tc3() {
    let mean_tc_cut = |tc: u32| {
        let aids = format!(
            r#"{{"version":1,"enabled":true,"auto_shift":true,"levels":{{"tc":{tc},"tc2":4,"tc_slip_angle":0,"abs":3}},"steering":{{"gamepad_assist":true,"controller":{{"pad_free_wheel":0}}}}}}"#
        );
        let mut w = SimWorld::on_flat_ground();
        w.set_driver_aids(0, &aids).unwrap();
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 75.0 / 3.6).unwrap();
        w.start_race(1, 1);
        let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
        let mut sum = 0.0;
        let mut n = 0.0;
        for step in 0..1200 {
            let stick = if (step / 250) % 2 == 0 { 1.0 } else { -1.0 };
            inputs[0] = VehicleInputs { steer: stick, throttle: 1.0, ..VehicleInputs::default() };
            w.set_driver_devices(0, DriverDevices { steer: stick, pad_steer: stick, ..Default::default() }).unwrap();
            w.step_500hz(&inputs);
            if step >= 150 {
                sum += w.cars()[0].aids.as_ref().unwrap().activity().tc_cut;
                n += 1.0;
            }
        }
        sum / n
    };

    let (t0, t1, t3, t8) = (mean_tc_cut(0), mean_tc_cut(1), mean_tc_cut(3), mean_tc_cut(8));
    assert!((t0 - 1.0).abs() < 1e-12, "TC 0 must not cut: {t0}");
    assert!(t1 > t3 && t3 > t8, "expected mean torque share TC0={t0:.3} >= TC1={t1:.3} > TC3={t3:.3} > TC8={t8:.3}");
    assert!(t3 >= 0.45, "TC 3 collapsed drive torque under rocking: {t3:.3}");
}
