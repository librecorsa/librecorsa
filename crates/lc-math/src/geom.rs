//! Closed-form kinematics helpers: Rodrigues rotation and 3-sphere intersection
//! (trilateration). Both are zero-iteration, so their cost and their bits are fixed.

use crate::{det64, Vec3};

/// Rotates `v` by `angle` radians about the unit vector `k` (Rodrigues' formula):
/// `v cosθ + (k × v) sinθ + k (k · v)(1 − cosθ)`.
#[inline]
#[must_use]
pub fn rodrigues_rotate(v: Vec3, k: Vec3, angle: f64) -> Vec3 {
    let (s, c) = det64::sin_cos(angle);
    rodrigues_rotate_sc(v, k, s, c)
}

/// [`rodrigues_rotate`] with `sin θ` and `cos θ` already known.
#[inline]
#[must_use]
pub fn rodrigues_rotate_sc(v: Vec3, k: Vec3, sin: f64, cos: f64) -> Vec3 {
    v * cos + k.cross(v) * sin + k * (k.dot(v) * (1.0 - cos))
}

/// Relative tolerance on a negative `z²` (in units of `r1²`) that still counts as a
/// tangent contact instead of a miss.
pub const SPHERE3_TANGENT_REL_EPS: f64 = 1e-12;

/// The two points where three spheres meet, mirror images across the plane of the
/// centres.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sphere3Pair {
    /// The solution on the `+ (c2 − c1) × (c3 − c1)` side of the centres' plane.
    pub pos: Vec3,
    /// The solution on the other side.
    pub neg: Vec3,
}

impl Sphere3Pair {
    /// The solution closer to `hint` (`pos` on a tie), e.g. the previous step's joint.
    #[inline]
    #[must_use]
    pub fn nearest(&self, hint: Vec3) -> Vec3 {
        if (self.neg - hint).length_sq() < (self.pos - hint).length_sq() {
            self.neg
        } else {
            self.pos
        }
    }
}

/// Intersects the spheres `(c1, r1)`, `(c2, r2)`, `(c3, r3)` in closed form.
///
/// Builds the frame `ex = (c2 − c1)/d`, `ey` (from `c3`, orthogonalised), `ez = ex × ey`,
/// then solves `x = (r1² − r2² + d²) / 2d`, `y = (r1² − r3² + i² + j²) / 2j − (i/j) x`,
/// `z = ±√(r1² − x² − y²)`. Returns `None` when the centres are coincident or
/// collinear, or when the spheres do not meet (`z² < −1e-12 · r1²`; smaller negative
/// values are tangency rounding and give `z = 0`).
#[must_use]
pub fn sphere3_intersect(c1: Vec3, r1: f64, c2: Vec3, r2: f64, c3: Vec3, r3: f64) -> Option<Sphere3Pair> {
    let d12 = c2 - c1;
    let d = d12.length();
    if !(d.is_finite() && d > 0.0) {
        return None;
    }
    let ex = d12 / d;
    let d13 = c3 - c1;
    let i = ex.dot(d13);
    let ey = (d13 - ex * i).try_normalize()?;
    let ez = ex.cross(ey);
    let j = ey.dot(d13);
    if j == 0.0 || !j.is_finite() {
        return None;
    }
    let r1_sq = r1 * r1;
    let x = (r1_sq - r2 * r2 + d * d) / (2.0 * d);
    let y = (r1_sq - r3 * r3 + i * i + j * j) / (2.0 * j) - (i / j) * x;
    let mut z_sq = r1_sq - x * x - y * y;
    if z_sq < 0.0 {
        if z_sq >= -SPHERE3_TANGENT_REL_EPS * r1_sq {
            z_sq = 0.0;
        } else {
            return None;
        }
    }
    if !z_sq.is_finite() {
        return None;
    }
    let z = det64::sqrt(z_sq);
    let base = c1 + ex * x + ey * y;
    Some(Sphere3Pair { pos: base + ez * z, neg: base - ez * z })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Upright of a double wishbone: lower ball joint already placed, upper ball
    /// joint constrained by the two upper-arm chassis pivots and the upright length.
    #[test]
    fn double_wishbone_ubj_residual_below_1e12() {
        let p_front = Vec3::new(0.20, 0.32, 0.12);
        let p_rear = Vec3::new(-0.18, 0.31, 0.15);
        let lbj = Vec3::new(0.01, 0.11, 0.71);
        let ubj_true = Vec3::new(-0.012, 0.395, 0.665);
        let (r1, r2, r3) = (
            (ubj_true - p_front).length(),
            (ubj_true - p_rear).length(),
            (ubj_true - lbj).length(),
        );
        let pair = sphere3_intersect(p_front, r1, p_rear, r2, lbj, r3).expect("spheres meet");
        let ubj = pair.nearest(Vec3::new(0.0, 0.4, 0.7));
        for (c, r) in [(p_front, r1), (p_rear, r2), (lbj, r3)] {
            assert!(((ubj - c).length() - r).abs() < 1e-12);
        }
        assert!((ubj - ubj_true).length() < 1e-12);
    }

    #[test]
    fn rodrigues_matches_matrix() {
        let k = Vec3::new(0.0, 0.6, 0.8);
        let v = Vec3::new(1.0, 2.0, -0.5);
        let a = rodrigues_rotate(v, k, 1.3);
        let b = crate::Mat3::from_axis_angle(k, 1.3).mul_vec(v);
        assert!((a - b).length() < 1e-15);
        assert!((a.length() - v.length()).abs() < 1e-14);
    }

    #[test]
    fn misses_and_degenerate() {
        let o = Vec3::ZERO;
        assert!(sphere3_intersect(o, 1.0, Vec3::X * 5.0, 1.0, Vec3::Y * 5.0, 1.0).is_none());
        assert!(sphere3_intersect(o, 1.0, o, 1.0, Vec3::Y, 1.0).is_none());
        assert!(sphere3_intersect(o, 1.0, Vec3::X, 1.0, Vec3::X * 2.0, 1.0).is_none());
    }
}
