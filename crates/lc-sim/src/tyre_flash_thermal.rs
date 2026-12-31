//! Dry-road contact-skin flash heating and WLF viscoelastic overheating grip
//! loss (`src/lib/sim/f12026-car/tyre-flash-thermal.ts`): a thin skin over each
//! contact strip heats under sliding past the peak and cools back into the
//! tread, and a strip above its compound's hot window loses grip along the
//! Williams-Landel-Ferry shift. Exactly 1 inside the window.
//!
//! V3 runs both. V4 runs neither: its tread takes the sliding heat once and the compound's own curve is its one law of
//! grip against temperature.

#![allow(
    clippy::neg_cmp_op_on_partial_ord,
    reason = "the TS's `!(x > 0)` is also true for NaN, which `x <= 0` is not; kept as the TS writes it"
)]

use lc_math::det64;

use crate::config::TyresCompoundData;
use crate::js;

/// Heat capacity of the thin contact skin across the tread (J/K at front-tyre reference size).
pub const FLASH_HEAT_CAPACITY_JK: f64 = 300.0;
const FLASH_POWER_SHARE: f64 = 0.36;
const FLASH_SLIP_ONSET: f64 = 1.05;
const FLASH_SLIP_FULL: f64 = 1.55;
const FLASH_COOL_TAU_BASE_S: f64 = 3.4;
const FLASH_DELTA_CAP_C: f64 = 72.0;
const FLASH_WET_QUENCH: f64 = 0.65;

const SURFACE_OVERHEAT_MARGIN_C: f64 = 16.0;
const BULK_OVERHEAT_MARGIN_C: f64 = 10.0;
const WLF_C1: f64 = 8.86;
const WLF_C2: f64 = 101.6;
const WLF_HOT_DECAY_K: f64 = 0.0102;
const DRY_OVERHEAT_FLOOR: f64 = 0.78;

fn smoothstep(edge0: f64, edge1: f64, x: f64) -> f64 {
    if x <= edge0 {
        return 0.0;
    }
    if x >= edge1 {
        return 1.0;
    }
    let t = (x - edge0) / (edge1 - edge0);
    t * t * (3.0 - 2.0 * t)
}

/// The compound's dry overheat sensitivity: its data's, clamped to [0, 1.5], else by class (F1 slick 1.05,
/// rain compound 1.00, GT3 / prototype slick 0.95, classic 0.65, road 0.50).
#[must_use]
pub fn dry_overheat_sensitivity_for_compound(td: &TyresCompoundData) -> f64 {
    if let Some(s) = td.thermal_data.dry_overheat_sensitivity {
        return js::max(0.0, js::min(1.5, s));
    }
    if td.wet_traits.as_ref().is_some_and(|w| w.temp_shift_c < -5.0) {
        return 1.0;
    }
    let dy = td.model_data.dy0;
    let hot_win = td.thermal_data.optimal_temp_c[1];
    let c_surf = td.thermal_data.surface_heat_capacity;
    if c_surf <= 1200.0 && dy <= 1.30 {
        return 0.50;
    }
    if hot_win >= 100.0 {
        return 1.05;
    }
    if dy >= 1.50 && c_surf >= 1400.0 {
        return 0.95;
    }
    0.65
}

fn weighted(shares: &[f64; 3], v: &[f64; 3]) -> f64 {
    shares[0] * v[0] + shares[1] * v[1] + shares[2] * v[2]
}

