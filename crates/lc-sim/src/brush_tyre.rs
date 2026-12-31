//! The brush tyre family of `VehiclePhysics` (`TyresModelData.curve: 'brush'`,
//! `src/lib/sim/f12026-car/brush-tyre.ts`): force curve, peak slip, combined
//! slip and lag of a tread of elastic bristles under a parabolic pressure.
//!
//! Each axis's theoretical slip (σx = κ / (1 + κ), σy = tan α / (1 + κ)) is
//! normalised to its own peak, and the adhesion-to-sliding boundary follows the
//! normalised combined slip u = (|ux|^p + |uy|^p)^(1/p). For u ≤ 1 the force is
//! the adhesion share `(1 + fullness) · 3u(1 − u)²` along the bristle stress plus
//! the sliding share `u²(3 − 2u)` along the sliding velocity; past the peak it
//! decays toward its sliding level as `level + (1 − level) / (1 + 0.6 · speed ·
//! (u − 1)²)`.

use lc_math::det64;

use crate::config::TyresModelData;
use crate::js;

/// Share of a grip change that the peak slip follows.
const PEAK_SLIP_GRIP_SHARE: f64 = 0.75;
/// Floor of the peak slip as a share of its reference-load value.
const MIN_PEAK_SLIP_SHARE: f64 = 0.25;
const RELAXATION_SMALL_SLIP_FACTOR: f64 = 2.0;
const RELAXATION_LOAD_GAIN: f64 = 0.3;
const RELAXATION_LOAD_REF_N: f64 = 2000.0;
/// Floor of 1 + κ in the theoretical slips.
const MIN_ROLLING_SHARE: f64 = 1e-3;
/// Scale on `falloff_speed` in the post-peak decay.
const POST_PEAK_FALLOFF_SCALE: f64 = 0.6;
/// Floor on the sliding-speed sensitivity past the peak (per m/s).
const MIN_POST_PEAK_SPEED_SENSITIVITY: f64 = 0.0025;

/// A brush tyre's constants, from its compound data (`BrushTyre`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BrushTyre {
    /// tan(peak slip angle) at the reference load.
    pub tan_peak0: f64,
    /// Change of tan(peak slip angle) per reference load of extra load.
    pub tan_peak_per_ref_load: f64,
    /// The reference load (N).
    pub peak_load_ref_n: f64,
    /// Peak slip change with pressure over the optimum.
    pub peak_pressure_gain: f64,
    /// Lateral over longitudinal peak slip.
    pub long_stiffness_mult: f64,
    /// Combined-slip exponent.
    pub exponent: f64,
    /// Extra fullness of the rising branch.
    pub fullness: f64,
    /// Sliding level past the peak.
    pub falloff_level: f64,
    /// Decay rate past the peak (0: the force holds its peak).
    pub falloff_speed: f64,
    /// Grip lost per m/s of sliding speed.
    pub speed_sensitivity: f64,
    /// The data's relaxation length (m).
    pub relaxation_length: f64,
}

impl BrushTyre {
    /// Where the curve's force really peaks, as a share of the slip its data calls the peak (normalised slip 1).
    ///
    /// `(1 + f) 3u(1 − u)² + u²(3 − 2u)` is highest at `u = (1 + f) / (1 + 3f)`: at the data's peak without a fullness
    /// `f`, short of it with one (0.75 of it at `f = 0.2`). V4 publishes its peak slips there, so what aims at them aims at
    /// the most grip; its cars carry no fullness, so that is the data's peak. V3 keeps the TS car's.
    #[must_use]
    pub fn force_peak_share(&self) -> f64 {
        (1.0 + self.fullness) / (1.0 + 3.0 * self.fullness)
    }
}

/// Forces of [`brush_forces`] (`BrushForces`).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct BrushForces {
    /// Longitudinal force as a share of μx·Fz.
    pub fx: f64,
    /// Lateral force as a share of μy·Fz, + toward +σy.
    pub fy: f64,
    /// Normalised combined slip (1 on the peak envelope).
    pub slip_norm: f64,
}

/// The brush constants of a compound's model data, with `tan_peak_angle` and `fz0` as the tyre runtime has them.
#[must_use]
pub fn create_brush_tyre(model: &TyresModelData, tan_peak_angle: f64, fz0: f64) -> BrushTyre {
    let peak_angle = det64::atan(tan_peak_angle);
    let gain = model.peak_slip_load_gain.unwrap_or(0.0);
    BrushTyre {
        tan_peak0: tan_peak_angle,
        tan_peak_per_ref_load: det64::tan((1.0 + gain) * peak_angle) - tan_peak_angle,
        peak_load_ref_n: model.peak_slip_load_ref_n.unwrap_or(fz0),
        peak_pressure_gain: model.peak_slip_pressure_gain.unwrap_or(0.0),
        long_stiffness_mult: model.long_stiffness_mult.unwrap_or_else(|| tan_peak_angle / js::max(1e-3, model.slip_ratio_limit)),
        // `combinedExponent && combinedExponent > 0`: a positive number, else 2
        exponent: match model.combined_exponent {
            Some(e) if e > 0.0 => e,
            _ => 2.0,
        },
        fullness: model.curve_fullness.unwrap_or(0.0),
        falloff_level: model.falloff_level,
        falloff_speed: if model.use_slip_falloff { js::max(0.0, model.falloff_slope) } else { 0.0 },
        speed_sensitivity: model.speed_sensitivity.unwrap_or(0.0),
        relaxation_length: model.relaxation_length_y,
    }
}

