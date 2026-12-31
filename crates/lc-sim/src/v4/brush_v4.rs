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
//!   slide whole; past it the strip rubs at a lower coefficient as its sliding speed rises ([`crate::v4::slide_v4`]).
//! - Camber thrust: the lean's own slip, `tan α_γ = k_γ sin γ`, inside the slip vector (`σy = (tan α − k_γ sin γ)/(1 + κ)`),
//!   smooth through zero slip, with no sign switch on the slip's direction.
//! - The road's unevenness across the patch ([`lc_track::EnvelopedContact::strip_dz`]) loads a strip standing higher.
//!
//! On the car the brush runs on the compound's own curve ([`brush_v4_curve`] with its [`BrushTyre`]): its combined-slip
//! exponent in each strip's `θ` and its small grip loss with sliding speed. Without those, a driven rear lost more of its
//! combined grip on a circle than the data's squarer envelope gives, and the car spun under power where the data's car
//! holds. A curve's fullness `f` on the rising branch (slope `3 (1 + f)` at zero slip) is worked here too, but no car's
//! tyre carries one: it puts the peak short of the slip the data gives for it (`vehicle::state`). Its fall past the peak
//! is not the compound's (V3's, a share of the slip alone, near 0.85 from 15° to 90° on most cars and none at all on
//! three) but the sliding law's above.

use crate::brush_tyre::BrushTyre;
use crate::js;
use crate::v4::slide_v4::Slide;
use lc_math::det64;

/// Floor of `1 + κ` in the theoretical slips.
const MIN_ROLLING_SHARE: f64 = 1e-3;
/// The most slip the tread's lag follows, on either axis.
const MAX_SLIP: f64 = 5.0;
/// Overturning moment: the strips' load centroid's lever as a share of their spacing (a strip's load sits at its
/// pressure centroid, near the patch's middle, not at the strip's own centre).
const STRIP_CENTROID_LEVER_SHARE: f64 = 0.18;
/// Floor of a strip's share of the load after the road's unevenness.
const MIN_STRIP_SHARE: f64 = 0.02;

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
    /// What the tyre grips with once it slides ([`crate::v4::slide_v4`]).
    pub slide: Slide,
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
    /// The speed of the wheel's surface, what brings fresh rubber into the patch (m/s; 0: locked).
    pub surface_ms: f64,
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
    /// What sliding leaves of the tyre's grip: its own small loss with speed, and past the peak [`Slide::share`].
    pub sliding_grip: f64,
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

/// The rack's pneumatic trail `(a/3) · ((1 − θ)² + θ · brush_trail_share(θ))` (zero once sliding):
/// matches the brush's zero-slip trail `a/3` and falls smoothly toward zero at `θ = 1`, staying above the
/// bare rigid-brush curve through moderate slip as a compliant carcass does ([`crate::steering_torque::rack_trail_share`]).
#[must_use]
pub fn rack_pneumatic_trail(a: f64, theta: f64) -> f64 {
    if !theta.is_finite() || theta >= 1.0 {
        return 0.0;
    }
    (a / 3.0) * crate::steering_torque::rack_trail_share(js::max(0.0, theta), false)
}

