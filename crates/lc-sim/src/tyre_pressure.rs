//! Tyre inflation pressure against gas temperature (`src/lib/sim/tyre-pressure.ts`):
//! the ideal gas law on absolute pressure, with an optional carcass stretch that
//! grows the cavity as the pressure rises above its cold setting.

/// One standard atmosphere (psi).
pub const ATMOSPHERIC_PRESSURE_PSI: f64 = 14.6959;
/// 0 °C in kelvin.
pub const KELVIN: f64 = 273.15;

/// Gauge pressure (psi) of a tyre set to `psi` at `from_c`, once its gas is at `to_c` (fixed volume).
#[must_use]
pub fn tyre_gauge_pressure_at_temperature(psi: f64, from_c: f64, to_c: f64) -> f64 {
    ((psi + ATMOSPHERIC_PRESSURE_PSI) * (to_c + KELVIN)) / (from_c + KELVIN) - ATMOSPHERIC_PRESSURE_PSI
}

/// Gauge pressure (psi) of a tyre set to `cold_psi` at `from_temp_c` once its gas is at `gas_c`. With
/// `stretch_per_psi > 0` the cavity grows by that share per psi of rise, which takes some of the rise back
/// (the TS default is 0).
#[must_use]
pub fn tyre_gauge_pressure_of_gas(cold_psi: f64, from_temp_c: f64, gas_c: f64, stretch_per_psi: f64) -> f64 {
    let cold = cold_psi + ATMOSPHERIC_PRESSURE_PSI;
    let raw = (cold * (gas_c + KELVIN)) / (from_temp_c + KELVIN);
    let abs = if stretch_per_psi > 0.0 { raw / (1.0 + stretch_per_psi * crate::js::max(0.0, raw - cold)) } else { raw };
    abs - ATMOSPHERIC_PRESSURE_PSI
}

/// The cold gauge pressure (psi, set at `cold_temp_c`) that reaches `hot_psi` once the gas is at `gas_c`: the
/// inverse of [`tyre_gauge_pressure_of_gas`] where the gas is hotter than the cold setting.
#[must_use]
pub fn tyre_cold_pressure_for_gas(hot_psi: f64, cold_temp_c: f64, gas_c: f64, stretch_per_psi: f64) -> f64 {
    let r = (gas_c + KELVIN) / (cold_temp_c + KELVIN);
    let a = hot_psi + ATMOSPHERIC_PRESSURE_PSI;
    let denom = r - if r > 1.0 { a * stretch_per_psi * (r - 1.0) } else { 0.0 };
    a / denom - ATMOSPHERIC_PRESSURE_PSI
}
