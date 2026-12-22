//! The automatic box's downshift by drive on V4 (`DriverAids::drive_downshift`): a car lifting into a fast sweeper
//! takes the gear it drives out in where the gear below gives clearly more power, not only under the box's fixed
//! lift-off point. The AMG lifting at 165 km/h in 4th (over its 3,800 rpm lift-off point) takes 3rd and drives out
//! harder; without the driver layer it holds 4th as before. A steady part-throttle sweep and a driver feathering the
//! throttle through one do not make the box hunt, and no fleet car over-revs.

use std::path::PathBuf;

use lc_ai::driver_aids::{DRIVE_DOWNSHIFT_HOLD_S, DriverAids};
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;
use lc_sim::vehicle::VehicleInputs;

const DT: f64 = 0.002;
/// The player's layer with the automatic box and clutch, the steering assist off.
const AIDS: &str = r#"{"version": 1, "levels": {"tc": 3, "tc2": 4, "tc_slip_angle": 0, "abs": 3}, "auto_shift": true, "auto_clutch": true,
    "steering": {"gamepad_assist": false, "rim_speed_deg_s": 900, "steer_ratio": 12.6}, "car": {"factory_tc": true}}"#;

/// The player's car, its layer on or off, rolling at `speed_ms`.
fn car(code: u32, aids: bool, speed_ms: f64) -> SimWorld {
    let mut w = SimWorld::on_flat_ground();
    if aids {
        w.set_driver_aids(0, AIDS).unwrap();
    }
    w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, speed_ms).unwrap();
    assert!(w.cars()[0].vehicle.auto_shift, "the automatic box");
    w
}

fn step(w: &mut SimWorld, throttle: f64, brake: f64, steer: f64) {
    let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
    inputs[0] = VehicleInputs { throttle, brake, steer, ..VehicleInputs::default() };
    w.step_500hz(&inputs);
}

/// Flat out down a straight to 205 km/h (4th), a light brake (under the box's brake-downshift pedal) to `entry_kmh`,
/// off the pedals into a sweeper for `coast_s`, then flat out on the exit for `exit_s`: the gears from the brake
/// point on, the rpm where the throttle goes back on, and the speed gained on the exit (km/h).
fn sweeper(aids: bool, entry_kmh: f64, coast_s: f64, exit_s: f64) -> (Vec<i32>, f64, f64) {
    let mut w = car(VEHICLE_CODE_AMG_GT3, aids, 150.0 / 3.6);
    while w.cars()[0].vehicle.speed_ms() * 3.6 < 205.0 {
        step(&mut w, 1.0, 0.0, 0.0);
    }
    let mut gears = vec![w.cars()[0].vehicle.gear];
    let mut note = |w: &SimWorld| {
        let g = w.cars()[0].vehicle.gear;
        if gears.last() != Some(&g) {
            gears.push(g);
        }
    };
    while w.cars()[0].vehicle.speed_ms() * 3.6 > entry_kmh {
        step(&mut w, 0.0, 0.2, 0.0);
        note(&w);
    }
    for _ in 0..(coast_s / DT) as usize {
        step(&mut w, 0.0, 0.0, 0.04);
        note(&w);
    }
    let rpm = w.cars()[0].vehicle.rpm();
    let v0 = w.cars()[0].vehicle.speed_ms();
    for _ in 0..(exit_s / DT) as usize {
        step(&mut w, 1.0, 0.0, 0.04);
    }
    let v1 = w.cars()[0].vehicle.speed_ms();
    println!("layer {aids}: into {entry_kmh} km/h: gears {gears:?}, {rpm:.0} rpm on the throttle, {:.1} → {:.1} km/h", v0 * 3.6, v1 * 3.6);
    (gears, rpm, (v1 - v0) * 3.6)
}

