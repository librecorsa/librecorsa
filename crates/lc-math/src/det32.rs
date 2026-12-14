//! Deterministic `f32` math from `alice-det-math`: polynomial kernels built from
//! IEEE basic operations in a fixed order, so the bits match on every target.
//! Accuracy is 1-2 ulp (see the crate's table). `alice-det-math` has no `f32`
//! `sinh`/`cosh`; widen to `f64` and use [`crate::det64`] for those.
//!
//! With the `simd` feature, [`simd`] gives `wide::f32x8` versions that are
//! lane-for-lane bit-identical to these scalar functions.

#[cfg(feature = "simd")]
pub use alice_det_math::simd;

/// Sine (≤ 2 ulp for `|x| ≤ 8192`).
#[inline]
#[must_use]
pub fn sin(x: f32) -> f32 {
    alice_det_math::sin(x)
}

/// Cosine (≤ 2 ulp for `|x| ≤ 8192`).
#[inline]
#[must_use]
pub fn cos(x: f32) -> f32 {
    alice_det_math::cos(x)
}

/// `(sin x, cos x)` from one range reduction.
#[inline]
#[must_use]
pub fn sin_cos(x: f32) -> (f32, f32) {
    alice_det_math::sin_cos(x)
}

/// Tangent.
#[inline]
#[must_use]
pub fn tan(x: f32) -> f32 {
    alice_det_math::tan(x)
}

/// Arcsine.
#[inline]
#[must_use]
pub fn asin(x: f32) -> f32 {
    alice_det_math::asin(x)
}

/// Arccosine.
#[inline]
#[must_use]
pub fn acos(x: f32) -> f32 {
    alice_det_math::acos(x)
}

/// Arctangent.
#[inline]
#[must_use]
pub fn atan(x: f32) -> f32 {
    alice_det_math::atan(x)
}

/// Four-quadrant arctangent of `y / x`.
#[inline]
#[must_use]
pub fn atan2(y: f32, x: f32) -> f32 {
    alice_det_math::atan2(y, x)
}

/// `e^x`.
#[inline]
#[must_use]
pub fn exp(x: f32) -> f32 {
    alice_det_math::exp(x)
}

/// Natural logarithm.
#[inline]
#[must_use]
pub fn ln(x: f32) -> f32 {
    alice_det_math::ln(x)
}

/// Base-2 logarithm.
#[inline]
#[must_use]
pub fn log2(x: f32) -> f32 {
    alice_det_math::log2(x)
}

/// Base-10 logarithm.
#[inline]
#[must_use]
pub fn log10(x: f32) -> f32 {
    alice_det_math::log10(x)
}

/// Lower bound of the `x` domain of [`powf`].
pub const POWF_X_MIN: f32 = 1e-3;
/// Upper bound of the `x` domain of [`powf`].
pub const POWF_X_MAX: f32 = 1e3;
/// Bound on `|y|` for [`powf`].
pub const POWF_Y_ABS_MAX: f32 = 8.0;

/// `x^y` (≤ 1 ulp) with `x` clamped to `[1e-3, 1e3]` and `y` to `[-8, 8]`, the
/// domain over which `alice-det-math` measures its accuracy. NaN inputs give NaN.
#[inline]
#[must_use]
pub fn powf(x: f32, y: f32) -> f32 {
    if x.is_nan() || y.is_nan() {
        return f32::NAN;
    }
    let xc = x.clamp(POWF_X_MIN, POWF_X_MAX);
    let yc = y.clamp(-POWF_Y_ABS_MAX, POWF_Y_ABS_MAX);
    alice_det_math::powf(xc, yc)
}

/// `x^n` by repeated squaring in a fixed order.
#[inline]
#[must_use]
pub fn powi(x: f32, n: i32) -> f32 {
    alice_det_math::powi(x, n)
}

/// Hyperbolic tangent.
#[inline]
#[must_use]
pub fn tanh(x: f32) -> f32 {
    alice_det_math::tanh(x)
}

/// Cube root.
#[inline]
#[must_use]
pub fn cbrt(x: f32) -> f32 {
    alice_det_math::cbrt(x)
}

/// `sqrt(x^2 + y^2)`.
#[inline]
#[must_use]
pub fn hypot(x: f32, y: f32) -> f32 {
    alice_det_math::hypot(x, y)
}

/// Square root (exact, IEEE 754).
#[inline]
#[must_use]
pub fn sqrt(x: f32) -> f32 {
    alice_det_math::sqrt(x)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pinned_bits() {
        // Pins documented by alice-det-math itself.
        let (s, c) = sin_cos(1.0);
        assert_eq!(s.to_bits(), 0x3f57_6aa5);
        assert_eq!(c.to_bits(), 0x3f0a_5140);
        assert_eq!(exp(1.0).to_bits(), 0x402d_f854);
        assert_eq!(cbrt(8.0), 2.0);
    }

    #[test]
    fn powf_guard() {
        assert!(powf(f32::NAN, 1.0).is_nan());
        assert_eq!(powf(0.0, 2.0), powf(1e-3, 2.0));
        assert_eq!(powf(2.0, 20.0), powf(2.0, 8.0));
        assert_eq!(powf(2.0, 3.0), 8.0);
    }
}
