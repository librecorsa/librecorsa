//! An AI driver's hands when the car stops doing what the autopilot asks (`ai-car-control.ts`): a knock starts a
//! reaction time in which the driver holds the wheel and lifts; after it the autopilot gets the car back only if it is
//! still within the driver's catch, else it is a spin (both feet in until the car stops). A stopped car waits for a
//! gap behind, then rejoins slowly; one facing the wrong way turns round at walking pace; one that cannot is moved by
//! the marshals.

use lc_math::det64;

use crate::js;

/// `AiControlMode`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum AiControlMode {
    #[default]
    Racing,
    Startled,
    Spinning,
    Stopped,
    Rejoining,
    Retired,
}

/// `AiControlCarState`: what the car is doing, read by the field each frame.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct AiControlCarState {
    /// Body velocity (m/s): forward, + left.
    pub vx_ms: f64,
    pub vy_ms: f64,
    /// Yaw rate (rad/s, + right).
    pub yaw_rate_rad_s: f64,
    /// The road's own yaw rate here at this speed (rad/s, + right).
    pub road_yaw_rate_rad_s: f64,
    /// Heading against the track direction (rad, wrapped to ±π).
    pub heading_err_rad: f64,
    /// Offset from the centre of the road (m, + right).
    pub lateral_m: f64,
    /// Steering −1..1 and pedals as last driven.
    pub steer: f64,
    pub throttle: f64,
    pub brake: f64,
    /// A V4 car: a slide counts as a spin only while it grows ([`AiCarControl::update`]).
    pub v4: bool,
}

/// The `Partial<ControlInputs>` the control drives the car with when the autopilot does not: pedals and the
/// analogue steer.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct AiControlInputs {
    pub throttle: f64,
    pub brake: f64,
    pub analog_steer: f64,
}

/// `AiControlOutput`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AiControlOutput {
    /// The autopilot drives.
    pub autopilot: bool,
    /// Otherwise the car is stepped with these.
    pub inputs: AiControlInputs,
    /// An extra speed cap for the autopilot (m/s): a rejoin at walking pace.
    pub speed_cap_ms: f64,
}

/// Knock sizes that start a reaction (yaw rate change rad/s, lateral speed change m/s, barrier impact m/s).
pub const KNOCK_YAW_RADS: f64 = 0.18;
pub const KNOCK_LATERAL_MS: f64 = 0.9;
pub const KNOCK_WALL_MS: f64 = 4.0;
const SPIN_SLIP_RAD: f64 = 0.42;
const SPIN_YAW_ERR_RADS: f64 = 1.6;
/// V4: a car turning too fast is a spin only past this slip with its turn still adding to it (rad).
const SPIN_GROWS_SLIP_RAD: f64 = 0.2;
const STOPPED_MS: f64 = 3.0;
const MIN_STOP_S: f64 = 1.2;
const REJOIN_CAP_MS: f64 = 12.0;
const REJOIN_RAMP_S: f64 = 5.0;
const WRONG_WAY_RAD: f64 = 1.22;
const TURN_DONE_RAD: f64 = 0.6;
const TURN_CAP_MS: f64 = 6.0;
const MARSHAL_AFTER_S: f64 = 9.0;
const REJOIN_STUCK_MS: f64 = 8.0;
const RESETTLE_S: f64 = 0.4;

/// `AiCarControl`.
#[derive(Clone, Debug, PartialEq)]
pub struct AiCarControl {
    pub mode: AiControlMode,
    timer_s: f64,
    held_steer: f64,
    held_throttle: f64,
    held_brake: f64,
    stuck_s: f64,
    turning: bool,
    turn_steer: f64,
    /// The marshals are needed (the field moves the car when the road behind is clear).
    pub needs_marshal: bool,
    /// Spins since the start.
    pub spins: u32,
    since_recovered_s: f64,
    out: AiControlOutput,
    /// Reaction time of this driver (s).
    pub reaction_s: f64,
    /// Body slip the driver still catches after the reaction (rad).
    pub catch_slip_rad: f64,
}

impl Default for AiCarControl {
    fn default() -> Self {
        Self::new(0.25, 0.24)
    }
}

