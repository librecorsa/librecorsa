//! An AI car driving its plan (`F12026CarSim.autopilot` on a supplied `AiDrivePlan`): pure pursuit on the plan's
//! own path with a slow integral on the error, a yaw-rate loop with the fronts held inside their peak slip, the pedals
//! on a speed target read a little ahead of the car with its slope as feed-forward, and its own traction control and
//! per-wheel ABS. The gears are the car's own automatic box.
//!
//! Traffic: every step the world hands it every car's place on the lap (`CarProjection`, in canonical slot order,
//! taken once before the cars step), and it reads nothing else of the others. Closing on a slower car in its lane it
//! takes the side with more road and moves across onto it at a rate its aggression sets (the side lanes' margins: a
//! car's width and a gap); with no room on either side it follows at a gap. A car alongside fences its side of the
//! road off, so two cars side by side each hold their own lane; one just ahead in its lane is followed too, and a car
//! far slower (stopped, spun) counts as wider, seen from as far out as it takes to stop. A lane is a share of the road
//! between the line and an edge, so it runs into the line where the line meets an edge, and a lane's own bends cap
//! the speed on it. The driver's integrators and lane are its own state,
//! so the cars can step in parallel and still reach the same bits on any number of threads.
//!
//! Under the page's racecraft, which gives a bias off the line and a speed cap, the fence follows the line and counts a
//! car moving over, and off its line the car drives the speeds of the path it is on ([`crate::beside`]).

use std::sync::Arc;

use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::brake_hydraulics::abs_wheel_slip;
use lc_sim::vehicle::state::WheelState;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics};
use lc_track::{TrackEvolution, TrackEvolutionSample};

use crate::beside::BesideSpeeds;
use crate::energy_rules::ErsIntent;
use crate::js;
use crate::planner::{DrivePlan, G};
use crate::spline::{AiTrack, sample_grid};
use crate::wet_plan::{WaterWatch, rubber_grip};
use crate::world::share_of_best;

/// A car's place on the lap for the others to read (`(s, lateral, speed)`), and how fast it moves across the road (m/s,
/// + right).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CarProjection {
    pub s: f64,
    pub lateral_m: f64,
    pub speed_ms: f64,
    pub across_ms: f64,
}

/// `AiDriverConfig`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AiDriverConfig {
    /// Pace: the share of its plan's speeds the driver carries, `0.5..=1.05` (a flag's lift and a wet road's pace reach
    /// well under a slow driver's).
    pub skill: f64,
    /// How readily it goes for a gap and how close it follows, `0..=1`.
    pub aggression: f64,
    /// A standing offset from the plan's line (m, + right).
    pub line_offset_m: f64,
    /// Pure-pursuit look-ahead (s of travel): `PLAN_LOOK_S_DEFAULT`.
    pub look_s: f64,
    /// What the page asks of its battery (`None`: its own use of it).
    pub ers_intent: Option<ErsIntent>,
}

impl Default for AiDriverConfig {
    fn default() -> Self {
        Self { skill: 0.97, aggression: 0.5, line_offset_m: 0.0, look_s: PLAN_LOOK_S_DEFAULT, ers_intent: None }
    }
}

impl AiDriverConfig {
    /// The config with `skill` and `aggression` held to their ranges and a finite offset and look-ahead.
    #[must_use]
    pub fn clamped(self) -> Self {
        let finite = |x: f64, d: f64| if x.is_finite() { x } else { d };
        Self {
            skill: js::clamp(finite(self.skill, 0.97), 0.5, 1.05),
            aggression: js::clamp(finite(self.aggression, 0.5), 0.0, 1.0),
            line_offset_m: js::clamp(finite(self.line_offset_m, 0.0), -3.0, 3.0),
            look_s: js::clamp(finite(self.look_s, PLAN_LOOK_S_DEFAULT), 0.1, 0.6),
            ers_intent: self.ers_intent,
        }
    }
}

/// `PLAN_LOOK_S_DEFAULT`.
pub const PLAN_LOOK_S_DEFAULT: f64 = 0.22;
const TRACK_LOOK_MIN_M: f64 = 5.0;
const TRACK_REJOIN_MS2: f64 = 6.0;
/// Off its line on a bend's outside by more than this (m), a V4 driver checks the turn back fits its grip: it keeps
/// this share of its grip per metre further out for the turn back, at most [`LINE_REJOIN_SHARE_MAX`]. All this
/// model's own.
const LINE_WIDE_M: f64 = 0.5;
const LINE_REJOIN_SHARE_PER_M: f64 = 0.1;
const LINE_REJOIN_SHARE_MAX: f64 = 0.3;
/// A V4 driver more than [`ROAD_WIDE_M`] off its line on a bend's outside checks it can still turn inside the road,
/// from this far ahead (m) to this far (m), in steps of so far (m). All this model's own: a turn read over a few metres
/// is its drift's, not the road's, and closer to its line the line guard's share for the turn back covers it (checked
/// within a metre of it, a lone AMG GT3 lost 0.13 s of an Okayama lap).
const ROAD_WIDE_M: f64 = 2.0;
const ROAD_LOOK_MIN_M: f64 = 16.0;
const ROAD_LOOK_M: f64 = 72.0;
const ROAD_STEP_M: f64 = 4.0;
/// Above this speed (m/s) a V4 driver held wide steers at least the turn that keeps it on the road (this model's own:
/// slower, the pursuit's own look-ahead is short and that look, 16-72 m ahead, is seconds away; off the grid it steered
/// cars side by side into each other).
const ROAD_HOLD_STEER_MIN_MS: f64 = 20.0;
/// ... and only with no car between it and its line from just behind to this far ahead (m; this model's own).
const ROAD_HOLD_CLEAR_AHEAD_M: f64 = 30.0;
/// The least share of its braking a driver slowing for its line keeps when its turn takes all its grip (this model's
/// own).
const LINE_BRAKE_MIN_SHARE: f64 = 0.25;
const TRACK_KI: f64 = 1.2;
const TRACK_I_MAX_MS2: f64 = 2.5;
/// How fast the steering's own integral follows the yaw it asks for (1/s).
const YAW_KI: f64 = 2.0;
/// A V4 driver lets it go this many times faster when the yaw it asks for has turned against it (this model's own): the
/// integral holds the steering a bend needs over its geometry, up to 0.05 rad, and at 60 m/s took a second and 60 m to
/// give it back, steering into the last bend against the next one's turn.
const YAW_I_LET_GO: f64 = 4.0;
const AP_REAR_GUARD: f64 = 0.9;
const AP_REAR_GUARD_GAIN: f64 = 4.0;
const AP_PEDAL_P: f64 = 0.5;
/// On a wet plan a driver asks for less turn as its rears near their peak: from this share of their peak slip angle to
/// this one, the most it asks for goes from this much of its cornering limit on its tyres as they are now to this much
/// (all this model's own). The pursuit's turn runs ahead of its line's as it turns in, up to 1.5 times it. A dry tyre
/// takes that; on rain tyres, which peak at less slip and hold less past it, the nose came round faster than the rears
/// could follow: a lone LC-GT3 and a lone AMG GT3 in 0.5 mm spun at Istanbul's lap m 1436 every lap, 7 % or 12 % of
/// their cornering kept in hand or not.
const WET_REAR_SLIP: [f64; 2] = [0.5, 0.9];
const WET_TURN_MOST: [f64; 2] = [1.4, 0.9];
/// The rack turned no faster than this (normalised steer per second: about 900°/s at the rim).
const STEER_RATE: f64 = 3.0;
/// A lane's own bends: read this far ahead (m), every so far (m), each over a chord this long either side (m), braked
/// for at this share of the car's braking.
const LANE_LOOK_M: f64 = 72.0;
const LANE_STEP_M: f64 = 12.0;
const LANE_SPAN_M: f64 = 6.0;
const LANE_BRAKE_SHARE: f64 = 0.7;
/// The extra steering rate, normalised per second, with the rear fully out: a catch is quick hands, not a slow wind.
const STEER_CATCH_RATE: f64 = 9.0;
/// Turning this far off the yaw it asks for (rad/s: more than a caught car may, control.rs), a V4 driver starts to take
/// lock off as quickly as a catch puts it on, in full at twice this.
const STEER_UNWIND_YAW_OFF: f64 = 0.4;
/// Half a car's width plus a margin: the CG kept this far inside the road's edge (m); a kerb gives this much more.
const EDGE_MARGIN_M: f64 = 1.1;
const KERB_ALLOW_M: f64 = 0.5;
/// Centre to centre across, side by side (m): a car's width and the side lanes' 0.5 m gap.
const SIDE_GAP_M: f64 = 2.8;
/// Cars this close across are in each other's way (m).
const LANE_OVERLAP_M: f64 = 2.5;
/// Within this along the lap a car is alongside (m).
const ALONGSIDE_M: f64 = 6.5;
/// On the page's racecraft a car is alongside only within this along the lap, ahead or behind (m): overlapping, about
/// a GT3's length (4.6-4.7 m) and a little over (this model's own). Further off it is following or followed, which the
/// page's racecraft sees to: fenced off a car 5.5 m back in its tow, a car could never turn back to its line, and the
/// one in the tow was pushed toward the edge off the car it followed.
const PAGE_ALONGSIDE_M: f64 = 5.0;
/// ... or it will be within this time (s) at the speeds they have, and is this far across already (m): on another path,
/// not a car being followed. A car passing on the way into a braking zone, 60 km/h quicker than a queue on the line, drew
/// up beside it with its line taking it across, and had 1.8 m between them where it was to have 2.8 (this model's own).
const PAGE_CLOSING_S: f64 = 0.8;
const PAGE_BESIDE_M: f64 = 1.5;
/// How long (s) a car alongside is taken to go on moving over toward this one. Two cars whose lines met were 5 m apart and
/// drew together at 6 m/s, each keeping off where the other was.
const PAGE_DRIFT_S: f64 = 0.35;
/// A pass lane must be clear of cars from this far behind (m).
/// How much wider (m) a car far slower than this one is taken to be: it may be sideways or crossing.
const SLOW_CAR_EXTRA_M: f64 = 1.8;
const LANE_CLEAR_BEHIND_M: f64 = 10.0;
const TC_SPIN: f64 = 0.12;
const ABS_LOCK: f64 = 1.05;
/// V4's AI ABS, a PI per wheel on its slip against the tyre's peak ([`ai_abs`]): the share of the peak it holds, its
/// gains (proportional, and integral per second) and the least brake it leaves a wheel. All this model's own,
/// from full-pedal stops on the AMG GT3, LC26, 488, 934 and road cars against their best constant pedal.
const AI_ABS_V4_TARGET: f64 = 0.95;
/// The rears' share: lower, so a car braked into a turn keeps some side grip at the back. At the fronts' 0.95 the
/// rears left none, and on a 20-car Istanbul start two cars stepped out under braking into turn 1 and were hit.
const AI_ABS_V4_TARGET_REAR: f64 = 0.85;
const AI_ABS_V4_KP: f64 = 0.3;
const AI_ABS_V4_KI: f64 = 10.0;
/// The least pressure the valve leaves a wheel, as for the player's ABS (`AidControl::abs_floor`): low enough that the
/// lightest wheel can be let back to its peak. At 0.2 the inside front of a braked turn, carrying about 1 kN, stayed
/// locked; 0.15 still did
const AI_ABS_V4_FLOOR: f64 = 0.12;
/// Reference speed (m/s) for V4 AI-ABS plant-gain scheduling: wheel slip rate per unit brake scales as μ / v,
/// so scaling the PI gain down with speed below this and inversely with pad μ keeps loop gain uniform.
const AI_ABS_V4_REF_SPEED_MS: f64 = 20.0;
const AI_ABS_V4_SPEED_GAIN_MIN: f64 = 0.4;

