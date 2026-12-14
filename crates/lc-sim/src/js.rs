//! JavaScript's `Math` semantics where they differ from `f64`'s, for the ports
//! of the TS modules: `Math.max` / `Math.min` answer NaN if either side is NaN
//! and order `-0 < +0`; `f64::max` / `f64::min` drop a NaN instead.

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

/// `Number.isFinite(x)`.
#[inline]
#[must_use]
pub fn finite_or(x: f64, fallback: f64) -> f64 {
    if x.is_finite() { x } else { fallback }
}

/// `Math.pow(x, y)`: `lc_math::det64::powf`, but NaN for a NaN exponent and
/// for a base of ±1 to an infinite power, where IEEE `pow` gives 1.
#[inline]
#[must_use]
pub fn pow(x: f64, y: f64) -> f64 {
    if y.is_nan() || (y.is_infinite() && x.abs() == 1.0) { f64::NAN } else { lc_math::det64::powf(x, y) }
}

/// `Math.round(x)`: the nearest integer, halves upward; `-0` for
/// `-0.5 <= x <= -0`. `x - floor(x)` is exact, so no double rounding.
#[inline]
#[must_use]
pub fn round(x: f64) -> f64 {
    if !x.is_finite() || x == 0.0 {
        return x;
    }
    let r = x.floor();
    let out = if x - r >= 0.5 { r + 1.0 } else { r };
    if out == 0.0 && x < 0.0 { -0.0 } else { out }
}

/// `Math.sign(x)`: -1, -0, +0, 1 or NaN.
#[inline]
#[must_use]
pub fn sign(x: f64) -> f64 {
    if x > 0.0 {
        1.0
    } else if x < 0.0 {
        -1.0
    } else {
        x
    }
}

/// V8's `Math.hypot(x, y)`: the larger magnitude times the square root of
/// the Kahan-summed squares of both over it (`src/builtins/math.tq`). Only
/// IEEE operations, so the same bits on every target; ∞ beats NaN.
#[must_use]
pub fn hypot(x: f64, y: f64) -> f64 {
    hypot_of(&[x, y])
}

/// V8's `Math.hypot(x, y, z)`, as [`hypot`].
#[must_use]
pub fn hypot3(x: f64, y: f64, z: f64) -> f64 {
    hypot_of(&[x, y, z])
}

/// V8's `Math.hypot` over `vs`, in their order.
fn hypot_of(vs: &[f64]) -> f64 {
    let mut m = 0.0;
    let mut nan = false;
    for &v in vs {
        if v.is_nan() {
            nan = true;
        } else if v.abs() > m {
            m = v.abs();
        }
    }
    if m == f64::INFINITY {
        return f64::INFINITY;
    }
    if nan {
        return f64::NAN;
    }
    if m == 0.0 {
        return 0.0;
    }
    let (mut sum, mut comp) = (0.0_f64, 0.0_f64);
    for &v in vs {
        let n = v.abs() / m;
        let summand = n * n - comp;
        let pre = sum + summand;
        comp = (pre - sum) - summand;
        sum = pre;
    }
    sum.sqrt() * m
}
