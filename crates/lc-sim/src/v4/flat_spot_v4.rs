//! The V4 tyre's flat spots: the tread's radius loss in 64 bins round the
//! circumference (5.625° each).
//!
//! A locked wheel (`κ < −0.25`, its rim speed low against the road's) slides
//! the same stretch of tread over the road. The bins under the patch lose
//! radius in proportion to the patch's actual sliding friction work over `dt`
//! (scaled by the session's `wear_scale`), spread by the patch's parabolic
//! pressure and capped smoothly at [`FLAT_SPOT_MAX_DROP_M`]: each joule
//! removes less as a bin nears the cap.
//!
//! Rolling on, the profile is read through the patch: its pressure-weighted
//! mean over the half-length `a` is the radius the road sees, its change with
//! the wheel's phase times `ω` the radial velocity it excites, and how squarely
//! the deepest bin sits under the patch centre the chord's alignment. The
//! drop shortens the radius the wheel rolls and is braked on, so a flat that
//! comes round under a braking wheel unloads and slows it there.

use core::f64::consts::PI;

use crate::flat_spot::FLAT_SPOT_MAX_DROP_M;
use crate::js;

/// Bins round the circumference.
pub const FLAT_BINS: usize = 64;
/// One bin's arc (rad).
pub const FLAT_BIN_RAD: f64 = 2.0 * PI / FLAT_BINS as f64;
/// Radius lost per joule of actual patch sliding work landing on one bin, far from the cap (m/J) [est]:
/// calibrated against actual sliding friction power (past the peak) so a 0.8 s lock from 50 m/s on a GT3 front
/// takes about a millimetre off.
pub const FLAT_ABRASION_M_PER_J: f64 = 2.0e-8;
/// Slip ratio under which a braked wheel counts as locked.
pub const FLAT_LOCK_SLIP: f64 = -0.25;
/// Rim speed under this share of the road speed scrubs the tread.
pub const FLAT_LOCK_RIM_SHARE: f64 = 0.35;
/// Road speed under which nothing scrubs (m/s).
pub const FLAT_MIN_SPEED_MS: f64 = 1.0;

/// What the patch reads off the profile.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct FlatSpotV4Sample {
    /// The radius the road sees lost under the patch (m).
    pub radius_drop_m: f64,
    /// Its rate as the wheel turns (m/s, positive while the drop grows under the patch).
    pub radius_drop_rate_ms: f64,
    /// 1 with the deepest bin at the patch centre, 0 once it is out of the patch.
    pub flat_chord_alignment: f64,
}

/// One tyre's radius loss round its circumference.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FlatSpotV4 {
    pub drop_m: [f64; FLAT_BINS],
    /// The deepest bin's drop (m), kept with the bins.
    pub max_drop_m: f64,
}

impl Default for FlatSpotV4 {
    fn default() -> Self {
        Self { drop_m: [0.0; FLAT_BINS], max_drop_m: 0.0 }
    }
}

/// The wheel phase as a continuous bin position in `[0, 64)`.
#[must_use]
pub fn bin_position(rotation_rad: f64) -> f64 {
    let turns = rotation_rad / (2.0 * PI);
    let frac = turns - floor(turns);
    let p = frac * FLAT_BINS as f64;
    if p >= FLAT_BINS as f64 || !p.is_finite() { 0.0 } else { p }
}

/// `x > 0`, false for NaN.
#[inline]
fn positive(x: f64) -> bool {
    x > 0.0
}

fn floor(x: f64) -> f64 {
    #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
    let t = x as i64 as f64;
    if t > x { t - 1.0 } else { t }
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss, clippy::cast_possible_wrap)]
fn wrap_bin(k: i64) -> usize {
    let n = FLAT_BINS as i64;
    (((k % n) + n) % n) as usize
}

/// Calls `f(bin, weight)` for every bin under a patch at bin position `pos`, half-width `half_bins`, with the
/// parabolic pressure's weight at the bin's centre. Returns the weights' sum.
#[allow(clippy::cast_possible_truncation)]
fn for_patch_bins(pos: f64, half_bins: f64, mut f: impl FnMut(usize, f64)) -> f64 {
    let hw = js::min(16.0, js::max(0.75, half_bins));
    let lo = floor(pos - hw) as i64;
    let hi = floor(pos + hw) as i64 + 1;
    let mut sum = 0.0;
    for k in lo..=hi {
        #[allow(clippy::cast_precision_loss)]
        let centre = k as f64 + 0.5;
        let u = (centre - pos) / hw;
        if u.abs() < 1.0 {
            let w = 1.0 - u * u;
            f(wrap_bin(k), w);
            sum += w;
        }
    }
    sum
}

impl FlatSpotV4 {
    /// Back to a round tyre.
    pub fn clear(&mut self) {
        *self = Self::default();
    }

