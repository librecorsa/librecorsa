//! The V4 tyre's contact patch: a 3 × 5 grid of ground samples (three lateral strips, five stations along the patch)
//! folded into one effective road plane under the tyre.
//!
//! The strips sit at `−w/3, 0, +w/3` along the wheel's left axis (strip 0 is the right-hand strip, strip 2 the
//! left-hand one; the caller maps them to inner and outer by side), the stations at `−a, −a/2, 0, +a/2, +a` along its
//! heading, `a` the patch half-length. Each station carries the parabolic-pressure weight
//! [`ENVELOPE_STATION_WEIGHTS`], each strip a third, normalised over the samples that found ground, so:
//!
//! - the effective height `z_eff` is the pressure-weighted mean of the samples: a step rises under the patch over its
//!   whole length `2a` instead of in one sample, as a tyre's tread wraps a kerb edge;
//! - the effective plane is the weighted least-squares plane through the samples: its normal, its slope along the
//!   heading and its roll across it;
//! - each strip's mean height off that plane (`strip_dz`, zero on any plane) loads its third of the tread more or
//!   less where the road is not flat under it (a raised edge, a kerb's lip);
//! - the surface is the one carrying the most weight, and `kerb_fraction` the share of the fifteen samples on a kerb,
//!   so a tyre half on a kerb feels half a kerb.
//!
//! Fifteen points fit one [`GroundQuery::query_many`] batch; a ground without one is queried point by point. A
//! smooth analytic ground is probed at the patch centre alone. No heap: every sample lives on the stack.

use crate::ground::{GROUND_QUERY_MANY_MAX, GroundHit, GroundQuery};
use crate::num::{max, min};
use crate::surfaces::SurfaceKind;
use lc_math::det64;

/// The patch's longitudinal pressure weights at its five stations, trailing edge to leading edge (`−a … +a`): the
/// parabolic contact pressure sampled and summing to one.
pub const ENVELOPE_STATION_WEIGHTS: [f64; 5] = [0.10, 0.25, 0.30, 0.25, 0.10];

/// The stations' places along the patch, in half-lengths.
pub const ENVELOPE_STATIONS: [f64; 5] = [-1.0, -0.5, 0.0, 0.5, 1.0];

/// Lateral strips across the tread.
pub const ENVELOPE_STRIPS: usize = 3;

/// Samples in the patch (`3 × 5`).
pub const ENVELOPE_SAMPLES: usize = ENVELOPE_STRIPS * ENVELOPE_STATIONS.len();

/// The patch half-length's floor and ceiling (m).
pub const PATCH_HALF_LENGTH_MIN_M: f64 = 0.06;
pub const PATCH_HALF_LENGTH_MAX_M: f64 = 0.18;

/// Steepest effective slope the plane may take, either way (rise over run).
pub const ENVELOPE_MAX_SLOPE: f64 = 0.6;

const _: () = assert!(ENVELOPE_SAMPLES <= GROUND_QUERY_MANY_MAX);

/// The patch half-length (m) of a tyre of unloaded radius `radius` deflected by `deflection`: the chord
/// `√(d (2R − d))`, held to `PATCH_HALF_LENGTH_MIN_M ..= PATCH_HALF_LENGTH_MAX_M`.
#[must_use]
pub fn patch_half_length_m(radius: f64, deflection: f64) -> f64 {
    let d = min(max(0.0, deflection), max(0.0, radius));
    let chord = det64::sqrt(d * (2.0 * radius - d));
    let a = if chord.is_finite() { chord } else { PATCH_HALF_LENGTH_MIN_M };
    min(PATCH_HALF_LENGTH_MAX_M, max(PATCH_HALF_LENGTH_MIN_M, a))
}

/// The 3 × 5 patch's size.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EnvelopingPatch3x5 {
    /// Patch half-length `a` (m).
    pub half_length: f64,
    /// Tread width `w` (m): the outer strips sit `w/3` either side of the centre.
    pub tread_width: f64,
}

/// What the patch found.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EnvelopedContact {
    /// The effective road under the tyre, as a ground hit: `height` is `z_eff`, the normal the effective plane's,
    /// the surface the dominant one (with that surface's props and source), the grip the weighted mean.
    pub hit: GroundHit,
    /// Effective plane's slope along the heading (rad, + rising ahead).
    pub slope_eff: f64,
    /// Effective plane's roll across the heading (rad, + rising to the left).
    pub road_camber_eff: f64,
    /// Each strip's mean height off the effective plane (m): right, centre, left; zero on a plane.
    pub strip_dz: [f64; 3],
    /// Share of the fifteen samples on a kerb or sausage kerb.
    pub kerb_fraction: f64,
    /// Samples that found ground.
    pub hits: u32,
}

