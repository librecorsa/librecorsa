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
    /// The profile's `staticToeDeg` (front, rear; 0 where the profile gives none). This is the `CarSimProfile`'s
    /// (`F12026CarSim`), which the vehicle's setup is a port of: the LC26's profile gives none, so its built-in table
    /// is `[0, 0]`. The 0.1° / 0.2° in `lc26-data.ts` are the axle specs of the older single-car LC26 sim, which
    /// this vehicle does not run.
    pub static_toe_deg: [f64; 2],
    /// The profile's `cockpitDiff`: the diff's power and coast are cockpit dials, not garage settings.
    pub cockpit_diff: bool,
}

impl GarageTables {
    /// The tables of a car registered as a bare config, with no garage beside it: the GT3's fuel load and steering
    /// ratio (`DEFAULT_STEER_RATIO`, 12.6), no static toe, no wing click and the diff set in the garage. A registered
    /// car always has a fuel load, so it never runs with an empty tank's mass.
    pub const REGISTERED_DEFAULT: Self = Self {
        wing_click_deg: [0.0, 0.0],
        fuel_default_kg: 30.0,
        fuel_min_kg: 5.0,
        fuel_max_kg: 74.0,
        steer_ratio_base: 12.6,
        static_toe_deg: [0.0, 0.0],
        cockpit_diff: false,
    };

    /// The tables from the `garage` object of a registration envelope (`v4-aids-serializer.ts` `garageTables`).
    /// Every field is optional, falling back to [`Self::REGISTERED_DEFAULT`]:
    ///
    /// - `wing_click_deg`: `[front, rear]`
    /// - `fuel_default_kg` (or `fuel_kg`), `fuel_min_kg` (default the lesser of 5 and the default load), `fuel_max_kg`
    ///   (default the greater of 74 and the default load)
    /// - `steer_ratio_base` (or `steer_ratio`; `null` is the default)
    /// - `static_toe_deg`: `[front, rear]`
    /// - `cockpit_diff`: bool
    ///
    /// # Errors
    /// A value of the wrong type, a number that is not finite, a negative fuel load, a load outside its own min..max,
    /// a steering ratio that is not positive, or a field this schema does not have.
    pub fn from_json_value(v: &serde_json::Value) -> Result<Self, GarageError> {
        const KNOWN: [&str; 9] =
            ["wing_click_deg", "fuel_default_kg", "fuel_kg", "fuel_min_kg", "fuel_max_kg", "steer_ratio_base", "steer_ratio", "static_toe_deg", "cockpit_diff"];
        let obj = v.as_object().ok_or_else(|| GarageError("garage is not an object".to_owned()))?;
        if let Some(k) = obj.keys().find(|k| !KNOWN.contains(&k.as_str())) {
            return Err(GarageError(format!("garage has no field {k:?}")));
        }
        let num = |key: &str| -> Result<Option<f64>, GarageError> {
            match obj.get(key) {
                None | Some(serde_json::Value::Null) => Ok(None),
                Some(x) => x.as_f64().filter(|n| n.is_finite()).map(Some).ok_or_else(|| GarageError(format!("garage {key} is not a finite number"))),
            }
        };
        let pair = |key: &str| -> Result<Option<[f64; 2]>, GarageError> {
            match obj.get(key) {
                None | Some(serde_json::Value::Null) => Ok(None),
                Some(serde_json::Value::Array(a)) if a.len() == 2 => {
                    let f = |x: &serde_json::Value| x.as_f64().filter(|n| n.is_finite());
                    match (f(&a[0]), f(&a[1])) {
                        (Some(x), Some(y)) => Ok(Some([x, y])),
                        _ => Err(GarageError(format!("garage {key} is not two finite numbers"))),
                    }
                }
                Some(_) => Err(GarageError(format!("garage {key} is not [front, rear]"))),
            }
        };
        let d = Self::REGISTERED_DEFAULT;
        let fuel_default_kg = match num("fuel_default_kg")? {
            Some(x) => x,
            None => num("fuel_kg")?.unwrap_or(d.fuel_default_kg),
        };
        let fuel_min_kg = num("fuel_min_kg")?.unwrap_or_else(|| crate::js::min(d.fuel_min_kg, fuel_default_kg));
        let fuel_max_kg = num("fuel_max_kg")?.unwrap_or_else(|| crate::js::max(d.fuel_max_kg, fuel_default_kg));
        if !(0.0 <= fuel_min_kg && fuel_min_kg <= fuel_default_kg && fuel_default_kg <= fuel_max_kg) {
            return Err(GarageError(format!("garage fuel {fuel_min_kg} <= {fuel_default_kg} <= {fuel_max_kg} kg does not hold")));
        }
        let steer_ratio_base = match num("steer_ratio_base")? {
            Some(x) => x,
            None => num("steer_ratio")?.unwrap_or(d.steer_ratio_base),
        };
        if steer_ratio_base <= 0.0 {
            return Err(GarageError(format!("garage steering ratio {steer_ratio_base} is not positive")));
        }
        let cockpit_diff = match obj.get("cockpit_diff") {
            None | Some(serde_json::Value::Null) => d.cockpit_diff,
            Some(serde_json::Value::Bool(b)) => *b,
            Some(_) => return Err(GarageError("garage cockpit_diff is not a bool".to_owned())),
        };
        Ok(Self {
            wing_click_deg: pair("wing_click_deg")?.unwrap_or(d.wing_click_deg),
            fuel_default_kg,
            fuel_min_kg,
            fuel_max_kg,
            steer_ratio_base,
            static_toe_deg: pair("static_toe_deg")?.unwrap_or(d.static_toe_deg),
            cockpit_diff,
        })
    }

