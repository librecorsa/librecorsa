//! A pit stop's work on a V4 car (`SimWorld::pit_service_json`):
//!
//! - A new set is new, even of the compound already on the car: wear, graining, blistering, flat spots, curing, a
//!   puncture and the heat are gone, the tyres at their start temperature.
//! - The brakes, the coolant and the plank keep their state, and each wheel's cold pressure keeps its offset from the
//!   compound's own.
//! - Another compound goes on and stays the place's for a later spawn.
//! - A repair takes the damage and its effects off and puts a wrecked car back in the race.
//! - The JSON is checked whole, and a refusal changes nothing.

use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::PhysicsModel;
use lc_sim::config::CompoundSlot;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
use lc_sim::vehicle::VehicleInputs;
use lc_sim::vehicle::helpers::default_cold_pressure_psi;

fn idle() -> [VehicleInputs; MAX_GRID_CARS] {
    core::array::from_fn(|_| VehicleInputs::default())
}

/// A V4 car at place 0 after a second at rest, then worn, flat-spotted, cured, punctured and hot by hand.
fn used_car(code: u32) -> SimWorld {
    let mut w = SimWorld::on_flat_ground();
    w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    let inputs = idle();
    for _ in 0..500 {
        w.step_500hz(&inputs);
    }
    let v = &mut w.cars_mut()[0].vehicle;
    assert_eq!(v.model, PhysicsModel::V4);
    for (i, wheel) in v.wheels.iter_mut().enumerate() {
        wheel.wear = 0.4;
        wheel.band_wear = [0.3, 0.5, 0.6];
        wheel.band_wear_grip = [0.9; 3];
        wheel.grain_level = 0.2;
        wheel.blister_level = 0.1;
        wheel.flat_spot_severity = 0.5;
        wheel.cold_pressure_psi += 0.25 * (i as f64 + 1.0);
        let c = &mut v.v4_heat.corners[i];
        c.t_surf = [105.0; 3];
        c.t_bulk = [98.0; 3];
        c.t_disc = 640.0 + i as f64;
        c.t_pad = 410.0 + i as f64;
        c.xi_cure = 0.8;
        c.grain = 0.2;
        c.blister = 0.1;
        v.v4_heat.flat[i].drop_m[3] = 4e-4;
        v.v4_heat.flat[i].max_drop_m = 4e-4;
    }
    v.v4_heat.corners[2].puncture(0.5);
    v.coolant_temp_c = 104.0;
    v.plank_wear_mm = [1.0, 2.0, 3.0, 4.0];
    w
}