impl AiCarControl {
    /// `new AiCarControl(reactionS, catchSlipRad)`.
    #[must_use]
    pub const fn new(reaction_s: f64, catch_slip_rad: f64) -> Self {
        Self {
            mode: AiControlMode::Racing,
            timer_s: 0.0,
            held_steer: 0.0,
            held_throttle: 0.0,
            held_brake: 0.0,
            stuck_s: 0.0,
            turning: false,
            turn_steer: 0.0,
            needs_marshal: false,
            spins: 0,
            since_recovered_s: f64::INFINITY,
            out: AiControlOutput { autopilot: true, inputs: AiControlInputs { throttle: 0.0, brake: 0.0, analog_steer: 0.0 }, speed_cap_ms: f64::INFINITY },
            reaction_s,
            catch_slip_rad,
        }
    }

    /// `reset`.
    pub fn reset(&mut self) {
        self.mode = AiControlMode::Racing;
        self.timer_s = 0.0;
        self.stuck_s = 0.0;
        self.turning = false;
        self.turn_steer = 0.0;
        self.needs_marshal = false;
        self.spins = 0;
        self.since_recovered_s = f64::INFINITY;
    }

    /// `racing`.
    #[must_use]
    pub fn racing(&self) -> bool {
        self.mode == AiControlMode::Racing
    }

    /// `incident`: a spin or a stop (race control may wave a yellow).
    #[must_use]
    pub fn incident(&self) -> bool {
        matches!(self.mode, AiControlMode::Spinning | AiControlMode::Stopped) || (self.mode == AiControlMode::Rejoining && self.timer_s < 2.0)
    }

    /// `knock`: a contact or a barrier hit starts the reaction time if the driver is racing; `strong`: a big one.
    pub fn knock(&mut self, state: &AiControlCarState, strong: bool) {
        if self.mode != AiControlMode::Racing || (self.since_recovered_s < RESETTLE_S && !strong) {
            return;
        }
        self.mode = AiControlMode::Startled;
        self.timer_s = self.reaction_s;
        self.held_steer = state.steer;
        self.held_throttle = js::min(state.throttle, 0.3);
        self.held_brake = state.brake;
    }

    /// `retire`.
    pub fn retire(&mut self) {
        self.mode = AiControlMode::Retired;
    }

    /// `stall`.
    pub fn stall(&mut self) {
        if self.mode != AiControlMode::Racing {
            return;
        }
        self.mode = AiControlMode::Stopped;
        self.timer_s = 0.0;
        self.stuck_s = 0.0;
    }

    /// `marshalled`.
    pub fn marshalled(&mut self) {
        self.needs_marshal = false;
        self.mode = AiControlMode::Rejoining;
        self.timer_s = 0.0;
        self.stuck_s = 0.0;
    }

    fn start_spin(&mut self) {
        self.mode = AiControlMode::Spinning;
        self.spins += 1;
    }

