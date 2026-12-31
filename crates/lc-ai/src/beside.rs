//! The speeds a car can carry beside its line.
//!
//! A car held off its line (to pass, to defend, to leave room for one alongside) drives another path: through a bend a
//! tighter one than the line's, which uses the road's whole width, and one it has to brake earlier for. The line's own
//! speeds are too much there. In V4 races the cars that hit another on the first lap were nearly all a metre or more off
//! their line and braking, up to 14 km/h quicker than the car ahead of them.
//!
//! So each plan has the paths beside its line planned too, a step apart out to as far as a car is ever held, each kept
//! on the road, on the plan's own limits. What is kept of them is their share of the line's speed at each place on the
//! lap, so a plan made again (for the water, a set of tyres) and a driver's pace take it as they take the line's.

use crate::js;
use crate::planner::{DrivePlan, open_speeds, path_geometry};
use crate::spline::{AiTrack, sample_grid};

/// The paths planned lie this far apart (m), [`PATHS`] of them on each side of the line. This model's own.
const STEP_M: f64 = 1.5;
const PATHS: usize = 4;
/// Where the road's edge takes a path back to the line it does so over about this many metres, as a car does it.
const EASE_M: f64 = 10.0;

/// The share of the line's speed a car can carry on each path beside it, per AI grid point.
#[derive(Clone, Debug, PartialEq)]
pub struct BesideSpeeds {
    ds: f64,
    /// From the line out, by side: left, then right.
    share: [Vec<Vec<f64>>; 2],
}

impl BesideSpeeds {
    /// The paths beside `plan`'s line on `t`; `road(s)` is the least and the most lateral (m, + right) a car may aim for.
    #[must_use]
    #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub fn new(t: &AiTrack, plan: &DrivePlan, road: impl Fn(f64) -> (f64, f64)) -> Self {
        let edges: Vec<(f64, f64)> = (0..t.n)
            .map(|i| {
                let (lo, hi) = road(i as f64 * t.ds);
                (js::min(plan.n[i], lo) - plan.n[i], js::max(plan.n[i], hi) - plan.n[i])
            })
            .collect();
        let ease = js::max(1.0, js::round(0.5 * EASE_M / t.ds)) as usize;
        let side = |to: f64| -> Vec<Vec<f64>> {
            (1..=PATHS)
                .map(|k| {
                    let out = to * STEP_M * k as f64;
                    let off: Vec<f64> = edges.iter().map(|&(lo, hi)| js::clamp(out, lo, hi)).collect();
                    let off = eased(&eased(&off, ease), ease);
                    let path: Vec<f64> = off.iter().zip(&plan.n).map(|(o, n)| n + o).collect();
                    let v = open_speeds(t, &plan.limits, &path_geometry(t, &path));
                    v.iter().zip(&plan.v_open).map(|(beside, line)| js::min(1.0, beside / js::max(1.0, *line))).collect()
                })
                .collect()
        };
        Self { ds: t.ds, share: [side(-1.0), side(1.0)] }
    }

    /// The share of the line's speed to carry at `s`, held `off_m` from the line (m, + right).
    #[must_use]
    #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub fn at(&self, s: f64, off_m: f64) -> f64 {
        if off_m == 0.0 {
            return 1.0;
        }
        let paths = &self.share[usize::from(off_m > 0.0)];
        let out = js::min(off_m.abs() / STEP_M, PATHS as f64);
        let k = js::min(out.floor(), (PATHS - 1) as f64);
        let near = if k == 0.0 { 1.0 } else { sample_grid(&paths[k as usize - 1], s, self.ds) };
        near + (sample_grid(&paths[k as usize], s, self.ds) - near) * (out - k)
    }
}

/// `x`, round the lap, each value the mean of those up to `reach` places either side.
fn eased(x: &[f64], reach: usize) -> Vec<f64> {
    let n = x.len();
    #[allow(clippy::cast_precision_loss)]
    let count = (2 * reach + 1) as f64;
    (0..n).map(|i| (0..=2 * reach).map(|j| x[(i + n - reach % n + j) % n]).sum::<f64>() / count).collect()
}

#[cfg(test)]
#[allow(clippy::cast_precision_loss)]
mod tests {
    use core::f64::consts::PI;

    use lc_math::det64;

    use super::*;
    use crate::planner::{CarLimits, GGV_AMG_GT3};
    use crate::spline::CenterlineSample;

    const R: f64 = 60.0;
    const STRAIGHT: f64 = 400.0;

