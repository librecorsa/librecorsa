//! The engine's health in the world (V4), switched on with `SimWorld::set_engine_wear` (off by default, and off it
//! is inert whatever the damage setting): front damage blocks the radiator, a failed engine puts the car out and a pit
//! stop's repair does not bring it back (a new race does), the HUD shows a damaged and a failed engine, and no fleet
//! car takes harm on its limiter, from a rolling spawn, or from any shift the automatic box or the downshift guard
//! makes.

use std::path::PathBuf;

use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::abi::{self, HudFrame, InputCommand, SAB_TOTAL_BYTES, hud_damage_flag};
use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;
use lc_sim::vehicle::VehicleInputs;
use lc_sim::vehicle::engine_health::{EngineFailure, OVERREV_POWER_LOSS, RADIATOR_BLOCK_MAX};

const DT: f64 = 0.002;

fn idle() -> [VehicleInputs; MAX_GRID_CARS] {
    [VehicleInputs::default(); MAX_GRID_CARS]
}

fn hud(w: &mut SimWorld) -> HudFrame {
    let mut sab = vec![0u8; SAB_TOTAL_BYTES];
    InputCommand::zeroed().write_le(&mut sab[abi::sab_cmd_offset(0)..]);
    w.step_sab_image(&mut sab, 1).unwrap();
    HudFrame::read_le(&sab[abi::sab_hud_offset(0)..])
}

#[test]
fn front_damage_blocks_the_radiator_and_a_repair_clears_it() {
    let mut w = SimWorld::on_flat_ground();
    w.set_damage_level(0, "full").unwrap();
    w.set_engine_wear(0, true).unwrap();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    {
        let d = &mut w.cars_mut()[0].damage;
        d.reset();
        d.front = 0.5;
    }
    w.step_500hz(&idle());
    assert_eq!(w.cars()[0].vehicle.radiator_block, 0.5 * RADIATOR_BLOCK_MAX);
    w.pit_service_json(0, r#"{"newSet": false, "repair": true}"#).unwrap();
    assert_eq!(w.cars()[0].vehicle.radiator_block, 0.0);
}

#[test]
fn a_failed_engine_puts_the_car_out_until_a_new_race() {
    let mut w = SimWorld::on_flat_ground();
    w.set_engine_wear(0, true).unwrap();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 20.0).unwrap();
    // A bent valve: the HUD says the engine is damaged, the car races on
    {
        let h = &mut w.cars_mut()[0].vehicle.engine_health;
        h.overrev_dose = 0.02;
        h.power_loss = OVERREV_POWER_LOSS;
    }
    let f = hud(&mut w).damage_flags;
    assert_eq!(f & (hud_damage_flag::ENGINE_DAMAGED | hud_damage_flag::ENGINE_FAILED), hud_damage_flag::ENGINE_DAMAGED);
    assert!(!w.cars()[0].retired);
    // Failed: out, and the HUD says so
    w.cars_mut()[0].vehicle.engine_health.failed = Some(EngineFailure::Overheat);
    let f = hud(&mut w).damage_flags;
    assert_eq!(f & (hud_damage_flag::ENGINE_DAMAGED | hud_damage_flag::ENGINE_FAILED), hud_damage_flag::ENGINE_FAILED);
    assert!(w.cars()[0].retired, "a failed engine retires the car");
    // A pit stop's repair fixes the body, not the engine
    w.pit_service_json(0, r#"{"newSet": true, "repair": true}"#).unwrap();
    w.step_500hz(&idle());
    assert!(w.cars()[0].retired, "still out after a repair");
    assert_eq!(w.cars()[0].vehicle.power_mult(), 0.0);
    // A new race: a sound engine
    w.start_race(7, 1);
    assert!(!w.cars()[0].retired);
    assert_eq!(w.cars()[0].vehicle.engine_health, Default::default());
    assert_eq!(hud(&mut w).damage_flags & (hud_damage_flag::ENGINE_DAMAGED | hud_damage_flag::ENGINE_FAILED), 0);
}

/// The player's car rolling at 216 km/h with 2nd forced in (no guard), off the pedals for two seconds.
fn forced_overrev(level: &str, wear: bool) -> SimWorld {
    let mut w = SimWorld::on_flat_ground();
    w.set_damage_level(0, level).unwrap();
    w.set_engine_wear(0, wear).unwrap();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 60.0).unwrap();
    let v = &mut w.cars_mut()[0].vehicle;
    v.auto_shift = false;
    v.gear = 2;
    // Past the placement's grace (1 s), then long enough to break the engine
    for _ in 0..1000 {
        w.step_500hz(&idle());
    }
    w
}

