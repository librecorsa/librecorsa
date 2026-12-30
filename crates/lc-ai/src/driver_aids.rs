//! The player's driver layer at 500 Hz, between the devices and the car (`F12026CarSim.driverCommand`): the steering
//! assist for the keyboard and the controller (`steering-assist.ts`, its keyboard ramp `keyboard-steer.ts`), the rack's
//! rim-rate limit, the two-stage traction control on the one TC scale (`tc-levels.ts`) and the four-channel ABS on the
//! one ABS scale (`abs-levels.ts`), as `F12026CarSim.electronicAids` runs them for the driver's dials.
//!
//! The TC goes out through `VehicleInputs::ignition_cut` (a road car's through the throttle), the ABS through
//! `brake_wheel_scale`; the brake pedal passes through. Every transcendental is `det64`'s; `Math.sign`, `Math.round`
//! and `Math.max`/`min` keep their JS meaning.
//!
//! Conventions as the TS assist's: steering + = right, yaw rate + = right, body lateral velocity + = left.
//!
//! # JSON (`set_driver_aids`)
//!
//! Two shapes, every field optional:
//!
//! - The web's version 1 (`v4-aids-serializer.ts` `DriverAidsJson`), recognised by any of `version`, `levels`,
//!   `steering` or `car`; it is on unless it says `"enabled": false`. `levels {tc, tc2, tc_slip_angle, abs}`,
//!   `auto_shift`, `auto_clutch`, `steering {gamepad_assist, rim_speed_deg_s, steer_ratio, controller {...},
//!   keyboard {...}, keyboard_steer {low_speed_rate, high_speed_rate, return_rate} | null}`, `car {factory_tc,
//!   factory_abs, endurance_abs_maps, tc_slip_angle_dial, pad_lateral_mu, assist_dials {pro {tc_level,
//!   abs_level}}, electronics {...}}`. `controller` and `keyboard` are the resolved settings (`SteeringAssistSettings`).
//! - The flat form: `enabled` (default false), `steering_assist_enabled`, `tc_level`, `tc2_level`,
//!   `tc_slip_angle_level`, `abs_level`, `auto_shift`, `auto_clutch`, `rim_lock_deg`, `pad_lateral_mu`,
//!   `is_non_factory_tc`, `is_non_factory_abs`, `tc_slip_angle_dial`, `tc_style_road`, `tc_levels`, `abs_levels`,
//!   `tc_lateral_tightening {gain, exponent, floor}`, `tc_steer_tightening {floor, full_at_rim_deg}`,
//!   `tc_dry_rear_slide {gain, from}`, `keyboard_steer {base_rise_s, base_return_s, curve {low_speed_rate,
//!   high_speed_rate, return_rate}}`, `keyboard_tuning` and `pad_tuning` (the players' sliders, `DeviceAssistTuning`:
//!   `self_steer_strength`, `damping_strength`, `speed_sensitivity`, `slip_limit_margin`, `max_self_steer_angle_deg`,
//!   the keyboard's `rise_scale`, `return_scale`, `sensitivity`, the pad's `steering_rate`).
//!
//! On V4 a keyboard whose self-steer slider the flat form leaves unset takes [`V4_KEYBOARD_SELF_STEER_STRENGTH`], not
//! the slider's 0.5 (V3 keeps 0.5). The web's form carries the assist already resolved, so its default is the page's.
//!
//! `abs_levels` is the car's own ABS table, which only the autopilot reads: it is checked and kept, and the driver's ABS
//! stays on the one scale, as in the TS. `tc_levels` is built on V3's tyre: V4's TC takes its share of its own tyre's
//! live peak at every level instead, and reads the table only for how soon its wet cut is full.

#![allow(
    clippy::neg_cmp_op_on_partial_ord,
    reason = "the TS's `!(x > 0)` is also true for NaN, which `x <= 0` is not; kept as the TS writes it"
)]

use lc_math::det64;
use lc_sim::brake_hydraulics::{
    AbsChannelStepInput, AbsChannelStepOut, AbsTargetInput, TcDynamicPeakOut, abs_solenoid_pulse_factor, abs_wheel_slip, compute_abs_wheel_target,
    compute_tc_dynamic_peak, low_grip_slip_scale, step_abs_channel_valve,
};
use lc_sim::PhysicsModel;
use lc_sim::serde_json::{Map, Value};
use lc_sim::vehicle::{AUTO_BRAKE_DOWNSHIFT_PEDAL, G, VehicleInputs, VehiclePhysics};
use lc_sim::wet_tyres::{SLICK_TRAITS, wet_grip_factor};
use lc_track::SurfaceKind;

use crate::js;

const DEG2RAD: f64 = core::f64::consts::PI / 180.0;
const RAD2DEG: f64 = 180.0 / core::f64::consts::PI;

/// The schema version of the web's driver-aids JSON.
pub const DRIVER_AIDS_VERSION: f64 = 1.0;
/// Fastest a driver turns the steering wheel (deg/s at the rim): `DRIVER_RIM_SPEED_DEG_S`.
pub const DRIVER_RIM_SPEED_DEG_S: f64 = 900.0;
/// Rim angle per road-wheel angle where none is given: `DEFAULT_STEER_RATIO`.
pub const DEFAULT_RIM_STEER_RATIO: f64 = 12.6;
/// The pad assist's lateral grip where none is given: the f12026-car profile's `padLateralMu`.
pub const DEFAULT_PAD_LATERAL_MU: f64 = 1.75;

/// `KB_STEER_RISE_S` / `KB_STEER_RETURN_S`.
const KB_STEER_RISE_S: f64 = 0.22;
const KB_STEER_RETURN_S: f64 = 0.14;
const KB_STEER_SENSITIVITY_MIN: f64 = 0.5;
const KB_STEER_SENSITIVITY_MAX: f64 = 1.5;
const KB_LOW_SPEED_MS: f64 = 60.0 / 3.6;
const KB_HIGH_SPEED_MS: f64 = 200.0 / 3.6;

const MAX_ASSIST_TARGET_SLIP: f64 = 0.88;
const MAX_PAD_TRIAL_TARGET_SLIP: f64 = 0.95;
/// V4 pad default front peak-slip target while `pad_free_wheel > 0` (promoted from the `?padsteer=g` trial).
const V4_PAD_DEFAULT_TARGET_SLIP: f64 = 0.94;
/// Upstream V4 default pad front peak-slip target (`pad_free_wheel <= 0`), and ceiling when `slipLimitMargin` is raised.
const V4_AGA_DEFAULT_TARGET_SLIP: f64 = 0.95;
const V4_AGA_MAX_TARGET_SLIP: f64 = 0.98;
const BASE_ASSIST_TARGET_SLIP: f64 = 0.85;
const MIN_ASSIST_TARGET_SLIP: f64 = 0.55;
/// Smoothing rate multiplier while the keyboard steers.
const KEYBOARD_RATE: f64 = 0.5;
/// Stick travel that takes the steering over from the keys.
const STICK_TAKEOVER: f64 = 0.05;
/// The pad's yaw steadying (`pad_yaw_steady`): nil below this speed (m/s), full from `PAD_YAW_STEADY_FULL_MS`
const PAD_YAW_STEADY_FROM_MS: f64 = 120.0 / 3.6;
const PAD_YAW_STEADY_FULL_MS: f64 = 220.0 / 3.6;
/// The washout that leaves only the yaw rate's swing (s): a steady corner's yaw passes through it as zero
const PAD_YAW_STEADY_WASHOUT_S: f64 = 0.12;
/// Road-wheel angle against the yaw rate's swing at full steadying (deg per rad/s)
const PAD_YAW_STEADY_DEG_PER_RAD_S: f64 = 10.0;
/// The most the steadying may take or add, as a share of lock
const PAD_YAW_STEADY_CAP_SHARE: f64 = 0.04;
/// The understeer the steadying expects of the car (rad of road wheel per m/s² of lateral acceleration: 1.44 deg/g,
/// a GT3 reference figure), for the yaw rate a steer change asks for; washed out with the yaw rate, so a car that
/// understeers more or less is steadied a little less well, never steered off its steady line
const PAD_YAW_STEADY_UNDERSTEER: f64 = 1.44 * DEG2RAD / G;
/// The fronts' slip (1 = their peak) over which the steadying fades out, so it never fights a slide or the limit
const PAD_YAW_STEADY_SLIP_FADE: [f64; 2] = [0.7, 1.0];
/// The pad's free wheel (`pad_free_wheel`): the rears' slip angle, over the fronts' peak, it comes in from and is whole at
const PAD_FREE_WHEEL_SLIDE: [f64; 2] = [1.0, 1.5];
/// How long it lasts once the rears hold again (s): through the swing back, when the wheels have to unwind quickest
const PAD_FREE_WHEEL_HOLD_S: f64 = 0.5;
/// How much quicker than in a turn the self-steer's smoother follows it: a free wheel turns as fast as the slide grows,
/// and the smoother's own pace is some 0.1 s behind that
const PAD_FREE_WHEEL_RATE: f64 = 4.0;
/// V4 pad free-wheel smoother multiplier: moderated from 4.0 so letting go of the stick helps damp mild slides
/// without instantaneously snapping to exact opposite lock on a deep full-throttle slide.
const V4_PAD_FREE_WHEEL_RATE: f64 = 2.2;
/// The speeds (m/s) a stick held into a slide stops reaching full lock over: a donut is driven below them. Above them the
/// fronts' limit stays, as in any turn; without it they'd jump to full lock as soon as the rears step out
const PAD_FULL_LOCK_SPEED: [f64; 2] = [7.5, 17.5];
/// A stick held into a turn, with the free wheel. The rears' slip angle over their own peak from which the fronts give
/// way to them, and where the fronts are left at no slip: a car whose rears go first cannot use more front grip than
/// they can follow, and more only turns it round
const PAD_REAR_LIMIT: [f64; 2] = [0.8, 1.5];
/// ... and from which the fronts are held to their own best slip at all, wherever the car has turned under them (the
/// dynamic limit stops short of that)
const PAD_FRONT_HOLD: f64 = 0.6;
/// ... and at which the turn has become a slide, where a stick held in reaches full lock ([`PAD_FULL_LOCK_SPEED`])
const PAD_LET_GO: [f64; 2] = [1.6, 2.1];
/// How far ahead (s) the bands read the rears by the rate their slip changes at. In a steady turn at the limit it creeps
/// (under one peak a second); in a slide it grows by 5-15, which is past the last band before it is far into the first
const PAD_REAR_LIMIT_LEAD_S: f64 = 0.25;
const PAD_LET_GO_LEAD_S: f64 = 0.2;
/// The smoothing (s) of that rate: over the 8 Hz the light cars' rears bounce at
const PAD_REAR_RATE_S: f64 = 0.1;
/// The speeds (m/s) the rears' part fades in over: a donut is driven below them
const PAD_REAR_LIMIT_SPEED: [f64; 2] = [6.0, 14.0];
/// ... but a slide the pedals start is the driver's to catch, and there the stick steers as without the rears' limit. It is
/// one while less than this of the rears' slip is sideways (all the limit's, none of it), the rest being wheelspin or
/// locking, until the rears hold again and [`PAD_PEDAL_SLIDE_HOLD_S`] after
const PAD_PEDAL_SLIDE: [f64; 2] = [0.95, 0.8];
/// The rears' slip over its peak that share is read from: under it the least throttle would be most of it
const PAD_PEDAL_SLIDE_SLIP: f64 = 0.5;
const PAD_PEDAL_SLIDE_HOLD_S: f64 = 0.3;
/// V4's keys have the same limit in every car. A key is on in full at once and cannot be eased, so the fronts are held,
/// and give way, sooner than to a stick, and the rears are read further ahead
const KEY_REAR_LIMIT: [f64; 2] = [0.7, 1.3];
const KEY_FRONT_HOLD: f64 = 0.4;
/// How far ahead a key reads the rears (s): the first while they hardly move, the second while they go fast
/// ([`KEY_REAR_LIMIT_GOING`], peaks a second). Read far ahead all the time, each small move of a settled car turned the
/// fronts, which moved the rears again: a key held in a fast turn sawed the wheel from side to side (#742)
const KEY_REAR_LIMIT_LEAD_S: [f64; 2] = [0.1, 0.4];
const KEY_REAR_LIMIT_GOING: [f64; 2] = [0.3, 1.0];
/// How fast the tyres spin a wheel nobody holds (deg/s at the rim). Moderated to a realistic fast caster speed
/// rather than superhuman auto-catch; hands hold it to [`DRIVER_RIM_SPEED_DEG_S`].
const FREE_RIM_SPEED_DEG_S: f64 = 1250.0;

/// `TC_LEVEL_PEAK_SHARE`: each level's slip target as a share of the tyre's peak drive slip, levels 1 to 12 (V3).
pub const TC_LEVEL_PEAK_SHARE: [f64; 12] = [2.0, 1.3, 0.88, 0.81, 0.75, 0.69, 0.63, 0.58, 0.53, 0.49, 0.45, 0.42];
/// V4's twelve-level TC ladder as a share of the tyre's live peak drive slip: slip-ratio-first at TC 1–3 (TC 3 at 0.88,
/// ~10.4–11.4 % SR on V4 GT slicks) ramping smoothly down through Assisted TC 6 (0.67) and TC 12 (0.37).
const TC_V4_LEVEL_PEAK_SHARE: [f64; 12] = [1.28, 1.08, 0.88, 0.80, 0.73, 0.67, 0.61, 0.55, 0.50, 0.45, 0.41, 0.37];
const TC_WET_RELEASE_SHARE: f64 = 1.0 / 3.0;
const TC_BLEND_MS: f64 = 40.0 / 3.6;
const TC_SLIDE_FULL_FROM_LEVEL: f64 = 3.0;
/// V4's TC holds its target: a cut in proportion to the slip over it settles well above it, so more torque is taken for
/// as long as the slip stays over, this share of it a second for each whole peak of slip over (at a TC2 of 12).
const TC_V4_HOLD_RATE: f64 = 9.5;
/// `ABS_LEVEL_PEAK_SHARE`, levels 1 to 12; a non-factory ABS's dry ladder is its [`NonFactoryAbsDry::peak_share`].
pub const ABS_LEVEL_PEAK_SHARE: [f64; 12] = [1.6, 1.2, 0.98, 0.93, 0.88, 0.84, 0.8, 0.76, 0.72, 0.68, 0.64, 0.6];
const ENDURANCE_ABS_MAPS: [[f64; 3]; 12] = [
    [1.02, 0.92, 1.22],
    [1.0, 0.9, 1.22],
    [0.98, 0.88, 1.2],
    [0.96, 0.84, 1.1],
    [0.95, 0.83, 1.05],
    [0.94, 0.81, 1.0],
    [0.92, 0.8, 0.92],
    [0.9, 0.78, 0.88],
    [0.88, 0.76, 0.84],
    [1.1, 0.88, 0.95],
    [1.08, 0.86, 0.92],
    [1.05, 0.84, 0.9],
];
const ABS_MIN_SPEED_MS: f64 = 1.5;
/// `ROAD_TC`: full close at `fullCloseSlip` past the target, to `floor`, closing at `applyHz`, opening at `releaseHz`.
const ROAD_TC_FULL_CLOSE_SLIP: f64 = 0.12;
const ROAD_TC_FLOOR: f64 = 0.1;
const ROAD_TC_APPLY_HZ: f64 = 10.0;
const ROAD_TC_RELEASE_HZ: f64 = 2.0;
/// `NON_FACTORY_TC`.
const NF_TC_TARGET_SCALE: f64 = 0.76;
const NF_TC_STAGE_A_SLIP_SCALE: f64 = 0.36;
const NF_TC_STAGE_A_CUT_SCALE: f64 = 1.9;
const NF_TC_STAGE_B_SLOPE_SCALE: f64 = 1.4;
const NF_TC_FLOOR_SCALE: f64 = 0.5;
const NF_TC_RELEASE_SCALE: f64 = 0.25;
const NF_TC_MAX_RELEASE_HZ: f64 = 5.8;
/// A non-factory ABS's dry values; each blends to its wet value (`NF_ABS_*_WET`) with the track's water.
struct NonFactoryAbsDry {
    /// Brake-slip target as a share of the tyre's live peak, levels 1 to 12.
    peak_share: [f64; 12],
    /// Fastest valve rate (Hz).
    max_rate_hz: f64,
    /// Reapply rate scale.
    reapply: f64,
    /// How far each wheel's valve acts on its own (1) rather than with the axle's deepest cut (0).
    independence: f64,
    /// Vent pulse depth.
    vent_depth: f64,
    /// Share of the target below which wheel deceleration neither dumps nor holds.
    decel_gate_share: Option<f64>,
}

/// `NON_FACTORY_ABS` on V3, as the TS sim has it.
const NF_ABS_V3: NonFactoryAbsDry = NonFactoryAbsDry {
    peak_share: [0.84, 0.79, 0.74, 0.7, 0.66, 0.62, 0.58, 0.55, 0.52, 0.48, 0.45, 0.42],
    max_rate_hz: 75.0,
    reapply: 0.54,
    independence: 0.48,
    vent_depth: 0.68,
    decel_gate_share: None,
};

/// The non-factory ABS on V4. Level 1 brakes at 1.02 of the slip the tyre brakes hardest at, level 3 at that slip and each
/// level above 0.015 lower, so higher levels act sooner. A wheel swings around its target, so it is on the peak only in
/// passing: over the 22 cars that take one, level 3 stops 2 % longer at the median than each wheel held at its peak
/// would (full pedal, dry). Full-pedal stops from 100 and 200 km/h stay as physics revision 5's, within 0.8 % at the
/// median at levels 1, 3 and 12. Each wheel's valve acts on its own, reapplies at the full rate (150 Hz at most) and
/// vents shallowly, and a wheel below 0.7 of its target is not held off by its own deceleration: V3's coupled,
/// deep-venting, slow-reapplying cycle braked 4–25 % longer than ABS off on a dry road and kept the pressure low while
/// the tyres were below their peak.
const NF_ABS_V4: NonFactoryAbsDry = NonFactoryAbsDry {
    peak_share: [1.02, 1.01, 1.0, 0.985, 0.97, 0.955, 0.94, 0.925, 0.91, 0.895, 0.88, 0.865],
    max_rate_hz: 150.0,
    reapply: 1.0,
    independence: 1.0,
    vent_depth: 0.3,
    decel_gate_share: Some(0.7),
};
const NF_ABS_MAX_RATE_WET: f64 = 240.0;
const NF_ABS_REAPPLY_WET: f64 = 1.0;
const NF_ABS_ANTICIPATION_DRY: f64 = 0.65;
const NF_ABS_ANTICIPATION_WET: f64 = 1.0;
const NF_ABS_INDEPENDENCE_WET: f64 = 1.0;
const NF_ABS_PULSE_HZ: f64 = 10.5;
const NF_ABS_VENT_DUTY: f64 = 0.28;
/// `FACTORY_ABS_CYCLE`.
const F_ABS_PULSE_HZ: f64 = 13.0;
const F_ABS_VENT_DUTY: f64 = 0.16;
const F_ABS_VENT_DEPTH_DRY: f64 = 0.52;
const F_ABS_ANTICIPATION_DRY: f64 = 0.82;
const F_ABS_ANTICIPATION_WET: f64 = 1.0;
/// A car's own ABS on V4: the V4 valve's shallow vent and deceleration gate ([`NF_ABS_V4`]'s), in place of V3's
/// 0.52-deep vent and ungated deceleration. On V4's tyre the V3 cycle cut the pressure while the wheels were well short
/// of their target, from the wheel's own speed changes and the vent: it stopped the BMW M6 GT3 6.6 % short of its best
/// constant pedal from 60 km/h (the car check, check 3). V3 keeps its cycle.
const F_ABS_V4_VENT_DEPTH_DRY: f64 = NF_ABS_V4.vent_depth;
const F_ABS_V4_DECEL_GATE_SHARE: Option<f64> = NF_ABS_V4.decel_gate_share;
/// `DEFAULT_FRICTION_LIMIT_ANGLE_DEG`.
const DEFAULT_FRICTION_LIMIT_ANGLE_DEG: f64 = 7.5;

/// `tcCombinedShare`: the share of a level's slip target (`share` of the peak slip) a tyre has left for wheelspin, or for
/// the brakes, while its slip angle takes `lateral` (0..1) of its peak slip angle. Its force peaks at one combined slip.
fn tc_combined_share(share: f64, lateral: f64) -> f64 {
    det64::sqrt(js::max(0.0, share * share - lateral * lateral)) / share
}

/// V4 dry slip-ratio-first TC corner reduction: stays permissive at TC 1–3 so moderate cornering slip angles do not
/// collapse drive torque, then ramps progressively tighter toward TC 12 so higher/assisted levels keep protecting slides.
fn v4_dry_tc_corner_factor(tc_lv: f64, corner_share: f64, sa_driven: f64) -> f64 {
    let hi = clamp01((tc_lv - 3.0) / 9.0);
    let sa_onset = lerp(1.85, 0.25, js::pow(hi, 0.75));
    let lat_weight = lerp(0.30, 1.45, js::pow(hi, 0.75));
    let dry_floor = lerp(0.78, 0.16, js::pow(hi, 0.8));
    let excess = js::max(0.0, js::min(3.5, sa_driven) - sa_onset) * clamp01(corner_share);
    dry_floor + (1.0 - dry_floor) * det64::exp(-lat_weight * excess * excess)
}

/// The full-range hold used at higher levels and on wet roads.
fn v4_dry_tc_hold_rate(tc_lv: f64) -> f64 {
    TC_V4_HOLD_RATE * js::pow(clamp01((tc_lv - 3.0) / 9.0), 0.75)
}

/// Low dry levels reserve some drive grip for cornering. The independent
/// dial can remove this reduction entirely, or ask for more than the fixed map.
fn race_corner_factor(level: f64, dial: Option<f64>, angle: f64) -> f64 {
    let authority = dial.map_or(0.14, |d| 0.50 * d / 12.0);
    let combined = lerp_inv_sat(angle, 0.30, 1.20);
    1.0 - authority * lerp(0.15, 1.0, clamp01((level - 1.0) / 2.0)) * combined * combined * (3.0 - 2.0 * combined)
}

fn trim_loaded(v: &VehiclePhysics) -> bool {
    let loaded = |i: usize| v.wheels[i].grounded && v.wheels[i].fz > 100.0;
    v.gear > 0
        && v.shift_timer <= 0.0
        && v.since_upshift_s >= v.config.gearbox.upshift_cut_s.unwrap_or(0.0)
        && v.clutch_engagement >= 0.95
        && v.driven_wheels.into_iter().all(loaded)
        && v.coupled_wheels.is_none_or(|w| w.into_iter().all(loaded))
}

/// Bounded integral correction for TC 1–3. Freeze through shifts and wheel
/// lift. Blend both the rate and available torque range into the wet map.
fn race_trim(trim: f64, level: f64, wet: f64, error: f64, floor: f64, dt: f64) -> f64 {
    let strength = clamp01((level - 1.0) / 2.0);
    let gain = strength * strength;
    let ceiling = lerp(0.38 * gain, 1.0 - floor, wet);
    let dry_rate = if error < 0.0 { 10.0 } else { 8.0 * gain };
    js::clamp(trim + lerp(dry_rate, TC_V4_HOLD_RATE, wet) * error * dt, 0.0, ceiling)
}

/// Effective front peak-slip target for a V4 controller when `pad_target_slip` is not explicitly set:
/// - `pad_free_wheel > 0` (opt-in `?padsteer=f`): maps `0.55..0.85 -> 0.55..0.94` and `0.85..0.95 -> 0.94..0.95`.
/// - `pad_free_wheel <= 0` (default upstream-style V4 pad): maps `0.55..0.85 -> 0.55..0.95` and `0.85..0.88 -> 0.95..0.98`.
fn v4_pad_target_slip(raw_target_slip: f64) -> f64 {
    let s = js::clamp(raw_target_slip, MIN_ASSIST_TARGET_SLIP, MAX_PAD_TRIAL_TARGET_SLIP);
    if s <= BASE_ASSIST_TARGET_SLIP {
        lerp(MIN_ASSIST_TARGET_SLIP, V4_PAD_DEFAULT_TARGET_SLIP, (s - MIN_ASSIST_TARGET_SLIP) / (BASE_ASSIST_TARGET_SLIP - MIN_ASSIST_TARGET_SLIP))
    } else {
        lerp(V4_PAD_DEFAULT_TARGET_SLIP, MAX_PAD_TRIAL_TARGET_SLIP, (s - BASE_ASSIST_TARGET_SLIP) / (MAX_PAD_TRIAL_TARGET_SLIP - BASE_ASSIST_TARGET_SLIP))
    }
}

fn v4_aga_pad_target_slip(raw_target_slip: f64) -> f64 {
    let s = js::clamp(raw_target_slip, MIN_ASSIST_TARGET_SLIP, MAX_ASSIST_TARGET_SLIP);
    if s <= BASE_ASSIST_TARGET_SLIP {
        lerp(MIN_ASSIST_TARGET_SLIP, V4_AGA_DEFAULT_TARGET_SLIP, (s - MIN_ASSIST_TARGET_SLIP) / (BASE_ASSIST_TARGET_SLIP - MIN_ASSIST_TARGET_SLIP))
    } else {
        lerp(V4_AGA_DEFAULT_TARGET_SLIP, V4_AGA_MAX_TARGET_SLIP, (s - BASE_ASSIST_TARGET_SLIP) / (MAX_ASSIST_TARGET_SLIP - BASE_ASSIST_TARGET_SLIP))
    }
}