/// The share of its tyres' grip a V4 driver loses before its pace feels it (this model's own; its line guard reads
/// every bit). Read whole, the 0-3 % a field's tyres move through on a start changed every car's pace, and on a 20-car
/// Istanbul start one car ran into another at 3.4 m/s.
const TYRE_GRIP_UNFELT: f64 = 0.01;
/// How many places of the road ahead a V4 driver reads its grip at, how far ahead at the most (m), and how many 500 Hz
/// steps pass between two readings (the road 200 m on is the same 20 ms later).
const ROAD_READ_POINTS: usize = 5;
const ROAD_READ_M: f64 = 200.0;
pub(crate) const ROAD_READ_STEPS: u64 = 10;
/// The share of an axle's load on its outside wheel in a fast turn (this model's own, a GT3's at about 1.5 g).
const OUTSIDE_LOAD: f64 = 0.75;

/// Extra width (m) a car moving outward will need to arrest its speed away from the line.
/// The steering rejoin acceleration applies on the road. Fade it out as the wheels straddle
/// the edge, leaving recovery alone once the centre is off the road.
fn projected_line_miss(away: f64, outward: f64, clearance: f64, half_track: f64) -> f64 {
    if away <= 0.0 || outward <= 0.0 || clearance <= 0.0 {
        return 0.0;
    }
    let miss = away * away / (2.0 * TRACK_REJOIN_MS2);
    // Blend over the normal tracking allowance, both as the miss becomes significant and
    // as the outward travel during the rejoin time (away / acceleration) falls to zero.
    let wide = js::clamp((miss - ROAD_WIDE_M) / LINE_WIDE_M, 0.0, 1.0);
    let crossing = js::clamp(outward * away / (TRACK_REJOIN_MS2 * LINE_WIDE_M), 0.0, 1.0);
    let on_road = js::clamp(clearance / half_track, 0.0, 1.0);
    crossing * on_road * (miss * wide)
}

/// V4: its tyres' grip (heat, pressure and wear: `condition_grip`), each axle's two wheels weighted by their load,
/// the weaker axle's; none while an axle is off the ground. The driver reads it against its tyres' grip as it first
/// drove ([`AiDriverState::tyre_grip_ref`]), the state its plan's g-g-v table was measured from (a car on blankets
/// starts in its window, a cold one below it), or on a wet plan against its tyres at their best, and never above 1, so
/// it only ever slows for it. Held at one steer at 41 m/s an AMG GT3's lateral fell from 1.83 g to 1.68 g in 38 s as
/// its loaded front reached 143 °C and 0.90 of its grip, and on a 100 m ring at the plan's speed it ran 1.5 m wide of
/// its line.
pub(crate) fn tyre_condition_grip(w: &[WheelState; 4]) -> Option<f64> {
    weaker_axle(w, w.each_ref().map(|q| q.condition_grip))
}

/// The share of its grip the rubber and the marbles under a V4 car leave it now (its weaker axle's); its plan was measured
/// with all of it.
fn road_grip_here(v: &VehiclePhysics) -> f64 {
    weaker_axle(&v.wheels, v.wheel_evo_grip).unwrap_or(1.0)
}

/// `grip`, a share per wheel (LF, RF, LR, RR), of the weaker axle: each axle's two wheels weighted by their load; none
/// while an axle is off the ground.
fn weaker_axle(w: &[WheelState; 4], grip: [f64; 4]) -> Option<f64> {
    let axle = |a: usize, b: usize| {
        let fz = w[a].fz + w[b].fz;
        if fz > 1.0 { Some((w[a].fz * grip[a] + w[b].fz * grip[b]) / fz) } else { None }
    };
    let g = js::min(axle(0, 1)?, axle(2, 3)?);
    if g.is_finite() && g > 0.0 { Some(g) } else { None }
}

/// The share of its grip the worse axle of a damaged V4 car keeps, its worse wheel on the outside of the turn with
/// [`OUTSIDE_LOAD`] of the axle's load; exactly 1 with nothing damaged. A GT3 with a flat front tyre raced on at full
/// pace and left RISE by 48 m at Turn 8.
fn damaged_axle_grip(grip: &[f64; 4]) -> f64 {
    if *grip == [1.0; 4] {
        return 1.0;
    }
    let axle = |a: f64, b: f64| js::max(a, b) * (1.0 - OUTSIDE_LOAD) + js::min(a, b) * OUTSIDE_LOAD;
    js::clamp(js::min(axle(grip[0], grip[1]), axle(grip[2], grip[3])), 0.3, 1.0)
}

/// The AI driver's own ABS: each wheel's brake share this step from its slip, `state` carried step to step (start at
/// 1). V3's, as the TS driver's: a wheel past [`ABS_LOCK`] of its peak brake slip bleeds at 25/s, else it builds at
/// 8/s. V4's: a PI on the wheel's slip against [`AI_ABS_V4_TARGET`] of its peak ([`AI_ABS_V4_TARGET_REAR`] at the
/// rears) (its combined slip while it brakes,
/// so a wheel also cornering is held at the friction circle's peak), `state` the integral. V3's bang-bang cycled a V4
/// front between free and locked within tens of milliseconds and stopped 6-16 % short of a constant pedal on the AMG
/// GT3 at 25-55 m/s, locking the inside front in a braked turn.
pub fn ai_abs(state: &mut [f64; 4], wheels: &[WheelState; 4], speed: f64, model: PhysicsModel, dt: f64) -> [f64; 4] {
    let mut out = [1.0; 4];
    for (i, wi) in wheels.iter().enumerate() {
        let slip = if model == PhysicsModel::V4 { abs_wheel_slip(wi) } else { -wi.slip_ratio };
        let lock = if speed > 3.0 { js::max(0.0, slip) / js::max(0.02, wi.peak_brake_slip_ratio) } else { 0.0 };
        if model == PhysicsModel::V4 {
            let lock = if speed > 3.0 && wi.slip_ratio < 0.0 && wi.slip_of_peak.is_finite() { js::max(lock, wi.slip_of_peak) } else { lock };
            let mu = if wi.brake_disc.mu_factor.is_finite() { js::clamp(wi.brake_disc.mu_factor, 0.5, 1.5) } else { 1.0 };
            let gain = js::clamp(speed / AI_ABS_V4_REF_SPEED_MS, AI_ABS_V4_SPEED_GAIN_MIN, 1.0) / mu;
            let e = js::clamp(lock - if wi.is_front { AI_ABS_V4_TARGET } else { AI_ABS_V4_TARGET_REAR }, -1.0, 1.0);
            state[i] = js::clamp(state[i] - AI_ABS_V4_KI * gain * e * dt, AI_ABS_V4_FLOOR, 1.0);
            out[i] = js::clamp(state[i] - AI_ABS_V4_KP * gain * e, AI_ABS_V4_FLOOR, 1.0);
        } else {
            state[i] = if lock > ABS_LOCK { js::max(0.25, state[i] - 25.0 * dt) } else { js::min(1.0, state[i] + 8.0 * dt) };
            out[i] = state[i];
        }
    }
    out
}

/// `AiDriverState`: one AI driver, its plan and what it carries from step to step.
#[derive(Clone, Debug)]
pub struct AiDriverState {
    pub plan: Arc<DrivePlan>,
    pub cfg: AiDriverConfig,
    track_i: f64,
    yaw_i: f64,
    pedal_i: f64,
    throttle: f64,
    steer: f64,
    /// The lane, as a share of the road between the plan's line and an edge (−1 the left edge, 0 the line, 1 the right
    /// edge): a lane so drawn runs into the line where the line meets an edge, with no kink; the side it passes on
    /// (−1 left, 1 right).
    lane: f64,
    pass_side: f64,
    tc: f64,
    abs: [f64; 4],
    /// The speed the traffic last held it to (m/s, ∞ when free), for its owner's reading.
    pub traffic_cap_ms: f64,
    /// A bias off its line (m, + right) its owner sets (the page's race control), kept on the road.
    pub line_bias_m: f64,
    /// Its own passing and following ([`Self::traffic`]); off when the page's racecraft drives the car through its cap
    /// and bias, as a TS field car has none of its own.
    pub own_traffic: bool,
    /// V4's passing margins are for racing other cars. A lone car's initial offset is just
    /// its grid position, and the page plans its own passes.
    pub(crate) plans_passing_lanes: bool,
    /// With its own passing and following off, still keeps out of a car alongside ([`Self::alongside_fence`]; V4: a
    /// car the page lets back to its line from wide must not steer across one overlapping it there before the page's
    /// racecraft sees it; only a car overlapping it counts, [`PAGE_ALONGSIDE_M`]; the V3 drivers take the page's bias
    /// alone, as their digests lock).
    pub fences_page_racecraft: bool,
    /// Gives up a pass under way when the road beside the car ahead closes before it would draw alongside (V4; the
    /// V3 drivers keep a pass they chose, as their digests lock).
    pub gives_up_closed_passes: bool,
    /// Following (no pass under way), holds a gap behind a slower car its own lane runs into where that car is, not
    /// only one it overlaps across now (V4: a line that swings across the road onto a car held wide of it; the V3
    /// drivers follow only a car they overlap, as their digests lock).
    pub follows_into_its_lane: bool,
    /// Holds its speed to what lets it steer the curvature it is steering for (V4: a car that has slid off its line,
    /// or off the road, slows until it can turn back onto it, as a driver lifts when the car won't make the corner; the
    /// V3 drivers run the plan's speeds, as their digests lock).
    pub slows_for_its_line: bool,
    /// The speeds its plan leaves it beside its line, which it keeps to while its owner's bias holds it off it (V4;
    /// `None`: the line's own).
    pub beside: Option<Arc<BesideSpeeds>>,
    /// Its ABS ([`ai_abs`]) also works the brake its control holds as it was while the driver is startled
    /// ([`Self::held_abs`]; V4: a knock mid-braking held the pedal at 1 with no ABS for the reaction time, all four
    /// wheels locked, and the car slid into a spin; the V3 drivers' control holds the bare pedal, as their digests
    /// lock). Spinning, its brakes stay locked.
    pub abs_when_held: bool,
    /// Its tyres' grip as it first drove ([`tyre_condition_grip`]; 0 until then), kept through a reset.
    pub tyre_grip_ref: f64,
    /// V4: the share of its grip the road's rubber, marbles and wet groove leave it on its way to the next corner; its
    /// plan was measured with all of it ([`Self::read_road`]). `None` until it has read it, or with no track evolution (1).
    pub road_grip: Option<f64>,
    /// The water it plans on, and the plan it was given to go back to ([`crate::wet_plan`]); its `plan` is that one's
    /// line at the speeds the water leaves it.
    pub water: WaterWatch,
}

/// What [`AiDriverState::traffic`] makes of the cars around: the lane to aim for and the speed to hold.
struct Traffic {
    side_lo: f64,
    side_hi: f64,
    /// The sides are measured off the plan's line, not the road's middle ([`AiDriverState::page_fence`]).
    off_line: bool,
    cap_ms: f64,
}

impl AiDriverState {
    #[must_use]
    pub fn new(plan: Arc<DrivePlan>, cfg: AiDriverConfig) -> Self {
        Self {
            plan,
            cfg: cfg.clamped(),
            track_i: 0.0,
            yaw_i: 0.0,
            pedal_i: 0.0,
            throttle: 0.0,
            steer: 0.0,
            lane: 0.0,
            pass_side: 0.0,
            tc: 1.0,
            abs: [1.0; 4],
            traffic_cap_ms: f64::INFINITY,
            line_bias_m: 0.0,
            own_traffic: true,
            plans_passing_lanes: false,
            fences_page_racecraft: false,
            gives_up_closed_passes: false,
            follows_into_its_lane: false,
            slows_for_its_line: false,
            beside: None,
            abs_when_held: false,
            tyre_grip_ref: 0.0,
            road_grip: None,
            water: WaterWatch::default(),
        }
    }

    /// Starts over, its car put back on the road: it keeps its plan and settings, its tyres' grip as it first drove, and
    /// the water it plans on.
    pub fn start_over(&mut self) {
        let (tyre_grip_ref, water) = (self.tyre_grip_ref, core::mem::take(&mut self.water));
        *self = Self::new(Arc::clone(&self.plan), self.cfg);
        (self.tyre_grip_ref, self.water) = (tyre_grip_ref, water);
    }

