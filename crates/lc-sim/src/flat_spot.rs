//! Flat-spot radius geometry (`src/lib/sim/f12026-car/flat-spot.ts`): the local
//! tread-radius loss of a worn sector, enveloped over the contact patch, and its
//! rate of change for the tyre's vertical damping.

use core::f64::consts::PI;

use crate::js;

const TWO_PI: f64 = 2.0 * PI;

/// Severity below which the geometry is bypassed (clean tyres stay bit-identical).
pub const FLAT_SPOT_ACTIVE_SEVERITY: f64 = 0.005;
/// Local radius loss per unit of excess sector wear (m).
pub const FLAT_SPOT_DROP_PER_WEAR_M: f64 = 0.05;
/// Cap on the local radius loss (m).
pub const FLAT_SPOT_MAX_DROP_M: f64 = 0.0028;
/// Share of the synthetic flat-spot thump kept beside the physical load vibration.
pub const FLAT_SPOT_SYNTHETIC_FFB_SHARE: f64 = 0.45;

/// The flat spot under the contact patch now (`FlatSpotSample`).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct FlatSpotSample {
    /// Enveloped local radius reduction (m, ≥ 0).
    pub radius_drop_m: f64,
    /// Its time derivative from wheel rotation (m/s).
    pub radius_drop_rate_ms: f64,
}

/// A zeroed sample (`createFlatSpotSample`).
#[must_use]
pub const fn create_flat_spot_sample() -> FlatSpotSample {
    FlatSpotSample { radius_drop_m: 0.0, radius_drop_rate_ms: 0.0 }
}

/// The periodic sector array at continuous index `u` (sector `k` centred at `u = k`), linearly interpolated.
/// A non-finite `u` reads past the array in the TS, which makes the sum NaN.
fn sample_periodic_linear(arr: &[f64], u: f64) -> f64 {
    let n = arr.len() as f64;
    let wrapped = ((u % n) + n) % n;
    if !wrapped.is_finite() {
        return f64::NAN;
    }
    let f0 = wrapped.floor();
    // `wrapped` is in [0, n), so `f0` indexes the array
    let i0 = f0 as usize;
    let i1 = (i0 + 1) % arr.len();
    let t = wrapped - f0;
    arr[i0] + (arr[i1] - arr[i0]) * t
}

/// The flat spot's enveloped radius drop and its rate at `rotation_rad`, from the sector wear. Writes `out`.
pub fn evaluate_flat_spot_geometry(
    severity: f64,
    rotation_rad: f64,
    omega_rad_s: f64,
    sector_wear: &[f64],
    radius_m: f64,
    patch_half_length_m: f64,
    out: &mut FlatSpotSample,
) {
    if severity <= FLAT_SPOT_ACTIVE_SEVERITY || sector_wear.is_empty() {
        *out = create_flat_spot_sample();
        return;
    }
    let mut min_wear = sector_wear[0];
    let mut max_wear = sector_wear[0];
    for &w in &sector_wear[1..] {
        if w < min_wear {
            min_wear = w;
        }
        if w > max_wear {
            max_wear = w;
        }
    }
    if max_wear - min_wear <= 1e-6 {
        *out = create_flat_spot_sample();
        return;
    }
    let n = sector_wear.len() as f64;
    let frac = ((rotation_rad / TWO_PI) % 1.0 + 1.0) % 1.0;
    let u = frac * n - 0.5;

    let sector_arc_m = (TWO_PI * js::max(0.2, radius_m)) / n;
    let half = if patch_half_length_m > 0.01 { patch_half_length_m } else { 0.06 };
    let half_span = js::max(0.18, js::min(0.75, half / sector_arc_m));

    let w_c = js::max(0.0, sample_periodic_linear(sector_wear, u) - min_wear);
    let w_l = js::max(0.0, sample_periodic_linear(sector_wear, u - half_span) - min_wear);
    let w_r = js::max(0.0, sample_periodic_linear(sector_wear, u + half_span) - min_wear);

    let enveloped = 0.5 * w_c + 0.25 * (w_l + w_r);
    let raw_drop = enveloped * FLAT_SPOT_DROP_PER_WEAR_M;
    let capped = raw_drop < FLAT_SPOT_MAX_DROP_M;
    let d_wear_du = (w_r - w_l) / (2.0 * half_span);
    let d_drop_dtheta = d_wear_du * FLAT_SPOT_DROP_PER_WEAR_M * (n / TWO_PI);
    out.radius_drop_m = if capped { raw_drop } else { FLAT_SPOT_MAX_DROP_M };
    out.radius_drop_rate_ms = if capped { d_drop_dtheta * omega_rad_s } else { 0.0 };
}