/// `Math.sign`.
/// The automatic box's downshift by drive ([`DriverAids::drive_downshift`]): off the throttle under this pedal.
const DRIVE_DOWNSHIFT_THROTTLE: f64 = 0.05;
/// The brake pedal that is a new braking point, ending the hold.
const DRIVE_DOWNSHIFT_BRAKING: f64 = 0.05;
/// The engine power the gear below must give at the road speed, as a share of the gear's own. A tenth more drive pays
/// back the two shifts (about 0.17 s of drive) over the hold.
pub const DRIVE_DOWNSHIFT_POWER_GAIN: f64 = 1.1;
/// The hold (s): after a drive downshift, and after any upshift, before the next drive downshift.
pub const DRIVE_DOWNSHIFT_HOLD_S: f64 = 1.5;
/// The wait (s) after any downshift.
pub const DRIVE_DOWNSHIFT_AFTER_DOWNSHIFT_S: f64 = 0.5;
/// The driven wheels' slip ratio over which they count as spinning (the box's own).
const DRIVE_DOWNSHIFT_SPIN: f64 = 0.14;
/// [derived] A lifting car is in a corner, not on a straight, over this side acceleration (g): above a 3.5 m lane change
/// in 2 s, which reaches 0.49-0.66 g (seven cars at 100 and 200 km/h, flat ground). Straight running has no side force,
/// over a crest either.
const DRIVE_DOWNSHIFT_CORNER_G: f64 = 0.7;
/// [derived] Or sliding over this body slide, the tangent of 3 degrees, whatever the side force: about twice the most
/// that lane change reached (1.6 degrees); straight running stays under 0.01.
const DRIVE_DOWNSHIFT_SLIDE_TAN: f64 = 0.052_407_779_283_041_2;
/// [guess] A corner or slide still counts for this long (s) after the car is last over either line, so a dip between two
/// parts of a corner, or a slide swinging from one side to the other, lets no gear through.
const DRIVE_DOWNSHIFT_CORNER_HOLD_S: f64 = 0.5;

fn sign(x: f64) -> f64 {
    if x > 0.0 {
        1.0
    } else if x < 0.0 {
        -1.0
    } else {
        x
    }
}

fn clamp01(v: f64) -> f64 {
    js::clamp(v, 0.0, 1.0)
}

fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

fn lerp_inv_sat(v: f64, a: f64, b: f64) -> f64 {
    clamp01((v - a) / (b - a))
}

fn signed_pow(x: f64, y: f64) -> f64 {
    sign(x) * js::pow(x.abs(), y)
}

/// A dial's whole position, `lo..=12` (`clamp(Math.round(v), lo, 12)`).
fn dial(v: f64, lo: f64) -> f64 {
    js::clamp(js::round(v), lo, 12.0)
}

/// `clampEased`: clamp with quadratic easing into the bounds over `window` (a share of the range).
fn clamp_eased(v: f64, lo: f64, hi: f64, window: f64) -> f64 {
    let w = window * (hi - lo);
    let half = w * 0.5;
    if v < lo - half {
        return lo;
    }
    if v > hi + half {
        return hi;
    }
    if v < lo + half {
        let t = (v - (lo - half)) / w;
        return lo + t * t * half;
    }
    if v > hi - half {
        let t = (v - (hi - half) - w) / w;
        return hi - t * t * half;
    }
    v
}

// ---------------------------------------------------------------------------------------------------------------------
// Settings

/// One device's assist as the assist uses it (`DeviceAssistResolved`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DeviceAssist {
    pub self_steer_response: f64,
    pub damping_strength: f64,
    pub max_self_steer_angle_deg: f64,
    pub max_dynamic_limit_reduction: f64,
    pub countersteer_response: f64,
    pub target_slip: f64,
    pub rate_increase_with_speed: f64,
}

/// One device's sliders (`DeviceAssistTuning`), each held to its range (`sanitizeAssistTuning`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DeviceAssistTuning {
    pub self_steer_strength: f64,
    pub damping_strength: f64,
    pub speed_sensitivity: f64,
    pub slip_limit_margin: f64,
    pub max_self_steer_angle_deg: f64,
}

/// The keyboard's self-steer slider when the player leaves it unset, on V4 only: 0.7, not the slider's 0.5. Once a key
/// is let go the self-steer is the car's only countersteer, and on V4's tyres a car running past the peak at its real
/// weight (the Porsche 934 RSR at its Group 4 1195 kg, held at 180 km/h) needs 0.7 to come back straight; across the
/// fleet 0.7 fails no held turn and costs at most 1 % of the steady yaw on turn-in.
pub const V4_KEYBOARD_SELF_STEER_STRENGTH: f64 = 0.7;

impl Default for DeviceAssistTuning {
    fn default() -> Self {
        Self { self_steer_strength: 0.5, damping_strength: 0.5, speed_sensitivity: 0.5, slip_limit_margin: 0.0, max_self_steer_angle_deg: 25.0 }
    }
}

impl DeviceAssistTuning {
    fn sanitized(self) -> Self {
        let s = |v: f64, lo: f64, hi: f64, d: f64| if v.is_finite() { js::min(hi, js::max(lo, v)) } else { d };
        let d = Self::default();
        Self {
            self_steer_strength: s(self.self_steer_strength, 0.0, 1.0, d.self_steer_strength),
            damping_strength: s(self.damping_strength, 0.0, 1.0, d.damping_strength),
            speed_sensitivity: s(self.speed_sensitivity, 0.0, 1.0, d.speed_sensitivity),
            slip_limit_margin: s(self.slip_limit_margin, -0.25, 0.03, d.slip_limit_margin),
            max_self_steer_angle_deg: s(self.max_self_steer_angle_deg, 5.0, 30.0, d.max_self_steer_angle_deg),
        }
    }

    /// `deviceAssistTuning`: the sliders as the assist's coefficients.
    #[must_use]
    pub fn resolve(self, keyboard: bool) -> DeviceAssist {
        let t = self.sanitized();
        let (s, d, spd) = (t.self_steer_strength, t.damping_strength, t.speed_sensitivity);
        DeviceAssist {
            rate_increase_with_speed: (1.0 - spd) * 0.2 - if keyboard { 0.35 } else { 0.1 },
            self_steer_response: s * 0.5 + 0.12,
            damping_strength: d * 0.5 + 0.12,
            max_self_steer_angle_deg: t.max_self_steer_angle_deg,
            max_dynamic_limit_reduction: 3.0 * s + 3.5,
            countersteer_response: (1.0 - s) * 0.2 + 0.1,
            target_slip: js::max(
                MIN_ASSIST_TARGET_SLIP,
                js::min(MAX_ASSIST_TARGET_SLIP, BASE_ASSIST_TARGET_SLIP - (s - 0.5) * 0.04 + t.slip_limit_margin),
            ),
        }
    }
}

/// The controller's assist and stick rate.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ControllerAssist {
    pub assist: DeviceAssist,
    /// Stick smoothing rate multiplier (`PAD_SENSITIVITY.default.steeringRate` is 1).
    pub steering_rate: f64,
    /// Yaw steadying, 0..1 (0: none, today's): a steer correction against the swing of the yaw rate at speed, which a
    /// thumb on a stick cannot give the way hands on a wheel do. Zero in a steady corner.
    pub pad_yaw_steady: f64,
    /// How much quicker the stick's smoother returns toward centre than it turns in (1: the same, today's).
    pub pad_return_ratio: f64,
    /// 0..1 (0: none, today's): in a slide the stick is a hand on a real wheel. Let go, the front wheels turn to where
    /// their axle travels, as caster turns them, up to the assist's `max_self_steer_angle_deg` (below 1: that share of
    /// the way there from the self-steer's own angle); held full into the turn at a donut's speed, they reach full lock.
    pub pad_free_wheel: f64,
    /// Opt out of progressive recovery for the V4 pad comparison.
    pub pad_pure: bool,
    /// Explicit opt-in trial override for the controller's front peak-slip target (`None`: normal `assist.target_slip`,
    /// clamped to [`MAX_ASSIST_TARGET_SLIP`]).
    pub pad_target_slip: Option<f64>,
}

/// The keyboard's assist and ramp scales (`keyboardRampScales`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct KeyboardAssist {
    pub assist: DeviceAssist,
    pub rise_scale: f64,
    pub return_scale: f64,
    pub sensitivity: f64,
}

/// A car's keyboard steering curve (`KeyboardSteerProfile`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct KeyboardSteerProfile {
    pub low_speed_rate: f64,
    pub high_speed_rate: f64,
    pub return_rate: f64,
}

/// `DEFAULT_KEYBOARD_STEER`: a car without a curve of its own.
pub const DEFAULT_KEYBOARD_STEER: KeyboardSteerProfile = KeyboardSteerProfile { low_speed_rate: 1.18, high_speed_rate: 0.78, return_rate: 1.1 };

impl KeyboardSteerProfile {
    /// `keyboardSteerSpeedRate`: the steer-in speed at `speed_ms`, eased geometrically between its two rates.
    #[must_use]
    pub fn speed_rate(&self, speed_ms: f64) -> f64 {
        let (lo, hi) = (self.low_speed_rate, self.high_speed_rate);
        #[allow(clippy::float_cmp)]
        if lo == hi {
            return lo;
        }
        let u = js::min(1.0, js::max(0.0, (speed_ms - KB_LOW_SPEED_MS) / (KB_HIGH_SPEED_MS - KB_LOW_SPEED_MS)));
        let s = u * u * (3.0 - 2.0 * u);
        lo * js::pow(hi / lo, s)
    }
}

/// `keyboardRampScales`: ramp speeds for the player's ramp times and sensitivity.
#[must_use]
pub fn keyboard_ramp_scales(rise_s: f64, return_s: f64, sensitivity: f64) -> (f64, f64, f64) {
    let scale = |def: f64, s: f64| if s.is_finite() && s > 0.0 { def / s } else { 1.0 };
    let sens = if sensitivity.is_finite() { js::min(KB_STEER_SENSITIVITY_MAX, js::max(KB_STEER_SENSITIVITY_MIN, sensitivity)) } else { 1.0 };
    (scale(KB_STEER_RISE_S, rise_s), scale(KB_STEER_RETURN_S, return_s), sens)
}

/// The TC and ABS controllers' gains (`AidControlProfile`, defaults `DEFAULT_AID_CONTROL`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AidControl {
    pub tc_stage_a_slip: f64,
    pub tc_stage_a_cut: f64,
    pub tc_stage_b_slope: f64,
    pub tc_stage_b_slope_tc2: f64,
    pub tc_floor: f64,
    pub tc_floor_per_tc2: f64,
    pub tc_slip_max_weight: f64,
    pub tc_slip_mean_weight: f64,
    pub tc_release_share: f64,
    /// `{gain, from}`.
    pub tc_wet_slide: [f64; 2],
    pub abs_gain: f64,
    /// The least pressure the valve leaves a wheel: low enough that the lightest wheel can be let back to its peak (the
    /// AI's ABS has its own, for the same reason). Scaled down by grip in the wet
    pub abs_floor: f64,
    pub abs_apply_share: f64,
    pub abs_release_share: f64,
    pub abs_anticipation_s: f64,
}

impl Default for AidControl {
    fn default() -> Self {
        Self {
            tc_stage_a_slip: 0.03,
            tc_stage_a_cut: 0.25,
            tc_stage_b_slope: 1.6,
            tc_stage_b_slope_tc2: 3.2,
            tc_floor: 0.18,
            tc_floor_per_tc2: 0.011,
            tc_slip_max_weight: 0.65,
            tc_slip_mean_weight: 0.35,
            tc_release_share: 0.24,
            tc_wet_slide: [0.22, 0.45],
            abs_gain: 12.5,
            abs_floor: 0.08,
            abs_apply_share: 0.65,
            abs_release_share: 0.16,
            abs_anticipation_s: 0.016,
        }
    }
}

/// The car's electronics as the driver's TC and ABS read them (`CarElectronicsProfile`, defaults
/// `F12026_ELECTRONICS`).
#[derive(Clone, Debug, PartialEq)]
pub struct Electronics {
    /// The driver's twelve TC1 slip targets, most intrusive first; `None`: built from the car's own dry peak drive slip
    /// (`tcLevelsForPeak`). V3's aim; V4 aims by its own tyre's live peak.
    pub tc_levels: Option<[f64; 12]>,
    /// TC 1 as a share of the peak (`tc1PeakShare`; `None`: 2).
    pub tc1_peak_share: Option<f64>,
    /// The car's own ABS table, the autopilot's: kept, not read by the driver's ABS.
    pub abs_levels: Option<[f64; 12]>,
    pub tc_rate_hz: f64,
    pub abs_rate_hz: f64,
    /// `{gain, exponent, floor}`.
    pub tc_lateral_tightening: [f64; 3],
    /// `{gain, from}`.
    pub tc_dry_rear_slide: Option<[f64; 2]>,
    /// `{full_at_rim_deg, floor}`.
    pub tc_steer_tightening: Option<[f64; 2]>,
    /// `{gain, deadband_rad, floor}`.
    pub abs_rear_slip_angle_guard: [f64; 3],
    pub control: AidControl,
    /// A road car's TC (`tcStyle: 'road'`).
    pub tc_style_road: bool,
}

impl Default for Electronics {
    fn default() -> Self {
        Self {
            tc_levels: None,
            tc1_peak_share: None,
            abs_levels: None,
            tc_rate_hz: 130.0,
            abs_rate_hz: 240.0,
            tc_lateral_tightening: [0.14, 1.3, 0.42],
            tc_dry_rear_slide: None,
            tc_steer_tightening: None,
            abs_rear_slip_angle_guard: [1.4, 0.03, 0.72],
            control: AidControl::default(),
            tc_style_road: false,
        }
    }
}

/// The player's driver layer for one car.
#[derive(Clone, Debug, PartialEq)]
pub struct DriverAidsConfig {
    /// Off: the car drives on the raw inputs, and nothing below is read.
    pub enabled: bool,
    /// The controller's stick goes through the assist (`gamepadAssistEnabled`); the keys always do.
    pub gamepad_assist: bool,
    /// TC1 (0 off..12), TC2 (1..12), the slip-angle dial (0..12; `None`: TC1's) and ABS (0 off..12).
    pub tc_level: f64,
    pub tc2_level: f64,
    pub tc_slip_angle_level: Option<f64>,
    pub abs_level: f64,
    /// Set onto the car when given.
    pub auto_shift: Option<bool>,
    pub auto_clutch: Option<bool>,
    pub rim_speed_deg_s: f64,
    /// Rim angle per road-wheel angle: the rim's lock is the config's `maxRoadWheelDeg` × this, unless `rim_lock_deg`.
    pub steer_ratio: f64,
    pub rim_lock_deg: Option<f64>,
    pub pad_lateral_mu: f64,
    /// The real car races on TC / ABS of its own (`assistDials.pro.tcLevel > 0`, `.absLevel > 0`).
    pub factory_tc: bool,
    pub factory_abs: bool,
    pub endurance_abs_maps: bool,
    pub tc_slip_angle_dial: bool,
    pub electronics: Electronics,
    pub controller: ControllerAssist,
    pub keyboard: KeyboardAssist,
    /// The car's keyboard curve (`None`: `DEFAULT_KEYBOARD_STEER`).
    pub keyboard_steer: Option<KeyboardSteerProfile>,
    /// The keyboard's sliders when its self-steer was left unset (the flat form without
    /// `keyboard_tuning.self_steer_strength`, or no JSON): on a V4 car the keyboard assist is resolved from these with
    /// [`V4_KEYBOARD_SELF_STEER_STRENGTH`]. `None` when the player set it, or the web's form sent the assist resolved.
    pub keyboard_unset_self_steer: Option<DeviceAssistTuning>,
}

impl Default for DriverAidsConfig {
    fn default() -> Self {
        let t = DeviceAssistTuning::default();
        Self {
            enabled: false,
            gamepad_assist: true,
            tc_level: 0.0,
            tc2_level: 1.0,
            tc_slip_angle_level: None,
            abs_level: 0.0,
            auto_shift: None,
            auto_clutch: None,
            rim_speed_deg_s: DRIVER_RIM_SPEED_DEG_S,
            steer_ratio: DEFAULT_RIM_STEER_RATIO,
            rim_lock_deg: None,
            pad_lateral_mu: DEFAULT_PAD_LATERAL_MU,
            factory_tc: true,
            factory_abs: true,
            endurance_abs_maps: false,
            tc_slip_angle_dial: false,
            electronics: Electronics::default(),
            controller: ControllerAssist { assist: t.resolve(false), steering_rate: 1.0, pad_yaw_steady: 0.0, pad_return_ratio: 1.0, pad_free_wheel: 0.0, pad_pure: false, pad_target_slip: None },
            keyboard: KeyboardAssist { assist: t.resolve(true), rise_scale: 1.0, return_scale: 1.0, sensitivity: 1.0 },
            keyboard_steer: None,
            keyboard_unset_self_steer: Some(t),
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// JSON

/// A JSON object read field by field, naming the path in its errors.
struct Obj<'a> {
    map: Option<&'a Map<String, Value>>,
    path: String,
}

impl<'a> Obj<'a> {
    fn of(v: &'a Value, path: &str) -> Result<Self, String> {
        match v {
            Value::Object(m) => Ok(Self { map: Some(m), path: path.to_owned() }),
            _ => Err(format!("{path} is not an object")),
        }
    }

    fn get(&self, key: &str) -> Option<&'a Value> {
        self.map.and_then(|m| m.get(key)).filter(|v| !v.is_null())
    }

    fn has(&self, key: &str) -> bool {
        self.get(key).is_some()
    }

    fn at(&self, key: &str) -> String {
        format!("{}.{key}", self.path)
    }

    fn num(&self, key: &str) -> Result<Option<f64>, String> {
        match self.get(key) {
            None => Ok(None),
            Some(v) => v.as_f64().filter(|x| x.is_finite()).map(Some).ok_or_else(|| format!("{} is not a finite number", self.at(key))),
        }
    }

    fn num_or(&self, key: &str, d: f64) -> Result<f64, String> {
        Ok(self.num(key)?.unwrap_or(d))
    }

    fn flag(&self, key: &str) -> Result<Option<bool>, String> {
        match self.get(key) {
            None => Ok(None),
            Some(Value::Bool(b)) => Ok(Some(*b)),
            Some(_) => Err(format!("{} is not a bool", self.at(key))),
        }
    }

    fn obj(&self, key: &str) -> Result<Option<Obj<'a>>, String> {
        self.get(key).map(|v| Obj::of(v, &self.at(key))).transpose()
    }

    fn twelve(&self, key: &str) -> Result<Option<[f64; 12]>, String> {
        match self.get(key) {
            None => Ok(None),
            Some(Value::Array(a)) if a.len() == 12 => {
                let mut out = [0.0; 12];
                for (o, x) in out.iter_mut().zip(a) {
                    *o = x.as_f64().filter(|n| n.is_finite() && *n >= 0.0).ok_or_else(|| format!("{} holds a value that is not a slip", self.at(key)))?;
                }
                Ok(Some(out))
            }
            Some(_) => Err(format!("{} is not twelve numbers", self.at(key))),
        }
    }
}

/// The resolved assist of a device (`controller` / `keyboard` of the web's JSON), on top of `base`.
fn resolved_assist(o: &Obj<'_>, base: DeviceAssist) -> Result<DeviceAssist, String> {
    Ok(DeviceAssist {
        self_steer_response: o.num_or("self_steer_response", base.self_steer_response)?,
        damping_strength: o.num_or("damping_strength", base.damping_strength)?,
        max_self_steer_angle_deg: o.num_or("max_self_steer_angle_deg", base.max_self_steer_angle_deg)?,
        max_dynamic_limit_reduction: o.num_or("max_dynamic_limit_reduction", base.max_dynamic_limit_reduction)?,
        countersteer_response: o.num_or("countersteer_response", base.countersteer_response)?,
        target_slip: o.num_or("target_slip", base.target_slip)?,
        rate_increase_with_speed: o.num_or("rate_increase_with_speed", base.rate_increase_with_speed)?,
    })
}

/// A device's sliders (`keyboard_tuning` / `pad_tuning` of the flat JSON).
fn slider_tuning(o: &Obj<'_>) -> Result<DeviceAssistTuning, String> {
    let d = DeviceAssistTuning::default();
    Ok(DeviceAssistTuning {
        self_steer_strength: o.num_or("self_steer_strength", d.self_steer_strength)?,
        damping_strength: o.num_or("damping_strength", d.damping_strength)?,
        speed_sensitivity: o.num_or("speed_sensitivity", d.speed_sensitivity)?,
        slip_limit_margin: o.num_or("slip_limit_margin", d.slip_limit_margin)?,
        max_self_steer_angle_deg: o.num_or("max_self_steer_angle_deg", d.max_self_steer_angle_deg)?,
    })
}

fn keyboard_curve(o: &Obj<'_>) -> Result<KeyboardSteerProfile, String> {
    let d = DEFAULT_KEYBOARD_STEER;
    let p = KeyboardSteerProfile {
        low_speed_rate: o.num_or("low_speed_rate", d.low_speed_rate)?,
        high_speed_rate: o.num_or("high_speed_rate", d.high_speed_rate)?,
        return_rate: o.num_or("return_rate", d.return_rate)?,
    };
    if !(p.low_speed_rate > 0.0 && p.high_speed_rate > 0.0 && p.return_rate > 0.0) {
        return Err(format!("{}: keyboard rates must be positive", o.path));
    }
    Ok(p)
}

/// The electronics fields shared by both shapes (the web's `car.electronics`, the flat top level).
fn electronics_of(o: &Obj<'_>, e: &mut Electronics) -> Result<(), String> {
    if let Some(t) = o.twelve("tc_levels")? {
        e.tc_levels = Some(t);
    }
    if let Some(t) = o.twelve("abs_levels")? {
        e.abs_levels = Some(t);
    }
    e.tc1_peak_share = o.num("tc1_peak_share")?.or(e.tc1_peak_share);
    e.tc_rate_hz = o.num_or("tc_rate_hz", e.tc_rate_hz)?;
    e.abs_rate_hz = o.num_or("abs_rate_hz", e.abs_rate_hz)?;
    if let Some(t) = o.obj("tc_lateral_tightening")? {
        let d = e.tc_lateral_tightening;
        e.tc_lateral_tightening = [t.num_or("gain", d[0])?, t.num_or("exponent", d[1])?, t.num_or("floor", d[2])?];
    }
    if let Some(t) = o.obj("tc_dry_rear_slide")? {
        e.tc_dry_rear_slide = Some([t.num_or("gain", 0.0)?, t.num_or("from", 0.0)?]);
    }
    if let Some(t) = o.obj("tc_steer_tightening")? {
        let full = t.num_or("full_at_rim_deg", 90.0)?;
        if !(full > 0.0) {
            return Err(format!("{}.full_at_rim_deg must be positive", t.path));
        }
        e.tc_steer_tightening = Some([full, t.num_or("floor", 1.0)?]);
    }
    if let Some(t) = o.obj("abs_rear_slip_angle_guard")? {
        let d = e.abs_rear_slip_angle_guard;
        e.abs_rear_slip_angle_guard = [t.num_or("gain", d[0])?, t.num_or("deadband_rad", d[1])?, t.num_or("floor", d[2])?];
    }
    if let Some(c) = o.obj("control")? {
        let d = e.control;
        let wet = match c.obj("tc_wet_slide")? {
            Some(w) => [w.num_or("gain", d.tc_wet_slide[0])?, w.num_or("from", d.tc_wet_slide[1])?],
            None => d.tc_wet_slide,
        };
        e.control = AidControl {
            tc_stage_a_slip: c.num_or("tc_stage_a_slip", d.tc_stage_a_slip)?,
            tc_stage_a_cut: c.num_or("tc_stage_a_cut", d.tc_stage_a_cut)?,
            tc_stage_b_slope: c.num_or("tc_stage_b_slope", d.tc_stage_b_slope)?,
            tc_stage_b_slope_tc2: c.num_or("tc_stage_b_slope_tc2", d.tc_stage_b_slope_tc2)?,
            tc_floor: c.num_or("tc_floor", d.tc_floor)?,
            tc_floor_per_tc2: c.num_or("tc_floor_per_tc2", d.tc_floor_per_tc2)?,
            tc_slip_max_weight: c.num_or("tc_slip_max_weight", d.tc_slip_max_weight)?,
            tc_slip_mean_weight: c.num_or("tc_slip_mean_weight", d.tc_slip_mean_weight)?,
            tc_release_share: c.num_or("tc_release_share", d.tc_release_share)?,
            tc_wet_slide: wet,
            abs_gain: c.num_or("abs_gain", d.abs_gain)?,
            abs_floor: c.num_or("abs_floor", d.abs_floor)?,
            abs_apply_share: c.num_or("abs_apply_share", d.abs_apply_share)?,
            abs_release_share: c.num_or("abs_release_share", d.abs_release_share)?,
            abs_anticipation_s: c.num_or("abs_anticipation_s", d.abs_anticipation_s)?,
        };
    }
    match o.get("tc_style") {
        None => {}
        Some(Value::String(s)) if s == "road" => e.tc_style_road = true,
        Some(Value::String(s)) if s == "race" => e.tc_style_road = false,
        Some(_) => return Err(format!("{} is not \"race\" or \"road\"", o.at("tc_style"))),
    }
    if let Some(b) = o.flag("tc_style_road")? {
        e.tc_style_road = b;
    }
    if !(e.tc_rate_hz > 0.0 && e.abs_rate_hz > 0.0) {
        return Err(format!("{}: the TC and ABS rates must be positive", o.path));
    }
    Ok(())
}