#[test]
fn the_amg_lifting_into_a_fast_sweeper_takes_3rd() {
    let w = car(VEHICLE_CODE_AMG_GT3, true, 0.0);
    let v = &w.cars()[0].vehicle;
    assert_eq!(v.model, PhysicsModel::V4);
    let lift_off = v.auto_shift_schedule.downshift_rpm;
    let ceiling = v.auto_shift_schedule.upshift_rpm - v.auto_shift_schedule.downshift_margin_rpm;
    // In from the straight in 4th, over the lift-off point: the box alone holds it through the sweeper
    let (old, old_rpm, old_gain) = sweeper(false, 160.0, 0.5, 1.5);
    assert_eq!(old, [4], "without the layer the box holds 4th");
    assert!(old_rpm > lift_off, "4th at {old_rpm:.0} rpm, over the {lift_off} rpm lift-off point");
    let (new, new_rpm, new_gain) = sweeper(true, 160.0, 0.5, 1.5);
    assert_eq!(new, [4, 3], "the layer takes 3rd off the throttle");
    assert!(new_rpm < ceiling, "3rd under the upshift point less the margin: {new_rpm:.0}");
    assert!(new_gain > old_gain + 0.5, "3rd drives out harder: {new_gain:.1} km/h against {old_gain:.1}");
}

/// Every gear change over `seconds` of `pedal(t)` with a steady steer: `(t, from, to)`.
fn shifts(w: &mut SimWorld, seconds: f64, steer: f64, pedal: impl Fn(f64) -> f64) -> Vec<(f64, i32, i32)> {
    let mut out = Vec::new();
    let mut g = w.cars()[0].vehicle.gear;
    for k in 0..(seconds / DT) as usize {
        let t = k as f64 * DT;
        step(w, pedal(t), 0.0, steer);
        let now = w.cars()[0].vehicle.gear;
        if now != g {
            out.push((t, g, now));
            g = now;
        }
    }
    out
}

#[test]
fn no_hunting_through_a_sweeper() {
    // A steady part throttle round a long sweeper: no shift at all
    let mut w = car(VEHICLE_CODE_AMG_GT3, true, 150.0 / 3.6);
    let settle = shifts(&mut w, 1.0, 0.03, |_| 0.35);
    let steady = shifts(&mut w, 10.0, 0.03, |_| 0.35);
    println!("steady part throttle: settle {settle:?}, then {steady:?}");
    assert!(steady.is_empty(), "the box shifted on a steady part throttle: {steady:?}");
    // Feathering: off for 0.3 s, on to 0.6 for 0.5 s, over and over. Downshifts come no closer than the hold to the
    // upshift before them, and the box never goes down and straight back up
    // From 4th off the straight, where the lifts can take 3rd and the pushes 4th again
    let mut w = car(VEHICLE_CODE_AMG_GT3, true, 150.0 / 3.6);
    while w.cars()[0].vehicle.speed_ms() * 3.6 < 185.0 {
        step(&mut w, 1.0, 0.0, 0.0);
    }
    assert_eq!(w.cars()[0].vehicle.gear, 4);
    let feathered = shifts(&mut w, 12.0, 0.03, |t| if t % 1.0 < 0.6 { 0.0 } else { 0.7 });
    assert!(feathered.iter().any(|s| s.2 < s.1), "the lifts took a gear: {feathered:?}");
    println!("feathering: {feathered:?}");
    assert!(feathered.len() <= 6, "too many shifts: {feathered:?}");
    for pair in feathered.windows(2) {
        let ((t0, a0, b0), (t1, a1, b1)) = (pair[0], pair[1]);
        let (up0, down1) = (b0 > a0, b1 < a1);
        if up0 && down1 {
            assert!(t1 - t0 >= DRIVE_DOWNSHIFT_HOLD_S - 1e-9, "down {:.3} s after an upshift: {feathered:?}", t1 - t0);
        }
        if !up0 && !down1 {
            assert!(t1 - t0 >= 1.0, "up {:.3} s after a downshift: {feathered:?}", t1 - t0);
        }
    }
}

