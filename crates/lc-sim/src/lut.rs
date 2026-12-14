//! Piecewise-linear lookup table: a port of `src/lib/sim/lut.ts` (`Lut`).
//!
//! The points are sorted by x (stably: points of equal x keep their order,
//! and −0 equals +0, as the TS comparator `a[0] - b[0]` has it), the slopes are
//! computed once, and [`Lut::evaluate`] holds the first y at or below the
//! first x, the last y at or above the last x, and interpolates between,
//! finding the segment by binary search. Every answer is the TS's to the bit,
//! including NaN and the infinities (see `tests/lut_ts.rs`).
//!
//! One difference: a point whose x is NaN is refused ([`LutError::NanX`]).
//! The TS sorts such a table in an engine-defined order; no table of any car
//! has one.

use alloc::vec::Vec;
use core::cmp::Ordering;
use core::fmt;

/// Points of a table, `[x, y]`, in any order (the TS `LutPoints`).
pub type LutPoints = Vec<[f64; 2]>;

/// Why a table could not be built.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LutError {
    /// No points (the TS throws "Lut requires at least one point").
    Empty,
    /// The x of point `index` is NaN.
    NanX {
        /// Index of the point in the input.
        index: usize,
    },
}

impl fmt::Display for LutError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => f.write_str("Lut requires at least one point"),
            Self::NanX { index } => write!(f, "Lut point {index} has a NaN x"),
        }
    }
}

impl core::error::Error for LutError {}

/// A piecewise-linear table of y against x.
#[derive(Debug, Clone, PartialEq)]
pub struct Lut {
    xs: Vec<f64>,
    ys: Vec<f64>,
    /// `max(1, n - 1)` slopes; a segment of zero width has slope 0.
    slopes: Vec<f64>,
}

impl Lut {
    /// Builds the table from `points` in any order.
    ///
    /// # Errors
    /// [`LutError::Empty`] for no points, [`LutError::NanX`] for a NaN x.
    pub fn new(points: &[[f64; 2]]) -> Result<Self, LutError> {
        if points.is_empty() {
            return Err(LutError::Empty);
        }
        if let Some(index) = points.iter().position(|p| p[0].is_nan()) {
            return Err(LutError::NanX { index });
        }
        let mut sorted = points.to_vec();
        // Stable, and −0 == +0 and ∞ == ∞ (NaN x refused above): the order the TS comparator gives
        sorted.sort_by(|a, b| a[0].partial_cmp(&b[0]).unwrap_or(Ordering::Equal));
        let n = sorted.len();
        let xs: Vec<f64> = sorted.iter().map(|p| p[0]).collect();
        let ys: Vec<f64> = sorted.iter().map(|p| p[1]).collect();
        let mut slopes = alloc::vec![0.0; n.saturating_sub(1).max(1)];
        for i in 0..n - 1 {
            let dx = xs[i + 1] - xs[i];
            // `dx !== 0`: NaN (∞ − ∞) counts as non-zero, as in the TS
            slopes[i] = if dx == 0.0 { 0.0 } else { (ys[i + 1] - ys[i]) / dx };
        }
        Ok(Self { xs, ys, slopes })
    }

    /// The smallest x.
    #[must_use]
    pub fn min_x(&self) -> f64 {
        self.xs[0]
    }

    /// The largest x.
    #[must_use]
    pub fn max_x(&self) -> f64 {
        self.xs[self.xs.len() - 1]
    }

    /// The largest y as the TS folds it with `Math.max` from −∞: NaN if any y is NaN, +0 over −0.
    #[must_use]
    pub fn max_y(&self) -> f64 {
        self.ys.iter().fold(f64::NEG_INFINITY, |m, &y| js_max(m, y))
    }

    /// Number of points.
    #[must_use]
    pub fn len(&self) -> usize {
        self.xs.len()
    }

    /// Never true: a table has at least one point.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.xs.is_empty()
    }

    /// The x values, sorted.
    #[must_use]
    pub fn xs(&self) -> &[f64] {
        &self.xs
    }

    /// The y values, in the order of [`Lut::xs`].
    #[must_use]
    pub fn ys(&self) -> &[f64] {
        &self.ys
    }

    /// y at `x`: held at the ends, linear between.
    #[must_use]
    pub fn evaluate(&self, x: f64) -> f64 {
        let xs = &self.xs;
        let ys = &self.ys;
        let n = xs.len();
        if n == 1 || x <= xs[0] {
            return ys[0];
        }
        if x >= xs[n - 1] {
            return ys[n - 1];
        }
        let mut lo = 0;
        let mut hi = n - 1;
        while hi - lo > 1 {
            let mid = (lo + hi) >> 1;
            if xs[mid] <= x {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        ys[lo] + (x - xs[lo]) * self.slopes[lo]
    }
}

/// `Math.max(a, b)`: NaN if either is, +0 over −0.
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a == b {
        if a.is_sign_negative() { b } else { a }
    } else if a > b {
        a
    } else {
        b
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_and_nan_x_refused() {
        assert_eq!(Lut::new(&[]), Err(LutError::Empty));
        assert_eq!(Lut::new(&[[0.0, 1.0], [f64::NAN, 2.0]]), Err(LutError::NanX { index: 1 }));
    }

    #[test]
    fn js_max_signed_zero_and_nan() {
        assert!(js_max(-0.0, 0.0).is_sign_positive());
        assert!(js_max(0.0, -0.0).is_sign_positive());
        assert!(js_max(f64::NEG_INFINITY, -0.0).is_sign_negative());
        assert!(js_max(f64::NAN, 1.0).is_nan() && js_max(1.0, f64::NAN).is_nan());
    }
}
