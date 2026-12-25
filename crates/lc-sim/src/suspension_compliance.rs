//! Elastokinematic compliance of a wheel under its tyre forces, ported from
//! `f12026-car/suspension-compliance.ts`: camber given up to the lateral
//! force on either axle, and on a rear axle the toe steered by the lateral
//! and longitudinal forces, each lagged over `SUSPENSION_COMPLIANCE_TAU_S`.

use crate::config::AxleSuspensionData;
use crate::js;

const DEG2RAD: f64 = core::f64::consts::PI / 180.0;

/// The bushes' lag (s).
pub const SUSPENSION_COMPLIANCE_TAU_S: f64 = 0.015;

/// `AxleComplianceCoefficients` (rad per N).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct AxleComplianceCoefficients {
    pub camber_rad_per_n: f64,
    pub lat_toe_rad_per_n: f64,
    pub long_toe_rad_per_n: f64,
    pub active: bool,
}

/// `WheelComplianceState` (rad).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct WheelComplianceState {
    pub camber_compliance_rad: f64,
    pub rear_toe_compliance_rad: f64,
}

/// `resolveAxleCompliance`: the axle's coefficients from its degrees per kN;
/// a front axle's toe terms are 0.
#[must_use]
pub fn resolve_axle_compliance(spec: &AxleSuspensionData, is_front: bool) -> AxleComplianceCoefficients {
    let per_n = |deg_per_kn: Option<f64>| (deg_per_kn.unwrap_or(0.0) * DEG2RAD) / 1000.0;
    let camber_rad_per_n = per_n(spec.camber_compliance_deg_per_kn);
    let lat_toe_rad_per_n = if is_front { 0.0 } else { per_n(spec.lat_toe_compliance_deg_per_kn) };
    let long_toe_rad_per_n = if is_front { 0.0 } else { per_n(spec.long_toe_compliance_deg_per_kn) };
    let active = camber_rad_per_n != 0.0 || lat_toe_rad_per_n != 0.0 || long_toe_rad_per_n != 0.0;
    AxleComplianceCoefficients { camber_rad_per_n, lat_toe_rad_per_n, long_toe_rad_per_n, active }
}

/// `stepWheelCompliance`: one step `h` (s) towards the compliance the
/// forces `fx`, `fy` (N) ask for.
pub fn step_wheel_compliance(state: &mut WheelComplianceState, coeff: &AxleComplianceCoefficients, is_left: bool, fx: f64, fy: f64, h: f64) {
    if !coeff.active {
        return;
    }
    let alpha = js::min(1.0, h / SUSPENSION_COMPLIANCE_TAU_S);
    if coeff.camber_rad_per_n != 0.0 {
        let target_camber = -coeff.camber_rad_per_n * fy;
        state.camber_compliance_rad += (target_camber - state.camber_compliance_rad) * alpha;
    }
    if coeff.lat_toe_rad_per_n != 0.0 || coeff.long_toe_rad_per_n != 0.0 {
        let toe_in_long = coeff.long_toe_rad_per_n * fx;
        let target_steer = coeff.lat_toe_rad_per_n * fy + (if is_left { -1.0 } else { 1.0 }) * toe_in_long;
        state.rear_toe_compliance_rad += (target_steer - state.rear_toe_compliance_rad) * alpha;
    }
}
