//! The field's own calls (the page's V4 field ABI of 16 Dec 2026): class lines on the AI track, the autonomous drivers
//! built on them, a car moved or withdrawn from the race, and the field readout ([`FieldFrame`]) written into the
//! shared-buffer image with the poses.
//!
//! Everything a call sets that the physics reads (a line, the plan's grip, a withdrawal) goes into the world's digest
//! once set; a world that never used these calls digests as it did before them.

use std::sync::Arc;

use lc_sim::abi::{self, CarStatusEntry, FIELD_INCIDENTS, FieldFrame, IncidentEntry, car_status_flag};
use lc_sim::serde_json::{Map, Value};
use sha2::Sha256;

use lc_sim::vehicle::{Vec3, VehicleInputs};

use super::pit::PitCarState;
use super::{CarSlot, FIXED_DT, INCIDENT_RING, MAX_GRID_CARS, PitState, SimWorld, WorldError, grid_place};
use crate::beside::BesideSpeeds;
use crate::driver::{AiDriverConfig, AiDriverState};
use crate::energy_rules::ErsIntent;
use crate::ggv_tables::ggv_table;
use crate::ggv_tables_v4::ggv_table_v4;
use crate::lock_line::line_within;
use crate::planner::{CarLimits, DrivePlan, GgvTable, PlanWork};
use crate::session::{known, object};
use crate::spline::AiTrack;
use crate::v4_calibration::ai_plan_share;
use crate::wet_plan::WetKey;

/// Line ids: 0 is the AI track's centre (built in), `1..AI_LINES` the page's class lines.
pub const AI_LINES: usize = 16;
/// The share of a car's measured limits its plan is built on when the page gives none (`carLimitsFor`'s default and
/// the TS field's `PLAN_GRIP`).
pub const DEFAULT_PLAN_GRIP: f64 = 0.97;
/// A line's offset across the road is held to this (m).
const MAX_LINE_OFFSET_M: f64 = 50.0;
/// The plan's grip share is held to this range.
const PLAN_GRIP_RANGE: (f64, f64) = (0.5, 1.2);
/// A car that moved less than this along the lap ...
const STUCK_M: f64 = 1.0;
/// ... over this many fixed steps (5 s) is reported stuck.
const STUCK_WINDOW_STEPS: u64 = 2500;

/// A driven car slower than this along its nose with its driver racing (m/s) ...
const STALL_MS: f64 = 2.0;
/// ... and on the throttle past this (its traction control's least share of the pedal is 0.2) ...
const STALL_THROTTLE: f64 = 0.1;
/// ... for this long (s) is stalled: `recoverStuckCars`' speed and time, which count a car waiting behind others too.
const STALL_S: f64 = 3.0;
/// Under this (m/s) a car coasting on an empty tank has stopped: before a field that takes a car under [`STALL_MS`] for
/// stuck (the page's, over 12 s later) would put it back on the road.
const DRY_STOPPED_MS: f64 = 1.0;
/// A car stalled this long (s) on its way through the pit lane is put back on the lane's line: longer than the slowest
/// pull-away and the crawl to the box marks.
const LANE_STALL_S: f64 = 8.0;
/// The marshals leave this much between the car they put back and one standing beside it (m).
const MARSHAL_GAP_M: f64 = 0.6;
/// A measured lap is given up when the car had to be put back this many times.
const MEASURE_PUT_BACKS: u32 = 3;

/// A driven car held by the page ([`SimWorld::set_car_hold`]).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum HoldMode {
    /// Driving.
    #[default]
    Free,
    /// On the grid: on the brakes, first gear in, the clutch out and the revs up in the launch window.
    Grid,
    /// Parked: on the brakes, in neutral, idling.
    Parked,
}

/// A driver of the field looks at the water its car is on once in this many steps (50 ms; [`SimWorld::look_at_water`]):
/// a field of 20 has all looked in a second.
const WATER_LOOK_STEPS: u64 = 25;
/// A wet plan is made this many readings of the car's limits a step ([`PlanWork::go_on`]), some 0.05 ms on a laptop: a
/// 4 km circuit's in half a second, Le Mans's in a second and a half. Its driver keeps the plan it has till then.
const PLAN_READINGS: usize = 1000;
/// ... but on more water than this level's, a driver still on its dry plan has its wet one made at once: a car put on a
/// wet road (a race's grid) must not set off on it. Rain that starts is felt long before.
const PUT_ON_WATER_LEVEL: u8 = 3;
/// The wet plans kept, about 0.15 MB each on a 6 km circuit: a grid of several classes on changing water.
const WET_PLANS: usize = 48;
/// A line bias eases towards the page's at this rate (m/s across). This model's own.
const BIAS_RATE_MS: f64 = 2.0;
/// The page's line bias is held to this (m).
const MAX_BIAS_M: f64 = 6.0;
/// The page's cap is held to this (m/s): above it is no cap.
const MAX_CAP_MS: f64 = 150.0;

/// What the field calls set on one car; kept with its slot, so a spawn starts it over.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FieldCar {
    /// The line its driver was built on and the plan's grip share ([`SimWorld::enable_ai_driver_on_line`]).
    pub line: Option<(u8, f64)>,
    /// The limits that plan is on where they are the car's own and not a model's ([`SimWorld::car_limits_json`]).
    pub limits: Option<&'static GgvTable>,
    /// The car's own lock (rad) while its driver has it on a wider one ([`CarSlot::lend_lock`]).
    pub own_lock_rad: Option<f64>,
    /// Withdrawn from the race ([`SimWorld::retire_car`]): parked where it stood, out of contact, no longer stepped.
    pub withdrawn: bool,
    /// Its hold, and the step it is let go at.
    pub hold: HoldMode,
    pub release_at: Option<u64>,
    /// The page's cap on the driver's target speed (m/s; ∞ none, 0 stop) and its line bias (m, + right), as latched
    /// ([`SimWorld::apply_field_command`]); the bias the driver drives with, eased towards it.
    pub cap_ms: f64,
    pub bias_m: f64,
    pub bias_now_m: f64,
    /// The page drives its racecraft ([`SimWorld::apply_field_command`] has reached it): the page's cap and bias
    /// are its whole traffic logic, as a TS field car's, so the driver's own passing and following stand down and the
    /// bias is taken as sent (the page eases it).
    pub page_driven: bool,
    /// Driven as one of the field's though it may be at grid place 0 ([`SimWorld::set_field_car`]).
    pub as_field: bool,
}

impl Default for FieldCar {
    fn default() -> Self {
        Self { line: None, limits: None, own_lock_rad: None, withdrawn: false, hold: HoldMode::Free, release_at: None, cap_ms: f64::INFINITY, bias_m: 0.0, bias_now_m: 0.0, page_driven: false, as_field: false }
    }
}

impl FieldCar {
    /// The inputs a hold puts on the car in place of its driver's; `None` driving.
    #[must_use]
    pub fn hold_inputs(&self, v: &lc_sim::vehicle::VehiclePhysics) -> Option<VehicleInputs> {
        match self.hold {
            HoldMode::Free => None,
            HoldMode::Grid => {
                // The revs held a little under the launch rpm (or 60 % of the redline), the clutch out
                let limiter = v.config.gearbox.gears.redline_rpm;
                let target = v.config.clutch.launch_rpm.unwrap_or(0.6 * limiter);
                let throttle = crate::js::clamp((target - v.rpm()) / 1500.0, 0.0, 1.0);
                Some(VehicleInputs {
                    throttle,
                    brake: 1.0,
                    clutch: Some(1.0),
                    select_gear: (v.gear != 1).then_some(1),
                    ..VehicleInputs::default()
                })
            }
            HoldMode::Parked => Some(VehicleInputs { brake: 1.0, neutral: Some(v.gear != 0), ..VehicleInputs::default() }),
        }
    }
}