#[test]
fn manual_gears_and_v3_are_left_alone() {
    // Manual gears: the layer never shifts, and the car holds its gear through the lift
    let mut w = SimWorld::on_flat_ground();
    w.set_driver_aids(0, &AIDS.replace(r#""auto_shift": true"#, r#""auto_shift": false"#)).unwrap();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 165.0 / 3.6).unwrap();
    let v = &mut w.cars_mut()[0].vehicle;
    assert!(!v.auto_shift);
    let gear = v.gear;
    let mut aids = DriverAids::new(Default::default(), v);
    assert!(!aids.drive_downshift(v, &VehicleInputs::default(), DT), "manual gears: no shift");
    for _ in 0..500 {
        step(&mut w, 0.0, 0.0, 0.03);
    }
    assert_eq!(w.cars()[0].vehicle.gear, gear, "manual: the driver's own gear");
    // V3 keeps the TS's box
    let mut w = SimWorld::on_flat_ground();
    w.set_physics_model(PhysicsModel::V3);
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 165.0 / 3.6).unwrap();
    let v = &mut w.cars_mut()[0].vehicle;
    let mut aids = DriverAids::new(Default::default(), v);
    v.auto_shift = true;
    assert!(!aids.drive_downshift(v, &VehicleInputs::default(), DT), "V3: no shift");
}

fn fleet_dir() -> Option<PathBuf> {
    let dir = std::env::var_os("LC_SIM_ORACLE_DIR")
        .map_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/lc-sim-oracle")), Into::into)
        .join("fleet");
    if dir.is_dir() {
        Some(dir)
    } else {
        assert!(std::env::var_os("LC_SIM_REQUIRE_FLEET").is_none(), "LC_SIM_REQUIRE_FLEET set but {} is missing", dir.display());
        None
    }
}

#[test]
fn no_fleet_car_over_revs() {
    let Some(dir) = fleet_dir() else {
        println!("SKIP  fleet: not exported here");
        return;
    };
    let mut cars: Vec<(String, String)> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .map(|p| (p.file_stem().unwrap().to_string_lossy().into_owned(), std::fs::read_to_string(&p).unwrap()))
        .collect();
    cars.sort();
    if std::env::var_os("LC_SIM_REQUIRE_FLEET").is_some() {
        assert_eq!(cars.len(), 36, "the fleet is 36 cars");
    }
    const CODE: u32 = 60;
    let mut fails = Vec::new();
    let mut fired = 0;
    for (id, json) in &cars {
        let mut w = SimWorld::on_flat_ground();
        w.register_car_config_json(CODE, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).unwrap_or_else(|e| panic!("{id}: {e}"));
        w.set_driver_aids(0, AIDS).unwrap();
        w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 5.0).unwrap();
        let (redline, allowance) = {
            let gb = &w.cars()[0].vehicle.config.gearbox;
            (gb.gears.redline_rpm, gb.downshift.as_ref().and_then(|d| d.over_rev_rpm).unwrap_or(0.0).max(0.0))
        };
        let mut top = 0.0f64;
        let mut downs = 0;
        // Flat out, then lifts of 1 s and 0.4 s pushes, three times over, then a light brake to a stop
        let mut g = w.cars()[0].vehicle.gear;
        let mut run = |w: &mut SimWorld, s: f64, throttle: f64, brake: f64| {
            for _ in 0..(s / DT) as usize {
                step(w, throttle, brake, 0.0);
                let v = &w.cars()[0].vehicle;
                top = top.max(v.rpm());
                if v.gear < g {
                    downs += 1;
                }
                g = v.gear;
            }
        };
        run(&mut w, if cfg!(debug_assertions) { 6.0 } else { 10.0 }, 1.0, 0.0);
        for _ in 0..3 {
            run(&mut w, 1.0, 0.0, 0.0);
            run(&mut w, 0.4, 1.0, 0.0);
        }
        run(&mut w, 2.0, 0.0, 0.2);
        let v = &w.cars()[0].vehicle;
        println!("{id:>22}: top {top:.0} rpm (redline {redline:.0} + {allowance:.0}), {downs} downshifts, {:.0} km/h", v.speed_ms() * 3.6);
        fired += usize::from(downs > 0);
        // (a driver back on the throttle in the middle of a shift revs the free engine into its limiter, which cuts it on the
        // next 0.5 ms step: 15 rpm at the Oreca's 30,000 rpm/s)
        if top > redline + allowance + 16.0 {
            fails.push(format!("{id}: {top:.0} rpm over {redline:.0} + {allowance:.0}"));
        }
    }
    assert!(fails.is_empty(), "over-rev:\n  {}", fails.join("\n  "));
    assert!(fired > cars.len() / 2, "the lifts shifted down on only {fired} cars");
}
