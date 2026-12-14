//! The `F12026CarConfig.ts` helpers `VehiclePhysics.ts` calls that the config
//! module does not carry: blanket temperatures, a torque table's peak power,
//! the turbo's boost laws, which suspensions take a heave element.

use crate::config::{SuspensionType, TurboData, TyresCompoundData, TyresPressureData};
use alloc::string::String;

use crate::js;

/// `ZoneData_DRSZone`: a DRS zone, its detection point and its open stretch
/// (lap shares).
#[derive(Clone, Debug, PartialEq)]
pub struct DrsZone {
    pub id: String,
    pub detection: f64,
    pub start: f64,
    pub end: f64,
}

/// `DEFAULT_FRICTION_LIMIT_ANGLE_DEG`: the peak slip angle of a compound
/// whose data gives none (deg).
pub const DEFAULT_FRICTION_LIMIT_ANGLE_DEG: f64 = 7.5;

/// `TYRE_BLANKET_MAX_C`: the most a blanket heats a tyre to (°C).
pub const TYRE_BLANKET_MAX_C: f64 = 80.0;

/// `racesOnBlankets`: a compound set up warm (its cold reference at 40 °C or
/// more) with no blanket temperature of its own.
#[must_use]
pub fn races_on_blankets(p: &TyresPressureData) -> bool {
    p.blanket_c.is_none() && p.cold_ref_c >= 40.0
}

/// `blanketTempC`: the temperature a blanket brings the tyre to (°C).
#[must_use]
pub fn blanket_temp_c(t: &TyresCompoundData) -> f64 {
    let p = &t.pressure_data;
    if let Some(c) = p.blanket_c {
        return c;
    }
    if races_on_blankets(p) {
        return p.cold_ref_c;
    }
    let [lo, hi] = t.thermal_data.optimal_temp_c;
    js::min(TYRE_BLANKET_MAX_C, 0.5 * (lo + hi))
}

/// `lutPeakPowerW`: the most power along a torque table (rpm → Nm), linear
/// between its points (W).
#[must_use]
pub fn lut_peak_power_w(lut: &[[f64; 2]]) -> f64 {
    let power_w = |rpm: f64, nm: f64| (js::max(0.0, nm) * js::max(0.0, rpm) * core::f64::consts::PI) / 30.0;
    let mut best = 0.0;
    for i in 0..lut.len() {
        let [r0, t0] = lut[i];
        best = js::max(best, power_w(r0, t0));
        if i == 0 {
            continue;
        }
        let [rp, tp] = lut[i - 1];
        if r0 <= rp {
            continue;
        }
        let b = (t0 - tp) / (r0 - rp);
        let a = tp - b * rp;
        let r = if b < 0.0 { -a / (2.0 * b) } else { f64::NAN };
        if r > rp && r < r0 {
            best = js::max(best, power_w(r, a + b * r));
        }
    }
    best
}

/// `lerpPoints`: a table read at `x`, linear between points, held at its ends.
fn lerp_points(t: &[[f64; 2]], x: f64) -> f64 {
    if x <= t[0][0] {
        return t[0][1];
    }
    for i in 1..t.len() {
        if x <= t[i][0] {
            let [x0, y0] = t[i - 1];
            let [x1, y1] = t[i];
            return if x1 == x0 { y1 } else { y0 + ((y1 - y0) * (x - x0)) / (x1 - x0) };
        }
    }
    t[t.len() - 1][1]
}

/// `turboSteadyBoost`: full-load steady boost at `rpm`.
#[must_use]
pub fn turbo_steady_boost(turbo: &TurboData, rpm: f64) -> f64 {
    js::min(turbo.max_boost, turbo.max_boost * js::pow(js::max(0.0, rpm / turbo.reference_rpm), turbo.gamma))
}

/// `turboBoostAsked`: the boost the throttle plate asks for at `rpm`.
#[must_use]
pub fn turbo_boost_asked(turbo: &TurboData, rpm: f64, plate: f64) -> f64 {
    if turbo.throttle_in_boost_law != Some(true) {
        return turbo_steady_boost(turbo, rpm) * plate;
    }
    let gas = turbo.gas_curve.as_deref().map_or(plate, |c| lerp_points(c, plate));
    turbo.max_boost * js::pow(js::min(1.0, js::max(0.0, (gas * rpm) / turbo.reference_rpm)), turbo.gamma)
}

/// `suspensionSupportsHeave`: the double wishbones take a heave element.
#[must_use]
pub fn suspension_supports_heave(kind: SuspensionType) -> bool {
    matches!(kind, SuspensionType::DoubleWishbone | SuspensionType::DoubleWishboneCoilover)
}
