//! V4 hydroplaning, strip by strip.
//!
//! Each of the brush's three strips presses on the water with its own load
//! over its own area, `p_s = F_z s_s / (2a · w/3)`. Water lifts a strip once
//! the road speed passes its critical speed, which grows with the square root
//! of that pressure (the classic dynamic-hydroplaning law), with what the
//! tread's grooves clear, and as the film thins:
//!
//! ```text
//! v_crit,s = V_REF · sqrt(p_s / P_REF) · sqrt(1 + clear / h) · (H_REF / h)^¼
//! ```
//!
//! `clear` is the tread's clearing depth: the grooves' for an intermediate or
//! a full wet, the micro-texture's for a slick, a worn treaded tyre losing up
//! to 55 % of it (a slick 20 %). A strip's lift runs 0 to 0.8 past `v_crit,s`.
//!
//! A slick has no grooves to let the water out, and its planing is measured: NASA TN D-2056 (Horne and Dreher, 1963)
//! gives a smooth tyre's total planing speed from its inflation pressure alone, `V_p = 9 √p` (knots, psi), and the
//! water's lift under it as growing with the square of the speed, so a slick loses load to the water long before it
//! planes. Its strips take that speed as `v_crit,s` ([`planing_speed_ms`]), on the inflation pressure in the strips'
//! load shares, and lift by `(v / v_crit,s)²`. Its braking on 2.3 mm of water in NACA TN 4406 falls the same way.
//!
//! Under negative camber the outer strip carries least, so it lifts first.
//! Before any strip lets go, the water wedge already works into the patch from
//! its leading edge, its penetration growing with `(v / v_crit)²` against the
//! load-weighted critical speed, shortening the patch and its pneumatic trail.
//!
//! The film's own grip loss (the wet μ, a slick's boundary loss, deep water) is
//! the V3 tyre's, without its single-number aquaplaning, which the lift here
//! replaces; above 0.6 mm the tyre also ploughs the water it cannot clear.

use lc_math::det64;

use crate::config::WetTyreTraits;
use crate::js;
use crate::vehicle::helpers::smoothstep;
use crate::wet_tyres::{DAMP_MM, WET_MM, wetness_from_water};

/// Critical speed of a treaded tyre's strip at [`HP_REF_KPA`] on [`HP_REF_WATER_MM`] with nothing cleared (m/s) [est].
pub const HP_REF_SPEED_MS: f64 = 40.0;
/// A smooth tyre's total planing speed at an inflation pressure of [`HP_REF_KPA`] (m/s): `9 √p` knots of p psi, NASA
/// TN D-2056.
pub const HP_SLICK_REF_SPEED_MS: f64 = 17.63;
/// Inflation pressure, kPa per psi.
const KPA_PER_PSI: f64 = 6.894_757;
/// Strip pressure the reference speed is quoted at (kPa).
pub const HP_REF_KPA: f64 = 100.0;
/// Water depth the reference speed is quoted at (mm).
pub const HP_REF_WATER_MM: f64 = 2.5;
/// A strip's lift at full hydroplaning.
pub const HP_LIFT_MAX: f64 = 0.80;
/// A treaded tyre's lift: its ramp over the speed against the critical speed.
pub const HP_LIFT_RAMP: [f64; 2] = [0.85, 1.35];
/// A film under this lifts nothing; over the second it lifts fully (mm).
pub const HP_DEPTH_RAMP_MM: [f64; 2] = [0.3, 1.2];
/// The share of the patch's half-length the water wedge takes at full penetration.
pub const HP_LENGTH_LOSS: f64 = 0.6;
/// Water depth above which the tyre ploughs (mm).
pub const PUDDLE_DRAG_FROM_MM: f64 = 0.6;
/// Plough drag coefficient (the V3 water-wedge drag's).
pub const PUDDLE_DRAG_CD: f64 = 0.16;
/// Water density (kg/m³).
pub const WATER_DENSITY: f64 = 1000.0;
/// Share of the groove clearing a fully worn treaded tyre loses; a slick's micro-texture.
pub const WORN_TREAD_CLEAR_LOSS: f64 = 0.55;
pub const WORN_SLICK_CLEAR_LOSS: f64 = 0.2;

/// The patch over water.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct WetV4Input {
    pub fz: f64,
    /// The strips' load shares, as the brush runs them.
    pub shares: [f64; 3],
    pub half_length_m: f64,
    pub width_m: f64,
    /// Inflation pressure (psi, gauge): what a slick's planing speed follows.
    pub pressure_psi: f64,
    pub water_mm: f64,
    pub speed_ms: f64,
    /// Tread wear, 0..1.
    pub wear: f64,
    /// The realism setting's wet severity (1 normal).
    pub severity: f64,
}

