//! Fuel burnt each step (`F12026CarSim`'s tick): the car gets lighter step by step, and a car whose fuel burns stops
//! making power once its tank is dry.
//!
//! How much a car burns is its TS profile's (`CarSimProfile`), passed in its registration's envelope as `fuel`
//! (`SimWorld::register_car_config_json`) with the profile's own field names:
//!
//! | Field | Burn (kg/s) |
//! |---|---|
//! | `fuelLPerS1000Rpm` | rpm / 1000 × this × throttle × 0.74 kg/l |
//! | `fuelFlowCurveKgS` | `[[rpm, kg/s], …]` at the rpm, × throttle |
//! | `fuelFlowKgS` | this × throttle |
//! | `fuelFromEngineWork` `{brakeThermalEfficiency, lowerHeatingValueMJPerKg, idleKgS}` | the crank's power over the fuel's usable energy, at least the idle flow, while the engine runs (used only when none of the three above is given) |
//!
//! With none of them a car burns 0.0278 kg/s at full throttle, as the TS does. On V4 a car of the fleet burns at V4's
//! own flow for it instead ([`crate::v4_calibration::fuel_flow`]): one measured on real stints, or its engine's work at
//! its class's efficiency, whatever its profile says. The three throttle-scaled flows are
//! scaled by the engine map too (1: ×1.04, 2: ×1, 3: ×0.96, 4: ×0.90, 5: ×0.85).
//!
//! Whether a car's fuel burns at all is the session's (`burnsFuel`: the realism's fuel use, or a race's fuel load):
//! `SimWorld::set_fuel_use`. Off, as in the TS, unless the session turns it on.

use lc_sim::lut::Lut;
use lc_sim::serde_json::{Map, Value};
use lc_sim::vehicle::VehiclePhysics;

/// `FUEL_KG_PER_L`.
pub const FUEL_KG_PER_L: f64 = 0.74;
/// The full-throttle flow of a car whose profile gives none (kg/s).
pub const DEFAULT_FUEL_FLOW_KG_S: f64 = 0.0278;

/// A car's fuel consumption (`CarSimProfile`'s fuel fields).
#[derive(Clone, Debug, PartialEq)]
pub enum FuelFlow {
    /// `fuelLPerS1000Rpm` (l/s per 1000 rpm at full throttle).
    PerRpm(f64),
    /// `fuelFlowCurveKgS`: kg/s at full throttle by rpm.
    Curve(Lut),
    /// `fuelFlowKgS` (kg/s at full throttle).
    Constant(f64),
    /// `fuelFromEngineWork`: the crank's work over `brake_thermal_efficiency` × the lower heating value (J/kg), and
    /// `idle_kg_s` at least while the engine runs.
    EngineWork { fuel_j_per_kg: f64, idle_kg_s: f64 },
}

impl Default for FuelFlow {
    fn default() -> Self {
        Self::Constant(DEFAULT_FUEL_FLOW_KG_S)
    }
}

impl FuelFlow {
    /// The `fuel` object of a registration's envelope (the profile's fields; see the module's table).
    ///
    /// # Errors
    /// A field of the wrong shape, or a field this does not know.
    pub fn from_json_value(v: &Value) -> Result<Self, String> {
        let o = v.as_object().ok_or("fuel: not an object")?;
        if let Some(k) = o.keys().find(|k| !["fuelLPerS1000Rpm", "fuelFlowCurveKgS", "fuelFlowKgS", "fuelFromEngineWork"].contains(&k.as_str())) {
            return Err(format!("fuel: no field {k:?}"));
        }
        // A flow given outright wins over the engine's work
        if let Some(x) = o.get("fuelLPerS1000Rpm") {
            return rate(x, "fuelLPerS1000Rpm").map(Self::PerRpm);
        }
        if let Some(c) = o.get("fuelFlowCurveKgS") {
            let points = c
                .as_array()
                .ok_or("fuel: fuelFlowCurveKgS is not an array")?
                .iter()
                .map(|p| match p.as_array().map(Vec::as_slice) {
                    Some([x, y]) => match (x.as_f64(), y.as_f64()) {
                        (Some(x), Some(y)) if x.is_finite() && y.is_finite() && y >= 0.0 => Ok([x, y]),
                        _ => Err("fuel: fuelFlowCurveKgS holds [rpm, kg/s >= 0] pairs".to_string()),
                    },
                    _ => Err("fuel: fuelFlowCurveKgS holds [rpm, kg/s] pairs".to_string()),
                })
                .collect::<Result<Vec<_>, String>>()?;
            return Lut::new(&points).map(Self::Curve).map_err(|e| format!("fuel: fuelFlowCurveKgS: {e:?}"));
        }
        if let Some(x) = o.get("fuelFlowKgS") {
            return rate(x, "fuelFlowKgS").map(Self::Constant);
        }
        if let Some(w) = o.get("fuelFromEngineWork") {
            let w = w.as_object().ok_or("fuel: fuelFromEngineWork is not an object")?;
            let bte = field(w, "brakeThermalEfficiency")?;
            let lhv = field(w, "lowerHeatingValueMJPerKg")?;
            return Ok(Self::EngineWork { fuel_j_per_kg: bte * lhv * 1e6, idle_kg_s: field(w, "idleKgS")? });
        }
        Ok(Self::default())
    }

    /// Fuel burnt over `dt` (kg) by `v` as it is after its step.
    #[must_use]
    pub fn burn_kg(&self, v: &VehiclePhysics, dt: f64) -> f64 {
        let throttle = v.telemetry.throttle;
        let flow = match self {
            Self::EngineWork { fuel_j_per_kg, idle_kg_s } => {
                let running = !v.telemetry.engine_stalled && !v.electric_only && v.rpm() > 0.5 * v.config.engine.idle_rpm;
                if running && *fuel_j_per_kg > 0.0 { crate::js::max(*idle_kg_s, v.ice_mechanical_power_w / fuel_j_per_kg) } else { 0.0 }
            }
            _ if throttle <= 0.01 => 0.0,
            Self::PerRpm(l) => v.rpm() / 1000.0 * l * FUEL_KG_PER_L * map_flow_mult(v.engine_map) * throttle,
            Self::Curve(lut) => lut.evaluate(v.rpm()) * map_flow_mult(v.engine_map) * throttle,
            Self::Constant(kgs) => kgs * map_flow_mult(v.engine_map) * throttle,
        };
        flow * dt
    }
}

/// The engine map's share of the flow (`mapFlowMult`).
fn map_flow_mult(map: f64) -> f64 {
    #[allow(clippy::float_cmp)]
    if map == 1.0 {
        1.04
    } else if map == 2.0 {
        1.0
    } else if map == 3.0 {
        0.96
    } else if map == 4.0 {
        0.90
    } else {
        0.85
    }
}

fn rate(x: &Value, key: &str) -> Result<f64, String> {
    x.as_f64().filter(|x| x.is_finite() && *x >= 0.0).ok_or_else(|| format!("fuel: {key} is not a number >= 0"))
}

fn field(o: &Map<String, Value>, key: &str) -> Result<f64, String> {
    o.get(key).map_or_else(|| Err(format!("fuel: fuelFromEngineWork.{key} missing")), |x| rate(x, key))
}
