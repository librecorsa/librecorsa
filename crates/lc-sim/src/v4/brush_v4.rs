//! A three-strip parabolic brush: the tyre's horizontal forces, aligning and overturning moments from its contact
//! patch's bristles.
//!
//! Each strip (inner, middle, outer: a third of the tread's width each) carries its share of the load under a parabolic
//! pressure along the patch, and the tread's bristle stiffness in the same share (a tread pressed harder is stiffer).
//! Over a strip of load `Fz_s` and stiffness `C_s = C Fz_s / Fz`, at theoretical slip `σ = (σx, σy)` the adhesion zone
//! shrinks with
//! `θ = ‖C_s σ‖ / (3 μ Fz_s)` (per axis, `θ_i = C_s,i σ_i / (3 μ_i Fz_s)`), and the strip's force is
//!
//! - `F = μ Fz_s (3θ − 3θ² + θ³)` along the slip while `θ < 1` (its slope at zero slip is `C_s`),
//! - `F = μ Fz_s` once the whole strip slides (`θ ≥ 1`),
//!
//! with its pneumatic trail emerging from the adhesion zone, `t_p = (a/3)(1 − θ)³ / (1 − θ + θ²/3)`, falling from `a/3`
//! to zero at `θ = 1`. The tread stiffness `C` is set from the tyre's peak slip so the tyre peaks where the V3 brush
//! curve does: `C = 3 μ Fz / tan α_peak`, so `θ = σ / tan α_peak` in every strip, and the summed small-slip stiffness
//! is the compound's `3 (1 + f) μ Fz / tan α_peak` however the load lies across the tread. (A stiffness split evenly
//! across the strips instead peaks the tyre late, at `3 · max share` of its peak slip, by 1.3 to 1.65 times on a cambered
//! tyre; scaling the peak back by that factor, as before, made the tyre that much stiffer at small slip than its data.)
//! The strips' loads still set their heat, the overturning moment and the trail's weighting.
//!
//! - Static to sliding friction: the tyre's `μ` is its peak (the data's, as V3 reads it), reached as the strip starts to
//!   slide whole; past it the strip rubs at a lower coefficient as its sliding speed rises,
//!   `μ_eff = μ (1 − (1 − L) λ (1 − e^(−v_s / v_ref)))` with `L` the tyre's sliding level and `λ = (1 − 1/θ)²` the
//!   sliding weight past the peak (0 up to `θ = 1` with `λ' = 0` there, so the force stays C¹ across the peak; 1 once
//!   locked, where the strip rubs at `L` of its peak).
//! - Camber thrust: the lean's own slip, `tan α_γ = k_γ sin γ`, inside the slip vector (`σy = (tan α − k_γ sin γ)/(1 + κ)`),
//!   smooth through zero slip, with no sign switch on the slip's direction.
//! - The road's unevenness across the patch ([`lc_track::EnvelopedContact::strip_dz`]) loads a strip standing higher.
//!
//! On the car the brush runs on the compound's own curve ([`brush_v4_curve`] with its [`BrushTyre`]), the shape the
//! data's grip and peak slip were measured and tuned with: its combined-slip exponent in each strip's `θ`, its fullness
//! on the rising branch (slope `3 (1 + f)` at zero slip), and, in place of the sliding-speed level above, its fall past
//! the peak over the tyre's normalised slip (the most loaded strip's `θ`) and its grip loss with sliding speed. Without
//! those, a front tyre run deep past its peak held its whole peak grip while a driven rear lost more of its combined
//! grip on a circle than the data's squarer envelope gives, and the car spun under power where the data's car holds.

use crate::brush_tyre::{BrushTyre, brush_curve, brush_speed_grip};
use crate::js;
use lc_math::det64;