/// The page's targets for the AI-driven cars as one step batch latches them ([`SimWorld::apply_field_command`]).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FieldTargets {
    /// m/s: NaN no cap, ≤ 0 stop.
    pub cap_ms: [f32; MAX_GRID_CARS],
    /// m, + right: NaN none.
    pub line_bias_m: [f32; MAX_GRID_CARS],
}

/// The page's cap, made safe: NaN or above [`MAX_CAP_MS`] none, ≤ 0 (or −∞) a stop.
fn sane_cap(x: f32) -> f64 {
    let x = f64::from(x);
    if x.is_nan() || x > MAX_CAP_MS {
        f64::INFINITY
    } else if x <= 0.0 {
        0.0
    } else {
        x
    }
}

/// The page's bias, made safe: NaN none, held to ±[`MAX_BIAS_M`].
fn sane_bias(x: f32) -> f64 {
    let x = f64::from(x);
    if x.is_nan() { 0.0 } else { crate::js::clamp(x, -MAX_BIAS_M, MAX_BIAS_M) }
}

/// The readout's watch on a car's progress (not physics: outside the digest).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct FieldWatch {
    from_s: f64,
    from_step: u64,
    started: bool,
    stuck: bool,
}

/// A plan on one of the page's lines, and on V4 its speeds beside it.
#[derive(Clone, Debug)]
struct LinePlan {
    /// `(line, model id, grip bits, full-lock curvature bits)`.
    key: (u8, String, u64, u64),
    plan: Arc<DrivePlan>,
    beside: Option<Arc<BesideSpeeds>>,
}

/// The page's lines on the current AI track and the plans built on them, shared by every car that drives one.
#[derive(Clone, Debug, Default)]
pub(super) struct FieldLines {
    lines: [Option<Arc<[f64]>>; AI_LINES],
    plans: Vec<LinePlan>,
    /// `(the plan it is made from, water, compound and wear)` → the wet plan ([`crate::wet_plan`]), newest last, at most
    /// [`WET_PLANS`]: a field meets the same water lap after lap.
    wet_plans: Vec<(Arc<DrivePlan>, WetKey, Arc<DrivePlan>)>,
    /// The next of them, being made: one at a time, and driven only from [`Self::wet_plans`], whole.
    making: Option<(WetKey, PlanWork)>,
}

impl FieldLines {
    /// Line `id`'s offset (m, + right) at lap distance `s`: the middle of the road for line 0 and one not loaded.
    pub(super) fn at(&self, id: u8, track: &AiTrack, s: f64) -> f64 {
        self.lines.get(usize::from(id)).and_then(Option::as_ref).map_or(0.0, |line| crate::spline::sample_grid(line, s, track.ds))
    }

    /// The wet plan made for `key` of `given`; failing that, the one made for the same tyres whose water is the nearest to
    /// it, if that is nearer than `now`'s (none: the dry plan, no water).
    fn wet_plan(&self, given: &Arc<DrivePlan>, key: WetKey, now: Option<WetKey>) -> Option<(WetKey, Arc<DrivePlan>)> {
        let made = self.wet_plans.iter().filter(|p| Arc::ptr_eq(&p.0, given));
        let near = made.filter_map(|p| Some((p.1.levels_from(key)?, p))).min_by_key(|(d, _)| *d)?;
        let now = now.map_or(Some(key.level), |k| k.levels_from(key));
        (near.0 == 0 || now.is_none_or(|d| near.0 < d)).then(|| (near.1.1, Arc::clone(&near.1.2)))
    }

    fn keep_wet_plan(&mut self, given: Arc<DrivePlan>, key: WetKey, plan: DrivePlan) {
        if self.wet_plans.len() >= WET_PLANS {
            self.wet_plans.remove(0);
        }
        self.wet_plans.push((given, key, Arc::new(plan)));
    }
}

/// A line given as `[s0, n0, s1, n1, …]` (s along the lap, ascending in `0..length`; n across, + right) read onto the
/// AI track's grid, linearly between the points and round the lap past the last.
#[allow(clippy::cast_precision_loss)]
fn resample_line(track: &AiTrack, s_n: &[f64]) -> Result<Vec<f64>, String> {
    if s_n.len() < 4 || s_n.len() % 2 != 0 {
        return Err(format!("line: {} numbers, want [s, n] pairs, at least two", s_n.len()));
    }
    let m = s_n.len() / 2;
    let len = track.length_m;
    let s = |k: usize| s_n[2 * k];
    let n = |k: usize| s_n[2 * k + 1];
    for k in 0..m {
        if !(s(k).is_finite() && (0.0..len).contains(&s(k))) {
            return Err(format!("line: point {k}: s {} is not in 0..{len}", s(k)));
        }
        if !(n(k).is_finite() && n(k).abs() <= MAX_LINE_OFFSET_M) {
            return Err(format!("line: point {k}: n {} is not within ±{MAX_LINE_OFFSET_M} m", n(k)));
        }
        if k > 0 && s(k) <= s(k - 1) {
            return Err(format!("line: point {k}: s {} does not follow {}", s(k), s(k - 1)));
        }
    }
    let mut out = Vec::with_capacity(track.n);
    let mut k = 0;
    for i in 0..track.n {
        let x = i as f64 * track.ds;
        while k + 1 < m && s(k + 1) <= x {
            k += 1;
        }
        let (s0, n0, s1, n1) = if x < s(0) {
            (s(m - 1) - len, n(m - 1), s(0), n(0))
        } else if k + 1 < m {
            (s(k), n(k), s(k + 1), n(k + 1))
        } else {
            (s(m - 1), n(m - 1), s(0) + len, n(0))
        };
        out.push(n0 + (n1 - n0) * ((x - s0) / (s1 - s0)));
    }
    Ok(out)
}

/// A number field, if given: finite, else an error.
fn optional(o: &Map<String, Value>, what: &str, key: &str) -> Result<Option<f64>, String> {
    match o.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v.as_f64().filter(|x| x.is_finite()).map(Some).ok_or_else(|| format!("{what}: {key} is not a number")),
    }
}

/// `{skill?, aggression?, lineOffsetM?, lookS?, ersIntent?}` over `cfg`.
fn driver_config(o: &Map<String, Value>, what: &str, mut cfg: AiDriverConfig) -> Result<AiDriverConfig, String> {
    if let Some(x) = optional(o, what, "skill")? {
        cfg.skill = x;
    }
    if let Some(x) = optional(o, what, "aggression")? {
        cfg.aggression = x;
    }
    if let Some(x) = optional(o, what, "lineOffsetM")? {
        cfg.line_offset_m = x;
    }
    if let Some(x) = optional(o, what, "lookS")? {
        cfg.look_s = x;
    }
    match o.get("ersIntent") {
        None => {}
        Some(Value::Null) => cfg.ers_intent = None,
        Some(Value::String(s)) if s == "conserve" => cfg.ers_intent = Some(ErsIntent::Conserve),
        Some(Value::String(s)) if s == "balanced" => cfg.ers_intent = Some(ErsIntent::Balanced),
        Some(Value::String(s)) if s == "attack" => cfg.ers_intent = Some(ErsIntent::Attack),
        Some(_) => return Err(format!("{what}: ersIntent is not \"conserve\", \"balanced\" or \"attack\"")),
    }
    Ok(cfg.clamped())
}

impl CarSlot {
    /// The car's front wheels turn to `rad` on full lock from now on, if that is further than they do.
    pub(super) fn lend_lock(&mut self, rad: f64) {
        let own = self.vehicle.max_steer_rad;
        if rad > own {
            self.field.own_lock_rad = Some(own);
            self.vehicle.max_steer_rad = rad;
        }
    }