#[test]
fn the_engine_is_harmed_only_when_switched_on() {
    // Off (the default), whatever the damage setting: inert. No dose, no power lost, no flag, still racing
    for level in ["off", "reduced", "full"] {
        let mut w = forced_overrev(level, false);
        let v = &w.cars()[0].vehicle;
        assert!(!v.engine_wear, "{level}: off by default");
        assert_eq!(v.engine_health, Default::default(), "{level}");
        assert_eq!(v.power_mult(), 1.0, "{level}");
        assert!(!w.cars()[0].retired, "{level}");
        assert_eq!(hud(&mut w).damage_flags & (hud_damage_flag::ENGINE_DAMAGED | hud_damage_flag::ENGINE_FAILED), 0, "{level}");
    }
    // On, whatever the damage setting: the forced over-rev breaks the engine and puts the car out
    for level in ["off", "full"] {
        let mut w = forced_overrev(level, true);
        assert_eq!(w.cars()[0].vehicle.engine_health.failed, Some(EngineFailure::OverRev), "{level}");
        assert!(w.cars()[0].retired, "{level}");
        assert_ne!(hud(&mut w).damage_flags & hud_damage_flag::ENGINE_FAILED, 0, "{level}");
    }
    // Off, a blocked radiator cools as a clear one: the coolant the same to the bit
    let coolant = |wear: bool, clear: bool| {
        let mut w = SimWorld::on_flat_ground();
        w.set_damage_level(0, "full").unwrap();
        w.set_engine_wear(0, wear).unwrap();
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 40.0).unwrap();
        {
            let d = &mut w.cars_mut()[0].damage;
            d.reset();
            d.front = 1.0;
        }
        let mut inputs = idle();
        inputs[0].throttle = 0.7;
        for _ in 0..5000 {
            w.step_500hz(&inputs);
            assert_eq!(w.cars()[0].vehicle.radiator_block, RADIATOR_BLOCK_MAX, "the damage sets the block");
            if clear {
                w.cars_mut()[0].vehicle.radiator_block = 0.0;
            }
        }
        w.cars()[0].vehicle.coolant_temp_c
    };
    let (off, off_clear, on, on_clear) = (coolant(false, false), coolant(false, true), coolant(true, false), coolant(true, true));
    println!("10 s at 0.7 throttle, front gone: coolant switched off {off:.3} (clear {off_clear:.3}), on {on:.3} (clear {on_clear:.3}) °C");
    assert_eq!(off.to_bits(), off_clear.to_bits(), "off: the block does nothing");
    assert!(on > on_clear, "on: the blocked radiator runs hotter");
    // The switch follows the place to a later spawn, and can be turned off again
    let mut w = SimWorld::on_flat_ground();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert!(!w.cars()[0].vehicle.engine_wear);
    w.set_engine_wear(0, true).unwrap();
    assert!(w.cars()[0].vehicle.engine_wear);
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert!(w.cars()[0].vehicle.engine_wear, "kept for the place");
    w.set_engine_wear(0, false).unwrap();
    assert!(!w.cars()[0].vehicle.engine_wear);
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
fn no_fleet_car_held_on_its_limiter_takes_harm() {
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
        assert_eq!(cars.len(), 30, "the fleet is 30 cars");
    }
    const CODE: u32 = 60;
    let seconds = if cfg!(debug_assertions) { 4.0 } else { 10.0 };
    let mut fails = Vec::new();
    for (id, json) in &cars {
        let mut w = SimWorld::on_flat_ground();
        w.register_car_config_json(CODE, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).unwrap_or_else(|e| panic!("{id}: {e}"));
        w.set_engine_wear(0, true).unwrap();
        w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 8.0).unwrap_or_else(|e| panic!("{id}: {e}"));
        let v = &mut w.cars_mut()[0].vehicle;
        v.auto_shift = false;
        v.gear = 1;
        let mut inputs = idle();
        inputs[0].throttle = 1.0;
        let mut top = 0.0f64;
        for _ in 0..(seconds / DT) as usize {
            w.step_500hz(&inputs);
            top = top.max(w.cars()[0].vehicle.rpm());
        }
        let v = &w.cars()[0].vehicle;
        let redline = v.config.gearbox.gears.redline_rpm;
        println!("{id:>22}: 1st flat out, top {top:.0} rpm (redline {redline:.0}, limit {:.0}), dose {}", v.overrev_limit_rpm(), v.engine_health.overrev_dose);
        if v.engine_health != Default::default() {
            fails.push(format!("{id}: {:?} at {top:.0} rpm", v.engine_health));
        }
    }
    assert!(fails.is_empty(), "harmed on the limiter:\n  {}", fails.join("\n  "));
}