/// Floor of `1 + κ` in the theoretical slips.
const MIN_ROLLING_SHARE: f64 = 1e-3;
/// Sliding speed (m/s) over which the sliding friction falls to its level.
pub const SLIDE_REF_MS: f64 = 10.0;
/// Overturning moment: the strips' load centroid's lever as a share of their spacing (a strip's load sits at its
/// pressure centroid, near the patch's middle, not at the strip's own centre).
const STRIP_CENTROID_LEVER_SHARE: f64 = 0.18;
/// Floor of a strip's share of the load after the road's unevenness.
const MIN_STRIP_SHARE: f64 = 0.02;
/// Saturation scale for the V4 post-peak braking falloff drop `(1 - falloff_level)`: moderates steep compound drops
/// into a realistic dry-slick locked plateau (~5.5–8 % before sliding-speed and flash-thermal loss) while preserving
/// small-drop compounds.
const BRAKE_DROP_SAT: f64 = 0.13;
/// Knee share of `brake_drop` for the initial post-peak breakaway (`d_std / (1 + d_std / d_knee)`): preserves the
/// compound's peak-slip ABS feedback right past `theta = 1`, then flattens into a broad, strictly monotonic scrub
/// plateau across `-15..-50 %` slip before converging quadratically (`eta²`) to the locked floor for brisk unlock
/// recovery.
const BRAKE_BREAKAWAY_SHARE: f64 = 0.45;
/// Sliding-speed friction sensitivity (per m/s) applied to excess sliding velocity beyond the braking peak.
const BRAKE_POST_PEAK_SPEED_SENS: f64 = 0.0004;

/// The patch and tread of one tyre this step.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BrushV4Params {
    /// tan(lateral peak slip angle) of the tyre (and of each strip).
    pub tan_peak: f64,
    /// Lateral over longitudinal peak slip.
    pub long_stiffness_mult: f64,
    /// Contact patch half-length `a` (m).
    pub half_length_m: f64,
    /// Tread width (m).
    pub width_m: f64,
    /// Sliding friction over static at full sliding speed.
    pub slide_level: f64,
    /// A strip's vertical rate (N/m), loading a strip the road stands higher under.
    pub strip_rate_n_m: f64,
}

/// The slip and load state at the patch.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct BrushV4Input {
    /// Patch load (N).
    pub fz: f64,
    /// Peak friction, longitudinal and lateral.
    pub mu_x: f64,
    pub mu_y: f64,
    /// Lagged slip ratio.
    pub kappa: f64,
    /// Lagged tan(slip angle).
    pub tan_alpha: f64,
    /// Camber's slip `k_γ sin γ` (+ for a lean to the left, pushing the patch left).
    pub tan_alpha_camber: f64,
    /// −1 for a left wheel, +1 for a right one (the inner strip's side, along the wheel's left).
    pub inward: f64,
    /// The strips' shares of the load: inner, middle, outer.
    pub shares: [f64; 3],
    /// The road's height under each strip off the patch's plane (m): inner, middle, outer.
    pub strip_dz: [f64; 3],
    /// Sliding velocity, longitudinal and lateral (m/s).
    pub vsx: f64,
    pub vsy: f64,
}

/// The brush's forces and moments, in the wheel frame (x forward, y left).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct BrushV4Output {
    pub fx: f64,
    pub fy: f64,
    /// Aligning moment about the normal (N m).
    pub mz_align: f64,
    /// Overturning moment from the strips' load centroid (N m, about the heading).
    pub mx_overturn: f64,
    /// The aligning moment's lever behind the patch centre (m).
    pub pneumatic_trail_m: f64,
    /// Load-weighted share of the patch sliding (0–1).
    pub sliding_fraction: f64,
    /// Load-weighted adhesion use `θ` (1 at the peak).
    pub slip_norm: f64,
    /// Cornering and longitudinal slip stiffness (N per unit slip).
    pub cornering_stiffness: f64,
    pub long_stiffness: f64,
    /// Per strip (inner, middle, outer).
    pub strip_fz: [f64; 3],
    pub strip_fx: [f64; 3],
    pub strip_fy: [f64; 3],
    /// Frictional power in each strip (W).
    pub strip_power_w: [f64; 3],
}