    /// It has its own lock again: the one it was lent, if it was.
    pub(super) fn take_lock_back(&mut self) -> Option<f64> {
        let own = self.field.own_lock_rad.take()?;
        Some(core::mem::replace(&mut self.vehicle.max_steer_rad, own))
    }

    /// Out of the race where it stands: retired, out of every contact and no longer stepped.
    fn leave_race(&mut self) {
        self.field.withdrawn = true;
        self.retired = true;
        self.contact = false;
        self.track_limits = super::TrackLimitLatch::default();
        if self.pit.in_pit_lane() {
            self.pit_limiter = false;
        }
        self.pit.clear();
        if let Some(c) = self.control.as_mut() {
            c.retire();
        }
    }
}

impl SimWorld {
    pub(super) fn slot_index(&self, car_idx: usize) -> Result<usize, WorldError> {
        let idx = grid_place(car_idx)?;
        self.slots.iter().position(|s| usize::from(s.car_index) == idx).ok_or(WorldError::CarIndex(u32::try_from(car_idx).unwrap_or(u32::MAX)))
    }

    /// Line `line_id` (`1..AI_LINES`) on the loaded AI track: `s_n` interleaves `[s, n]` points (s in m along the lap,
    /// ascending in `0..length`; n in m across, + right), read onto the AI track's grid linearly and round the lap.
    /// Replaces that line for drivers enabled from now on (a driver already on it keeps its plan). The grid's length.
    ///
    /// # Errors
    /// No AI track, line 0 (built in: the centre) or past the last, or points that are not a line; nothing changes.
    pub fn load_ai_line(&mut self, line_id: u32, s_n: &[f64]) -> Result<u32, String> {
        let track = self.ai.as_deref().map(|f| &f.track).ok_or("line: no AI track loaded")?;
        let id = usize::try_from(line_id).ok().filter(|&i| (1..AI_LINES).contains(&i)).ok_or_else(|| format!("line: id {line_id} is not 1..{}", AI_LINES - 1))?;
        let line = resample_line(track, s_n)?;
        let n = u32::try_from(line.len()).map_err(|_| "line: grid too long".to_string())?;
        self.field_lines.lines[id] = Some(Arc::from(line));
        #[allow(clippy::cast_possible_truncation)]
        self.field_lines.plans.retain(|p| usize::from(p.key.0) != id);
        Ok(n)
    }

    /// Drives grid place `car_idx`'s car as one of the field's from now on (`on`), or as its place has it: for a headless
    /// tool that judges the AI with a car alone at place 0, which otherwise keeps the player's physics and lock. One of
    /// the field's steps on the AI's lighter physics unless the world runs every car at 2 kHz, and a driver enabled from
    /// now on is lent the lock its line needs. A page never calls this: its autopilot's car stays the player's.
    ///
    /// # Errors
    /// No car at that place; nothing changes.
    pub fn set_field_car(&mut self, car_idx: usize, on: bool) -> Result<(), WorldError> {
        let k = self.slot_index(car_idx)?;
        let slot = &mut self.slots[k];
        slot.field.as_field = on;
        slot.ai_lite = on || slot.car_index != 0;
        if !on && slot.car_index == 0 {
            slot.take_lock_back();
        }
        Ok(())
    }

    /// Line `line_id` ([`Self::load_ai_line`]; 0 the middle of the road) is where grid place `car_idx`'s car finds the
    /// road's rubber while no driver of the sim's has it (a player's car): the rubber lies along the racing line, the
    /// marbles beside it. Kept for the place, so a car spawned there later has it; a line not loaded yet counts from its
    /// load on, and one forgotten with its AI track is the middle of the road until it is loaded again.
    ///
    /// # Errors
    /// A bad index, or a line past the last; nothing changes.
    pub fn set_road_line(&mut self, car_idx: usize, line_id: u32) -> Result<(), String> {
        let idx = grid_place(car_idx).map_err(|e| e.to_string())?;
        let id = u8::try_from(line_id).ok().filter(|&i| usize::from(i) < AI_LINES).ok_or_else(|| format!("road line: line {line_id} is not 0..{}", AI_LINES - 1))?;
        self.road_line[idx] = id;
        Ok(())
    }

    /// Puts grid place `car_idx`'s car in the hands of an autonomous driver on line `line_id` (0: the AI track's centre),
    /// as [`Self::enable_ai_driver`] does, with its plan built on the car's measured g-g-v table (a V4 car's
    /// [`crate::ggv_tables_v4::ggv_table_v4`], else [`crate::ggv_tables::ggv_table`] of its physics model), its own full
    /// lock and a grip share. `json` is
    /// `{skill?, aggression?, lineOffsetM?, lookS?, gripScale?}` (the driver's held to [`AiDriverConfig::clamped`]; the
    /// grip share 0.5..1.2, [`DEFAULT_PLAN_GRIP`] unless given). Cars of one model on one line with one grip share
    /// drive one plan.
    ///
    /// A V4 car that can't turn on the line drives the quickest path near it that it can ([`line_within`]), and where the
    /// road has no room for one it is lent the lock that takes: an AI's car only, never grid place 0's, which is the
    /// player's whoever drives it (unless a tool made it one of the field's, [`Self::set_field_car`]).
    ///
    /// # Errors
    /// No AI track, no car at that place, a line not loaded, or JSON that is not such a driver; nothing changes.
    pub fn enable_ai_driver_on_line(&mut self, car_idx: usize, line_id: u32, json: &str) -> Result<(), String> {
        const WHAT: &str = "AI driver";
        let k = self.slot_index(car_idx).map_err(|e| e.to_string())?;
        let track = self.ai.as_deref().map(|f| &f.track).ok_or("AI driver: no AI track loaded")?;
        let o = object(json, WHAT)?;
        known(&o, WHAT, &["skill", "aggression", "lineOffsetM", "lookS", "gripScale"])?;
        let cfg = driver_config(&o, WHAT, AiDriverConfig::default())?;
        let grip = optional(&o, WHAT, "gripScale")?.unwrap_or(DEFAULT_PLAN_GRIP);
        if !(PLAN_GRIP_RANGE.0..=PLAN_GRIP_RANGE.1).contains(&grip) {
            return Err(format!("AI driver: gripScale {grip} is not {}..{}", PLAN_GRIP_RANGE.0, PLAN_GRIP_RANGE.1));
        }
        let id = usize::try_from(line_id).ok().filter(|&i| i < AI_LINES).ok_or_else(|| format!("AI driver: line {line_id} is not 0..{}", AI_LINES - 1))?;
        let line: Arc<[f64]> = if id == 0 {
            Arc::from(vec![0.0; track.n])
        } else {
            Arc::clone(self.field_lines.lines[id].as_ref().ok_or_else(|| format!("AI driver: line {line_id} is not loaded"))?)
        };
        let slot = &self.slots[k];
        let model = slot.calibration.physics_model.clone().unwrap_or_else(|| "f12026-car".to_string());
        // A V4 car plans on its V4 table where it has one: V4's car brakes and corners as V4 measures it
        let v4 = slot.vehicle.model == lc_sim::PhysicsModel::V4;
        // … a mod car, which is no model's, on its own where they were measured ([`Self::car_limits_json`])
        let own = if v4 && slot.calibration.physics_model.is_none() { self.own_limits(slot.vehicle_code) } else { None };
        let v4_table = own.map(|l| l.table).or_else(|| if v4 { ggv_table_v4(&model) } else { None });
        // … and on the share of its grip its driver can hold
        let planned = if v4 && own.is_none() { ai_plan_share(&model).map_or(grip, |share| grip * share) } else { grip };
        let limits = CarLimits::new(v4_table.unwrap_or_else(|| ggv_table(&model)), planned).with_lock_of(&slot.vehicle.config).with_full_pull_out(v4);
        let model = match own {
            Some(l) => format!("measured {} (V4)", l.measured),
            None if v4_table.is_some() => format!("{model} (V4)"),
            None => model,
        };
        #[allow(clippy::cast_possible_truncation)]
        let key = (id as u8, model, planned.to_bits(), limits.lock_kappa.to_bits());
        let (plan, beside) = match self.field_lines.plans.iter().find(|p| p.key == key) {
            Some(p) => (Arc::clone(&p.plan), p.beside.clone()),
            None => {
                let path = if v4 { line_within(track, &line, &limits) } else { None };
                let mut limits = limits;
                if let Some(p) = &path {
                    limits.lock_kappa = p.lock_kappa;
                }
                let plan = Arc::new(DrivePlan::new(track, path.as_ref().map_or(&line, |p| &p.line), limits));
                let beside = v4.then(|| Arc::new(BesideSpeeds::new(track, &plan, |s| AiDriverState::road_range(track, s))));
                self.field_lines.plans.push(LinePlan { key: key.clone(), plan: Arc::clone(&plan), beside: beside.clone() });
                (plan, beside)
            }
        };
        let lock_kappa = plan.limits.lock_kappa;
        self.enable_ai_driver(car_idx, plan, cfg).map_err(|e| e.to_string())?;
        let slot = &mut self.slots[k];
        slot.field.line = Some((key.0, grip));
        slot.field.limits = own.map(|l| l.table);
        if let Some(d) = slot.driver.as_mut() {
            d.beside = beside;
        }
        if lock_kappa > limits.lock_kappa && (slot.car_index != 0 || slot.field.as_field) {
            slot.lend_lock(lc_math::det64::atan(lock_kappa * slot.vehicle.config.chassis.wheelbase));
        }
        self.plan_for_water(k, 0.0);
        Ok(())
    }