/// Advances each band's contact-skin flash excess (°C over the band's surface) over `dt` by implicit Euler.
/// Returns the load-weighted mean excess.
#[allow(clippy::too_many_arguments)]
pub fn step_band_flash_temps(
    band_flash_c: &mut [f64; 3],
    band_load_shares: &[f64; 3],
    fric_in_w: f64,
    combined_slip: f64,
    speed_ms: f64,
    wetness: f64,
    thermal_size: f64,
    dt: f64,
) -> f64 {
    if !(dt > 0.0) || !dt.is_finite() {
        return weighted(band_load_shares, band_flash_c);
    }
    let slide_frac = smoothstep(FLASH_SLIP_ONSET, FLASH_SLIP_FULL, js::finite_or(combined_slip, 0.0));
    let w = if wetness > 0.0 { if wetness > 1.0 { 1.0 } else { wetness } } else { 0.0 };
    let quench = 1.0 - FLASH_WET_QUENCH * w;
    let q_total = if slide_frac > 0.0 && fric_in_w > 0.0 { FLASH_POWER_SHARE * fric_in_w * slide_frac * quench } else { 0.0 };

    let c_flash = FLASH_HEAT_CAPACITY_JK * if thermal_size > 0.2 { thermal_size } else { 1.0 };
    let v = if speed_ms > 0.0 { speed_ms } else { 0.0 };
    let tau_cool = FLASH_COOL_TAU_BASE_S / (1.0 + 0.012 * v + 1.8 * w);
    let inv_denom = 1.0 / (1.0 + dt / tau_cool);
    let dt_over_c = dt / c_flash;

    for (f, share) in band_flash_c.iter_mut().zip(band_load_shares) {
        let prev = if *f > 0.0 && f.is_finite() { *f } else { 0.0 };
        let headroom = if prev < FLASH_DELTA_CAP_C { 1.0 - prev / FLASH_DELTA_CAP_C } else { 0.0 };
        let q_band = q_total * (share * 3.0) * headroom;
        let next = (prev + q_band * dt_over_c) * inv_denom;
        *f = if next > 0.0 { if next < FLASH_DELTA_CAP_C { next } else { FLASH_DELTA_CAP_C } } else { 0.0 };
    }
    weighted(band_load_shares, band_flash_c)
}

/// One band's WLF overheat grip at `d` °C over its onset.
fn band_overheat_grip(d: f64, sensitivity: f64) -> f64 {
    if !(d > 0.0) {
        return 1.0;
    }
    let c = if d > 160.0 { 160.0 } else { d };
    let log_at = (-WLF_C1 * c) / (WLF_C2 + c);
    let g = 1.0 - sensitivity * (1.0 - det64::exp(-WLF_HOT_DECAY_K * log_at * log_at));
    if g < DRY_OVERHEAT_FLOOR { DRY_OVERHEAT_FLOOR } else { g }
}

/// The dry-road WLF overheating grip multiplier (≤ 1) across the three strips, weighted by their load shares:
/// exactly 1 while every skin and bulk temperature sits inside the hot window plus its margin.
#[must_use]
pub fn evaluate_dry_overheat_grip(
    band_temps_c: &[f64; 3],
    band_flash_c: &[f64; 3],
    band_carcass_temps_c: &[f64; 3],
    band_load_shares: &[f64; 3],
    hot_window_c: f64,
    sensitivity: f64,
) -> f64 {
    if !(sensitivity > 0.0) {
        return 1.0;
    }
    let surf_onset = hot_window_c + SURFACE_OVERHEAT_MARGIN_C;
    let bulk_onset = hot_window_c + BULK_OVERHEAT_MARGIN_C;
    let mut d = [0.0; 3];
    for (b, d) in d.iter_mut().enumerate() {
        let ds = band_temps_c[b] + band_flash_c[b] - surf_onset;
        let db = band_carcass_temps_c[b] - bulk_onset;
        *d = if ds > db { ds } else { db };
    }
    if !(d[0] > 0.0) && !(d[1] > 0.0) && !(d[2] > 0.0) {
        return 1.0;
    }
    let g = [band_overheat_grip(d[0], sensitivity), band_overheat_grip(d[1], sensitivity), band_overheat_grip(d[2], sensitivity)];
    let w = weighted(band_load_shares, &g);
    w.clamp(DRY_OVERHEAT_FLOOR, 1.0)
}
