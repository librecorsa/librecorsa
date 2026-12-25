//! Deterministic `f64` math: correctly rounded to nearest (ties to even) via
//! `fushimi::cr`, so each result is the unique nearest `f64` to the exact value and
//! therefore identical on every target.
//!
//! [`powf_fast`] is the one exception: inside its guarded domain it is
//! `alice-det-math`'s `powf64`, bit-exact but not correctly rounded.

use fushimi::cr;

/// Sine.
#[inline]
#[must_use]
pub fn sin(x: f64) -> f64 {
    cr::sin_rn(x)
}

/// Cosine.
#[inline]
#[must_use]
pub fn cos(x: f64) -> f64 {
    cr::cos_rn(x)
}

/// `(sin x, cos x)`.
#[inline]
#[must_use]
pub fn sin_cos(x: f64) -> (f64, f64) {
    (cr::sin_rn(x), cr::cos_rn(x))
}

/// Tangent.
#[inline]
#[must_use]
pub fn tan(x: f64) -> f64 {
    cr::tan_rn(x)
}

/// Arcsine; NaN outside `[-1, 1]`.
#[inline]
#[must_use]
pub fn asin(x: f64) -> f64 {
    cr::asin_rn(x)
}

/// Arccosine; NaN outside `[-1, 1]`.
#[inline]
#[must_use]
pub fn acos(x: f64) -> f64 {
    cr::acos_rn(x)
}

/// Arctangent.
#[inline]
#[must_use]
pub fn atan(x: f64) -> f64 {
    cr::atan_rn(x)
}

/// Four-quadrant arctangent of `y / x`.
#[inline]
#[must_use]
pub fn atan2(y: f64, x: f64) -> f64 {
    cr::atan2_rn(y, x)
}

/// `e^x`.
#[inline]
#[must_use]
pub fn exp(x: f64) -> f64 {
    cr::exp_rn(x)
}

/// `2^x`.
#[inline]
#[must_use]
pub fn exp2(x: f64) -> f64 {
    cr::exp2_rn(x)
}

/// Natural logarithm.
#[inline]
#[must_use]
pub fn ln(x: f64) -> f64 {
    cr::ln_rn(x)
}

/// Base-2 logarithm.
#[inline]
#[must_use]
pub fn log2(x: f64) -> f64 {
    cr::log2_rn(x)
}

/// Base-10 logarithm.
#[inline]
#[must_use]
pub fn log10(x: f64) -> f64 {
    cr::log10_rn(x)
}

/// `x^y` over the whole domain (C99 rules for negative `x`).
#[inline]
#[must_use]
pub fn powf(x: f64, y: f64) -> f64 {
    cr::pow_rn(x, y)
}

/// `x^n`, correctly rounded (not repeated multiplication).
#[inline]
#[must_use]
pub fn powi(x: f64, n: i32) -> f64 {
    cr::powi_rn(x, n)
}

/// Hyperbolic sine.
#[inline]
#[must_use]
pub fn sinh(x: f64) -> f64 {
    cr::sinh_rn(x)
}

/// Hyperbolic cosine.
#[inline]
#[must_use]
pub fn cosh(x: f64) -> f64 {
    cr::cosh_rn(x)
}

/// Hyperbolic tangent.
#[inline]
#[must_use]
pub fn tanh(x: f64) -> f64 {
    cr::tanh_rn(x)
}

/// `sqrt(x^2 + y^2)` without intermediate overflow.
#[inline]
#[must_use]
pub fn hypot(x: f64, y: f64) -> f64 {
    cr::hypot_rn(x, y)
}

/// Cube root.
#[inline]
#[must_use]
pub fn cbrt(x: f64) -> f64 {
    cr::cbrt_rn(x)
}

/// Square root. IEEE 754 requires it correctly rounded, so it is exact everywhere.
#[inline]
#[must_use]
pub fn sqrt(x: f64) -> f64 {
    alice_det_math::sqrt64(x)
}

/// Lower bound of the `x` domain of [`powf_fast`].
pub const POWF_FAST_X_MIN: f64 = 1e-3;
/// Upper bound of the `x` domain of [`powf_fast`].
pub const POWF_FAST_X_MAX: f64 = 1e3;
/// Bound on `|y|` for [`powf_fast`].
pub const POWF_FAST_Y_ABS_MAX: f64 = 8.0;

/// Bit-exact `x^y` (within 16 ulp) from `alice-det-math`'s `powf64`, guarded to
/// `x ∈ [1e-3, 1e3]`, `|y| ≤ 8`.
///
/// Outside that domain `powf64` can return wrong values (not just less accurate
/// ones), so those inputs, NaN included, go to the correctly rounded [`powf`]
/// instead. Each input still maps to one fixed result on every target.
#[inline]
#[must_use]
pub fn powf_fast(x: f64, y: f64) -> f64 {
    let in_domain = (POWF_FAST_X_MIN..=POWF_FAST_X_MAX).contains(&x)
        && (-POWF_FAST_Y_ABS_MAX..=POWF_FAST_Y_ABS_MAX).contains(&y);
    if in_domain {
        alice_det_math::powf64(x, y)
    } else {
        powf(x, y)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_values() {
        assert_eq!(sin(0.0), 0.0);
        assert_eq!(cos(0.0), 1.0);
        assert_eq!(exp(0.0), 1.0);
        assert_eq!(ln(1.0), 0.0);
        assert_eq!(powf(2.0, 10.0), 1024.0);
        assert_eq!(powi(3.0, 4), 81.0);
        assert_eq!(cbrt(27.0), 3.0);
        assert_eq!(hypot(3.0, 4.0), 5.0);
        assert_eq!(atan2(0.0, -1.0), core::f64::consts::PI);
        assert_eq!(sqrt(2.0).to_bits(), core::f64::consts::SQRT_2.to_bits());
        // sin(1) correctly rounded = 0x3FEAED548F090CEE
        assert_eq!(sin(1.0).to_bits(), 0x3FEA_ED54_8F09_0CEE);
    }

    #[test]
    fn powf_fast_guards_domain() {
        assert!(powf_fast(f64::NAN, 1.0).is_nan());
        assert_eq!(powf_fast(0.0, 2.0), 0.0);
        assert_eq!(powf_fast(1e9, 1.0), 1e9);
        assert_eq!(powf_fast(2.0, 100.0), powf(2.0, 100.0));
        assert_eq!(powf_fast(1.0 - f64::EPSILON / 2.0, 1e15), powf(1.0 - f64::EPSILON / 2.0, 1e15));
        let rel = (powf_fast(2.0, 0.5) - core::f64::consts::SQRT_2).abs() / core::f64::consts::SQRT_2;
        assert!(rel < 1e-14);
    }
}