    /// V4: reads the road it is about to drive ([`Self::road_grip`]), as a driver sees the marbles and knows the rubber:
    /// the least grip under its two sides where it aims to be, from here to where it would stand still braking at its
    /// limit (at [`ROAD_READ_POINTS`] places, [`ROAD_READ_M`] at the most). It brakes for a corner on the grip of the
    /// corner and of the way there, not on the grip under it now.
    pub(crate) fn read_road(&mut self, t: &AiTrack, e: &TrackEvolution, v: &VehiclePhysics, s: f64, severity: f64) {
        let speed = v.speed_ms();
        let stop = speed * speed / (2.0 * js::max(1.0, self.plan.limits.braking(speed, G)));
        let step = js::min(ROAD_READ_M, stop) / (ROAD_READ_POINTS - 1) as f64;
        let half = 0.25 * (v.config.chassis.track_width_front + v.config.chassis.track_width_rear);
        // As wet as its own tyres have it (the car's `wetness` alone is 0 on a road given only its depth of water)
        let wetness = (0..4).map(|i| v.wheel_wetness(i)).sum::<f64>() / 4.0;
        let mut at = TrackEvolutionSample::default();
        let mut least = f64::INFINITY;
        for i in 0..ROAD_READ_POINTS {
            let there = s + step * i as f64;
            let line = sample_grid(&self.plan.n, there, self.plan.ds) + self.cfg.line_offset_m;
            let n = self.lane_at(t, there, self.lane);
            let mut sum = 0.0;
            for side in [-half, half] {
                e.sample_into(there, n + side, line, wetness, severity, &mut at);
                sum += share_of_best(at.grip_multiplier, wetness);
            }
            least = js::min(least, 0.5 * sum);
        }
        self.road_grip = Some(if least.is_finite() { js::clamp(least, 0.5, 1.0) } else { 1.0 });
    }

    /// Its line at `s` (m, + right): the plan's, its standing offset, and its owner's bias held to the road (or to
    /// where the line already runs, outside it).
    fn line_n(&self, t: &AiTrack, s: f64) -> f64 {
        let n = sample_grid(&self.plan.n, s, self.plan.ds) + self.cfg.line_offset_m;
        if self.line_bias_m == 0.0 {
            return n;
        }
        let (lo, hi) = Self::road_range(t, s);
        js::clamp(n + self.line_bias_m, js::min(n, lo), js::max(n, hi))
    }

    /// The state that drives the result, for the world's digest: integrators, pedals, steer, lane and aids.
    #[must_use]
    pub fn digest_words(&self) -> [f64; 12] {
        let a = self.abs;
        [self.track_i, self.yaw_i, self.pedal_i, self.throttle, self.steer, self.lane, self.pass_side, self.tc, a[0], a[1], a[2], a[3]]
    }

    /// Starts the driver in the lane `lateral_m` across the road at lap distance `s` (a grid slot): it holds that lane
    /// and merges onto its line when the road across is clear.
    pub fn hold_lane(&mut self, t: &AiTrack, s: f64, lateral_m: f64) {
        let lane = self.lane_of(t, s, lateral_m);
        if lane.is_finite() {
            self.lane = lane;
        }
    }

    /// Resets transient controller integrators after a pit exit so the driver rejoins smoothly from its current lane
    /// without stale pre-stop state, while preserving its field/mode configuration flags.
    pub fn reset_for_rejoin(&mut self, t: &AiTrack, s: f64, lateral_m: f64, steer: f64, throttle: f64) {
        self.track_i = 0.0;
        self.yaw_i = 0.0;
        self.pedal_i = 0.0;
        self.steer = if steer.is_finite() { js::clamp(steer, -1.0, 1.0) } else { 0.0 };
        self.throttle = if throttle.is_finite() { js::clamp(throttle, 0.0, 1.0) } else { 0.0 };
        self.pass_side = 0.0;
        self.tc = 1.0;
        self.abs = [1.0; 4];
        self.traffic_cap_ms = f64::INFINITY;
        self.tyre_grip_ref = 0.0;
        self.hold_lane(t, s, lateral_m);
    }

    /// The plan's line at `s` and the road either side of it there: `(line, left, right)` (m, + right), the road
    /// widened to take the line where the line runs outside it.
    fn line_and_road(&self, t: &AiTrack, s: f64) -> (f64, f64, f64) {
        let n = self.line_n(t, s);
        let (lo, hi) = self.passing_range(t, s);
        (n, js::min(n, lo), js::max(n, hi))
    }

    /// Share of an extra half width to keep for tracking a V4 passing lane. Project the midpoint
    /// of the chord between the road centres 30 m either way onto the local right axis. Where
    /// that bend uses up the room left beside two cars, keep the excess as tracking margin.
    /// The page drives its own passes and V3 keeps its original lanes.
    fn lane_reserve(&self, t: &AiTrack, s: f64) -> f64 {
        if !self.plans_passing_lanes {
            return 0.0;
        }
        let d = ROAD_HOLD_CLEAR_AHEAD_M;
        let dx = t.at(&t.x, s + d) + t.at(&t.x, s - d) - 2.0 * t.at(&t.x, s);
        let dz = t.at(&t.z, s + d) + t.at(&t.z, s - d) - 2.0 * t.at(&t.z, s);
        let sag = 0.5 * (dx * t.at(&t.rx, s) + dz * t.at(&t.rz, s)).abs();
        let room = 0.5 * t.at(&t.width, s) - SIDE_GAP_M - EDGE_MARGIN_M;
        js::clamp((sag - room) / EDGE_MARGIN_M, 0.0, 1.0)
    }

    /// Leave a tracking margin on the approach to a bend. The pass decision, lane fraction
    /// and the curve used to plan speed all have to describe the same strip of road.
    fn passing_range(&self, t: &AiTrack, s: f64) -> (f64, f64) {
        let reserve = self.lane_reserve(t, s);
        if reserve == 0.0 {
            return Self::road_range(t, s);
        }
        let edge = js::max(0.0, 0.5 * t.at(&t.width, s) - EDGE_MARGIN_M * (1.0 + reserve));
        // Withdraw the kerb allowance progressively as the bend consumes the spare road.
        let (lo, hi) = Self::road_range(t, s);
        let (cut_l, cut_r) = (t.at(&t.cut_l, s), t.at(&t.cut_r, s));
        let outer = 0.5 * t.at(&t.width, s) - EDGE_MARGIN_M;
        let (a, b) = (cut_l - edge + (lo - cut_l + outer) * (1.0 - reserve), edge - cut_r + (hi + cut_r - outer) * (1.0 - reserve));
        if a <= b { (a, b) } else { (lo, hi) }
    }

    /// The lateral place (m, + right) of the lane `lane` at `s`.
    fn lane_at(&self, t: &AiTrack, s: f64, lane: f64) -> f64 {
        let (n, lo, hi) = self.line_and_road(t, s);
        if lane < 0.0 { n + lane * (n - lo) } else { n + lane * (hi - n) }
    }

    /// The fastest this driver can carry along the lane `lane` from `s` on, at `pace`: off the line a lane is its own
    /// path, tighter than the line's through a bend (the line uses the road's width), so the corners on it over the
    /// next stretch, each with the braking to reach it, cap the speed here (m/s; ∞ on the line itself).
    fn lane_speed_cap(&self, t: &AiTrack, s: f64, lane: f64, speed: f64, pace: f64) -> f64 {
        if lane.abs() < 0.02 {
            return f64::INFINITY;
        }
        let xz = |at: f64| {
            let n = self.lane_at(t, at, lane);
            (t.at(&t.x, at) + t.at(&t.rx, at) * n, t.at(&t.z, at) + t.at(&t.rz, at) * n)
        };
        let brake = LANE_BRAKE_SHARE * self.plan.limits.braking(speed, G);
        let mut cap = f64::INFINITY;
        let mut d = 0.0;
        while d <= LANE_LOOK_M {
            let ((ax, az), (bx, bz), (cx, cz)) = (xz(s + d - LANE_SPAN_M), xz(s + d), xz(s + d + LANE_SPAN_M));
            let cross = ((bx - ax) * (cz - az) - (bz - az) * (cx - ax)).abs();
            let k = (2.0 * cross) / js::max(1e-6, js::hypot(bx - ax, bz - az) * js::hypot(cx - bx, cz - bz) * js::hypot(cx - ax, cz - az));
            if k > 1e-4 {
                // v² κ = the lateral grip at v (more with downforce): a few fixed-point turns from the speed now
                let mut v = speed;
                for _ in 0..6 {
                    v = js::min(150.0, (self.plan.limits.lateral(v, G) / k).sqrt());
                }
                // On the way across, keep the same lateral grip in hand as for a return to the line.
                let reserve = self.lane_reserve(t, s + d) * LINE_REJOIN_SHARE_MAX * lane.abs();
                let v_here = (v * v * (1.0 - reserve) * pace * pace + 2.0 * brake * d).sqrt();
                cap = js::min(cap, v_here);
            }
            d += LANE_STEP_M;
        }
        cap
    }

    /// The least curvature (1/m, toward the bend) a car at `lateral_m` (m, + right) at `s`, drifting across the road at
    /// `drift` (m per m, + right), must turn at to stay on the outside of a bend that turns the way `bend` does (its
    /// sign): its offset outward, carried on by its drift and by the road bending away under it at a straight steer,
    /// held from [`ROAD_LOOK_MIN_M`] to [`ROAD_LOOK_M`] ahead inside the usable road (or its line, where that runs
    /// outside it, or where it already is, further out than either). Without `with_bend` the road is taken as straight:
    /// only its drift and the road's edges ahead count.
    fn road_hold_curvature(&self, t: &AiTrack, s: f64, lateral_m: f64, bend: f64, drift: f64, with_bend: bool) -> f64 {
        let sigma = if bend > 0.0 { 1.0 } else { -1.0 };
        // Outward across the road (m): left in a right-hander, right in a left-hander
        let u0 = -sigma * lateral_m;
        let (mut u, mut du) = (u0, -sigma * drift);
        let mut need = 0.0f64;
        let mut d = 0.0;
        while d < ROAD_LOOK_M {
            // The road's bend at the car's offset (a wider radius outside) turns the road away under it
            let kb = if with_bend { sigma * t.at(&t.kappa, s + d) } else { 0.0 };
            du += kb / js::max(0.5, 1.0 + kb * u0) * ROAD_STEP_M;
            u += du * ROAD_STEP_M;
            d += ROAD_STEP_M;
            if d >= ROAD_LOOK_MIN_M {
                let (lo, hi) = Self::road_range(t, s + d);
                let n = self.line_n(t, s + d);
                let edge = js::max(u0, if sigma < 0.0 { js::max(hi, n) } else { -js::min(lo, n) });
                need = js::max(need, 2.0 * (u - edge) / (d * d));
            }
        }
        need
    }

    /// The lane through the lateral place `lateral_m` (m, + right) at `s`.
    fn lane_of(&self, t: &AiTrack, s: f64, lateral_m: f64) -> f64 {
        let (n, lo, hi) = self.line_and_road(t, s);
        let lane = if lateral_m < n { (lateral_m - n) / js::max(0.5, n - lo) } else { (lateral_m - n) / js::max(0.5, hi - n) };
        js::clamp(lane, -1.0, 1.0)
    }

    /// The least room (m) a car at `lat` leaves on its left and right, from `s` to `reach` m on, every 10 m: the
    /// road beyond its side and a side gap.
    fn room_beside(&self, t: &AiTrack, s: f64, reach: f64, lat: f64) -> (f64, f64) {
        let (mut l, mut r) = (f64::INFINITY, f64::INFINITY);
        let mut d = 0.0;
        loop {
            let (lo, hi) = self.passing_range(t, s + d);
            l = js::min(l, (lat - SIDE_GAP_M) - lo);
            r = js::min(r, hi - (lat + SIDE_GAP_M));
            if d >= reach {
                return (l, r);
            }
            d = js::min(reach, d + 10.0);
        }
    }