impl DriverAidsConfig {
    /// The driver layer from its JSON (see the module docs for both shapes).
    ///
    /// # Errors
    /// Text that is not JSON, a top level that is not an object, a web JSON of another version, or a field of the
    /// wrong type or out of its range (a message naming it).
    pub fn from_json_str(json: &str) -> Result<Self, String> {
        let v: Value = lc_sim::serde_json::from_str(json).map_err(|e| format!("driver aids: {e}"))?;
        let top = Obj::of(&v, "driver_aids")?;
        let mut c = Self::default();
        if ["version", "levels", "steering", "car"].iter().any(|k| top.has(k)) {
            c.read_web(&top)?;
        } else {
            c.read_flat(&top)?;
        }
        c.tc_level = dial(c.tc_level, 0.0);
        c.tc2_level = dial(c.tc2_level, 1.0);
        c.abs_level = dial(c.abs_level, 0.0);
        c.tc_slip_angle_level = c.tc_slip_angle_level.map(|l| dial(l, 0.0));
        if !(c.rim_speed_deg_s > 0.0 && c.steer_ratio > 0.0 && c.rim_lock_deg.is_none_or(|l| l > 0.0) && c.pad_lateral_mu > 0.0) {
            return Err("driver aids: the rim speed, steering ratio, rim lock and pad grip must be positive".to_owned());
        }
        if !((0.0..=1.0).contains(&c.controller.pad_yaw_steady) && c.controller.pad_return_ratio > 0.0 && c.controller.pad_return_ratio.is_finite()) {
            return Err("driver aids: pad_yaw_steady must be 0..1 and pad_return_ratio positive".to_owned());
        }
        if !(0.0..=1.0).contains(&c.controller.pad_free_wheel) {
            return Err("driver aids: pad_free_wheel must be 0..1".to_owned());
        }
        if let Some(target_slip) = c.controller.pad_target_slip
            && !(MIN_ASSIST_TARGET_SLIP..=MAX_PAD_TRIAL_TARGET_SLIP).contains(&target_slip)
        {
            return Err("driver aids: pad_target_slip must be 0.55..0.95".to_owned());
        }
        Ok(c)
    }

    fn read_web(&mut self, top: &Obj<'_>) -> Result<(), String> {
        let version = top.num_or("version", DRIVER_AIDS_VERSION)?;
        #[allow(clippy::float_cmp)]
        if version != DRIVER_AIDS_VERSION {
            return Err(format!("driver aids: version {version}, this sim reads {DRIVER_AIDS_VERSION}"));
        }
        self.enabled = top.flag("enabled")?.unwrap_or(true);
        self.auto_shift = top.flag("auto_shift")?;
        self.auto_clutch = top.flag("auto_clutch")?;
        if let Some(l) = top.obj("levels")? {
            self.tc_level = l.num_or("tc", self.tc_level)?;
            self.tc2_level = l.num_or("tc2", self.tc2_level)?;
            self.tc_slip_angle_level = l.num("tc_slip_angle")?.or(self.tc_slip_angle_level);
            self.abs_level = l.num_or("abs", self.abs_level)?;
        }
        if let Some(s) = top.obj("steering")? {
            self.gamepad_assist = s.flag("gamepad_assist")?.unwrap_or(self.gamepad_assist);
            self.rim_speed_deg_s = s.num_or("rim_speed_deg_s", self.rim_speed_deg_s)?;
            self.steer_ratio = s.num_or("steer_ratio", self.steer_ratio)?;
            self.rim_lock_deg = s.num("rim_lock_deg")?.or(self.rim_lock_deg);
            if let Some(p) = s.obj("controller")? {
                self.controller = ControllerAssist {
                    assist: resolved_assist(&p, self.controller.assist)?,
                    steering_rate: p.num_or("steering_rate", self.controller.steering_rate)?,
                    pad_yaw_steady: p.num_or("pad_yaw_steady", self.controller.pad_yaw_steady)?,
                    pad_return_ratio: p.num_or("pad_return_ratio", self.controller.pad_return_ratio)?,
                    pad_free_wheel: p.num_or("pad_free_wheel", self.controller.pad_free_wheel)?,
                    pad_pure: p.flag("pad_pure")?.unwrap_or(false),
                    pad_target_slip: p.num("pad_target_slip")?.or(self.controller.pad_target_slip),
                };
            }
            if let Some(k) = s.obj("keyboard")? {
                self.keyboard_unset_self_steer = None;
                self.keyboard = KeyboardAssist {
                    assist: resolved_assist(&k, self.keyboard.assist)?,
                    rise_scale: k.num_or("rise_scale", self.keyboard.rise_scale)?,
                    return_scale: k.num_or("return_scale", self.keyboard.return_scale)?,
                    sensitivity: k.num_or("sensitivity", self.keyboard.sensitivity)?,
                };
            }
            if let Some(k) = s.obj("keyboard_steer")? {
                self.keyboard_steer = Some(keyboard_curve(&k)?);
            }
        }
        if let Some(car) = top.obj("car")? {
            self.endurance_abs_maps = car.flag("endurance_abs_maps")?.unwrap_or(false);
            self.tc_slip_angle_dial = car.flag("tc_slip_angle_dial")?.unwrap_or(false);
            self.pad_lateral_mu = car.num_or("pad_lateral_mu", self.pad_lateral_mu)?;
            // The real car's own aids: its Pro preset's dials, or the flags the serializer writes
            if let Some(pro) = car.obj("assist_dials")?.map(|d| d.obj("pro")).transpose()?.flatten() {
                if let Some(tc) = pro.num("tc_level")? {
                    self.factory_tc = tc > 0.0;
                }
                if let Some(abs) = pro.num("abs_level")? {
                    self.factory_abs = abs > 0.0;
                }
            }
            self.factory_tc = car.flag("factory_tc")?.unwrap_or(self.factory_tc);
            self.factory_abs = car.flag("factory_abs")?.unwrap_or(self.factory_abs);
            if let Some(e) = car.obj("electronics")? {
                electronics_of(&e, &mut self.electronics)?;
            }
        }
        Ok(())
    }

    fn read_flat(&mut self, top: &Obj<'_>) -> Result<(), String> {
        self.enabled = top.flag("enabled")?.unwrap_or(false);
        self.gamepad_assist = top.flag("steering_assist_enabled")?.unwrap_or(self.gamepad_assist);
        self.tc_level = top.num_or("tc_level", self.tc_level)?;
        self.tc2_level = top.num_or("tc2_level", self.tc2_level)?;
        self.tc_slip_angle_level = top.num("tc_slip_angle_level")?;
        self.abs_level = top.num_or("abs_level", self.abs_level)?;
        self.auto_shift = top.flag("auto_shift")?;
        self.auto_clutch = top.flag("auto_clutch")?;
        self.rim_lock_deg = top.num("rim_lock_deg")?;
        self.steer_ratio = top.num_or("steer_ratio", self.steer_ratio)?;
        self.rim_speed_deg_s = top.num_or("rim_speed_deg_s", self.rim_speed_deg_s)?;
        self.pad_lateral_mu = top.num_or("pad_lateral_mu", self.pad_lateral_mu)?;
        self.factory_tc = !top.flag("is_non_factory_tc")?.unwrap_or(false);
        self.factory_abs = !top.flag("is_non_factory_abs")?.unwrap_or(false);
        self.tc_slip_angle_dial = top.flag("tc_slip_angle_dial")?.unwrap_or(false);
        self.endurance_abs_maps = top.flag("endurance_abs_maps")?.unwrap_or(false);
        electronics_of(top, &mut self.electronics)?;
        // The keyboard: the sliders, then the ramp (the player's times, or the scales outright), then the car's curve
        let kt = top.obj("keyboard_tuning")?;
        let ks = top.obj("keyboard_steer")?;
        let kb_sliders = kt.as_ref().map(slider_tuning).transpose()?.unwrap_or_default();
        self.keyboard_unset_self_steer = if kt.as_ref().is_some_and(|t| t.has("self_steer_strength")) { None } else { Some(kb_sliders) };
        let mut kb = KeyboardAssist { assist: kb_sliders.resolve(true), ..self.keyboard };
        if let Some(s) = ks.as_ref() {
            let (rise, ret, _) = keyboard_ramp_scales(s.num_or("base_rise_s", KB_STEER_RISE_S)?, s.num_or("base_return_s", KB_STEER_RETURN_S)?, 1.0);
            kb.rise_scale = rise;
            kb.return_scale = ret;
            if let Some(c) = s.obj("curve")? {
                self.keyboard_steer = Some(keyboard_curve(&c)?);
            }
        }
        if let Some(t) = kt.as_ref() {
            kb.rise_scale = t.num_or("rise_scale", kb.rise_scale)?;
            kb.return_scale = t.num_or("return_scale", kb.return_scale)?;
            kb.sensitivity = keyboard_ramp_scales(1.0, 1.0, t.num_or("sensitivity", 1.0)?).2;
        }
        self.keyboard = kb;
        let pt = top.obj("pad_tuning")?;
        self.controller = ControllerAssist {
            assist: pt.as_ref().map(slider_tuning).transpose()?.unwrap_or_default().resolve(false),
            steering_rate: pt.as_ref().map(|p| p.num_or("steering_rate", 1.0)).transpose()?.unwrap_or(1.0),
            pad_yaw_steady: pt.as_ref().map(|p| p.num_or("pad_yaw_steady", 0.0)).transpose()?.unwrap_or(0.0),
            pad_return_ratio: pt.as_ref().map(|p| p.num_or("pad_return_ratio", 1.0)).transpose()?.unwrap_or(1.0),
            pad_free_wheel: pt.as_ref().map(|p| p.num_or("pad_free_wheel", 0.0)).transpose()?.unwrap_or(0.0),
            pad_pure: pt.as_ref().map(|p| p.flag("pad_pure")).transpose()?.flatten().unwrap_or(false),
            pad_target_slip: pt.as_ref().map(|p| p.num("pad_target_slip")).transpose()?.flatten(),
        };
        Ok(())
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The steering assist

/// `SmoothTowards`: toward a target at a rate proportional to the distance left, blended with a constant rate by
/// `linearity` (rates per second over the range).
#[derive(Clone, Copy, Debug, PartialEq)]
struct SmoothTowards {
    state: f64,
    rate: f64,
    linearity: f64,
    range: f64,
    start: f64,
}

impl SmoothTowards {
    const fn new(rate: f64, linearity: f64, min: f64, max: f64, start: f64) -> Self {
        Self { state: start, rate, linearity, range: max - min, start }
    }

    fn get(&mut self, target: f64, dt: f64, rate_mult: f64) -> f64 {
        let lin2 = self.linearity * self.linearity;
        let rate = ((self.rate * rate_mult) / (1.0 - 1.0 / (lin2 + 1.0 / 0.75))) * 0.5;
        let diff = ((target - self.state) / self.range).abs();
        let adjusted = (diff * (1.0 - lin2) + lin2) * rate;
        self.state += sign(target - self.state) * js::min(diff, dt * adjusted) * self.range;
        self.state
    }

    fn reset(&mut self) {
        self.state = self.start;
    }
}

/// The tyres' slip per axle as the assist reads it (`AxleSlipSample`, the fields the assist uses).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct AxleSlip {
    pub front_slip_deg: f64,
    pub front_nd_slip: f64,
    pub rear_nd_slip: f64,
    /// The rears' peak slip angle (0: not known, the fronts' stands in)
    pub rear_peak_deg: f64,
    pub front_slip_ratio_abs: f64,
    pub front_on_road: bool,
    pub front_grounded: bool,
}

/// `axleSlip` of the car's four tyres.
fn axle_slip(v: &VehiclePhysics) -> AxleSlip {
    let w = &v.wheels;
    let load = |i: usize| if w[i].grounded { js::max(0.0, w[i].fz) } else { 0.0 };
    let weighted = |a: f64, b: f64, wa: f64, wb: f64| {
        let s = wa + wb;
        if s > 1e-6 { (a * wa + b * wb) / s } else { 0.5 * (a + b) }
    };
    let on_road = |i: usize| matches!(w[i].ground.surface, SurfaceKind::Road | SurfaceKind::Pitlane);
    let (lfl, lfr, lrl, lrr) = (load(0), load(1), load(2), load(3));
    AxleSlip {
        front_slip_deg: weighted(w[0].slip_angle_rad.abs(), w[1].slip_angle_rad.abs(), lfl, lfr) * RAD2DEG,
        front_nd_slip: weighted(w[0].slip_of_peak, w[1].slip_of_peak, lfl, lfr),
        rear_nd_slip: weighted(w[2].slip_of_peak, w[3].slip_of_peak, lrl, lrr),
        rear_peak_deg: weighted(w[2].peak_slip_angle_rad, w[3].peak_slip_angle_rad, lrl, lrr) * RAD2DEG,
        front_slip_ratio_abs: js::max(w[0].slip_ratio.abs(), w[1].slip_ratio.abs()),
        front_on_road: on_road(0) && on_road(1),
        front_grounded: lfl > 1.0 || lfr > 1.0,
    }
}

/// `PeakSlipEstimator`: the fronts' peak slip angle, learned while cornering.
#[derive(Clone, Copy, Debug, PartialEq)]
struct PeakSlipEstimator {
    smoother: SmoothTowards,
    base_deg: f64,
    fast_learning_s: f64,
}

impl PeakSlipEstimator {
    const fn new() -> Self {
        Self { smoother: SmoothTowards::new(0.12, 0.05, 0.0, 15.0, 0.0), base_deg: f64::NAN, fast_learning_s: 0.0 }
    }

    fn update(&mut self, base_deg: f64, slip: &AxleSlip, initial: f64, fwd_ms: f64, dt: f64) -> f64 {
        if !((base_deg - self.base_deg).abs() < 1e-6) {
            self.base_deg = base_deg;
            self.smoother.state = base_deg;
            self.fast_learning_s = 0.0;
        }
        self.learn(slip, initial, fwd_ms, dt);
        self.smoother.state
    }

    // Carry the learned offset across load transfer. A poor sample can shift the
    // live estimate by at most 15%, even after a long sustained turn.
    fn update_live(&mut self, base_deg: f64, slip: &AxleSlip, initial: f64, fwd_ms: f64, dt: f64) -> f64 {
        let offset = if self.base_deg.is_finite() { self.smoother.state - self.base_deg } else { 0.0 };
        self.base_deg = base_deg;
        self.smoother.state = base_deg + offset;
        self.learn(slip, initial, fwd_ms, dt);
        self.smoother.state = js::clamp(self.smoother.state, 0.85 * base_deg, 1.15 * base_deg);
        self.smoother.state
    }

    fn learn(&mut self, slip: &AxleSlip, initial: f64, fwd_ms: f64, dt: f64) {
        if slip.front_nd_slip > 0.25
            && slip.front_nd_slip < 1.5
            && fwd_ms > 8.0
            && slip.rear_nd_slip > 0.1
            && slip.rear_nd_slip < 1.5
            && slip.front_on_road
            && slip.front_grounded
            && initial.abs() > 0.6
            && slip.front_slip_ratio_abs < 0.03
        {
            let mut rate_mult = 1.0;
            if self.fast_learning_s < 1.5 {
                self.fast_learning_s += dt;
                rate_mult = 4.0;
            }
            let ideal = js::clamp(slip.front_slip_deg / slip.front_nd_slip, 4.0, 14.0);
            self.smoother.get(ideal, dt, rate_mult);
        }
    }
}

/// What steered the last step.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SteeringSource {
    Keyboard,
    Controller,
    /// A wheel, mouse or touch: straight to the rack.
    Direct,
}

/// The player's steering devices for a step (`SteeringInputs`): `None` is a device the player has not got.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SteeringInputs {
    /// A wheel, mouse or touch (−1..1, + right).
    pub analog: Option<f64>,
    /// The stick (−1..1).
    pub pad: Option<f64>,
    /// The keys (−1, 0, 1).
    pub keys: Option<f64>,
    pub steer_left: f64,
    pub steer_right: f64,
    /// `analog` is a steering wheel's rim: it reaches the rack at the hands' own speed.
    pub rim: bool,
}

/// The raw device fields of an input frame (`InputCommand`'s), which [`DriverAids`] reads as a [`SteeringInputs`]
/// each step.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DriverDevices {
    /// The steer the frame drives with (`steerOf`: a rim's or stick's, else the keys').
    pub steer: f64,
    pub pad_steer: f64,
    pub kb_steer: f64,
    pub steer_left: f64,
    pub steer_right: f64,
    /// `STEER_RIM`.
    pub rim: bool,
}

impl DriverDevices {
    /// The devices as the assist reads them. A frame writes 0 for a device it has not got, so: a rim is a wheel; a
    /// pressed key is the keyboard (the stick beside it); a moved stick is the controller; any other steer is a
    /// mouse or touch; and with everything centred the device that steered last still steers.
    #[must_use]
    pub fn steering_inputs(&self, last: Option<SteeringSource>) -> SteeringInputs {
        let base = SteeringInputs { steer_left: self.steer_left, steer_right: self.steer_right, ..SteeringInputs::default() };
        if self.rim {
            return SteeringInputs { analog: Some(self.steer), rim: true, ..base };
        }
        if self.kb_steer != 0.0 {
            return SteeringInputs { keys: Some(self.kb_steer), pad: Some(self.pad_steer), ..base };
        }
        if self.pad_steer != 0.0 {
            return SteeringInputs { pad: Some(self.pad_steer), keys: Some(0.0), ..base };
        }
        if self.steer != 0.0 {
            return SteeringInputs { analog: Some(self.steer), ..base };
        }
        match last {
            Some(SteeringSource::Keyboard) => SteeringInputs { keys: Some(0.0), pad: Some(0.0), ..base },
            Some(SteeringSource::Controller) => SteeringInputs { pad: Some(0.0), ..base },
            Some(SteeringSource::Direct) | None => SteeringInputs { analog: Some(0.0), ..base },
        }
    }
}

/// The car as the assist reads it (`SteeringAssistCarState`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AssistCarState {
    pub vx_ms: f64,
    /// + = left.
    pub vy_ms: f64,
    /// + = turning right.
    pub yaw_rate_rad_s: f64,
    pub cg_to_front_axle_m: f64,
    pub cg_to_rear_axle_m: f64,
    pub wheelbase_m: f64,
    pub max_steer_angle_rad: f64,
    pub front_peak_slip_rad: f64,
    pub brake: f64,
    pub max_lateral_accel: f64,
    pub slip: AxleSlip,
    pub front_compliance_rad: f64,
    pub wetness: f64,
    /// V4's car: a held key gives way to the rears ([`KEY_REAR_LIMIT`]).
    pub rears_limit_keys: bool,
}

/// `steeringRateMult`.
fn steering_rate_mult(speed_ms: f64, lock_deg: f64, rate: f64, rate_increase_with_speed: f64) -> f64 {
    let speed_adjusted = lock_deg / js::min(65.0 / (js::max(speed_ms, 8.0) - 7.3) + 3.5, lock_deg);
    js::pow(speed_adjusted, rate_increase_with_speed) * rate
}

/// `selfSteerDeg`.
fn self_steer_deg(rear_angle_deg: f64, a: &DeviceAssist, lock_deg: f64) -> f64 {
    let exponent = 1.0 + (1.0 - det64::log10(10.0 * (a.self_steer_response * 0.9 + 0.1)));
    let correction = signed_pow(js::clamp(rear_angle_deg / 72.0, -1.0, 1.0), exponent) * 72.0;
    let cap = js::min(lock_deg, a.max_self_steer_angle_deg);
    clamp_eased(correction, -cap, cap, 1.0)
}

/// `SteeringAssist`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SteeringAssist {
    source: Option<SteeringSource>,
    engaged: bool,
    keyboard: SmoothTowards,
    steering: SmoothTowards,
    abs_steering: SmoothTowards,
    self_steer: SmoothTowards,
    limit: SmoothTowards,
    grounded: SmoothTowards,
    counter_indicator: SmoothTowards,
    slide_catch: SmoothTowards,
    peak_slip: PeakSlipEstimator,
    pad_peak: PeakSlipEstimator,
    pad_tyre_index: usize,
    /// The yaw rate (rad/s) and the commanded road-wheel angle (rad) through the steadying's washout; they move only
    /// while `pad_yaw_steady` is on
    yaw_washed: f64,
    steer_washed: f64,
    /// How much of a slide the pad's free wheel is in (0..1); 0 while `pad_free_wheel` is off
    sliding: f64,
    /// How much of the rim the hands have let go of (0..1)
    hands_off: f64,
    /// Normalised target and front travel, free speed share and stick alignment while catching a slide.
    counter_rim: Option<(f64, f64, f64, f64)>,
    /// V4 pad demand while the rim follows the free wheel, before the rim speed limit.
    counter_demand: Option<f64>,
    /// The rear axle's direction of travel on the last step (deg; `None`: none yet, or the keys steer) and its smoothed
    /// rate (deg/s)
    rear_last: Option<f64>,
    rear_rate: f64,
    /// How far a slide is the pedals' own (0..1)
    pedal_slide: f64,
}

impl Default for SteeringAssist {
    fn default() -> Self {
        Self {
            source: None,
            engaged: false,
            keyboard: SmoothTowards::new(7.0, 1.0, -1.0, 1.0, 0.0),
            steering: SmoothTowards::new(7.0, 0.13, -1.0, 1.0, 0.0),
            abs_steering: SmoothTowards::new(7.0, 0.13, -1.0, 1.0, 0.0),
            self_steer: SmoothTowards::new(7.0, 0.13, -1.0, 1.0, 0.0),
            limit: SmoothTowards::new(11.0, 0.01, 0.0, 32.0, 32.0),
            grounded: SmoothTowards::new(4.0, 1.0, 0.0, 1.0, 1.0),
            counter_indicator: SmoothTowards::new(12.0, 1.0, 0.0, 1.0, 0.0),
            slide_catch: SmoothTowards::new(12.0, 1.0, 0.0, 1.0, 0.0),
            peak_slip: PeakSlipEstimator::new(),
            pad_peak: PeakSlipEstimator::new(),
            pad_tyre_index: 0,
            yaw_washed: 0.0,
            steer_washed: 0.0,
            sliding: 0.0,
            hands_off: 0.0,
            counter_rim: None,
            counter_demand: None,
            rear_last: None,
            rear_rate: 0.0,
            pedal_slide: 0.0,
        }
    }
}

impl SteeringAssist {
    /// What steered the last step.
    #[must_use]
    pub const fn source(&self) -> Option<SteeringSource> {
        self.source
    }

    /// Back to centre with no slide in progress; the learned peak slip and the device kept.
    pub fn reset(&mut self) {
        self.engaged = false;
        self.keyboard.reset();
        self.steering.reset();
        self.abs_steering.reset();
        self.self_steer.reset();
        self.limit.reset();
        self.grounded.reset();
        self.counter_indicator.reset();
        self.slide_catch.reset();
        self.yaw_washed = 0.0;
        self.steer_washed = 0.0;
        self.sliding = 0.0;
        self.hands_off = 0.0;
        self.counter_rim = None;
        self.counter_demand = None;
        self.rear_last = None;
        self.rear_rate = 0.0;
        self.pedal_slide = 0.0;
    }

    /// `steer`: the player's steering for one step (−1..1, + right).
    pub fn steer(
        &mut self,
        inputs: &SteeringInputs,
        brake: f64,
        controller_assist: bool,
        cfg: &DriverAidsConfig,
        car: impl FnOnce(f64) -> AssistCarState,
        dt: f64,
    ) -> f64 {
        let keys = sign(inputs.keys.unwrap_or(0.0));
        let source = self.pick_source(keys, inputs);
        self.source = Some(source);
        self.counter_rim = None;
        self.counter_demand = None;
        if source == SteeringSource::Direct || (source == SteeringSource::Controller && !controller_assist) {
            self.engaged = false;
            self.hands_off = 0.0;
            return if source == SteeringSource::Controller {
                inputs.pad.unwrap_or(0.0)
            } else {
                inputs.analog.unwrap_or(inputs.steer_right - inputs.steer_left)
            };
        }
        if !self.engaged {
            self.reset();
        }
        self.engaged = true;
        self.update(inputs.pad.unwrap_or(0.0), keys, source, &car(brake), cfg, dt)
    }

    fn pick_source(&self, keys: f64, inputs: &SteeringInputs) -> SteeringSource {
        if keys != 0.0 {
            return SteeringSource::Keyboard;
        }
        let keyboard_before = self.source == Some(SteeringSource::Keyboard) && inputs.keys.is_some();
        if keyboard_before && self.keyboard.state.abs() > 1e-4 {
            return SteeringSource::Keyboard;
        }
        if inputs.analog.is_some() {
            return SteeringSource::Direct;
        }
        if let Some(pad) = inputs.pad {
            return if keyboard_before && pad.abs() <= STICK_TAKEOVER { SteeringSource::Keyboard } else { SteeringSource::Controller };
        }
        if inputs.keys.is_some() { SteeringSource::Keyboard } else { SteeringSource::Direct }
    }