/// What the water does to the patch.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct WetV4Output {
    /// Each strip's pressure on the water (kPa; a slick's from its inflation) and critical speed (m/s).
    pub strip_kpa: [f64; 3],
    pub v_crit_ms: [f64; 3],
    /// Each strip's lift, 0..0.8.
    pub lift: [f64; 3],
    /// Load-weighted lift against the full 0.8 (0 dry … 1 the whole patch aquaplaning).
    pub hydroplane_ratio: f64,
    /// The share of the load still on the road, and the strips' shares of it.
    pub grip_load_share: f64,
    pub grip_shares: [f64; 3],
    /// The patch half-length's share left by the water wedge (it shortens before any strip lifts).
    pub half_length_scale: f64,
    /// The film's grip multiplier without aquaplaning.
    pub film_grip: f64,
    /// The tread's clearing depth after wear (mm).
    pub clear_mm: f64,
    /// Plough drag against the rolling direction (N).
    pub drag_n: f64,
    /// Water swept by the tyre (L/s).
    pub water_flux_l_s: f64,
}

/// `x > 0`, false for NaN.
#[inline]
fn positive(x: f64) -> bool {
    x > 0.0
}

/// The tread's clearing depth (mm) after `wear`.
#[must_use]
pub fn clearing_mm(traits: &WetTyreTraits, wear: f64) -> f64 {
    let w = js::min(1.0, js::max(0.0, js::finite_or(wear, 0.0)));
    let treaded = traits.tread_depth_mm.unwrap_or(0.0) > 0.0;
    traits.clear_mm * (1.0 - if treaded { WORN_TREAD_CLEAR_LOSS } else { WORN_SLICK_CLEAR_LOSS } * w)
}

/// A strip's critical speed (m/s) at pressure `p_kpa` on `water_mm`, the tread clearing `clear_mm`.
#[must_use]
pub fn critical_speed_ms(p_kpa: f64, water_mm: f64, clear_mm: f64) -> f64 {
    let h = js::max(0.1, water_mm);
    let drain = det64::sqrt(1.0 + js::max(0.0, clear_mm) / h);
    let depth = det64::sqrt(det64::sqrt(HP_REF_WATER_MM / js::max(0.25, water_mm)));
    HP_REF_SPEED_MS * det64::sqrt(js::max(0.0, p_kpa) / HP_REF_KPA) * drain * depth
}

/// The speed (m/s) a slick's strip planes wholly at, the tyre blown to `p_kpa` where the strip carries its even share of
/// the load: [`critical_speed_ms`] on the measured reference speed.
#[must_use]
pub fn planing_speed_ms(p_kpa: f64, water_mm: f64, clear_mm: f64) -> f64 {
    critical_speed_ms(p_kpa, water_mm, clear_mm) * (HP_SLICK_REF_SPEED_MS / HP_REF_SPEED_MS)
}

/// The film's grip multiplier, the V3 wet grip less its aquaplaning: the wet μ, a slick's boundary loss, deep water.
#[must_use]
pub fn film_grip(traits: &WetTyreTraits, water_mm: f64, severity: f64) -> f64 {
    if !positive(water_mm) || !positive(severity) {
        return 1.0;
    }
    let wet = wetness_from_water(water_mm);
    let film = 1.0 - (1.0 - traits.wet_grip) * wet;
    let slick = traits.tread_depth_mm.unwrap_or(0.0) == 0.0;
    let slick_boundary_loss = if slick { 1.0 - 0.14 * smoothstep(water_mm, DAMP_MM, WET_MM) } else { 1.0 };
    let deep_water_loss = if water_mm > WET_MM { 1.0 - 0.14 * smoothstep(water_mm, WET_MM, 2.6) } else { 1.0 };
    let full = film * slick_boundary_loss * deep_water_loss;
    1.0 - (1.0 - full) * js::min(1.0, severity)
}

