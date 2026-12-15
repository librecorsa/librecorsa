//! The session's and the garage's inputs reach a V4 car (`SimWorld::set_weather_json`, `set_tyres_json`,
//! `set_aero_json`, `set_race_session_json`, `set_damage_level`), as the TS car's setters put them on it.
//!
//! - A cold start from the garage: tyres at the air's temperature unless on blankets (the setup's switch, or the
//!   car's own way), brakes at the garage's; checked on the V4 heat nodes, not only the V3 fields.
//! - A car spawned before the inputs and one spawned after end in the same state.
//! - Cold pressures, camber, the compound, the aero package and the wing clicks × the car's own click size.
//! - The weather's water per wheel, wetness, air and race control's low-grip call; the race session; damage.
//! - Each JSON is checked whole.

use lc_ai::damage::DamageLevel;
use lc_ai::{MAX_GRID_CARS, SimWorld};
use lc_sim::PhysicsModel;
use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26, builtin_car};
use lc_sim::ers_2026::EnergySession;
use lc_sim::setup_wire::{ChassisSetup, encode_chassis_setup_wire_array};
use lc_sim::vehicle::VehicleInputs;
use lc_sim::vehicle::config_ext::{blanket_temp_c, races_on_blankets};

const AMBIENT_C: f64 = 12.0;