    #[allow(clippy::too_many_lines)]
    fn update(&mut self, stick: f64, keys: f64, source: SteeringSource, car: &AssistCarState, cfg: &DriverAidsConfig, dt: f64) -> f64 {
        let (controller, keyboard) = (&cfg.controller, &cfg.keyboard);
        let keyboard_steers = source == SteeringSource::Keyboard;
        let lock_deg = car.max_steer_angle_rad * RAD2DEG;
        let wb_factor = car.wheelbase_m / 2.5;
        let speed = js::hypot(car.vx_ms, car.vy_ms);

        // The keys: a linear ramp, quicker back to centre than out of it, at the car's own pace
        let kb_dir = sign(keys);
        let kb_car = cfg.keyboard_steer.unwrap_or(DEFAULT_KEYBOARD_STEER);
        let kb_base_mult = steering_rate_mult(speed, lock_deg, KEYBOARD_RATE, keyboard.assist.rate_increase_with_speed);
        let kb_in_mult = kb_base_mult * kb_car.speed_rate(speed) * keyboard.sensitivity;
        let kb_out_mult = kb_base_mult * kb_car.return_rate;
        let kb_state = self.keyboard.state;
        let kb_centring = kb_state.abs() - sign(kb_state) * kb_dir > 0.0;
        let kb = self.keyboard.get(kb_dir, dt, if kb_centring { kb_out_mult * (1.5 * keyboard.return_scale) } else { kb_in_mult * keyboard.rise_scale });

        // Then the rounded smoother both share
        let raw = js::clamp(stick + kb, -1.0, 1.0);
        let st = self.steering.state;
        #[allow(clippy::float_cmp)]
        let toward_centre = sign(raw) != sign(st) || raw.abs() < st.abs();
        let rate_mult = if keyboard_steers {
            if toward_centre { kb_out_mult * keyboard.return_scale } else { kb_in_mult }
        } else {
            steering_rate_mult(speed, lock_deg, controller.steering_rate, controller.assist.rate_increase_with_speed)
        };
        let mut centring_rate = 1.0;
        if rate_mult > 0.0 && rate_mult < 0.5 && toward_centre {
            centring_rate = (rate_mult * 0.5 + 0.25) / rate_mult;
        }
        #[allow(clippy::float_cmp)]
        if !keyboard_steers && toward_centre && controller.pad_return_ratio != 1.0 {
            centring_rate *= controller.pad_return_ratio;
        }
        let initial = self.steering.get(raw, dt, rate_mult * centring_rate);
        let abs_initial = self.abs_steering.get(raw.abs(), dt, rate_mult * centring_rate);

        // The axles' directions of travel in the body frame (deg, + = moving right)
        let vx = car.vx_ms.abs();
        let v_right_front = -car.vy_ms + car.yaw_rate_rad_s * car.cg_to_front_axle_m;
        let v_right_rear = -car.vy_ms - car.yaw_rate_rad_s * car.cg_to_rear_axle_m;
        // In a slide the stick counts as it is, held back by the rim's own speed only, unless it turns further into the slide
        #[allow(clippy::float_cmp)]
        let further_in = raw.abs() > initial.abs() && sign(raw) != sign(v_right_rear);
        let (initial, abs_initial) = if self.sliding > 0.0 && !further_in {
            (lerp(initial, raw, self.sliding), lerp(abs_initial, raw.abs(), self.sliding))
        } else {
            (initial, abs_initial)
        };
        let front_angle = det64::atan2(v_right_front, vx) * RAD2DEG;
        let rear_angle = det64::atan2(v_right_rear, vx) * RAD2DEG;
        let front_speed = js::hypot(car.vx_ms, v_right_front);
        let assist_fade_in = lerp_inv_sat(front_speed, 2.0 * wb_factor, 6.0 * wb_factor);
        let mid_speed_fade = lerp_inv_sat(speed, 10.0 * wb_factor, 20.0 * wb_factor);
        let input_sign = sign(initial);

        let base = car.front_peak_slip_rad * RAD2DEG;
        let forward = js::max(0.0, car.vx_ms);
        let v4_pad = car.rears_limit_keys && !keyboard_steers;
        let peak_deg = if v4_pad {
            self.pad_peak.update_live(base, &car.slip, initial, forward, dt)
        } else {
            self.peak_slip.update(base, &car.slip, initial, forward, dt)
        };

        // Self-steer toward the rear axle's travel, with yaw damping
        let active = if keyboard_steers { &keyboard.assist } else { &controller.assist };
        let front_grounded = self.grounded.get(if car.slip.front_grounded { 1.0 } else { 0.0 }, dt, 1.0);
        let self_steer_strength = js::max(0.25, front_grounded) * assist_fade_in;
        let damping = -car.yaw_rate_rad_s * active.damping_strength * 0.15 * (30.0 / lock_deg);
        let turned = self_steer_deg(rear_angle, active, lock_deg);

        // The pad's free wheel. Turned only part of the way, as the self-steer turns them, the fronts sit at the slip
        // where they grip best and push the nose further round; caster turns them until they no longer push.
        let past_peak = if keyboard_steers || controller.pad_free_wheel <= 0.0 || speed < 1.0 {
            0.0
        } else {
            lerp_inv_sat(rear_angle.abs(), peak_deg * PAD_FREE_WHEEL_SLIDE[0], peak_deg * PAD_FREE_WHEEL_SLIDE[1])
        };
        self.sliding = if keyboard_steers { 0.0 } else { js::max(past_peak, self.sliding - dt / PAD_FREE_WHEEL_HOLD_S) };
        let free = self.sliding * controller.pad_free_wheel;
        let rear_peak_deg = if car.slip.rear_peak_deg > 0.0 { car.slip.rear_peak_deg } else { peak_deg };
        let rears = if keyboard_steers { car.rears_limit_keys } else { controller.pad_free_wheel > 0.0 };
        let (front_hold, rear_limited, slides) = self.rear_limit(-input_sign, rear_angle, speed, rear_peak_deg, keyboard_steers, rears, dt);
        // A slide the pedals start is the driver's, stick or keys; full lock in a slide is a stick's alone
        let pedals = self.pedal_slide(rear_angle.abs() / js::max(1.0, rear_peak_deg), car.slip.rear_nd_slip, dt);
        let hands_off_share = 1.0 - clamp01(abs_initial);
        // On V4, releasing the stick during an active pedal-driven power slide damps mild slides without magically
        // catching a deep full-throttle slide hands-off; lifting off the throttle or actively countersteering restores
        // full authority.
        #[allow(clippy::float_cmp)]
        let counter_thumb = stick.abs() > 1e-6 && sign(stick) == sign(v_right_rear);
        let pedal_hands_off = if v4_pad && controller.pad_free_wheel > 0.0 && !counter_thumb { pedals * hands_off_share } else { 0.0 };
        let free_align = free * (1.0 - 0.65 * pedal_hands_off);
        self.hands_off = free_align * hands_off_share * assist_fade_in;
        let most = js::min(lock_deg, active.max_self_steer_angle_deg);
        let turned = if free_align > 0.0 { lerp(turned, js::clamp(front_angle, -most, most), free_align) } else { turned };
        let eff_damping = damping * (1.0 - 0.65 * pedal_hands_off);
        let free_rate = if car.rears_limit_keys { V4_PAD_FREE_WHEEL_RATE } else { PAD_FREE_WHEEL_RATE };
        let own_steer = js::clamp(self.self_steer.get(turned / lock_deg + eff_damping, dt, lerp(1.0, free_rate, free_align)), -2.0, 2.0);
        let self_steer = own_steer * self_steer_strength;

        let front_hold = front_hold * (1.0 - pedals);
        let held_in = if keyboard_steers { 0.0 } else { lerp(slides, past_peak, pedals) };
        let at_speed = lerp_inv_sat(speed, PAD_FULL_LOCK_SPEED[0], PAD_FULL_LOCK_SPEED[1]);
        let let_go = held_in * (1.0 - at_speed);

        // Both pad modes use the same target and ordinary rim rate.
        let aga_default = v4_pad && controller.pad_free_wheel <= 0.0;

        // The limit that keeps the fronts under their peak slip
        let target_slip = if !keyboard_steers {
            if let Some(trial) = controller.pad_target_slip.filter(|t| t.is_finite()) {
                js::clamp(trial, MIN_ASSIST_TARGET_SLIP, MAX_PAD_TRIAL_TARGET_SLIP)
            } else if aga_default {
                v4_aga_pad_target_slip(active.target_slip)
            } else if car.rears_limit_keys {
                v4_pad_target_slip(active.target_slip)
            } else {
                js::clamp(active.target_slip, MIN_ASSIST_TARGET_SLIP, MAX_ASSIST_TARGET_SLIP)
            }
        } else {
            js::clamp(active.target_slip, MIN_ASSIST_TARGET_SLIP, MAX_ASSIST_TARGET_SLIP)
        };
        let target_slip_deg = peak_deg * target_slip;
        let max_limit_reduction = lerp(target_slip_deg * 0.4, target_slip_deg * 0.75, clamp01(active.max_dynamic_limit_reduction / 10.0));
        let angle_sub_limit = lerp(max_limit_reduction, max_limit_reduction * 0.9, car.brake);
        let ease_deg = angle_sub_limit * 0.4;
        let front_away = clamp_eased(-input_sign * front_angle, -lock_deg - 15.0, angle_sub_limit, ease_deg / (lock_deg + 15.0 + angle_sub_limit));

        // Countersteering
        #[allow(clippy::float_cmp)]
        let is_countersteering = initial.abs() > 1e-6 && input_sign == sign(v_right_rear);
        // Require both the thumb and its smoother to agree. A released or reversed stick can
        // still have a large smoothed magnitude, especially as the slide dies away.
        if free > 0.0 && is_countersteering && stick * input_sign > 0.0 && self_steer * input_sign > 0.0 {
            let target = js::clamp(self_steer, -1.0, 1.0) * assist_fade_in;
            // The absolute smoother can stay high through a reversal. Recover only
            // the share actually aligned, fading out as the rear crosses centre.
            let aligned = js::min(stick.abs(), initial.abs()) / js::max(1e-6, abs_initial);
            let agreement = clamp01(js::min(aligned, rear_angle.abs() / js::max(1.0, peak_deg)));
            self.counter_rim = Some((target, front_angle / lock_deg, free * assist_fade_in, agreement));
        }
        let raw_counter = if is_countersteering { clamp_eased((rear_angle.abs() - 4.5) / (10.0 - 4.5), 0.0, 1.0, 0.6) } else { 0.0 };
        let return_rate = lerp(0.8, 0.3, lerp_inv_sat((front_angle - rear_angle).abs(), 2.0, 10.0));
        let counter_rate = if raw_counter < self.counter_indicator.state { return_rate } else { 1.0 };
        let counter = self.counter_indicator.get(raw_counter, dt, counter_rate) * mid_speed_fade;

        let rear_toward = input_sign * rear_angle;
        let counter_mult = lerp(lerp_inv_sat(rear_toward, 0.0, 30.0) / 3.0 + 2.0 / 3.0, 1.0, active.countersteer_response);
        // The yaw-rate guard (kept on V3, keyboard, and explicit `pad_free_wheel > 0`; off on V4 default AGA pad)
        let yaw_toward_steer = input_sign * car.yaw_rate_rad_s;
        let max_yaw_rate = (1.1 * car.max_lateral_accel) / js::max(5.0, speed);
        let yaw_excess_deg = (js::max(0.0, yaw_toward_steer - max_yaw_rate) * car.wheelbase_m * RAD2DEG) / js::max(5.0, speed);
        let yaw_reduction = if aga_default { 0.0 } else { 2.5 * yaw_excess_deg };
        let target_inward = target_slip_deg - front_away - yaw_reduction;
        let raw_target_counter = target_slip_deg * (active.countersteer_response * counter_mult * 0.7 + 0.1) + rear_toward;
        let target_counter = if aga_default { raw_target_counter } else { js::min(raw_target_counter, target_inward) };
        let compliance_deg = -input_sign * car.front_compliance_rad * RAD2DEG;
        let target_angle = lerp(
            js::clamp(target_inward + compliance_deg, 0.0, lock_deg),
            js::clamp(target_counter + compliance_deg, 0.0, lock_deg),
            counter,
        );

        // No limit while sideways or backwards
        let travel_deg = det64::atan2(car.vy_ms, car.vx_ms) * RAD2DEG;
        let half_pi = core::f64::consts::FRAC_PI_2;
        let not_forward = js::pow(det64::sin(js::clamp(((travel_deg * 2.0) / 3.0) * DEG2RAD, -half_pi, half_pi)), 16.0);
        let mut limit_deg = self.limit.get(target_angle, dt, 1.0);
        // As the rears near their best the fronts push the nose no harder than those can follow: their slip goes from their
        // own best towards none, where a wheel let go of stands
        if front_hold > 0.0 {
            let follow = target_slip_deg * (1.0 - rear_limited) + input_sign * front_angle + compliance_deg;
            limit_deg = lerp(limit_deg, js::min(limit_deg, follow), front_hold);
        }
        let limit = lerp(limit_deg / lock_deg, 1.0, not_forward);
        // Nor, with the pad's free wheel, on a stick held into a donut
        #[allow(clippy::float_cmp)]
        let sliding_out = initial.abs() > 1e-6 && input_sign != sign(v_right_rear);
        let limit = if sliding_out && let_go > 0.0 { lerp(limit, 1.0, let_go) } else { limit };

        // The keyboard's slide catch
        let raw_slide = if keyboard_steers && sliding_out { clamp_eased((rear_angle.abs() - peak_deg) / (0.5 * peak_deg), 0.0, 1.0, 0.6) } else { 0.0 };
        let slide_rate = if raw_slide < self.slide_catch.state { 0.5 } else { 1.0 };
        let slide = self.slide_catch.get(raw_slide, dt, slide_rate) * mid_speed_fade;

        // The stick takes the self-steer away, all of it at full; in a slide a thumb that only rests on it takes little
        let taken = lerp(abs_initial, abs_initial * abs_initial, self.sliding);
        let mut assisted = initial * limit * (1.0 - slide) + self_steer - taken * self_steer * (1.0 - slide);
        // On V4 (rears_limit_keys), wheelspin leaves the driver the fronts' own slip. Beyond the dynamic
        // limit, replace the share of free travel the thumb took away, even across straight ahead. Excess
        // yaw can take away all the requested slip, but must not request any in the opposite direction.
        if car.rears_limit_keys && sliding_out && free > 0.0 && pedals > 0.0 && at_speed > 0.0 {
            let away = -input_sign * front_angle;
            let beyond = lerp_inv_sat(away, angle_sub_limit - 0.5 * ease_deg, angle_sub_limit + 0.5 * ease_deg);
            let follow = pedals * controller.pad_free_wheel * past_peak * at_speed * beyond * (1.0 - not_forward) * taken;
            let requested = initial * js::max(0.0, target_slip_deg - yaw_reduction);
            let travel = js::clamp(front_angle, -most, most) + input_sign * compliance_deg;
            let held = (taken * travel + requested) / lock_deg + (1.0 - taken) * self_steer;
            assisted = lerp(assisted, held, follow);
        }
        if aga_default && !controller.pad_pure && most > 0.0 {
            // Look ahead by roughly one rim reversal. Only yaw beyond steady
            // cornering predicts further slip. Start earlier on a wet road.
            let excess =
                car.yaw_rate_rad_s - js::clamp(car.yaw_rate_rad_s, -max_yaw_rate, max_yaw_rate);
            let projected = rear_angle - 0.30 * excess * RAD2DEG;
            let lock_s =
                cfg.rim_lock_deg.unwrap_or(lock_deg * cfg.steer_ratio) / cfg.rim_speed_deg_s;
            // Slow racks need the same head start as a low-grip surface.
            let early = js::max(clamp01(car.wetness), lerp_inv_sat(lock_s, 0.32, 0.6));
            let risk = lerp_inv_sat(
                projected.abs(),
                lerp(10.0, 3.0, early),
                lerp(21.0, 9.0, early),
            );
            let recovery = risk * risk * (3.0 - 2.0 * risk) * mid_speed_fade * (1.0 - not_forward);
            let align = js::clamp(front_angle - 0.08 * excess * RAD2DEG, -most, most) / lock_deg;
            assisted = lerp(assisted, align, recovery);
        }
        let mut steady = 0.0;
        if !keyboard_steers && controller.pad_yaw_steady > 0.0 {
            steady = self.yaw_steadying(car, assisted, controller.pad_yaw_steady, speed, lock_deg, abs_initial, dt);
            assisted += steady;
        }
        // In a V4 catch the rim already follows the free wheel. The stick can only add
        // the angle left beyond it. Counting both in full makes half stick ask for more
        // than full stick. Keep the ordinary request for the rim's blend out of the catch.
        if car.rears_limit_keys && self.counter_rim.is_some() {
            let catch = self_steer + initial * js::max(0.0, limit - self_steer.abs());
            self.counter_demand = Some(lerp(initial, js::clamp(catch + steady, -1.0, 1.0), assist_fade_in));
        }
        let processed = js::clamp(assisted, -1.0, 1.0);
        js::clamp(lerp(initial, processed, assist_fade_in), -1.0, 1.0)
    }
}

impl SteeringAssist {
    /// The rear axle's part in the limit of a stick or a key held into the turn (0..1 each): how firmly the fronts are held to
    /// their slip, how much of that slip the rears take away, and how much of a slide the turn has become. `outward` is
    /// the direction the rears go out of the turn in (+ = right), `rear_angle` the axle's direction of travel (deg)
    #[allow(clippy::too_many_arguments)]
    fn rear_limit(&mut self, outward: f64, rear_angle: f64, speed: f64, peak_deg: f64, keys: bool, on: bool, dt: f64) -> (f64, f64, f64) {
        if !on {
            (self.rear_last, self.rear_rate) = (None, 0.0);
            return (0.0, 0.0, 0.0);
        }
        let last = self.rear_last.replace(rear_angle).unwrap_or(rear_angle);
        self.rear_rate += ((rear_angle - last) / dt - self.rear_rate) * js::min(1.0, dt / PAD_REAR_RATE_S);
        let (share, rate) = (outward * rear_angle / js::max(1.0, peak_deg), outward * self.rear_rate / js::max(1.0, peak_deg));
        // The rears have to be past their peak already, and going: a slide that comes back is one until it is over, so
        // only a growing one is read ahead
        let past = lerp_inv_sat(share, PAD_FREE_WHEEL_SLIDE[0], PAD_FREE_WHEEL_SLIDE[1]);
        let slides = js::min(past, lerp_inv_sat(share + PAD_LET_GO_LEAD_S * js::max(0.0, rate), PAD_LET_GO[0], PAD_LET_GO[1]));
        let (hold, [from, none], lead) = if keys {
            let going = lerp_inv_sat(rate.abs(), KEY_REAR_LIMIT_GOING[0], KEY_REAR_LIMIT_GOING[1]);
            (KEY_FRONT_HOLD, KEY_REAR_LIMIT, lerp(KEY_REAR_LIMIT_LEAD_S[0], KEY_REAR_LIMIT_LEAD_S[1], going))
        } else {
            (PAD_FRONT_HOLD, PAD_REAR_LIMIT, PAD_REAR_LIMIT_LEAD_S)
        };
        let ahead = share + lead * rate;
        let fast = lerp_inv_sat(speed, PAD_REAR_LIMIT_SPEED[0], PAD_REAR_LIMIT_SPEED[1]);
        (lerp_inv_sat(ahead, hold, from) * fast, lerp_inv_sat(ahead, from, none), slides)
    }

    /// How far the slide is the pedals' (0..1, [`PAD_PEDAL_SLIDE`]): `sideways` is the rears' slip angle over its peak,
    /// `slip` their whole slip over its own
    fn pedal_slide(&mut self, sideways: f64, slip: f64, dt: f64) -> f64 {
        let now = if slip > PAD_PEDAL_SLIDE_SLIP { lerp_inv_sat(js::min(1.0, sideways / slip), PAD_PEDAL_SLIDE[0], PAD_PEDAL_SLIDE[1]) } else { 0.0 };
        let kept = if sideways < PAD_REAR_LIMIT[0] { js::max(0.0, self.pedal_slide - dt / PAD_PEDAL_SLIDE_HOLD_S) } else { self.pedal_slide };
        self.pedal_slide = js::max(now, kept);
        self.pedal_slide
    }

    /// The pad's yaw steadying (share of lock, + right) on top of the assisted steer `steer` (share of lock): a
    /// road-wheel angle against the swing of the yaw rate that the steer's own swing does not ask for. Both swings are
    /// the signal less its washed-out value, so it is zero in a steady corner and leaves the turn-in the steer asks
    /// for alone. Scheduled in with speed, capped, and faded out as the stick nears full and the fronts their peak slip.
    #[allow(clippy::too_many_arguments)]
    fn yaw_steadying(&mut self, car: &AssistCarState, steer: f64, level: f64, speed: f64, lock_deg: f64, abs_stick: f64, dt: f64) -> f64 {
        let r = car.yaw_rate_rad_s;
        let delta = steer * car.max_steer_angle_rad;
        let a = js::min(1.0, dt / PAD_YAW_STEADY_WASHOUT_S);
        self.yaw_washed += (r - self.yaw_washed) * a;
        self.steer_washed += (delta - self.steer_washed) * a;
        // The steady yaw rate per road-wheel angle of a car that understeers so much
        let v = js::max(speed, 1.0);
        let gain = v / (car.wheelbase_m + PAD_YAW_STEADY_UNDERSTEER * v * v);
        let swing = (r - self.yaw_washed) - gain * (delta - self.steer_washed);
        let s = lerp_inv_sat(speed, PAD_YAW_STEADY_FROM_MS, PAD_YAW_STEADY_FULL_MS);
        // In with speed, then growing with it as the car's own steer per yaw rate does
        let schedule = s * s * (3.0 - 2.0 * s) * js::max(1.0, speed / PAD_YAW_STEADY_FULL_MS);
        let fade = (1.0 - clamp01(abs_stick)) * (1.0 - lerp_inv_sat(car.slip.front_nd_slip, PAD_YAW_STEADY_SLIP_FADE[0], PAD_YAW_STEADY_SLIP_FADE[1]));
        let cap = PAD_YAW_STEADY_CAP_SHARE * lock_deg;
        js::clamp(-level * schedule * PAD_YAW_STEADY_DEG_PER_RAD_S * swing, -cap, cap) * fade / lock_deg
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The driver layer

/// What the layer did on its last step, for the HUD.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DriverAidsActivity {
    /// The TC's torque share (1 = no cut) and the ABS's lowest pressure share (1 = none taken).
    pub tc_cut: f64,
    pub abs_cut: f64,
}

impl DriverAidsActivity {
    /// The HUD's TC light (`tcActive`: under 0.98).
    #[must_use]
    pub fn tc_active(&self) -> bool {
        self.tc_cut < 0.98
    }

    /// The HUD's ABS light.
    #[must_use]
    pub fn abs_active(&self) -> bool {
        self.abs_cut < 0.98
    }
}

/// One car's driver layer: its settings and its controllers' state.
#[derive(Clone, Debug, PartialEq)]
pub struct DriverAids {
    pub config: DriverAidsConfig,
    assist: SteeringAssist,
    steer_cmd: f64,
    tc_cut: f64,
    /// V4: the share of the torque the TC has taken for the slip staying over its target.
    tc_trim: f64,
    abs_cut: f64,
    abs_wheel_cut: [f64; 4],
    abs_wheel_out_cut: [f64; 4],
    abs_pulse_phase: f64,
    prev_wheel_omega: [f64; 4],
    last_ax_ms2: f64,
    last_ay_ms2: f64,
    velocity_before: [f64; 3],
    /// Time left (s) before the box may drop another gear by drive; cleared by the next press of the brake.
    drive_hold_s: f64,
    was_braking: bool,
    /// Time left (s) that the last corner or slide still counts.
    corner_hold_s: f64,
    /// It has braked into a corner, cornered or slid since the throttle was last open: the drive downshift then lands no
    /// higher than the box's own.
    braked_or_cornered: bool,
}

impl DriverAids {
    /// The layer for `config` on `v`, from rest (`afterPlacement`'s part), and its gearbox automation onto the car.
    #[must_use]
    pub fn new(mut config: DriverAidsConfig, v: &mut VehiclePhysics) -> Self {
        if v.model == PhysicsModel::V4
            && let Some(t) = config.keyboard_unset_self_steer
        {
            config.keyboard.assist = DeviceAssistTuning { self_steer_strength: V4_KEYBOARD_SELF_STEER_STRENGTH, ..t }.resolve(true);
        }
        let mut a = Self {
            config,
            assist: SteeringAssist::default(),
            steer_cmd: 0.0,
            tc_cut: 1.0,
            tc_trim: 0.0,
            abs_cut: 1.0,
            abs_wheel_cut: [1.0; 4],
            abs_wheel_out_cut: [1.0; 4],
            abs_pulse_phase: 0.0,
            prev_wheel_omega: [0.0; 4],
            last_ax_ms2: 0.0,
            last_ay_ms2: 0.0,
            velocity_before: [0.0; 3],
            drive_hold_s: 0.0,
            was_braking: false,
            corner_hold_s: 0.0,
            braked_or_cornered: false,
        };
        a.reset(v);
        a.sync_gearbox(v);
        a
    }

    /// `afterPlacement`: reset controllers and V4 pad learning.
    pub fn reset(&mut self, v: &VehiclePhysics) {
        self.assist.reset();
        self.assist.pad_peak = PeakSlipEstimator::new();
        self.steer_cmd = 0.0;
        self.tc_cut = 1.0;
        self.tc_trim = 0.0;
        self.abs_cut = 1.0;
        self.abs_wheel_cut = [1.0; 4];
        self.abs_wheel_out_cut = [1.0; 4];
        self.abs_pulse_phase = 0.0;
        self.prev_wheel_omega = core::array::from_fn(|i| v.wheels[i].omega);
        self.last_ax_ms2 = 0.0;
        self.last_ay_ms2 = 0.0;
        self.drive_hold_s = 0.0;
        self.was_braking = false;
        self.corner_hold_s = 0.0;
        self.braked_or_cornered = false;
    }

    /// The gearbox and clutch automation onto the car, where the settings give it.
    pub fn sync_gearbox(&self, v: &mut VehiclePhysics) {
        if let Some(b) = self.config.auto_shift {
            v.auto_shift = b;
        }
        if let Some(b) = self.config.auto_clutch {
            v.auto_clutch = b;
        }
    }

    /// The device that steered last.
    #[must_use]
    pub const fn source(&self) -> Option<SteeringSource> {
        self.assist.source()
    }

    /// The TC and ABS as they last acted.
    #[must_use]
    pub fn activity(&self) -> DriverAidsActivity {
        DriverAidsActivity { tc_cut: self.tc_cut, abs_cut: self.abs_cut }
    }

    /// The rim's lock (deg): the given one, else the config's lock × the steering ratio (`rimLockDeg`).
    fn rim_lock_deg(&self, v: &VehiclePhysics) -> f64 {
        self.config.rim_lock_deg.unwrap_or(v.config.chassis.max_road_wheel_deg * self.config.steer_ratio)
    }

    /// How fast the rim turns (deg/s): the hands' speed, and the tyres' for the share of it the hands have let go of
    fn rim_speed_deg_s(&self) -> f64 {
        let hands = self.config.rim_speed_deg_s;
        lerp(hands, js::max(hands, FREE_RIM_SPEED_DEG_S), self.assist.hands_off)
    }

