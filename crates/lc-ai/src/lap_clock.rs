//! A car's lap times from its place on the AI track: the line is lap fraction 0, crossed going forward.
//!
//! In solo practice/qualifying (default), the first crossing starts the clock (an out lap is not a lap); each one
//! after it completes a lap. In a race ([`LapClock::start_race_lap`]), lap 1 times from the shared race start signal
//! for both behind-the-line grids (`progress > 0.5`: the initial launch crossing of `s = 0` clears the grid-line flag
//! while keeping the clock running from race start) and forward-of-line grids (`progress <= 0.5`: the first forward
//! crossing completes lap 1). The crossing's moment is interpolated within the fixed step. A jump over 5 % of a lap
//! (a tow, a flashback, a recovery) is not a crossing. Read by the HUD only: nothing here feeds the physics.

use sha2::{Digest, Sha256};

use crate::energy_rules::{crossed_forward, forward_step};

/// One car's lap clock.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LapClock {
    /// Lap fraction at the last observation (NaN: none yet).
    prev_progress: f64,
    /// Sim time of the last lap start (s); NaN until the first crossing (or race start).
    lap_started_s: f64,
    /// Behind-the-line race grid: waiting for the car's initial launch crossing of `s = 0`.
    awaiting_grid_line: bool,
    /// `start_race_lap` called without a known initial progress: latch `p > 0.5` on the first `observe`.
    pending_grid_side: bool,
    /// True once `start_race_lap` has started race timing on this clock.
    race_clock: bool,
    /// Laps completed since the first crossing (or race start).
    pub laps: u32,
    /// The last completed lap and the best (s); 0 until the first.
    pub last_s: f64,
    pub best_s: f64,
}

impl Default for LapClock {
    fn default() -> Self {
        Self {
            prev_progress: f64::NAN,
            lap_started_s: f64::NAN,
            awaiting_grid_line: false,
            pending_grid_side: false,
            race_clock: false,
            laps: 0,
            last_s: 0.0,
            best_s: 0.0,
        }
    }
}

fn canonical_f64_bits(x: f64) -> u64 {
    if x.is_finite() { x.to_bits() } else { u64::MAX }
}

impl LapClock {
    /// Starts race lap-1 timing from `now_s`.
    ///
    /// When `initial_progress` is finite (`s_m / length_m`), a car starting behind the line (`> 0.5`) latches
    /// `awaiting_grid_line = true` so its initial launch crossing of `s = 0` leaves `laps == 0` and keeps
    /// `lap_started_s == now_s`; a car starting ahead of the line (`<= 0.5`) completes lap 1 on its first crossing.
    /// When `initial_progress` is non-finite, the grid side is latched on the first finite `observe`.
    pub fn start_race_lap(&mut self, now_s: f64, initial_progress: f64) {
        self.laps = 0;
        self.last_s = 0.0;
        self.best_s = 0.0;
        self.lap_started_s = now_s;
        self.race_clock = true;
        if initial_progress.is_finite() {
            let p = initial_progress.rem_euclid(1.0);
            self.prev_progress = p;
            self.awaiting_grid_line = p > 0.5;
            self.pending_grid_side = false;
        } else {
            self.prev_progress = f64::NAN;
            self.awaiting_grid_line = false;
            self.pending_grid_side = true;
        }
    }

