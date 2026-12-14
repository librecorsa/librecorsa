//! Float helpers with JavaScript `Math` semantics, for line-by-line ports of the
//! TypeScript sim. `core` has no `floor`, and `f64::max`/`min` drop a NaN where
//! `Math.max`/`Math.min` return it, so the ports call these instead.

/// `Math.floor`: exact for every finite input, `-0.0` and NaN pass through.
#[must_use]
#[allow(clippy::neg_cmp_op_on_partial_ord)]
pub fn floor(x: f64) -> f64 {
    // |x| >= 2^52 is already an integer (and NaN / ±inf fail the test).
    if !(x.abs() < 4_503_599_627_370_496.0) {
        return x;
    }
    #[allow(clippy::cast_possible_truncation)]
    let t = x as i64 as f64;
    if t > x {
        t - 1.0
    } else if t == 0.0 {
        // keeps -0.0 (and gives +0.0 for 0 < x < 1)
        x * 0.0
    } else {
        t
    }
}

/// `Math.max(a, b)`: NaN if either is NaN, `+0` over `-0`.
#[must_use]
pub fn max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if a > b {
        a
    } else if b > a {
        b
    } else if a.is_sign_positive() {
        a
    } else {
        b
    }
}

/// `Math.min(a, b)`: NaN if either is NaN, `-0` over `+0`.
#[must_use]
pub fn min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if a < b {
        a
    } else if b < a {
        b
    } else if a.is_sign_negative() {
        a
    } else {
        b
    }
}

/// `x < lo ? lo : x > hi ? hi : x` (NaN passes through).
#[must_use]
pub fn clamp(x: f64, lo: f64, hi: f64) -> f64 {
    if x < lo {
        lo
    } else if x > hi {
        hi
    } else {
        x
    }
}

/// `Math.min(hi, Math.max(lo, x))`, as the TS writes it (NaN in gives NaN out).
#[must_use]
pub fn min_max(x: f64, lo: f64, hi: f64) -> f64 {
    min(hi, max(lo, x))
}

/// `Math.hypot(a, b, c)` as V8 computes it (`MathHypot` in `math.tq`): +∞ if
/// any is infinite, else NaN if any is NaN, else each scaled by the largest and
/// the squares Kahan-summed, `sqrt(sum) * max`. `sqrt` is correctly rounded
/// (IEEE 754), so the result is V8's to the bit.
#[must_use]
pub fn hypot3(a: f64, b: f64, c: f64) -> f64 {
    let vals = [a.abs(), b.abs(), c.abs()];
    let mut nan = false;
    let mut top = 0.0;
    for &v in &vals {
        if v.is_nan() {
            nan = true;
        } else if v > top {
            top = v;
        }
    }
    if top == f64::INFINITY {
        return f64::INFINITY;
    }
    if nan {
        return f64::NAN;
    }
    if top == 0.0 {
        return 0.0;
    }
    let mut sum = 0.0;
    let mut compensation = 0.0;
    for &v in &vals {
        let n = v / top;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    lc_math::det64::sqrt(sum) * top
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn floor_matches_math_floor() {
        let cases = [
            (0.0, 0.0),
            (-0.0, -0.0),
            (0.5, 0.0),
            (-0.5, -1.0),
            (1.0, 1.0),
            (-1.0, -1.0),
            (2.999_999, 2.0),
            (-2.000_001, -3.0),
            (1e300, 1e300),
            (-4_503_599_627_370_495.5, -4_503_599_627_370_496.0),
        ];
        for (x, want) in cases {
            let got = floor(x);
            assert_eq!(got.to_bits(), f64::to_bits(want), "floor({x})");
        }
        assert!(floor(f64::NAN).is_nan());
        assert_eq!(floor(f64::NEG_INFINITY), f64::NEG_INFINITY);
    }

    #[test]
    fn max_min_follow_js() {
        assert!(max(1.0, f64::NAN).is_nan());
        assert!(min(f64::NAN, 1.0).is_nan());
        assert!(max(-0.0, 0.0).is_sign_positive());
        assert!(min(0.0, -0.0).is_sign_negative());
        assert_eq!(min_max(2.0, 0.0, 1.0), 1.0);
        assert!(min_max(f64::NAN, 0.0, 1.0).is_nan());
        assert!(clamp(f64::NAN, 0.0, 1.0).is_nan());
    }

    #[test]
    fn hypot3_follows_v8() {
        assert_eq!(hypot3(3.0, 4.0, 12.0), 13.0);
        assert_eq!(hypot3(0.0, -0.0, 0.0).to_bits(), 0.0f64.to_bits());
        assert_eq!(hypot3(f64::NAN, f64::NEG_INFINITY, 1.0), f64::INFINITY);
        assert!(hypot3(f64::NAN, 1.0, 1.0).is_nan());
        assert_eq!(hypot3(1e300, 1e300, 0.0), 1e300 * lc_math::det64::sqrt(2.0));
    }
}