/// tan(peak slip angle) at load `fz`, grip state `grip` (1 = full grip) and pressure over the optimum.
#[must_use]
pub fn brush_peak_slip_tan(t: &BrushTyre, fz: f64, grip: f64, pressure_ratio: f64) -> f64 {
    let loaded = t.tan_peak0 + ((fz - t.peak_load_ref_n) / t.peak_load_ref_n) * t.tan_peak_per_ref_load;
    let peak = (loaded * (1.0 + PEAK_SLIP_GRIP_SHARE * (grip - 1.0))) / (1.0 + t.peak_pressure_gain * (pressure_ratio - 1.0));
    js::max(MIN_PEAK_SLIP_SHARE * t.tan_peak0, peak)
}

/// Post-peak force share at normalised slip `u` (> 1).
fn brush_post_peak(t: &BrushTyre, u: f64) -> f64 {
    if t.falloff_speed <= 0.0 {
        return 1.0;
    }
    let excess = u - 1.0;
    t.falloff_level + (1.0 - t.falloff_level) / (1.0 + POST_PEAK_FALLOFF_SCALE * t.falloff_speed * excess * excess)
}

/// Force share (1 at the peak) at slip `slip` for a peak slip `peak`.
#[must_use]
pub fn brush_curve(t: &BrushTyre, slip: f64, peak: f64) -> f64 {
    let u = slip / peak;
    if u <= 1.0 {
        let free = 1.0 - u;
        return 1.0 - free * free * free + t.fullness * 3.0 * u * free * free;
    }
    brush_post_peak(t, u)
}

/// Slip stiffness at the curve's origin (force share per unit slip) for a peak slip `peak`.
#[must_use]
pub fn brush_slip_stiffness(t: &BrushTyre, peak: f64) -> f64 {
    (3.0 * (1.0 + t.fullness)) / peak
}

/// The `exp`-norm of `(ax, ay)`: V8's `Math.hypot` for 2, else `(ax^p + ay^p)^(1/p)` with `Math.pow`.
fn p_norm(ax: f64, ay: f64, exp: f64) -> f64 {
    if exp == 2.0 { js::hypot(ax, ay) } else { js::pow(js::pow(ax, exp) + js::pow(ay, exp), 1.0 / exp) }
}

/// Combined-slip forces from slip ratio `kappa` and tan(slip angle) `tan_alpha` at a lateral peak slip `peak`.
/// Writes `out`.
pub fn brush_forces(t: &BrushTyre, kappa: f64, tan_alpha: f64, peak: f64, out: &mut BrushForces) {
    let rolling = js::max(MIN_ROLLING_SHARE, 1.0 + kappa);
    let sx = kappa / rolling;
    let sy = tan_alpha / rolling;
    let peak_x = peak / t.long_stiffness_mult;
    let ux = sx / peak_x;
    let uy = sy / peak;
    let u = p_norm(ux.abs(), uy.abs(), t.exponent);
    out.slip_norm = u;
    if u < 1e-9 {
        out.fx = 0.0;
        out.fy = 0.0;
        return;
    }
    let s = p_norm(sx.abs(), sy.abs(), t.exponent);
    let dir_sx = sx / s;
    let dir_sy = sy / s;
    if u <= 1.0 {
        let free = 1.0 - u;
        let f_adh = (1.0 + t.fullness) * 3.0 * u * free * free;
        let f_slide = u * u * (3.0 - 2.0 * u);
        out.fx = f_adh * (ux / u) + f_slide * dir_sx;
        out.fy = f_adh * (uy / u) + f_slide * dir_sy;
    } else {
        let f_post = brush_post_peak(t, u);
        out.fx = f_post * dir_sx;
        out.fy = f_post * dir_sy;
    }
}

/// The tyre's lag (m) at load `fz` and normalised slip `slip_norm`.
#[must_use]
pub fn brush_relaxation_length(t: &BrushTyre, fz: f64, slip_norm: f64) -> f64 {
    let small =
        RELAXATION_SMALL_SLIP_FACTOR * t.relaxation_length * (1.0 + RELAXATION_LOAD_GAIN * (fz / RELAXATION_LOAD_REF_N - 1.0));
    let k = js::min(1.0, js::max(0.0, slip_norm));
    js::max(0.25 * t.relaxation_length, small + (t.relaxation_length - small) * k)
}

/// Grip multiplier for a sliding speed `slide_ms` at normalised combined slip `slip_norm` (TS default 1).
#[must_use]
pub fn brush_speed_grip(t: &BrushTyre, slide_ms: f64, slip_norm: f64) -> f64 {
    let base = t.speed_sensitivity * slide_ms;
    if slip_norm <= 1.0 || t.speed_sensitivity >= MIN_POST_PEAK_SPEED_SENSITIVITY {
        return 1.0 / (1.0 + base);
    }
    let excess_slide_ms = slide_ms * (1.0 - 1.0 / slip_norm);
    1.0 / (1.0 + base + (MIN_POST_PEAK_SPEED_SENSITIVITY - t.speed_sensitivity) * excess_slide_ms)
}
