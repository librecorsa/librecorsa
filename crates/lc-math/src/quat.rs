//! `f64` unit quaternion for rigid-body orientation. Storage order is `[x, y, z, w]`
//! (the order of the shared ABI `CarPoseFrame::quat` and of three.js).

use core::ops::Mul;

use crate::{det64, Mat3, Vec3};

/// Quaternion `w + xi + yj + zk`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Quat {
    /// i component.
    pub x: f64,
    /// j component.
    pub y: f64,
    /// k component.
    pub z: f64,
    /// Scalar component.
    pub w: f64,
}

impl Default for Quat {
    fn default() -> Self {
        Self::IDENTITY
    }
}

impl Quat {
    /// No rotation.
    pub const IDENTITY: Self = Self::new(0.0, 0.0, 0.0, 1.0);

    /// Builds a quaternion from its components.
    #[inline]
    #[must_use]
    pub const fn new(x: f64, y: f64, z: f64, w: f64) -> Self {
        Self { x, y, z, w }
    }

    /// From `[x, y, z, w]`.
    #[inline]
    #[must_use]
    pub const fn from_array(a: [f64; 4]) -> Self {
        Self::new(a[0], a[1], a[2], a[3])
    }

    /// As `[x, y, z, w]`.
    #[inline]
    #[must_use]
    pub const fn to_array(self) -> [f64; 4] {
        [self.x, self.y, self.z, self.w]
    }

    /// Rotation of `angle` radians about the unit vector `axis`.
    #[inline]
    #[must_use]
    pub fn from_axis_angle(axis: Vec3, angle: f64) -> Self {
        let (s, c) = det64::sin_cos(angle * 0.5);
        Self::new(axis.x * s, axis.y * s, axis.z * s, c)
    }

    /// Vector part.
    #[inline]
    #[must_use]
    pub const fn xyz(self) -> Vec3 {
        Vec3::new(self.x, self.y, self.z)
    }

    /// Conjugate (the inverse of a unit quaternion).
    #[inline]
    #[must_use]
    pub const fn conjugate(self) -> Self {
        Self::new(-self.x, -self.y, -self.z, self.w)
    }

    /// Squared norm.
    #[inline]
    #[must_use]
    pub fn norm_sq(self) -> f64 {
        self.x * self.x + self.y * self.y + self.z * self.z + self.w * self.w
    }

    /// Unit quaternion, or identity for a zero or non-finite norm.
    #[inline]
    #[must_use]
    pub fn normalize(self) -> Self {
        let n = det64::sqrt(self.norm_sq());
        if n > 0.0 && n.is_finite() {
            Self::new(self.x / n, self.y / n, self.z / n, self.w / n)
        } else {
            Self::IDENTITY
        }
    }

    /// Rotates `v` by this unit quaternion: `v + 2w(q×v) + 2q×(q×v)`.
    #[inline]
    #[must_use]
    pub fn rotate(self, v: Vec3) -> Vec3 {
        let q = self.xyz();
        let t = q.cross(v) * 2.0;
        v + t * self.w + q.cross(t)
    }

    /// Rotation matrix of this unit quaternion.
    #[must_use]
    pub fn to_mat3(self) -> Mat3 {
        Mat3::from_quat(self)
    }
}

impl Mul for Quat {
    type Output = Self;
    /// Hamilton product: `self * o` applies `o` first, then `self`.
    #[inline]
    fn mul(self, o: Self) -> Self {
        Self::new(
            self.w * o.x + self.x * o.w + self.y * o.z - self.z * o.y,
            self.w * o.y - self.x * o.z + self.y * o.w + self.z * o.x,
            self.w * o.z + self.x * o.y - self.y * o.x + self.z * o.w,
            self.w * o.w - self.x * o.x - self.y * o.y - self.z * o.z,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::f64::consts::FRAC_PI_2;

    #[test]
    fn quarter_turn_about_z() {
        let q = Quat::from_axis_angle(Vec3::Z, FRAC_PI_2);
        let v = q.rotate(Vec3::X);
        assert!((v - Vec3::Y).length() < 1e-15);
        let m = q.to_mat3().mul_vec(Vec3::X);
        assert!((m - v).length() < 1e-15);
        let back = (q.conjugate() * q).normalize();
        assert!((back.w - 1.0).abs() < 1e-15);
    }
}