    /// The usable road at `s` (m, + right): the edges less [`EDGE_MARGIN_M`], a kerb's width more; short of a barrier that
    /// stands in it ([`AiTrack::keep_off_barriers`]).
    pub(crate) fn road_range(t: &AiTrack, s: f64) -> (f64, f64) {
        let half = 0.5 * t.at(&t.width, s);
        let i = crate::spline::grid_index(s, t.ds, t.n);
        let (cut_l, cut_r) = (t.at(&t.cut_l, s), t.at(&t.cut_r, s));
        let lo = -half + EDGE_MARGIN_M + cut_l - if t.kerb_l[i] != 0 && cut_l == 0.0 { KERB_ALLOW_M } else { 0.0 };
        let hi = half - EDGE_MARGIN_M - cut_r + if t.kerb_r[i] != 0 && cut_r == 0.0 { KERB_ALLOW_M } else { 0.0 };
        if lo <= hi {
            (lo, hi)
        } else {
            // (too narrow for a car and its margins: its middle)
            let mid = 0.5 * (cut_l - cut_r);
            (mid, mid)
        }
    }

    /// `planTargetAt`: where the car aims at lap distance `s`: its lane, out of a car alongside (between two, the
    /// middle of the gap they leave) and never off the usable road (or further out than the plan's own line where that
    /// is outside it).
    fn target_at(&self, t: &AiTrack, s: f64, side_lo: f64, side_hi: f64) -> f64 {
        let (_, lo, hi) = self.line_and_road(t, s);
        let want = self.lane_at(t, s, self.lane);
        let fenced = if side_lo <= side_hi { js::clamp(want, side_lo, side_hi) } else { 0.5 * (side_lo + side_hi) };
        js::clamp(fenced, lo, hi)
    }

    /// The road the cars alongside car `me` (within [`ALONGSIDE_M`] along the lap) leave it: the least and the most
    /// lateral it may aim for, each a side gap off the nearest car on that side (a car right on top of this one is left
    /// to contact).
    fn alongside_fence(t: &AiTrack, me: usize, cars: &[CarProjection]) -> (f64, f64) {
        let my = cars[me];
        let (mut side_lo, mut side_hi) = (f64::NEG_INFINITY, f64::INFINITY);
        for (j, o) in cars.iter().enumerate() {
            if j != me && t.delta_s(my.s, o.s).abs() <= ALONGSIDE_M {
                let d_lat = o.lateral_m - my.lateral_m;
                if d_lat >= 0.3 {
                    side_hi = js::min(side_hi, o.lateral_m - SIDE_GAP_M);
                } else if d_lat <= -0.3 {
                    side_lo = js::max(side_lo, o.lateral_m + SIDE_GAP_M);
                }
            }
        }
        (side_lo, side_hi)
    }

    /// [`Self::alongside_fence`] under the page's racecraft: the same gaps, measured off the plan's line, so two cars side
    /// by side run beside each other along it. Where the line crosses the road from one corner to the next, both cross
    /// with it at an angle: 2.8 m apart across the road, one 4 m behind the other, their corners touched. A car counts as
    /// alongside [`PAGE_CLOSING_S`] before it is when it is on another path, and where it will be in [`PAGE_DRIFT_S`] when
    /// it is moving over toward this one.
    fn page_fence(&self, t: &AiTrack, me: usize, cars: &[CarProjection]) -> (f64, f64) {
        let plan: &DrivePlan = &self.plan;
        let off = |o: &CarProjection| o.lateral_m - sample_grid(&plan.n, o.s, plan.ds);
        let my = cars[me];
        let my_off = off(&my);
        let (mut side_lo, mut side_hi) = (f64::NEG_INFINITY, f64::INFINITY);
        for (j, o) in cars.iter().enumerate() {
            let ds = t.delta_s(my.s, o.s);
            // How fast the one behind draws up to the one ahead
            let closing = if ds > 0.0 { my.speed_ms - o.speed_ms } else { o.speed_ms - my.speed_ms };
            if j == me || ds.abs() > PAGE_ALONGSIDE_M + PAGE_CLOSING_S * js::max(0.0, closing) {
                continue;
            }
            let o_off = off(o);
            let d = o_off - my_off;
            if d.abs() < if ds.abs() > PAGE_ALONGSIDE_M { PAGE_BESIDE_M } else { 0.3 } {
                continue;
            }
            // Toward this car, off the way the line goes (never past it)
            let drift = (o.across_ms - o.speed_ms * sample_grid(&plan.dnds, o.s, plan.ds)) * PAGE_DRIFT_S;
            if d > 0.0 {
                side_hi = js::min(side_hi, o_off + js::clamp(drift, -d, 0.0) - SIDE_GAP_M);
            } else {
                side_lo = js::max(side_lo, o_off + js::clamp(drift, 0.0, -d) + SIDE_GAP_M);
            }
        }
        (side_lo, side_hi)
    }

    /// The cars around: a slower car in the lane ahead (pass on the roomier side, or follow it) and cars alongside.
    #[allow(clippy::similar_names)]
    fn traffic(&mut self, t: &AiTrack, me: usize, cars: &[CarProjection], speed: f64, dt: f64) -> Traffic {
        let my = cars[me];
        let line_here = self.line_n(t, my.s);
        // A second ahead, and at least the distance it takes to stop from here at half its braking
        let horizon = 12.0 + speed + (speed * speed) / (2.0 * 0.5 * self.plan.limits.braking(speed, G));
        let mut blocker: Option<(f64, CarProjection)> = None;
        // A car alongside fences its side off; one only a little ahead may be in the lane too, and is followed below
        let (side_lo, side_hi) = Self::alongside_fence(t, me, cars);
        for (j, o) in cars.iter().enumerate() {
            if j == me {
                continue;
            }
            let ds = t.delta_s(my.s, o.s);
            if ds > 0.0 && ds < horizon {
                let my_lane_there = self.lane_at(t, o.s, self.lane);
                // A car far slower (stopped, spun, crossing) takes more of the road than its width
                let overlap = LANE_OVERLAP_M + SLOW_CAR_EXTRA_M * js::clamp((speed - o.speed_ms - 5.0) / 10.0, 0.0, 1.0);
                let in_lane = (o.lateral_m - my_lane_there).abs() < overlap || (o.lateral_m - my.lateral_m).abs() < overlap;
                if in_lane && speed - o.speed_ms > -1.0 && blocker.is_none_or(|(d, _)| ds < d) {
                    blocker = Some((ds, *o));
                }
            }
        }
        let (lo, hi) = self.passing_range(t, my.s);
        let lateral_speed = 1.2 + 1.5 * self.cfg.aggression;
        let mut lane_target = 0.0;
        let mut cap_ms = f64::INFINITY;
        match blocker {
            Some((ds, b)) => {
                let closing = speed - b.speed_ms;
                let need = 0.6 * (1.0 - self.cfg.aggression);
                let (room_l, room_r) = if self.gives_up_closed_passes {
                    // The room beside it on each side, the least the road leaves from where it is to where this car
                    // would draw alongside (it runs out where the road narrows into a corner)
                    let reach = js::clamp(b.speed_ms * ds / js::max(0.5, closing) + 10.0, 10.0, horizon);
                    let (l, r) = self.room_beside(t, b.s, reach, b.lateral_m);
                    // A pass under way whose side has closed is given up: it follows instead
                    if (self.pass_side > 0.0 && r < need) || (self.pass_side < 0.0 && l < need) {
                        self.pass_side = 0.0;
                    }
                    (l, r)
                } else {
                    ((b.lateral_m - SIDE_GAP_M) - lo, hi - (b.lateral_m + SIDE_GAP_M))
                };
                if self.pass_side == 0.0 && closing > 0.3 {
                    // The side with more road, if a car fits there at all (the bolder the driver, the less it needs)
                    // and no other car is in that lane from just behind to the end of the closing window
                    let clear = |lane: f64| {
                        cars.iter().enumerate().all(|(j, o)| {
                            let d = t.delta_s(my.s, o.s);
                            j == me || (o.s == b.s && o.lateral_m == b.lateral_m) || !(d > -LANE_CLEAR_BEHIND_M && d < horizon && (o.lateral_m - lane).abs() < LANE_OVERLAP_M)
                        })
                    };
                    let (lane_r, lane_l) = (js::min(hi, b.lateral_m + SIDE_GAP_M), js::max(lo, b.lateral_m - SIDE_GAP_M));
                    if room_r >= room_l && room_r >= need && clear(lane_r) {
                        self.pass_side = 1.0;
                    } else if room_l >= need && clear(lane_l) {
                        self.pass_side = -1.0;
                    } else if room_r >= need && clear(lane_r) {
                        self.pass_side = 1.0;
                    }
                }
                if self.pass_side != 0.0 {
                    // The lane that runs past it, beside it
                    lane_target = self.lane_of(t, b.s, js::clamp(b.lateral_m + self.pass_side * SIDE_GAP_M, lo, hi));
                }
                // Still in its way: hold a gap behind it (V4, following: also when its own lane runs into it there)
                let overlap = LANE_OVERLAP_M + SLOW_CAR_EXTRA_M * js::clamp((speed - b.speed_ms - 5.0) / 10.0, 0.0, 1.0);
                // When the bend leaves little room, follow through a pass to the far side
                // if we would draw alongside before we could finish moving across.
                let across = self.pass_side * (b.lateral_m - my.lateral_m);
                let crossing = across > 0.0
                    && (across + SIDE_GAP_M) * closing > (ds - ALONGSIDE_M) * lateral_speed
                    && self.lane_reserve(t, my.s) > 0.0;
                let lane_into_it = self.follows_into_its_lane && (self.pass_side == 0.0 || crossing) && (b.lateral_m - self.lane_at(t, b.s, self.lane)).abs() < overlap;
                if (b.lateral_m - my.lateral_m).abs() < overlap || lane_into_it {
                    // A headway as well as a gap, and room for the car ahead braking as hard as this one can
                    let gap = 6.0 + 5.0 * (1.0 - self.cfg.aggression) + 0.3 * speed;
                    let a = 0.35 * self.plan.limits.braking(speed, G);
                    let v_follow = if ds > gap { (b.speed_ms * b.speed_ms + 2.0 * a * (ds - gap)).sqrt() } else { b.speed_ms - 0.8 * (gap - ds) };
                    cap_ms = js::max(0.0, v_follow);
                }
            }
            None => {
                self.pass_side = 0.0;
                // Back onto the line only across road no car is on: one beside or just ahead between here and the
                // line keeps the car in its lane (a rolling grid merges a car at a time)
                let to = line_here;
                let (a, b) = if to < my.lateral_m { (to, my.lateral_m) } else { (my.lateral_m, to) };
                let blocked = cars.iter().enumerate().any(|(j, o)| {
                    let d = t.delta_s(my.s, o.s);
                    j != me && d > -LANE_CLEAR_BEHIND_M && d < 0.5 * horizon && o.lateral_m > a - LANE_OVERLAP_M && o.lateral_m < b + LANE_OVERLAP_M
                });
                if blocked {
                    lane_target = self.lane;
                }
            }
        }
        // Into the lane across the road at a rate the aggression sets (m/s), in shares of the road on the side it is on
        let (n, lo_n, hi_n) = self.line_and_road(t, my.s);
        // Crossing the line into a closing gap, use the wider side for the rate until the car
        // changes sides. Dividing by the narrow side while still on the wide side can send the
        // target across several times faster than the driver can follow it.
        let mut side_m = if self.lane + lane_target < 0.0 { n - lo_n } else { hi_n - n };
        if self.plans_passing_lanes && self.lane * lane_target < 0.0 && side_m < SIDE_GAP_M && self.lane_reserve(t, my.s + LANE_LOOK_M) > 0.0 {
            side_m = js::max(n - lo_n, hi_n - n);
        }
        let rate = lateral_speed * dt / js::max(2.0, side_m);
        self.lane += js::clamp(lane_target - self.lane, -rate, rate);
        Traffic { side_lo, side_hi, off_line: false, cap_ms }
    }