fn weather(ambient_c: f64) -> String {
    format!(r#"{{"waterMm": 0, "wetness": 0, "ambientC": {ambient_c}}}"#)
}

/// A V4 car at place 0, its blankets `blankets` (the setup's −1 off, 0 the car's own, +1 on) and its start cold or not.
fn spawned(code: u32, blankets: f64, cold: bool) -> SimWorld {
    let mut w = SimWorld::on_flat_ground();
    assert_eq!(w.cars().len(), 0);
    w.load_setup_lcs4(0, &encode_chassis_setup_wire_array(&ChassisSetup { tyre_blankets: blankets, ..ChassisSetup::default() })).unwrap();
    w.set_weather_json(0, &weather(AMBIENT_C)).unwrap();
    w.set_tyres_json(0, &format!(r#"{{"coldGarageStart": {cold}}}"#)).unwrap();
    w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    w
}

#[test]
fn a_cold_start_is_at_the_airs_temperature_unless_on_blankets() {
    for (code, name) in [(VEHICLE_CODE_AMG_GT3, "amg-gt3"), (VEHICLE_CODE_LC26, "lc26")] {
        for blankets in [-1.0, 0.0, 1.0] {
            for cold in [false, true] {
                let mut w = spawned(code, blankets, cold);
                let inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
                for _ in 0..50 {
                    w.step_500hz(&inputs);
                }
                let v = &w.cars()[0].vehicle;
                assert_eq!(v.model, PhysicsModel::V4);
                assert!(!v.cold_garage_start, "{name}: the cold start is spent once the car is out");
                assert!((v.ambient_c - AMBIENT_C).abs() < 1e-12, "{name}: the air's temperature reached the car");
                for (i, wheel) in v.wheels.iter().enumerate() {
                    let data = &v.tyre(if wheel.is_front { 0 } else { 1 }).data;
                    let p = &data.pressure_data;
                    let own = races_on_blankets(p);
                    let on = if blankets == 0.0 { own } else { blankets > 0.0 };
                    // `tyreStartTempC`, written out
                    let expect = if on {
                        blanket_temp_c(data)
                    } else if p.blanket_c.is_some() || own {
                        if cold { AMBIENT_C } else { p.blanket_c.unwrap_or(p.cold_ref_c) }
                    } else {
                        p.cold_ref_c
                    };
                    let c = &v.v4_heat.corners[i];
                    if i == 0 {
                        println!(
                            "{name} blankets {blankets:+} cold {cold}: start {expect:.1} °C; after 0.1 s surface {:.2}, bulk {:.2}, carcass {:.2}, gas {:.2}, rim {:.2} °C; disc {:.1}, pad {:.1} °C",
                            c.t_surf[1], c.t_bulk[1], c.t_carcass, c.t_gas, c.t_rim, c.t_disc, c.t_pad
                        );
                    }
                    for t in [c.t_bulk[1], c.t_carcass, c.t_gas, c.t_rim] {
                        assert!((t - expect).abs() < 0.5, "{name} blankets {blankets} cold {cold}: a V4 node at {t:.2} °C, the start {expect:.2}");
                    }
                    if cold && let Some(disc) = v.config.brakes.garage_disc_temp_c {
                        assert!((c.t_disc - disc).abs() < 2.0, "{name}: a cold start's disc at the garage's {disc} °C, not {:.1}", c.t_disc);
                    }
                }
            }
        }
    }
}

const SESSION: [(&str, &str); 4] = [
    ("weather", r#"{"waterMm": 0.6, "wetness": 0.4, "ambientC": 16, "wheelWaterMm": [0.5, 0.6, 0.7, 0.8], "windVxMs": 3, "windVzMs": -2, "lowGrip": true, "trackTempC": 22}"#),
    ("tyres", r#"{"compound": "medium", "coldGarageStart": true, "coldPressurePsi": {"fl": 22.5, "fr": 22.0, "rl": 20.5, "rr": 20.0}, "camberDeg": {"front": -3.1, "rear": -1.9}}"#),
    ("aero", r#"{"packageDeg": [-1.5, -3]}"#),
    ("race", r#"{"inRace": true}"#),
];

fn apply_session(w: &mut SimWorld) {
    for (what, json) in SESSION {
        match what {
            "weather" => w.set_weather_json(0, json),
            "tyres" => w.set_tyres_json(0, json),
            "aero" => w.set_aero_json(0, json),
            _ => w.set_race_session_json(0, json),
        }
        .unwrap();
    }
    w.set_overtaking_rules(0, "straight-mode-2026").unwrap();
    w.set_damage_level(0, "full").unwrap();
}

#[test]
fn a_car_spawned_before_or_after_its_inputs_ends_the_same() {
    let setup = encode_chassis_setup_wire_array(&ChassisSetup { front_wing_clicks: 3.0, rear_wing_clicks: -2.0, ..ChassisSetup::default() });
    let mut after = SimWorld::on_flat_ground();
    after.load_setup_lcs4(0, &setup).unwrap();
    apply_session(&mut after);
    after.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    // Spawned first: the inputs reach the car there, then a fresh spawn at the place takes them all
    let mut before = SimWorld::on_flat_ground();
    before.load_setup_lcs4(0, &setup).unwrap();
    before.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    apply_session(&mut before);
    let (a, b) = (&after.cars()[0].vehicle, &before.cars()[0].vehicle);
    assert_eq!(a.compound, b.compound, "the compound reaches a live car");
    assert_eq!(a.v4_aero.trim_deg(), b.v4_aero.trim_deg(), "the aero reaches a live car");
    assert_eq!((a.in_race, a.ers_session), (b.in_race, b.ers_session));
    before.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    assert_eq!(after.state_sha256_hex(), before.state_sha256_hex(), "spawned after its inputs, or respawned once they were set");
}

/// A car on the 2026 rules hears race control's low-grip call (as no call) without a weather sample, as the TS sets
/// it every tick: its flaps are race control's, not the wet-road rule's. Any other car's call is none.
#[test]
fn a_2026_car_without_weather_hears_no_low_grip_call() {
    for (rules, expect) in [("straight-mode-2026", Some(false)), ("drs-rear", None), ("none", None)] {
        let mut w = SimWorld::on_flat_ground();
        w.set_overtaking_rules(0, rules).unwrap();
        w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        let v = &w.cars()[0].vehicle;
        assert_eq!((v.flaps_low_grip, v.ers_low_grip), (expect, false), "{rules}");
    }
}

#[test]
fn the_inputs_reach_the_car() {
    let setup = encode_chassis_setup_wire_array(&ChassisSetup { front_wing_clicks: 3.0, rear_wing_clicks: -2.0, ..ChassisSetup::default() });
    let mut w = SimWorld::on_flat_ground();
    w.set_air_density(1.20);
    w.load_setup_lcs4(0, &setup).unwrap();
    apply_session(&mut w);
    w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    let slot = &w.cars()[0];
    let v = &slot.vehicle;
    // Tyres: the medium's slot, the set's cold pressures by corner, the camber on both axles
    assert_eq!(v.compound, v.config.compound_slots.medium);
    for wh in &v.wheels {
        let expect = match (wh.is_front, wh.is_left) {
            (true, true) => 22.5,
            (true, false) => 22.0,
            (false, true) => 20.5,
            (false, false) => 20.0,
        };
        assert!((wh.cold_pressure_psi - expect).abs() < 1e-12, "cold pressure {} against {expect}", wh.cold_pressure_psi);
    }
    assert_eq!([v.axles[0].spec.static_camber, v.axles[1].spec.static_camber], [-3.1, -1.9]);
    // Aero: the LC26's own clicks (0.1° / 0.14°), not the 0.5° / 1.0° default, on top of the package
    let trim = v.v4_aero.trim_deg();
    let expect = [-1.5 + 3.0 * 0.1, -3.0 - 2.0 * 0.14];
    assert!((trim[0] - expect[0]).abs() < 1e-12 && (trim[1] - expect[1]).abs() < 1e-12, "trim {trim:?} against {expect:?}");
    assert_eq!(v.v4_aero.map.as_ref().map(|m| m.trim_deg()), Some(trim), "the map is sampled at the trim");
    // Weather: per wheel from FR, FL, RR, RL; the air at 16 °C; the road; the wind; the low-grip call under 2026 rules
    assert_eq!(v.wheel_water_mm, [0.6, 0.5, 0.8, 0.7]);
    assert!((v.wetness - 0.4).abs() < 1e-12 && (v.water_mm - 0.6).abs() < 1e-12);
    assert!((v.air_density - 1.20 * 300.15 / 289.15).abs() < 1e-12, "air {}", v.air_density);
    assert!((v.track_temp_c - 22.0).abs() < 1e-12 && (v.wind_world.x - 3.0).abs() < 1e-12 && (v.wind_world.z + 2.0).abs() < 1e-12);
    assert_eq!((v.flaps_low_grip, v.ers_low_grip), (Some(true), true));
    // Race and damage
    assert!(v.in_race && v.ers_session == EnergySession::Race);
    assert_eq!(slot.damage.level, DamageLevel::Full);
    // A later setup keeps the camber; other rules drop the low-grip call
    w.load_setup_lcs4(0, &setup).unwrap();
    w.set_overtaking_rules(0, "drs-rear").unwrap();
    let v = &w.cars()[0].vehicle;
    assert_eq!([v.axles[0].spec.static_camber, v.axles[1].spec.static_camber], [-3.1, -1.9]);
    assert_eq!((v.flaps_low_grip, v.ers_low_grip), (None, false));
    // The world's air keeps a car's own temperature; its water and wind leave that car alone
    w.set_air_density(1.10);
    w.set_water_mm(3.0);
    w.set_wind(0.0, 0.0);
    let v = &w.cars()[0].vehicle;
    assert!((v.air_density - 1.10 * 300.15 / 289.15).abs() < 1e-12 && (v.water_mm - 0.6).abs() < 1e-12 && (v.wind_world.x - 3.0).abs() < 1e-12);
    // A time trial out of a race
    w.set_race_session_json(0, r#"{"timeTrial": true}"#).unwrap();
    let v = &w.cars()[0].vehicle;
    assert!(!v.in_race && v.ers_session == EnergySession::TimeTrial);
}

#[test]
fn the_aero_package_and_clicks_move_the_downforce() {
    let lc26 = builtin_car(VEHICLE_CODE_LC26).unwrap();
    println!("lc26 click size {:?}°", lc26.garage.wing_click_deg);
    let down = |package: &str, clicks: f64| {
        let mut w = SimWorld::on_flat_ground();
        w.set_aero_json(0, package).unwrap();
        w.load_setup_lcs4(0, &encode_chassis_setup_wire_array(&ChassisSetup { rear_wing_clicks: clicks, ..ChassisSetup::default() })).unwrap();
        w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 60.0).unwrap();
        let inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs { throttle: 0.6, ..VehicleInputs::default() });
        for _ in 0..250 {
            w.step_500hz(&inputs);
        }
        let v = &w.cars()[0].vehicle;
        v.aero_down_n / (v.speed_ms() * v.speed_ms())
    };
    let base = down(r#"{"packageDeg": [0, 0]}"#, 0.0);
    let low = down(r#"{"packageDeg": [-1.5, -3]}"#, 0.0);
    let high = down(r#"{"packageDeg": [2, 3]}"#, 0.0);
    let clicks = down(r#"{"packageDeg": [0, 0]}"#, 10.0);
    println!("downforce / v²: balanced {base:.3}, low {low:.3}, high {high:.3}, +10 rear clicks {clicks:.3} N·s²/m²");
    assert!(low < base && base < high, "the packages order the downforce");
    assert!(clicks > base && clicks < high, "ten 0.14° clicks add less than the high package's 3°");
}

#[test]
fn each_input_is_checked_whole() {
    let mut w = SimWorld::on_flat_ground();
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
    let before = w.state_sha256_hex();
    for bad in [
        r#"{"waterMm": 0, "wetness": 0}"#,
        r#"{"waterMm": -1, "wetness": 0, "ambientC": 20}"#,
        r#"{"waterMm": 0, "wetness": 2, "ambientC": 20}"#,
        r#"{"waterMm": 0, "wetness": 0, "ambientC": 20, "wheelWaterMm": [0, 0, 0]}"#,
        r#"{"waterMm": 0, "wetness": 0, "ambientC": 20, "rain": 1}"#,
        "[]",
    ] {
        assert!(w.set_weather_json(0, bad).is_err(), "weather {bad}");
    }
    for bad in [
        r#"{"compound": "ultrasoft"}"#,
        r#"{"coldPressurePsi": {"fl": 20, "fr": 20, "rl": 20}}"#,
        r#"{"coldPressurePsi": {"fl": 0, "fr": 20, "rl": 20, "rr": 20}}"#,
        r#"{"camberDeg": {"front": -3}}"#,
        r#"{"coldGarageStart": 1}"#,
        r#"{"blankets": true}"#,
    ] {
        assert!(w.set_tyres_json(0, bad).is_err(), "tyres {bad}");
    }
    for bad in [r#"{"packageDeg": [1]}"#, r#"{"packageDeg": [100, 0]}"#, r#"{"preset": "balanced"}"#, "{}"] {
        assert!(w.set_aero_json(0, bad).is_err(), "aero {bad}");
    }
    for bad in [r#"{"inRace": "yes"}"#, r#"{"flag": "yellow"}"#] {
        assert!(w.set_race_session_json(0, bad).is_err(), "race {bad}");
    }
    assert!(w.set_damage_level(0, "heavy").is_err());
    assert!(w.set_weather_json(MAX_GRID_CARS, &weather(20.0)).is_err(), "a place past the grid");
    assert_eq!(w.state_sha256_hex(), before, "a refused input changes nothing");
}