    /// The deepest bin's drop against [`FLAT_SPOT_MAX_DROP_M`] (0..1): the V3 flat-spot severity's scale.
    #[must_use]
    pub fn severity(&self) -> f64 {
        js::min(1.0, self.max_drop_m / FLAT_SPOT_MAX_DROP_M)
    }

    /// Scrubs the bins under the patch over `dt` if the wheel is locked: `kappa` its slip ratio, `omega · r` its rim
    /// speed against the road's `vx` (with `r` the unloaded grown radius matching [`Self::sample`]), `patch_power_w` the
    /// contact patch's actual sliding friction power (W), `a` its half-length (m), and `wear_scale` the session's
    /// tyre-wear multiplier (0 disables flat-spotting).
    #[allow(clippy::too_many_arguments)]
    pub fn abrade(
        &mut self,
        rotation_rad: f64,
        omega: f64,
        r: f64,
        vx: f64,
        kappa: f64,
        patch_power_w: f64,
        a: f64,
        wear_scale: f64,
        dt: f64,
    ) {
        let v = vx.abs();
        if !positive(patch_power_w)
            || !positive(wear_scale)
            || !positive(FLAT_LOCK_SLIP - kappa)
            || !positive(v - FLAT_MIN_SPEED_MS)
            || !positive(dt)
            || !positive(r)
        {
            return;
        }
        let rim = (omega * r).abs();
        let lock = (FLAT_LOCK_RIM_SHARE * v - rim) / (FLAT_LOCK_RIM_SHARE * v);
        if !positive(lock) {
            return;
        }
        let work_j = patch_power_w * dt * js::min(1.0, lock) * wear_scale;
        let pos = bin_position(rotation_rad);
        let half_bins = (a / r) / FLAT_BIN_RAD;
        let mut weights = [0.0f64; 40];
        let mut bins = [0usize; 40];
        let mut n = 0;
        let sum = for_patch_bins(pos, half_bins, |b, w| {
            if n < 40 {
                bins[n] = b;
                weights[n] = w;
                n += 1;
            }
        });
        if !positive(sum) {
            return;
        }
        for j in 0..n {
            let d = self.drop_m[bins[j]];
            let add = FLAT_ABRASION_M_PER_J * work_j * (weights[j] / sum) * js::max(0.0, 1.0 - d / FLAT_SPOT_MAX_DROP_M);
            let next = js::min(FLAT_SPOT_MAX_DROP_M, d + add);
            self.drop_m[bins[j]] = next;
            self.max_drop_m = js::max(self.max_drop_m, next);
        }
    }

    /// The pressure-weighted mean drop under a patch at bin position `pos`.
    fn envelope_at(&self, pos: f64, half_bins: f64) -> f64 {
        let mut acc = 0.0;
        let sum = for_patch_bins(pos, half_bins, |b, w| acc += w * self.drop_m[b]);
        if sum > 0.0 { acc / sum } else { 0.0 }
    }

    /// Reads the profile through a patch of half-length `a` on a wheel of radius `r` at `rotation_rad`, turning at
    /// `omega`.
    #[must_use]
    pub fn sample(&self, rotation_rad: f64, omega: f64, r: f64, a: f64) -> FlatSpotV4Sample {
        if !positive(self.max_drop_m) || !positive(r) {
            return FlatSpotV4Sample::default();
        }
        let pos = bin_position(rotation_rad);
        let half_bins = js::max(0.0, a) / r / FLAT_BIN_RAD;
        let drop = self.envelope_at(pos, half_bins);
        let ahead = self.envelope_at(pos + 0.5, half_bins);
        let behind = self.envelope_at(pos - 0.5, half_bins);
        let rate = (ahead - behind) / FLAT_BIN_RAD * omega;
        // The deepest bin, first in index order on a tie
        let mut peak = 0;
        for k in 1..FLAT_BINS {
            if self.drop_m[k] > self.drop_m[peak] {
                peak = k;
            }
        }
        #[allow(clippy::cast_precision_loss)]
        let mut dist = (peak as f64 + 0.5 - pos).abs();
        if dist > FLAT_BINS as f64 * 0.5 {
            dist = FLAT_BINS as f64 - dist;
        }
        let alignment = js::max(0.0, 1.0 - dist / js::max(0.75, half_bins));
        FlatSpotV4Sample {
            radius_drop_m: if drop.is_finite() { drop } else { 0.0 },
            radius_drop_rate_ms: if rate.is_finite() { rate } else { 0.0 },
            flat_chord_alignment: alignment,
        }
    }