/// `x / √(x² + ε²)`: a sign that is smooth through zero.
#[must_use]
pub fn smooth_sign(x: f64, eps: f64) -> f64 {
    x / det64::sqrt(x * x + eps * eps)
}

/// The force share `3θ − 3θ² + θ³` of the adhesion curve (1 from `θ = 1`).
#[must_use]
pub fn force_share(theta: f64) -> f64 {
    if theta >= 1.0 { 1.0 } else { theta * (3.0 - 3.0 * theta + theta * theta) }
}

/// The pneumatic trail `(a/3)(1 − θ)³ / (1 − θ + θ²/3)` (zero once sliding).
#[must_use]
pub fn pneumatic_trail(a: f64, theta: f64) -> f64 {
    if theta >= 1.0 {
        return 0.0;
    }
    let free = 1.0 - theta;
    (a / 3.0) * free * free * free / (free + theta * theta / 3.0)
}

/// The strips' loads: their shares of `fz`, each raised by the road standing `strip_dz` higher under it, held above
/// [`MIN_STRIP_SHARE`] and summing to `fz`.
#[must_use]
pub fn strip_loads(fz: f64, shares: &[f64; 3], strip_dz: &[f64; 3], strip_rate: f64) -> [f64; 3] {
    let mut l = [0.0; 3];
    let mut sum = 0.0;
    for s in 0..3 {
        let dz = if strip_dz[s].is_finite() { strip_dz[s] } else { 0.0 };
        l[s] = (shares[s] * fz + strip_rate * dz).max(MIN_STRIP_SHARE * fz);
        sum += l[s];
    }
    if sum > 0.0 {
        for v in &mut l {
            *v *= fz / sum;
        }
    }
    l
}

/// The combined adhesion use `(|tx|^e + |ty|^e)^(1/e)` of a strip (the Euclidean norm at `e = 2`).
fn combined_theta(tx: f64, ty: f64, exponent: f64) -> f64 {
    if exponent == 2.0 { det64::sqrt(tx * tx + ty * ty) } else { js::pow(js::pow(tx.abs(), exponent) + js::pow(ty.abs(), exponent), 1.0 / exponent) }
}

/// The brush's forces at `inp` on its own sliding-speed level (`p.slide_level`). Writes `out`.
pub fn brush_v4(p: &BrushV4Params, inp: &BrushV4Input, out: &mut BrushV4Output) {
    brush_v4_curve(p, None, inp, out);
}