    /// `autopilot` on the plan: the inputs for car `me` of `cars` (every car's place, slot order) this fixed step of
    /// `dt`, held to `speed_cap_ms` (the AI control's rejoin, ∞ otherwise). No allocation.
    #[allow(clippy::too_many_lines, clippy::similar_names)]
    pub fn compute_ai_input(&mut self, t: &AiTrack, v: &VehiclePhysics, me: usize, cars: &[CarProjection], speed_cap_ms: f64, dt: f64) -> VehicleInputs {
        let p = cars[me];
        let speed = v.speed_ms();
        let traffic = if self.own_traffic {
            self.traffic(t, me, cars, speed, dt)
        } else {
            // The page's racecraft: on its line with the page's bias, under the page's cap; on V4 out of a car alongside
            self.lane = 0.0;
            self.pass_side = 0.0;
            let (side_lo, side_hi) = if self.fences_page_racecraft { self.page_fence(t, me, cars) } else { (f64::NEG_INFINITY, f64::INFINITY) };
            Traffic { side_lo, side_hi, off_line: true, cap_ms: f64::INFINITY }
        };
        self.traffic_cap_ms = traffic.cap_ms;
        let plan: &DrivePlan = &self.plan;
        let q = v.quaternion;
        // The body's left (+x) and forward (+z) axes, horizontal parts
        let (ex_x, ex_z) = (1.0 - 2.0 * (q.y * q.y + q.z * q.z), 2.0 * (q.x * q.z - q.w * q.y));
        let (ez_x, ez_z) = (2.0 * (q.x * q.z + q.w * q.y), 1.0 - 2.0 * (q.x * q.x + q.y * q.y));
        let (vx, vz) = (v.velocity.x, v.velocity.z);
        let v_left = vx * ex_x + vz * ex_z;
        let v_fwd = vx * ez_x + vz * ez_z;
        let beta = det64::atan2(v_left, js::max(1.0, v_fwd));
        let yaw_rate = v.angular_velocity.y;

        // ---- Steering: pure pursuit on the plan's path (`planCurvature`), + left
        let target = |s: f64| {
            let from = if traffic.off_line { sample_grid(&plan.n, s, plan.ds) } else { 0.0 };
            self.target_at(t, s, from + traffic.side_lo, from + traffic.side_hi)
        };
        let n_now = target(p.s);
        let e_far = js::max(0.0, (n_now - p.lateral_m).abs() - 1.0);
        let ld = js::max(js::max(TRACK_LOOK_MIN_M, speed * self.cfg.look_s), ((2.0 * speed * speed * e_far) / TRACK_REJOIN_MS2).sqrt());
        let kc = t.at(&t.kappa, p.s + 0.5 * ld);
        let n_mid = sample_grid(&plan.n, p.s + 0.5 * ld, plan.ds);
        let s_look = t.wrap(p.s + ld / js::max(0.4, 1.0 - kc * n_mid));
        let n_t = target(s_look);
        let (lx, _, lz) = t.world_pos(s_look, n_t);
        let (dx, dz) = (lx - v.position.x, lz - v.position.z);
        let dl = js::hypot(dx, dz);
        let alpha = det64::atan2(dx * ex_x + dz * ex_z, dx * ez_x + dz * ez_z);
        let mut kappa = (2.0 * det64::sin(alpha)) / js::max(3.0, dl);
        {
            // The slow integral on the error here and now: + right across the road is −left on the body
            let (rx, rz) = (t.at(&t.rx, p.s), t.at(&t.rz, p.s));
            let right_on_left = rx * ex_x + rz * ex_z;
            let err_left = (n_now - p.lateral_m) * right_on_left;
            self.track_i = js::clamp(self.track_i + TRACK_KI * err_left * dt, -TRACK_I_MAX_MS2, TRACK_I_MAX_MS2);
            kappa += self.track_i / js::max(100.0, speed * speed);
        }
        // The turn (1/m) that keeps it on the road, when it needs one (below)
        let mut road_hold_k = 0.0;
        if self.slows_for_its_line {
            // V4, more than [`ROAD_WIDE_M`] wide of its plan's own line (the page's bias or not: a bias may be what
            // carried it there) and drifting at the road's edge: it turns back at least as tight as it must to stay on
            // the road. From wide the pursuit aims far ahead, and its gentle arc toward that point can cross an edge
            // on the way: at RISE a car let out wide of the lap m 440-570 right-hander drifted left at 4 m/s, steered
            // 0.04 and crossed the edge by 1.2-1.4 m where the road narrows into the next bend. Never across a car on
            // the road between it and its line from just behind to [`ROAD_HOLD_CLEAR_AHEAD_M`] ahead: there the line
            // guard slows it, as before
            let line_here = sample_grid(&plan.n, p.s, plan.ds) + self.cfg.line_offset_m;
            let off_line = line_here - p.lateral_m;
            let (a, b) = if off_line > 0.0 { (p.lateral_m, line_here) } else { (line_here, p.lateral_m) };
            let clear = || {
                !cars.iter().enumerate().any(|(j, o)| {
                    let d = t.delta_s(p.s, o.s);
                    j != me && d > -LANE_CLEAR_BEHIND_M && d < ROAD_HOLD_CLEAR_AHEAD_M && o.lateral_m > a - LANE_OVERLAP_M && o.lateral_m < b + LANE_OVERLAP_M
                })
            };
            let drift = (vx * t.at(&t.rx, p.s) + vz * t.at(&t.rz, p.s)) / js::max(1.0, speed);
            // Only while it drifts further out, away from its line, and with the road taken as straight (its own drift
            // and the edges ahead): the road's bend is the pursuit's to follow, and a turn read over 72 m at the road's
            // bend from where it is, is more than its target needs. With the bend, in 16 RISE races it steered 1 % of
            // the time, 98 % on cars with no car within 15 m, 2-4 m wide in the middle of a bend, and clean passes fell
            // 123 -> 116 (held 79 -> 68); an LC26 held 2.5 m left spun out of Spielberg's Turn 3 on it. Never while a
            // rear is past its peak: drifting out on a power slide, more turn feeds the slide
            let rears_hold = v.wheels[2..].iter().all(|q| q.slip_angle_rad.abs() < q.peak_slip_angle_rad);
            if off_line.abs() > ROAD_WIDE_M && off_line * drift < 0.0 && rears_hold && speed > ROAD_HOLD_STEER_MIN_MS && clear() {
                let k_hold = self.road_hold_curvature(t, p.s, p.lateral_m, off_line, drift, false);
                // `kappa` is + left: back to a line on its right is a right turn (none needed: the pursuit's own)
                if k_hold > 0.0 {
                    road_hold_k = k_hold;
                    kappa = if off_line > 0.0 { js::min(kappa, -k_hold) } else { js::max(kappa, k_hold) };
                }
            }
            // Near an edge, pure pursuit's look-ahead arc can still cross the usable edge before turning back
            // even while the car is less than ROAD_WIDE_M outside its line. When the car is already wide of its
            // target and drifting further away from the planned line toward the edge, arrest its outward motion
            // within the clearance left to the usable edge (accounting for half a look-ahead of yaw response).
            let target_err = n_now - p.lateral_m;
            let clearance = 0.5 * t.at(&t.width, p.s) - p.lateral_m.abs();
            if target_err.abs() > 0.5 * LINE_WIDE_M && target_err * drift < 0.0 && clearance > 0.0 && rears_hold && speed > ROAD_HOLD_STEER_MIN_MS {
                let sigma = if target_err > 0.0 { 1.0 } else { -1.0 };
                let u0 = -sigma * p.lateral_m;
                let du = -sigma * drift;
                let across = vx * t.at(&t.rx, p.s) + vz * t.at(&t.rz, p.s);
                let away = (speed * sample_grid(&plan.dnds, p.s, plan.ds) - across) * sigma;
                if u0 > 0.0 && du > 0.0 && away > 0.25 {
                    let (lo, hi) = Self::road_range(t, p.s);
                    let edge = if sigma > 0.0 { -js::min(lo, n_now) } else { js::max(hi, n_now) };
                    let lead_out = -sigma * across * (0.5 * self.cfg.look_s);
                    if edge - u0 < 1.0 + lead_out {
                        let room = js::max(0.10, edge - u0 - lead_out);
                        let kb = js::max(0.0, sigma * t.at(&t.kappa, p.s));
                        let k_cap = 2.0 * plan.limits.lateral(speed, G) / (speed * speed);
                        let k_edge = js::min(k_cap, kb + (du * du) / (2.0 * room));
                        if k_edge > -sigma * kappa && clear() {
                            kappa = if sigma > 0.0 { js::min(kappa, -k_edge) } else { js::max(kappa, k_edge) };
                        }
                    }
                }
            }
        }
        // Its rears near their peak on a wet road: no more turn than its tyres have ([`WET_REAR_SLIP`])
        let rubber = if plan.limits.wet.is_some() { rubber_grip(v) } else { 1.0 };
        if plan.limits.wet.is_some() {
            let share = v.wheels[2..].iter().fold(0.0, |m, q| js::max(m, q.slip_angle_rad.abs() / js::max(0.02, q.peak_slip_angle_rad)));
            let near = js::min(1.0, (share - WET_REAR_SLIP[0]) / (WET_REAR_SLIP[1] - WET_REAR_SLIP[0]));
            if near > 0.0 {
                let grip = plan.limits.lateral(speed, G) * js::min(1.0, tyre_condition_grip(&v.wheels).unwrap_or(1.0) * rubber * road_grip_here(v));
                let most = (WET_TURN_MOST[0] + (WET_TURN_MOST[1] - WET_TURN_MOST[0]) * near) * grip / js::max(25.0, speed * speed);
                kappa = js::clamp(kappa, -most, most);
            }
        }
        let yaw_err = speed * kappa - yaw_rate;
        let k_yaw = v.wheelbase_m / js::max(10.0, speed);
        let k_yaw_p = 0.5 + 3.0 * js::clamp((speed - 65.0) / 30.0, 0.0, 1.0);
        let w = &v.wheels;
        let front_peak_slip = {
            let p = 0.5 * (w[0].peak_slip_angle_rad + w[1].peak_slip_angle_rad);
            if p > 0.01 && p.is_finite() { p } else { 0.12 }
        };
        let front_brake_peak = js::max(0.02, 0.5 * (w[0].peak_brake_slip_ratio + w[1].peak_brake_slip_ratio));
        let sx_f = (0.5 * (js::max(0.0, -w[0].slip_ratio) + js::max(0.0, -w[1].slip_ratio))) / front_brake_peak;
        let peak = front_peak_slip * js::max(0.2, 1.15 * 1.15 - sx_f * sx_f).sqrt();
        let beta_f = det64::atan2(v_left + yaw_rate * v.cg_to_front_m, js::max(1.0, v_fwd));
        let raw = det64::atan(v.wheelbase_m * kappa) + 0.8 * beta + k_yaw_p * k_yaw * yaw_err + self.yaw_i;
        let delta = js::clamp(raw, beta_f - peak, beta_f + peak);
        let fronts_saturated = delta != raw;
        if !fronts_saturated {
            let ki = if self.slows_for_its_line && yaw_err * self.yaw_i < 0.0 { YAW_I_LET_GO * YAW_KI } else { YAW_KI };
            self.yaw_i = js::clamp(self.yaw_i + yaw_err * k_yaw * ki * dt, -0.05, 0.05);
        }
        let compliance = 0.5 * (w[0].compliance_rad + w[1].compliance_rad);
        let want_steer = js::clamp(-(delta - compliance) / js::max(1e-3, v.max_steer_rad), -1.0, 1.0);
        // The rear stepping out: hands as quick as a driver's to catch it (the rear slip on the fronts' peak)
        let rear_slip = js::max(w[2].slip_angle_rad.abs(), w[3].slip_angle_rad.abs()) / peak;
        let catch = js::clamp((rear_slip - AP_REAR_GUARD) / 0.5, 0.0, 1.0);
        // The rear gripping again with that lock still on throws the car the other way, and its slip no longer shows it
        let unwinding = v.model == PhysicsModel::V4 && (want_steer - self.steer) * self.steer < 0.0;
        let hands = if unwinding { js::max(catch, js::clamp(yaw_err.abs() / STEER_UNWIND_YAW_OFF - 1.0, 0.0, 1.0)) } else { catch };
        let step = (STEER_RATE + STEER_CATCH_RATE * hands) * dt;
        self.steer += js::clamp(want_steer - self.steer, -step, step);

        // ---- Speed: `planSpeedTarget` on the open envelope (a tow runs past the top speed), at this driver's pace
        // In dirty air the downforce lost is grip lost: the speeds it can carry fall with the root of the grip left,
        // the share of its grip that is downforce at this speed read off its own limits
        // (V4: of its front axle, which loses the most of it and gives up first. On the whole car's, a queue of 2007 F1 cars
        // ran up to 2.6 m wide one after another out of a bend at Jeddah that the first of them, in clean air, held)
        let air = &v.aero_wake;
        let df_lost = 1.0 - if v.model == PhysicsModel::V4 { js::min(air.front_downforce_multiplier, air.total_downforce_multiplier) } else { air.total_downforce_multiplier };
        // On V4 its speeds fall with the root of its tyres' grip now against as it first drove
        // ([`tyre_condition_grip`]) past the first [`TYRE_GRIP_UNFELT`] of it, and its line guard's limit with all of it.
        // On a wet plan, against its tyres at their best: that is what the plan counts on, and a rain tyre may start
        // well under it (a GT3's at 0.88)
        let tyre_grip_now = match tyre_condition_grip(w) {
            Some(g) if v.model == PhysicsModel::V4 => {
                if self.tyre_grip_ref <= 0.0 {
                    self.tyre_grip_ref = g;
                }
                js::clamp(if plan.limits.wet.is_some() { g } else { g / self.tyre_grip_ref }, 0.5, 1.0)
            }
            _ => 1.0,
        };
        let tyre_grip = js::min(1.0, tyre_grip_now + TYRE_GRIP_UNFELT);
        // On a wet plan, its rubber's grip at its temperature on the water: all of it, in its pace and its guard
        let (tyre_grip_now, tyre_grip) = if rubber < 1.0 { (tyre_grip_now * rubber, tyre_grip * rubber) } else { (tyre_grip_now, tyre_grip) };
        // No push past its plan on a wet road: there the plan is at the limit already
        let skill = if plan.limits.wet.is_some() { js::min(1.0, self.cfg.skill) } else { self.cfg.skill };
        // A flat tyre or a bent corner: at the grip its worse axle has left with that wheel on the outside of the turn
        let tyre_grip = if v.model == PhysicsModel::V4 { tyre_grip * damaged_axle_grip(&v.damage_grip) } else { tyre_grip };
        // V4: the road's own grip, less than its plan counts on wherever its rubber is not all down, on marbles and on a
        // wet groove: ahead of it in its pace, under it in its guard
        let (tyre_grip_now, tyre_grip) = if v.model == PhysicsModel::V4 {
            (tyre_grip_now * road_grip_here(v), tyre_grip * self.road_grip.unwrap_or(1.0))
        } else {
            (tyre_grip_now, tyre_grip)
        };
        let pace = if df_lost > 0.0 && df_lost.is_finite() {
            let aero_share = js::max(0.0, 1.0 - plan.limits.lateral(0.0, G) / plan.limits.lateral(speed, G));
            skill * js::max(0.5, 1.0 - aero_share * df_lost).sqrt()
        } else {
            skill
        };
        let pace = if tyre_grip == 1.0 { pace } else { pace * tyre_grip.sqrt() };
        let alien = js::clamp((self.cfg.skill - 0.95) / 0.1, 0.0, 1.0);
        let lead = js::max(3.0, speed * 0.15);
        // The pedals' feed-forward is a share of what a whole pedal does on a dry road, on a wet one too
        let pedals = plan.limits.dry();
        // Held off its line, the speeds of the path it is on there: where the bias takes it, and a car alongside keeps it
        let held_m = self.line_bias_m + n_now - self.target_at(t, p.s, f64::NEG_INFINITY, f64::INFINITY);
        let beside = |s: f64| self.beside.as_ref().map_or(1.0, |b| b.at(s, held_m));
        let (pace0, pace1) = (pace * beside(p.s + lead), pace * beside(p.s + lead + 6.0));
        let v0 = sample_grid(&plan.v_open, p.s + lead, plan.ds) * pace0;
        let v1 = sample_grid(&plan.v_open, p.s + lead + 6.0, plan.ds) * pace1;
        let a_ff = (v1 * v1 - v0 * v0) / 12.0;
        let (mut v_target, mut pedal_ff) = if a_ff >= -0.5 && speed < v0 {
            let ay_share = (sample_grid(&plan.kappa, p.s + lead, plan.ds).abs() * speed * speed) / plan.limits.lateral(speed, G);
            if ay_share > 0.3 + 0.07 * alien {
                let ve0 = sample_grid(&plan.v_expected, p.s + lead, plan.ds) * pace0;
                let ve1 = sample_grid(&plan.v_expected, p.s + lead + 6.0, plan.ds) * pace1;
                let a_exp = (ve1 * ve1 - ve0 * ve0) / 12.0;
                (js::min(v0, ve0), js::clamp(a_exp / js::max(1.0, pedals.traction(speed)), 0.0, 1.0))
            } else {
                (f64::INFINITY, 1.0)
            }
        } else {
            let ff = if a_ff >= 0.0 { 0.0 } else { a_ff / js::max(1.0, pedals.braking(speed, G) / pedals.grip_scale) };
            (v0, js::clamp(ff, -1.0, 1.0))
        };
        // A cap below the plan (traffic, a rejoin) rules, with no feed-forward of the plan's own
        let cap = js::min(js::min(speed_cap_ms, traffic.cap_ms), self.lane_speed_cap(t, p.s, self.lane, speed, pace));
        if cap < v_target {
            v_target = cap;
            pedal_ff = 0.0;
        }
        // Off its line on the outside of a bend, it slows to the speed its line's tightest curvature ahead (up to the
        // point it steers for) allows on its grip here (the plan's own limit: the table at its grip share on its tyres'
        // grip now, a compression's extra load and the banking) less a share kept for the turn back, which grows with how wide it
        // is. That is the corner's own speed at its limit, never its pace past it, and never less than
        // √(1 − LINE_REJOIN_SHARE_MAX) of it: once there it holds, with no feed-forward of the plan's own. The cap
        // holds whenever it is under the target, even once the car is slower than it: capped only while faster, the
        // target flipped between the cap and the plan's speed, the throttle cycled at 4 Hz (0.37 to 0.77) and a lone
        // AMG GT3 on a 100 m ring lost 0.1 g of its lateral to it
        let mut line_brake_cap = 1.0;
        if self.slows_for_its_line {
            // While steering away from an edge, keep the tightest curvature in the current
            // bend's direction. A tighter opposite bend in the preview would reverse the sign
            // of the line error and release the brake while the car is still drifting out.
            let here = sample_grid(&plan.kappa, p.s, plan.ds);
            let error = n_now - p.lateral_m;
            let clearance = 0.5 * t.at(&t.width, p.s) - p.lateral_m.abs();
            let wide_here = clearance > 0.0 && road_hold_k > 0.0 && error * here > 0.0;
            let line_k = (0..=8).fold(0.0f64, |m, i| {
                let k = sample_grid(&plan.kappa, p.s + f64::from(i) * 0.125 * ld, plan.ds);
                if k.abs() > m.abs() && (!wide_here || k * here > 0.0) { k } else { m }
            });
            // How far wide it is: left of where it aims in a right-hander, right of it in a left-hander (`n` + right);
            // and of its line itself, which a car alongside may keep it from
            let into = if line_k > 0.0 { 1.0 } else { -1.0 };
            // A car crossing its line can already be heading well wide. Measure outward speed
            // relative to the line and allow for the distance needed to arrest it at the same
            // acceleration as the steering rejoin. Leave small tracking corrections alone.
            let across = vx * t.at(&t.rx, p.s) + vz * t.at(&t.rz, p.s);
            let away = (speed * sample_grid(&plan.dnds, p.s, plan.ds) - across) * into;
            let half_track = 0.5 * js::max(v.config.chassis.track_width_front, v.config.chassis.track_width_rear);
            let wide = error * into + projected_line_miss(away, -across * into, clearance, half_track);
            let off_line = (self.line_n(t, p.s) - p.lateral_m) * into;
            if (wide > LINE_WIDE_M || off_line > ROAD_WIDE_M) && line_k.abs() > 1e-4 {
                let share = js::min(LINE_REJOIN_SHARE_MAX, LINE_REJOIN_SHARE_PER_M * (wide - LINE_WIDE_M));
                let (slope, bank) = (t.at(&t.slope, p.s), t.at(&t.bank, p.s));
                let g_eff = G * det64::cos(slope) * det64::cos(bank) + speed * speed * t.at(&t.vcurv, p.s);
                // Banked into the turn: + for a right turn on + bank
                let a = plan.limits.lateral(speed, g_eff) * tyre_grip_now + G * det64::sin(bank) * into;
                let v_line = if wide > LINE_WIDE_M { (js::max(0.5, a * (1.0 - share)) / line_k.abs()).sqrt() } else { f64::INFINITY };
                // ... and the turn it must make to stay on the road at all: held out wide (a car alongside, a pass)
                // it follows the road's own bend, tighter than a line that uses the road's width
                let drift = (vx * t.at(&t.rx, p.s) + vz * t.at(&t.rz, p.s)) / js::max(1.0, speed);
                let k_road = if off_line > ROAD_WIDE_M { self.road_hold_curvature(t, p.s, p.lateral_m, line_k, drift, true) } else { 0.0 };
                let v_road = if k_road > 1e-4 { (js::max(0.5, a) / k_road).sqrt() } else { f64::INFINITY };
                let v_turn = js::min(v_line, v_road);
                if v_turn < v_target {
                    v_target = v_turn;
                    pedal_ff = 0.0;
                    // Its braking for that only takes what the turn it is making leaves of its grip (a friction
                    // circle on its yaw rate's lateral pull), never less than LINE_BRAKE_MIN_SHARE of its braking:
                    // braked to the full mid-bend, its fronts went past their peak and it ran 3-4 m wider still
                    if cap >= v_target {
                        // (held to the road, at least the pull of the road's bend where it is, which its yaw rate
                        // falls short of while its fronts are past their peak)
                        let need = if v_road < v_line {
                            let kb = into * t.at(&t.kappa, p.s);
                            speed * speed * js::max(0.0, kb / js::max(0.5, 1.0 - kb * into * p.lateral_m)) / js::max(0.5, a)
                        } else {
                            0.0
                        };
                        // (and the turn it must make to stay on the road at all, above, which its braking must leave it)
                        let pull = js::min(1.0, js::max(js::max(need, speed * speed * road_hold_k / js::max(0.5, a)), speed * v.angular_velocity.y.abs() / a));
                        line_brake_cap = js::max(LINE_BRAKE_MIN_SHARE, (1.0 - pull * pull).sqrt());
                    }
                }
            }
        }
        let v_err = if v_target.is_finite() { v_target - speed } else { 100.0 };
        let pedal_p = AP_PEDAL_P * v_err;
        let sum = self.pedal_i + pedal_p;
        if !(sum.abs() >= 1.0 && v_err.signum() == sum.signum()) {
            self.pedal_i = js::clamp(self.pedal_i + v_err * 0.01 * (dt * 120.0), -1.0, 1.0);
        }
        if line_brake_cap < 1.0 {
            self.pedal_i = js::max(self.pedal_i, -line_brake_cap);
        }
        let pedal = js::clamp(self.pedal_i + pedal_p + pedal_ff, -line_brake_cap, 1.0);
        // The rear stepping out: ease both pedals so the rears grip again
        let rear_cut = js::clamp(1.0 - AP_REAR_GUARD_GAIN * (rear_slip - AP_REAR_GUARD), 0.15, 1.0);
        let squeeze = 2.5 + 0.8 * alien;
        let throttle = js::min(js::max(0.0, pedal), self.throttle + squeeze * dt) * rear_cut;
        self.throttle = throttle;
        let mut brake = js::max(0.0, -pedal) * if fronts_saturated { 0.5 } else { 1.0 } * rear_cut;

        // ---- Its own aids: traction control on the driven wheels' spin, ABS per wheel on its lock
        let [dl, dr] = v.driven_wheels;
        let spin = if speed > 3.0 { js::max(w[dl].slip_ratio, w[dr].slip_ratio) } else { 0.0 };
        // On a wet plan the driven tyres peak at less slip than that, and what they hold sideways goes with it: past their
        // peak, together
        let spinning = if plan.limits.wet.is_some() { speed > 3.0 && js::max(w[dl].slip_of_peak, w[dr].slip_of_peak) > 1.0 } else { spin > TC_SPIN };
        self.tc = if spinning { js::max(0.2, self.tc - 12.0 * dt) } else { js::min(1.0, self.tc + 4.0 * dt) };
        let abs = ai_abs(&mut self.abs, w, speed, v.model, dt);
        if !brake.is_finite() {
            brake = 0.0;
        }
        VehicleInputs {
            throttle: throttle * self.tc,
            brake,
            brake_wheel_scale: Some(abs),
            steer: if self.steer.is_finite() { self.steer } else { 0.0 },
            ..VehicleInputs::default()
        }
    }
}