    /// Two 400 m straights and two half circles of 60 m radius, 14 m wide, a plan on a line out-in-out through them, and
    /// the side the bends turn to (+1 right).
    fn stadium() -> (AiTrack, DrivePlan, f64) {
        let half = PI * R;
        let len = 2.0 * (STRAIGHT + half);
        let samples: Vec<CenterlineSample> = (0..1000)
            .map(|i| {
                let s = len * f64::from(i) / 1000.0;
                let (x, z) = if s < STRAIGHT {
                    (0.0, s)
                } else if s < STRAIGHT + half {
                    let a = (s - STRAIGHT) / R;
                    (R - R * det64::cos(a), STRAIGHT + R * det64::sin(a))
                } else if s < 2.0 * STRAIGHT + half {
                    (2.0 * R, STRAIGHT - (s - STRAIGHT - half))
                } else {
                    let a = (s - 2.0 * STRAIGHT - half) / R;
                    (R + R * det64::cos(a), -R * det64::sin(a))
                };
                CenterlineSample { x, y: 0.0, z, width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
            })
            .collect();
        let t = AiTrack::from_centerline(&samples, len).unwrap();
        let into = if t.kappa[((STRAIGHT + 0.5 * half) / t.ds) as usize] > 0.0 { 1.0 } else { -1.0 };
        // From the outside edge in the straight's last 100 m to the inside one at the middle of the bend, and out again
        let line: Vec<f64> = (0..t.n)
            .map(|i| {
                let d = (i as f64 * t.ds) % (STRAIGHT + half);
                let from_apex = js::min((d - STRAIGHT - 0.5 * half).abs(), d + 0.5 * half);
                into * 5.0 * det64::cos(PI * js::min(1.0, from_apex / (100.0 + 0.5 * half)))
            })
            .collect();
        let plan = DrivePlan::new(&t, &line, CarLimits::new(&GGV_AMG_GT3, 0.97));
        (t, plan, into)
    }

    #[test]
    fn a_car_inside_its_line_brakes_earlier_and_turns_slower() {
        let (t, plan, into) = stadium();
        let beside = BesideSpeeds::new(&t, &plan, |_| (-5.9, 5.9));
        let apex = STRAIGHT + 0.5 * PI * R;
        let speed = |s: f64, off: f64| sample_grid(&plan.v_open, s, t.ds) * beside.at(s, off);
        // Braking for the bend, still 60 m from it, a car 3 m inside its line is slower than on it, and turning in more so
        let less = |s: f64| speed(s, 0.0) - speed(s, 3.0 * into);
        assert!(less(STRAIGHT - 60.0) > 0.5 && less(STRAIGHT - 10.0) > less(STRAIGHT - 60.0), "{} {}", less(STRAIGHT - 60.0), less(STRAIGHT - 10.0));
        // Held in along the whole bend it is slower everywhere the line is out wide; past the last path as on it
        let turn_in = STRAIGHT + 30.0;
        assert!(speed(turn_in, 4.5 * into) < speed(turn_in, 0.0) - 1.0, "{} {}", speed(turn_in, 4.5 * into), speed(turn_in, 0.0));
        assert_eq!(beside.at(turn_in, 9.0 * into).to_bits(), beside.at(turn_in, 6.0 * into).to_bits());
        // Where nothing is near it is as quick, and never quicker than its line
        assert!(beside.at(60.0 + 0.5 * PI * R, 3.0 * into) > 0.98, "{}", beside.at(60.0 + 0.5 * PI * R, 3.0 * into));
        assert!(beside.share.iter().flatten().flatten().all(|&x| x > 0.4 && x <= 1.0));
        assert!(beside.at(apex, -3.0 * into) <= 1.0);
    }

    #[test]
    fn it_is_the_line_itself_with_no_offset_and_steady_between_two_paths() {
        let (t, plan, into) = stadium();
        let beside = BesideSpeeds::new(&t, &plan, |_| (-5.9, 5.9));
        for s in [0.0, 333.3, STRAIGHT, 500.0, 911.0] {
            assert_eq!(beside.at(s, 0.0).to_bits(), 1.0f64.to_bits());
            let (a, b) = (beside.at(s, 1.5 * into), beside.at(s, 3.0 * into));
            assert!((beside.at(s, 2.25 * into) - 0.5 * (a + b)).abs() < 1e-12, "{s}");
            assert!((beside.at(s, 0.75 * into) - 0.5 * (1.0 + a)).abs() < 1e-12, "{s}");
        }
        // No room beside the line: the line's own speeds
        let none = BesideSpeeds::new(&t, &plan, |_| (0.0, 0.0));
        assert!(none.at(STRAIGHT, 0.0) == 1.0);
    }
}
