//! `THREE.Vector3` and `THREE.Quaternion` as `VehiclePhysics.ts` uses them
//! (three 0.187): every method computes in the order three's source does, so
//! the algebraic ones match it to the bit; trigonometry runs on
//! `lc_math::det64`. Values are `Copy`; the in-place methods return `&mut Self`
//! to chain as three's do.

use lc_math::det64;

/// `THREE.Vector3`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Vec3 {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

impl Vec3 {
    /// The zero vector.
    pub const ZERO: Self = Self { x: 0.0, y: 0.0, z: 0.0 };

    #[must_use]
    pub const fn new(x: f64, y: f64, z: f64) -> Self {
        Self { x, y, z }
    }

    #[must_use]
    pub const fn from_array(a: [f64; 3]) -> Self {
        Self { x: a[0], y: a[1], z: a[2] }
    }

    #[must_use]
    pub const fn to_array(self) -> [f64; 3] {
        [self.x, self.y, self.z]
    }

    pub fn set(&mut self, x: f64, y: f64, z: f64) -> &mut Self {
        self.x = x;
        self.y = y;
        self.z = z;
        self
    }

    pub fn copy(&mut self, v: Self) -> &mut Self {
        *self = v;
        self
    }

    pub fn add(&mut self, v: Self) -> &mut Self {
        self.x += v.x;
        self.y += v.y;
        self.z += v.z;
        self
    }

    pub fn sub(&mut self, v: Self) -> &mut Self {
        self.x -= v.x;
        self.y -= v.y;
        self.z -= v.z;
        self
    }

    pub fn sub_vectors(&mut self, a: Self, b: Self) -> &mut Self {
        self.x = a.x - b.x;
        self.y = a.y - b.y;
        self.z = a.z - b.z;
        self
    }

    pub fn add_vectors(&mut self, a: Self, b: Self) -> &mut Self {
        self.x = a.x + b.x;
        self.y = a.y + b.y;
        self.z = a.z + b.z;
        self
    }

    pub fn add_scaled_vector(&mut self, v: Self, s: f64) -> &mut Self {
        self.x += v.x * s;
        self.y += v.y * s;
        self.z += v.z * s;
        self
    }

    pub fn multiply_scalar(&mut self, s: f64) -> &mut Self {
        self.x *= s;
        self.y *= s;
        self.z *= s;
        self
    }

    /// `divideScalar`: a multiply by the reciprocal, as three does.
    pub fn divide_scalar(&mut self, s: f64) -> &mut Self {
        self.multiply_scalar(1.0 / s)
    }

    #[must_use]
    pub fn dot(self, v: Self) -> f64 {
        self.x * v.x + self.y * v.y + self.z * v.z
    }

    #[must_use]
    pub fn length_sq(self) -> f64 {
        self.x * self.x + self.y * self.y + self.z * self.z
    }

    #[must_use]
    pub fn length(self) -> f64 {
        (self.x * self.x + self.y * self.y + self.z * self.z).sqrt()
    }

    /// `normalize`: divided by its length, or by 1 when that is 0 or NaN (`|| 1`).
    pub fn normalize(&mut self) -> &mut Self {
        let l = self.length();
        self.divide_scalar(if l == 0.0 || l.is_nan() { 1.0 } else { l })
    }

    pub fn negate(&mut self) -> &mut Self {
        self.x = -self.x;
        self.y = -self.y;
        self.z = -self.z;
        self
    }

    pub fn cross(&mut self, v: Self) -> &mut Self {
        let a = *self;
        self.cross_vectors(a, v)
    }

    pub fn cross_vectors(&mut self, a: Self, b: Self) -> &mut Self {
        let (ax, ay, az) = (a.x, a.y, a.z);
        let (bx, by, bz) = (b.x, b.y, b.z);
        self.x = ay * bz - az * by;
        self.y = az * bx - ax * bz;
        self.z = ax * by - ay * bx;
        self
    }

    /// `applyQuaternion` (q of unit length): v + w·t + q.xyz × t, t = 2 q.xyz × v.
    pub fn apply_quaternion(&mut self, q: Quat) -> &mut Self {
        let (vx, vy, vz) = (self.x, self.y, self.z);
        let (qx, qy, qz, qw) = (q.x, q.y, q.z, q.w);
        let tx = 2.0 * (qy * vz - qz * vy);
        let ty = 2.0 * (qz * vx - qx * vz);
        let tz = 2.0 * (qx * vy - qy * vx);
        self.x = vx + qw * tx + qy * tz - qz * ty;
        self.y = vy + qw * ty + qz * tx - qx * tz;
        self.z = vz + qw * tz + qx * ty - qy * tx;
        self
    }

    /// The vector, `applyQuaternion`ed.
    #[must_use]
    pub fn rotated(self, q: Quat) -> Self {
        let mut v = self;
        v.apply_quaternion(q);
        v
    }
}

/// `THREE.Euler`'s rotation orders this port uses.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EulerOrder {
    Xyz,
    Yxz,
}

/// `THREE.Quaternion`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Quat {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub w: f64,
}

impl Default for Quat {
    fn default() -> Self {
        Self::IDENTITY
    }
}

impl Quat {
    /// The identity rotation.
    pub const IDENTITY: Self = Self { x: 0.0, y: 0.0, z: 0.0, w: 1.0 };

    #[must_use]
    pub const fn new(x: f64, y: f64, z: f64, w: f64) -> Self {
        Self { x, y, z, w }
    }

    pub fn set(&mut self, x: f64, y: f64, z: f64, w: f64) -> &mut Self {
        *self = Self { x, y, z, w };
        self
    }

