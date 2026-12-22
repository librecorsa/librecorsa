//! V4's ABS, the driver's added one and the AI's, lets a wheel go: a hybrid's rear axle from the MGU-K's braking as well
//! as the discs' (`lc_sim::v4::brake_by_wire_v4::abs_hold`), and a wheel that is off the road
//! (`lc_sim::brake_hydraulics::abs_wheel_slip`).

#![allow(clippy::cast_precision_loss)]

use lc_ai::driver::ai_abs;
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
use lc_sim::vehicle::VehicleInputs;

const ABS_3: &str = r#"{"enabled": true, "tc_level": 3, "abs_level": 3, "is_non_factory_abs": true}"#;
const ABS_OFF: &str = r#"{"enabled": true, "tc_level": 3, "abs_level": 0, "is_non_factory_abs": true}"#;

/// A car on flat ground at `kmh`, its tyres and discs warm, `water` mm on the road.
fn car(code: u32, kmh: f64, aids: &str, water: f64) -> SimWorld {
    let mut w = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
    w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, kmh / 3.6).unwrap();
    w.set_driver_aids(0, aids).unwrap();
    w.set_water_mm(water);
    w.start_race(1, 1);
    let v = &mut w.cars_mut()[0].vehicle;
    for i in 0..4 {
        let window = v.tyre(i / 2).peak_window_c;
        let t = 0.5 * (window[0] + window[1]);
        let q = &mut v.wheels[i];
        (q.core_temp_c, q.surface_temp_c) = (t, t);
        (q.band_temps_c, q.band_core_temps_c, q.band_carcass_temps_c) = ([t; 3], [t; 3], [t; 3]);
        (q.brake_disc.surface_temp_c, q.brake_disc.core_temp_c, q.brake_disc.mu_factor) = (500.0, 500.0, 1.0);
    }
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    for _ in 0..250 {
        inp[0].throttle = (0.2 + 0.3 * (kmh / 3.6 - w.cars()[0].vehicle.speed_ms())).clamp(0.0, 1.0);
        w.step_500hz(&inp);
    }
    w
}

/// An LC26's stop from `kmh` to half of it at the pedal `brake`, its battery held at `charge`: the share of it either
/// rear spends past three times the slip its tyre peaks at, how far it goes (m), and the energy recovered (kJ).
fn stop(kmh: f64, brake: f64, charge: f64, aids: &str, water: f64) -> (f64, f64, f64) {
    let mut w = car(VEHICLE_CODE_LC26, kmh, aids, water);
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    inp[0].brake = brake;
    let (mut locked, mut steps, mut metres, mut joules) = (0, 0, 0.0, 0.0);
    while w.cars()[0].vehicle.speed_ms() > kmh / 7.2 && steps < 5000 {
        let v = &mut w.cars_mut()[0].vehicle;
        v.ers_energy_j = charge * v.config.ers.ers_max_charge;
        w.step_500hz(&inp);
        let v = &w.cars()[0].vehicle;
        locked += i32::from(v.wheels[2..].iter().any(|q| -q.slip_ratio > 3.0 * q.peak_brake_slip_ratio));
        metres += v.speed_ms() * 0.002;
        joules += (-v.mguk_torque * v.engine_omega).max(0.0) * 0.002;
        steps += 1;
    }
    (f64::from(locked) / f64::from(steps), metres, joules / 1000.0)
}

#[test]
fn an_abs_lets_the_rears_go_from_the_harvest_too() {
    for (kmh, water) in [(130.0, 0.0), (160.0, 0.3), (100.0, 0.3)] {
        let (half, m_half, kj) = stop(kmh, 1.0, 0.5, ABS_3, water);
        let (full, m_full, none) = stop(kmh, 1.0, 1.0, ABS_3, water);
        println!("{kmh} km/h, {water} mm: rears locked {half:.3} of {m_half:.1} m, {kj:.0} kJ; full battery {full:.3} of {m_full:.1} m, {none:.0} kJ");
        assert!(half < 0.02 && full < 0.02, "{kmh} km/h, {water} mm: rears locked for {half} of the stop, {full} on a full battery");
        assert!(kj > 50.0 && none == 0.0, "{kmh} km/h, {water} mm: {kj} kJ, {none} on a full battery");
        assert!(m_half < 1.05 * m_full, "{kmh} km/h, {water} mm: {m_half} m, {m_full} on a full battery");
    }
}

#[test]
fn with_the_abs_off_the_harvest_is_the_drivers_and_locks_no_rear_by_itself() {
    // Under the pedal that locks the fronts
    for (kmh, brake, water) in [(130.0, 0.5, 0.0), (100.0, 0.25, 0.3)] {
        let (half, m_half, kj) = stop(kmh, brake, 0.5, ABS_OFF, water);
        let (full, m_full, _) = stop(kmh, brake, 1.0, ABS_OFF, water);
        println!("{kmh} km/h at {brake}, {water} mm: rears locked {half:.3} of {m_half:.1} m, {kj:.0} kJ; full battery {full:.3} of {m_full:.1} m");
        assert!(half == 0.0 && full == 0.0 && kj > 50.0, "{kmh} km/h at {brake}: {half}, {full}, {kj} kJ");
        assert!((m_half / m_full - 1.0).abs() < 0.03, "{kmh} km/h at {brake}: {m_half} m, {m_full} on a full battery");
    }
}

#[test]
fn a_wheel_off_the_road_keeps_turning_under_the_drivers_abs() {
    let mut w = car(VEHICLE_CODE_AMG_GT3, 144.0, ABS_3, 0.0);
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    inp[0].brake = 1.0;
    let (mut slowest, mut airborne) = (1.0_f64, 0);
    for step in 0..250 {
        // On the brakes for 0.2 s, then thrown 0.2 m up
        if step == 100 {
            w.cars_mut()[0].vehicle.position.y += 0.2;
        }
        w.step_500hz(&inp);
        let v = &w.cars()[0].vehicle;
        if step >= 100 && v.wheels.iter().all(|q| q.fz <= 0.0) {
            airborne += 1;
            slowest = v.wheels.iter().fold(slowest, |l, q| l.min(q.omega * q.rolling_radius / q.vx));
        }
    }
    println!("in the air for {airborne} steps, the slowest wheel at {slowest:.2} of the road's speed");
    assert!(airborne > 60, "in the air for {airborne} steps");
    assert!(slowest > 0.3, "a wheel fell to {slowest} of the road's speed in the air");
}

#[test]
fn the_ais_abs_takes_the_brake_off_a_wheel_that_slows_in_the_air() {
    let mut w = car(VEHICLE_CODE_AMG_GT3, 144.0, ABS_OFF, 0.0);
    let v = &mut w.cars_mut()[0].vehicle;
    let q = &mut v.wheels[2];
    // As a lifted inside rear is: no load, no slip of its tyre's, and its disc has slowed it to half the road's speed
    (q.fz, q.slip_ratio, q.slip_of_peak, q.omega) = (0.0, 0.0, 0.0, 0.5 * q.omega);
    let (mut state, mut out) = ([1.0; 4], [1.0; 4]);
    for _ in 0..50 {
        out = ai_abs(&mut state, &v.wheels, v.speed_ms(), PhysicsModel::V4, 0.002);
    }
    println!("after 0.1 s: {out:?}");
    assert!(out[2] < 0.3 && out[3] == 1.0, "{out:?}");
}
