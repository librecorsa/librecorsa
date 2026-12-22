//! V4: a brake-by-wire car's rear axle brakes with its share of the pedal, the engine's inertia made up by the discs
//! (`lc_sim::v4::brake_by_wire_v4`), through a gear change and down to a standstill.

#![allow(clippy::cast_precision_loss)]

use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::VEHICLE_CODE_LC26;
use lc_sim::v4::brake_by_wire_v4::MAX_OVER_DEMAND;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics};

/// An LC26 on flat ground, warm, rolling at `kmh` with its battery at `charge`.
fn lc26(model: PhysicsModel, kmh: f64, charge: f64) -> SimWorld {
    let v = kmh / 3.6;
    let mut w = SimWorld::on_flat_ground().with_physics_model(model);
    w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, v).unwrap();
    w.start_race(1, 1);
    let car = &mut w.cars_mut()[0].vehicle;
    car.ers_energy_j = charge * car.config.ers.ers_max_charge;
    for i in 0..4 {
        let window = car.tyre(i / 2).peak_window_c;
        let t = 0.5 * (window[0] + window[1]);
        let q = &mut car.wheels[i];
        (q.core_temp_c, q.surface_temp_c) = (t, t);
        (q.band_temps_c, q.band_core_temps_c, q.band_carcass_temps_c) = ([t; 3], [t; 3], [t; 3]);
        (q.brake_disc.surface_temp_c, q.brake_disc.core_temp_c, q.brake_disc.mu_factor) = (500.0, 500.0, 1.0);
    }
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    for _ in 0..150 {
        inp[0].throttle = (0.3 + 0.3 * (v - w.cars()[0].vehicle.speed_ms())).clamp(0.0, 1.0);
        w.step_500hz(&inp);
    }
    w
}

fn press(w: &mut SimWorld, brake: f64) {
    let mut inp = [VehicleInputs::default(); MAX_GRID_CARS];
    inp[0].brake = brake;
    w.step_500hz(&inp);
}

/// What the pedal asks of the rear axle (Nm).
fn asked(c: &VehiclePhysics) -> f64 {
    let share = 1.0 - c.dynamic_brake_bias;
    (2..4).map(|i| c.wheels[i].brake_pressure).sum::<f64>() * c.config.brakes.max_torque_nm * share
}

/// The rear discs' torque before the pads' own friction (Nm).
fn discs(c: &VehiclePhysics) -> f64 {
    (2..4).map(|i| c.wheels[i].brake_friction_torque_nm / c.wheels[i].brake_disc.mu_factor).sum()
}

/// The mean share of the pedal's demand the rear axle brakes with, discs and driveline, from 0.15 to 0.3 s of a stop in
/// one gear; and the discs' largest share of it.
fn rear_axle_share(model: PhysicsModel, kmh: f64, charge: f64, brake: f64) -> (f64, f64) {
    let mut w = lc26(model, kmh, charge);
    w.cars_mut()[0].vehicle.auto_shift = false;
    let (mut sum, mut most) = (0.0, 0.0_f64);
    for s in 0..150 {
        press(&mut w, brake);
        let c = &w.cars()[0].vehicle;
        assert!(c.wheels.iter().all(|q| q.slip_ratio > -0.3), "{kmh} km/h: a wheel locks at {brake}");
        most = most.max(discs(c) / asked(c));
        if s >= 75 {
            sum += (discs(c) - c.wheels[2].drive_torque_nm - c.wheels[3].drive_torque_nm) / asked(c);
        }
    }
    (sum / 75.0, most)
}