impl Default for EnvelopedContact {
    fn default() -> Self {
        Self { hit: GroundHit::default(), slope_eff: 0.0, road_camber_eff: 0.0, strip_dz: [0.0; 3], kerb_fraction: 0.0, hits: 0 }
    }
}

const fn is_kerb(s: SurfaceKind) -> bool {
    matches!(s, SurfaceKind::Kerb | SurfaceKind::Sausage)
}

impl EnvelopingPatch3x5 {
    /// The patch of a tyre `tread_width` wide, of unloaded radius `radius`, deflected by `deflection`.
    #[must_use]
    pub fn for_tyre(radius: f64, deflection: f64, tread_width: f64) -> Self {
        Self { half_length: patch_half_length_m(radius, deflection), tread_width: max(0.0, tread_width) }
    }

    /// The sample points in world X/Z for a patch centred at (`x`, `z`) heading along the unit (`fwd_x`, `fwd_z`):
    /// index `strip * 5 + station`.
    #[must_use]
    pub fn sample_points(&self, x: f64, z: f64, fwd_x: f64, fwd_z: f64) -> ([f64; ENVELOPE_SAMPLES], [f64; ENVELOPE_SAMPLES]) {
        // Left of the heading, Y up: up × fwd
        let (left_x, left_z) = (fwd_z, -fwd_x);
        let mut xs = [0.0; ENVELOPE_SAMPLES];
        let mut zs = [0.0; ENVELOPE_SAMPLES];
        for strip in 0..ENVELOPE_STRIPS {
            #[allow(clippy::cast_precision_loss)]
            let lat = (strip as f64 - 1.0) * self.tread_width / 3.0;
            for (k, st) in ENVELOPE_STATIONS.iter().enumerate() {
                let lon = st * self.half_length;
                xs[strip * 5 + k] = x + fwd_x * lon + left_x * lat;
                zs[strip * 5 + k] = z + fwd_z * lon + left_z * lat;
            }
        }
        (xs, zs)
    }