    /// The car at lap fraction `p` at sim time `now_s`, `dt` after the last observation.
    pub fn observe(&mut self, p: f64, now_s: f64, dt: f64) {
        if self.pending_grid_side {
            if p.is_finite() {
                let wrapped = p.rem_euclid(1.0);
                self.pending_grid_side = false;
                self.awaiting_grid_line = wrapped > 0.5;
                self.prev_progress = p;
            }
            return;
        }
        let prev = self.prev_progress;
        self.prev_progress = p;
        if !crossed_forward(prev, p, 0.0) {
            return;
        }
        // The crossing's moment within the step: the share of the step's forward travel that reaches the line
        let ahead = (1.0 - prev).rem_euclid(1.0);
        let at_s = (now_s - dt) + dt * ahead / forward_step(prev, p);
        if self.awaiting_grid_line {
            self.awaiting_grid_line = false;
            return;
        }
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

    /// The lap in progress (s); 0 before the first crossing (or race start).
    #[must_use]
    pub fn current_s(&self, now_s: f64) -> f64 {
        if self.lap_started_s.is_finite() { now_s - self.lap_started_s } else { 0.0 }
    }

    /// True once [`Self::start_race_lap`] has been called on this clock.
    #[must_use]
    pub const fn is_race_clock(&self) -> bool {
        self.race_clock
    }

    /// True while a behind-the-line race car has not yet made its initial launch crossing of `s = 0`.
    #[must_use]
    pub const fn awaiting_grid_line(&self) -> bool {
        self.awaiting_grid_line
    }

    /// Deterministic hash of race-clock state (only called when race clock is active on an AI track).
    pub fn digest_race_clock(&self, h: &mut Sha256) {
        h.update(self.laps.to_le_bytes());
        h.update(canonical_f64_bits(self.lap_started_s).to_le_bytes());
        h.update(canonical_f64_bits(self.last_s).to_le_bytes());
        h.update(canonical_f64_bits(self.best_s).to_le_bytes());
        h.update([u8::from(self.awaiting_grid_line), u8::from(self.pending_grid_side)]);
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

    #[test]
    fn race_clock_behind_line_keeps_start_time_across_initial_line_crossing() {
        let mut c = LapClock::default();
        let dt = 0.5;
        c.start_race_lap(10.0, 0.975);
        assert!(c.is_race_clock() && c.awaiting_grid_line());
        assert_eq!(c.laps, 0);
        // 1 % of a lap per 0.5 s step; crosses s = 0 at t = 11.25 s (launch), then completes lap 1 at t = 61.25 s
        let mut t = 10.0;
        let mut p: f64 = 0.975;
        for step in 1..=110 {
            t += dt;
            p = (p + 0.01).rem_euclid(1.0);
            c.observe(p, t, dt);
            if step == 3 {
                assert!(!c.awaiting_grid_line(), "initial line crossing clears grid-line flag");
                assert_eq!(c.laps, 0, "initial line crossing does not complete lap 1");
                assert!((c.current_s(t) - (t - 10.0)).abs() < 1e-9, "clock stays anchored to race start");
            }
        }
        assert_eq!(c.laps, 1);
        // Lap 1 spans race start (10.0 s) to second crossing (61.25 s) = 51.25 s
        assert!((c.last_s - 51.25).abs() < 1e-9, "got {}", c.last_s);
        assert!((c.best_s - 51.25).abs() < 1e-9);
    }

    #[test]
    fn race_clock_ahead_of_line_completes_lap_one_on_first_crossing() {
        let mut c = LapClock::default();
        let dt = 0.5;
        c.start_race_lap(5.0, 0.025);
        assert!(c.is_race_clock() && !c.awaiting_grid_line());
        // 1 % per 0.5 s: needs 97.5 % to reach s = 0 -> 48.75 s -> crossing at t = 53.75 s
        let mut t = 5.0;
        let mut p: f64 = 0.025;
        for _ in 0..100 {
            t += dt;
            p = (p + 0.01).rem_euclid(1.0);
            c.observe(p, t, dt);
        }
        assert_eq!(c.laps, 1);
        assert!((c.last_s - 48.75).abs() < 1e-9, "got {}", c.last_s);
        assert!((c.best_s - 48.75).abs() < 1e-9);
    }

    #[test]
    fn race_clock_defers_grid_side_latch_when_initial_progress_is_nan() {
        let mut behind = LapClock::default();
        behind.start_race_lap(2.0, f64::NAN);
        behind.observe(0.98, 2.0, 0.002);
        assert!(behind.awaiting_grid_line());
        behind.observe(0.01, 2.002, 0.002);
        assert!(!behind.awaiting_grid_line() && behind.laps == 0);
        assert!((behind.current_s(3.0) - 1.0).abs() < 1e-9);

        let mut ahead = LapClock::default();
        ahead.start_race_lap(2.0, f64::NAN);
        ahead.observe(0.02, 2.0, 0.002);
        assert!(!ahead.awaiting_grid_line());
        ahead.observe(0.03, 2.002, 0.002);
        assert_eq!(ahead.laps, 0);
    }
}
