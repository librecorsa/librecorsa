//! The manual clutch's bite curve and the engine's stall, starter-crank and
//! bump-start state machine, ported from `stall-controller.ts`.

use crate::js;

const RPM2RADS: f64 = core::f64::consts::PI / 30.0;

/// Pedal travel above which the clutch is fully open.
pub const CLUTCH_BITE_START: f64 = 0.85;
/// Pedal travel below which the clutch is fully locked.
pub const CLUTCH_BITE_LOCK: f64 = 0.18;
/// Seconds under stall speed before a manual-clutch engine stalls (s).
pub const ENGINE_STALL_DELAY_S: f64 = 0.12;
/// Seconds of starter crank to restart a stalled engine (s).
pub const ENGINE_RESTART_CRANK_S: f64 = 0.45;

/// `clutchPedalEngagement`: torque capacity (0..1) at pedal travel `pedal`
/// (0 released, 1 floored), `u^2.2` through the bite zone.
#[must_use]
pub fn clutch_pedal_engagement(pedal: f64) -> f64 {
    if pedal >= CLUTCH_BITE_START {
        return 0.0;
    }
    if pedal <= CLUTCH_BITE_LOCK {
        return 1.0;
    }
    let u = (CLUTCH_BITE_START - pedal) / (CLUTCH_BITE_START - CLUTCH_BITE_LOCK);
    js::pow(u, 2.2)
}

/// `stallSpeedRpm`.
#[must_use]
pub fn stall_speed_rpm(idle_rpm: f64) -> f64 {
    js::max(350.0, idle_rpm * 0.42)
}

/// `stallSpeedRadS`.
#[must_use]
pub fn stall_speed_rad_s(idle_rpm: f64) -> f64 {
    stall_speed_rpm(idle_rpm) * RPM2RADS
}

/// `StallController`. Allocation-free.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct StallController {
    stalled: bool,
    low_rpm_timer_s: f64,
    restart_timer_s: f64,
}

/// What a manual-clutch drivetrain step tells the controller (`step`'s arguments; speeds in rad/s).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct StallStepInput {
    pub dt: f64,
    pub in_gear: bool,
    pub engage: f64,
    pub clutch_pedal: f64,
    pub throttle: f64,
    pub engine_omega: f64,
    pub wheel_side_forward_omega: f64,
    pub idle_omega: f64,
    pub stall_omega: f64,
}

impl StallController {
    #[must_use]
    pub fn stalled(&self) -> bool {
        self.stalled
    }

    /// The time spent under stall speed (s; private in the TS).
    #[must_use]
    pub fn low_rpm_timer_s(&self) -> f64 {
        self.low_rpm_timer_s
    }

    /// The starter's crank time towards a restart (s; private in the TS).
    #[must_use]
    pub fn restart_timer_s(&self) -> f64 {
        self.restart_timer_s
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }

    /// `recoverIfAuto`: a stalled engine back at idle at once; the engine speed after.
    pub fn recover_if_auto(&mut self, engine_omega: f64, idle_omega: f64) -> f64 {
        if self.stalled {
            self.reset();
            return js::max(engine_omega, idle_omega);
        }
        self.low_rpm_timer_s = 0.0;
        self.restart_timer_s = 0.0;
        engine_omega
    }

    /// `step`: the state machine by `i.dt`; the engine speed after (rad/s).
    pub fn step(&mut self, i: &StallStepInput) -> f64 {
        let dt = i.dt;
        if self.stalled {
            let disengaged = !i.in_gear || i.clutch_pedal >= CLUTCH_BITE_START;
            let bump_start =
                i.in_gear && i.engage > 0.4 && i.wheel_side_forward_omega >= i.idle_omega * 0.7 && i.engine_omega >= i.stall_omega * 1.1;
            if bump_start {
                self.reset();
                return i.engine_omega;
            }
            if disengaged {
                let crank_rate = if i.throttle > 0.05 { 2.0 } else { 1.0 };
                self.restart_timer_s += dt * crank_rate;
                let crank_target = i.idle_omega * 0.5;
                let mut next_omega = i.engine_omega;
                if next_omega < crank_target {
                    next_omega = js::min(crank_target, next_omega + (crank_target / ENGINE_RESTART_CRANK_S) * dt * 1.5);
                }
                if self.restart_timer_s >= ENGINE_RESTART_CRANK_S {
                    self.reset();
                    return js::max(next_omega, i.idle_omega);
                }
                return next_omega;
            }
            self.restart_timer_s = js::max(0.0, self.restart_timer_s - dt * 2.0);
            return i.engine_omega;
        }
        if i.in_gear && i.engage > 0.1 && i.engine_omega < i.stall_omega {
            self.low_rpm_timer_s += dt;
            if self.low_rpm_timer_s >= ENGINE_STALL_DELAY_S {
                self.stalled = true;
                self.restart_timer_s = 0.0;
            }
        } else {
            self.low_rpm_timer_s = js::max(0.0, self.low_rpm_timer_s - dt * 2.0);
        }
        i.engine_omega
    }
}
