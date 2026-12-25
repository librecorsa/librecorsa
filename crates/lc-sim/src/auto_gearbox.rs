//! The automatic gearbox's shift decisions and how a paddle shift overrides
//! them, ported from `auto-gearbox.ts`. A manual shift with the auto box on
//! holds the driver's gear against the auto shift that would undo it, never
//! against one the engine needs (the limiter, lugging, the brakes).

use crate::js;

/// Where and how a gearbox shifts by itself (`AutoShiftSchedule`; engine rpm).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct AutoShiftSchedule {
    pub upshift_rpm: f64,
    pub limiter_rpm: f64,
    pub downshift_rpm: f64,
    pub lug_rpm: f64,
    pub downshift_margin_rpm: f64,
    pub upshift_max_brake: f64,
    pub lift_throttle: f64,
    pub downshift_hold_s: Option<f64>,
    pub brake_downshift: Option<BrakeDownshift>,
    /// `upshiftWhileSpinning === true`.
    pub upshift_while_spinning: bool,
}

/// `AutoShiftSchedule.brakeDownshift`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct BrakeDownshift {
    pub rpm: f64,
    pub pedal: f64,
    pub gap_s: f64,
}

/// The car as the auto box reads it this step (`AutoShiftInput`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AutoShiftInput {
    pub gear: i32,
    pub top_gear: i32,
    pub engine_rpm: f64,
    pub road_rpm: f64,
    pub lower_gear_rpm: f64,
    pub clutch_closed: bool,
    pub throttle: f64,
    pub brake: f64,
    pub since_upshift_s: f64,
    pub since_downshift_s: f64,
    pub driven_grounded: bool,
    pub driven_spinning: bool,
}

/// `createAutoShiftInput`.
impl Default for AutoShiftInput {
    fn default() -> Self {
        Self {
            gear: 1,
            top_gear: 1,
            engine_rpm: 0.0,
            road_rpm: 0.0,
            lower_gear_rpm: 0.0,
            clutch_closed: true,
            throttle: 0.0,
            brake: 0.0,
            since_upshift_s: f64::INFINITY,
            since_downshift_s: f64::INFINITY,
            driven_grounded: true,
            driven_spinning: false,
        }
    }
}

/// `createAutoShiftInput`.
#[must_use]
pub fn create_auto_shift_input() -> AutoShiftInput {
    AutoShiftInput::default()
}

/// How long a manual shift holds off the auto shift that would undo it (s).
pub const MANUAL_OVERRIDE_S: f64 = 1.0;
const LIFT_THROTTLE: f64 = 0.02;
const BRAKING: f64 = 0.05;
const LIMITER_BAND_RPM: f64 = 200.0;

/// `ManualShiftOverride`: the driver's last paddle shift with the auto box on.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ManualShiftOverride {
    dir: i8,
    gear: i32,
    timer_s: f64,
}

impl ManualShiftOverride {
    /// The shift's direction (−1, 0 none, +1), gear and time left (s; private in the TS).
    #[must_use]
    pub fn state(&self) -> (i8, i32, f64) {
        (self.dir, self.gear, self.timer_s)
    }

    /// `shifted`: a manual shift in `dir` (±1) landed in `gear`.
    pub fn shifted(&mut self, dir: i8, gear: i32) {
        self.dir = dir;
        self.gear = gear;
        self.timer_s = MANUAL_OVERRIDE_S;
    }

    pub fn tick(&mut self, dt: f64) {
        self.timer_s = js::max(0.0, self.timer_s - dt);
    }

    pub fn clear(&mut self) {
        *self = Self::default();
    }

    /// `holds`: whether it holds back an auto shift in `dir` this step.
    pub fn holds(&mut self, dir: i8, car: &AutoShiftInput, needed: bool) -> bool {
        self.settle(car);
        if needed || self.dir == 0 || dir == self.dir {
            return false;
        }
        dir < 0 || self.timer_s > 0.0
    }

    fn settle(&mut self, car: &AutoShiftInput) {
        if self.dir == 0 {
            return;
        }
        let ended = car.gear != self.gear
            || if self.dir > 0 {
                car.brake > BRAKING || (self.timer_s <= 0.0 && car.throttle < LIFT_THROTTLE)
            } else {
                self.timer_s <= 0.0
            };
        if ended {
            self.clear();
        }
    }
}

/// `autoShift`: +1 up, −1 down, 0 none.
pub fn auto_shift(car: &AutoShiftInput, schedule: &AutoShiftSchedule, over: &mut ManualShiftOverride) -> i8 {
    if car.gear < 1 {
        return 0;
    }
    if wants_upshift(car, schedule) {
        return if over.holds(1, car, car.engine_rpm >= schedule.limiter_rpm - LIMITER_BAND_RPM) { 0 } else { 1 };
    }
    let Some(needed) = downshift_wanted(car, schedule) else { return 0 };
    if over.holds(-1, car, needed) { 0 } else { -1 }
}

fn wants_upshift(car: &AutoShiftInput, s: &AutoShiftSchedule) -> bool {
    car.gear < car.top_gear
        && car.engine_rpm >= s.upshift_rpm
        && car.clutch_closed
        && car.brake < s.upshift_max_brake
        && car.driven_grounded
        && (!car.driven_spinning || car.road_rpm >= s.upshift_rpm || s.upshift_while_spinning)
}

/// A downshift the schedule asks for: whether the engine needs it; `None` for none.
fn downshift_wanted(car: &AutoShiftInput, s: &AutoShiftSchedule) -> Option<bool> {
    if car.gear <= 1 {
        return None;
    }
    if let Some(bd) = s.brake_downshift {
        if car.brake > bd.pedal && car.since_downshift_s > bd.gap_s && car.lower_gear_rpm < bd.rpm {
            return Some(true);
        }
    }
    let braking = car.brake > BRAKING;
    let lugging = car.road_rpm < s.lug_rpm;
    let off_power = braking || car.throttle < s.lift_throttle || s.downshift_hold_s.is_some_and(|h| car.since_upshift_s > h);
    if !(lugging || (car.road_rpm < s.downshift_rpm && off_power)) {
        return None;
    }
    if car.lower_gear_rpm >= s.upshift_rpm - s.downshift_margin_rpm {
        return None;
    }
    Some(braking || lugging)
}