    /// Probes the patch centred at (`x`, `z`) heading along the unit (`fwd_x`, `fwd_z`) for ground at or below
    /// `probe_y`, into `out`. False (and `out` left as it was) when no sample finds ground.
    #[allow(clippy::too_many_arguments, clippy::too_many_lines, clippy::similar_names)]
    pub fn envelope<G: GroundQuery + ?Sized>(&self, ground: &G, x: f64, z: f64, probe_y: f64, fwd_x: f64, fwd_z: f64, out: &mut EnvelopedContact) -> bool {
        if ground.smooth() {
            let mut hit = GroundHit::default();
            if !ground.query(x, z, probe_y, &mut hit) {
                return false;
            }
            let (left_x, left_z) = (fwd_z, -fwd_x);
            let ny = max(1e-6, hit.ny);
            // The analytic plane's own slopes along the heading and across it
            let along = -(hit.nx * fwd_x + hit.nz * fwd_z) / ny;
            let across = -(hit.nx * left_x + hit.nz * left_z) / ny;
            *out = EnvelopedContact {
                hit,
                slope_eff: det64::atan(along),
                road_camber_eff: det64::atan(across),
                strip_dz: [0.0; 3],
                kerb_fraction: if is_kerb(hit.surface) { 1.0 } else { 0.0 },
                hits: 1,
            };
            return true;
        }
        let (xs, zs) = self.sample_points(x, z, fwd_x, fwd_z);
        let mut hits = [GroundHit::default(); ENVELOPE_SAMPLES];
        let mask = match ground.query_many(&xs, &zs, probe_y, &mut hits, ENVELOPE_SAMPLES) {
            Some(m) => m,
            None => {
                let mut m = 0u16;
                for i in 0..ENVELOPE_SAMPLES {
                    if ground.query(xs[i], zs[i], probe_y, &mut hits[i]) {
                        m |= 1 << i;
                    }
                }
                m
            }
        };
        if mask == 0 {
            return false;
        }

        // Weighted means in the patch's own frame (u along the heading, v to the left)
        let (mut sw, mut su, mut sv, mut sh, mut sg) = (0.0, 0.0, 0.0, 0.0, 0.0);
        let mut kerb = 0u32;
        let mut n_hit = 0u32;
        let mut kind_w = [0.0f64; SurfaceKind::ALL.len()];
        let mut kind_at = [usize::MAX; SurfaceKind::ALL.len()];
        let mut strip_w = [0.0f64; 3];
        let mut strip_h = [0.0f64; 3];
        let mut strip_u = [0.0f64; 3];
        for strip in 0..ENVELOPE_STRIPS {
            #[allow(clippy::cast_precision_loss)]
            let v = (strip as f64 - 1.0) * self.tread_width / 3.0;
            for (k, st) in ENVELOPE_STATIONS.iter().enumerate() {
                let i = strip * 5 + k;
                if mask & (1 << i) == 0 {
                    continue;
                }
                let h = &hits[i];
                let wgt = ENVELOPE_STATION_WEIGHTS[k] / 3.0;
                let u = st * self.half_length;
                sw += wgt;
                su += wgt * u;
                sv += wgt * v;
                sh += wgt * h.height;
                sg += wgt * h.grip;
                strip_w[strip] += wgt;
                strip_h[strip] += wgt * h.height;
                strip_u[strip] += wgt * u;
                n_hit += 1;
                if is_kerb(h.surface) {
                    kerb += 1;
                }
                let kind = h.surface as usize;
                kind_w[kind] += wgt;
                if kind_at[kind] == usize::MAX {
                    kind_at[kind] = i;
                }
            }
        }
        let (mu, mv, mh) = (su / sw, sv / sw, sh / sw);
        // Weighted least-squares plane h = mh + gu (u − mu) + gv (v − mv)
        let (mut suu, mut svv, mut suv, mut suh, mut svh) = (0.0, 0.0, 0.0, 0.0, 0.0);
        for strip in 0..ENVELOPE_STRIPS {
            #[allow(clippy::cast_precision_loss)]
            let v = (strip as f64 - 1.0) * self.tread_width / 3.0 - mv;
            for (k, st) in ENVELOPE_STATIONS.iter().enumerate() {
                let i = strip * 5 + k;
                if mask & (1 << i) == 0 {
                    continue;
                }
                let wgt = ENVELOPE_STATION_WEIGHTS[k] / 3.0;
                let u = st * self.half_length - mu;
                let dh = hits[i].height - mh;
                suu += wgt * u * u;
                svv += wgt * v * v;
                suv += wgt * u * v;
                suh += wgt * u * dh;
                svh += wgt * v * dh;
            }
        }
        let det = suu * svv - suv * suv;
        let tiny = 1e-12 * max(1e-12, sw);
        let (mut gu, mut gv) = if det > tiny * tiny {
            ((suh * svv - svh * suv) / det, (svh * suu - suh * suv) / det)
        } else if suu > tiny {
            (suh / suu, 0.0)
        } else if svv > tiny {
            (0.0, svh / svv)
        } else {
            (0.0, 0.0)
        };
        gu = min(ENVELOPE_MAX_SLOPE, max(-ENVELOPE_MAX_SLOPE, gu));
        gv = min(ENVELOPE_MAX_SLOPE, max(-ENVELOPE_MAX_SLOPE, gv));
        // The plane's height under the patch centre
        let z_eff = mh - gu * mu - gv * mv;
        // World gradient and normal
        let (left_x, left_z) = (fwd_z, -fwd_x);
        let dhdx = gu * fwd_x + gv * left_x;
        let dhdz = gu * fwd_z + gv * left_z;
        let inv = 1.0 / det64::sqrt(dhdx * dhdx + 1.0 + dhdz * dhdz);

        // The dominant surface (first kind in wire order on a tie)
        let mut best = 0usize;
        for k in 1..kind_w.len() {
            if kind_w[k] > kind_w[best] {
                best = k;
            }
        }
        let rep = hits[kind_at[best]];
        let mut strip_dz = [0.0; 3];
        for s in 0..3 {
            if strip_w[s] > 0.0 {
                #[allow(clippy::cast_precision_loss)]
                let v = (s as f64 - 1.0) * self.tread_width / 3.0;
                let u = strip_u[s] / strip_w[s];
                strip_dz[s] = strip_h[s] / strip_w[s] - (z_eff + gu * u + gv * v);
            }
        }
        *out = EnvelopedContact {
            hit: GroundHit { height: z_eff, nx: -dhdx * inv, ny: inv, nz: -dhdz * inv, grip: sg / sw, ..rep },
            slope_eff: det64::atan(gu),
            road_camber_eff: det64::atan(gv),
            strip_dz,
            #[allow(clippy::cast_precision_loss)]
            kerb_fraction: f64::from(kerb) / ENVELOPE_SAMPLES as f64,
            hits: n_hit,
        };
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ground::FlatGroundQuery;

    /// A road with a `step` tall square kerb from `x0` on, in +X; not smooth, so the patch samples it.
    struct Step {
        x0: f64,
        step: f64,
    }

    impl GroundQuery for Step {
        fn query(&self, x: f64, _z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
            let h = if x >= self.x0 { self.step } else { 0.0 };
            if h > probe_y {
                return false;
            }
            *out = GroundHit { height: h, surface: if x >= self.x0 { SurfaceKind::Kerb } else { SurfaceKind::Road }, ..GroundHit::default() };
            true
        }
    }

    /// A plane rising `gx` along X and `gz` along Z.
    struct Plane {
        gx: f64,
        gz: f64,
    }

    impl GroundQuery for Plane {
        fn query(&self, x: f64, z: f64, _probe_y: f64, out: &mut GroundHit) -> bool {
            *out = GroundHit { height: self.gx * x + self.gz * z, ..GroundHit::default() };
            true
        }
    }

    const PATCH: EnvelopingPatch3x5 = EnvelopingPatch3x5 { half_length: 0.1, tread_width: 0.3 };

    #[test]
    fn half_length_is_the_chord_held_to_its_band() {
        assert!((patch_half_length_m(0.35, 0.01) - det64::sqrt(0.01 * 0.69)).abs() < 1e-15);
        assert_eq!(patch_half_length_m(0.35, 0.0), PATCH_HALF_LENGTH_MIN_M);
        assert_eq!(patch_half_length_m(0.35, 0.2), PATCH_HALF_LENGTH_MAX_M);
        assert_eq!(patch_half_length_m(0.35, f64::NAN), PATCH_HALF_LENGTH_MIN_M);
    }

    #[test]
    fn a_step_rises_under_the_patch_over_its_length() {
        let g = Step { x0: 0.0, step: 0.04 };
        let mut out = EnvelopedContact::default();
        let mut last = -1.0;
        // Heading +X: the step enters at the leading edge (centre at −a) and has passed the trailing one at +a
        for k in 0..=40 {
            let x = -0.12 + f64::from(k) * 0.006;
            assert!(PATCH.envelope(&g, x, 0.0, 1.0, 1.0, 0.0, &mut out));
            assert!(out.hit.height >= last - 1e-15, "z_eff fell at x = {x}");
            last = out.hit.height;
            if x < -0.1 - 1e-9 {
                assert_eq!(out.hit.height, 0.0);
            }
            if x >= 0.1 {
                assert!((out.hit.height - 0.04).abs() < 1e-12, "{x}: {}", out.hit.height);
            }
            assert!(out.kerb_fraction >= 0.0 && out.kerb_fraction <= 1.0);
        }
        // Halfway on, the centre station is on: the weight ahead of it and half its own
        assert!(PATCH.envelope(&g, 0.0, 0.0, 1.0, 1.0, 0.0, &mut out));
        assert!((out.kerb_fraction - 0.6).abs() < 1e-12, "{}", out.kerb_fraction);
        assert!(out.slope_eff > 0.0);
    }

    #[test]
    fn a_plane_is_found_exactly_with_its_slope_and_roll() {
        let g = Plane { gx: 0.05, gz: -0.02 };
        let mut out = EnvelopedContact::default();
        // Heading +Z: left is +X
        assert!(PATCH.envelope(&g, 1.0, 2.0, 10.0, 0.0, 1.0, &mut out));
        assert!((out.hit.height - (0.05 - 0.04)).abs() < 1e-14);
        assert!((out.slope_eff - det64::atan(-0.02)).abs() < 1e-14);
        assert!((out.road_camber_eff - det64::atan(0.05)).abs() < 1e-14);
        let len = det64::sqrt(1.0 + 0.05 * 0.05 + 0.02 * 0.02);
        assert!((out.hit.nx + 0.05 / len).abs() < 1e-14 && (out.hit.ny - 1.0 / len).abs() < 1e-14 && (out.hit.nz - 0.02 / len).abs() < 1e-14);
        assert_eq!(out.strip_dz.map(|d| (d.abs() < 1e-14) as u8), [1, 1, 1]);
        assert_eq!(out.hits, 15);
    }

    #[test]
    fn a_strip_on_a_raised_edge_reads_above_the_plane() {
        // Heading +Z, left +X: the left strip (+w/3 in X) is on a 20 mm step
        let g = Step { x0: 0.05, step: 0.02 };
        let mut out = EnvelopedContact::default();
        assert!(PATCH.envelope(&g, 0.0, 0.0, 1.0, 0.0, 1.0, &mut out));
        // The plane leans up to the left; the step's lip stands above it at the left strip, the centre sits below
        assert!(out.strip_dz[2] > out.strip_dz[1] && out.strip_dz[2] > 0.0, "{:?}", out.strip_dz);
        assert!(out.road_camber_eff > 0.0);
        assert!((out.kerb_fraction - 1.0 / 3.0).abs() < 1e-12);
    }

    #[test]
    fn a_smooth_ground_is_probed_once() {
        let g = FlatGroundQuery::new(0.25);
        let mut out = EnvelopedContact::default();
        assert!(PATCH.envelope(&g, 3.0, -4.0, 1.0, 0.6, 0.8, &mut out));
        assert_eq!((out.hit.height, out.hits, out.slope_eff, out.road_camber_eff, out.kerb_fraction), (0.25, 1, 0.0, 0.0, 0.0));
        assert!(!PATCH.envelope(&g, 3.0, -4.0, 0.0, 0.6, 0.8, &mut out));
    }
}
