//! The cars built into the sim, by the `vehicle_code` the transport's `spawn_car` names, and the garage data
//! `applyChassisSetup` reads beside each car's config (`car-setup.ts`'s per-car tables and the car's sim profile).
//!
//! | code | car | config |
//! |---|---|---|
//! | 0 | LC26 (F1 2026) | `LC26_TUNED_CONFIG` (`data/lc26_tuned.json`) |
//! | 1 | Mercedes-AMG GT3 Evo | `AMG_GT3_CONFIG` (`data/amg_gt3.json`) |
//!
//! Any other car comes in as JSON at run time (`register_car_config_json`), so the bundle carries only these two.
//! The JSON stays in `crates/lc-sim/data/`, where the config exporter writes it and the config tests read it.

use super::{AMG_GT3_JSON, CarPhysicsConfig, ConfigError, LC26_TUNED_JSON};

/// `vehicle_code` of the LC26.
pub const VEHICLE_CODE_LC26: u32 = 0;
/// `vehicle_code` of the Mercedes-AMG GT3 Evo.
pub const VEHICLE_CODE_AMG_GT3: u32 = 1;

/// The garage's per-car data for a car's setup.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GarageTables {
    /// `WING_CLICK_DEG`: degrees per wing click, front and rear.
    pub wing_click_deg: [f64; 2],
    /// `FUEL_LOAD`: the default load, the least and the most (kg).
    pub fuel_default_kg: f64,
    pub fuel_min_kg: f64,
    pub fuel_max_kg: f64,
    /// `STEER_RATIO_BASE`: the steering ratio the car's lock is quoted on.
    pub steer_ratio_base: f64,
    /// The profile's `staticToeDeg` (front, rear; 0 where the profile gives none).
    pub static_toe_deg: [f64; 2],
    /// The profile's `cockpitDiff`: the diff's power and coast are cockpit dials, not garage settings.
    pub cockpit_diff: bool,
}

impl GarageTables {
    /// `startingFuelKg`: the fuel a run starts with under a setup's fuel change (kg).
    #[must_use]
    pub fn starting_fuel_kg(&self, fuel_delta_kg: f64) -> f64 {
        let delta = if fuel_delta_kg.is_finite() { fuel_delta_kg } else { 0.0 };
        crate::js::max(self.fuel_min_kg, crate::js::min(self.fuel_max_kg, self.fuel_default_kg + delta))
    }
}

/// One built-in car.
#[derive(Clone, Copy, Debug)]
pub struct BuiltinCar {
    pub vehicle_code: u32,
    /// The car's `VehicleModelId`.
    pub model_id: &'static str,
    /// Its config as JSON.
    pub json: &'static str,
    pub garage: GarageTables,
}

/// The built-in cars, by code.
pub const BUILTIN_CARS: [BuiltinCar; 2] = [
    BuiltinCar {
        vehicle_code: VEHICLE_CODE_LC26,
        model_id: "lc26",
        json: LC26_TUNED_JSON,
        garage: GarageTables {
            wing_click_deg: [0.1, 0.14],
            fuel_default_kg: 40.0,
            fuel_min_kg: 5.0,
            fuel_max_kg: 110.0,
            steer_ratio_base: 11.0,
            static_toe_deg: [0.0, 0.0],
            cockpit_diff: true,
        },
    },
    BuiltinCar {
        vehicle_code: VEHICLE_CODE_AMG_GT3,
        model_id: "amg-gt3",
        json: AMG_GT3_JSON,
        garage: GarageTables {
            wing_click_deg: [0.4, 0.6],
            fuel_default_kg: 30.0,
            fuel_min_kg: 5.0,
            fuel_max_kg: 74.0,
            steer_ratio_base: 12.6,
            static_toe_deg: [0.0, 0.0],
            cockpit_diff: false,
        },
    },
];

/// The built-in car with `vehicle_code`, if there is one.
#[must_use]
pub fn builtin_car(vehicle_code: u32) -> Option<&'static BuiltinCar> {
    BUILTIN_CARS.iter().find(|c| c.vehicle_code == vehicle_code)
}

/// The config of the built-in car with `vehicle_code`: `None` for a code with no built-in car.
///
/// # Errors
/// Never for the embedded JSON (the config tests read it); the error is the parser's.
pub fn builtin_config(vehicle_code: u32) -> Option<Result<CarPhysicsConfig, ConfigError>> {
    builtin_car(vehicle_code).map(|c| CarPhysicsConfig::from_json_str(c.json))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_name_their_cars() {
        let lc26 = builtin_config(VEHICLE_CODE_LC26).unwrap().unwrap();
        let gt3 = builtin_config(VEHICLE_CODE_AMG_GT3).unwrap().unwrap();
        assert_eq!(lc26, CarPhysicsConfig::lc26_tuned());
        assert_eq!(gt3, CarPhysicsConfig::amg_gt3());
        assert!(builtin_config(2).is_none());
        let g = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().garage;
        assert_eq!((g.starting_fuel_kg(0.0), g.starting_fuel_kg(100.0), g.starting_fuel_kg(-40.0), g.starting_fuel_kg(f64::NAN)), (30.0, 74.0, 5.0, 30.0));
    }
}