#[test]
fn a_new_set_is_new_and_the_brakes_keep_their_heat() {
    for code in [VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26] {
        let mut w = used_car(code);
        let before = w.cars()[0].vehicle.clone();
        w.pit_service_json(0, r#"{"newSet": true, "repair": false}"#).unwrap();
        let v = &w.cars()[0].vehicle;
        assert_eq!(v.compound, before.compound, "no compound given: the car's own");
        assert_eq!(v.coolant_temp_c, 104.0);
        assert_eq!(v.plank_wear_mm, [1.0, 2.0, 3.0, 4.0]);
        for i in 0..4 {
            let (wheel, old) = (&v.wheels[i], &before.wheels[i]);
            let start = v.tyre_start_temp_c(&v.tyre(if wheel.is_front { 0 } else { 1 }).data);
            assert_eq!((wheel.wear, wheel.band_wear, wheel.band_wear_grip), (0.0, [0.0; 3], [1.0; 3]), "wheel {i}: worn");
            assert_eq!((wheel.grain_level, wheel.blister_level, wheel.flat_spot_severity), (0.0, 0.0, 0.0), "wheel {i}");
            assert_eq!(wheel.brake_disc, old.brake_disc, "wheel {i}: the disc is the car's");
            assert_eq!(wheel.cold_pressure_psi, old.cold_pressure_psi, "wheel {i}: the same compound keeps its cold pressure");
            let (c, oc) = (&v.v4_heat.corners[i], &before.v4_heat.corners[i]);
            assert_eq!((c.t_surf, c.t_bulk, c.t_carcass, c.t_gas, c.t_rim), ([start; 3], [start; 3], start, start, start), "wheel {i}: heat");
            assert_eq!((c.xi_cure, c.grain, c.blister, c.gas_mass_ratio, c.leak_per_s), (0.0, 0.0, 0.0, 1.0, 0.0), "wheel {i}: a new set");
            assert_eq!((c.t_disc, c.t_pad, c.pad_interface_c), (oc.t_disc, oc.t_pad, oc.pad_interface_c), "wheel {i}: brake heat");
            assert_eq!(v.v4_heat.flat[i].max_drop_m, 0.0, "wheel {i}: round again");
            assert!(v.v4_heat.flat[i].drop_m.iter().all(|&d| d == 0.0));
            assert!(c.pressure_psi > 0.0 && (c.pressure_psi - wheel.pressure_psi).abs() < 1e-12, "wheel {i}: pressure {}", c.pressure_psi);
        }
        // It drives on: a second on the new set
        let inputs = idle();
        for _ in 0..500 {
            w.step_500hz(&inputs);
        }
        assert!(w.cars()[0].vehicle.tyre_state_sane());
    }
}

#[test]
fn another_compound_goes_on_with_the_setups_pressure_offsets_and_stays_for_a_spawn() {
    let mut w = used_car(VEHICLE_CODE_LC26);
    let (soft, medium) = {
        let cfg = &w.cars()[0].vehicle.config;
        (cfg.compound_for_slot(CompoundSlot::Soft), cfg.compound_for_slot(CompoundSlot::Medium))
    };
    assert_ne!(soft, medium, "the LC26 has a soft and a medium");
    w.set_tyres_json(0, r#"{"compound": "soft"}"#).unwrap();
    let before = w.cars()[0].vehicle.clone();
    let offsets: [f64; 4] = core::array::from_fn(|i| {
        let wh = &before.wheels[i];
        wh.cold_pressure_psi - default_cold_pressure_psi(&before.tyre(if wh.is_front { 0 } else { 1 }).data)
    });
    w.pit_service_json(0, r#"{"newSet": true, "compound": "medium", "repair": false}"#).unwrap();
    let v = &w.cars()[0].vehicle;
    assert_eq!(v.compound, medium);
    for (i, wh) in v.wheels.iter().enumerate() {
        let own = default_cold_pressure_psi(&v.tyre(if wh.is_front { 0 } else { 1 }).data);
        assert!((wh.cold_pressure_psi - own - offsets[i]).abs() < 1e-12, "wheel {i}: offset {} kept", offsets[i]);
    }
    // A later spawn at the place gets the medium
    w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert_eq!(w.cars()[0].vehicle.compound, medium);
}

#[test]
fn a_repair_takes_the_damage_off_and_puts_a_wrecked_car_back() {
    let mut w = SimWorld::on_flat_ground();
    w.set_damage_level(0, "full").unwrap();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    {
        let s = &mut w.cars_mut()[0];
        // `reset` marks the cached effects stale, so the fields set by hand reach the car
        s.damage.reset();
        s.damage.front = 0.6;
        s.damage.suspension = [0.5, 0.0, 0.0, 0.0];
        s.damage.terminal = true;
    }
    let inputs = idle();
    w.step_500hz(&inputs);
    {
        let s = &w.cars()[0];
        assert!(s.retired, "a terminal hit retires the car");
        // Damage wheel 0 (front right) is the vehicle's wheel 1
        assert!(s.vehicle.damage_grip[1] < 1.0, "the bent corner reaches the car");
        assert_eq!(s.vehicle.damage_power_mult, 0.0, "a terminal hit stops the engine");
    }
    let tyres_before = w.cars()[0].vehicle.wheels.each_ref().map(|x| x.band_wear);
    w.pit_service_json(0, r#"{"newSet": false, "repair": true}"#).unwrap();
    let s = &w.cars()[0];
    assert!(s.damage.pristine() && !s.retired);
    assert_eq!((s.vehicle.damage_grip, s.vehicle.damage_toe_rad, s.vehicle.damage_power_mult), ([1.0; 4], [0.0; 4], 1.0));
    assert_eq!(s.vehicle.wheels.each_ref().map(|x| x.band_wear), tyres_before, "no new set asked for");
    w.step_500hz(&inputs);
    assert!(!w.cars()[0].retired, "nothing broken stays nothing broken");
}

#[test]
fn the_json_is_checked_whole_and_a_refusal_changes_nothing() {
    let mut w = used_car(VEHICLE_CODE_AMG_GT3);
    let hash = w.state_sha256_hex();
    for (car, json) in [
        (0, r#"{"newSet": true}"#),
        (0, r#"{"repair": true}"#),
        (0, r#"{"newSet": "yes", "repair": false}"#),
        (0, r#"{"newSet": false, "compound": "soft", "repair": false}"#),
        (0, r#"{"newSet": true, "compound": "slick", "repair": false}"#),
        (0, r#"{"newSet": true, "repair": true, "fuelKg": -1}"#),
        (0, r#"{"newSet": true, "repair": true, "fuelKg": null}"#),
        (0, r#"{"newSet": true, "repair": true, "fuelKg": "10"}"#),
        (0, r#"{"newSet": true, "repair": true, "fuelKg": 1e999}"#),
        (0, r#"{"newSet": true, "repair": true, "fuelKg": 20, "compound": "bad"}"#),
        (0, r#"{"newSet": true, "repair": false, "brakes": true}"#),
        (0, "[]"),
        (1, r#"{"newSet": true, "repair": true}"#),
        (MAX_GRID_CARS, r#"{"newSet": true, "repair": true}"#),
    ] {
        let e = w.pit_service_json(car, json).unwrap_err();
        println!("{car} {json}: {e}");
        assert_eq!(w.state_sha256_hex(), hash, "{json}: refused, yet the world moved");
    }
    let mut again = used_car(VEHICLE_CODE_AMG_GT3);
    w.pit_service_json(0, r#"{"newSet": true, "compound": "medium", "repair": true}"#).unwrap();
    again.pit_service_json(0, r#"{"newSet": true, "compound": "medium", "repair": true}"#).unwrap();
    assert_eq!(w.state_sha256_hex(), again.state_sha256_hex(), "the same stop gives the same bits");
}

#[test]
fn a_stop_adds_fuel_once_up_to_the_cars_tank_limit() {
    for (code, cap) in [(VEHICLE_CODE_AMG_GT3, 74.0), (VEHICLE_CODE_LC26, 110.0)] {
        let mut w = used_car(code);
        let before = &w.cars()[0].vehicle;
        let (fuel, mass) = (before.fuel_mass_kg(), before.total_mass_kg);
        w.pit_service_json(0, r#"{"newSet":false,"repair":false,"fuelKg":2.5}"#).unwrap();
        let v = &w.cars()[0].vehicle;
        assert_eq!(v.fuel_mass_kg(), fuel + 2.5);
        assert_eq!(v.total_mass_kg, mass + 2.5);
        assert_eq!(v.wheels[0].wear, 0.4);
        w.step_500hz(&idle());
        assert_eq!(w.cars()[0].vehicle.fuel_mass_kg(), fuel + 2.5);
        w.pit_service_json(0, r#"{"newSet":true,"repair":true,"fuelKg":200}"#).unwrap();
        assert_eq!(w.cars()[0].vehicle.fuel_mass_kg(), cap);
        assert_eq!(w.cars()[0].vehicle.wheels[0].wear, 0.0);
    }
}

#[test]
fn rejected_fuel_preserves_damage_tyres_and_mass() {
    for model in [PhysicsModel::V3, PhysicsModel::V4] {
        let mut w = SimWorld::on_flat_ground().with_physics_model(model);
        w.spawn_car(3, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        w.cars_mut()[0].damage.front = 0.6;
        w.cars_mut()[0].vehicle.wheels[0].wear = 0.4;
        let mass = w.cars()[0].vehicle.total_mass_kg;
        let kg = if model == PhysicsModel::V3 { 20.0 } else { -1.0 };
        assert!(w.set_car_fuel(3, kg, true).is_err());
        assert!(w.pit_service_json(3, &format!(r#"{{"newSet":true,"repair":true,"fuelKg":{kg}}}"#)).is_err());
        let s = &w.cars()[0];
        assert_eq!(s.damage.front, 0.6);
        assert_eq!(s.vehicle.wheels[0].wear, 0.4);
        assert_eq!(s.vehicle.total_mass_kg, mass);
        assert!(!s.burns_fuel);
    }
}

#[test]
fn registered_car_fuel_respects_custom_tank_and_round_trips_snapshots() {
    use lc_ai::world::SnapshotRing;
    let reg_code = 9002;
    let amg_json = lc_sim::config::builtin::builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().json;
    let envelope = format!(r#"{{"config":{amg_json},"garage":{{"fuel_default_kg":20,"fuel_min_kg":5,"fuel_max_kg":55}}}}"#);
    let mut w = SimWorld::on_flat_ground();
    w.register_car_config_json(reg_code, &envelope).unwrap();
    w.spawn_car(4, reg_code, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();

    // set_car_fuel restores sub-minimum fuel and clamps to the registered car's 55 kg tank.
    w.set_car_fuel(4, 0.25, true).unwrap();
    assert_eq!(w.cars()[0].vehicle.fuel_mass_kg(), 0.25);
    let mass_at_quarter = w.cars()[0].vehicle.total_mass_kg;
    w.set_car_fuel(4, 90.0, true).unwrap();
    assert_eq!(w.cars()[0].vehicle.fuel_mass_kg(), 55.0);

    // Pit refuelling adds on top of restored fuel and clamps to the registered car's 55 kg tank.
    w.set_car_fuel(4, 0.25, true).unwrap();
    w.pit_service_json(4, r#"{"newSet":false,"repair":false,"fuelKg":10.0}"#).unwrap();
    assert_eq!(w.cars()[0].vehicle.fuel_mass_kg(), 10.25);
    assert_eq!(w.cars()[0].vehicle.total_mass_kg, mass_at_quarter + 10.0);

    // Snapshot save/restore preserves exact fuel, mass, burn flag and stepped digest.
    let mut ring = SnapshotRing::new(4);
    ring.save(0, &w).unwrap();
    let saved_hash = w.state_sha256_hex();
    let mut inputs = idle();
    inputs[0].throttle = 0.8;
    for _ in 0..250 {
        w.step_500hz(&inputs);
    }
    let after_hash = w.state_sha256_hex();
    let after_fuel = w.cars()[0].vehicle.fuel_mass_kg();
    assert!(after_fuel < 10.25);

    w.pit_service_json(4, r#"{"newSet":true,"repair":true,"fuelKg":200}"#).unwrap();
    assert_eq!(w.cars()[0].vehicle.fuel_mass_kg(), 55.0);

    ring.restore(0, &mut w).unwrap();
    assert_eq!(w.state_sha256_hex(), saved_hash);
    assert_eq!(w.cars()[0].vehicle.fuel_mass_kg(), 10.25);
    assert_eq!(w.cars()[0].vehicle.total_mass_kg, mass_at_quarter + 10.0);
    assert!(w.cars()[0].burns_fuel);
    for _ in 0..250 {
        w.step_500hz(&inputs);
    }
    assert_eq!(w.state_sha256_hex(), after_hash);
    assert_eq!(w.cars()[0].vehicle.fuel_mass_kg(), after_fuel);
}