/// Each fleet car, damage full, from near its top speed in the gear its rolling spawn gives it: braking hard with the automatic box, and with
/// manual gears and the downshift paddle hammered every 0.06 s (braking, then flat out): the box and the guard
/// never let a shift over-rev the engine.
#[test]
fn no_shift_through_the_box_or_the_guard_over_revs_a_fleet_car() {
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
    const CODE: u32 = 60;
    let mut fails = Vec::new();
    for (id, json) in &cars {
        for (mode, auto) in [("auto box", true), ("paddle", false)] {
            let mut w = SimWorld::on_flat_ground();
            w.register_car_config_json(CODE, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).unwrap_or_else(|e| panic!("{id}: {e}"));
            w.set_damage_level(0, "full").unwrap();
            w.set_engine_wear(0, true).unwrap();
            w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 20.0).unwrap_or_else(|e| panic!("{id}: {e}"));
            // Near the top of top gear (or 85 m/s), the box in top gear
            let (speed, top) = {
                let v = &w.cars()[0].vehicle;
                let top = v.config.gearbox.ratios.len() as i32;
                let at50 = v.road_rpm(top, Some(50.0));
                (if at50 > 0.0 { (50.0 * 0.92 * v.config.gearbox.gears.redline_rpm / at50).min(85.0) } else { 40.0 }, top)
            };
            w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, speed).unwrap();
            let v = &mut w.cars_mut()[0].vehicle;
            v.auto_shift = auto;
            let mut top_rpm = 0.0f64;
            let mut downs = 0;
            let mut g = v.gear;
            let _ = top;
            let seconds = if cfg!(debug_assertions) { 5.0 } else { 8.0 };
            for k in 0..(seconds / DT) as usize {
                let t = k as f64 * DT;
                let mut inputs = idle();
                // Hard on the brakes, then (paddle) flat out in whatever gear the guard allowed
                let braking = t < 0.6 * seconds;
                inputs[0].brake = if braking { 0.7 } else { 0.0 };
                inputs[0].throttle = if braking { 0.0 } else { 1.0 };
                if !auto {
                    inputs[0].shift_down = Some((k / 15) % 2 == 0);
                }
                w.step_500hz(&inputs);
                let v = &w.cars()[0].vehicle;
                top_rpm = top_rpm.max(v.rpm());
                if v.gear < g {
                    downs += 1;
                }
                g = v.gear;
            }
            let v = &w.cars()[0].vehicle;
            println!("{id:>22} {mode:>8}: from {:.0} km/h, {downs} downshifts, top {top_rpm:.0} rpm (limit {:.0}), dose {}", speed * 3.6, v.overrev_limit_rpm(), v.engine_health.overrev_dose);
            if v.engine_health.overrev_dose > 0.0 {
                fails.push(format!("{id} {mode}: dose {} at {top_rpm:.0} rpm", v.engine_health.overrev_dose));
            }
        }
    }
    assert!(fails.is_empty(), "a shift over-revved:\n  {}", fails.join("\n  "));
}

/// A rolling spawn (a start at speed, a recovery placed on the move) at any speed costs no fleet car's engine
/// anything, with the automatic box. Some cars' placement gear runs just past the redline at speed (it is picked on
/// the unloaded tyres); the box takes the next gear up inside the placement's grace.
#[test]
fn a_rolling_spawn_costs_no_engine_anything() {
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
    const CODE: u32 = 60;
    let mut fails = Vec::new();
    let mut past = Vec::new();
    for (id, json) in &cars {
        let mut w = SimWorld::on_flat_ground();
        w.register_car_config_json(CODE, &format!(r#"{{"config": {json}, "carId": "{id}"}}"#)).unwrap_or_else(|e| panic!("{id}: {e}"));
        w.set_engine_wear(0, true).unwrap();
        for kmh in (60..=300).step_by(40) {
            w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, f64::from(kmh) / 3.6).unwrap();
            let v = &w.cars()[0].vehicle;
            // Faster than the car's top gear allows at its redline, every gear over-revs: a forced over-rev, not this
            if v.road_rpm(v.config.gearbox.ratios.len() as i32, None) > v.config.gearbox.gears.redline_rpm {
                continue;
            }
            if v.rpm() > v.overrev_limit_rpm() {
                past.push(format!("{id} {kmh}"));
            }
            for _ in 0..1000 {
                w.step_500hz(&idle());
            }
            let v = &w.cars()[0].vehicle;
            if v.engine_health != Default::default() {
                fails.push(format!("{id} at {kmh} km/h: {:?}", v.engine_health));
            }
        }
    }
    println!("placed past the over-rev limit: {past:?}");
    assert!(fails.is_empty(), "harmed by a rolling spawn:\n  {}", fails.join("\n  "));
}