#[test]
fn the_rear_axle_brakes_with_its_share_of_the_pedal() {
    for (kmh, brake) in [(70.0, 0.4), (250.0, 0.75)] {
        // Harvesting, the MGU-K does most of it and the discs the rest; on a full battery the discs are alone, and stop
        // at the rules' 1.2
        for (charge, least) in [(0.5, 0.97), (1.0, 0.9)] {
            let (share, most) = rear_axle_share(PhysicsModel::V4, kmh, charge, brake);
            println!("{kmh} km/h, charge {charge}: {share:.3} of its share, discs at most {most:.3}");
            assert!(share > least && share < 1.05, "{kmh} km/h, charge {charge}: {share}");
            assert!(most <= MAX_OVER_DEMAND + 1e-9, "{kmh} km/h, charge {charge}: discs at {most}");
        }
    }
    // V3 leaves the engine out, as the TS does
    let (share, most) = rear_axle_share(PhysicsModel::V3, 70.0, 0.5, 0.4);
    println!("V3 at 70 km/h: {share:.3}, discs at most {most:.3}");
    assert!(share < 0.8 && most <= 1.0 + 1e-9, "V3: {share}, {most}");
}

#[test]
fn a_downshift_in_mid_stop_makes_nothing_up_and_brings_it_back_without_a_step() {
    let mut w = lc26(PhysicsModel::V4, 250.0, 1.0);
    let (mut shifts, mut shifting, mut most) = (0, 0, 0.0_f64);
    let mut last = (w.cars()[0].vehicle.gear, 1.0);
    for s in 0..1000 {
        press(&mut w, 0.5);
        let c = &w.cars()[0].vehicle;
        if c.speed_ms() < 20.0 {
            break;
        }
        let share = discs(c) / asked(c);
        shifts += i32::from(c.gear < last.0);
        if c.shift_timer > 0.0 {
            shifting += 1;
            assert!(share <= 1.0 + 1e-9, "step {s}: {share} in the shift to gear {}", c.gear);
        }
        // The pedal is held from step 100 on. All of it, a third of the demand in first gear, would be the step
        assert!(s < 100 || share - last.1 < 0.025, "step {s}, gear {}: {} -> {share}", c.gear, last.1);
        most = most.max(share);
        last = (c.gear, share);
    }
    println!("{shifts} shifts over {shifting} steps, discs at most {most:.3}");
    assert!(shifts >= 3 && shifting > 0 && most > 1.05, "{shifts} shifts over {shifting} steps, discs at most {most}");
}

#[test]
fn a_stop_ends_on_the_drivers_own_demand() {
    let mut w = lc26(PhysicsModel::V4, 100.0, 1.0);
    let (mut most, mut slow, mut stood_at) = (0.0_f64, 0, None);
    for _ in 0..2000 {
        press(&mut w, 0.35);
        let c = &w.cars()[0].vehicle;
        let forward = c.velocity.dot(c.ez);
        most = most.max(discs(c) / asked(c));
        if forward < 1.0 {
            slow += 1;
            assert!(discs(c) <= asked(c) * (1.0 + 1e-9), "{} of {} at {forward} m/s", discs(c), asked(c));
        }
        if forward <= 0.0 && stood_at.is_none() {
            stood_at = Some(c.position);
        }
    }
    // It rocks on its tyres, where it stopped
    let c = &w.cars()[0].vehicle;
    let mut moved = c.position;
    moved.sub(stood_at.expect("never stopped"));
    println!("discs at most {most:.3}, {:.3} m from where it stopped", moved.length());
    assert!(slow > 500 && moved.length() < 0.03, "{} m from where it stopped", moved.length());
    assert!(most > 1.05 && most <= MAX_OVER_DEMAND + 1e-9, "{most}");
}

#[test]
fn a_hit_is_no_brake_spike() {
    let mut w = lc26(PhysicsModel::V4, 160.0, 1.0);
    w.cars_mut()[0].vehicle.auto_shift = false;
    for _ in 0..150 {
        press(&mut w, 0.3);
    }
    let most = |lost_ms: f64| {
        let mut w = w.clone();
        let c = &mut w.cars_mut()[0].vehicle;
        c.velocity.add_scaled_vector(c.ez, -lost_ms);
        (0..50).fold(0.0_f64, |m, _| {
            press(&mut w, 0.3);
            m.max(discs(&w.cars()[0].vehicle))
        })
    };
    let (clean, hit) = (most(0.0), most(3.0));
    println!("{clean:.0} Nm, {hit:.0} Nm as the car loses 3 m/s at once");
    assert!(hit < clean * 1.05, "{clean} -> {hit} Nm as the car loses 3 m/s at once");
}