    /// V4: goes on with the wet plan being made, and one of the field's drivers a [`WATER_LOOK_STEPS`], in turn, looks at
    /// the water its car is on. The work of a step is counted, never timed, so every machine has a plan at the same step.
    #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
    pub(super) fn look_at_water(&mut self) {
        if let (Some((key, work)), Some(ai)) = (self.field_lines.making.as_mut(), self.ai.as_deref())
            && let Some(plan) = work.go_on(&ai.track, PLAN_READINGS)
        {
            let (key, given) = (*key, Arc::clone(&work.line));
            self.field_lines.making = None;
            self.field_lines.keep_wet_plan(given, key, plan);
        }
        let n = self.slots.len() as u64;
        if n == 0 || self.steps % WATER_LOOK_STEPS != 0 {
            return;
        }
        let k = (self.steps / WATER_LOOK_STEPS % n) as usize;
        self.plan_for_water(k, (WATER_LOOK_STEPS * n) as f64 * FIXED_DT);
    }

    /// Whether a wet plan is being made.
    #[must_use]
    pub fn makes_wet_plan(&self) -> bool {
        self.field_lines.making.is_some()
    }

    /// Slot `k`'s AI driver, `dt` after it last looked, plans on what the water its V4 car is on leaves of its limits
    /// ([`crate::wet_plan`]): the line it was given at the speeds that leaves it. Back on a dry road (on slicks) it has
    /// the plan it was given again. Cars of one model on one line, water and tyres drive one plan, made once, one plan
    /// after the other: a driver whose plan is not made yet keeps the one it has, or has the nearest there is, and asks
    /// again at its next look.
    fn plan_for_water(&mut self, k: usize, dt: f64) {
        let Some(track) = self.ai.as_deref().map(|f| &f.track) else { return };
        let slot = &mut self.slots[k];
        let Some(d) = slot.driver.as_mut().filter(|_| slot.vehicle.model == lc_sim::PhysicsModel::V4 && !slot.retired) else { return };
        let on = d.water.look(&slot.vehicle, dt);
        if on == d.water.on {
            return;
        }
        let Some(key) = on else {
            d.water.on = None;
            if let Some(given) = d.water.given.take() {
                d.plan = given;
            }
            return;
        };
        let given = d.water.given.clone().unwrap_or_else(|| Arc::clone(&d.plan));
        let lines = &mut self.field_lines;
        let mut plan = lines.wet_plan(&given, key, d.water.on);
        if plan.as_ref().is_none_or(|p| p.0 != key) {
            let at_once = d.water.given.is_none() && key.level > PUT_ON_WATER_LEVEL;
            if at_once || lines.making.is_none() {
                let most = slot.calibration.physics_model.as_deref().and_then(ai_plan_share).unwrap_or(1.0);
                let mut work = PlanWork::new(&given, key.limits(&slot.vehicle, &given.limits, most));
                if at_once && let Some(whole) = work.go_on(track, usize::MAX) {
                    lines.keep_wet_plan(Arc::clone(&given), key, whole);
                    plan = lines.wet_plan(&given, key, None);
                } else {
                    lines.making = Some((key, work));
                }
            }
        }
        if let Some((key, plan)) = plan {
            (d.water.on, d.water.given, d.plan) = (Some(key), Some(given), plan);
        }
    }