/// Optional rack output shoulder. Both intervals join the base curve with its original slope.
#[must_use]
pub fn rack_output_theta(theta: f64) -> f64 {
    if theta > 0.5 && theta < 1.0 {
        let x = if theta < 0.75 { 4.0 * (theta - 0.5) } else { 4.0 * (theta - 0.75) };
        theta - 0.64 * x * x * (1.0 - x) * (1.0 - x)
    } else {
        theta
    }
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

/// The lagged slips `(κ, tan α)` of a tyre rolling at walking pace, held to what its tread can store.
///
/// That slowly the lag does not relax toward a slip, it adds the patch's slide up as a deflection (`σ ds/dt = v_slip −
/// |vx| s`, vehicle/substep.rs). A tread stores no more of one than it holds where the whole patch starts to slide,
/// `θ = 1`; past it the rubber slides over the road and the deflection stays. Without that bound a locked wheel came to
/// rest with its slip of −1 still wound up, ten times the tread's own deflection at the peak, and pushed the stopped car
/// back the way it came until it had unwound.
///
/// `slide_ms` is the patch's sliding speed. The bound holds in full up to half of `free_ms` and opens to none at it, so
/// a slide or a wheelspin faster than that keeps its slip, and a locked wheel's force carries on unbroken as the car
/// slows through `free_ms`, where the relaxing lag hands over to this one.
#[must_use]
pub fn stored_slip(p: &BrushV4Params, exponent: f64, kappa: f64, tan_alpha: f64, slide_ms: f64, free_ms: f64) -> (f64, f64) {
    let open = (2.0 * slide_ms / free_ms - 1.0).max(0.0);
    if open >= 1.0 {
        return (kappa, tan_alpha);
    }
    let rolling = (1.0 + kappa).max(MIN_ROLLING_SHARE);
    let (sx, sy) = (kappa / rolling, tan_alpha / rolling);
    let tan_peak = p.tan_peak.max(1e-4);
    let theta = combined_theta(sx * p.long_stiffness_mult.max(1e-3) / tan_peak, sy / tan_peak, exponent);
    let most = 1.0 / (1.0 - open);
    // (`<=` alone would let a NaN through to the division)
    if theta.is_nan() || theta <= most {
        return (kappa, tan_alpha);
    }
    // Back along the same direction of theoretical slip: κ = σx / (1 − σx), tan α = σy (1 + κ)
    let q = most / theta;
    let k = q * sx / (1.0 - q * sx);
    (k, q * sy * (1.0 + k))
}

/// The slips `(κ, tan α)` held to [`MAX_SLIP`] along their own direction. Held apart, a wheel spinning at more than five
/// times the road speed kept its sideways slip whole and lost most of the other, and the force of its sliding tread
/// turned sideways by a third.
#[must_use]
pub fn hold_slips(kappa: f64, tan_alpha: f64) -> (f64, f64) {
    let over = js::max(kappa.abs(), tan_alpha.abs()) / MAX_SLIP;
    if over > 1.0 { (kappa / over, tan_alpha / over) } else { (kappa, tan_alpha) }
}

/// The brush's forces at `inp` without a compound's curve. Writes `out`.
pub fn brush_v4(p: &BrushV4Params, inp: &BrushV4Input, out: &mut BrushV4Output) {
    brush_v4_curve(p, None, inp, out);
}

/// The brush's forces at `inp`, on the compound's own curve `curve` when given (see the module notes). Writes
/// `out`.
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
    let loads = strip_loads(fz, &inp.shares, &inp.strip_dz, p.strip_rate_n_m);
    // θ per axis: C_s σ / (3 μ Fz_s) with C_s = C Fz_s / Fz, C = 3 μ Fz / peak: the same in every strip
    let tx = sx / peak_x;
    let ty = sy / tan_peak;
    let theta = combined_theta(tx, ty, exponent);
    // A sliding patch rubs along its slip: the direction of the slips themselves, not of their shares of the peak (which
    // differ where the tyre's longitudinal and lateral peaks do). A unit vector whatever the combined-slip exponent, so
    // rubber that slides pushes back with μ times its load in every direction: the exponent shares the adhesion between
    // the axes and is no part of sliding friction. (Its norm used here, as the V3 brush has it, gave a tyre with an
    // exponent over 2 more than that on a diagonal: 8 % on the R33's, at 2.6)
    let slip = det64::sqrt(sx * sx + sy * sy);
    let slide_dir = if slip > 1e-12 { (sx / slip, sy / slip) } else { (0.0, 0.0) };
    // What sliding leaves of the grip, on the whole patch: the law past the peak, on the compound's own loss with sliding
    // speed, which past the peak stays what it is at the peak (`θ = 1`) along the current slip ray so `v_peak` is
    // strictly C⁰ continuous across `θ = 1` for every slip direction (drive, braking, lateral, combined, and cambered).
    let v_peak = if theta > 1.0 {
        let sx_p = sx / theta;
        let sy_p = sy / theta;
        let rolling_p = 1.0 / (1.0 - sx_p).max(MIN_ROLLING_SHARE);
        let kappa_p = sx_p * rolling_p;
        let tan_alpha_p = sy_p * rolling_p + inp.tan_alpha_camber;
        let share_now = det64::sqrt((inp.kappa * inp.kappa + inp.tan_alpha * inp.tan_alpha) / (1.0 + inp.tan_alpha * inp.tan_alpha));
        let share_peak = det64::sqrt((kappa_p * kappa_p + tan_alpha_p * tan_alpha_p) / (1.0 + tan_alpha_p * tan_alpha_p));
        if share_now > 1e-12 { v_slide * js::min(1.0, share_peak / share_now) } else { v_slide }
    } else {
        v_slide
    };
    let slide = p.slide.turning(inp.surface_ms, v_slide).toward(slide_dir.1 * slide_dir.1);
    let mu_scale = slide.share(v_slide, theta) / (1.0 + curve.map_or(0.0, |t| t.speed_sensitivity) * v_peak);
    out.sliding_grip = mu_scale;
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
    use crate::brush_tyre::brush_speed_grip;
    use crate::v4::slide_v4::SLICK;

    fn params() -> BrushV4Params {
        BrushV4Params { tan_peak: 0.12, long_stiffness_mult: 1.15, half_length_m: 0.08, width_m: 0.315, slide: SLICK, strip_rate_n_m: 90_000.0 }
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
    fn on_the_compound_curve_an_even_load_follows_the_v3_brush_in_pure_slip_up_to_the_peak() {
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
            if b.slip_norm <= 1.0 {
                assert!((o.fy - fy3).abs() < 1e-9 * fy3.abs().max(1.0), "lateral {s}: {} vs {fy3}", o.fy);
            } else {
                // Past it the sliding law, on the compound's loss with speed at the peak along the same slip ray
                let share_peak = 0.12 / det64::sqrt(1.0 + 0.12 * 0.12);
                let share_now = s / det64::sqrt(1.0 + s * s);
                let at_peak = speed * s * js::min(1.0, share_peak / share_now);
                let slid = -1.8 * 4000.0 * SLICK.toward(1.0).share(speed * s, s / 0.12) / (1.0 + t.speed_sensitivity * at_peak);
                assert!((o.fy - slid).abs() < 1e-9 * slid.abs(), "lateral {s}: {} vs {slid}", o.fy);
            }
            // Longitudinal
            let i = BrushV4Input { kappa: s, vsx: speed * s, ..input(0.0) };
            brush_v4_curve(&p, Some(&t), &i, &mut o);
            brush_forces(&t, s, 0.0, 0.12, &mut b);
            let fx3 = 1.7 * 4000.0 * b.fx * brush_speed_grip(&t, speed * s, b.slip_norm);
            if b.slip_norm <= 1.0 {
                assert!((o.fx - fx3).abs() < 1e-9 * fx3.abs().max(1.0), "longitudinal {s}: {} vs {fx3}", o.fx);
            }
        }
        // The slope at zero slip carries the fullness
        let mut o = BrushV4Output::default();
        brush_v4_curve(&p, Some(&t), &input(1e-6), &mut o);
        assert!((o.fy / 1e-6 + o.cornering_stiffness).abs() / o.cornering_stiffness < 1e-4);
    }

    #[test]
    fn on_the_compound_curve_a_cambered_tyre_follows_the_v3_brush_in_combined_slip_up_to_the_peak() {
        use crate::brush_tyre::{BrushForces, brush_forces};
        // Longitudinal and lateral peaks apart (the sliding force along the slip, not along its shares of the peaks)
        let t = BrushTyre {
            tan_peak0: 0.12,
            tan_peak_per_ref_load: 0.0,
            peak_load_ref_n: 4000.0,
            peak_pressure_gain: 0.0,
            long_stiffness_mult: 1.3,
            // (at 2 the V3 brush's slide direction is a unit vector, as V4's is at every exponent)
            exponent: 2.0,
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
                let (kappa, ta) = (0.012 * f64::from(kk), 0.015 * f64::from(ka));
                let (vsx, vsy) = (speed * kappa, speed * ta);
                let i = BrushV4Input { kappa, tan_alpha: ta, vsx, vsy, shares: [0.55, 0.34, 0.11], ..input(0.0) };
                let mut b = BrushForces::default();
                brush_forces(&t, kappa, ta, 0.12, &mut b);
                if b.slip_norm > 1.0 {
                    continue;
                }
                let mut o = BrushV4Output::default();
                brush_v4_curve(&p, Some(&t), &i, &mut o);
                let g = brush_speed_grip(&t, js::hypot(vsx, vsy), b.slip_norm);
                let (fx3, fy3) = (1.7 * 4000.0 * b.fx * g, -1.8 * 4000.0 * b.fy * g);
                assert!((o.fx - fx3).abs() < 1e-9 * 4000.0, "κ {kappa} tan α {ta}: fx {} vs {fx3}", o.fx);
                assert!((o.fy - fy3).abs() < 1e-9 * 4000.0, "κ {kappa} tan α {ta}: fy {} vs {fy3}", o.fy);
            }
        }
    }

    #[test]
    fn a_locked_and_a_spinning_tyre_rub_along_and_a_sideways_one_across() {
        let p = BrushV4Params { long_stiffness_mult: 1.0, ..params() };
        for v in [5.0, 20.0, 45.0] {
            let share = |kappa: f64, tan_alpha: f64, surface_ms: f64| {
                let i = BrushV4Input { kappa, tan_alpha, vsx: if tan_alpha == 0.0 { v } else { 0.0 }, vsy: if tan_alpha == 0.0 { 0.0 } else { v }, surface_ms, ..input(0.0) };
                let mut o = BrushV4Output::default();
                brush_v4(&p, &i, &mut o);
                js::hypot(o.fx / (i.mu_x * i.fz), o.fy / (i.mu_y * i.fz))
            };
            // Locked, at right angles to its travel, and driven round at six times its road speed (8 times its peak's slip),
            // its surface then 1.2 times as fast as it slides
            let (locked, across, spinning) = (share(-1.0, 0.0, 0.0), share(0.0, 1e3, 0.0), share(5.0, 0.0, 1.2 * v));
            // A slick keeps more across its wheel than along it: at speed, the two levels
            assert!(across > locked && locked < 1.0, "{v} m/s: {locked} and {across}");
            assert!((locked - SLICK.share(v, 1e4)).abs() < 1e-3 && (across - SLICK.toward(1.0).share(v, 1e4)).abs() < 1e-3, "{v} m/s: {locked} and {across}");
            let turning = SLICK.turning(1.2 * v, v).share(v, 5.0 / 6.0 / 0.12);
            assert!((spinning - turning).abs() < 1e-9 && spinning >= locked && spinning - locked < 0.06, "{v} m/s: {spinning}");
        }
    }

    #[test]
    fn a_wheel_locks_and_spins_up_without_a_step_and_grips_no_more_the_more_it_slips() {
        let p = BrushV4Params { long_stiffness_mult: 1.0, ..params() };
        // Braked from a slip of 0.2 to locked and driven from 0.2 to six times the road speed, at one road speed
        for speed in [5.0, 20.0, 60.0] {
            for (from, to) in [(-0.2, -1.0), (0.2, 5.0)] {
                let n = 4000;
                let at: Vec<f64> = (0..=n)
                    .map(|k| {
                        let kappa = from + (to - from) * f64::from(k) / f64::from(n);
                        let i = BrushV4Input { kappa, vsx: speed * kappa, surface_ms: speed * (1.0 + kappa), ..input(0.0) };
                        let mut o = BrushV4Output::default();
                        brush_v4(&p, &i, &mut o);
                        (o.fx / (i.mu_x * i.fz)).abs()
                    })
                    .collect();
                for w in at.windows(3) {
                    let (step, bend) = (w[2] - w[1], w[2] - 2.0 * w[1] + w[0]);
                    assert!(step <= 0.0 && step > -5e-3 && bend.abs() < 5e-5, "{speed} m/s, from {from}: {w:?}");
                }
            }
        }
    }

    #[test]
    fn the_two_levels_meet_without_a_step_or_a_kink_in_any_direction() {
        let p = BrushV4Params { long_stiffness_mult: 1.0, ..params() };
        for (v, amount) in [(3.0, 0.3), (20.0, 0.5), (45.0, 0.9)] {
            // The friction the patch pushes back with, a theoretical slip of `amount` turned through a whole circle
            let n = 3600;
            let at: Vec<f64> = (0..n)
                .map(|k| {
                    let (s, c) = det64::sin_cos(core::f64::consts::TAU * f64::from(k) / f64::from(n));
                    let (sx, sy) = (amount * c, amount * s);
                    let i = BrushV4Input { kappa: sx / (1.0 - sx), tan_alpha: sy / (1.0 - sx), vsx: v * c, vsy: v * s, ..input(0.0) };
                    let mut o = BrushV4Output::default();
                    brush_v4(&p, &i, &mut o);
                    js::hypot(o.fx / (i.mu_x * i.fz), o.fy / (i.mu_y * i.fz))
                })
                .collect();
            let n = at.len();
            for k in 0..n {
                let (a, b, c) = (at[(k + n - 1) % n], at[k], at[(k + 1) % n]);
                assert!((c - b).abs() < 5e-4 && (c - 2.0 * b + a).abs() < 5e-6, "{v} m/s, {amount}: {a} {b} {c} at {k}");
            }
            let (lo, hi) = at.iter().fold((f64::MAX, f64::MIN), |(lo, hi), &x| (lo.min(x), hi.max(x)));
            assert!(hi - lo > 0.01, "{v} m/s: the two levels show, {lo} to {hi}");
        }
    }

    #[test]
    fn slip_held_at_the_lags_limit_keeps_its_direction() {
        assert_eq!(hold_slips(4.9, -5.0), (4.9, -5.0));
        for (k, t) in [(20.0, 1.0), (-1.0, 40.0), (8.0, -8.0)] {
            let (kh, th) = hold_slips(k, t);
            assert!((js::max(kh.abs(), th.abs()) - MAX_SLIP).abs() < 1e-12 && (kh * t - th * k).abs() < 1e-9 && kh * k > 0.0);
        }
    }

    #[test]
    fn a_tread_at_walking_pace_stores_no_more_than_it_holds() {
        let p = params();
        let theta = |k: f64, t: f64, e: f64| {
            let r = (1.0 + k).max(MIN_ROLLING_SHARE);
            combined_theta(k / r * p.long_stiffness_mult / p.tan_peak, t / r / p.tan_peak, e)
        };
        for e in [2.0, 2.2, 3.0] {
            for (k, t) in [(-1.0, 0.0), (-1.0, 0.7), (-0.4, -2.0), (4.0, 0.1), (0.0, 5.0), (-3.0, 0.2)] {
                // Creeping: wound up to where the whole patch slides and no further, along the slip it had
                let (ks, ts) = stored_slip(&p, e, k, t, 0.1, 1.0);
                assert!((theta(ks, ts, e) - 1.0).abs() < 1e-9, "κ {k} tan α {t}: θ {}", theta(ks, ts, e));
                assert!(ks * k >= 0.0 && ts * t >= 0.0 && (ts * k - t * ks).abs() < 1e-9, "κ {k} tan α {t}: turned to {ks}, {ts}");
                // Sliding fast: as it was; and between the two the bound opens without a step
                assert_eq!(stored_slip(&p, e, k, t, 1.0, 1.0), (k, t));
                assert_eq!(stored_slip(&p, e, k, t, 1.0 - 1e-6, 1.0), (k, t));
                assert!((theta(stored_slip(&p, e, k, t, 0.75, 1.0).0, stored_slip(&p, e, k, t, 0.75, 1.0).1, e) - 2.0).abs() < 1e-9);
            }
            // Under the peak nothing is touched, however slow
            assert_eq!(stored_slip(&p, e, -0.05, 0.04, 0.0, 1.0), (-0.05, 0.04));
        }
    }

    #[test]
    fn a_sliding_tyre_pushes_back_with_its_friction_in_every_direction() {
        for exponent in [2.0, 2.1, 2.24, 2.6] {
            for long_stiffness_mult in [1.0, 1.3] {
                let t = BrushTyre {
                    tan_peak0: 0.12,
                    tan_peak_per_ref_load: 0.0,
                    peak_load_ref_n: 4000.0,
                    peak_pressure_gain: 0.0,
                    long_stiffness_mult,
                    exponent,
                    fullness: 0.0,
                    falloff_level: 1.0,
                    falloff_speed: 0.0,
                    speed_sensitivity: 0.0,
                    relaxation_length: 0.1,
                };
                let p = BrushV4Params { long_stiffness_mult, ..params() };
                // The share of μ Fz on the ellipse of the two peaks, at theoretical slip (sx, sy)
                let share = |sx: f64, sy: f64| {
                    let kappa = sx / (1.0 - sx);
                    let i = BrushV4Input { kappa, tan_alpha: sy * (1.0 + kappa), ..input(0.0) };
                    let mut o = BrushV4Output::default();
                    brush_v4_curve(&p, Some(&t), &i, &mut o);
                    js::hypot(o.fx / (i.mu_x * i.fz), o.fy / (i.mu_y * i.fz))
                };
                for deg in (0..=90).step_by(5) {
                    let (c, s) = (det64::cos(f64::from(deg).to_radians()), det64::sin(f64::from(deg).to_radians()));
                    // Wholly sliding: μ Fz along the slip, no more on a diagonal than straight on
                    let slid = share(-0.4 * c, 0.4 * s);
                    assert!((slid - 1.0).abs() < 1e-12, "exponent {exponent}, {deg}°: {slid} of its friction");
                    // Partly sliding: the exponent still shares the adhesion out, a little over at the most
                    let most = (1..=200).map(|k| share(-0.001 * f64::from(k) * c, 0.001 * f64::from(k) * s)).fold(0.0, f64::max);
                    assert!((0.99..1.005).contains(&most), "exponent {exponent}, {deg}°: {most} of its friction at the most");
                }
            }
        }
    }

    #[test]
    fn a_raised_strip_takes_load_and_loads_sum() {
        let l = strip_loads(4000.0, &[1.0 / 3.0; 3], &[0.004, 0.0, -0.004], 90_000.0);
        assert!(l[0] > l[1] && l[1] > l[2]);
        assert!((l[0] + l[1] + l[2] - 4000.0).abs() < 1e-9);
    }

    #[test]
    fn output_shoulder_keeps_a_single_progressive_fall() {
        let mut last = f64::INFINITY;
        for k in 320..=1000 {
            let u = f64::from(k) / 1000.0;
            let t = rack_pneumatic_trail(0.08, rack_output_theta(u));
            let m = force_share(u) * t;
            assert!(t >= rack_pneumatic_trail(0.08, u));
            assert!(m <= last);
            last = m;
        }
        for u in [0.0, 0.3, 0.5, 0.75, 1.0, 1.5] {
            assert_eq!(rack_output_theta(u), u);
        }
        assert!((rack_output_theta(0.625) - 0.585).abs() < 1e-12);
    }

    #[test]
    fn rack_trail_stays_progressive_past_bare_brush_peak() {
        let a = 0.08;
        let t0 = a / 3.0;
        // Boundary and non-finite guards
        assert!((rack_pneumatic_trail(a, 0.0) - t0).abs() < 1e-15);
        assert!((rack_pneumatic_trail(a, -0.2) - t0).abs() < 1e-15);
        assert_eq!(rack_pneumatic_trail(a, 1.0), 0.0);
        assert_eq!(rack_pneumatic_trail(a, 1.5), 0.0);
        assert_eq!(rack_pneumatic_trail(a, f64::NAN), 0.0);
        assert_eq!(rack_pneumatic_trail(a, f64::INFINITY), 0.0);
        // C¹ arrival at θ = 1 (zero slope as the patch finishes sliding)
        assert!(rack_pneumatic_trail(a, 1.0 - 1e-4) / 1e-4 < 1e-3 * a);

        // Peak aligning moment shifts past bare brush's θ = 0.25 to θ ≈ 0.312 and stays progressive through 0.75
        let mz_share = |th: f64, rack: bool| {
            let t = if rack { rack_pneumatic_trail(a, th) } else { pneumatic_trail(a, th) };
            force_share(th) * (t / t0)
        };
        let (mut peak_bare, mut peak_rack) = ((0.0, 0.0), (0.0, 0.0));
        for k in 1..=1000 {
            let th = f64::from(k) / 1000.0;
            let (mb, mr) = (mz_share(th, false), mz_share(th, true));
            if mb > peak_bare.1 {
                peak_bare = (th, mb);
            }
            if mr > peak_rack.1 {
                peak_rack = (th, mr);
            }
        }
        assert!((peak_bare.0 - 0.25).abs() < 0.005, "bare peak at θ = {}", peak_bare.0);
        assert!((0.29..=0.34).contains(&peak_rack.0), "rack peak at θ = {}", peak_rack.0);
        assert!(peak_rack.1 > 1.25 * peak_bare.1, "rack peak {} vs bare {}", peak_rack.1, peak_bare.1);

        // Ratios at θ = 0.3, 0.5, 0.75, 1.0, 1.5
        for (th, want_t_share, min_mz_of_peak) in [(0.3, 0.630_959, 0.98), (0.5, 0.357_143, 0.70), (0.75, 0.089_286, 0.18)] {
            let t_rack = rack_pneumatic_trail(a, th);
            let t_bare = pneumatic_trail(a, th);
            assert!((t_rack / t0 - want_t_share).abs() < 1e-4, "θ = {th}: {} vs {want_t_share}", t_rack / t0);
            assert!(t_rack > t_bare, "θ = {th}: rack {t_rack} should exceed bare {t_bare}");
            let of_peak = mz_share(th, true) / peak_rack.1;
            assert!(of_peak >= min_mz_of_peak, "θ = {th}: Mz/Mz_peak = {of_peak} < {min_mz_of_peak}");
        }
        assert_eq!(mz_share(1.0, true), 0.0);
        assert_eq!(mz_share(1.5, true), 0.0);

        // Monotone fall from peak to θ = 1
        let mut prev = peak_rack.1;
        for k in 320..=1000 {
            let m = mz_share(f64::from(k) / 1000.0, true);
            assert!(m <= prev + 1e-12, "non-monotone at k={k}: {m} > {prev}");
            prev = m;
        }

        // Raw brush_v4 output still carries the bare parabolic brush trail
        let mut o = BrushV4Output::default();
        brush_v4(&params(), &input(0.06), &mut o);
        assert!((o.pneumatic_trail_m - pneumatic_trail(0.08, 0.5)).abs() < 1e-12);
        assert!((o.mz_align + o.fy * pneumatic_trail(0.08, 0.5)).abs() < 1e-9);
    }

    #[test]
    fn v_peak_is_continuous_with_no_upward_step_across_theta_one() {
        for &lsm in &[1.0, 1.03, 1.12, 1.20] {
            for &tan_peak in &[0.105, 0.12, 0.25] {
                let peak_x = tan_peak / lsm;
                let t = BrushTyre {
                    tan_peak0: tan_peak,
                    tan_peak_per_ref_load: 0.0,
                    peak_load_ref_n: 4000.0,
                    peak_pressure_gain: 0.0,
                    long_stiffness_mult: lsm,
                    exponent: 2.0,
                    fullness: 0.0,
                    falloff_level: 0.85,
                    falloff_speed: 4.0,
                    speed_sensitivity: 0.00638,
                    relaxation_length: 0.1,
                };
                let p = BrushV4Params { tan_peak, long_stiffness_mult: lsm, ..params() };
                // Pure drive, pure braking, pure lateral, and combined drive/brake + lateral
                let d = core::f64::consts::FRAC_1_SQRT_2;
                let rays: [(f64, f64); 5] = [(1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (d, d), (-d, d)];
                for &(dx, dy) in &rays {
                    let norm_ray = det64::hypot(dx / peak_x, dy / tan_peak);
                    let (ux, uy) = (dx / norm_ray, dy / norm_ray);
                    for &speed in &[11.11, 35.0] {
                        let eval = |th: f64| {
                            let (sx, sy) = (th * ux, th * uy);
                            let kappa = sx / (1.0 - sx);
                            let tan_alpha = sy * (1.0 + kappa);
                            let vx = speed / det64::sqrt(1.0 + tan_alpha * tan_alpha);
                            let i = BrushV4Input {
                                kappa,
                                tan_alpha,
                                vsx: vx * kappa,
                                vsy: vx * tan_alpha,
                                surface_ms: (vx * (1.0 + kappa)).max(0.0),
                                ..input(0.0)
                            };
                            let mut o = BrushV4Output::default();
                            brush_v4_curve(&p, Some(&t), &i, &mut o);
                            js::hypot(o.fx / (i.mu_x * i.fz), o.fy / (i.mu_y * i.fz))
                        };
                        let f_lo = eval(0.999);
                        let f_at = eval(1.0);
                        let f_hi = eval(1.0001);
                        let f_hi2 = eval(1.001);
                        assert!(
                            f_hi <= f_at + 1e-12 && f_hi2 <= f_at + 1e-12,
                            "upward step at lsm={lsm}, tp={tan_peak}, ray=({dx},{dy}), v={speed}: {f_lo} -> {f_at} -> {f_hi} -> {f_hi2}"
                        );
                        assert!(
                            (f_at - f_lo).abs() < 1e-4 && (f_at - f_hi).abs() < 1e-4 && (f_at - f_hi2).abs() < 1e-3,
                            "discontinuity at lsm={lsm}, tp={tan_peak}, ray=({dx},{dy}), v={speed}: {f_lo} -> {f_at} -> {f_hi} -> {f_hi2}"
                        );
                    }
                }
            }
        }
    }
}