    fn turn_rim(&self, want: f64, lock: f64, h: f64) -> f64 {
        let current = self.steer_cmd;
        let step = (self.rim_speed_deg_s() / lock) * h;
        let ordinary = current + js::clamp(want - current, -step, step);
        let Some((target, front, share, agreement)) = self.assist.counter_rim else {
            return ordinary;
        };

        // Work in the direction of the catch. The stick can ask for more angle, but
        // taking hold mustn't pull the wheel short of where the tyres would put it.
        let dir = sign(target);
        let remaining = (target - current) * dir;
        let request = self.assist.counter_demand.unwrap_or(want);
        let demand = js::max(remaining, (request - current) * dir);

        // Alignment can only accelerate the catch up to the fronts' direction of travel.
        // Keep the ordinary hands-off rate for any yaw correction left after that,
        // then use hand speed for extra stick demand in the time left this tick.
        let hands = self.config.rim_speed_deg_s;
        let free_step = (lerp(hands, js::max(hands, FREE_RIM_SPEED_DEG_S), share) / lock) * h;
        let hand_step = (hands / lock) * h;
        if free_step <= 0.0 {
            return ordinary;
        }
        let alignment = js::min(remaining, (front - current) * dir);
        let time_free = clamp01(alignment / free_step);
        let time_ordinary = js::clamp((remaining - time_free * free_step) / step, 0.0, 1.0 - time_free);
        let travel = lerp(hand_step, free_step, time_free) + (step - hand_step) * time_ordinary;
        let caught = current + dir * js::clamp(demand, -step, travel);
        // Fade over the last tick of travel as the target crosses centre or
        // the free share expires, even if the rim is still at opposite lock.
        let blend = js::min(agreement, js::min(target.abs(), share) / free_step);
        lerp(ordinary, caught, blend)
    }

    /// The car as the assist reads it (`steeringAssistState`).
    fn assist_state(v: &VehiclePhysics, brake: f64, pad_lateral_mu: f64) -> AssistCarState {
        let td = &v.tyre(0).data;
        let fla = td.model_data.friction_limit_angle.filter(|a| *a > 0.0).unwrap_or(DEFAULT_FRICTION_LIMIT_ANGLE_DEG);
        let traits = td.wet_traits.as_ref().unwrap_or(&SLICK_TRAITS);
        let w = &v.wheels;
        let wet_mu = traits.dry_grip
            * if v.water_mm > 0.0 { wet_grip_factor(traits, v.water_mm, v.speed_ms(), v.realism.wet_severity, 0.5 * (w[0].wear + w[1].wear)) } else { 1.0 };
        let fz = w[0].fz + w[1].fz;
        let front_peak = if fz > 0.0 && w[0].peak_slip_angle_rad > 0.0 && w[1].peak_slip_angle_rad > 0.0 {
            (w[0].fz * w[0].peak_slip_angle_rad + w[1].fz * w[1].peak_slip_angle_rad) / fz
        } else {
            fla * DEG2RAD
        };
        let least_bent = if w[0].compliance_rad.abs() < w[1].compliance_rad.abs() { w[0].compliance_rad } else { w[1].compliance_rad };
        AssistCarState {
            vx_ms: v.velocity.dot(v.ez),
            vy_ms: v.velocity.dot(v.ex),
            yaw_rate_rad_s: -v.angular_velocity.dot(v.ey),
            cg_to_front_axle_m: v.cg_to_front_m,
            cg_to_rear_axle_m: v.cg_to_rear_m,
            wheelbase_m: v.wheelbase_m,
            max_steer_angle_rad: v.max_steer_rad,
            front_peak_slip_rad: front_peak,
            brake,
            max_lateral_accel: pad_lateral_mu * wet_mu * (G + v.telemetry.downforce_n / v.total_mass_kg),
            slip: axle_slip(v),
            front_compliance_rad: -least_bent,
            wetness: v.wetness,
            rears_limit_keys: v.model == PhysicsModel::V4,
        }
    }

    /// Before the car's step: notes its velocity, for the acceleration the TC and ABS read after it.
    pub fn before_step(&mut self, v: &VehiclePhysics) {
        self.velocity_before = [v.velocity.x, v.velocity.y, v.velocity.z];
    }

    /// After the car's step of `dt`: its acceleration along and across the body (`lastAxMs2` / `lastAyMs2`).
    pub fn after_step(&mut self, v: &VehiclePhysics, dt: f64) {
        if dt > 0.0 {
            let d = [v.velocity.x - self.velocity_before[0], v.velocity.y - self.velocity_before[1], v.velocity.z - self.velocity_before[2]];
            self.last_ax_ms2 = (d[0] * v.ez.x + d[1] * v.ez.y + d[2] * v.ez.z) / dt;
            self.last_ay_ms2 = (d[0] * v.ex.x + d[1] * v.ex.y + d[2] * v.ex.z) / dt;
        }
    }

    /// The automatic box's downshift by drive (V4): off the throttle, the box drops a gear where the gear below gives
    /// clearly more engine power at the road speed, not only under the box's fixed lift-off point. A car lifting into
    /// a fast sweeper so takes the gear it will drive out in. Run on the player's command before the car's step; true
    /// when it shifted. Each car goes by its own gears, power curve and upshift point.
    ///
    /// The gear below must land under the upshift point less the box's own margin, and stay under it for the hold at
    /// the car's present acceleration. Nothing then for the hold ([`DRIVE_DOWNSHIFT_HOLD_S`]) or until the brake is
    /// pressed again, nor within the hold of an upshift or [`DRIVE_DOWNSHIFT_AFTER_DOWNSHIFT_S`] of a downshift, so
    /// the box cannot hunt. A lift on a straight may take a gear at any landing under the ceiling, as for a fast sweeper
    /// ahead. In a corner or a slide, on the brake, and once the car has braked into a corner (over
    /// [`AUTO_BRAKE_DOWNSHIFT_PEDAL`], the box's own line for that, itself a [guess]), cornered or slid since the
    /// throttle was last open, it takes none the box itself would not ([`VehiclePhysics::auto_downshift_suits`]), so no
    /// gear drops in on loaded or sliding rear wheels. A light brake on a straight is still a straight. The shift goes
    /// through the box's own downshift guard. Manual gears, V3 and the driver's own paddles are left as they are.
    pub fn drive_downshift(&mut self, v: &mut VehiclePhysics, vin: &VehicleInputs, h: f64) -> bool {
        let braking = vin.brake > DRIVE_DOWNSHIFT_BRAKING;
        if braking && !self.was_braking {
            self.drive_hold_s = 0.0;
        }
        self.was_braking = braking;
        let turning =
            self.last_ay_ms2.abs() > DRIVE_DOWNSHIFT_CORNER_G * G || v.velocity.dot(v.ex).abs() > DRIVE_DOWNSHIFT_SLIDE_TAN * v.velocity.dot(v.ez).abs();
        self.corner_hold_s = if turning { DRIVE_DOWNSHIFT_CORNER_HOLD_S } else { js::max(0.0, self.corner_hold_s - h) };
        if vin.brake > AUTO_BRAKE_DOWNSHIFT_PEDAL || self.corner_hold_s > 0.0 {
            self.braked_or_cornered = true;
        } else if !braking && vin.throttle >= DRIVE_DOWNSHIFT_THROTTLE {
            self.braked_or_cornered = false;
        }
        self.drive_hold_s = js::max(0.0, self.drive_hold_s - h);
        if v.model != PhysicsModel::V4 || !v.auto_shift || self.drive_hold_s > 0.0 {
            return false;
        }
        if vin.throttle >= DRIVE_DOWNSHIFT_THROTTLE || vin.shift_up == Some(true) || vin.shift_down == Some(true) || vin.select_gear.is_some() {
            return false;
        }
        let gear = v.gear;
        let sched = v.auto_shift_schedule;
        if gear < 2 || !(sched.upshift_rpm > 0.0) || v.shift_timer > 0.0 || v.pending_shift != 0 || v.pattern_lock_s > 0.0 {
            return false;
        }
        if v.since_upshift_s < DRIVE_DOWNSHIFT_HOLD_S || v.since_downshift_s < DRIVE_DOWNSHIFT_AFTER_DOWNSHIFT_S || v.clutch_engagement < 0.99 {
            return false;
        }
        let mut grounded = false;
        let mut spin = f64::NEG_INFINITY;
        for &i in &v.all_driven_wheels {
            grounded = grounded || v.wheels[i].fz > 1.0;
            spin = js::max(spin, v.wheels[i].slip_ratio);
        }
        if !grounded || spin > DRIVE_DOWNSHIFT_SPIN {
            return false;
        }
        v.update_basis();
        let speed = v.speed_ms();
        let road = v.road_rpm(gear, None);
        let lower = v.road_rpm(gear - 1, None);
        let ceiling = sched.upshift_rpm - sched.downshift_margin_rpm;
        // Where the gear below will be after the hold, at the car's present acceleration (a car coasting downhill)
        let gain = if speed > 1.0 { 1.0 + js::max(0.0, self.last_ax_ms2) * DRIVE_DOWNSHIFT_HOLD_S / speed } else { 1.0 };
        if !(road > 0.0) || !(lower < ceiling) || lower * gain >= ceiling {
            return false;
        }
        let power_in = |g: i32, rpm: f64| v.luts.power.evaluate(rpm) * v.luts.torque_by_gear.as_ref().map_or(1.0, |l| l.evaluate(f64::from(g)));
        let (here, below) = (power_in(gear, road), power_in(gear - 1, lower));
        if !(here > 0.0) || below < DRIVE_DOWNSHIFT_POWER_GAIN * here {
            return false;
        }
        if !v.auto_downshift_suits(braking || self.braked_or_cornered) || !v.auto_request_shift(gear - 1) {
            return false;
        }
        self.drive_hold_s = DRIVE_DOWNSHIFT_HOLD_S;
        true
    }

    /// `driverCommand`: the player's inputs for one step of `h` through the steering assist, the rim-rate limit and
    /// the TC and ABS. `last_steer` is the steer the car was last driven with (`steerAngleNorm`).
    pub fn command(&mut self, v: &VehiclePhysics, raw: &VehicleInputs, devices: &DriverDevices, last_steer: f64, h: f64) -> VehicleInputs {
        if v.model == PhysicsModel::V4 && self.assist.pad_tyre_index != v.tyre_index {
            self.assist.pad_tyre_index = v.tyre_index;
            self.assist.pad_peak = PeakSlipEstimator::new();
        }
        let inputs = devices.steering_inputs(self.assist.source());
        let mu = self.config.pad_lateral_mu;
        let gamepad = self.config.gamepad_assist;
        let cfg = &self.config;
        let want = js::clamp(self.assist.steer(&inputs, raw.brake, gamepad, cfg, |b| Self::assist_state(v, b, mu), h), -1.0, 1.0);
        // A wheel's rim reaches the rack as the hands turn it; anything else no faster than 900°/s at the rim, but for the
        // share of it the pad's free wheel leaves to the tyres
        let steer = if inputs.rim && self.assist.source() == Some(SteeringSource::Direct) {
            want
        } else {
            self.turn_rim(want, self.rim_lock_deg(v), h)
        };
        let (throttle, ignition_cut, brake_scale) = self.electronic_aids(v, raw.throttle, raw.brake, last_steer, h);
        let steer = if steer.is_finite() { steer } else { 0.0 };
        self.steer_cmd = steer;
        VehicleInputs {
            throttle,
            ignition_cut: Some(raw.ignition_cut.map_or(ignition_cut, |c| js::min(c, ignition_cut))),
            brake_wheel_scale: Some(brake_scale),
            steer,
            ..*raw
        }
    }

    /// The driver's TC1 slip target at `level` (1..12) on the car's own dry peak (`tcLevelsForPeak`) or its table.
    fn tc_target(&self, v: &VehiclePhysics, level: usize) -> f64 {
        if let Some(t) = self.config.electronics.tc_levels.as_ref() {
            return t[12 - level];
        }
        let [dl, dr] = v.driven_wheels;
        let peak = 0.5 * (v.wheels[dl].nominal_peak_drive_slip + v.wheels[dr].nominal_peak_drive_slip);
        js::round(self.tc_share(level, v.model) * peak * 1000.0) / 1000.0
    }

    /// `level`'s (1..12) slip target as a share of the tyre's peak drive slip. V4 has one share a level for every car; V3's
    /// TC 1 is the car's own.
    fn tc_share(&self, level: usize, model: PhysicsModel) -> f64 {
        match (level, model) {
            (_, PhysicsModel::V4) => TC_V4_LEVEL_PEAK_SHARE[level - 1],
            (1, _) => self.config.electronics.tc1_peak_share.unwrap_or(TC_LEVEL_PEAK_SHARE[0]),
            _ => TC_LEVEL_PEAK_SHARE[level - 1],
        }
    }

    /// `electronicAids` at the driver's dials: the throttle, the ignition cut and the four brake pressure shares.
    #[allow(clippy::too_many_lines)]
    fn electronic_aids(&mut self, v: &VehiclePhysics, throttle_in: f64, brake: f64, last_steer: f64, h: f64) -> (f64, f64, [f64; 4]) {
        let cfg = &self.config;
        let elec = &cfg.electronics;
        let ctl = &elec.control;
        let w = &v.wheels;
        let speed = v.speed_ms();
        let mut throttle = throttle_in;
        let mut ignition_cut = 1.0;

        // ---- 130 Hz two-stage TC
        let tc_lv = cfg.tc_level;
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let tc_base_target = if tc_lv > 0.0 { self.tc_target(v, tc_lv as usize) } else { 0.0 };
        if tc_base_target > 0.0 {
            let [tight_gain, tight_exp, tight_floor] = elec.tc_lateral_tightening;
            let g_lat = self.last_ay_ms2.abs() / G;
            let fla = v.tyre(0).data.model_data.friction_limit_angle.filter(|a| *a > 0.0).unwrap_or(DEFAULT_FRICTION_LIMIT_ANGLE_DEG);
            let fallback_sa = js::max(0.05, fla * DEG2RAD);
            let [dl, dr] = v.driven_wheels;
            let mut peak_out = TcDynamicPeakOut::default();
            compute_tc_dynamic_peak(
                tc_base_target,
                w[dl].peak_drive_slip_ratio,
                w[dr].peak_drive_slip_ratio,
                w[dl].nominal_peak_drive_slip,
                w[dr].nominal_peak_drive_slip,
                w[dl].grip_state,
                w[dr].grip_state,
                w[dl].peak_slip_angle_rad,
                w[dr].peak_slip_angle_rad,
                fallback_sa,
                &mut peak_out,
            );
            let sa_driven = js::max(w[dl].slip_angle_rad.abs(), w[dr].slip_angle_rad.abs()) / peak_out.peak_slip_angle_rad;
            let slide = if v.water_mm > 0.0 { Some(ctl.tc_wet_slide) } else { elec.tc_dry_rear_slide };
            let (mut slide_gain, mut slide_from) = slide.map_or((0.0, 0.0), |s| (s[0], s[1]));
            // V4: how much of the rear slip angle feeds the dry corner tightening: all of it unless the slip-angle
            // dial is present, in which case it scales smoothly with the dial and fades gently at low TC (TC 1–2)
            // so turning TC down on cars with a high default slip-angle dial (e.g. AMG GT3) actually loosens the rear.
            let light_tc = js::min(1.0, (tc_lv - 1.0) / (TC_SLIDE_FULL_FROM_LEVEL - 1.0));
            let mut v4_corner_share = 1.0;
            if cfg.tc_slip_angle_dial {
                let lvl = dial(cfg.tc_slip_angle_level.unwrap_or(tc_lv), 0.0);
                let own = slide.unwrap_or(ctl.tc_wet_slide);
                let n = (lvl - 1.0) / 11.0;
                slide_gain = if lvl > 0.0 { own[0] * (0.45 + 1.1 * n) } else { 0.0 };
                slide_from = own[1] * (1.45 - 0.9 * n);
                let dial_tc_scale = lerp(0.25, 1.0, light_tc);
                v4_corner_share = if lvl > 0.0 { dial_tc_scale * (0.40 + 0.60 * n) } else { 0.0 };
            }
            if !cfg.tc_slip_angle_dial {
                slide_gain *= light_tc;
            }
            let slide_term = if slide_gain > 0.0 { slide_gain * js::max(0.0, sa_driven - slide_from) } else { 0.0 };
            let lat_g_factor = js::max(tight_floor, 1.0 - tight_gain * js::pow(g_lat, tight_exp));
            let lat_factor = js::max(tight_floor, 1.0 - tight_gain * js::pow(g_lat, tight_exp) - slide_term);
            let rim_deg = last_steer.abs() * v.config.chassis.max_road_wheel_deg * cfg.steer_ratio;
            let steer_factor = elec.tc_steer_tightening.map_or(1.0, |[full, floor]| 1.0 - (1.0 - floor) * light_tc * js::min(1.0, rim_deg / full));
            let lat_steer = js::max(tight_floor, lat_factor * steer_factor);
            let mut tc_eff_target = tc_base_target * peak_out.target_scale * lat_steer;
            let mut stage_a_slip = ctl.tc_stage_a_slip;
            let mut release_share = ctl.tc_release_share;
            let non_factory = !cfg.factory_tc && !elec.tc_style_road;
            let v4 = v.model == PhysicsModel::V4;
            // V4 aims every car's TC at the level's one share; V3's add-on TC aims lower
            let nf = if non_factory && !v4 && light_tc > 0.0 { 1.0 - light_tc * (1.0 - NF_TC_TARGET_SCALE) } else { 1.0 };
            tc_eff_target *= nf;
            let driver_wet = js::clamp(v.wetness, 0.0, 1.0);
            if v4 || driver_wet > 0.0 {
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                let share = self.tc_share(tc_lv as usize, v.model);
                let live = peak_out.peak_drive_slip;
                let low_grip = low_grip_slip_scale(js::min(w[dl].grip_state, w[dr].grip_state));
                let lateral = js::min(1.0, js::max(0.0, sa_driven));
                // V4 dry: slip-ratio-first at TC 1–3 (light lateral-g and rear slip-angle reduction), ramping progressively
                // tighter toward TC 12 so assisted levels keep protecting deeper slides.
                if v4 {
                    let dry_corner = if tc_lv <= 3.0 && !elec.tc_style_road {
                        // The weighted axle reading understates a spinning inside wheel.
                        // Reserve up to 16% of the target as the two wheels diverge.
                        let split = (w[dl].slip_ratio - w[dr].slip_ratio).abs() / js::max(0.04, live);
                        let reserve = 0.16 * light_tc * lerp_inv_sat(split, 0.2, 0.65) * clamp01(speed / TC_BLEND_MS);
                        let setting = cfg.tc_slip_angle_dial.then(|| dial(cfg.tc_slip_angle_level.unwrap_or(tc_lv), 0.0));
                        race_corner_factor(tc_lv, setting, sa_driven) * (1.0 - reserve)
                    } else {
                        v4_dry_tc_corner_factor(tc_lv, v4_corner_share, sa_driven)
                    };
                    let v4_dry_lat_g = lerp(1.0, lat_g_factor, js::pow(clamp01((tc_lv - 3.0) / 9.0), 0.8));
                    tc_eff_target = share * nf * live * low_grip * v4_dry_lat_g * dry_corner * steer_factor;
                }
                // On a wet road the level is its share of the live peak, less what the slip angle takes
                let combined = 1.0 - light_tc * (1.0 - tc_combined_share(share, lateral));
                let wet_target = share * nf * live * low_grip * combined * lat_steer;
                tc_eff_target += (wet_target - tc_eff_target) * driver_wet;
                stage_a_slip *= 1.0 - driver_wet * (1.0 - js::min(1.0, (live * share) / tc_base_target));
                release_share *= 1.0 - driver_wet * (1.0 - TC_WET_RELEASE_SHARE);
            }
            if non_factory {
                stage_a_slip *= NF_TC_STAGE_A_SLIP_SCALE;
                // V3's add-on TC is slow to give the torque back: on V4 that held a shift's spike for half a second
                if !v4 {
                    release_share *= NF_TC_RELEASE_SCALE;
                }
            }
            // The driven axle's weighted slip (slip speed under `TC_BLEND_MS`)
            let low_speed = speed < TC_BLEND_MS;
            let wheel_slip = |i: usize| {
                if low_speed { js::max(0.0, w[i].omega * w[i].rolling_radius - w[i].vx) / TC_BLEND_MS } else { js::max(0.0, w[i].slip_ratio) }
            };
            let axle_slip = |l: usize, r: usize| {
                let (kl, kr) = (wheel_slip(l), wheel_slip(r));
                ctl.tc_slip_max_weight * js::max(kl, kr) + ctl.tc_slip_mean_weight * (0.5 * (kl + kr))
            };
            let mut k_driven = axle_slip(dl, dr);
            if let Some([cl, cr]) = v.coupled_wheels {
                k_driven = js::max(k_driven, axle_slip(cl, cr));
            }
            let e_tc = js::max(0.0, k_driven - tc_eff_target);
            let tc2 = js::clamp(cfg.tc2_level, 1.0, 12.0);
            let tc2_norm = (tc2 - 1.0) / 11.0;
            let stage_a_cut_scale = if non_factory { NF_TC_STAGE_A_CUT_SCALE } else { 1.0 };
            let stage_a_cut = js::min(1.0, e_tc / stage_a_slip) * ctl.tc_stage_a_cut * stage_a_cut_scale * (0.55 + 0.45 * tc2_norm);
            let peak = js::max(0.04, peak_out.peak_drive_slip);
            let stage_b_scale = if non_factory { NF_TC_STAGE_B_SLOPE_SCALE } else { 1.0 };
            let stage_b_cut =
                if e_tc > stage_a_slip { ((e_tc - stage_a_slip) / peak) * (ctl.tc_stage_b_slope + ctl.tc_stage_b_slope_tc2 * tc2_norm) * stage_b_scale } else { 0.0 };
            let base_floor = ctl.tc_floor - ctl.tc_floor_per_tc2 * tc2;
            let min_throttle_share = js::max(0.05, if non_factory { base_floor * NF_TC_FLOOR_SCALE } else { base_floor });
            if elec.tc_style_road {
                let want = if e_tc > 0.0 { js::max(ROAD_TC_FLOOR, 1.0 - e_tc / ROAD_TC_FULL_CLOSE_SLIP) } else { 1.0 };
                let rate = if want < self.tc_cut { ROAD_TC_APPLY_HZ } else { ROAD_TC_RELEASE_HZ };
                self.tc_cut += (want - self.tc_cut) * js::min(1.0, rate * h);
                throttle = throttle_in * self.tc_cut;
            } else {
                let mut want = if e_tc > 0.0 { js::max(min_throttle_share, 1.0 - stage_a_cut - stage_b_cut) } else { 1.0 };
                if v4 {
                    let over = js::clamp((k_driven - tc_eff_target) / peak, -1.0, 0.5);
                    if tc_lv <= 3.0 && driver_wet < 1.0 {
                        if trim_loaded(v) {
                            self.tc_trim = race_trim(self.tc_trim, tc_lv, driver_wet, over, min_throttle_share, (0.55 + 0.45 * tc2_norm) * h);
                        }
                    } else {
                        let hold_rate = lerp(v4_dry_tc_hold_rate(tc_lv), TC_V4_HOLD_RATE, driver_wet);
                        self.tc_trim = js::clamp(self.tc_trim + hold_rate * (0.55 + 0.45 * tc2_norm) * over * h, 0.0, 1.0 - min_throttle_share);
                    }
                    want = js::max(min_throttle_share, want - self.tc_trim);
                }
                let tc_rate = elec.tc_rate_hz;
                let release_rate = if non_factory && !v4 { js::min(NF_TC_MAX_RELEASE_HZ, tc_rate * release_share) } else { tc_rate * release_share };
                let rate = if want < self.tc_cut { tc_rate } else { release_rate };
                self.tc_cut += (want - self.tc_cut) * js::min(1.0, rate * h);
                ignition_cut = self.tc_cut;
            }
        } else {
            self.tc_cut = 1.0;
            self.tc_trim = 0.0;
        }

        // ---- 4-channel ABS on each tyre's live peak
        let abs_lv = cfg.abs_level;
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let li = abs_lv as usize;
        let car_map = if cfg.endurance_abs_maps && li > 0 { Some(ENDURANCE_ABS_MAPS[li - 1]) } else { None };
        let factory_abs = cfg.factory_abs;
        let abs_wet_blend = js::clamp(js::max(v.wetness, v.water_mm / 1.0), 0.0, 1.0);
        let min_front_grip = js::min(w[0].grip_state, w[1].grip_state);
        let factory_low_grip_blend = js::max(abs_wet_blend, js::clamp((0.95 - min_front_grip) / 0.08, 0.0, 1.0));
        let v4 = v.model == PhysicsModel::V4;
        let nf = if v4 { &NF_ABS_V4 } else { &NF_ABS_V3 };
        let abs_map = (li > 0).then(|| {
            let base_share = ABS_LEVEL_PEAK_SHARE[li - 1];
            let share = if factory_abs { base_share } else { nf.peak_share[li - 1] + (base_share - nf.peak_share[li - 1]) * abs_wet_blend };
            match car_map {
                Some(m) => [share, (share * m[1]) / m[0], m[2]],
                None => [share, share, 1.0],
            }
        });
        if self.abs_cut == 1.0 {
            self.abs_wheel_cut = [1.0; 4];
            self.abs_wheel_out_cut = [1.0; 4];
            self.abs_pulse_phase = 0.0;
        }
        if let Some(map) = abs_map.filter(|_| speed > ABS_MIN_SPEED_MS && brake > 0.01) {
            let wet_blend = abs_wet_blend;
            let abs_rate = if factory_abs { elec.abs_rate_hz } else { js::min(elec.abs_rate_hz, nf.max_rate_hz + (NF_ABS_MAX_RATE_WET - nf.max_rate_hz) * wet_blend) };
            let [guard_gain, guard_deadband, guard_floor] = elec.abs_rear_slip_angle_guard;
            let car_decel = js::max(0.0, -self.last_ax_ms2);
            let reapply = if factory_abs { map[2] } else { map[2] * (nf.reapply + (NF_ABS_REAPPLY_WET - nf.reapply) * wet_blend) };
            let anticipation = if factory_abs {
                ctl.abs_anticipation_s * (F_ABS_ANTICIPATION_DRY + (F_ABS_ANTICIPATION_WET - F_ABS_ANTICIPATION_DRY) * factory_low_grip_blend)
            } else {
                ctl.abs_anticipation_s * (NF_ABS_ANTICIPATION_DRY + (NF_ABS_ANTICIPATION_WET - NF_ABS_ANTICIPATION_DRY) * wet_blend)
            };
            let (pulse_hz, vent_duty, vent_depth_dry) =
                if factory_abs { (F_ABS_PULSE_HZ, F_ABS_VENT_DUTY, if v4 { F_ABS_V4_VENT_DEPTH_DRY } else { F_ABS_VENT_DEPTH_DRY }) } else { (NF_ABS_PULSE_HZ, NF_ABS_VENT_DUTY, nf.vent_depth) };
            let vent_depth = vent_depth_dry * (1.0 - wet_blend);
            let in_vent_window = pulse_hz > 0.0 && vent_depth > 0.0 && self.abs_cut < 0.995 && self.abs_pulse_phase < vent_duty;
            let mut min_cut = 1.0;
            // V4: the most pressure a rear gets, what its slip angle leaves of its share. The valve alone cuts in
            // proportion to the slip over its target, so where a corner leaves little it let most of the pedal through
            let mut rear_cap = [1.0; 4];
            let mut step_out = AbsChannelStepOut::default();
            for (i, wi) in w.iter().enumerate() {
                let wheel_accel = (wi.omega - self.prev_wheel_omega[i]) / js::max(1e-4, h);
                let share = map[usize::from(i >= 2)];
                let mut rear_lat_guard = if i >= 2 { js::max(guard_floor, 1.0 - guard_gain * js::max(0.0, wi.slip_angle_rad.abs() - guard_deadband)) } else { 1.0 };
                // V4: a rear's share of its peak is of the brakes and the corner together, as the wet TC's is of the engine
                // and the corner, so what its slip angle takes comes off. The guard alone takes 8 % at 5 degrees, where
                // most of the fleet's tyres have nothing left, and a car braked into a corner lost its rear
                if v4 && i >= 2 && wi.peak_slip_angle_rad > 0.0 {
                    let lateral = js::min(1.0, wi.slip_angle_rad.abs() / wi.peak_slip_angle_rad);
                    rear_lat_guard = js::min(rear_lat_guard, tc_combined_share(share, lateral));
                    rear_cap[i] = js::max(ctl.abs_floor, rear_lat_guard);
                }
                let eff_target = compute_abs_wheel_target(&AbsTargetInput {
                    peak_brake_slip: wi.peak_brake_slip_ratio,
                    nominal_peak_brake_slip: wi.nominal_peak_brake_slip,
                    grip_state: wi.grip_state,
                    rear_lat_guard,
                    map_share: Some(share),
                    table_target: 0.0,
                });
                step_abs_channel_valve(
                    &AbsChannelStepInput {
                        current_cut: self.abs_wheel_cut[i],
                        slip_lock: if v4 { abs_wheel_slip(wi) } else { -wi.slip_ratio },
                        wheel_accel_rad_s2: wheel_accel,
                        car_decel_rad_s2: car_decel / js::max(0.15, wi.rolling_radius),
                        rolling_radius_m: wi.rolling_radius,
                        speed_ms: speed,
                        eff_target,
                        grip_state: wi.grip_state,
                        abs_rate_hz: abs_rate,
                        abs_apply_share: ctl.abs_apply_share,
                        abs_release_share: ctl.abs_release_share,
                        reapply_scale: reapply,
                        abs_gain: ctl.abs_gain,
                        abs_floor: ctl.abs_floor,
                        abs_anticipation_s: anticipation,
                        h,
                        hold_band_share: None,
                        decel_gate_share: if !factory_abs { nf.decel_gate_share } else if v4 { F_ABS_V4_DECEL_GATE_SHARE } else { None },
                    },
                    &mut step_out,
                );
                // While the outlet vents, the inlet stays shut
                self.abs_wheel_cut[i] = if in_vent_window && step_out.cut > self.abs_wheel_cut[i] { self.abs_wheel_cut[i] } else { step_out.cut };
                min_cut = js::min(min_cut, self.abs_wheel_cut[i]);
            }
            if pulse_hz > 0.0 && min_cut < 0.995 {
                self.abs_pulse_phase = (self.abs_pulse_phase + h * pulse_hz) % 1.0;
            } else {
                self.abs_pulse_phase = 0.0;
            }
            let pulse = if vent_depth > 0.0 && min_cut < 0.995 { abs_solenoid_pulse_factor(self.abs_pulse_phase, vent_duty, vent_depth) } else { 1.0 };
            let indep = if factory_abs { 1.0 } else { nf.independence + (NF_ABS_INDEPENDENCE_WET - nf.independence) * wet_blend };
            let mut min_out = 1.0;
            for i in 0..4 {
                let cut = self.abs_wheel_cut[i];
                let coupled = if !factory_abs && min_cut < 1.0 { min_cut + indep * (cut - min_cut) } else { cut };
                let mod_active = js::clamp((0.995 - coupled) / 0.03, 0.0, 1.0);
                self.abs_wheel_out_cut[i] = coupled * (1.0 - mod_active * (1.0 - pulse));
                min_out = js::min(min_out, self.abs_wheel_out_cut[i]);
            }
            self.abs_cut = min_out;
            // Not in `abs_cut`: a cap a corner sets is not the ABS stepping in
            for i in 2..4 {
                self.abs_wheel_out_cut[i] = js::min(self.abs_wheel_out_cut[i], rear_cap[i]);
            }
        } else {
            self.abs_cut = 1.0;
            self.abs_wheel_cut = [1.0; 4];
            self.abs_wheel_out_cut = [1.0; 4];
            self.abs_pulse_phase = 0.0;
        }
        self.prev_wheel_omega = core::array::from_fn(|i| w[i].omega);
        (throttle, ignition_cut, self.abs_wheel_out_cut)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_web_json_and_the_flat_json_read() {
        let web = r#"{"version":1,"vehicle":"amg-gt3","preset":"semi_pro","auto_shift":true,"auto_clutch":false,
            "levels":{"tc":3,"tc2":5,"tc_slip_angle":0,"abs":3},
            "steering":{"gamepad_assist":true,"rim_speed_deg_s":900,"steer_ratio":12.6,
              "controller":{"self_steer_response":0.37,"damping_strength":0.37,"max_self_steer_angle_deg":25,"max_dynamic_limit_reduction":5,"countersteer_response":0.2,"target_slip":0.85,"rate_increase_with_speed":0,"steering_rate":1},
              "keyboard":{"self_steer_response":0.37,"damping_strength":0.37,"max_self_steer_angle_deg":25,"max_dynamic_limit_reduction":5,"countersteer_response":0.2,"target_slip":0.85,"rate_increase_with_speed":-0.25,"rise_scale":1,"return_scale":1,"sensitivity":1},
              "keyboard_steer":null},
            "car":{"abs_allowed":true,"endurance_abs_maps":false,"tc_slip_angle_dial":false,"factory_tc":true,
              "assist_dials":{"pro":{"tc_level":3,"tc2_level":5,"abs_level":3}},
              "electronics":{"abs_levels":[0.08,0.09,0.1,0.11,0.12,0.13,0.14,0.15,0.16,0.17,0.18,0.19],"abs_default":0.15,"abs_rate_hz":240,
                "tc_levels":[0.047,0.05,0.055,0.059,0.065,0.07,0.077,0.084,0.091,0.098,0.145,0.223],"tc_default":0.1,"tc_rate_hz":130,"tc_min_speed_kmh":7.2,
                "tc_steer_tightening":{"full_at_rim_deg":90,"floor":0.7}}}}"#;
        let c = DriverAidsConfig::from_json_str(web).unwrap();
        assert!(c.enabled && c.gamepad_assist && c.factory_tc && c.factory_abs);
        assert_eq!((c.tc_level, c.tc2_level, c.tc_slip_angle_level, c.abs_level), (3.0, 5.0, Some(0.0), 3.0));
        assert_eq!((c.auto_shift, c.auto_clutch), (Some(true), Some(false)));
        assert_eq!(c.electronics.tc_levels.unwrap()[9], 0.098);
        assert_eq!(c.electronics.tc_steer_tightening, Some([90.0, 0.7]));
        assert_eq!(c.keyboard.assist.rate_increase_with_speed, -0.25);
        // The flat form: off unless it says so; the sliders resolved as `deviceAssistTuning` does
        let flat = DriverAidsConfig::from_json_str(r#"{"tc_level": 4}"#).unwrap();
        assert!(!flat.enabled);
        let flat = DriverAidsConfig::from_json_str(
            r#"{"enabled": true, "tc_level": 3.4, "tc2_level": 0, "abs_level": 13, "is_non_factory_tc": true, "rim_lock_deg": 540,
                "keyboard_tuning": {"self_steer_strength": 0.85, "sensitivity": 3},
                "keyboard_steer": {"base_rise_s": 0.11, "base_return_s": 0.28, "curve": {"low_speed_rate": 1.3, "high_speed_rate": 0.8, "return_rate": 1}},
                "pad_tuning": {"speed_sensitivity": 0.25, "steering_rate": 1.4},
                "tc_lateral_tightening": {"gain": 0.2, "exponent": 1.1, "floor": 0.5}}"#,
        )
        .unwrap();
        assert!(flat.enabled && !flat.factory_tc && flat.factory_abs);
        assert_eq!((flat.tc_level, flat.tc2_level, flat.abs_level, flat.rim_lock_deg), (3.0, 1.0, 12.0, Some(540.0)));
        assert_eq!((flat.keyboard.rise_scale, flat.keyboard.return_scale, flat.keyboard.sensitivity), (2.0, 0.5, 1.5));
        assert!((flat.keyboard.assist.self_steer_response - (0.85 * 0.5 + 0.12)).abs() < 1e-12);
        assert!((flat.controller.assist.rate_increase_with_speed - ((1.0 - 0.25) * 0.2 - 0.1)).abs() < 1e-12);
        assert_eq!(flat.controller.steering_rate, 1.4);
        assert_eq!(flat.keyboard_steer.unwrap().low_speed_rate, 1.3);
        assert_eq!(flat.electronics.tc_lateral_tightening, [0.2, 1.1, 0.5]);
        for bad in [
            "[1]",
            "not json",
            r#"{"version": 2}"#,
            r#"{"levels": {"tc": "three"}}"#,
            r#"{"enabled": true, "tc_levels": [0.1]}"#,
            r#"{"enabled": true, "rim_lock_deg": 0}"#,
            r#"{"car": {"electronics": {"tc_style": "rally"}}}"#,
        ] {
            assert!(DriverAidsConfig::from_json_str(bad).is_err(), "{bad} was read");
        }
    }

