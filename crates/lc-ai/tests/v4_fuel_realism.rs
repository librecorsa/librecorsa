//! A race's fuel load (`SimWorld::set_race_fuel`, the TS's `setRaceFuel`) and the session's realism
//! (`SimWorld::set_sim_realism_json`, `setSimRealism`).

use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, builtin_car};
use lc_sim::setup_wire::{ChassisSetup, encode_chassis_setup_wire_array};
use lc_sim::sim_realism::{CASUAL_REALISM, FULL_REALISM, STANDARD_REALISM};
use lc_sim::vehicle::VehicleInputs;

fn fuel(w: &SimWorld) -> f64 {
    w.cars()[0].vehicle.fuel_mass_kg()
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

fn garage(w: &mut SimWorld, delta_kg: f64) {
    let s = ChassisSetup { fuel_delta_kg: delta_kg, ..ChassisSetup::default() };
    w.load_setup_lcs4(0, &encode_chassis_setup_wire_array(&s)).unwrap();
}

#[test]
fn a_race_puts_its_load_in_and_a_garage_change_leaves_it() {
    let t = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().garage;
    let mut w = SimWorld::on_flat_ground();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    garage(&mut w, 10.0);
    assert!(close(fuel(&w), t.starting_fuel_kg(10.0)), "the garage's load");

    // The need, plus the garage's change for the player's car, within the tank
    w.set_race_fuel(0, Some((40.0, false))).unwrap();
    assert!(close(fuel(&w), 40.0));
    w.set_race_fuel(0, Some((40.0, true))).unwrap();
    assert!(close(fuel(&w), 50.0));
    w.set_race_fuel(0, Some((1000.0, true))).unwrap();
    assert!(close(fuel(&w), t.fuel_max_kg));
    w.set_race_fuel(0, Some((0.0, false))).unwrap();
    assert!(close(fuel(&w), t.fuel_min_kg));

    // A garage change keeps the race's load
    w.set_race_fuel(0, Some((40.0, false))).unwrap();
    garage(&mut w, -5.0);
    assert!(close(fuel(&w), 40.0));
    // Taken out: the garage's load
    w.set_race_fuel(0, None).unwrap();
    assert!(close(fuel(&w), t.starting_fuel_kg(-5.0)));
    // A spawn fills the garage's
    w.set_race_fuel(0, Some((40.0, false))).unwrap();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert!(close(fuel(&w), t.starting_fuel_kg(-5.0)));
    garage(&mut w, 0.0);
    assert!(close(fuel(&w), t.starting_fuel_kg(0.0)), "and the garage's changes go in again");

    assert!(w.set_race_fuel(0, Some((f64::NAN, false))).is_err());
    assert!(w.set_race_fuel(3, Some((40.0, false))).is_err(), "no car there");
    assert!(w.set_race_fuel(MAX_GRID_CARS, None).is_err());
}

#[test]
fn the_realism_goes_on_every_car_now_and_later() {
    let mut w = SimWorld::on_flat_ground();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert_eq!(w.cars()[0].vehicle.realism, FULL_REALISM, "full until set");
    w.set_sim_realism_json(r#""casual""#).unwrap();
    assert_eq!(w.cars()[0].vehicle.realism, CASUAL_REALISM);
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, 20.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert!(w.cars().iter().all(|s| s.vehicle.realism == CASUAL_REALISM));
    w.set_sim_realism_json(r#"{"tyreWearScale": 1, "thermalGripScale": 0.5, "fuelUse": false, "coldGarageStart": false, "wetSeverity": 0.75}"#)
        .unwrap();
    assert!(w.cars().iter().all(|s| s.vehicle.realism == STANDARD_REALISM));
    for bad in [r#""arcade""#, r#"{"tyreWearScale": 1}"#, r#"{"tyreWearScale": -1, "thermalGripScale": 0.5, "fuelUse": false, "coldGarageStart": false, "wetSeverity": 0.75}"#, r#"{"tyreWearScale": 1, "thermalGripScale": 1.5, "fuelUse": false, "coldGarageStart": false, "wetSeverity": 0.75}"#, "[]"] {
        assert!(w.set_sim_realism_json(bad).is_err(), "{bad}");
        assert_eq!(w.cars()[0].vehicle.realism, STANDARD_REALISM, "{bad}");
    }
}

#[test]
fn casual_wears_no_tread() {
    let wear = |level: &str| {
        let mut w = SimWorld::on_flat_ground();
        w.set_sim_realism_json(level).unwrap();
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 55.0).unwrap();
        let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
        inputs[0].brake = 1.0;
        for _ in 0..1500 {
            w.step_500hz(&inputs);
        }
        w.cars()[0].vehicle.wheels.iter().map(|x| x.wear).sum::<f64>()
    };
    let (full, casual) = (wear(r#""full""#), wear(r#""casual""#));
    assert!(full > 0.0 && casual == 0.0, "full {full}, casual {casual}");
}