impl AiDriverState {
    /// Each wheel's brake share its ABS lets through this step while its control holds its pedals as they were
    /// ([`Self::abs_when_held`]); `None` when it doesn't.
    pub fn held_abs(&mut self, v: &VehiclePhysics, dt: f64) -> Option<[f64; 4]> {
        self.abs_when_held.then(|| ai_abs(&mut self.abs, &v.wheels, v.speed_ms(), v.model, dt))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_is_held_to_its_ranges() {
        let c = AiDriverConfig { skill: 2.0, aggression: -1.0, line_offset_m: f64::NAN, look_s: 0.22, ers_intent: None }.clamped();
        assert_eq!((c.skill, c.aggression, c.line_offset_m), (1.05, 0.0, 0.0));
    }

    fn tight_bend() -> AiTrack {
        use crate::spline::CenterlineSample;

        let radius = 60.0;
        let samples: Vec<_> = (0..180)
            .map(|i| {
                let a = std::f64::consts::TAU * f64::from(i) / 180.0;
                let (x, z) = (radius * det64::sin(a), radius * det64::cos(a));
                CenterlineSample { x, y: 0.0, z, width: 12.0, bank_rad: 0.0, kerb_l: true, kerb_r: true }
            })
            .collect();
        AiTrack::from_centerline(&samples, std::f64::consts::TAU * radius).unwrap()
    }

    #[test]
    fn the_projected_miss_fades_at_the_edge_and_through_the_tracking_allowance() {
        let miss = |away, outward, clearance| projected_line_miss(away, outward, clearance, 0.8);
        let full = miss(6.0, 2.0, 1.0);
        assert_eq!(full, 3.0);
        assert_eq!(miss(6.0, 2.0, 0.4), 0.5 * full);
        assert_eq!(miss(6.0, 2.0, 0.0), 0.0);
        assert_eq!(miss(6.0, 2.0, -0.1), 0.0);
        assert_eq!(miss(6.0, -1.0, 1.0), 0.0);
        assert_eq!(miss(-1.0, 2.0, 1.0), 0.0);
        let onset = (2.0 * TRACK_REJOIN_MS2 * ROAD_WIDE_M).sqrt();
        assert_eq!(miss(onset - 1e-6, 2.0, 1.0), 0.0);
        assert!(miss(onset + 1e-6, 2.0, 1.0) < 1e-5);
    }

    #[test]
    fn an_opposite_bend_does_not_release_the_brake_while_drifting_toward_the_edge() {
        use crate::SimWorld;
        use crate::planner::{CarLimits, GgvTable};
        use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;

        let t = tight_bend();
        let limits = CarLimits::new(GgvTable::for_model("amg-gt3").unwrap(), 1.0);
        let mut plan = DrivePlan::new(&t, &vec![0.0; t.n], limits);
        // Isolate the line guard from planned braking. The preview includes a tighter right
        // after the left, with the car still wide to the right of the left-hand bend.
        plan.v_open.fill(50.0);
        plan.v_expected.fill(50.0);
        plan.kappa[..6].fill(-0.02);
        plan.kappa[6..].fill(0.03);
        let mut driver = AiDriverState::new(Arc::new(plan), AiDriverConfig::default());
        driver.slows_for_its_line = true;
        driver.own_traffic = false;
        let cars = [CarProjection { s: 0.0, lateral_m: 4.0, speed_ms: 35.0, ..CarProjection::default() }];
        let (x, y, z) = t.world_pos(0.0, 4.0);
        let mut world = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
        world.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, y, z, t.heading_rad(0.0), 35.0).unwrap();
        let v = &mut world.cars_mut()[0].vehicle;
        for wheel in &mut v.wheels {
            wheel.peak_slip_angle_rad = 0.12;
        }
        let forward = v.velocity;
        let mut pedals = |drift: f64| {
            v.velocity.x = forward.x + drift * t.rx[0];
            v.velocity.z = forward.z + drift * t.rz[0];
            driver.clone().compute_ai_input(&t, v, 0, &cars, f64::INFINITY, 0.002)
        };
        let out = pedals(4.0);
        assert!(out.brake > 0.0 && out.throttle == 0.0);
        // Once the car is moving back in, the next bend can take over the preview.
        let back = pedals(-4.0);
        assert!(back.brake == 0.0 && back.throttle > 0.0);
    }

