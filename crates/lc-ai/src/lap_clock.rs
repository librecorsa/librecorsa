//! A car's lap times from its place on the AI track: the line is lap fraction 0, crossed going forward. The first
//! crossing starts the clock (an out lap or a grid behind the line is not a lap); each one after it completes a lap.
//! The crossing's moment is interpolated within the fixed step. A jump over 5 % of a lap (a tow, a flashback, a
//! recovery) is not a crossing. Read by the HUD only: nothing here feeds the physics.

use crate::energy_rules::{crossed_forward, forward_step};

/// One car's lap clock.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LapClock {
    /// Lap fraction at the last observation (NaN: none yet).
    prev_progress: f64,
    /// Sim time of the last crossing (s); NaN until the first.
    lap_started_s: f64,
    /// Laps completed since the first crossing.
    pub laps: u32,
    /// The last completed lap and the best (s); 0 until the first.
    pub last_s: f64,
    pub best_s: f64,
}

impl Default for LapClock {
    fn default() -> Self {
        Self { prev_progress: f64::NAN, lap_started_s: f64::NAN, laps: 0, last_s: 0.0, best_s: 0.0 }
    }
}

impl LapClock {
    /// The car at lap fraction `p` at sim time `now_s`, `dt` after the last observation.
    pub fn observe(&mut self, p: f64, now_s: f64, dt: f64) {
        let prev = self.prev_progress;
        self.prev_progress = p;
        if !crossed_forward(prev, p, 0.0) {
            return;
        }
        // The crossing's moment within the step: the share of the step's forward travel that reaches the line
        let ahead = (1.0 - prev).rem_euclid(1.0);
        let at_s = (now_s - dt) + dt * ahead / forward_step(prev, p);
        if self.lap_started_s.is_finite() {
            let lap = at_s - self.lap_started_s;
            self.laps += 1;
            self.last_s = lap;
            self.best_s = if self.best_s > 0.0 && self.best_s <= lap { self.best_s } else { lap };
        }
        self.lap_started_s = at_s;
    }

    /// The car was put somewhere else: the next observation crosses nothing. The lap in progress keeps its time.
    pub fn forget_place(&mut self) {
        self.prev_progress = f64::NAN;
    }

    /// The lap in progress (s); 0 before the first crossing.
    #[must_use]
    pub fn current_s(&self, now_s: f64) -> f64 {
        if self.lap_started_s.is_finite() { now_s - self.lap_started_s } else { 0.0 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn laps_time_from_the_first_crossing_interpolated_in_the_step() {
        let mut c = LapClock::default();
        let dt = 0.5;
        // 1 % of a lap per step, starting short of the line
        let mut t = 0.0;
        let mut p: f64 = 0.955;
        for _ in 0..250 {
            c.observe(p, t, dt);
            t += dt;
            p = (p + 0.01).rem_euclid(1.0);
        }
        // Crossings at 4.5 / 0.01 * 0.5 s = 2.25 s, then every 50 s
        assert_eq!(c.laps, 2);
        assert!((c.last_s - 50.0).abs() < 1e-9 && (c.best_s - 50.0).abs() < 1e-9, "{c:?}");
        assert!((c.current_s(t - dt) - (t - dt - 102.25)).abs() < 1e-9);
    }

    #[test]
    fn a_jump_over_the_line_is_not_a_lap() {
        let mut c = LapClock::default();
        c.observe(0.5, 0.0, 0.002);
        c.observe(0.98, 1.0, 0.002);
        c.observe(0.02, 1.002, 0.002);
        assert_eq!((c.laps, c.current_s(2.0) > 0.0), (0, true));
        c.forget_place();
        c.observe(0.99, 3.0, 0.002);
        c.observe(0.10, 3.002, 0.002);
        assert_eq!(c.laps, 0, "a 11 % jump");
        assert_eq!((c.last_s, c.best_s), (0.0, 0.0));
    }
}