/// The water under one patch.
#[must_use]
pub fn wet_v4(traits: &WetTyreTraits, inp: &WetV4Input) -> WetV4Output {
    let mut out = WetV4Output {
        grip_load_share: 1.0,
        grip_shares: inp.shares,
        half_length_scale: 1.0,
        film_grip: 1.0,
        ..WetV4Output::default()
    };
    let water = inp.water_mm;
    if !positive(water) || !positive(inp.fz) {
        return out;
    }
    let v = inp.speed_ms.abs();
    let clear = clearing_mm(traits, inp.wear);
    out.clear_mm = clear;
    out.film_grip = film_grip(traits, water, inp.severity);
    let strip_area = 2.0 * js::max(0.02, inp.half_length_m) * js::max(0.05, inp.width_m) / 3.0;
    let depth_ramp = smoothstep(water, HP_DEPTH_RAMP_MM[0], HP_DEPTH_RAMP_MM[1]) * js::min(1.0, js::max(0.0, inp.severity));
    let slick = traits.tread_depth_mm.unwrap_or(0.0) == 0.0;
    let mut lifted = 0.0;
    let mut vc_mean = 0.0;
    let mut kept = [0.0f64; 3];
    for s in 0..3 {
        let (p, vc) = if slick {
            let p = js::max(0.0, inp.pressure_psi) * KPA_PER_PSI * 3.0 * inp.shares[s];
            (p, planing_speed_ms(p, water, clear))
        } else {
            let p = inp.fz * inp.shares[s] / strip_area / 1000.0;
            (p, critical_speed_ms(p, water, clear))
        };
        let ratio = if vc > 0.0 { v / vc } else { f64::INFINITY };
        let lift = depth_ramp
            * if slick { js::min(HP_LIFT_MAX, ratio * ratio) } else { HP_LIFT_MAX * smoothstep(ratio, HP_LIFT_RAMP[0], HP_LIFT_RAMP[1]) };
        out.strip_kpa[s] = p;
        out.v_crit_ms[s] = vc;
        out.lift[s] = lift;
        lifted += inp.shares[s] * lift;
        vc_mean += inp.shares[s] * vc;
        kept[s] = inp.shares[s] * (1.0 - lift);
    }
    let kept_sum = kept[0] + kept[1] + kept[2];
    out.hydroplane_ratio = js::min(1.0, lifted / HP_LIFT_MAX);
    out.grip_load_share = js::max(0.0, 1.0 - lifted);
    if kept_sum > 0.0 {
        out.grip_shares = [kept[0] / kept_sum, kept[1] / kept_sum, kept[2] / kept_sum];
    }
    // The wedge's penetration from the leading edge, (v / v_crit)² against the load-weighted critical speed
    let reach = if vc_mean > 0.0 { js::min(1.0, (v / vc_mean) * (v / vc_mean)) } else { 1.0 };
    out.half_length_scale = 1.0 - HP_LENGTH_LOSS * reach * depth_ramp;

    let drainage = js::min(0.9, clear / js::max(0.1, water));
    if water > PUDDLE_DRAG_FROM_MM && v > 1.0 {
        let h_m = (water - PUDDLE_DRAG_FROM_MM) * 0.001;
        let raw = 0.5 * WATER_DENSITY * PUDDLE_DRAG_CD * js::max(0.2, inp.width_m) * h_m * v * v * (1.0 - drainage);
        out.drag_n = js::min(0.14 * inp.fz, raw);
    }
    out.water_flux_l_s = v * inp.width_m * water;
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wet_tyres::SLICK_TRAITS;

    fn inp(shares: [f64; 3], v: f64) -> WetV4Input {
        WetV4Input { fz: 4500.0, shares, half_length_m: 0.09, width_m: 0.31, pressure_psi: 26.0, water_mm: 2.5, speed_ms: v, wear: 0.0, severity: 1.0 }
    }

    #[test]
    fn the_lightest_strip_planes_first() {
        let (even, leaning) = ([1.0 / 3.0; 3], [0.42, 0.35, 0.23]);
        let planes_at = |shares: [f64; 3]| {
            (0..400).map(|k| 5.0 + 0.25 * f64::from(k)).find(|&v| wet_v4(&SLICK_TRAITS, &inp(shares, v)).lift.iter().any(|&x| x >= HP_LIFT_MAX)).unwrap()
        };
        let l = wet_v4(&SLICK_TRAITS, &inp(leaning, 15.0));
        assert!(l.lift[2] > l.lift[1] && l.lift[1] > l.lift[0], "{l:?}");
        assert!(planes_at(leaning) < planes_at(even), "{} {}", planes_at(leaning), planes_at(even));
    }

    #[test]
    fn a_slick_loses_its_braking_to_the_water_as_the_measured_smooth_tyre_does() {
        // NACA TN 4406, fig. 8(c): a smooth tyre at 28 psi on 0.09 in of water, its most braking friction at four
        // speeds, read off the plot to about 0.02
        let measured = [(25.0, 0.60), (45.0, 0.45), (62.0, 0.31), (82.0, 0.16)];
        let kept = |ft_s: f64| wet_v4(&SLICK_TRAITS, &WetV4Input { pressure_psi: 28.0, water_mm: 0.09 * 25.4, ..inp([1.0 / 3.0; 3], ft_s * 0.3048) }).grip_load_share;
        for (v, mu) in measured {
            let (here, there) = (kept(v) / kept(25.0), mu / measured[0].1);
            assert!((here - there).abs() < 0.08, "{v} ft/s: {here:.2} of its braking at 25 ft/s, measured {there:.2}");
        }
        // NASA TN D-2056: total planing at 9 √p knots, on water deep enough and with nothing cleared
        assert!((planing_speed_ms(28.0 * KPA_PER_PSI, HP_REF_WATER_MM, 0.0) / 0.514_444 - 9.0 * 28.0f64.sqrt()).abs() < 0.05);
    }

    #[test]
    fn worn_grooves_clear_less() {
        let inter = WetTyreTraits { clear_mm: 1.25, tread_depth_mm: Some(2.5), ..SLICK_TRAITS };
        let r = clearing_mm(&inter, 0.85) / clearing_mm(&inter, 0.0);
        assert!((r - (1.0 - 0.55 * 0.85)).abs() < 1e-12);
        assert!(critical_speed_ms(100.0, 2.5, clearing_mm(&inter, 0.85)) < critical_speed_ms(100.0, 2.5, clearing_mm(&inter, 0.0)));
    }
}