    #[test]
    fn near_edge_outward_drift_tightens_recovery_steer_on_v4() {
        use crate::SimWorld;
        use crate::planner::{CarLimits, GgvTable};
        use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;

        let mut t = tight_bend();
        t.kerb_l.fill(0);
        t.kerb_r.fill(0);
        let limits = CarLimits::new(GgvTable::for_model("amg-gt3").unwrap(), 1.0);
        let mut plan = DrivePlan::new(&t, &vec![-4.4; t.n], limits);
        plan.v_open.fill(50.0);
        plan.v_expected.fill(50.0);
        let mut v4_driver = AiDriverState::new(Arc::new(plan), AiDriverConfig::default());
        v4_driver.slows_for_its_line = true;
        v4_driver.own_traffic = false;
        let mut v3_driver = v4_driver.clone();
        v3_driver.slows_for_its_line = false;

        // 0.5 m outside a line near the left edge (half-width 6.0 m, usable edge -4.9 m),
        // drifting left at 4 m/s: less than ROAD_WIDE_M off-line, so only the near-edge guard acts.
        let lat = -4.9;
        let cars = [CarProjection { s: 0.0, lateral_m: lat, speed_ms: 45.0, ..CarProjection::default() }];
        let (x, y, z) = t.world_pos(0.0, lat);
        let mut world = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
        world.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, y, z, t.heading_rad(0.0), 45.0).unwrap();
        let v = &mut world.cars_mut()[0].vehicle;
        for wheel in &mut v.wheels {
            wheel.peak_slip_angle_rad = 0.12;
        }
        v.velocity.x -= 4.0 * t.rx[0];
        v.velocity.z -= 4.0 * t.rz[0];
        let v4_out = v4_driver.clone().compute_ai_input(&t, v, 0, &cars, f64::INFINITY, 0.002);
        let v3_out = v3_driver.compute_ai_input(&t, v, 0, &cars, f64::INFINITY, 0.002);
        // Positive steer turns right, away from the left edge.
        assert!(v4_out.steer > v3_out.steer, "v4 steer {} should exceed v3 {}", v4_out.steer, v3_out.steer);
        // Blocked by a car on the inside: never steer across it.
        let blocked = [cars[0], CarProjection { s: 4.0, lateral_m: -4.2, speed_ms: 45.0, ..CarProjection::default() }];
        let blocked_out = v4_driver.compute_ai_input(&t, v, 0, &blocked, f64::INFINITY, 0.002);
        assert_eq!(blocked_out.steer, v3_out.steer);
    }

    #[test]
    fn a_car_draws_alongside_with_its_gap_already_kept() {
        use crate::planner::{CarLimits, GgvTable};

        let t = tight_bend();
        let on = |line: &dyn Fn(f64) -> f64| {
            let offsets: Vec<f64> = (0..t.n).map(|i| line(i as f64 * t.ds)).collect();
            let plan = DrivePlan::new(&t, &offsets, CarLimits::new(GgvTable::for_model("amg-gt3").unwrap(), 1.0));
            AiDriverState::new(Arc::new(plan), AiDriverConfig::default())
        };
        let driver = on(&|_| 0.0);
        let car = |s: f64, lateral_m: f64, speed_ms: f64| CarProjection { s, lateral_m, speed_ms, ..CarProjection::default() };
        let fence = |cars: &[CarProjection]| driver.page_fence(&t, 0, cars);
        let near = |got: (f64, f64), want: (f64, f64)| {
            let same = |a: f64, b: f64| a == b || (a - b).abs() < 1e-6;
            assert!(same(got.0, want.0) && same(got.1, want.1), "{got:?}, not {want:?}");
        };
        let free = (f64::NEG_INFINITY, f64::INFINITY);
        // 15 m behind a slower car on another path, 14 m/s quicker: its side is fenced off before the two overlap, and the
        // slower one keeps off the quicker one's side too
        near(fence(&[car(20.0, 2.0, 60.0), car(35.0, -1.0, 46.0)]), (-1.0 + SIDE_GAP_M, f64::INFINITY));
        near(fence(&[car(35.0, -1.0, 46.0), car(20.0, 2.0, 60.0)]), (f64::NEG_INFINITY, 2.0 - SIDE_GAP_M));
        // At the same speed, or further off than it closes in the time, or right behind it: none
        near(fence(&[car(20.0, 2.0, 46.0), car(35.0, -1.0, 46.0)]), free);
        near(fence(&[car(20.0, 2.0, 60.0), car(40.0, -1.0, 46.0)]), free);
        near(fence(&[car(20.0, 0.0, 60.0), car(35.0, -1.0, 46.0)]), free);
        // Overlapping; the other moving over toward it, or away
        near(fence(&[car(20.0, 0.5, 46.0), car(24.0, -1.0, 46.0)]), (-1.0 + SIDE_GAP_M, f64::INFINITY));
        let over = |across_ms: f64| [car(20.0, 2.0, 46.0), CarProjection { across_ms, ..car(24.0, -1.0, 46.0) }];
        near(fence(&over(4.0)), (-1.0 + 4.0 * PAGE_DRIFT_S + SIDE_GAP_M, f64::INFINITY));
        near(fence(&over(-4.0)), (-1.0 + SIDE_GAP_M, f64::INFINITY));
        near(fence(&over(40.0)), (2.0 + SIDE_GAP_M, f64::INFINITY));

        // A line crossing the road, 0.1 m to the right each metre: a car 2 m to its right 4 m further on is 2.4 m further
        // right across the road, and moving over only as the line does
        let crossing = on(&|s| if s < 60.0 { 0.1 * s - 3.0 } else { 3.0 });
        let other = CarProjection { across_ms: 4.0, ..car(24.0, 1.4, 40.0) };
        let got = crossing.page_fence(&t, 0, &[car(20.0, -1.0, 40.0), other]);
        assert!(got.0 == f64::NEG_INFINITY && (got.1 - (2.0 - SIDE_GAP_M)).abs() < 0.05, "{got:?}");
    }

    #[test]
    fn a_v4_driver_lets_the_last_bends_steering_go_when_the_road_turns_the_other_way() {
        use crate::SimWorld;
        use crate::planner::{CarLimits, GgvTable};
        use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;

        let t = tight_bend();
        let limits = CarLimits::new(GgvTable::for_model("amg-gt3").unwrap(), 1.0);
        let plan = DrivePlan::new(&t, &vec![0.0; t.n], limits);
        let driver = AiDriverState::new(Arc::new(plan), AiDriverConfig::default());
        let cars = [CarProjection { s: 0.0, lateral_m: 0.0, speed_ms: 20.0, ..CarProjection::default() }];
        let (x, y, z) = t.world_pos(0.0, 0.0);
        let mut world = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
        world.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, y, z, t.heading_rad(0.0), 20.0).unwrap();
        // On its line, turning left faster than the road asks
        let v = &mut world.cars_mut()[0].vehicle;
        v.angular_velocity.y = 0.6;
        let moved = |v4: bool, wound: f64| {
            let mut d = driver.clone();
            d.slows_for_its_line = v4;
            d.yaw_i = wound;
            d.compute_ai_input(&t, v, 0, &cars, f64::INFINITY, 0.002);
            d.yaw_i - wound
        };
        let (against, with) = (moved(true, 0.02), moved(true, -0.02));
        assert!(with < 0.0, "{with}");
        assert!((against / with - YAW_I_LET_GO).abs() < 1e-9, "{against} {with}");
        // V3 keeps the one rate
        assert!((moved(false, 0.02) / moved(false, -0.02) - 1.0).abs() < 1e-9);
    }

    #[test]
    fn a_v4_driver_takes_the_lock_of_a_catch_off_as_the_rear_grips_again() {
        use crate::SimWorld;
        use crate::planner::{CarLimits, GgvTable};
        use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;

        let t = tight_bend();
        let limits = CarLimits::new(GgvTable::for_model("amg-gt3").unwrap(), 1.0);
        let plan = Arc::new(DrivePlan::new(&t, &vec![0.0; t.n], limits));
        let cars = [CarProjection { s: 0.0, lateral_m: 0.0, speed_ms: 20.0, ..CarProjection::default() }];
        let (x, y, z) = t.world_pos(0.0, 0.0);
        // How far one step turns a wheel held `steer` over, the rear gripping and the car turning at `yaw` (+ left)
        let moved = |model: PhysicsModel, steer: f64, yaw: f64| {
            let mut world = SimWorld::on_flat_ground().with_physics_model(model);
            world.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, y, z, t.heading_rad(0.0), 20.0).unwrap();
            let v = &mut world.cars_mut()[0].vehicle;
            v.angular_velocity.y = yaw;
            let mut d = AiDriverState::new(plan.clone(), AiDriverConfig::default());
            d.steer = steer;
            d.compute_ai_input(&t, v, 0, &cars, f64::INFINITY, 0.002);
            (d.steer - steer) / 0.002
        };
        // Left lock still on, the car thrown left at 1.5 rad/s: off as quickly as a catch went on
        let quick = STEER_RATE + STEER_CATCH_RATE;
        assert!((moved(PhysicsModel::V4, -0.5, 1.5) - quick).abs() < 1e-9);
        assert!((moved(PhysicsModel::V3, -0.5, 1.5) - STEER_RATE).abs() < 1e-9);
        // Turning as it asks, or winding lock on, its hands are as they were
        let asked = 20.0 * t.kappa[0];
        assert!((moved(PhysicsModel::V4, 0.9, -asked) + STEER_RATE).abs() < 1e-9);
        assert!((moved(PhysicsModel::V4, 0.0, 1.5) - STEER_RATE).abs() < 1e-9);
    }

    #[test]
    fn v4_ai_abs_schedules_pi_gain_with_speed_and_pad_friction_while_v3_stays_unchanged() {
        use crate::SimWorld;
        use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;

        let mut world = SimWorld::on_flat_ground().with_physics_model(PhysicsModel::V4);
        world.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 20.0).unwrap();
        let mut wheels = world.cars()[0].vehicle.wheels.clone();
        for w in &mut wheels {
            w.peak_brake_slip_ratio = 0.1;
            w.slip_ratio = -0.12; // 1.2x peak -> positive lock error
            w.combined_slip = 1.2;
            w.slip_of_peak = 1.2;
            w.brake_disc.mu_factor = 1.0;
        }
        // Lower speed reduces V4 PI step so loop gain stays bounded as 1/v grows.
        let mut s_hi = [1.0; 4];
        let mut s_lo = [1.0; 4];
        let out_hi = ai_abs(&mut s_hi, &wheels, 40.0, PhysicsModel::V4, 0.002);
        let out_lo = ai_abs(&mut s_lo, &wheels, 12.5, PhysicsModel::V4, 0.002);
        assert!(out_lo[0] > out_hi[0] && s_lo[0] > s_hi[0]);

        // Higher pad friction reduces V4 PI step inversely with mu_factor.
        let mut wheels_cold = wheels.clone();
        for w in &mut wheels_cold {
            w.brake_disc.mu_factor = 0.8;
        }
        let mut s_hot = [1.0; 4];
        let mut s_cold = [1.0; 4];
        let out_hot = ai_abs(&mut s_hot, &wheels, 20.0, PhysicsModel::V4, 0.002);
        let out_cold = ai_abs(&mut s_cold, &wheels_cold, 20.0, PhysicsModel::V4, 0.002);
        assert!(out_hot[0] > out_cold[0] && s_hot[0] > s_cold[0]);

        // V3 bang-bang ignores speed (> 3 m/s) and pad mu_factor completely.
        let mut v3_a = [1.0; 4];
        let mut v3_b = [1.0; 4];
        assert_eq!(
            ai_abs(&mut v3_a, &wheels, 40.0, PhysicsModel::V3, 0.002),
            ai_abs(&mut v3_b, &wheels_cold, 12.5, PhysicsModel::V3, 0.002)
        );
    }

    #[test]
    fn the_field_plans_passing_lanes_only_for_its_own_v4_drivers_on_a_multi_car_grid() {
        use crate::{MAX_GRID_CARS, SimWorld};
        use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;

        for model in [PhysicsModel::V3, PhysicsModel::V4] {
            let mut world = SimWorld::on_flat_ground().with_physics_model(model);
            world.load_ai_track(tight_bend());
            let step = |w: &mut SimWorld| {
                w.step_500hz(&[VehicleInputs::default(); MAX_GRID_CARS]);
                let d = w.cars()[0].driver.as_ref().unwrap();
                (d.own_traffic, d.plans_passing_lanes)
            };
            world.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 60.0, std::f64::consts::FRAC_PI_2, 0.0).unwrap();
            world.enable_ai_driver_on_line(0, 0, "{}").unwrap();
            assert_eq!(step(&mut world), (true, false));
            world.spawn_car(1, VEHICLE_CODE_AMG_GT3, 60.0, 0.0, 0.0, std::f64::consts::PI, 0.0).unwrap();
            let own = (true, model == PhysicsModel::V4);
            assert_eq!(step(&mut world), own);
            world.set_page_racecraft(0, true).unwrap();
            assert_eq!(step(&mut world), (false, false));
            world.set_page_racecraft(0, false).unwrap();
            assert_eq!(step(&mut world), own);
            world.retire_car(1).unwrap();
            assert_eq!(step(&mut world), own);
        }
    }

    #[test]
    fn a_pass_across_the_leader_in_a_bend_keeps_a_following_gap() {
        use crate::planner::{CarLimits, GgvTable};

        let mut t = tight_bend();
        let limits = CarLimits::new(GgvTable::for_model("amg-gt3").unwrap(), 1.0);
        let plan = Arc::new(DrivePlan::new(&t, &vec![0.0; t.n], limits));
        let mut driver = AiDriverState::new(plan, AiDriverConfig::default());
        driver.follows_into_its_lane = true;
        driver.gives_up_closed_passes = true;
        driver.plans_passing_lanes = true;
        let s = t.length_m - 1.0;
        for side in [-1.0, 1.0] {
            driver.pass_side = side;
            driver.lane = 0.0;
            let cars = [
                CarProjection { s, lateral_m: -side * 3.5, speed_ms: 35.0, ..CarProjection::default() },
                CarProjection { s: t.wrap(s + 9.0), lateral_m: 0.0, speed_ms: 32.0, ..CarProjection::default() },
            ];
            assert!(driver.traffic(&t, 0, &cars, 35.0, 0.002).cap_ms < 32.0);
            assert_eq!(driver.pass_side, side);
            // Given enough time to cross, the driver can continue the pass.
            let further = [cars[0], CarProjection { s: t.wrap(s + 30.0), ..cars[1] }];
            assert!(driver.traffic(&t, 0, &further, 35.0, 0.002).cap_ms.is_infinite());
            driver.lane = side;
            assert!(driver.traffic(&t, 0, &cars, 35.0, 0.002).cap_ms.is_infinite());
        }

        // At partial reserve a kerb still contributes its unused share on that side only.
        t.width.fill(21.4);
        t.kerb_l.fill(0);
        let reserve = driver.lane_reserve(&t, s);
        assert!(reserve > 0.0 && reserve < 1.0);
        let (lo, hi) = driver.passing_range(&t, s);
        assert!((hi + lo - KERB_ALLOW_M * (1.0 - reserve)).abs() < 1e-12);
    }

    #[test]
    fn a_passing_lane_keeps_room_for_tracking_on_a_tight_bend() {
        use crate::planner::{CarLimits, GgvTable};

        let t = tight_bend();
        let limits = CarLimits::new(GgvTable::for_model("amg-gt3").unwrap(), 1.0);
        let plan = Arc::new(DrivePlan::new(&t, &vec![0.0; t.n], limits));
        let mut driver = AiDriverState::new(plan, AiDriverConfig::default());
        let s = t.length_m - 1.0;
        let old_cap = driver.lane_speed_cap(&t, s, 1.0, 30.0, 1.0);
        assert_eq!(driver.lane_at(&t, s, 1.0), 6.0 - EDGE_MARGIN_M + KERB_ALLOW_M);
        driver.slows_for_its_line = true;
        assert_eq!(driver.lane_speed_cap(&t, s, 1.0, 30.0, 1.0), old_cap);
        driver.plans_passing_lanes = true;
        assert_eq!(driver.lane_at(&t, s, 0.0), 0.0);
        for side in [-1.0, 1.0] {
            let offset = side * driver.lane_at(&t, s, side);
            assert!((SIDE_GAP_M..=6.0 - 2.0 * EDGE_MARGIN_M).contains(&offset));
            let beside = side * SIDE_GAP_M;
            let lane = driver.lane_of(&t, s, beside);
            assert!((driver.lane_at(&t, s, lane) - beside).abs() < 1e-12);
            let (left, right) = driver.room_beside(&t, s, 30.0, 0.0);
            assert!((left - (offset - SIDE_GAP_M)).abs() < 1e-12);
            assert!((right - left).abs() < 1e-12);
        }
        assert!(driver.lane_speed_cap(&t, s, 1.0, 30.0, 1.0) < old_cap);
        assert!(driver.lane_speed_cap(&t, s, 0.0, 30.0, 1.0).is_infinite());

        // The driver is on the wide side of an off-centre line and wants to pass on the narrow
        // side. Its first step across must still respect its lateral speed on the wide side.
        driver.cfg.line_offset_m = -2.5;
        driver.lane = 0.2;
        driver.pass_side = -1.0;
        driver.gives_up_closed_passes = true;
        let start = driver.lane_at(&t, s, driver.lane);
        let cars = [
            CarProjection { s, lateral_m: start, speed_ms: 30.0, ..CarProjection::default() },
            CarProjection { s: t.wrap(s + 15.0), lateral_m: 0.0, speed_ms: 29.0, ..CarProjection::default() },
        ];
        let dt = 0.002;
        driver.traffic(&t, 0, &cars, 30.0, dt);
        let moved = start - driver.lane_at(&t, s, driver.lane);
        assert!(moved > 0.0 && moved <= (1.2 + 1.5 * driver.cfg.aggression) * dt + 1e-12);
    }
}