    /// The deepest bin's centre phase (rad).
    #[must_use]
    pub fn peak_phase_rad(&self) -> f64 {
        let mut peak = 0;
        for k in 1..FLAT_BINS {
            if self.drop_m[k] > self.drop_m[peak] {
                peak = k;
            }
        }
        #[allow(clippy::cast_precision_loss)]
        let p = (peak as f64 + 0.5) * FLAT_BIN_RAD;
        p
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lock_scrubs_the_bins_under_the_patch_and_caps_smoothly() {
        let mut f = FlatSpotV4::default();
        let rot = 1.0;
        let power_w = 1.5 * 5000.0 * 40.0;
        for _ in 0..1600 {
            f.abrade(rot, 0.0, 0.33, 40.0, -1.0, power_w, 0.08, 1.0, 0.0005);
        }
        assert!(f.max_drop_m > 4e-4 && f.max_drop_m < FLAT_SPOT_MAX_DROP_M, "{}", f.max_drop_m);
        let want = bin_position(rot);
        let got = f.peak_phase_rad() / FLAT_BIN_RAD;
        assert!((got - want).abs() < 1.0, "{got} {want}");
        for _ in 0..200_000 {
            f.abrade(rot, 0.0, 0.33, 40.0, -1.0, power_w, 0.08, 1.0, 0.0005);
        }
        assert!(f.max_drop_m <= FLAT_SPOT_MAX_DROP_M && f.max_drop_m > 0.9 * FLAT_SPOT_MAX_DROP_M);
        // A rolling wheel scrubs nothing
        let mut g = FlatSpotV4::default();
        g.abrade(rot, 40.0 / 0.33, 0.33, 40.0, -0.05, power_w, 0.08, 1.0, 0.0005);
        assert_eq!(g, FlatSpotV4::default());
    }

    #[test]
    fn wear_scale_and_lock_detection_gate_abrasion() {
        let rot = 1.0;
        let power_w = 1.05 * 5000.0 * 40.0;
        // Zero, negative, and NaN wear scales disable flat-spotting completely
        for scale in [0.0, -0.5, f64::NAN] {
            let mut f = FlatSpotV4::default();
            for _ in 0..400 {
                f.abrade(rot, 0.0, 0.33, 40.0, -1.0, power_w, 0.08, scale, 0.0005);
            }
            assert_eq!(f, FlatSpotV4::default(), "wear_scale {scale} should produce zero abrasion");
        }
        // Partial wear scale (0.5) scales abrasion work proportionally far from the cap
        let (mut half, mut full) = (FlatSpotV4::default(), FlatSpotV4::default());
        for _ in 0..40 {
            half.abrade(rot, 0.0, 0.33, 40.0, -1.0, power_w, 0.08, 0.5, 0.0005);
            full.abrade(rot, 0.0, 0.33, 40.0, -1.0, power_w, 0.08, 1.0, 0.0005);
        }
        let ratio = half.max_drop_m / full.max_drop_m;
        assert!((0.49..=0.52).contains(&ratio), "half/full wear scale ratio {ratio}");

        // Scaling patch power scales abrasion identically
        let mut lower_power = FlatSpotV4::default();
        for _ in 0..40 {
            lower_power.abrade(rot, 0.0, 0.33, 40.0, -1.0, 0.5 * power_w, 0.08, 1.0, 0.0005);
        }
        assert!((lower_power.max_drop_m - half.max_drop_m).abs() < 1e-15);

        // Lock detection preserved: high kappa, high rim speed, low road speed, or zero power scrub nothing
        let mut g = FlatSpotV4::default();
        g.abrade(rot, 0.0, 0.33, 40.0, -0.20, power_w, 0.08, 1.0, 0.0005);
        g.abrade(rot, 0.40 * 40.0 / 0.33, 0.33, 40.0, -0.50, power_w, 0.08, 1.0, 0.0005);
        g.abrade(rot, 0.0, 0.33, 0.5, -1.0, power_w, 0.08, 1.0, 0.0005);
        g.abrade(rot, 0.0, 0.33, 40.0, -1.0, 0.0, 0.08, 1.0, 0.0005);
        g.abrade(rot, 0.0, 0.33, 40.0, -1.0, f64::NAN, 0.08, 1.0, 0.0005);
        assert_eq!(g, FlatSpotV4::default());
    }

    #[test]
    fn the_patch_reads_the_flat_once_a_turn() {
        let mut f = FlatSpotV4::default();
        let power_w = 1.5 * 5000.0 * 40.0;
        for _ in 0..1600 {
            f.abrade(2.0, 0.0, 0.33, 40.0, -1.0, power_w, 0.08, 1.0, 0.0005);
        }
        let at = f.sample(2.0, 100.0, 0.33, 0.08);
        let away = f.sample(2.0 + PI, 100.0, 0.33, 0.08);
        assert!(at.radius_drop_m > 0.5 * f.max_drop_m && at.flat_chord_alignment > 0.8, "{at:?}");
        assert!(away.radius_drop_m == 0.0 && away.flat_chord_alignment == 0.0, "{away:?}");
        // Coming onto the flat the drop grows; leaving it, it shrinks
        let on = f.sample(2.0 - 0.15, 100.0, 0.33, 0.08);
        let off = f.sample(2.0 + 0.15, 100.0, 0.33, 0.08);
        assert!(on.radius_drop_rate_ms > 0.0 && off.radius_drop_rate_ms < 0.0, "{on:?} {off:?}");
    }
}