    /// `update`: one frame. `clear_behind`: no car is coming up on this stretch (the field's call).
    #[allow(clippy::too_many_lines)]
    pub fn update(&mut self, dt: f64, s: &AiControlCarState, clear_behind: bool) -> AiControlOutput {
        self.out.autopilot = true;
        self.out.speed_cap_ms = f64::INFINITY;
        let speed = js::hypot(s.vx_ms, s.vy_ms);
        let slip = if speed > 5.0 {
            det64::atan2(s.vy_ms, js::max(0.1, s.vx_ms.abs())).abs() + if s.vx_ms < 0.0 { core::f64::consts::PI / 2.0 } else { 0.0 }
        } else {
            0.0
        };
        let yaw_err = (s.yaw_rate_rad_s - s.road_yaw_rate_rad_s).abs();
        // Hit at 4.7 m/s into RISE's Turn 1 two V4 GT3s caught the slide, and the swing back through straight read as a
        // spin: both feet in on locked wheels, they left the road and hit the barrier. A V4 car swinging back, or not
        // yet sliding, is its driver's to catch
        let spin_yaw = !s.v4 || (slip > SPIN_GROWS_SLIP_RAD && (s.yaw_rate_rad_s - s.road_yaw_rate_rad_s) * s.vy_ms > 0.0);

        self.since_recovered_s += dt;
        match self.mode {
            AiControlMode::Racing => {
                if speed > 12.0 && (slip > SPIN_SLIP_RAD || (yaw_err > SPIN_YAW_ERR_RADS && spin_yaw)) {
                    self.start_spin();
                }
            }
            AiControlMode::Startled => {
                self.timer_s -= dt;
                if self.timer_s <= 0.0 {
                    let catch = if s.v4 { SPIN_SLIP_RAD } else { self.catch_slip_rad };
                    if slip < catch && (yaw_err < 0.9 * SPIN_YAW_ERR_RADS || !spin_yaw) {
                        self.mode = AiControlMode::Racing;
                        self.since_recovered_s = 0.0;
                    } else {
                        self.start_spin();
                    }
                } else if slip > SPIN_SLIP_RAD * 1.3 {
                    self.start_spin();
                }
            }
            AiControlMode::Spinning => {
                if speed > 15.0 && slip < 0.12 && s.heading_err_rad.abs() < 0.5 && yaw_err < 0.4 {
                    self.mode = AiControlMode::Racing;
                } else if speed < STOPPED_MS {
                    self.mode = AiControlMode::Stopped;
                    self.timer_s = 0.0;
                    self.stuck_s = 0.0;
                }
            }
            AiControlMode::Stopped => {
                self.timer_s += dt;
                if self.timer_s >= MIN_STOP_S && clear_behind {
                    self.mode = AiControlMode::Rejoining;
                    self.timer_s = 0.0;
                    self.stuck_s = 0.0;
                }
            }
            AiControlMode::Rejoining => {
                self.timer_s += dt;
                let heading_err = s.heading_err_rad.abs();
                self.turning = heading_err > WRONG_WAY_RAD || (self.turning && heading_err > TURN_DONE_RAD);
                if !self.turning {
                    self.turn_steer = 0.0;
                }
                let wrong_way = self.turning;
                self.stuck_s = if speed < REJOIN_STUCK_MS || wrong_way { self.stuck_s + dt } else { 0.0 };
                if self.stuck_s > MARSHAL_AFTER_S || self.timer_s > REJOIN_RAMP_S + MARSHAL_AFTER_S {
                    self.needs_marshal = true;
                }
                if wrong_way {
                    self.timer_s = 0.0;
                    if self.turn_steer == 0.0 {
                        let backwards = heading_err > core::f64::consts::PI / 2.0;
                        self.turn_steer = if backwards {
                            if s.lateral_m > 0.0 { 1.0 } else { -1.0 }
                        } else if s.heading_err_rad > 0.0 {
                            1.0
                        } else {
                            -1.0
                        };
                    }
                    self.out.autopilot = false;
                    self.out.inputs = AiControlInputs { throttle: if speed < TURN_CAP_MS { 1.0 } else { 0.0 }, brake: 0.0, analog_steer: self.turn_steer };
                } else {
                    self.out.speed_cap_ms = REJOIN_CAP_MS + (self.timer_s / REJOIN_RAMP_S) * 80.0;
                    if self.timer_s > REJOIN_RAMP_S && speed > 20.0 {
                        self.mode = AiControlMode::Racing;
                        self.needs_marshal = false;
                    }
                }
            }
            AiControlMode::Retired => {}
        }

        match self.mode {
            AiControlMode::Startled => {
                self.out.autopilot = false;
                self.out.inputs = AiControlInputs { throttle: self.held_throttle, brake: self.held_brake, analog_steer: self.held_steer };
            }
            AiControlMode::Spinning | AiControlMode::Retired | AiControlMode::Stopped => {
                self.out.autopilot = false;
                self.out.inputs = AiControlInputs { throttle: 0.0, brake: 1.0, analog_steer: 0.0 };
            }
            _ => {}
        }
        self.out
    }
}

/// `aiControlTraits`: a driver's reaction time and catch for an AI skill 0..100 and a seeded draw 0..1.
#[must_use]
pub fn ai_control_traits(skill: f64, draw: f64) -> (f64, f64) {
    let k = js::min(1.0, js::max(0.0, skill / 100.0));
    (0.36 - 0.19 * k + (draw - 0.5) * 0.08, 0.17 + 0.11 * k)
}