    #[test]
    fn js_sign_keeps_zero_so_a_left_key_from_centre_steers_in_at_the_rise_rate() {
        // `Math.sign(0)` is 0: from centre a key is not centring, either way
        for dir in [-1.0, 1.0] {
            let kb_state: f64 = 0.0;
            assert!(!(kb_state.abs() - sign(kb_state) * dir > 0.0));
        }
        assert_eq!((sign(0.0), sign(-0.0).is_sign_negative(), sign(-2.0), js::round(2.5), js::round(-2.5)), (0.0, true, -1.0, 3.0, -2.0));
    }

    #[test]
    fn the_devices_name_the_source() {
        let d = |steer, pad_steer, kb_steer, rim| DriverDevices { steer, pad_steer, kb_steer, steer_left: 0.0, steer_right: 0.0, rim };
        let a = SteeringAssist::default();
        let pick = |dev: DriverDevices, last| a.pick_source(sign(dev.steering_inputs(last).keys.unwrap_or(0.0)), &dev.steering_inputs(last));
        assert_eq!(pick(d(0.3, 0.0, 0.0, true), None), SteeringSource::Direct);
        assert_eq!(pick(d(-1.0, 0.0, -1.0, false), None), SteeringSource::Keyboard);
        assert_eq!(pick(d(0.4, 0.4, 0.0, false), None), SteeringSource::Controller);
        assert_eq!(pick(d(0.2, 0.0, 0.0, false), Some(SteeringSource::Controller)), SteeringSource::Direct);
        assert_eq!(pick(d(0.0, 0.0, 0.0, false), Some(SteeringSource::Controller)), SteeringSource::Controller);
        assert_eq!(pick(d(0.0, 0.0, 0.0, false), None), SteeringSource::Direct);
    }

    #[test]
    fn the_keyboard_ramp_is_the_same_both_ways() {
        // A left and a right key from rest ramp the smoothers by the same amount, mirrored
        let cfg = DriverAidsConfig { enabled: true, ..DriverAidsConfig::default() };
        let car = AssistCarState {
            vx_ms: 30.0,
            vy_ms: 0.0,
            yaw_rate_rad_s: 0.0,
            cg_to_front_axle_m: 1.6,
            cg_to_rear_axle_m: 1.4,
            wheelbase_m: 3.0,
            max_steer_angle_rad: 0.35,
            front_peak_slip_rad: 0.12,
            brake: 0.0,
            max_lateral_accel: 20.0,
            slip: AxleSlip { front_on_road: true, front_grounded: true, ..AxleSlip::default() },
            front_compliance_rad: 0.0,
            wetness: 0.0,
            rears_limit_keys: false,
        };
        let run = |key: f64| {
            let mut a = SteeringAssist::default();
            let inputs = SteeringInputs { keys: Some(key), pad: Some(0.0), ..SteeringInputs::default() };
            (0..200).map(|_| a.steer(&inputs, 0.0, true, &cfg, |_| car, 0.002)).collect::<Vec<f64>>()
        };
        let (left, right) = (run(-1.0), run(1.0));
        for (l, r) in left.iter().zip(&right) {
            assert_eq!(*l, -*r);
        }
        assert!(right[199] > 0.05 && right[199] <= 1.0, "{}", right[199]);
    }

    /// A pad, key or wheel trace through the assist at `speed` (m/s): a step, a flick, a weave and a slide, with a
    /// yaw rate that swings after the steer the way a car's does.
    fn assist_trace(cfg: &DriverAidsConfig, speed: f64, device: &str) -> Vec<f64> {
        let mut a = SteeringAssist::default();
        let (mut yaw, mut yaw_rate, mut out) = (0.0_f64, 0.0_f64, Vec::new());
        let mut last = 0.0_f64;
        for i in 0..2500_u32 {
            let t = f64::from(i) * 0.002;
            let stick = if t < 1.0 {
                0.2
            } else if t < 1.3 {
                1.0
            } else if t < 1.6 {
                -1.0
            } else if t < 3.6 {
                0.2 * det64::sin(core::f64::consts::PI * t)
            } else {
                0.6
            };
            // Past 4 s the fronts slide
            let nd = if t > 4.0 { 0.6 + 0.4 * (t - 4.0) } else { 0.3 };
            let inputs = match device {
                "pad" => SteeringInputs { pad: Some(stick), keys: Some(0.0), ..SteeringInputs::default() },
                "keys" => SteeringInputs { keys: Some(sign(stick)), pad: Some(0.0), ..SteeringInputs::default() },
                _ => SteeringInputs { analog: Some(stick), rim: true, ..SteeringInputs::default() },
            };
            let car = AssistCarState {
                vx_ms: speed,
                vy_ms: -0.05 * yaw_rate * speed,
                yaw_rate_rad_s: yaw_rate,
                cg_to_front_axle_m: 1.4,
                cg_to_rear_axle_m: 1.3,
                wheelbase_m: 2.7,
                max_steer_angle_rad: 0.3,
                front_peak_slip_rad: 0.12,
                brake: 0.0,
                max_lateral_accel: 18.0,
                slip: AxleSlip { front_slip_deg: nd * 7.0, front_nd_slip: nd, rear_nd_slip: 0.8 * nd, front_on_road: true, front_grounded: true, ..AxleSlip::default() },
                front_compliance_rad: 0.004,
                wetness: 0.0,
                rears_limit_keys: false,
            };
            let s = a.steer(&inputs, 0.0, true, cfg, |_| car, 0.002);
            // A lightly damped yaw mode at 2.2 Hz under the steer
            let target = 0.3 * last * speed / (2.7 + 0.0026 * speed * speed);
            let w = 2.0 * core::f64::consts::PI * 2.2;
            yaw += (w * w * (target - yaw_rate) - 2.0 * 0.25 * w * yaw) * 0.002;
            yaw_rate += yaw * 0.002;
            last = s;
            out.push(s);
        }
        out
    }

    /// FNV-1a over the trace's bits
    fn trace_fingerprint(trace: &[f64]) -> u64 {
        trace.iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, v| v.to_bits().to_le_bytes().iter().fold(h, |h, b| (h ^ u64::from(*b)).wrapping_mul(0x0100_0000_01b3)))
    }

    /// The traces' fingerprints before the pad's yaw steadying and return ratio existed
    const TODAY: [(&str, f64, u64); 7] = [
        ("pad", 25.0, 0x57bb_4db3_d42a_92c8),
        ("pad", 55.0, 0x9ee6_ce2a_d371_798c),
        ("pad", 75.0, 0xd622_7517_9bc6_07a9),
        ("keys", 25.0, 0xcdd0_9652_3203_e1c4),
        ("keys", 55.0, 0x88ed_4368_3475_e28f),
        ("keys", 75.0, 0x53d6_e065_89a7_e6b0),
        ("wheel", 75.0, 0xc5ec_f2ad_c99b_1e02),
    ];

    fn web_aids(controller_extra: &str) -> DriverAidsConfig {
        DriverAidsConfig::from_json_str(&format!(
            r#"{{"version":1,"steering":{{"gamepad_assist":true,"controller":{{"steering_rate":1{controller_extra}}}}}}}"#
        ))
        .unwrap()
    }