    /// `startingFuelKg`: the fuel a run starts with under a setup's fuel change (kg).
    #[must_use]
    pub fn starting_fuel_kg(&self, fuel_delta_kg: f64) -> f64 {
        let delta = if fuel_delta_kg.is_finite() { fuel_delta_kg } else { 0.0 };
        crate::js::max(self.fuel_min_kg, crate::js::min(self.fuel_max_kg, self.fuel_default_kg + delta))
    }
}

/// Why a registration's `garage` could not be read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GarageError(pub String);

impl core::fmt::Display for GarageError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(&self.0)
    }
}

impl core::error::Error for GarageError {}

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

    #[test]
    fn a_garage_reads_the_serializers_names_and_the_short_ones() {
        let gt3 = builtin_car(VEHICLE_CODE_AMG_GT3).unwrap().garage;
        let lc26 = builtin_car(VEHICLE_CODE_LC26).unwrap().garage;
        // Field for field as `garageTables` writes them
        let full = serde_json::json!({
            "wing_click_deg": [0.1, 0.14], "fuel_default_kg": 40.0, "fuel_min_kg": 5.0, "fuel_max_kg": 110.0,
            "steer_ratio_base": 11.0, "static_toe_deg": [0.0, 0.0], "cockpit_diff": true
        });
        assert_eq!(GarageTables::from_json_value(&full).unwrap(), lc26);
        // The short names, the rest defaulted
        let short = serde_json::json!({ "fuel_kg": 22.0, "static_toe_deg": [-0.12, 0.12], "steer_ratio": null, "cockpit_diff": false });
        let g = GarageTables::from_json_value(&short).unwrap();
        assert_eq!((g.fuel_default_kg, g.fuel_min_kg, g.fuel_max_kg, g.steer_ratio_base, g.static_toe_deg), (22.0, 5.0, 74.0, 12.6, [-0.12, 0.12]));
        // Nothing given: the registered default, which is the GT3's fuel and ratio
        let g = GarageTables::from_json_value(&serde_json::json!({})).unwrap();
        assert_eq!(g, GarageTables::REGISTERED_DEFAULT);
        assert_eq!((g.starting_fuel_kg(0.0), g.steer_ratio_base), (gt3.starting_fuel_kg(0.0), gt3.steer_ratio_base));
        // A big default load widens the max it was not given
        let g = GarageTables::from_json_value(&serde_json::json!({ "fuel_kg": 90.0 })).unwrap();
        assert_eq!((g.fuel_min_kg, g.fuel_max_kg), (5.0, 90.0));
        for bad in [
            serde_json::json!([]),
            serde_json::json!({ "fuel_kg": "lots" }),
            serde_json::json!({ "fuel_kg": -1.0 }),
            serde_json::json!({ "fuel_default_kg": 80.0, "fuel_max_kg": 70.0 }),
            serde_json::json!({ "static_toe_deg": [0.1] }),
            serde_json::json!({ "steer_ratio": 0.0 }),
            serde_json::json!({ "cockpit_diff": 1 }),
            serde_json::json!({ "fuel": 30.0 }),
        ] {
            assert!(GarageTables::from_json_value(&bad).is_err(), "{bad} was read");
        }
    }
}
