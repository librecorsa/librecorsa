//! How a tyre copes with water on the road (`src/lib/sim/wet-tyres.ts`): film
//! lubrication, standing water the tread has to clear, aquaplaning, the WLF
//! viscoelastic grip of a wet compound, water cooling and wet wear.

#![allow(
    clippy::neg_cmp_op_on_partial_ord,
    reason = "the TS's `!(x > 0)` is also true for NaN, which `x <= 0` is not; kept as the TS writes it"
)]

use lc_math::det64;

use crate::config::WetTyreTraits;
use crate::js;

/// Slicks: a smooth tread that only squeezes a thin film out of the patch (`SLICK_TRAITS`).
pub const SLICK_TRAITS: WetTyreTraits = WetTyreTraits {
    dry_grip: 1.0,
    wet_grip: 0.54,
    clear_mm: 0.42,
    tread_depth_mm: Some(0.0),
    temp_shift_c: 0.0,
    dry_wear_scale: 1.0,
    dry_heat_scale: 1.0,
    wet_wear_scale: 0.5,
};

/// Water film (mm) at which the road counts as damp.
pub const DAMP_MM: f64 = 0.08;
/// Water film (mm) at which the road counts as wet.
pub const WET_MM: f64 = 0.5;
/// Wetness at or above which the active low-drag rear flap is locked out.
pub const REAR_FLAP_WET_THRESHOLD: f64 = 0.25;
/// Speed at which `clear_mm` is quoted (m/s, 200 km/h).
const CLEAR_REF_MS: f64 = 55.6;

/// Whether the active low-drag rear flap is permitted at `wetness` (0..1).
#[must_use]
pub fn is_rear_flap_allowed_in_wet(wetness: f64) -> bool {
    !(wetness >= REAR_FLAP_WET_THRESHOLD)
}

/// How wet the surface acts (0 dry … 1 fully wet) under a water film of `water_mm`.
#[must_use]
pub fn wetness_from_water(water_mm: f64) -> f64 {
    if !(water_mm > 0.0) {
        return 0.0;
    }
    1.0 - det64::exp(-water_mm / 0.4)
}

fn smoothstep(a: f64, b: f64, x: f64) -> f64 {
    let t = js::min(1.0, js::max(0.0, (x - a) / (b - a)));
    t * t * (3.0 - 2.0 * t)
}

fn tread_depth(traits: &WetTyreTraits) -> f64 {
    traits.tread_depth_mm.unwrap_or(0.0)
}

/// Share of its water-free grip a tyre keeps aquaplaning on `water_mm` at `speed_ms` with tread `wear` (1 = none).
#[must_use]
pub fn aquaplane_factor(traits: &WetTyreTraits, water_mm: f64, speed_ms: f64, wear: f64) -> f64 {
    if !(water_mm > 0.0) {
        return 1.0;
    }
    let w = js::min(1.0, js::max(0.0, js::finite_or(wear, 0.0)));
    let wear_clear_scale = if tread_depth(traits) > 0.0 { 1.0 - 0.55 * w } else { 1.0 - 0.2 * w };
    let capacity =
        js::max(0.15, traits.clear_mm * wear_clear_scale) * det64::powf(CLEAR_REF_MS / js::max(12.0, speed_ms.abs()), 0.7);
    let excess = water_mm / capacity;
    1.0 - 0.8 * smoothstep(0.7, 1.8, excess)
}

/// Grip multiplier for water on the road (film, slick boundary loss, deep water, aquaplaning), relative to the
/// tyre's own dry grip; `severity` scales the whole effect (TS defaults: severity 1, wear 0).
#[must_use]
pub fn wet_grip_factor(traits: &WetTyreTraits, water_mm: f64, speed_ms: f64, severity: f64, wear: f64) -> f64 {
    if !(water_mm > 0.0) || !(severity > 0.0) {
        return 1.0;
    }
    let wet = wetness_from_water(water_mm);
    let film = 1.0 - (1.0 - traits.wet_grip) * wet;
    let slick_boundary_loss = if tread_depth(traits) == 0.0 { 1.0 - 0.14 * smoothstep(DAMP_MM, WET_MM, water_mm) } else { 1.0 };
    let deep_water_loss = if water_mm > WET_MM { 1.0 - 0.14 * smoothstep(WET_MM, 2.6, water_mm) } else { 1.0 };
    let full = film * slick_boundary_loss * deep_water_loss * aquaplane_factor(traits, water_mm, speed_ms, wear);
    1.0 - (1.0 - full) * js::min(1.0, severity)
}

/// Pneumatic trail multiplier under wet / hydroplaning conditions (0.25..1).
#[must_use]
pub fn wet_pneumatic_trail_scale(traits: &WetTyreTraits, water_mm: f64, speed_ms: f64, wear: f64) -> f64 {
    if !(water_mm > 0.0) {
        return 1.0;
    }
    let aqua = aquaplane_factor(traits, water_mm, speed_ms, wear);
    let film_shift = 1.0 - 0.12 * wetness_from_water(water_mm) * if tread_depth(traits) == 0.0 { 1.0 } else { 0.45 };
    js::max(0.25, film_shift * (0.3 + 0.7 * aqua))
}

