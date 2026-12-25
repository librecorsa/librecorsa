//! Exact exponential relaxation for first-order lags such as tyre contact-patch
//! slip: `sigma_next = steady + (prev − steady) · exp(−v_reg · dt / sigma)`.
//! Unconditionally stable at any step, unlike explicit Euler.

use crate::det64;

/// `exp(−v_reg · dt / sigma)`.
///
/// `v_reg` is the regularised (non-negative) rolling speed; negative values are
/// treated as 0 (no relaxation). A non-positive or NaN `sigma` relaxes instantly
/// (factor 0).
#[inline]
#[must_use]
pub fn relaxation_factor(v_reg: f64, dt: f64, sigma: f64) -> f64 {
    if sigma.is_nan() || sigma <= 0.0 {
        return 0.0;
    }
    let v = if v_reg > 0.0 { v_reg } else { 0.0 };
    det64::exp(-v * dt / sigma)
}

/// One exact relaxation step of `prev` towards `steady`.
#[inline]
#[must_use]
pub fn relax_exp(prev: f64, steady: f64, v_reg: f64, dt: f64, sigma: f64) -> f64 {
    steady + (prev - steady) * relaxation_factor(v_reg, dt, sigma)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn composes_like_one_long_step() {
        // Four 2 kHz substeps match one 500 Hz step to rounding.
        let (v, sigma) = (40.0, 0.35);
        let mut s = 1.0;
        for _ in 0..4 {
            s = relax_exp(s, 0.25, v, 0.0005, sigma);
        }
        let once = relax_exp(1.0, 0.25, v, 0.002, sigma);
        assert!((s - once).abs() < 1e-15);
        assert_eq!(relaxation_factor(0.0, 0.002, sigma), 1.0);
        assert_eq!(relaxation_factor(10.0, 0.002, 0.0), 0.0);
        assert_eq!(relax_exp(3.0, 1.0, -5.0, 0.002, sigma), 3.0);
    }
}
