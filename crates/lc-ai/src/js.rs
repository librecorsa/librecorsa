//! JavaScript's `Math` where it differs from `f64`'s, for the ports of the TS
//! modules: `Math.max` / `Math.min` answer NaN if either side is NaN and order
//! `-0 < +0`; `Math.hypot` is V8's (scaled, compensated sum).

/// `Math.max(a, b)`.
#[inline]
#[must_use]
pub fn max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else if b > a {
        b
    } else if a.is_sign_positive() {
        a
    } else {
        b
    }
}

/// `Math.min(a, b)`.
#[inline]
#[must_use]
pub fn min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else if b < a {
        b
    } else if a.is_sign_negative() {
        a
    } else {
        b
    }
}

/// `clamp(v, lo, hi)` as the TS writes it: `Math.min(hi, Math.max(lo, v))`.
#[inline]
#[must_use]
pub fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    min(hi, max(lo, v))
}

/// V8's `Math.hypot(x, y)`: the larger magnitude times the square root of the
/// Kahan-compensated sum of the squared ratios, in argument order; ∞ beats NaN.
#[must_use]
pub fn hypot(x: f64, y: f64) -> f64 {
    let (ax, ay) = (x.abs(), y.abs());
    if ax == f64::INFINITY || ay == f64::INFINITY {
        return f64::INFINITY;
    }
    if x.is_nan() || y.is_nan() {
        return f64::NAN;
    }
    let m = if ay > ax { ay } else { ax };
    if m == 0.0 {
        return 0.0;
    }
    let (mut sum, mut comp) = (0.0_f64, 0.0_f64);
    for v in [ax, ay] {
        let n = v / m;
        let summand = n * n - comp;
        let pre = sum + summand;
        comp = (pre - sum) - summand;
        sum = pre;
    }
    sum.sqrt() * m
}

/// `Math.pow(x, y)`: `lc_math::det64::powf`, NaN for a NaN exponent and for a
/// base of ±1 to an infinite power (where IEEE `pow` gives 1).
#[inline]
#[must_use]
pub fn pow(x: f64, y: f64) -> f64 {
    if y.is_nan() || (y.is_infinite() && x.abs() == 1.0) { f64::NAN } else { lc_math::det64::powf(x, y) }
}

/// `Math.round`.
#[must_use]
pub fn round(x: f64) -> f64 {
    if !x.is_finite() || x == 0.0 {
        return x;
    }
    let r = x.floor();
    let out = if x - r >= 0.5 { r + 1.0 } else { r };
    if out == 0.0 && x < 0.0 { -0.0 } else { out }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_semantics() {
        assert!(max(1.0, f64::NAN).is_nan());
        assert!(min(f64::NAN, 1.0).is_nan());
        assert!(max(-0.0, 0.0).is_sign_positive());
        assert!(min(0.0, -0.0).is_sign_negative());
        assert_eq!(hypot(3.0, 4.0), 5.0);
        assert_eq!(hypot(f64::NAN, f64::INFINITY), f64::INFINITY);
        assert!(hypot(f64::NAN, 1.0).is_nan());
        assert_eq!(hypot(0.0, -0.0), 0.0);
        assert!(pow(1.0, f64::INFINITY).is_nan());
        assert_eq!(clamp(5.0, 0.0, 1.0), 1.0);
    }
}