/// Hydrodynamic water-displacement drag (N) on a tyre rolling through standing water deeper than 0.6 mm.
#[must_use]
pub fn hydrodynamic_drag_n(water_mm: f64, speed_ms: f64, tyre_width_m: f64, fz_n: f64) -> f64 {
    if !(water_mm > 0.6) || !(speed_ms > 1.0) || !(fz_n > 10.0) {
        return 0.0;
    }
    let h_eff_m = js::min(0.0045, (water_mm - 0.6) * 0.001);
    let v = js::min(95.0, speed_ms.abs());
    let raw = 0.5 * 1000.0 * 0.16 * js::max(0.2, tyre_width_m) * h_eff_m * v * v;
    js::min(0.14 * fz_n, raw)
}

/// The WLF viscoelastic grip multiplier of a wet tread (0.84..1.05; exactly 1 on a dry road).
#[must_use]
pub fn evaluate_wlf_grip_multiplier(traits: &WetTyreTraits, surface_temp_c: f64, slip_speed_ms: f64, fz_n: f64, wetness: f64) -> f64 {
    if !(wetness > 0.0) {
        return 1.0;
    }
    let w = if wetness > 1.0 { 1.0 } else { wetness };
    let vs = if slip_speed_ms > 0.0 { slip_speed_ms } else { 0.0 };
    let load_raw = (if fz_n > 0.0 { fz_n } else { 0.0 }) / 3800.0;
    let load_norm = if load_raw > 2.2 { 2.2 } else { load_raw };
    let quench = 1.0 - 0.62 * w;
    let flash_raw = 3.2 * load_norm * (if vs < 25.0 { vs } else { 25.0 }).sqrt() * quench;
    let flash_delta_c = if flash_raw > 24.0 { 24.0 } else { flash_raw };
    let t_eff = surface_temp_c + 0.35 * flash_delta_c;
    let t_ref = 92.0 + traits.temp_shift_c;
    // `f64::clamp` is the TS's `if (dT < -75) … else if (dT > 80) …`, NaN passing through
    let dt = (t_eff - t_ref).clamp(-75.0, 80.0);
    let log_at = (-8.86 * dt) / (101.6 + dt);
    let log_freq = log_at + det64::log10(if vs > 0.08 { vs } else { 0.08 });
    let dev = log_freq + 0.35;
    let wlf_raw = det64::exp(-0.028 * dev * dev);
    let active_blend = if w * 0.85 > 1.0 { 1.0 } else { w * 0.85 };
    let mult = 1.0 + (wlf_raw * (1.0 + 0.035 * (flash_delta_c / 12.0)) - 1.0) * active_blend;
    mult.clamp(0.84, 1.05)
}

/// Bristle relaxation length multiplier: longer footprint under load, shorter adhesive zone in the wet.
#[must_use]
pub fn dynamic_bristle_relaxation_scale(fz_n: f64, fz_ref_n: f64, wetness: f64) -> f64 {
    let w = js::min(1.0, js::max(0.0, js::finite_or(wetness, 0.0)));
    if !(w > 0.0) {
        return 1.0;
    }
    let load_ratio = js::min(2.5, js::max(0.35, fz_n / js::max(500.0, fz_ref_n)));
    let footprint_stretch = det64::powf(load_ratio, 0.16);
    let wet_adhesive_shortening = 1.0 - 0.14 * w;
    js::min(1.22, js::max(0.76, footprint_stretch * wet_adhesive_shortening))
}

/// A surface's grip multiplier at `wetness`, its `wet_friction` reached on a fully wet surface (TS default
/// severity 1).
#[must_use]
pub fn surface_wet_multiplier(wet_friction: f64, wetness: f64, severity: f64) -> f64 {
    let w = js::min(1.0, js::max(0.0, wetness * js::min(1.0, severity)));
    1.0 + (wet_friction - 1.0) * w
}

/// Tread wear multiplier for the compound at `wetness`.
#[must_use]
pub fn wet_wear_scale(traits: &WetTyreTraits, wetness: f64) -> f64 {
    let w = js::min(1.0, js::max(0.0, wetness));
    traits.dry_wear_scale + (traits.wet_wear_scale - traits.dry_wear_scale) * w
}

/// Heat generation multiplier for the compound at `wetness`.
#[must_use]
pub fn wet_heat_scale(traits: &WetTyreTraits, wetness: f64) -> f64 {
    let w = js::min(1.0, js::max(0.0, wetness));
    traits.dry_heat_scale + (1.0 - traits.dry_heat_scale) * w
}

/// Extra cooling of a rolling tread by the water on the road (W/K per contact patch).
#[must_use]
pub fn wet_road_cooling_wk(wetness: f64, speed_ms: f64) -> f64 {
    let w = js::min(1.0, js::max(0.0, wetness));
    w * (20.0 + 1.6 * speed_ms.abs())
}

/// Spray and wet-air cooling of the carcass and sidewall (W/K).
#[must_use]
pub fn wet_external_gas_cooling_wk(wetness: f64, speed_ms: f64) -> f64 {
    let w = js::min(1.0, js::max(0.0, wetness));
    smoothstep(0.05, 0.45, w) * (2.5 + 0.18 * speed_ms.abs())
}

/// Spray cooling of the wheel rim (W/K).
#[must_use]
pub fn rim_wet_environment_cooling_wk(wetness: f64, speed_ms: f64) -> f64 {
    let w = js::min(1.0, js::max(0.0, wetness));
    smoothstep(0.08, 0.5, w) * (0.45 + 0.035 * speed_ms.abs())
}