    /// `setFromEuler` for the orders used.
    pub fn set_from_euler(&mut self, x: f64, y: f64, z: f64, order: EulerOrder) -> &mut Self {
        let c1 = det64::cos(x / 2.0);
        let c2 = det64::cos(y / 2.0);
        let c3 = det64::cos(z / 2.0);
        let s1 = det64::sin(x / 2.0);
        let s2 = det64::sin(y / 2.0);
        let s3 = det64::sin(z / 2.0);
        match order {
            EulerOrder::Xyz => {
                self.x = s1 * c2 * c3 + c1 * s2 * s3;
                self.y = c1 * s2 * c3 - s1 * c2 * s3;
                self.z = c1 * c2 * s3 + s1 * s2 * c3;
                self.w = c1 * c2 * c3 - s1 * s2 * s3;
            }
            EulerOrder::Yxz => {
                self.x = s1 * c2 * c3 + c1 * s2 * s3;
                self.y = c1 * s2 * c3 - s1 * c2 * s3;
                self.z = c1 * c2 * s3 - s1 * s2 * c3;
                self.w = c1 * c2 * c3 + s1 * s2 * s3;
            }
        }
        self
    }

    pub fn set_from_axis_angle(&mut self, axis: Vec3, angle: f64) -> &mut Self {
        let half = angle / 2.0;
        let s = det64::sin(half);
        self.x = axis.x * s;
        self.y = axis.y * s;
        self.z = axis.z * s;
        self.w = det64::cos(half);
        self
    }

    /// `conjugate` (`invert` for a unit quaternion): `*= -1` on x, y, z.
    pub fn conjugate(&mut self) -> &mut Self {
        self.x *= -1.0;
        self.y *= -1.0;
        self.z *= -1.0;
        self
    }

    pub fn invert(&mut self) -> &mut Self {
        self.conjugate()
    }

    /// The inverse rotation.
    #[must_use]
    pub fn inverted(self) -> Self {
        let mut q = self;
        q.conjugate();
        q
    }

    #[must_use]
    pub fn dot(self, v: Self) -> f64 {
        self.x * v.x + self.y * v.y + self.z * v.z + self.w * v.w
    }

    #[must_use]
    pub fn length_sq(self) -> f64 {
        self.x * self.x + self.y * self.y + self.z * self.z + self.w * self.w
    }

    #[must_use]
    pub fn length(self) -> f64 {
        (self.x * self.x + self.y * self.y + self.z * self.z + self.w * self.w).sqrt()
    }

    /// `normalize`: the identity for a zero quaternion, else times 1 / length.
    pub fn normalize(&mut self) -> &mut Self {
        let l = self.length();
        if l == 0.0 {
            *self = Self::IDENTITY;
        } else {
            let l = 1.0 / l;
            self.x *= l;
            self.y *= l;
            self.z *= l;
            self.w *= l;
        }
        self
    }

    /// `multiply`: this × q.
    pub fn multiply(&mut self, q: Self) -> &mut Self {
        let a = *self;
        self.multiply_quaternions(a, q)
    }

    /// `premultiply`: q × this.
    pub fn premultiply(&mut self, q: Self) -> &mut Self {
        let b = *self;
        self.multiply_quaternions(q, b)
    }

    pub fn multiply_quaternions(&mut self, a: Self, b: Self) -> &mut Self {
        let (qax, qay, qaz, qaw) = (a.x, a.y, a.z, a.w);
        let (qbx, qby, qbz, qbw) = (b.x, b.y, b.z, b.w);
        self.x = qax * qbw + qaw * qbx + qay * qbz - qaz * qby;
        self.y = qay * qbw + qaw * qby + qaz * qbx - qax * qbz;
        self.z = qaz * qbw + qaw * qbz + qax * qby - qay * qbx;
        self.w = qaw * qbw - qax * qbx - qay * qby - qaz * qbz;
        self
    }

    /// The body axes, as `makeRotationFromQuaternion` then `setFromMatrixColumn`
    /// 0, 1 and 2 give them (`Matrix4.compose` at unit scale).
    #[must_use]
    pub fn basis(self) -> [Vec3; 3] {
        let (x, y, z, w) = (self.x, self.y, self.z, self.w);
        let (x2, y2, z2) = (x + x, y + y, z + z);
        let (xx, xy, xz) = (x * x2, x * y2, x * z2);
        let (yy, yz, zz) = (y * y2, y * z2, z * z2);
        let (wx, wy, wz) = (w * x2, w * y2, w * z2);
        [
            Vec3::new(1.0 - (yy + zz), xy + wz, xz - wy),
            Vec3::new(xy - wz, 1.0 - (xx + zz), yz + wx),
            Vec3::new(xz + wy, yz - wx, 1.0 - (xx + yy)),
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn yaw_turns_forward_about_up() {
        let mut q = Quat::IDENTITY;
        q.set_from_euler(0.0, core::f64::consts::FRAC_PI_2, 0.0, EulerOrder::Yxz);
        let v = Vec3::new(0.0, 0.0, 1.0).rotated(q);
        assert!((v.x - 1.0).abs() < 1e-15 && v.z.abs() < 1e-15);
        let [ex, ey, ez] = q.basis();
        assert!((ex.z + 1.0).abs() < 1e-15 && (ey.y - 1.0).abs() < 1e-15 && (ez.x - 1.0).abs() < 1e-15);
    }

    #[test]
    fn normalize_of_zero_is_zero() {
        let mut v = Vec3::ZERO;
        v.normalize();
        assert_eq!(v, Vec3::ZERO);
        let mut q = Quat::new(0.0, 0.0, 0.0, 0.0);
        q.normalize();
        assert_eq!(q, Quat::IDENTITY);
    }
}
