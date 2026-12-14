//! Contact-patch lateral load distribution, lateral carcass compliance and
//! overturning moment `Mx`. Port of `src/lib/sim/f12026-car/contact-patch-load.ts`.
//!
//! Across the three tread strips (inner / middle / outer), vertical load shifts
//! with camber leaning toward the car (onto the inner strip), lateral force
//! (rolling the patch onto the outer shoulder) and inflation over the optimum
//! plus belt growth (crowning load onto the middle strip). `Mx` combines the
//! lateral carcass deflection `y_c = Fy / k_lat` (`k_lat = C_Fα / σ_y0`) and the
//! pressure centroid from the strip shares (Pacejka ch. 3, 4.3.2, 7).

use crate::num::{clamp, max, min};

/// Shift of contact pressure onto the inner strip per radian of camber leaning toward the car.
pub const STRIP_CAMBER_SHIFT: f64 = 6.5;
/// Limit on that shift.
pub const STRIP_CAMBER_SHIFT_MAX: f64 = 0.26;
/// Shift onto the outer strip per unit of inboard lateral force ratio `inward · Fy / Fz`.
pub const STRIP_LATERAL_SHIFT: f64 = 0.14;
/// Limit on combined camber + lateral shoulder shift.
pub const STRIP_SHOULDER_SHIFT_MAX: f64 = 0.26;
const STRIP_CENTRIFUGAL_CROWN_PER_M: f64 = 12.0;
const STRIP_CROWN_MIN: f64 = -0.2;
const STRIP_CROWN_MAX: f64 = 0.22;
/// Floor on lateral carcass stiffness (N/m).
pub const MIN_CARCASS_LAT_STIFFNESS_NM: f64 = 60_000.0;
const MAX_CARCASS_DEFLECTION_WIDTH_SHARE: f64 = 0.25;
const PATCH_PRESSURE_CENTROID_WIDTH_SHARE: f64 = 0.06;
const MAX_CP_SHIFT_WIDTH_SHARE: f64 = 0.45;

/// `computeContactBandLoadShares`: inner / middle / outer strip load shares (sum 1).
/// Pass [`STRIP_CAMBER_SHIFT`] and `0.0` for the TS defaults of the last two.
#[allow(clippy::too_many_arguments)]
pub fn compute_contact_band_load_shares(
    out: &mut [f64; 3],
    camber_in_rad: f64,
    pressure_psi: f64,
    optimal_psi: f64,
    crown_gain: f64,
    growth_m: f64,
    camber_shift: f64,
    fy_in_over_fz: f64,
) {
    let d_cam = clamp(camber_in_rad * camber_shift, -STRIP_CAMBER_SHIFT_MAX, STRIP_CAMBER_SHIFT_MAX);
    let lat_gain = STRIP_LATERAL_SHIFT * min(1.0, max(0.0, camber_shift) / STRIP_CAMBER_SHIFT);
    let d_shoulder = clamp(d_cam - fy_in_over_fz * lat_gain, -STRIP_SHOULDER_SHIFT_MAX, STRIP_SHOULDER_SHIFT_MAX);
    let p_rel = if optimal_psi > 0.0 { (pressure_psi - optimal_psi) / optimal_psi } else { 0.0 };
    let d_crown = clamp(crown_gain * p_rel + STRIP_CENTRIFUGAL_CROWN_PER_M * growth_m, STRIP_CROWN_MIN, STRIP_CROWN_MAX);
    let s1 = clamp(1.0 / 3.0 + d_crown, 0.14, 0.62);
    let s0 = clamp((1.0 - s1) / 2.0 + d_shoulder, 0.06, 0.8);
    let s2 = max(0.06, 1.0 - s0 - s1);
    let sum = s0 + s1 + s2;
    out[0] = s0 / sum;
    out[1] = s1 / sum;
    out[2] = s2 / sum;
}

/// `computeLateralCarcassStiffness`: `k_lat = C_Fα / σ_y0` (N/m), floored.
#[must_use]
#[allow(clippy::neg_cmp_op_on_partial_ord)]
pub fn compute_lateral_carcass_stiffness(cfa: f64, sigma_y_small_slip: f64) -> f64 {
    if !(cfa > 0.0) || !(sigma_y_small_slip > 1e-4) {
        return MIN_CARCASS_LAT_STIFFNESS_NM;
    }
    max(MIN_CARCASS_LAT_STIFFNESS_NM, cfa / sigma_y_small_slip)
}

/// `computeLateralCarcassDeflectionM`: `y_c = Fy / k_lat` (m, + along wheel left),
/// bounded to ±25 % of section width.
#[must_use]
pub fn compute_lateral_carcass_deflection_m(fy: f64, width_m: f64, cfa: f64, sigma_y_small_slip: f64) -> f64 {
    let k_lat = compute_lateral_carcass_stiffness(cfa, sigma_y_small_slip);
    let max_defl = MAX_CARCASS_DEFLECTION_WIDTH_SHARE * width_m;
    clamp(fy / k_lat, -max_defl, max_defl)
}

/// `computeOverturningMomentNm`: `Mx` (Nm, right-hand rule about wheel forward).
/// `inward_sign` is −1 for a left wheel, +1 for a right wheel.
#[must_use]
#[allow(clippy::neg_cmp_op_on_partial_ord)]
pub fn compute_overturning_moment_nm(fz: f64, fy: f64, width_m: f64, inward_sign: f64, band_shares: &[f64; 3], cfa: f64, sigma_y_small_slip: f64) -> f64 {
    if !(fz > 0.0) {
        return 0.0;
    }
    let y_carcass_left = compute_lateral_carcass_deflection_m(fy, width_m, cfa, sigma_y_small_slip);
    let y_pressure_left = inward_sign * (band_shares[0] - band_shares[2]) * PATCH_PRESSURE_CENTROID_WIDTH_SHARE * width_m;
    let max_shift = MAX_CP_SHIFT_WIDTH_SHARE * width_m;
    let y_cp_shift = clamp(y_carcass_left + y_pressure_left, -max_shift, max_shift);
    fz * y_cp_shift
}
