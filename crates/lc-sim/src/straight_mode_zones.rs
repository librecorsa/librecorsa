//! 2026 Straight Mode's lap stretches, ported from `straight-mode-zones.ts`:
//! the window tests, the merge of overlapping stretches and the stretch a
//! flap press is for. The circuit scan that finds the straights stays in TS.

use alloc::vec::Vec;

use crate::js;

/// A stretch of the lap as lap fractions; `start` > `end` when it runs over the line (`LapWindow`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LapWindow {
    pub start: f64,
    pub end: f64,
}

/// 1/m: a radius of 800 m.
pub const STRAIGHT_MAX_CURVATURE: f64 = 1.0 / 800.0;
/// m: three seconds at 300 km/h.
pub const STRAIGHT_MIN_M: f64 = 250.0;
pub const STRAIGHT_KINK_MAX_M: f64 = 100.0;
pub const STRAIGHT_KINK_MIN_RADIUS_M: f64 = 500.0;
/// m: how far before a stretch a 2026 car is told it is coming.
pub const STRAIGHT_NOTICE_M: f64 = 150.0;
/// m: a flap press this far before a stretch is kept.
pub const FLAP_PRESS_REACH_M: f64 = 250.0;
/// s: the longest a kept press waits.
pub const FLAP_PRESS_MAX_WAIT_S: f64 = 12.0;
/// m: Low Grip zones start this much later.
pub const LOW_GRIP_ZONE_DELAY_M: f64 = 50.0;

/// `inLapWindow`.
#[must_use]
pub fn in_lap_window(p: f64, start: f64, end: f64) -> bool {
    if start <= end { p >= start && p <= end } else { p >= start || p <= end }
}

fn wrap01(x: f64) -> f64 {
    ((x % 1.0) + 1.0) % 1.0
}

/// `inDelayedLapWindow`: lap fraction `p` on a stretch started `delay` (lap
/// fraction) later; on none shorter than that.
#[must_use]
pub fn in_delayed_lap_window(p: f64, start: f64, end: f64, delay: f64) -> bool {
    if delay <= 0.0 {
        in_lap_window(p, start, end)
    } else {
        wrap01(end - start) > delay && in_lap_window(p, wrap01(start + delay), end)
    }
}

/// `mergeLapWindows`: overlapping or touching stretches joined, in lap order
/// from the line (a stretch over the line last).
#[must_use]
pub fn merge_lap_windows(windows: &[LapWindow]) -> Vec<LapWindow> {
    let mut pieces: Vec<[f64; 2]> = Vec::new();
    for w in windows {
        let a = wrap01(w.start);
        let b = if w.end >= 1.0 { 1.0 } else { wrap01(w.end) };
        if a <= b {
            pieces.push([a, b]);
        } else {
            pieces.push([a, 1.0]);
            pieces.push([0.0, b]);
        }
    }
    // `(x, y) => x[0] - y[0]`: a stable sort on the start
    for k in 1..pieces.len() {
        let mut m = k;
        while m > 0 && pieces[m][0] - pieces[m - 1][0] < 0.0 {
            pieces.swap(m, m - 1);
            m -= 1;
        }
    }
    let mut merged: Vec<[f64; 2]> = Vec::new();
    for [a, b] in pieces {
        match merged.last_mut() {
            Some(last) if a <= last[1] + 1e-9 => last[1] = js::max(last[1], b),
            _ => merged.push([a, b]),
        }
    }
    if merged.len() > 1 && merged[0][0] <= 1e-9 && merged[merged.len() - 1][1] >= 1.0 - 1e-9 {
        let head = merged.remove(0);
        let n = merged.len();
        merged[n - 1] = [merged[n - 1][0], head[1]];
    }
    merged.into_iter().map(|[start, end]| LapWindow { start, end: if end >= 1.0 { 1.0 } else { end } }).collect()
}

/// `lapWindowFor`: the stretch a flap press at lap fraction `p` is for (the
/// one the car is on, else the nearest starting within `reach_m` ahead) and
/// how far ahead it starts (m).
#[must_use]
pub fn lap_window_for(p: f64, windows: &[LapWindow], lap_m: f64, reach_m: f64) -> Option<(LapWindow, f64)> {
    if !p.is_finite() {
        return None;
    }
    let mut best: Option<(LapWindow, f64)> = None;
    for w in windows {
        if in_lap_window(p, w.start, w.end) {
            return Some((*w, 0.0));
        }
        let ahead_m = wrap01(w.start - p) * lap_m;
        if ahead_m <= reach_m && best.is_none_or(|(_, b)| ahead_m < b) {
            best = Some((*w, ahead_m));
        }
    }
    best
}