    #[test]
    fn the_pad_steadying_off_steers_as_today_bit_for_bit() {
        let absent = web_aids("");
        let zero = web_aids(r#","pad_yaw_steady":0,"pad_return_ratio":1"#);
        let flat = DriverAidsConfig::from_json_str(r#"{"enabled":true,"pad_tuning":{"pad_yaw_steady":0,"pad_return_ratio":1}}"#).unwrap();
        assert_eq!((absent.controller.pad_yaw_steady, absent.controller.pad_return_ratio), (0.0, 1.0));
        assert_eq!(absent, zero);
        let default = DriverAidsConfig { enabled: true, ..DriverAidsConfig::default() };
        for cfg in [&default, &flat] {
            for (device, speed, fp) in TODAY {
                assert_eq!(trace_fingerprint(&assist_trace(cfg, speed, device)), fp, "{device} at {speed} m/s");
            }
        }
    }

    #[test]
    fn the_pad_steadying_leaves_the_keys_the_wheel_and_low_speed_alone() {
        let mut on = DriverAidsConfig { enabled: true, ..DriverAidsConfig::default() };
        on.controller.pad_yaw_steady = 1.0;
        on.controller.pad_return_ratio = 2.0;
        for (device, speed, fp) in TODAY.iter().filter(|(d, ..)| *d != "pad") {
            assert_eq!(trace_fingerprint(&assist_trace(&on, *speed, device)), *fp, "{device} at {speed} m/s");
        }
        // Below 120 km/h the steadying is nil: with the return ratio at 1 the pad steers as today
        on.controller.pad_return_ratio = 1.0;
        assert_eq!(trace_fingerprint(&assist_trace(&on, 25.0, "pad")), TODAY[0].2);
        // At speed it steers, and the return ratio on its own changes the pad too
        let off = DriverAidsConfig { enabled: true, ..DriverAidsConfig::default() };
        let (a, b) = (assist_trace(&off, 75.0, "pad"), assist_trace(&on, 75.0, "pad"));
        assert!(a.iter().zip(&b).any(|(x, y)| (x - y).abs() > 1e-3));
        on.controller.pad_yaw_steady = 0.0;
        on.controller.pad_return_ratio = 2.0;
        assert_ne!(trace_fingerprint(&assist_trace(&on, 55.0, "pad")), TODAY[1].2);
    }

    #[test]
    fn the_pad_steadying_is_capped_and_fades_at_full_stick() {
        let car = AssistCarState {
            vx_ms: 80.0,
            vy_ms: 0.0,
            yaw_rate_rad_s: 5.0,
            cg_to_front_axle_m: 1.4,
            cg_to_rear_axle_m: 1.3,
            wheelbase_m: 2.7,
            max_steer_angle_rad: 0.3,
            front_peak_slip_rad: 0.12,
            brake: 0.0,
            max_lateral_accel: 18.0,
            slip: AxleSlip { front_nd_slip: 0.3, ..AxleSlip::default() },
            front_compliance_rad: 0.0,
            wetness: 0.0,
            rears_limit_keys: false,
        };
        let lock_deg = car.max_steer_angle_rad * RAD2DEG;
        let kick = |stick: f64, nd: f64| {
            let car = AssistCarState { slip: AxleSlip { front_nd_slip: nd, ..car.slip }, ..car };
            SteeringAssist::default().yaw_steadying(&car, 0.0, 1.0, 80.0, lock_deg, stick, 0.002)
        };
        // A sudden swing to the right is met by a steer to the left, no more than the cap
        assert_eq!(kick(0.0, 0.3), -PAD_YAW_STEADY_CAP_SHARE);
        assert_eq!(kick(1.0, 0.3), 0.0);
        assert_eq!(kick(0.0, 1.0), 0.0);
        assert!((kick(0.5, 0.3) + 0.5 * PAD_YAW_STEADY_CAP_SHARE).abs() < 1e-15);
    }

    #[test]
    fn the_pad_steadying_lets_a_steady_corner_be() {
        // A held stick and a steady yaw rate: once the washouts settle the steadying adds nothing
        let off = DriverAidsConfig { enabled: true, ..DriverAidsConfig::default() };
        let mut on = off.clone();
        on.controller.pad_yaw_steady = 1.0;
        let car = AssistCarState {
            vx_ms: 70.0,
            vy_ms: -0.3,
            yaw_rate_rad_s: 0.25,
            cg_to_front_axle_m: 1.4,
            cg_to_rear_axle_m: 1.3,
            wheelbase_m: 2.7,
            max_steer_angle_rad: 0.3,
            front_peak_slip_rad: 0.12,
            brake: 0.0,
            max_lateral_accel: 18.0,
            slip: AxleSlip { front_nd_slip: 0.4, front_on_road: true, front_grounded: true, ..AxleSlip::default() },
            front_compliance_rad: 0.004,
            wetness: 0.0,
            rears_limit_keys: false,
        };
        let inputs = SteeringInputs { pad: Some(0.3), keys: Some(0.0), ..SteeringInputs::default() };
        let (mut a, mut b) = (SteeringAssist::default(), SteeringAssist::default());
        let (mut x, mut y) = (0.0, 0.0);
        for _ in 0..1500 {
            x = a.steer(&inputs, 0.0, true, &off, |_| car, 0.002);
            y = b.steer(&inputs, 0.0, true, &on, |_| car, 0.002);
        }
        assert!((x - y).abs() < 1e-9, "{x} against {y}");
    }

    /// A car 20° out of a right-hand turn at 30 m/s, its rears far past their peak slip
    fn sliding_car() -> AssistCarState {
        AssistCarState {
            vx_ms: 30.0 * det64::cos(20.0 * DEG2RAD),
            vy_ms: 30.0 * det64::sin(20.0 * DEG2RAD),
            yaw_rate_rad_s: 0.3,
            cg_to_front_axle_m: 1.4,
            cg_to_rear_axle_m: 1.3,
            wheelbase_m: 2.7,
            max_steer_angle_rad: 0.4,
            front_peak_slip_rad: 0.12,
            brake: 0.0,
            max_lateral_accel: 14.0,
            slip: AxleSlip { front_nd_slip: 1.0, rear_nd_slip: 3.0, front_on_road: true, front_grounded: true, ..AxleSlip::default() },
            front_compliance_rad: 0.0,
            wetness: 0.0,
            rears_limit_keys: false,
        }
    }

    /// Where the device steers the front wheels (deg, + right) after `s` seconds of `car`, and the share let go of
    fn settled_deg(cfg: &DriverAidsConfig, inputs: &SteeringInputs, car: AssistCarState, s: f64) -> (f64, f64) {
        let mut a = SteeringAssist::default();
        let mut out = 0.0;
        let mut t = 0.0;
        while t < s {
            out = a.steer(inputs, 0.0, true, cfg, |_| car, 0.002);
            t += 0.002;
        }
        (out * car.max_steer_angle_rad * RAD2DEG, a.hands_off)
    }

    #[test]
    fn a_held_key_gives_way_to_the_rears_and_leaves_a_slide_the_pedals_start_to_the_driver() {
        let key = SteeringInputs { keys: Some(1.0), pad: Some(0.0), ..SteeringInputs::default() };
        let base = AssistCarState { slip: AxleSlip { rear_peak_deg: 6.0, front_on_road: false, ..sliding_car().slip }, ..sliding_car() };
        // A right turn at 30 m/s with the rears 8 degrees out, their whole slip `rear_nd_slip` of its peak
        let steers = |rear_nd_slip: f64, rears_limit_keys: bool| {
            let vy_ms = 30.0 * det64::tan(8.0 * DEG2RAD) - base.yaw_rate_rad_s * base.cg_to_rear_axle_m;
            let slip = AxleSlip { rear_nd_slip, ..base.slip };
            settled_deg(&web_aids(""), &key, AssistCarState { vx_ms: 30.0, vy_ms, slip, rears_limit_keys, ..base }, 2.0).0
        };
        // Sideways: the fronts give way. Spinning: they stay where the driver puts them
        assert!(steers(1.35, true) < steers(1.35, false) - 1.0, "{} {}", steers(1.35, true), steers(1.35, false));
        assert_eq!(steers(10.0, true).to_bits(), steers(10.0, false).to_bits());
    }

    #[test]
    fn the_pad_let_go_in_a_slide_steers_where_the_front_axle_travels() {
        let (today, on) = (web_aids(""), web_aids(r#","pad_free_wheel":1"#));
        let car = sliding_car();
        let travel = det64::atan2(-car.vy_ms + car.yaw_rate_rad_s * car.cg_to_front_axle_m, car.vx_ms) * RAD2DEG;
        let stick = |x: f64| SteeringInputs { pad: Some(x), keys: Some(0.0), ..SteeringInputs::default() };
        // Today's self-steer stops short of it, and leaves the fronts at a slip where they grip
        let (short, held) = settled_deg(&today, &stick(0.0), car, 1.0);
        assert!(travel < -19.0 && short > travel + 5.0, "{short} against {travel}");
        assert_eq!(held, 0.0);
        // (the yaw damping comes on top, as in a turn)
        let undamped = |extra: &str| web_aids(&format!(r#","damping_strength":0{extra}"#));
        let (free, gone) = settled_deg(&undamped(r#","pad_free_wheel":1"#), &stick(0.0), car, 1.0);
        assert!((free - travel).abs() < 1e-9, "{free} against {travel}");
        assert_eq!(gone, 1.0);
        let damping = on.controller.assist.damping_strength * car.yaw_rate_rad_s * 0.15 * 30.0;
        assert!((settled_deg(&on, &stick(0.0), car, 1.0).0 - (travel - damping)).abs() < 1e-9 && damping > 0.4);
        // Half way is half way there from today's; the most it may turn to by itself holds in a slide too, and none is none
        let (half, _) = settled_deg(&undamped(r#","pad_free_wheel":0.5"#), &stick(0.0), car, 1.0);
        let (own, _) = settled_deg(&undamped(""), &stick(0.0), car, 1.0);
        assert!((half - 0.5 * (own + travel)).abs() < 1e-9, "{half} between {own} and {travel}");
        for most in [5.0, 10.0, 15.0] {
            let capped = undamped(&format!(r#","pad_free_wheel":1,"max_self_steer_angle_deg":{most}"#));
            assert!((settled_deg(&capped, &stick(0.0), car, 1.0).0 + most).abs() < 1e-9);
        }
        assert_eq!(settled_deg(&undamped(r#","pad_free_wheel":0,"max_self_steer_angle_deg":0"#), &stick(0.0), car, 1.0), (0.0, 0.0));
        // The keys and a wheel steer as today
        for inputs in [SteeringInputs { keys: Some(1.0), pad: Some(0.0), ..SteeringInputs::default() }, SteeringInputs { analog: Some(0.3), rim: true, ..SteeringInputs::default() }] {
            assert_eq!(settled_deg(&on, &inputs, car, 1.0), settled_deg(&today, &inputs, car, 1.0));
        }
    }

    /// `car` with its rears spinning: a slide the pedals started, which the rears' limit leaves to the driver
    fn spinning(car: AssistCarState) -> AssistCarState {
        AssistCarState { slip: AxleSlip { rear_nd_slip: 10.0, ..car.slip }, ..car }
    }

    // Reconstruct both axle velocities from their travel angles at 99 km/h.
    fn powered_slide(side: f64, t: f64) -> AssistCarState {
        let base = spinning(sliding_car());
        let front = det64::tan(-side * lerp(3.7, 8.5, t) * DEG2RAD);
        let rear = det64::tan(-side * lerp(8.6, 13.1, t) * DEG2RAD);
        let yaw_per_speed = (front - rear) / base.wheelbase_m;
        let lateral = yaw_per_speed * base.cg_to_front_axle_m - front;
        let vx_ms = (99.0 / 3.6) / js::hypot(1.0, lateral);
        AssistCarState {
            vx_ms,
            vy_ms: lateral * vx_ms,
            yaw_rate_rad_s: yaw_per_speed * vx_ms,
            front_peak_slip_rad: 5.5 * DEG2RAD,
            front_compliance_rad: side * 0.2 * DEG2RAD,
            wetness: 0.0,
            max_lateral_accel: 21.5,
            slip: AxleSlip { rear_peak_deg: 6.0, ..base.slip },
            rears_limit_keys: true,
            ..base
        }
    }

    #[test]
    fn a_held_pad_follows_powered_front_travel_through_zero_in_both_directions() {
        let cfg = web_aids(r#","pad_free_wheel":1"#);
        for side in [-1.0, 1.0] {
            let inputs = SteeringInputs { pad: Some(side), ..SteeringInputs::default() };
            let mut a = SteeringAssist::default();
            let mut previous = 0.0;
            for step in -500..=100 {
                let t = f64::from(step.max(0)) / 100.0;
                let car = powered_slide(side, t);
                let wheel = side * a.steer(&inputs, 0.0, true, &cfg, |_| car, 0.002) * car.max_steer_angle_rad * RAD2DEG;
                if step >= 0 {
                    let speed = 99.0 / 3.6;
                    let excess = js::max(0.0, car.yaw_rate_rad_s.abs() - 1.1 * car.max_lateral_accel / speed);
                    let slip = wheel + lerp(3.7, 8.5, t) + 0.2;
                    let expected = 5.5 * v4_pad_target_slip(cfg.controller.assist.target_slip) - 2.5 * excess * car.wheelbase_m * RAD2DEG / speed;
                    assert!((slip - expected).abs() < 0.001, "{side} step {step}: {slip} vs {expected}");
                    assert!(step == 0 || (0.0..0.1).contains(&(previous - wheel)), "{previous} to {wheel}");
                    assert!(step != 0 || wheel > 0.0);
                }
                previous = wheel;
            }
            assert!(previous < -3.0);
        }
    }

    #[test]
    fn powered_travel_follow_leaves_centre_countersteer_donuts_and_disabled_pads_alone() {
        // Explicit pad_target_slip=0.85 isolates powered travel-follow from V4's promoted default target_slip (0.94).
        let cfg = web_aids(r#","pad_free_wheel":1,"pad_target_slip":0.85"#);
        let off = web_aids(r#","pad_target_slip":0.85,"pad_pure":true"#);
        let car = powered_slide(1.0, 1.0);
        let donut = AssistCarState { vx_ms: 6.0, vy_ms: 2.0, ..car };
        // Centre (stick=0) during an active pedal slide intentionally moderates V4 hands-off authority; countersteer
        // and donuts stay bit-for-bit identical to legacy. The pure comparison uses the upstream-style
        // limits (no yaw-rate guard, no powered travel-follow).
        for (aids, stick, state) in [(&cfg, -0.7, car), (&cfg, 1.0, donut)] {
            let inputs = SteeringInputs { pad: Some(stick), ..SteeringInputs::default() };
            let legacy = AssistCarState { rears_limit_keys: false, ..state };
            assert_eq!(settled_deg(aids, &inputs, state, 1.0), settled_deg(aids, &inputs, legacy, 1.0));
        }
        let held = SteeringInputs { pad: Some(1.0), ..SteeringInputs::default() };
        let (off_v4_deg, off_v4_gone) = settled_deg(&off, &held, car, 1.0);
        let (off_legacy_deg, off_legacy_gone) = settled_deg(&off, &held, AssistCarState { rears_limit_keys: false, ..car }, 1.0);
        let (on_v4_deg, _) = settled_deg(&cfg, &held, car, 1.0);
        assert_eq!((off_v4_gone, off_legacy_gone), (0.0, 0.0));
        assert!(off_v4_deg >= off_legacy_deg && off_v4_deg > on_v4_deg + 1.0, "off_v4={off_v4_deg} off_legacy={off_legacy_deg} on_v4={on_v4_deg}");
        let centre = SteeringInputs { pad: Some(0.0), ..SteeringInputs::default() };
        let v4_zero = settled_deg(&cfg, &centre, car, 1.0);
        let legacy_zero = settled_deg(&cfg, &centre, AssistCarState { rears_limit_keys: false, ..car }, 1.0);
        assert!(v4_zero.1 < legacy_zero.1 && v4_zero.0.abs() < legacy_zero.0.abs(), "{v4_zero:?} vs {legacy_zero:?}");
    }

    #[test]
    fn excess_yaw_can_remove_but_never_reverse_a_held_pads_slip_request() {
        let cfg = web_aids(r#","pad_free_wheel":1"#);
        let inputs = SteeringInputs { pad: Some(1.0), ..SteeringInputs::default() };
        let car = AssistCarState { max_lateral_accel: 5.0, ..powered_slide(1.0, 1.0) };
        let wheel = settled_deg(&cfg, &inputs, car, 1.0).0;
        assert!((wheel + 8.5 + 0.2).abs() < 0.001, "{wheel}");
    }

    #[test]
    fn the_pad_held_into_a_donut_reaches_full_lock_and_into_a_slide_at_speed_does_not() {
        let (today, on) = (web_aids(""), web_aids(r#","pad_free_wheel":1"#));
        let full = SteeringInputs { pad: Some(1.0), keys: Some(0.0), ..SteeringInputs::default() };
        let slide = |speed: f64| AssistCarState { vx_ms: speed * det64::cos(20.0 * DEG2RAD), vy_ms: speed * det64::sin(20.0 * DEG2RAD), yaw_rate_rad_s: 9.0 / speed, ..spinning(sliding_car()) };
        let lock_deg = sliding_car().max_steer_angle_rad * RAD2DEG;
        for speed in [5.0, 7.0] {
            for car in [slide(speed), AssistCarState { slip: sliding_car().slip, ..slide(speed) }] {
                let (deg, let_go) = settled_deg(&on, &full, car, 1.0);
                assert!((deg - lock_deg).abs() < 1e-9 && let_go == 0.0, "{deg} of {lock_deg} at {speed} m/s");
            }
        }
        // At 65 km/h and up the grip limit is what it was before the free wheel, and in between it opens step by step
        let held = |cfg: &DriverAidsConfig, speed: f64| settled_deg(cfg, &full, slide(speed), 1.0).0;
        for speed in [18.0, 21.0, 30.0, 50.0] {
            assert!((held(&on, speed) - held(&today, speed)).abs() < 1e-9, "{speed} m/s");
            assert!(held(&on, speed) < 0.2 * lock_deg);
        }
        let opens: Vec<f64> = (0..=44).map(|k| held(&on, 7.0 + 0.25 * f64::from(k))).collect();
        assert!(opens.windows(2).all(|w| w[1] <= w[0] + 1e-9 && w[0] - w[1] < 0.05 * lock_deg), "{opens:?}");
        // Against the slide the limit stays: past the front axle's travel, short of full lock
        let car = AssistCarState { vy_ms: 0.6 * sliding_car().vy_ms, ..sliding_car() };
        let (deg, _) = settled_deg(&on, &SteeringInputs { pad: Some(-1.0), ..full }, car, 1.0);
        assert!(deg < -12.0 && deg > -0.9 * lock_deg, "{deg} of {lock_deg}");
    }

    #[test]
    fn a_thumb_that_only_rests_on_the_stick_leaves_the_free_wheel_most_of_its_way() {
        let on = web_aids(r#","pad_free_wheel":1,"damping_strength":0"#);
        let at = |x: f64| settled_deg(&on, &SteeringInputs { pad: Some(x), keys: Some(0.0), ..SteeringInputs::default() }, spinning(sliding_car()), 1.0).0;
        let (free, held) = (at(1e-9), at(1.0));
        for x in [0.1, 0.3, 0.6, 0.9] {
            assert!((at(x) - (free * (1.0 - x * x) + held * x)).abs() < 1e-6, "{} at {x}, {free} let go, {held} held in", at(x));
        }
        // Turned against the slide it always steers further than let go of
        let mut last = free;
        for x in [-0.1, -0.3, -0.6, -1.0] {
            assert!(at(x) < last || at(x) <= -0.9 * 0.4 * RAD2DEG, "{} at {x} after {last}", at(x));
            last = at(x);
        }
    }

    #[test]
    fn a_stick_held_into_a_turn_gives_way_to_the_rears_without_a_jump() {
        let on = web_aids(r#","pad_free_wheel":1"#);
        let full = SteeringInputs { pad: Some(1.0), keys: Some(0.0), ..SteeringInputs::default() };
        let base = AssistCarState { yaw_rate_rad_s: 0.35, slip: AxleSlip { rear_peak_deg: 6.0, front_on_road: false, ..sliding_car().slip }, ..sliding_car() };
        // A steady turn at 50 m/s, the rears' slip at `share` of their peak: the fronts' slip at a stick held full in
        // (off the road, where the fronts' peak is not learned)
        let front_slip = |share: f64| {
            let vx = 50.0;
            let slip = AxleSlip { rear_nd_slip: share, ..base.slip };
            let car = AssistCarState { vx_ms: vx, vy_ms: vx * det64::tan(share * 6.0 * DEG2RAD) - base.yaw_rate_rad_s * base.cg_to_rear_axle_m, slip, ..base };
            let travel = det64::atan2(-car.vy_ms + car.yaw_rate_rad_s * car.cg_to_front_axle_m, vx) * RAD2DEG;
            settled_deg(&on, &full, car, 2.0).0 - travel
        };
        let slips: Vec<f64> = (0..=45).map(|k| front_slip(0.6 + 0.02 * f64::from(k))).collect();
        let best = on.controller.assist.target_slip * base.front_peak_slip_rad * RAD2DEG;
        // At their best slip while the rears hold, from there down to none as those pass their peak, never at a jump
        assert!(slips.iter().all(|&s| s < best + 1e-6) && slips[..=10].iter().all(|&s| s > 0.9 * best), "{best} {slips:?}");
        assert!(slips[10..].windows(2).all(|w| w[1] < w[0]) && slips[45].abs() < 0.01 * best, "{best} {slips:?}");
        assert!(slips.windows(2).all(|w| (w[0] - w[1]).abs() < 0.05 * best), "{best} {slips:?}");
        // The rears spinning more and more at one slip angle: from the rears' limit to the fronts' own, no jump either
        let spun = |part: f64| {
            let vx = 50.0;
            let slip = AxleSlip { rear_nd_slip: 1.2 / part, ..base.slip };
            settled_deg(&on, &full, AssistCarState { vx_ms: vx, vy_ms: vx * det64::tan(7.2 * DEG2RAD) - base.yaw_rate_rad_s * base.cg_to_rear_axle_m, slip, ..base }, 2.0).0
        };
        let opens: Vec<f64> = (0..=30).map(|k| spun(1.0 - 0.01 * f64::from(k))).collect();
        assert!(opens.windows(2).all(|w| w[1] >= w[0] - 1e-9 && w[1] - w[0] < 0.1 * best) && opens[30] - opens[0] > 0.5 * best, "{best} {opens:?}");
        // Without the free wheel the fronts' own limit alone decides
        let off = web_aids("");
        assert!(settled_deg(&off, &full, sliding_car(), 1.0).0 < 0.15 * sliding_car().max_steer_angle_rad * RAD2DEG);
    }

    /// Three slides out of a right-hand turn at `speed`, each further than the last (8, 25 and 72 degrees), and back, on a
    /// pad whose stick is held in, let go in the slides, or turned against them; `spin`: with the rears spinning
    fn slide_trace(cfg: &DriverAidsConfig, speed: f64, stick: &str, spin: bool) -> Vec<f64> {
        let mut a = SteeringAssist::default();
        (0..3000)
            .map(|k| {
                let t = f64::from(k) * 0.002;
                let swell = |from: f64, most: f64| most * det64::sin(core::f64::consts::PI * clamp01((t - from) / 1.2));
                let slide = 2.0 * js::min(1.0, t) + swell(1.0, 6.0) + swell(2.5, 23.0) + swell(4.2, 70.0);
                let pad = match stick {
                    "let go" if slide > 8.5 => 0.0,
                    "against" if slide > 8.5 => -0.6,
                    _ => js::min(1.0, 4.0 * t),
                };
                let base = sliding_car();
                // (on the same side of the bounds the fronts' peak is learned between, so only the rears' limit can tell)
                let rear_nd_slip = match slide / 6.0 {
                    nd if !spin || nd <= 0.1 => nd,
                    nd if nd < 1.5 => js::min(1.49, 3.0 * nd),
                    _ => 30.0,
                };
                let car = AssistCarState {
                    vx_ms: speed * det64::cos(slide * DEG2RAD),
                    vy_ms: speed * det64::sin(slide * DEG2RAD),
                    yaw_rate_rad_s: 0.35 * js::min(1.0, t),
                    slip: AxleSlip { front_nd_slip: 0.9, rear_nd_slip, ..base.slip },
                    ..base
                };
                a.steer(&SteeringInputs { pad: Some(pad), keys: Some(0.0), ..SteeringInputs::default() }, 0.0, true, cfg, |_| car, 0.002)
            })
            .collect()
    }

    #[test]
    fn in_a_slide_the_pedals_start_a_pad_steers_as_before_the_rear_limit_bit_for_bit() {
        // Recorded with this same test where the slides began to steer by the sliders (issue #702), with the rear limit's
        // own terms taken out of `update`
        const BEFORE: [(&str, f64, u64); 9] = [
            ("held", 12.0, 0x8919_2886_c2e6_ceae),
            ("held", 30.0, 0xed10_04fd_3054_72cf),
            ("held", 60.0, 0x8aa3_7a97_a694_6e79),
            ("let go", 12.0, 0x97cd_7b5d_0694_b71e),
            ("let go", 30.0, 0x7deb_32d2_4731_1236),
            ("let go", 60.0, 0xceae_5e0d_7f46_dfb5),
            ("against", 12.0, 0xa851_7115_21fb_2f5e),
            ("against", 30.0, 0x4c34_1a1a_8d17_0da4),
            ("against", 60.0, 0xc513_ffeb_450a_48f7),
        ];
        let aids = web_aids(r#","pad_free_wheel":1"#);
        let now = |spin: bool| BEFORE.map(|(stick, speed, _)| (stick, speed, trace_fingerprint(&slide_trace(&aids, speed, stick, spin))));
        assert_eq!(now(true), BEFORE);
        // In one the tyres' side force lets go of, a stick held in or turned against the slide steers otherwise
        for ((stick, speed, with), (_, _, before)) in now(false).into_iter().zip(BEFORE) {
            assert_ne!(with, before, "{stick} at {speed} m/s");
        }
    }

    #[test]
    fn the_pad_free_wheel_leaves_a_car_that_does_not_slide_alone() {
        let on = DriverAidsConfig { controller: ControllerAssist { pad_free_wheel: 1.0, ..DriverAidsConfig::default().controller }, enabled: true, ..DriverAidsConfig::default() };
        for (device, speed, fp) in TODAY {
            assert_eq!(trace_fingerprint(&assist_trace(&on, speed, device)), fp, "{device} at {speed} m/s");
        }
        // Off (0) is absent, and 0..1 is all it takes
        assert_eq!(web_aids(""), web_aids(r#","pad_free_wheel":0"#));
        assert_eq!(DriverAidsConfig::from_json_str(r#"{"enabled":true,"pad_tuning":{"pad_free_wheel":1}}"#).unwrap().controller.pad_free_wheel, 1.0);
        for bad in ["1.5", "-0.1", "\"on\""] {
            let json = format!(r#"{{"version":1,"steering":{{"controller":{{"pad_free_wheel":{bad}}}}}}}"#);
            assert!(DriverAidsConfig::from_json_str(&json).is_err(), "{bad}");
        }
    }

    #[test]
    fn more_v4_countersteer_never_requests_less_angle_during_a_catch() {
        let mut v = VehiclePhysics::new(lc_sim::vehicle::VehiclePhysicsOptions::new(lc_sim::config::CarPhysicsConfig::amg_gt3()));
        let base = sliding_car();
        let pad = |x| SteeringInputs { pad: Some(x), ..SteeringInputs::default() };
        for dir in [-1.0, 1.0] {
            let car = AssistCarState { rears_limit_keys: true, vy_ms: -dir * base.vy_ms, yaw_rate_rad_s: -dir * base.yaw_rate_rad_s, ..base };
            for (share, damping) in [(0.5, 0.0), (1.0, 0.0), (1.0, 0.5)] {
                let cfg = web_aids(&format!(r#","pad_free_wheel":{share},"damping_strength":{damping}"#));
                let mut before = DriverAids::new(cfg, &mut v);
                for _ in 0..500 {
                    before.assist.steer(&pad(-dir), 0.0, true, &before.config, |_| car, 0.002);
                }
                // Branch the same held turn through the reversal and the next 140 ms.
                let mut previous = [(0.0, 0.0); 70];
                for step in 0..=20 {
                    let stick = dir * f64::from(step) / 20.0;
                    let mut branch = before.clone();
                    for (tick, last) in previous.iter_mut().enumerate() {
                        let want = branch.assist.steer(&pad(stick), 0.0, true, &branch.config, |_| car, 0.002);
                        let demand = dir * branch.assist.counter_demand.unwrap_or(want);
                        branch.steer_cmd = branch.turn_rim(want, 360.0, 0.002);
                        let rim = dir * branch.steer_cmd;
                        assert!(demand + 1e-12 >= last.0, "share {share}, stick {stick}, tick {tick}: {demand} after {}", last.0);
                        // Past front travel the yaw correction runs at the ordinary, grip-dependent rate.
                        if damping == 0.0 {
                            assert!(rim + 1e-12 >= last.1, "share {share}, stick {stick}, tick {tick}: {rim} after {}", last.1);
                        }
                        if step == 20 && tick == 69 {
                            assert!((demand - dir * want).abs() < 1e-12);
                        }
                        *last = (demand, rim);
                    }
                }
                assert!(previous[69].0 > previous[0].0);
            }
        }
    }

    #[test]
    fn v4_catch_demand_clears_on_release_or_raw_reversal_while_the_stick_smoother_lags() {
        let cfg = web_aids(r#","pad_free_wheel":1"#);
        let car = AssistCarState { rears_limit_keys: true, ..sliding_car() };
        let mut assist = SteeringAssist::default();
        let pad = |x| SteeringInputs { pad: Some(x), ..SteeringInputs::default() };
        for _ in 0..500 {
            assist.steer(&pad(-0.7), 0.0, true, &cfg, |_| car, 0.002);
        }
        assert!(assist.counter_demand.is_some());
        for x in [0.0, 1.0] {
            let mut branch = assist;
            branch.steer(&pad(x), 0.0, true, &cfg, |_| car, 0.002);
            assert!(branch.steering.state < 0.0);
            assert!(branch.counter_demand.is_none());
        }
    }

    #[test]
    fn aligned_pad_keeps_the_free_rim_motion_and_adds_angle_at_hand_speed() {
        let mut v = VehiclePhysics::new(lc_sim::vehicle::VehiclePhysicsOptions::new(lc_sim::config::CarPhysicsConfig::amg_gt3()));
        let h = 0.002;
        let lock = 360.0;
        for dir in [-1.0, 1.0] {
            let base = sliding_car();
            let car = AssistCarState { vy_ms: -dir * base.vy_ms, yaw_rate_rad_s: -dir * base.yaw_rate_rad_s, ..base };
            for share in [0.5, 1.0] {
                let cfg = web_aids(&format!(r#","pad_free_wheel":{share},"max_self_steer_angle_deg":5,"damping_strength":0"#));
                let mut aids = DriverAids::new(cfg, &mut v);
                let pad = |x| SteeringInputs { pad: Some(x), ..SteeringInputs::default() };
                for _ in 0..500 {
                    aids.assist.steer(&pad(0.0), 0.0, true, &aids.config, |_| car, h);
                }
                let mut centred = aids.assist;
                let free = centred.steer(&pad(0.0), 0.0, true, &aids.config, |_| car, h);
                let fast = lerp(DRIVER_RIM_SPEED_DEG_S, FREE_RIM_SPEED_DEG_S, share) * h / lock;
                let hands = DRIVER_RIM_SPEED_DEG_S * h / lock;
                for stick in [0.25, 0.6, 1.0] {
                    let mut held = aids.clone();
                    let want = held.assist.steer(&pad(dir * stick), 0.0, true, &held.config, |_| car, h);
                    held.steer_cmd = -dir * 0.2;
                    assert!((held.turn_rim(want, lock, h) - held.steer_cmd - dir * fast).abs() < 1e-12);
                    held.steer_cmd = free - dir * fast * 0.5;
                    assert!((held.turn_rim(0.0, lock, h) - free).abs() < 1e-12);
                    assert!((held.turn_rim(dir, lock, h) - free - dir * hands * 0.5).abs() < 1e-12);
                    held.steer_cmd = free;
                    assert!((held.turn_rim(dir, lock, h) - free - dir * hands).abs() < 1e-12);
                    for x in [0.0, -dir] {
                        held.assist.steer(&pad(x), 0.0, true, &held.config, |_| car, h);
                        assert!(held.assist.counter_rim.is_none());
                    }
                }
            }
        }
    }

    #[test]
    fn yaw_damping_cannot_boost_the_rim_past_front_travel() {
        let mut v = VehiclePhysics::new(lc_sim::vehicle::VehiclePhysicsOptions::new(lc_sim::config::CarPhysicsConfig::amg_gt3()));
        let (lock, h) = (360.0, 0.002);
        let fast = FREE_RIM_SPEED_DEG_S * h / lock;
        for dir in [-1.0, 1.0] {
            // The rear slides with the catch, the front travels slightly against it.
            let base = sliding_car();
            let front = -dir * 0.02;
            let yaw = -dir * 2.0;
            let car = AssistCarState {
                vx_ms: 14.0,
                vy_ms: yaw * base.cg_to_front_axle_m - 14.0 * det64::tan(front * base.max_steer_angle_rad),
                yaw_rate_rad_s: yaw,
                ..base
            };
            for stick in [0.0, 0.5, 1.0] {
                let mut aids = DriverAids::new(web_aids(r#","pad_free_wheel":1,"damping_strength":1"#), &mut v);
                let pad = SteeringInputs { pad: Some(dir * stick), ..SteeringInputs::default() };
                for _ in 0..500 {
                    aids.assist.steer(&pad, 0.0, true, &aids.config, |_| car, h);
                }
                let ordinary = lerp(FREE_RIM_SPEED_DEG_S, DRIVER_RIM_SPEED_DEG_S, stick) * h / lock;
                aids.steer_cmd = front - dir * fast * 0.5;
                assert!((aids.turn_rim(dir, lock, h) - front - dir * ordinary * 0.5).abs() < 1e-12);
                aids.steer_cmd = 0.0;
                assert!((aids.turn_rim(dir, lock, h) - dir * ordinary).abs() < 1e-12);
                if stick > 0.0 {
                    // The full damped target still pulls the rim even with no further demand.
                    assert!((aids.turn_rim(0.0, lock, h) - dir * ordinary).abs() < 1e-12);
                }
            }
        }
    }

    #[test]
    fn counter_rim_fades_through_centre_and_clears_when_the_pad_disengages() {
        let mut v = VehiclePhysics::new(lc_sim::vehicle::VehiclePhysicsOptions::new(lc_sim::config::CarPhysicsConfig::amg_gt3()));
        let mut aids = DriverAids::new(web_aids(r#","pad_free_wheel":1"#), &mut v);
        aids.steer_cmd = 0.5;
        let ordinary = aids.turn_rim(-1.0, 360.0, 0.002);
        for (target, share, agreement) in [(-1e-9, 1.0, 1.0), (-0.5, 1e-9, 1.0), (-0.5, 1.0, 1e-9)] {
            aids.assist.counter_rim = Some((target, target, share, agreement));
            assert!((aids.turn_rim(-1.0, 360.0, 0.002) - ordinary).abs() < 1e-9);
        }
        let pad = SteeringInputs { pad: Some(-1.0), ..SteeringInputs::default() };
        aids.assist.steer(&pad, 0.0, false, &aids.config, |_| sliding_car(), 0.002);
        assert!(aids.assist.counter_rim.is_none());
        assert_eq!(aids.turn_rim(-1.0, 360.0, 0.002).to_bits(), ordinary.to_bits());
    }

    #[test]
    fn a_wheel_let_go_of_turns_faster_than_hands_turn_it() {
        let mut v = VehiclePhysics::new(lc_sim::vehicle::VehiclePhysicsOptions::new(lc_sim::config::CarPhysicsConfig::amg_gt3()));
        let mut aids = DriverAids::new(web_aids(""), &mut v);
        assert_eq!(aids.rim_speed_deg_s(), DRIVER_RIM_SPEED_DEG_S);
        aids.assist.hands_off = 1.0;
        assert_eq!(aids.rim_speed_deg_s(), FREE_RIM_SPEED_DEG_S);
        aids.assist.reset();
        assert_eq!(aids.rim_speed_deg_s(), DRIVER_RIM_SPEED_DEG_S);
    }

    #[test]
    fn the_pad_steadying_fields_are_checked() {
        let on = web_aids(r#","pad_yaw_steady":0.5,"pad_return_ratio":1.5"#);
        assert_eq!((on.controller.pad_yaw_steady, on.controller.pad_return_ratio), (0.5, 1.5));
        let flat = DriverAidsConfig::from_json_str(r#"{"enabled":true,"pad_tuning":{"pad_yaw_steady":1,"pad_return_ratio":2}}"#).unwrap();
        assert_eq!((flat.controller.pad_yaw_steady, flat.controller.pad_return_ratio), (1.0, 2.0));
        for bad in [r#","pad_yaw_steady":1.5"#, r#","pad_yaw_steady":-0.1"#, r#","pad_return_ratio":0"#, r#","pad_return_ratio":-1"#, r#","pad_yaw_steady":"on""#] {
            let json = format!(r#"{{"version":1,"steering":{{"controller":{{"steering_rate":1{bad}}}}}}}"#);
            assert!(DriverAidsConfig::from_json_str(&json).is_err(), "{bad} was read");
        }
        assert!(DriverAidsConfig::from_json_str(r#"{"enabled":true,"pad_tuning":{"pad_return_ratio":0}}"#).is_err());
    }

    #[test]
    fn an_unset_keyboard_self_steer_is_v4s_own_on_v4_only() {
        let on = |model: PhysicsModel, json: &str| {
            let mut o = lc_sim::vehicle::VehiclePhysicsOptions::new(lc_sim::config::CarPhysicsConfig::amg_gt3());
            o.model = model;
            let mut v = VehiclePhysics::new(o);
            DriverAids::new(DriverAidsConfig::from_json_str(json).unwrap(), &mut v).config.keyboard.assist
        };
        let tuned = |s: f64, damping: f64| DeviceAssistTuning { self_steer_strength: s, damping_strength: damping, ..DeviceAssistTuning::default() }.resolve(true);
        // Unset (no sliders, or sliders without the self-steer): V4 takes its own, V3 the slider's default; the other
        // sliders stay the player's
        for json in [r#"{"enabled":true}"#, r#"{"enabled":true,"keyboard_tuning":{"sensitivity":2}}"#] {
            assert_eq!(on(PhysicsModel::V4, json), tuned(V4_KEYBOARD_SELF_STEER_STRENGTH, 0.5), "{json}");
            assert_eq!(on(PhysicsModel::V3, json), tuned(0.5, 0.5), "{json}");
        }
        let damped = r#"{"enabled":true,"keyboard_tuning":{"damping_strength":0.9}}"#;
        assert_eq!(on(PhysicsModel::V4, damped), tuned(V4_KEYBOARD_SELF_STEER_STRENGTH, 0.9));
        // Set by the player, even to the slider's default: theirs on both
        for model in [PhysicsModel::V3, PhysicsModel::V4] {
            assert_eq!(on(model, r#"{"enabled":true,"keyboard_tuning":{"self_steer_strength":0.5}}"#), tuned(0.5, 0.5));
        }
        // The web's form: the assist as the page resolved it
        let web = DriverAidsConfig::from_json_str(
            r#"{"version":1,"steering":{"keyboard":{"self_steer_response":0.37,"damping_strength":0.37,"countersteer_response":0.2}}}"#,
        )
        .unwrap();
        assert_eq!(web.keyboard_unset_self_steer, None);
        let mut o = lc_sim::vehicle::VehiclePhysicsOptions::new(lc_sim::config::CarPhysicsConfig::amg_gt3());
        o.model = PhysicsModel::V4;
        let mut v = VehiclePhysics::new(o);
        assert_eq!(DriverAids::new(web.clone(), &mut v).config.keyboard.assist, web.keyboard.assist);
    }

    #[test]
    fn pad_target_slip_opt_in_is_validated_and_controller_only() {
        let absent = web_aids(r#","pad_free_wheel":1"#);
        let null_opt = web_aids(r#","pad_free_wheel":1,"pad_target_slip":null"#);
        assert_eq!(absent.controller.pad_target_slip, None);
        assert_eq!(absent, null_opt);

        let g = web_aids(r#","pad_free_wheel":1,"pad_target_slip":0.95"#);
        assert_eq!(g.controller.pad_free_wheel, 1.0);
        assert_eq!(g.controller.pad_target_slip, Some(0.95));

        let flat = DriverAidsConfig::from_json_str(r#"{"enabled":true,"pad_tuning":{"pad_free_wheel":1,"pad_target_slip":0.95}}"#).unwrap();
        assert_eq!(flat.controller.pad_target_slip, Some(0.95));

        for bad in ["0.96", "1.0", "1.5", "0.54", "0", "-0.1", r#""0.95""#, "true", "[]", "{}"] {
            let web = format!(r#"{{"version":1,"steering":{{"controller":{{"pad_free_wheel":1,"pad_target_slip":{bad}}}}}}}"#);
            assert!(DriverAidsConfig::from_json_str(&web).is_err(), "web {bad} was read");
            let flat = format!(r#"{{"enabled":true,"pad_tuning":{{"pad_target_slip":{bad}}}}}"#);
            assert!(DriverAidsConfig::from_json_str(&flat).is_err(), "flat {bad} was read");
        }

        // Ordinary target_slip stays clamped at 0.88 without explicit pad_target_slip opt-in.
        let clamped_95 = web_aids(r#","pad_free_wheel":1,"target_slip":0.95"#);
        let clamped_88 = web_aids(r#","pad_free_wheel":1,"target_slip":0.88"#);
        for speed in [25.0, 55.0, 75.0] {
            assert_eq!(trace_fingerprint(&assist_trace(&clamped_95, speed, "pad")), trace_fingerprint(&assist_trace(&clamped_88, speed, "pad")));
        }

        // Keyboard and wheel ignore pad_target_slip bit-for-bit, including if passed on keyboard JSON.
        let kb_extra = DriverAidsConfig::from_json_str(
            r#"{"version":1,"steering":{"controller":{"pad_free_wheel":1,"pad_target_slip":0.95},"keyboard":{"pad_target_slip":0.95}}}"#,
        )
        .unwrap();
        for (device, speed, fp) in TODAY.iter().filter(|(d, ..)| *d != "pad") {
            assert_eq!(trace_fingerprint(&assist_trace(&g, *speed, device)), *fp, "{device} at {speed} m/s");
            assert_eq!(trace_fingerprint(&assist_trace(&kb_extra, *speed, device)), *fp, "kb_extra {device} at {speed} m/s");
        }

        // Unassisted pad passes the raw stick through unchanged.
        let mut a = SteeringAssist::default();
        let pad_in = SteeringInputs { pad: Some(0.62), ..SteeringInputs::default() };
        assert_eq!(a.steer(&pad_in, 0.0, false, &g, |_| sliding_car(), 0.002).to_bits(), 0.62_f64.to_bits());

        // Non-finite direct struct value falls back to the normal clamp.
        let mut bad_direct = absent.clone();
        bad_direct.controller.pad_target_slip = Some(f64::NAN);
        assert_eq!(trace_fingerprint(&assist_trace(&bad_direct, 55.0, "pad")), trace_fingerprint(&assist_trace(&absent, 55.0, "pad")));

        // V4 assisted controller promotes default target_slip (0.85) to 0.94 and allows up to 0.95 (while V3 stays
        // clamped at 0.85/0.88 and explicit pad_target_slip=0.95 remains backwards-compatible).
        let full = SteeringInputs { pad: Some(1.0), keys: Some(0.0), ..SteeringInputs::default() };
        let straight = AssistCarState {
            vx_ms: 40.0,
            vy_ms: 0.0,
            yaw_rate_rad_s: 0.0,
            cg_to_front_axle_m: 1.4,
            cg_to_rear_axle_m: 1.3,
            wheelbase_m: 2.7,
            max_steer_angle_rad: 0.4,
            front_peak_slip_rad: 0.12,
            brake: 0.0,
            max_lateral_accel: 18.0,
            slip: AxleSlip { rear_peak_deg: 6.0, front_on_road: false, front_grounded: true, ..AxleSlip::default() },
            front_compliance_rad: 0.0,
            wetness: 0.0,
            rears_limit_keys: true,
        };
        let straight_v3 = AssistCarState { rears_limit_keys: false, ..straight };
        let peak_deg = straight.front_peak_slip_rad * RAD2DEG;
        let deg_v3_f = settled_deg(&absent, &full, straight_v3, 1.0).0;
        let deg_v3_88 = settled_deg(&clamped_95, &full, straight_v3, 1.0).0;
        assert!((deg_v3_f - peak_deg * 0.85).abs() < 1e-6, "{deg_v3_f}");
        assert!((deg_v3_88 - peak_deg * 0.88).abs() < 1e-6, "{deg_v3_88}");
        let deg_v4_f = settled_deg(&absent, &full, straight, 1.0).0;
        let deg_v4_95 = settled_deg(&clamped_95, &full, straight, 1.0).0;
        let deg_g = settled_deg(&g, &full, straight, 1.0).0;
        assert!((deg_v4_f - peak_deg * V4_PAD_DEFAULT_TARGET_SLIP).abs() < 1e-6, "{deg_v4_f}");
        assert!((deg_v4_95 - peak_deg * 0.95).abs() < 1e-6, "{deg_v4_95}");
        assert!((deg_g - peak_deg * 0.95).abs() < 1e-6, "{deg_g}");
        assert!(deg_g >= deg_v4_f && deg_v4_f > deg_v3_88 && deg_v3_88 > deg_v3_f);

        // Yaw-rate guard still reduces steering when yaw rate exceeds grip.
        let over_yaw = AssistCarState { yaw_rate_rad_s: 1.2, ..straight };
        let deg_g_yaw = settled_deg(&g, &full, over_yaw, 1.0).0;
        assert!(deg_g_yaw < deg_g - 1.0, "{deg_g_yaw} vs {deg_g}");

        // Rear-limit protection still pulls front slip down to zero as rear slip passes 1.5× peak.
        let rear_over = AssistCarState {
            vy_ms: straight.vx_ms * det64::tan(9.5 * DEG2RAD),
            slip: AxleSlip { rear_nd_slip: 9.5 / 6.0, ..straight.slip },
            ..straight
        };
        let travel = det64::atan2(-rear_over.vy_ms, rear_over.vx_ms) * RAD2DEG;
        let front_slip_g = settled_deg(&g, &full, rear_over, 2.0).0 - travel;
        assert!(front_slip_g.abs() < 0.1, "{front_slip_g}");
    }

    #[test]
    fn live_pad_peak_keeps_a_bounded_offset_across_load_transfer() {
        let mut peak = PeakSlipEstimator::new();
        let slip = AxleSlip {
            front_slip_deg: 10.0,
            front_nd_slip: 1.0,
            rear_nd_slip: 0.8,
            front_on_road: true,
            front_grounded: true,
            ..AxleSlip::default()
        };
        for i in 0..1000 {
            let base = 7.0 + f64::from(i % 50) / 100.0;
            let learned = peak.update_live(base, &slip, 1.0, 30.0, 0.002);
            assert!(learned <= 1.15 * base);
        }
        assert!(peak.fast_learning_s >= 1.5);
        let offset = peak.smoother.state - peak.base_deg;
        assert!(offset > 0.9);
        let coasting = peak.update_live(8.0, &slip, 0.0, 30.0, 0.002);
        assert!((coasting - 8.0 - offset).abs() < 1e-12);
    }

    #[test]
    fn pedal_slide_cannot_reduce_damping_without_free_alignment() {
        let car = powered_slide(1.0, 1.0);
        let centre = SteeringInputs {
            pad: Some(0.0),
            ..SteeringInputs::default()
        };
        let cfg = web_aids(r#","pad_pure":true"#);
        let no_spin = AssistCarState {
            slip: AxleSlip {
                rear_nd_slip: 0.0,
                ..car.slip
            },
            ..car
        };
        assert_eq!(
            settled_deg(&cfg, &centre, car, 1.0),
            settled_deg(&cfg, &centre, no_spin, 1.0)
        );
    }

    #[test]
    fn v4_pad_comparison_and_recovery_preserve_targets_and_other_modes() {
        assert!((v4_aga_pad_target_slip(0.55) - 0.55).abs() < 1e-12);
        assert!((v4_aga_pad_target_slip(0.85) - V4_AGA_DEFAULT_TARGET_SLIP).abs() < 1e-12);
        assert!((v4_aga_pad_target_slip(0.88) - V4_AGA_MAX_TARGET_SLIP).abs() < 1e-12);
        assert!((v4_aga_pad_target_slip(0.95) - V4_AGA_MAX_TARGET_SLIP).abs() < 1e-12);

        let default_v4 = web_aids("");
        let raised_v4 = web_aids(r#","target_slip":0.88"#);
        let explicit_trial = web_aids(r#","pad_target_slip":0.95"#);
        let free_wheel = web_aids(r#","pad_free_wheel":1"#);
        let full = SteeringInputs { pad: Some(1.0), keys: Some(0.0), ..SteeringInputs::default() };
        let kb_full = SteeringInputs { keys: Some(1.0), pad: Some(0.0), ..SteeringInputs::default() };

        let straight = AssistCarState {
            vx_ms: 40.0,
            vy_ms: 0.0,
            yaw_rate_rad_s: 0.0,
            cg_to_front_axle_m: 1.4,
            cg_to_rear_axle_m: 1.3,
            wheelbase_m: 2.7,
            max_steer_angle_rad: 0.4,
            front_peak_slip_rad: 0.12,
            brake: 0.0,
            max_lateral_accel: 18.0,
            slip: AxleSlip { rear_peak_deg: 6.0, front_on_road: false, front_grounded: true, ..AxleSlip::default() },
            front_compliance_rad: 0.0,
            wetness: 0.0,
            rears_limit_keys: true,
        };
        let straight_v3 = AssistCarState { rears_limit_keys: false, ..straight };
        let peak_deg = straight.front_peak_slip_rad * RAD2DEG;

        let deg_default = settled_deg(&default_v4, &full, straight, 1.0).0;
        let deg_raised = settled_deg(&raised_v4, &full, straight, 1.0).0;
        let deg_trial = settled_deg(&explicit_trial, &full, straight, 1.0).0;
        let deg_v3 = settled_deg(&default_v4, &full, straight_v3, 1.0).0;
        let deg_free = settled_deg(&free_wheel, &full, straight, 1.0).0;
        assert!((deg_default - peak_deg * V4_AGA_DEFAULT_TARGET_SLIP).abs() < 1e-6, "{deg_default}");
        assert!((deg_raised - peak_deg * V4_AGA_MAX_TARGET_SLIP).abs() < 1e-6, "{deg_raised}");
        assert!((deg_trial - peak_deg * 0.95).abs() < 1e-6, "{deg_trial}");
        assert!((deg_v3 - peak_deg * 0.85).abs() < 1e-6, "{deg_v3}");
        assert!((deg_free - peak_deg * V4_PAD_DEFAULT_TARGET_SLIP).abs() < 1e-6, "{deg_free}");

        let pure = web_aids(r#","pad_pure":true"#);
        assert_eq!(settled_deg(&pure, &full, straight, 1.0).0, deg_default);
        // Excess yaw brings in the default recovery while pure stays unrestricted.
        let over_yaw = AssistCarState { yaw_rate_rad_s: 1.2, ..straight };
        let over_yaw_v3 = AssistCarState { rears_limit_keys: false, ..over_yaw };
        let v4_yaw_deg = settled_deg(&pure, &full, over_yaw, 1.0).0;
        assert!(settled_deg(&default_v4, &full, over_yaw, 1.0).0 < v4_yaw_deg - 2.0);
        let v3_yaw_deg = settled_deg(&default_v4, &full, over_yaw_v3, 1.0).0;
        let free_yaw_deg = settled_deg(&free_wheel, &full, over_yaw, 1.0).0;
        assert!(v4_yaw_deg > v3_yaw_deg + 2.0, "{v4_yaw_deg} vs {v3_yaw_deg}");
        assert!(free_yaw_deg < deg_free - 1.0, "{free_yaw_deg} vs {deg_free}");
        assert!(settled_deg(&default_v4, &kb_full, over_yaw, 1.0).0 < settled_deg(&default_v4, &kb_full, straight, 1.0).0 - 1.0);

        // Countersteer target is not clamped by `target_inward` in pure mode (negative front travel makes
        // `target_inward` small while positive rear travel asks for countersteer). Explicit `pad_target_slip: 0.85`
        // isolates the clamp removal from the 0.95 default target slip.
        let iso_default = web_aids(r#","pad_target_slip":0.85,"pad_pure":true"#);
        let iso_free = web_aids(r#","pad_free_wheel":1,"pad_target_slip":0.85"#);
        let counter_car = AssistCarState {
            vx_ms: 20.0,
            vy_ms: -1.5,
            yaw_rate_rad_s: -2.0,
            slip: AxleSlip { rear_peak_deg: 6.0, rear_nd_slip: 10.0, front_on_road: false, front_grounded: true, ..AxleSlip::default() },
            ..straight
        };
        let counter_v4 = settled_deg(&iso_default, &full, counter_car, 1.0).0;
        let counter_v3 = settled_deg(&iso_default, &full, AssistCarState { rears_limit_keys: false, ..counter_car }, 1.0).0;
        let counter_free = settled_deg(&iso_free, &full, counter_car, 1.0).0;
        assert!(counter_v4 > counter_v3 + 5.0 && counter_v4 > counter_free + 5.0, "{counter_v4} vs v3={counter_v3}, free={counter_free}");

        // Rear-limit protection is off on V4 default (`pad_free_wheel: 0`), intact on `pad_free_wheel: 1`.
        let rear_over = AssistCarState {
            vy_ms: straight.vx_ms * det64::tan(9.5 * DEG2RAD),
            slip: AxleSlip { rear_nd_slip: 9.5 / 6.0, ..straight.slip },
            ..straight
        };
        let travel = det64::atan2(-rear_over.vy_ms, rear_over.vx_ms) * RAD2DEG;
        let front_slip_default = settled_deg(&default_v4, &full, rear_over, 2.0).0 - travel;
        let front_slip_free = settled_deg(&free_wheel, &full, rear_over, 2.0).0 - travel;
        assert!(front_slip_default > 1.0, "{front_slip_default}");
        assert!(front_slip_free.abs() < 0.1, "{front_slip_free}");

        // Default V4 pad keeps hands-off at 0 and rim speed at 900 deg/s even in a big slide.
        let mut v = VehiclePhysics::new(lc_sim::vehicle::VehiclePhysicsOptions::new(lc_sim::config::CarPhysicsConfig::amg_gt3()));
        let mut aids = DriverAids::new(default_v4, &mut v);
        let centre = SteeringInputs { pad: Some(0.0), keys: Some(0.0), ..SteeringInputs::default() };
        for _ in 0..500 {
            aids.assist.steer(&centre, 0.0, true, &aids.config, |_| AssistCarState { rears_limit_keys: true, ..sliding_car() }, 0.002);
        }
        assert_eq!(aids.assist.hands_off, 0.0);
        assert_eq!(aids.rim_speed_deg_s(), DRIVER_RIM_SPEED_DEG_S);
    }

    #[test]
    fn race_trim_is_bounded_releases_and_respects_the_angle_dial() {
        for (level, limit) in [(1.0, 0.0), (2.0, 0.095), (3.0, 0.38)] {
            let mut trim = 0.0;
            for _ in 0..1000 {
                trim = race_trim(trim, level, 0.0, 0.5, 0.11, 0.002);
            }
            assert_eq!(trim, limit);
            for _ in 0..50 {
                trim = race_trim(trim, level, 0.0, -0.5, 0.11, 0.002);
            }
            assert_eq!(trim, 0.0);
        }
        let factor = |dial| race_corner_factor(3.0, Some(dial), 1.0);
        assert_eq!(factor(0.0), 1.0);
        assert!(factor(5.0) < 0.90 && factor(12.0) < factor(5.0) - 0.15);
        assert_eq!(race_corner_factor(3.0, Some(12.0), 0.1), 1.0);
    }

    #[test]
    fn low_tc_freezes_trim_during_shifts_and_wheel_lift() {
        let mut v = VehiclePhysics::new(lc_sim::vehicle::VehiclePhysicsOptions::new(lc_sim::config::CarPhysicsConfig::amg_gt3()));
        v.model = PhysicsModel::V4;
        v.gear = 2;
        v.velocity.z = 30.0;
        for w in &mut v.wheels {
            w.grounded = true;
            w.fz = 3000.0;
            w.slip_ratio = 0.4;
            w.peak_drive_slip_ratio = 0.12;
            w.nominal_peak_drive_slip = 0.12;
        }
        let mut aids = DriverAids::new(DriverAidsConfig { tc_level: 3.0, ..web_aids("") }, &mut v);
        let mut step = |car: &VehiclePhysics| {
            aids.electronic_aids(car, 1.0, 0.0, 0.0, 0.002);
            aids.tc_trim
        };
        let held = step(&v);
        assert!(held > 0.0);
        v.shift_timer = 0.04;
        assert_eq!(step(&v), held);
        v.shift_timer = 0.0;
        v.clutch_engagement = 0.5;
        assert_eq!(step(&v), held);
        v.clutch_engagement = 1.0;
        v.wheels[v.driven_wheels[0]].fz = 10.0;
        assert_eq!(step(&v), held);
        v.wheels[v.driven_wheels[0]].fz = 3000.0;
        assert!(step(&v) > held);
    }

    #[test]
    fn v4_full_range_tc_ramps_toward_high_levels() {
        assert_eq!(TC_V4_LEVEL_PEAK_SHARE[2], 0.88);
        assert!(TC_V4_LEVEL_PEAK_SHARE.windows(2).all(|w| w[1] < w[0]));

        // The road controller keeps the original corner curve at low levels.
        for lv in [1.0, 2.0, 3.0] {
            assert_eq!(v4_dry_tc_corner_factor(lv, 1.0, 1.5), 1.0, "lv {lv} moderate sa");
            assert!(v4_dry_tc_corner_factor(lv, 1.0, 3.0) >= 0.78, "lv {lv} deep sa");
        }
        let rates: Vec<f64> = (3..=12).map(|lv| v4_dry_tc_hold_rate(f64::from(lv))).collect();
        assert!(rates.windows(2).all(|w| w[1] > w[0]));
        assert!((rates[9] - TC_V4_HOLD_RATE).abs() < 1e-12);

        let c3 = v4_dry_tc_corner_factor(3.0, 1.0, 1.5);
        let c8 = v4_dry_tc_corner_factor(8.0, 1.0, 1.5);
        let c12 = v4_dry_tc_corner_factor(12.0, 1.0, 1.5);
        assert!(c12 < c8 && c8 < c3 && c3 == 1.0, "c3={c3} c8={c8} c12={c12}");
    }
}