    /// One flying lap at the page's race fuel pace. The private field shares the road and plans but has
    /// its own car, clock, wake and track evolution. The out lap warms the car before the first crossing.
    /// `waterMm` defaults to `0` (dry) when omitted so wet live sessions do not bias slick-tyre fuel estimates; `compound`
    /// to the slicks a car starts on, so a lap on water names the rain tyre it is driven on.
    ///
    /// # Errors
    /// Requires V4, a track, a known car and line, and `{fuelKg, waterMm?, compound?}`. An incomplete or fuel-starved
    /// lap cannot supply a consumption estimate.
    pub fn measure_lap(&self, vehicle_code: u32, line_id: u32, json: &str) -> Result<String, String> {
        const WHAT: &str = "measure lap";
        if self.physics_model != lc_sim::PhysicsModel::V4 {
            return Err("measure lap requires V4".into());
        }
        let o = object(json, WHAT)?;
        known(&o, WHAT, &["fuelKg", "waterMm", "compound"])?;
        let kg = optional(&o, WHAT, "fuelKg")?.filter(|&x| x > 0.0).ok_or("measure lap needs a positive fuel load")?;
        let water = optional(&o, WHAT, "waterMm")?.unwrap_or(0.0);
        if water < 0.0 {
            return Err("measure lap: negative water depth".into());
        }
        let track = self.ai_track().ok_or("measure lap: no AI track")?;
        let s = 30.0_f64.min(track.length_m * 0.25);
        let line = self.field_lines.lines.get(line_id as usize).and_then(Option::as_ref);
        let n = match (line_id, line) {
            (0, _) => 0.0,
            (_, Some(line)) => crate::spline::sample_grid(line, s, track.ds),
            _ => return Err(format!("measure lap: line {line_id} is not loaded")),
        };
        let (x, y, z) = track.world_pos(s, n);
        let mut w = Self::on_flat_ground();
        w.physics_model = self.physics_model;
        w.all_full_2khz = self.all_full_2khz;
        w.ground = self.ground.clone();
        w.walls.clone_from(&self.walls);
        w.configs.clone_from(&self.configs);
        w.car_ids.clone_from(&self.car_ids);
        w.fuel_flows.clone_from(&self.fuel_flows);
        w.circuit.clone_from(&self.circuit);
        w.air_density = self.air_density;
        w.wind_xz = self.wind_xz;
        w.sky = self.sky;
        w.realism = self.realism;
        w.wet_severity = self.wet_severity;
        w.track_surface = self.track_surface;
        // The player's car's session: the page measures the car the player and the field drive
        (w.overtaking[1], w.race[1]) = (self.overtaking[0], self.race[0]);
        w.track_evolution.clone_from(&self.track_evolution);
        w.full_grip_held = self.full_grip_held;
        w.set_water_mm(water);
        w.load_ai_track(track.clone());
        w.field_lines.clone_from(&self.field_lines);
        if let Some(c) = o.get("compound") {
            w.set_tyres_json(1, &format!(r#"{{"compound": {c}}}"#))?;
        }
        w.spawn_car(1, vehicle_code, x, y, z, track.heading_rad(s), 20.0).map_err(|e| e.to_string())?;
        w.set_car_fuel(1, kg, true)?;
        w.enable_ai_driver_on_line(1, line_id, r#"{"skill":1.03}"#)?;
        w.flying_lap(track.length_m)
    }

    /// The first car's next flying lap of the `length_m` long AI track, for [`Self::measure_lap`]: from its first
    /// crossing of the line to the next. A car that gets stuck is put back on the road as in a race, and its lap taken
    /// from the crossing after; [`MEASURE_PUT_BACKS`] times is given up.
    pub(super) fn flying_lap(&mut self, length_m: f64) -> Result<String, String> {
        let inputs = core::array::from_fn(|_| VehicleInputs::default());
        let mut start_kg = None;
        let mut prev = f64::NAN;
        let mut put_back = self.slots[0].marshal_recoveries;
        let give_up = put_back + MEASURE_PUT_BACKS;
        let mut progress = 0.0;
        // Bound the synchronous worker call, including the out lap.
        for _ in 0..600_000 {
            self.step_500hz(&inputs);
            let car = &self.slots[0];
            let fuel = car.vehicle.fuel_mass_kg();
            if car.retired || car.recoveries != 0 || fuel <= 0.0 {
                return Err("measure lap: car retired, recovered or ran dry".into());
            }
            // Stuck and put back by the marshals: the lap it was on is no lap, and the next, on a sound car, is taken
            if car.marshal_recoveries != put_back {
                put_back = car.marshal_recoveries;
                if put_back >= give_up {
                    return Err(format!("measure lap: the car had to be put back on the road {MEASURE_PUT_BACKS} times"));
                }
                self.slots[0].repair();
                (start_kg, progress, prev) = (None, 0.0, f64::NAN);
                continue;
            }
            let p = car.road.s_m / length_m;
            if start_kg.is_some() {
                progress += crate::energy_rules::forward_step(prev, p);
            }
            if crate::energy_rules::crossed_forward(prev, p, 0.0) {
                if let Some(start) = start_kg {
                    let used: f64 = start - fuel;
                    let lap = car.lap.last_s;
                    // A reverse crossing followed by a forward one doesn't complete a lap.
                    if progress.round() != 1.0 || !lap.is_finite() || lap <= 0.0 || !used.is_finite() || used < 0.0 {
                        return Err("measure lap: invalid flying lap".into());
                    }
                    return Ok(format!(r#"{{"lapS":{lap},"fuelKgPerLap":{used}}}"#));
                }
                start_kg = Some(fuel);
            }
            prev = p;
        }
        Err("measure lap: no flying lap within 1200 seconds".into())
    }

    /// A driven V4 car that has coasted to a stop on an empty tank leaves the race where it stands ([`Self::retire_car`]):
    /// nothing gets it going again, and it is out of the other cars' way. Fuelled before it stops, it drives on. One
    /// held, told to stop or in its pit box waits there first.
    pub(super) fn retire_dry_cars(&mut self) {
        if self.physics_model != lc_sim::PhysicsModel::V4 {
            return;
        }
        for k in 0..self.slots.len() {
            let slot = &self.slots[k];
            let f = &slot.field;
            let told_to_stand = f.hold != HoldMode::Free || f.cap_ms < STALL_MS || slot.pit.state == PitState::InBox;
            if slot.driver.is_some() && slot.dry() && !slot.retired && !told_to_stand && slot.vehicle.speed_ms() < DRY_STOPPED_MS {
                let _ = self.retire_car(usize::from(slot.car_index));
            }
        }
    }

    /// `recoverStuckCars`: a driven V4 car stalled while racing (on the throttle and not moving: nose against a barrier,
    /// beached without a spin) stops and rejoins as a spun one does, and one that then cannot get going again
    /// ([`AiCarControl::needs_marshal`]) is put back on the road by the marshals once no car is coming up behind. A car
    /// on the page's racecraft is the page's to put back, by the same rule; one held, told to stop, out of fuel or out of
    /// the race stands where it should. In the pit lane the lane drives every car, so a car that has spun there and
    /// stands against the wall is put back on the lane's line here, whoever's its racecraft is.
    ///
    /// [`AiCarControl::needs_marshal`]: crate::control::AiCarControl::needs_marshal
    pub(super) fn recover_stuck_cars(&mut self) {
        if self.physics_model != lc_sim::PhysicsModel::V4 || self.ai.is_none() {
            return;
        }
        for k in 0..self.slots.len() {
            if self.stands_aside(self.slots[k].car_index) {
                continue;
            }
            let slot = &mut self.slots[k];
            let f = &slot.field;
            if matches!(slot.pit.state, PitState::InLane | PitState::Leaving) {
                let told_to_stand = slot.dry() || slot.retired || f.withdrawn || f.hold != HoldMode::Free || f.cap_ms < STALL_MS;
                if told_to_stand || slot.vehicle.speed_ms() >= STALL_MS {
                    slot.stalled_s = 0.0;
                } else if slot.vehicle.last_inputs.throttle > STALL_THROTTLE {
                    slot.stalled_s += super::FIXED_DT;
                }
                if slot.stalled_s > LANE_STALL_S {
                    slot.stalled_s = 0.0;
                    self.marshal_back_in_lane(k);
                }
                continue;
            }
            let races = slot.driver.is_some() && !slot.dry() && !slot.retired && !f.withdrawn && !f.page_driven && f.hold == HoldMode::Free && f.cap_ms >= STALL_MS && !slot.pit.in_pit_lane();
            let Some(ctl) = slot.control.as_mut().filter(|_| races) else {
                slot.stalled_s = 0.0;
                continue;
            };
            if !ctl.racing() || slot.vehicle.speed_ms() >= STALL_MS {
                slot.stalled_s = 0.0;
            } else if slot.vehicle.last_inputs.throttle > STALL_THROTTLE {
                slot.stalled_s += super::FIXED_DT;
            }
            if slot.stalled_s > STALL_S {
                slot.stalled_s = 0.0;
                ctl.stall();
            }
            if ctl.needs_marshal && slot.clear_behind {
                self.marshal_back(k);
            }
        }
    }

    /// The marshals set slot `k`'s car down at a standstill where it is along the pit lane, on the lane's line and heading
    /// along it. Its stop goes on: the order, the box and what is done of it stay.
    fn marshal_back_in_lane(&mut self, k: usize) {
        let Some(lane) = self.pit_lane.clone() else { return };
        let mut pit = PitCarState { start_offset_m: 0.0, pedal_i: 0.0, steer: 0.0, throttle: 0.0, tc: 1.0, abs: [1.0; 4], ..self.slots[k].pit };
        let (_, y, _, tx, tz) = lane.point_at(pit.lane_m);
        let (x, z) = lane.target_point(&pit, pit.lane_m);
        let (place, limiter) = (usize::from(self.slots[k].car_index), self.slots[k].pit_limiter);
        if self.place_car(place, x, y, z, lc_math::det64::atan2(tx, tz), 0.0).is_err() {
            return;
        }
        pit.offset_m = lane.offset_at(&pit, pit.lane_m);
        let slot = &mut self.slots[k];
        slot.pit = pit;
        slot.pit_limiter = limiter;
        slot.marshal_recoveries += 1;
    }

    /// The marshals set slot `k`'s car down at a standstill where it is along the lap, heading along the road: on its
    /// line, or beside what stands there, the nearest place to its line with [`MARSHAL_GAP_M`] to spare. With no room
    /// across the road it waits. Its damage, fuel and tyres stay.
    fn marshal_back(&mut self, k: usize) {
        let Some(track) = self.ai.as_deref().map(|f| Arc::clone(&f.track)) else { return };
        let me = &self.slots[k];
        let (s, line) = (me.road.s_m, me.road.racing_line_lat_m);
        let (own, long) = (me.contact_box.half_width_m, 2.0 * me.contact_box.half_length_m);
        // Where its centre cannot go, across the road: each car from 1.5 lengths behind to 3 ahead, as it stands there,
        // and its own half
        let mut taken = [(0.0f64, 0.0f64); MAX_GRID_CARS];
        let mut m = 0;
        for (j, o) in self.slots.iter().enumerate() {
            let d = track.delta_s(s, o.road.s_m);
            if j == k || o.field.withdrawn || self.stands_aside(o.car_index) || o.pit.skips_contacts() || d < -1.5 * long || d > 3.0 * long {
                continue;
            }
            let turned = lc_math::det64::sin(lc_math::det64::atan2(o.vehicle.ez.x, o.vehicle.ez.z) - o.road.heading_rad).abs();
            let half = own + MARSHAL_GAP_M + o.contact_box.half_width_m * (1.0 - turned) + o.contact_box.half_length_m * turned;
            taken[m] = (o.road.lateral_m - half, o.road.lateral_m + half);
            m += 1;
        }
        let taken = &taken[..m];
        let (lo, hi) = AiDriverState::road_range(&track, s);
        let beside = taken.iter().flat_map(|&(a, b)| [a, b]).filter(|&n| n >= lo && n <= hi);
        let free = |n: f64| taken.iter().all(|&(a, b)| n <= a || n >= b);
        let nearest = core::iter::once(line).chain(beside).filter(|&n| free(n)).min_by(|a, b| (a - line).abs().total_cmp(&(b - line).abs()));
        let Some(n) = nearest else { return };
        let (x, y, z) = track.world_pos(s, n);
        let (place, spins) = (usize::from(self.slots[k].car_index), self.slots[k].control.as_ref().map_or(0, |c| c.spins));
        if self.place_car(place, x, y, z, track.heading_rad(s), 0.0).is_err() {
            return;
        }
        let slot = &mut self.slots[k];
        slot.marshal_recoveries += 1;
        if let Some(c) = slot.control.as_mut() {
            c.spins = spins;
            c.marshalled();
        }
    }

    /// Changes grid place `car_idx`'s autonomous driver live: `json` is `{skill?, aggression?, lineOffsetM?, lookS?}`
    /// (held to [`AiDriverConfig::clamped`]); its plan stays.
    ///
    /// # Errors
    /// No car there, no driver on it, or JSON that is not such a change; nothing changes.
    pub fn set_ai_driver_json(&mut self, car_idx: usize, json: &str) -> Result<(), String> {
        const WHAT: &str = "AI driver";
        let k = self.slot_index(car_idx).map_err(|e| e.to_string())?;
        let o = object(json, WHAT)?;
        known(&o, WHAT, &["skill", "aggression", "lineOffsetM", "lookS", "ersIntent"])?;
        let d = self.slots[k].driver.as_mut().ok_or("AI driver: the car has none")?;
        d.cfg = driver_config(&o, WHAT, d.cfg)?;
        Ok(())
    }

    /// Hands grid place `car_idx`'s car back to its command: its autonomous driver goes (the player's car, place 0,
    /// also loses the AI control it was given, and its driver layer starts over). A car with no driver is left as it is.
    ///
    /// # Errors
    /// No car at that place.
    pub fn disable_ai_driver(&mut self, car_idx: usize) -> Result<(), WorldError> {
        let k = self.slot_index(car_idx)?;
        let slot = &mut self.slots[k];
        if slot.pit.in_pit_lane() {
            slot.pit_limiter = false;
        }
        slot.pit.clear();
        if slot.driver.take().is_none() {
            return Ok(());
        }
        slot.take_lock_back();
        slot.field.line = None;
        slot.field.page_driven = false;
        if slot.car_index == 0 {
            slot.field.hold = HoldMode::Free;
            slot.field.release_at = None;
            slot.control = None;
            if let Some(a) = slot.aids.as_mut() {
                a.reset(&slot.vehicle);
            }
        }
        Ok(())
    }

    /// Moves grid place `car_idx`'s car to `(x, z)` heading `yaw_rad` at `speed_ms` (≥ 0) forward, seated on the ground
    /// there (`y` is checked, not used: the ground sets the height). Its damage, fuel and tyres stay; its driver, AI
    /// control and driver layer start over (the driver in the lane it is put in), and its lap clock forgets its place
    /// (the lap in progress keeps its time).
    ///
    /// # Errors
    /// No car there, or a value not finite or a negative speed; nothing changes.
    #[allow(clippy::too_many_arguments)]
    pub fn place_car(&mut self, car_idx: usize, x: f64, y: f64, z: f64, yaw_rad: f64, speed_ms: f64) -> Result<(), WorldError> {
        if ![x, y, z, yaw_rad, speed_ms].iter().all(|v| v.is_finite()) || speed_ms < 0.0 {
            return Err(WorldError::BadPose);
        }
        let k = self.slot_index(car_idx)?;
        let ground = self.ground.query();
        let walls = self.walls.as_deref().map(|w| w as &dyn lc_sim::vehicle::contact::WallQuery);
        let track = self.ai.as_deref().map(|f| &f.track);
        let slot = &mut self.slots[k];
        slot.vehicle.reset(x, z, yaw_rad, speed_ms, true, ground, walls);
        if let Some(d) = slot.driver.as_mut() {
            d.start_over();
            if let Some(t) = track {
                let p = t.project(x, z, None);
                d.hold_lane(t, p.s, p.lateral_m);
            }
        }
        if let Some(c) = slot.control.as_mut() {
            c.reset();
        }
        if let Some(a) = slot.aids.as_mut() {
            a.reset(&slot.vehicle);
        }
        let v = &slot.vehicle;
        slot.sane_pose = [v.position.x, v.position.y, v.position.z, v.ez.x, v.ez.z];
        slot.last_steer = 0.0;
        slot.wall_hit = None;
        slot.wall_contact_s = 0.0;
        slot.lap.forget_place();
        slot.track_limits = super::TrackLimitLatch::default();
        if slot.pit.in_pit_lane() {
            slot.pit_limiter = false;
        }
        slot.pit.clear();
        slot.watch = FieldWatch::default();
        if let Some(f) = self.ai.as_deref_mut() {
            f.hinted[k] = false;
        }
        Ok(())
    }

    /// Grid place `car_idx`'s car leaves the race: retired, stopped where it is (seated on the ground, its damage,
    /// fuel and tyres kept), out of every contact from now and no longer stepped. A spawn there brings a car back.
    ///
    /// # Errors
    /// No car at that place.
    pub fn retire_car(&mut self, car_idx: usize) -> Result<(), WorldError> {
        let k = self.slot_index(car_idx)?;
        let ground = self.ground.query();
        let walls = self.walls.as_deref().map(|w| w as &dyn lc_sim::vehicle::contact::WallQuery);
        let slot = &mut self.slots[k];
        if slot.field.withdrawn {
            return Ok(());
        }
        let v = &slot.vehicle;
        let (x, z, yaw) = (v.position.x, v.position.z, lc_math::det64::atan2(v.ez.x, v.ez.z));
        slot.vehicle.reset(x, z, yaw, 0.0, true, ground, walls);
        slot.leave_race();
        Ok(())
    }

    /// Grid place `car_idx`'s car leaves a race that is over: as [`Self::retire_car`], but not seated on the ground, which
    /// is nearly all of what that costs. Nothing shows the car any more or steps it, so it only has to stand (at no
    /// speed it sheds no wake to feel) and to stay out of the others' way, until the next race puts a car there.
    ///
    /// # Errors
    /// No car at that place.
    pub fn withdraw_car(&mut self, car_idx: usize) -> Result<(), WorldError> {
        let k = self.slot_index(car_idx)?;
        let slot = &mut self.slots[k];
        if slot.field.withdrawn {
            return Ok(());
        }
        let v = &mut slot.vehicle;
        v.velocity = Vec3::ZERO;
        v.angular_velocity = Vec3::ZERO;
        v.aero_front_n = 0.0;
        v.aero_down_n = 0.0;
        v.aero_drag_n = 0.0;
        for w in &mut v.wheels {
            w.omega = 0.0;
        }
        slot.leave_race();
        Ok(())
    }

    /// Holds grid place `car_idx`'s car: `mode` 1 GRID (on the brakes, first gear, clutch out, revs in the launch
    /// window; let go, its driver launches it), 2 PARKED (on the brakes, neutral, idling), 0 FREE: let go
    /// `release_in_steps` steps from now (0: at the next step), the hold it had until then. Any AI car, driven or not
    /// (one without a driver coasts once let go); the player's car (place 0) only while it has a driver.
    ///
    /// # Errors
    /// No car there, the player's car without a driver, or a mode past 2; nothing changes.
    pub fn set_car_hold(&mut self, car_idx: usize, mode: u32, release_in_steps: u32) -> Result<(), String> {
        let k = self.slot_index(car_idx).map_err(|e| e.to_string())?;
        let steps = self.steps;
        let slot = &mut self.slots[k];
        if slot.car_index == 0 && slot.driver.is_none() {
            return Err("hold: the player's car has no driver".to_string());
        }
        let f = &mut slot.field;
        match mode {
            // Let go at the step boundary `release_in_steps` from now (0: the next step's)
            0 => f.release_at = Some(steps + u64::from(release_in_steps)),
            1 | 2 => {
                f.hold = if mode == 1 { HoldMode::Grid } else { HoldMode::Parked };
                f.release_at = None;
            }
            _ => return Err(format!("hold: mode {mode} is not 0..2")),
        }
        Ok(())
    }

    /// Grid place `car_idx`'s driver on the page's racecraft alone (`on`: its cap and bias, the driver's own following
    /// and passing off, the bias taken as sent; on V4 it still keeps out of a car alongside) or on its own (`!on`: the
    /// page's cap and bias still apply, the bias eased in). The first field command a driven car gets turns it on;
    /// [`Self::disable_ai_driver`] and a spawn turn it off. Shown as `PAGE_RACECRAFT` in the car's field flags; in the
    /// digest and every snapshot.
    ///
    /// # Errors
    /// No car or no driver there.
    pub fn set_page_racecraft(&mut self, car_idx: usize, on: bool) -> Result<(), String> {
        let k = self.slot_index(car_idx).map_err(|e| e.to_string())?;
        let slot = &mut self.slots[k];
        if slot.driver.is_none() {
            return Err(format!("page racecraft: car {car_idx} has no driver"));
        }
        slot.field.page_driven = on;
        Ok(())
    }

    /// The page's targets from now, on every driven car (car 0's only while it has a driver; a place with no car or
    /// no driver is passed over): its cap on the driver's target speed and its line bias, each made safe (a NaN cap
    /// none, one ≤ 0 a stop; a NaN bias none, held to ±6 m). What [`Self::step_sab_image`] latches from the
    /// `FieldCommand` region; a test replays a recorded stream through it.
    pub fn apply_field_command(&mut self, t: &FieldTargets) {
        for slot in &mut self.slots {
            if slot.driver.is_none() {
                continue;
            }
            let i = usize::from(slot.car_index);
            slot.field.cap_ms = sane_cap(t.cap_ms[i]);
            slot.field.bias_m = sane_bias(t.line_bias_m[i]);
            slot.field.page_driven = true;
        }
    }

    /// Latches the image's `FieldCommand` when it is whole (`seq == seq_end`) and new (`seq` not 0 and not the last
    /// latched); a torn copy is no new command.
    pub(super) fn latch_field_command(&mut self, sab: &[u8]) {
        let c = abi::FieldCommand::read_le(&sab[abi::SAB_FIELD_CMD_OFFSET..]);
        if c.seq == 0 || c.seq != c.seq_end || self.field_cmd_seq == Some(c.seq) {
            return;
        }
        self.field_cmd_seq = Some(c.seq);
        let t = FieldTargets { cap_ms: c.cap_ms, line_bias_m: c.line_bias_m };
        if let Some(log) = self.field_cmd_log.as_mut() {
            log.push((self.steps, t));
        }
        self.apply_field_command(&t);
    }

    /// Records each `FieldCommand` latched from now (`(step, targets)`), or stops recording; what was recorded is
    /// returned.
    pub fn record_field_commands(&mut self, on: bool) -> Vec<(u64, FieldTargets)> {
        let was = if on { self.field_cmd_log.replace(Vec::new()) } else { self.field_cmd_log.take() };
        was.unwrap_or_default()
    }

    /// The step's field phase, before the cars: holds let go at their step, each driven car's bias eased towards the
    /// page's and handed to its driver.
    pub(super) fn step_field(&mut self) {
        let steps = self.steps;
        let v4 = self.physics_model == lc_sim::PhysicsModel::V4;
        // A multi-car grid keeps its lane geometry even if a rival withdraws mid-pass.
        // A single slot only merges from its spawn position and needs no passing margin.
        let multi_car_grid = self.slots.len() > 1;
        for slot in &mut self.slots {
            let f = &mut slot.field;
            if f.release_at.is_some_and(|at| steps >= at) {
                let held = f.hold != HoldMode::Free;
                f.hold = HoldMode::Free;
                f.release_at = None;
                // Its control saw a standing car while held: it starts over, racing
                if held && let Some(c) = slot.control.as_mut() {
                    c.reset();
                }
            }
            if f.page_driven {
                f.bias_now_m = f.bias_m;
            } else if f.bias_now_m != f.bias_m {
                let step = BIAS_RATE_MS * FIXED_DT;
                f.bias_now_m = crate::js::clamp(f.bias_m, f.bias_now_m - step, f.bias_now_m + step);
            }
            if let Some(d) = slot.driver.as_mut() {
                d.line_bias_m = f.bias_now_m;
                d.own_traffic = !f.page_driven;
                d.plans_passing_lanes = v4 && multi_car_grid && d.own_traffic;
                d.fences_page_racecraft = v4;
                d.gives_up_closed_passes = v4;
                d.follows_into_its_lane = v4;
                d.slows_for_its_line = v4;
                d.abs_when_held = v4;
            }
        }
    }

    /// The field's state for the digest: each page line loaded, then each car's [`FieldCar`] where a call set it.
    pub(super) fn digest_field(&self, h: &mut Sha256) {
        use sha2::Digest;
        for (id, line) in self.field_lines.lines.iter().enumerate() {
            if let Some(l) = line {
                h.update((id as u64).to_le_bytes());
                for x in l.iter() {
                    h.update(x.to_bits().to_le_bytes());
                }
            }
        }
        for s in &self.slots {
            if s.field == FieldCar::default() {
                continue;
            }
            h.update(u64::from(s.car_index).to_le_bytes());
            let (line, grip) = s.field.line.map_or((u64::MAX, 0.0), |(l, g)| (u64::from(l), g));
            h.update(line.to_le_bytes());
            h.update(grip.to_bits().to_le_bytes());
            if let Some(t) = s.field.limits {
                for x in [t.speeds_ms, t.lat_g, t.brake_g, t.accel_g].into_iter().flatten() {
                    h.update(x.to_bits().to_le_bytes());
                }
            }
            h.update(u64::from(s.field.withdrawn).to_le_bytes());
            h.update((s.field.hold as u64).to_le_bytes());
            h.update(s.field.release_at.unwrap_or(u64::MAX).to_le_bytes());
            for x in [s.field.cap_ms, s.field.bias_m, s.field.bias_now_m] {
                h.update(x.to_bits().to_le_bytes());
            }
            if let Some(own) = s.field.own_lock_rad {
                h.update(own.to_bits().to_le_bytes());
                h.update(s.vehicle.max_steer_rad.to_bits().to_le_bytes());
            }
            // Only once the page drives it: a world the page never commands hashes as before 17 Dec
            if s.field.page_driven {
                h.update(1u64.to_le_bytes());
            }
        }
        // The last latched `seq` is left out: it is the transport's, and a headless replay of the recorded targets
        // (which are in, per car) must give the page's digest
    }

    /// The AI track and its lines start over: the page's lines were on the old grid.
    pub(super) fn forget_field_lines(&mut self) {
        self.field_lines = FieldLines::default();
    }

    /// Writes the field readout into field slot 0 of the image: each place's status (an empty place all zero) and the
    /// last [`FIELD_INCIDENTS`] contacts, entry `k % FIELD_INCIDENTS` for incident `k`. `seq` and `pose_seq` are the
    /// publisher's (left 0). Updates each car's stuck watch.
    #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
    pub(super) fn write_field(&mut self, sab: &mut [u8], tick: u32) {
        let mut f = FieldFrame::zeroed();
        f.step_lo = tick;
        f.incident_total = self.incident_count as u32;
        let steps = self.steps;
        let lap_m = self.ai.as_deref().map(|a| a.track.length_m);
        let now_s = steps as f64 * super::FIXED_DT;
        for slot in &mut self.slots {
            let i = usize::from(slot.car_index);
            // The frame has the ABI's places (a test-only world may have more)
            if i >= MAX_GRID_CARS {
                continue;
            }
            let bit = 1u32 << i;
            f.cars_live |= bit;
            if slot.driver.is_some() {
                f.ai_driven |= bit;
            }
            // Stuck: under STUCK_M along the lap over the window (no AI track: the odometer)
            let s = slot.road.s_m;
            let w = &mut slot.watch;
            if !w.started {
                *w = FieldWatch { from_s: s, from_step: steps, started: true, stuck: false };
            } else if steps >= w.from_step + STUCK_WINDOW_STEPS {
                let moved = match lap_m {
                    Some(l) => {
                        let d = (s - w.from_s).rem_euclid(l);
                        if d > 0.5 * l { d - l } else { d }
                    }
                    None => s - w.from_s,
                };
                w.stuck = moved.abs() < STUCK_M;
                w.from_s = s;
                w.from_step = steps;
            }
            let v = &slot.vehicle;
            let d = &slot.damage;
            let mut e = CarStatusEntry::zeroed();
            e.fuel_kg = v.fuel_mass_kg() as f32;
            e.damage_overall = d.overall() as f32;
            // Each tyre's most worn band (the page sets it against the compound's cliff), not the mean
            e.tyre_wear = core::array::from_fn(|k| {
                let b = v.wheels[k].band_wear;
                let worst = crate::js::max(b[0], crate::js::max(b[1], b[2]));
                (crate::js::clamp(worst, 0.0, 1.0) * 255.0 + 0.5) as u8
            });
            e.tyre_compound = self.tyres[i].compound.map_or(255, |c| c as u8);
            e.pit_state = slot.pit.state as u8;
            e.laps = u16::try_from(slot.lap.laps).unwrap_or(u16::MAX);
            e.last_lap_s = slot.lap.last_s as f32;
            e.best_lap_s = slot.lap.best_s as f32;
            e.current_lap_s = slot.lap.current_s(now_s) as f32;
            let mut flags = 0;
            for (on, b) in [
                (slot.driver.is_some(), car_status_flag::AI_DRIVEN),
                (slot.field.hold != HoldMode::Free, car_status_flag::HELD),
                (slot.field.cap_ms.is_finite(), car_status_flag::PACE_CAPPED),
                (slot.driver.is_some() && slot.field.page_driven, car_status_flag::PAGE_RACECRAFT),
                (slot.retired, car_status_flag::RETIRED),
                (d.terminal, car_status_flag::TERMINAL_DAMAGE),
                // Not a car standing because it was told to: held, retired, capped to a stop, or in the pit lane/box
                (
                    slot.watch.stuck && slot.field.hold == HoldMode::Free && !slot.retired && slot.field.cap_ms > 0.0 && !slot.pit.in_pit_lane(),
                    car_status_flag::STUCK,
                ),
                (d.punctured.iter().any(|&p| p), car_status_flag::PUNCTURE_ANY),
                (slot.contact, car_status_flag::IN_CONTACT),
            ] {
                if on {
                    flags |= b;
                }
            }
            if v.model == lc_sim::PhysicsModel::V4 {
                let m = slot.track_limits.wheel_off_mask;
                if m & (1 << 0) != 0 {
                    flags |= car_status_flag::WHEEL_OFF_FL;
                }
                if m & (1 << 1) != 0 {
                    flags |= car_status_flag::WHEEL_OFF_FR;
                }
                if m & (1 << 2) != 0 {
                    flags |= car_status_flag::WHEEL_OFF_RL;
                }
                if m & (1 << 3) != 0 {
                    flags |= car_status_flag::WHEEL_OFF_RR;
                }
                if slot.track_limits.all_four_off {
                    flags |= car_status_flag::ALL_FOUR_OFF;
                }
            }
            e.flags = flags;
            f.cars[i] = e;
        }
        // The ring holds slot indices; the readout gives grid places
        let place = |k: u8| self.slots.get(usize::from(k)).map_or(k, |s| s.car_index);
        let n = self.incident_count.min(FIELD_INCIDENTS as u64);
        for k in (self.incident_count - n)..self.incident_count {
            let c = &self.incidents[(k % INCIDENT_RING as u64) as usize];
            f.incidents[(k % FIELD_INCIDENTS as u64) as usize] = IncidentEntry {
                step_lo: c.step as u32,
                car_a: place(c.a),
                car_b: place(c.b),
                kind: 0,
                severity: contact_severity(c.impact_ms),
                impact_ms: c.impact_ms as f32,
                track_s_m: c.s_m as f32,
            };
        }
        f.write_le(&mut sab[abi::sab_field_offset(0)..]);
        debug_assert!(self.slots.len() <= MAX_GRID_CARS);
    }
}

/// A contact's severity, 0..3, by its closing speed: under 3 m/s a touch, under 8 a knock, under 15 a hit, a crash
/// beyond. This model's own bands (the TS field has none); the damage the contact did is in the car's status.
#[must_use]
pub fn contact_severity(impact_ms: f64) -> u8 {
    match impact_ms {
        x if x < 3.0 => 0,
        x if x < 8.0 => 1,
        x if x < 15.0 => 2,
        _ => 3,
    }
}