/// The brush's forces at `inp`, on the compound's own curve `curve` when given (see the module notes), else on
/// `p.slide_level`. Writes `out`.
pub fn brush_v4_curve(p: &BrushV4Params, curve: Option<&BrushTyre>, inp: &BrushV4Input, out: &mut BrushV4Output) {
    *out = BrushV4Output::default();
    let fz = inp.fz;
    if fz.is_nan() || fz <= 0.0 {
        return;
    }
    let tan_peak = p.tan_peak.max(1e-4);
    let peak_x = tan_peak / p.long_stiffness_mult.max(1e-3);
    let (exponent, fullness) = curve.map_or((2.0, 0.0), |t| (t.exponent, t.fullness));
    out.cornering_stiffness = 3.0 * (1.0 + fullness) * inp.mu_y * fz / tan_peak;
    out.long_stiffness = 3.0 * (1.0 + fullness) * inp.mu_x * fz / peak_x;
    let rolling = (1.0 + inp.kappa).max(MIN_ROLLING_SHARE);
    let sx = inp.kappa / rolling;
    let sy = (inp.tan_alpha - inp.tan_alpha_camber) / rolling;
    let v_slide = det64::sqrt(inp.vsx * inp.vsx + inp.vsy * inp.vsy);
    let slide_drop = (1.0 - p.slide_level.clamp(0.0, 1.0)) * (1.0 - det64::exp(-v_slide / SLIDE_REF_MS));
    let loads = strip_loads(fz, &inp.shares, &inp.strip_dz, p.strip_rate_n_m);
    // θ per axis: C_s σ / (3 μ Fz_s) with C_s = C Fz_s / Fz, C = 3 μ Fz / peak: the same in every strip
    let tx = sx / peak_x;
    let ty = sy / tan_peak;
    let theta = combined_theta(tx, ty, exponent);
    // A sliding patch rubs along its slip: the direction of the slips themselves, not of their shares of the peak (which
    // differ where the tyre's longitudinal and lateral peaks do), as the V3 brush has it
    let slip = combined_theta(sx, sy, exponent);
    let slide_dir = if slip > 1e-12 { (sx / slip, sy / slip) } else { (0.0, 0.0) };
    // The compound's curve: its fall past the peak over the tyre's normalised slip and its grip loss with sliding speed,
    // on the whole patch. Under braking past the peak (`kappa < 0`, `theta > 1`), theoretical slip `kappa / (1 + kappa)`
    // diverges hyperbolically as the wheel approaches lock; map the braking excess onto the bounded practical progress
    // `eta = (theta - 1) * peak_x / (1 + theta * peak_x)` in `[0, 1)` so incipient lock (`-10..-25 %` slip) forms a
    // progressive, catchable scrub band and full lock retains a realistic ~8–12 % grip drop without trapping the wheel
    // in extreme unlock hysteresis. Blended smoothly by longitudinal braking share so lateral slip and throttle wheelspin
    // stay exact.
    let curve_scale = curve.map(|t| {
        if theta <= 1.0 {
            return brush_speed_grip(t, v_slide, theta);
        }
        let post_std = brush_curve(t, theta, 1.0);
        let scale_std = post_std * brush_speed_grip(t, v_slide, theta);
        // Activate the braking post-peak blend only once longitudinal braking slip exceeds its own peak (`tx < -1`),
        // smoothly weighted against lateral slip `ty`: pure braking gets 1.0 immediately past `theta = 1`, while
        // cornering and trail braking below longitudinal lock keep the exact V4 lateral falloff balance.
        let ex = (-tx - 1.0).max(0.0);
        let brake_share = if ex > 0.0 {
            let ex2 = ex * ex;
            ex2 / (ex2 + ty * ty)
        } else {
            0.0
        };
        if brake_share <= 0.0 {
            return scale_std;
        }
        let eta = ((theta - 1.0) * peak_x) / (1.0 + theta * peak_x);
        let raw_drop = (1.0 - t.falloff_level).clamp(0.0, 1.0);
        let post_brake = if t.falloff_speed > 0.0 && raw_drop > 0.0 {
            let brake_drop = raw_drop / (1.0 + raw_drop / BRAKE_DROP_SAT);
            let d_knee = BRAKE_BREAKAWAY_SHARE * brake_drop;
            let d_std = (1.0 - post_std).max(0.0);
            let d_step = d_std / (1.0 + d_std / d_knee);
            let d_step_max = raw_drop / (1.0 + raw_drop / d_knee);
            1.0 - (d_step + (brake_drop - d_step_max) * eta * eta)
        } else {
            1.0
        };
        let v_slide_peak = v_slide * (1.0 + theta * peak_x) / (theta * (1.0 + peak_x));
        let v_slide_excess = (v_slide - v_slide_peak).max(0.0);
        let speed_brake = 1.0 / (1.0 + t.speed_sensitivity * v_slide_peak + BRAKE_POST_PEAK_SPEED_SENS * v_slide_excess);
        let scale_brake = post_brake * speed_brake;
        scale_std + brake_share * (scale_brake - scale_std)
    });
    let a = p.half_length_m;
    let mut mz = 0.0;
    let mut trail_w = 0.0;
    let mut trail_sum = 0.0;
    for s in 0..3 {
        let fz_s = loads[s];
        let (gx, gy, trail) = if theta < 1.0 {
            // The adhesion zone's force along each axis's own slip, μ_i Fz_s (1 + f) 3 θ_i (1 − θ)², and the sliding
            // zone's, μ Fz_s θ² (3 − 2θ), along the slip itself (3 − 3θ + θ² of θ_i in pure slip at f = 0)
            let free = 1.0 - theta;
            let adhesion = (1.0 + fullness) * 3.0 * free * free;
            let sliding = theta * theta * (3.0 - 2.0 * theta);
            (adhesion * tx + sliding * slide_dir.0, adhesion * ty + sliding * slide_dir.1, pneumatic_trail(a, theta))
        } else {
            (slide_dir.0, slide_dir.1, 0.0)
        };
        let mu_scale = curve_scale.unwrap_or_else(|| {
            let lambda = if theta > 1.0 {
                let past = 1.0 - 1.0 / theta;
                past * past
            } else {
                0.0
            };
            1.0 - slide_drop * lambda
        });
        let fx_s = inp.mu_x * mu_scale * fz_s * gx;
        let fy_s = -inp.mu_y * mu_scale * fz_s * gy;
        out.strip_fz[s] = fz_s;
        out.strip_fx[s] = fx_s;
        out.strip_fy[s] = fy_s;
        out.strip_power_w[s] = (fx_s * inp.vsx).abs() + (fy_s * inp.vsy).abs();
        out.fx += fx_s;
        out.fy += fy_s;
        mz -= fy_s * trail;
        trail_w += fy_s.abs();
        trail_sum += fy_s.abs() * trail;
        out.sliding_fraction += fz_s / fz * theta.min(1.0);
        out.slip_norm += fz_s / fz * theta;
    }
    out.mz_align = mz;
    out.pneumatic_trail_m = if trail_w > 1e-9 * fz { trail_sum / trail_w } else { a / 3.0 };
    // The load centroid across the strips: inner at `inward · w/3`, outer opposite
    out.mx_overturn = inp.inward * (loads[0] - loads[2]) * (p.width_m / 3.0) * STRIP_CENTROID_LEVER_SHARE;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params() -> BrushV4Params {
        BrushV4Params { tan_peak: 0.12, long_stiffness_mult: 1.15, half_length_m: 0.08, width_m: 0.315, slide_level: 0.85, strip_rate_n_m: 90_000.0 }
    }

    fn input(tan_alpha: f64) -> BrushV4Input {
        BrushV4Input { fz: 4000.0, mu_x: 1.7, mu_y: 1.8, tan_alpha, inward: -1.0, shares: [1.0 / 3.0; 3], ..Default::default() }
    }

    #[test]
    fn matches_the_v3_curve_below_the_peak_on_an_even_load() {
        // 1 − (1 − u)³ is 3u − 3u² + u³
        for k in 0..=20 {
            let u = f64::from(k) / 20.0;
            let free = 1.0 - u;
            assert!((force_share(u) - (1.0 - free * free * free)).abs() < 1e-14);
        }
        let mut o = BrushV4Output::default();
        brush_v4(&params(), &input(0.12), &mut o);
        assert!((o.fy + 1.8 * 4000.0).abs() < 1e-6, "{}", o.fy);
        assert!(o.pneumatic_trail_m.abs() < 1e-12 && (o.sliding_fraction - 1.0).abs() < 1e-12);
    }

    #[test]
    fn an_uneven_load_keeps_the_tyres_slope_and_peak() {
        // A cambered tyre: its forces are the even tyre's at every slip, small-slip stiffness and peak alike
        let (mut even, mut uneven) = (BrushV4Output::default(), BrushV4Output::default());
        for ta in [1e-5, 0.03, 0.06, 0.12, 0.18] {
            brush_v4(&params(), &input(ta), &mut even);
            brush_v4(&params(), &BrushV4Input { shares: [0.64, 0.16, 0.20], ..input(ta) }, &mut uneven);
            assert!((uneven.fy - even.fy).abs() <= 1e-9 * even.fy.abs().max(1e-3), "{ta}: {} vs {}", uneven.fy, even.fy);
            assert_eq!(uneven.cornering_stiffness, even.cornering_stiffness);
        }
    }

    #[test]
    fn small_slip_slope_and_trail() {
        let mut o = BrushV4Output::default();
        brush_v4(&params(), &input(1e-5), &mut o);
        let c = 3.0 * 1.8 * 4000.0 / 0.12;
        assert!((o.fy / 1e-5 + c).abs() / c < 1e-3, "{} vs {c}", o.fy / 1e-5);
        assert!((o.pneumatic_trail_m - 0.08 / 3.0).abs() < 1e-4);
        assert!((o.cornering_stiffness - c).abs() < 1e-6);
    }

    #[test]
    fn on_the_compound_curve_an_even_load_follows_the_v3_brush_in_pure_slip() {
        use crate::brush_tyre::{BrushForces, brush_forces};
        let t = BrushTyre {
            tan_peak0: 0.12,
            tan_peak_per_ref_load: 0.0,
            peak_load_ref_n: 4000.0,
            peak_pressure_gain: 0.0,
            long_stiffness_mult: 1.2,
            exponent: 2.2,
            fullness: 0.2,
            falloff_level: 0.85,
            falloff_speed: 4.0,
            speed_sensitivity: 0.002,
            relaxation_length: 0.1,
        };
        let p = BrushV4Params { long_stiffness_mult: t.long_stiffness_mult, ..params() };
        let speed = 30.0;
        for k in 1..=60 {
            let s = 0.4 * f64::from(k) / 60.0;
            // Lateral
            let i = BrushV4Input { tan_alpha: s, vsy: speed * s, ..input(0.0) };
            let mut o = BrushV4Output::default();
            brush_v4_curve(&p, Some(&t), &i, &mut o);
            let mut b = BrushForces::default();
            brush_forces(&t, 0.0, s, 0.12, &mut b);
            let fy3 = -1.8 * 4000.0 * b.fy * brush_speed_grip(&t, speed * s, b.slip_norm);
            assert!((o.fy - fy3).abs() < 1e-9 * fy3.abs().max(1.0), "lateral {s}: {} vs {fy3}", o.fy);
            // Longitudinal
            let i = BrushV4Input { kappa: s, vsx: speed * s, ..input(0.0) };
            brush_v4_curve(&p, Some(&t), &i, &mut o);
            brush_forces(&t, s, 0.0, 0.12, &mut b);
            let fx3 = 1.7 * 4000.0 * b.fx * brush_speed_grip(&t, speed * s, b.slip_norm);
            assert!((o.fx - fx3).abs() < 1e-9 * fx3.abs().max(1.0), "longitudinal {s}: {} vs {fx3}", o.fx);
        }
        // The slope at zero slip carries the fullness
        let mut o = BrushV4Output::default();
        brush_v4_curve(&p, Some(&t), &input(1e-6), &mut o);
        assert!((o.fy / 1e-6 + o.cornering_stiffness).abs() / o.cornering_stiffness < 1e-4);
    }

    #[test]
    fn on_the_compound_curve_a_cambered_tyre_follows_the_v3_brush_in_combined_slip() {
        use crate::brush_tyre::{BrushForces, brush_forces};
        // Longitudinal and lateral peaks apart (the sliding force along the slip, not along its shares of the peaks)
        let t = BrushTyre {
            tan_peak0: 0.12,
            tan_peak_per_ref_load: 0.0,
            peak_load_ref_n: 4000.0,
            peak_pressure_gain: 0.0,
            long_stiffness_mult: 1.3,
            exponent: 2.1,
            fullness: 0.25,
            falloff_level: 0.85,
            falloff_speed: 4.0,
            speed_sensitivity: 0.002,
            relaxation_length: 0.1,
        };
        let p = BrushV4Params { long_stiffness_mult: t.long_stiffness_mult, ..params() };
        let speed = 30.0;
        for kk in 0..=8 {
            for ka in 0..=8 {
                let (kappa, ta) = (0.03 * f64::from(kk), 0.04 * f64::from(ka));
                let (vsx, vsy) = (speed * kappa, speed * ta);
                let i = BrushV4Input { kappa, tan_alpha: ta, vsx, vsy, shares: [0.55, 0.34, 0.11], ..input(0.0) };
                let mut o = BrushV4Output::default();
                brush_v4_curve(&p, Some(&t), &i, &mut o);
                let mut b = BrushForces::default();
                brush_forces(&t, kappa, ta, 0.12, &mut b);
                let g = brush_speed_grip(&t, js::hypot(vsx, vsy), b.slip_norm);
                let (fx3, fy3) = (1.7 * 4000.0 * b.fx * g, -1.8 * 4000.0 * b.fy * g);
                assert!((o.fx - fx3).abs() < 1e-9 * 4000.0, "κ {kappa} tan α {ta}: fx {} vs {fx3}", o.fx);
                assert!((o.fy - fy3).abs() < 1e-9 * 4000.0, "κ {kappa} tan α {ta}: fy {} vs {fy3}", o.fy);
            }
        }
    }

    #[test]
    fn a_raised_strip_takes_load_and_loads_sum() {
        let l = strip_loads(4000.0, &[1.0 / 3.0; 3], &[0.004, 0.0, -0.004], 90_000.0);
        assert!(l[0] > l[1] && l[1] > l[2]);
        assert!((l[0] + l[1] + l[2] - 4000.0).abs() < 1e-9);
    }

    fn slick_curve() -> BrushTyre {
        BrushTyre {
            tan_peak0: 0.1104,
            tan_peak_per_ref_load: 0.0,
            peak_load_ref_n: 4000.0,
            peak_pressure_gain: 0.0,
            long_stiffness_mult: 1.12,
            exponent: 2.0,
            fullness: 0.17,
            falloff_level: 0.84,
            falloff_speed: 3.0,
            speed_sensitivity: 0.002632,
            relaxation_length: 0.1,
        }
    }

    #[test]
    fn v4_braking_preserves_pre_peak_and_is_continuous_at_boundaries() {
        use crate::brush_tyre::{BrushForces, brush_forces};
        let t = slick_curve();
        let p = BrushV4Params { tan_peak: t.tan_peak0, long_stiffness_mult: t.long_stiffness_mult, ..params() };
        let peak_x = p.tan_peak / p.long_stiffness_mult;
        let k_peak = -peak_x / (1.0 + peak_x);
        let speed = 50.0;

        // Pre-peak braking matches V3 brush_forces * brush_speed_grip exactly
        for frac in [0.1, 0.4, 0.75, 0.99] {
            let k = k_peak * frac;
            let i = BrushV4Input { kappa: k, vsx: speed * k, ..input(0.0) };
            let mut o = BrushV4Output::default();
            brush_v4_curve(&p, Some(&t), &i, &mut o);
            let mut b = BrushForces::default();
            brush_forces(&t, k, 0.0, p.tan_peak, &mut b);
            let fx3 = 1.7 * 4000.0 * b.fx * brush_speed_grip(&t, (speed * k).abs(), b.slip_norm);
            assert!((o.fx - fx3).abs() < 1e-9 * 4000.0, "pre-peak k={k}: {} vs {fx3}", o.fx);
        }

        // Continuous across theta = 1.0 in pure braking and in trail braking
        for ta in [0.0, 0.05, 0.08] {
            // Find kappa where theta = 1.0
            let ty_at = |k: f64| ta / ((1.0 + k) * p.tan_peak);
            let tx_at = |k: f64| k / ((1.0 + k) * peak_x);
            let mut lo = k_peak;
            let mut hi = 0.0;
            for _ in 0..50 {
                let mid = 0.5 * (lo + hi);
                let th = combined_theta(tx_at(mid), ty_at(mid), t.exponent);
                if th > 1.0 { lo = mid; } else { hi = mid; }
            }
            let k0 = 0.5 * (lo + hi);
            let (mut below, mut above) = (BrushV4Output::default(), BrushV4Output::default());
            let ib = BrushV4Input { kappa: k0 + 1e-6, tan_alpha: ta, vsx: speed * (k0 + 1e-6), vsy: speed * ta, ..input(0.0) };
            let ia = BrushV4Input { kappa: k0 - 1e-6, tan_alpha: ta, vsx: speed * (k0 - 1e-6), vsy: speed * ta, ..input(0.0) };
            brush_v4_curve(&p, Some(&t), &ib, &mut below);
            brush_v4_curve(&p, Some(&t), &ia, &mut above);
            assert!((below.fx - above.fx).abs() < 1e-3 * 4000.0, "ta={ta}: fx {} vs {}", below.fx, above.fx);
            assert!((below.fy - above.fy).abs() < 1e-3 * 4000.0, "ta={ta}: fy {} vs {}", below.fy, above.fy);
        }

        // Continuous across kappa = 0.0 while sliding laterally (theta > 1.0)
        let ta = 0.22;
        let (mut neg, mut zero, mut pos) = (BrushV4Output::default(), BrushV4Output::default(), BrushV4Output::default());
        brush_v4_curve(&p, Some(&t), &BrushV4Input { kappa: -1e-6, tan_alpha: ta, vsx: -5e-5, vsy: speed * ta, ..input(0.0) }, &mut neg);
        brush_v4_curve(&p, Some(&t), &BrushV4Input { kappa: 0.0, tan_alpha: ta, vsx: 0.0, vsy: speed * ta, ..input(0.0) }, &mut zero);
        brush_v4_curve(&p, Some(&t), &BrushV4Input { kappa: 1e-6, tan_alpha: ta, vsx: 5e-5, vsy: speed * ta, ..input(0.0) }, &mut pos);
        assert!((neg.fx - zero.fx).abs() < 0.1 && (neg.fy - zero.fy).abs() < 1e-2, "kappa=0-: {:?} vs {:?}", (neg.fx, neg.fy), (zero.fx, zero.fy));
        assert!((pos.fx - zero.fx).abs() < 0.1 && (pos.fy - zero.fy).abs() < 1e-2, "kappa=0+: {:?} vs {:?}", (pos.fx, pos.fy), (zero.fx, zero.fy));
        assert!((neg.fx + pos.fx).abs() < 1e-4, "smooth slope across kappa=0: {} vs {}", neg.fx, pos.fx);
    }

    #[test]
    fn v4_braking_has_progressive_scrub_plateau_and_meaningful_lock_penalty() {
        let t = slick_curve();
        let p = BrushV4Params { tan_peak: t.tan_peak0, long_stiffness_mult: t.long_stiffness_mult, ..params() };
        let peak_x = p.tan_peak / p.long_stiffness_mult;
        let k_peak = -peak_x / (1.0 + peak_x);
        let speed = 50.0;

        let eval = |k: f64| -> f64 {
            let mut o = BrushV4Output::default();
            brush_v4_curve(&p, Some(&t), &BrushV4Input { kappa: k, vsx: speed * k, ..input(0.0) }, &mut o);
            assert!(o.fx.is_finite() && o.fy.is_finite());
            -o.fx
        };

        let f_peak = eval(k_peak);
        let f_15 = eval(-0.15);
        let f_25 = eval(-0.25);
        let f_50 = eval(-0.50);
        let f_lock = eval(-1.00);
        let f_over = eval(-1.40);

        // Broad, catchable incipient-lock plateau (-15%..-25% slip retains ~96-99% of peak)
        assert!(f_15 / f_peak > 0.975 && f_15 / f_peak < 1.0, "-15% ratio {:.4}", f_15 / f_peak);
        assert!(f_25 / f_peak > 0.955 && f_25 / f_peak < 0.99, "-25% ratio {:.4}", f_25 / f_peak);
        // Monotonic fall past peak toward locked plateau
        assert!(f_peak >= f_15 && f_15 >= f_25 && f_25 >= f_50 && f_50 >= f_lock);
        // Full lock still imposes a meaningful ~7-12% dry-slick penalty
        let lock_ratio = f_lock / f_peak;
        assert!((0.88..=0.93).contains(&lock_ratio), "locked ratio {:.4} (drop {:.1}%)", lock_ratio, (1.0 - lock_ratio) * 100.0);
        assert!(f_over > 0.0 && f_over <= f_lock);
    }
}
