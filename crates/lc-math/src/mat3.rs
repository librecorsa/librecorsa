//! `f64` 3×3 matrix, row-major.

use core::ops::Mul;

use crate::{det64, Quat, Vec3};

/// Row-major 3×3 matrix: `m[row][col]`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Mat3 {
    /// Rows.
    pub m: [[f64; 3]; 3],
}

impl Default for Mat3 {
    fn default() -> Self {
        Self::IDENTITY
    }
}

impl Mat3 {
    /// Identity.
    pub const IDENTITY: Self = Self::from_rows([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]);
    /// All zeros.
    pub const ZERO: Self = Self::from_rows([[0.0; 3]; 3]);

    /// From rows.
    #[inline]
    #[must_use]
    pub const fn from_rows(m: [[f64; 3]; 3]) -> Self {
        Self { m }
    }

    /// Row `i` as a vector.
    #[inline]
    #[must_use]
    pub const fn row(&self, i: usize) -> Vec3 {
        Vec3::from_array(self.m[i])
    }

    /// Transpose.
    #[must_use]
    pub const fn transpose(&self) -> Self {
        let m = &self.m;
        Self::from_rows([
            [m[0][0], m[1][0], m[2][0]],
            [m[0][1], m[1][1], m[2][1]],
            [m[0][2], m[1][2], m[2][2]],
        ])
    }

    /// `self · v`.
    #[inline]
    #[must_use]
    pub fn mul_vec(&self, v: Vec3) -> Vec3 {
        Vec3::new(self.row(0).dot(v), self.row(1).dot(v), self.row(2).dot(v))
    }

    /// `self · o`.
    #[must_use]
    pub fn mul_mat(&self, o: &Self) -> Self {
        let mut r = [[0.0; 3]; 3];
        for (i, row) in r.iter_mut().enumerate() {
            for (j, cell) in row.iter_mut().enumerate() {
                *cell = self.m[i][0] * o.m[0][j] + self.m[i][1] * o.m[1][j] + self.m[i][2] * o.m[2][j];
            }
        }
        Self::from_rows(r)
    }

    /// Determinant (cofactor expansion along row 0).
    #[must_use]
    pub fn determinant(&self) -> f64 {
        let m = &self.m;
        m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
            - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
            + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
    }

    /// Rotation matrix of a unit quaternion.
    #[must_use]
    pub fn from_quat(q: Quat) -> Self {
        let (x, y, z, w) = (q.x, q.y, q.z, q.w);
        let (xx, yy, zz) = (x * x, y * y, z * z);
        let (xy, xz, yz) = (x * y, x * z, y * z);
        let (wx, wy, wz) = (w * x, w * y, w * z);
        Self::from_rows([
            [1.0 - 2.0 * (yy + zz), 2.0 * (xy - wz), 2.0 * (xz + wy)],
            [2.0 * (xy + wz), 1.0 - 2.0 * (xx + zz), 2.0 * (yz - wx)],
            [2.0 * (xz - wy), 2.0 * (yz + wx), 1.0 - 2.0 * (xx + yy)],
        ])
    }

    /// Rodrigues rotation matrix: `angle` radians about the unit vector `k`,
    /// `R = I + sinθ K + (1 − cosθ) K²`.
    #[must_use]
    pub fn from_axis_angle(k: Vec3, angle: f64) -> Self {
        let (s, c) = det64::sin_cos(angle);
        let t = 1.0 - c;
        Self::from_rows([
            [c + t * k.x * k.x, t * k.x * k.y - s * k.z, t * k.x * k.z + s * k.y],
            [t * k.y * k.x + s * k.z, c + t * k.y * k.y, t * k.y * k.z - s * k.x],
            [t * k.z * k.x - s * k.y, t * k.z * k.y + s * k.x, c + t * k.z * k.z],
        ])
    }
}

impl Mul<Vec3> for Mat3 {
    type Output = Vec3;
    #[inline]
    fn mul(self, v: Vec3) -> Vec3 {
        self.mul_vec(v)
    }
}

impl Mul for Mat3 {
    type Output = Self;
    #[inline]
    fn mul(self, o: Self) -> Self {
        self.mul_mat(&o)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotation_matrix_is_orthonormal() {
        let k = Vec3::new(1.0, 2.0, 3.0).normalize_or_zero();
        let r = Mat3::from_axis_angle(k, 0.7);
        assert!((r.determinant() - 1.0).abs() < 1e-14);
        let i = r.mul_mat(&r.transpose());
        for (a, b) in i.m.iter().flatten().zip(Mat3::IDENTITY.m.iter().flatten()) {
            assert!((a - b).abs() < 1e-15);
        }
        let q = Quat::from_axis_angle(k, 0.7);
        let v = Vec3::new(0.3, -1.1, 2.0);
        assert!((r.mul_vec(v) - q.rotate(v)).length() < 1e-14);
    }
}
