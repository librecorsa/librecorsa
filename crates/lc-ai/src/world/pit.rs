//! V4 pit lane model and physical 500 Hz AI pit-stop state machine (`load_pit_lane_json`, `ai_pit_request`,
//! `ai_pit_cancel`).
//!
//! Unlike a kinematic track-rail teleport, every AI car in a V4 pit stop drives physically through `VehicleInputs`
//! (closed-loop pure-pursuit steering, longitudinal braking/acceleration envelopes, AI ABS/TC, and the pit speed
//! limiter). Everything in the hot loop is fixed-size, stack-allocated, and uses `lc_math::det64` so runs remain
//! bit-exact across native and WASM targets and across snapshot save/restore.

use std::sync::Arc;

use lc_math::det64;
use lc_sim::PhysicsModel;
use lc_sim::config::CompoundSlot;
use lc_sim::serde_json::Value;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics};
use sha2::{Digest, Sha256};

use super::field::{FieldWatch, HoldMode};
use super::{FIXED_DT, SimWorld};
use crate::control::AiControlMode;
use crate::driver::{ai_abs, tyre_condition_grip};
use crate::js;
use crate::planner::G;
use crate::session::{at_least, known, num, object, optional_bool, optional_compound};
use crate::wet_plan::rubber_grip;

/// Pit lane speed limit bounds (km/h).
const MAX_PIT_LIMIT_KMH: f64 = 400.0;
/// Autonomous approach guidance starts this far before `entry_s` (m).
const APPROACH_M: f64 = 350.0;
/// Request becomes armed for missed-entry detection once within this distance before `entry_s` (m).
const ARM_BEFORE_M: f64 = 450.0;
/// Takeover window before or past `entry_s` (m).
const TAKEOVER_WINDOW_M: f64 = 35.0;
/// Past `entry_s` without entering while armed: clear request so the page asks again next lap (m).
const MISSED_PAST_M: f64 = 60.0;
/// Maximum signed lateral offset / Euclidean distance to the pit entry region for takeover (m).
const MAX_ENTRY_OFFSET_M: f64 = 30.0;
const MAX_ENTRY_DIST_M: f64 = 60.0;
/// Initial lateral offset from the pit lane centreline eases out over this distance (m).
const BLEND_IN_M: f64 = 45.0;
/// Minimum run along the lane for turning into / out of a pit box (m).
const INTO_BOX_M: f64 = 22.0;
const INTO_BOX_PER_OFFSET_M: f64 = 2.4;
const OUT_OF_BOX_M: f64 = 20.0;
const OUT_OF_BOX_PER_OFFSET_M: f64 = 2.2;
/// Deceleration envelope into the pit box (m/s²).
const BOX_DECEL_MS2: f64 = 4.5;
/// Entry braking deceleration envelope bounds (m/s²).
const ENTRY_DECEL_MIN_MS2: f64 = 4.0;
const ENTRY_DECEL_MAX_MS2: f64 = 10.0;
/// Autonomous pre-entry moderation deceleration (m/s²).
const APPROACH_DECEL_MS2: f64 = 7.0;
/// Handed back to normal AI driving this far past `rejoin_m` (clamped to `length_m - 1`, m).
const RELEASE_PAST_M: f64 = 25.0;
/// Target exit speed after `limit_end_m` before track rejoin (m/s).
const EXIT_SPEED_MS: f64 = 33.0;
/// Steering rate limit in pit lane (normalised steer / s).
const PIT_STEER_RATE: f64 = 4.0;
/// Traction-control slip threshold in pit lane.
const PIT_TC_SPIN: f64 = 0.08;
/// The lane's curvature is read this often along it, over this far either side (m).
const BEND_STEP_M: f64 = 3.0;
const BEND_SPAN_M: f64 = 8.0;
/// A car slows for the lane's bends as far ahead as this (m), on these shares of the cornering and the braking its
/// driver plans on there, at its tyres' grip now (new ones leave the box cold): the lane is driven on simpler hands than
/// the lap, off the line. On a dry road the bends inside the limit's stretch ask for no more than the limit; past it a
/// lane can bend far tighter than the speed it is left at.
const BEND_LOOK_M: f64 = 200.0;
const LANE_LATERAL_SHARE: f64 = 0.55;
const LANE_BRAKING_SHARE: f64 = 0.5;
/// The speed those limits are read at (m/s).
const LANE_GRIP_MS: f64 = 20.0;

/// One sample along a circuit's pit lane polyline.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PitLanePoint {
    pub m: f64,
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

/// One pit box along the pit lane.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PitBox {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub yaw_rad: f64,
    pub lane_m: f64,
    pub offset_m: f64,
}

/// A circuit's pit lane loaded from `pitLaneJson` (`load_pit_lane_json`).
#[derive(Clone, Debug, PartialEq)]
pub struct PitLane {
    pub entry_s: f64,
    pub exit_s: f64,
    pub leave_m: f64,
    pub rejoin_m: f64,
    pub limit_kmh: f64,
    pub limit_start_m: f64,
    pub limit_end_m: f64,
    pub length_m: f64,
    pub path: Vec<PitLanePoint>,
    pub boxes: Vec<PitBox>,
    /// The lane's bends, `[m, curvature (1/m)]` every [`BEND_STEP_M`] ([`Self::bend_cap_ms`]).
    bends: Vec<[f64; 2]>,
}

/// One car's pit-stop state (`CarStatusEntry.pit_state`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u8)]
pub enum PitState {
    #[default]
    None = 0,
    Requested = 1,
    InLane = 2,
    InBox = 3,
    Leaving = 4,
}

/// Service order requested for an AI pit stop (`ai_pit_request`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PitOrder {
    pub compound: CompoundSlot,
    pub service_s: f64,
    pub repair: bool,
    pub fuel_kg: f64,
}

/// Per-slot pit-stop state carried on `CarSlot` (fixed-size, zero heap allocations).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PitCarState {
    pub state: PitState,
    pub box_idx: usize,
    pub order: Option<PitOrder>,
    pub armed: bool,
    pub start_lane_m: f64,
    pub start_offset_m: f64,
    pub lane_m: f64,
    pub offset_m: f64,
    pub service_left_s: f64,
    pub serviced: bool,
    pub entry_decel: f64,
    pub approach_cap_ms: f64,
    pub pedal_i: f64,
    pub steer: f64,
    pub throttle: f64,
    pub tc: f64,
    pub abs: [f64; 4],
}

impl Default for PitCarState {
    fn default() -> Self {
        Self {
            state: PitState::None,
            box_idx: 0,
            order: None,
            armed: false,
            start_lane_m: 0.0,
            start_offset_m: 0.0,
            lane_m: 0.0,
            offset_m: 0.0,
            service_left_s: 0.0,
            serviced: false,
            entry_decel: ENTRY_DECEL_MIN_MS2,
            approach_cap_ms: f64::INFINITY,
            pedal_i: 0.0,
            steer: 0.0,
            throttle: 0.0,
            tc: 1.0,
            abs: [1.0; 4],
        }
    }
}

impl PitCarState {
    /// Clears all pit state back to `PitState::None`.
    pub fn clear(&mut self) {
        *self = Self::default();
    }

    /// True while the car is physically in the pit lane (`InLane`, `InBox`, or `Leaving`).
    #[must_use]
    pub const fn in_pit_lane(&self) -> bool {
        matches!(self.state, PitState::InLane | PitState::InBox | PitState::Leaving)
    }

    /// True while car-to-car contacts should be skipped (`InLane` or `InBox`).
    #[must_use]
    pub const fn skips_contacts(&self) -> bool {
        matches!(self.state, PitState::InLane | PitState::InBox)
    }

    /// Digests this slot's pit state into `h` (only called when a pit lane is loaded).
    pub(super) fn digest(&self, car_index: u8, h: &mut Sha256) {
        h.update(u64::from(car_index).to_le_bytes());
        h.update(u64::from(self.state as u8).to_le_bytes());
        h.update((self.box_idx as u64).to_le_bytes());
        if let Some(o) = self.order {
            h.update(1u64.to_le_bytes());
            h.update(u64::from(o.compound as u8).to_le_bytes());
            h.update(o.service_s.to_bits().to_le_bytes());
            h.update(u64::from(o.repair).to_le_bytes());
            h.update(o.fuel_kg.to_bits().to_le_bytes());
        } else {
            h.update(0u64.to_le_bytes());
        }
        h.update(u64::from(self.armed).to_le_bytes());
        h.update(u64::from(self.serviced).to_le_bytes());
        for x in [
            self.start_lane_m,
            self.start_offset_m,
            self.lane_m,
            self.offset_m,
            self.service_left_s,
            self.entry_decel,
            self.approach_cap_ms,
            self.pedal_i,
            self.steer,
            self.throttle,
            self.tc,
            self.abs[0],
            self.abs[1],
            self.abs[2],
            self.abs[3],
        ] {
            h.update(x.to_bits().to_le_bytes());
        }
    }
}

#[inline]
fn smoothstep(t: f64) -> f64 {
    let u = js::clamp(t, 0.0, 1.0);
    u * u * (3.0 - 2.0 * u)
}

impl PitOrder {
    /// Parses `{"compound": ..., "serviceS": ..., "repair": ..., "fuelKg": ...}`.
    ///
    /// # Errors
    /// Invalid JSON, unknown or missing required fields, bad compound name, or negative/non-finite durations or fuel.
    pub fn from_json_str(json: &str) -> Result<Self, String> {
        const WHAT: &str = "pit request";
        let o = object(json, WHAT)?;
        known(&o, WHAT, &["compound", "serviceS", "repair", "fuelKg"])?;
        let compound = optional_compound(&o, WHAT)?.ok_or_else(|| format!("{WHAT}: compound is required"))?;
        let service_s = at_least(&o, WHAT, "serviceS", 0.0)?;
        let repair = optional_bool(&o, WHAT, "repair")?.ok_or_else(|| format!("{WHAT}: repair is not a boolean"))?;
        let fuel_kg = match o.get("fuelKg") {
            None => 0.0,
            Some(_) => at_least(&o, WHAT, "fuelKg", 0.0)?,
        };
        Ok(Self { compound, service_s, repair, fuel_kg })
    }
}

impl PitLane {
    /// Parses the pit lane JSON produced by `pitLaneJson`.
    ///
    /// # Errors
    /// Bad JSON, unknown keys, non-finite numbers, invalid speed limit or intervals, fewer than 2 path points,
    /// non-ascending `m`, or negative lengths.
    pub fn from_json_str(json: &str, track_length_m: Option<f64>) -> Result<Self, String> {
        const WHAT: &str = "pit lane";
        let o = object(json, WHAT)?;
        known(&o, WHAT, &["entryS", "exitS", "leaveM", "rejoinM", "limitKmh", "limitStartM", "limitEndM", "path", "boxes"])?;
        let mut entry_s = num(&o, WHAT, "entryS")?;
        let mut exit_s = num(&o, WHAT, "exitS")?;
        if let Some(len) = track_length_m {
            if len.is_finite() && len > 0.0 {
                entry_s = entry_s.rem_euclid(len);
                exit_s = exit_s.rem_euclid(len);
            }
        }
        let leave_m = at_least(&o, WHAT, "leaveM", 0.0)?;
        let rejoin_m = at_least(&o, WHAT, "rejoinM", 0.0)?;
        if leave_m > rejoin_m {
            return Err(format!("{WHAT}: leaveM ({leave_m}) exceeds rejoinM ({rejoin_m})"));
        }
        let limit_kmh = num(&o, WHAT, "limitKmh")?;
        if limit_kmh <= 0.0 || limit_kmh > MAX_PIT_LIMIT_KMH {
            return Err(format!("{WHAT}: limitKmh ({limit_kmh}) is not in (0, {MAX_PIT_LIMIT_KMH}]"));
        }
        let limit_start_m = at_least(&o, WHAT, "limitStartM", 0.0)?;
        let limit_end_m = at_least(&o, WHAT, "limitEndM", 0.0)?;
        if limit_start_m > limit_end_m {
            return Err(format!("{WHAT}: limitStartM ({limit_start_m}) exceeds limitEndM ({limit_end_m})"));
        }

        let path_val = o.get("path").and_then(Value::as_array).ok_or_else(|| format!("{WHAT}: path is not an array"))?;
        if path_val.len() < 2 {
            return Err(format!("{WHAT}: path needs at least 2 points"));
        }
        let mut path: Vec<PitLanePoint> = Vec::with_capacity(path_val.len());
        for (i, item) in path_val.iter().enumerate() {
            let Some(p) = item.as_object() else {
                return Err(format!("{WHAT}: path[{i}] is not an object"));
            };
            known(p, WHAT, &["m", "x", "y", "z"])?;
            let m = at_least(p, WHAT, "m", 0.0)?;
            if i > 0 && m <= path[i - 1].m {
                return Err(format!("{WHAT}: path[{i}].m ({m}) does not ascend past {}", path[i - 1].m));
            }
            path.push(PitLanePoint { m, x: num(p, WHAT, "x")?, y: num(p, WHAT, "y")?, z: num(p, WHAT, "z")? });
        }
        let length_m = path.last().map_or(0.0, |p| p.m);
        if length_m <= path[0].m {
            return Err(format!("{WHAT}: path has non-positive length"));
        }

        let boxes_val = o.get("boxes").and_then(Value::as_array).ok_or_else(|| format!("{WHAT}: boxes is not an array"))?;
        let mut boxes = Vec::with_capacity(boxes_val.len());
        for (i, item) in boxes_val.iter().enumerate() {
            let Some(b) = item.as_object() else {
                return Err(format!("{WHAT}: boxes[{i}] is not an object"));
            };
            known(b, WHAT, &["x", "y", "z", "yawRad", "laneM", "offsetM"])?;
            boxes.push(PitBox {
                x: num(b, WHAT, "x")?,
                y: num(b, WHAT, "y")?,
                z: num(b, WHAT, "z")?,
                yaw_rad: num(b, WHAT, "yawRad")?,
                lane_m: at_least(b, WHAT, "laneM", 0.0)?,
                offset_m: num(b, WHAT, "offsetM")?,
            });
        }

        let mut lane = Self { entry_s, exit_s, leave_m, rejoin_m, limit_kmh, limit_start_m, limit_end_m, length_m, path, boxes, bends: Vec::new() };
        lane.bends = lane.measure_bends();
        Ok(lane)
    }

    /// Its curvature every [`BEND_STEP_M`]: the circle through the lane [`BEND_SPAN_M`] either side.
    fn measure_bends(&self) -> Vec<[f64; 2]> {
        let mut out = Vec::new();
        let mut m = self.path[0].m;
        while m <= self.length_m {
            let [a, b, c] = [m - BEND_SPAN_M, m, m + BEND_SPAN_M].map(|m| self.point_at(m));
            let (abx, abz, bcx, bcz) = (b.0 - a.0, b.2 - a.2, c.0 - b.0, c.2 - b.2);
            let sides = js::hypot(abx, abz) * js::hypot(bcx, bcz) * js::hypot(c.0 - a.0, c.2 - a.2);
            out.push([m, 2.0 * (abx * bcz - abz * bcx).abs() / js::max(1e-6, sides)]);
            m += BEND_STEP_M;
        }
        out
    }

    /// The fastest (m/s) a car `m` along the lane may go for its bends from `from_m` on, with `lateral` and `braking`
    /// (m/s²) to do it with. `wet`: the bends inside the limit's stretch count too, and it is at the limit where that
    /// starts.
    fn bend_cap_ms(&self, m: f64, from_m: f64, lateral: f64, braking: f64, wet: bool) -> f64 {
        let first = self.bends.partition_point(|b| b[0] < from_m);
        let ahead = self.bends[first..]
            .iter()
            .take_while(|b| b[0] <= m + BEND_LOOK_M)
            .filter(|b| b[1] > 1e-4 && (wet || b[0] < self.limit_start_m || b[0] > self.limit_end_m));
        let bends = ahead.fold(f64::INFINITY, |cap, b| js::min(cap, lateral / b[1] + 2.0 * braking * js::max(0.0, b[0] - m)));
        let limit = self.target_limit_ms();
        let to_limit = if wet && m < self.limit_start_m { limit * limit + 2.0 * braking * js::max(0.0, self.limit_start_m - m - 3.0) } else { f64::INFINITY };
        js::min(bends, to_limit).sqrt()
    }

    /// Hard pit-lane speed limit (m/s).
    #[must_use]
    pub fn hard_limit_ms(&self) -> f64 {
        self.limit_kmh / 3.6
    }

    /// Cruising target inside the speed-limit zone (m/s, 3% margin under the hard limit).
    #[must_use]
    pub fn target_limit_ms(&self) -> f64 {
        self.hard_limit_ms() * 0.97
    }

    /// Release distance along the pit lane where control hands back to track racing (m).
    #[must_use]
    pub fn release_m(&self) -> f64 {
        if self.length_m <= 1.0 {
            self.length_m * 0.5
        } else {
            js::min(self.length_m - 1.0, self.rejoin_m + RELEASE_PAST_M)
        }
    }

    /// Target `(lane_m, offset_m)` for `box_idx`.
    #[must_use]
    pub fn box_target(&self, box_idx: usize) -> (f64, f64) {
        self.boxes.get(box_idx).map_or(((self.limit_start_m + self.limit_end_m) * 0.5, 0.0), |b| (b.lane_m, b.offset_m))
    }

    /// Horizontal unit tangent of segment `i..i+1`, searching outward if degenerate.
    fn segment_tangent(&self, i: usize) -> (f64, f64) {
        let last_seg = self.path.len() - 2;
        let check = |k: usize| -> Option<(f64, f64)> {
            let dx = self.path[k + 1].x - self.path[k].x;
            let dz = self.path[k + 1].z - self.path[k].z;
            let d = js::hypot(dx, dz);
            (d > 1e-9).then_some((dx / d, dz / d))
        };
        if let Some(t) = check(i.min(last_seg)) {
            return t;
        }
        for delta in 1..self.path.len() {
            if i + delta <= last_seg
                && let Some(t) = check(i + delta)
            {
                return t;
            }
            if let Some(k) = i.checked_sub(delta)
                && let Some(t) = check(k)
            {
                return t;
            }
        }
        (0.0, 1.0)
    }

    /// Centreline position and horizontal unit tangent `(x, y, z, tx, tz)` at distance `m` along the lane.
    /// Past `length_m`, extends linearly along the final tangent so lookahead points stay smoothly ahead.
    #[must_use]
    pub fn point_at(&self, m: f64) -> (f64, f64, f64, f64, f64) {
        let first = self.path[0];
        let last_idx = self.path.len() - 1;
        let last = self.path[last_idx];
        if m <= first.m {
            let (tx, tz) = self.segment_tangent(0);
            let extra = m - first.m;
            return (first.x + tx * extra, first.y, first.z + tz * extra, tx, tz);
        }
        if m >= last.m {
            let (tx, tz) = self.segment_tangent(last_idx - 1);
            let extra = m - last.m;
            return (last.x + tx * extra, last.y, last.z + tz * extra, tx, tz);
        }
        let idx = self.path.partition_point(|p| p.m <= m);
        let i = idx.saturating_sub(1).min(last_idx - 1);
        let a = self.path[i];
        let b = self.path[i + 1];
        let span = b.m - a.m;
        let t = if span > 1e-9 { js::clamp((m - a.m) / span, 0.0, 1.0) } else { 0.0 };
        let (tx, tz) = self.segment_tangent(i);
        (a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t, tx, tz)
    }

    /// Projects `(x, z)` onto polyline segments covering `[min_m, max_m]`, returning `(lane_m, offset_m, dist_m)`.
    /// Signed `offset_m` is `+` to the right of the lane's direction, matching `PitLaneModel` (`(-tz, tx)`).
    #[must_use]
    pub fn project_range(&self, x: f64, z: f64, min_m: f64, max_m: f64) -> (f64, f64, f64) {
        let last_seg = self.path.len() - 2;
        let lo = self.path.partition_point(|p| p.m < min_m).saturating_sub(1).min(last_seg);
        let hi = self.path.partition_point(|p| p.m <= max_m).min(last_seg);
        let mut best_d2 = f64::INFINITY;
        let mut best_m = self.path[lo].m;
        let mut best_off = 0.0;
        for i in lo..=hi {
            let a = self.path[i];
            let b = self.path[i + 1];
            let abx = b.x - a.x;
            let abz = b.z - a.z;
            let l2 = abx * abx + abz * abz;
            if l2 < 1e-9 {
                continue;
            }
            let u = js::clamp(((x - a.x) * abx + (z - a.z) * abz) / l2, 0.0, 1.0);
            let cx = a.x + abx * u;
            let cz = a.z + abz * u;
            let dx = x - cx;
            let dz = z - cz;
            let d2 = dx * dx + dz * dz;
            if d2 < best_d2 {
                best_d2 = d2;
                let l = l2.sqrt();
                best_m = a.m + u * (b.m - a.m);
                best_off = (dx * -abz + dz * abx) / l;
            }
        }
        let dist_m = if best_d2.is_finite() { best_d2.sqrt() } else { f64::INFINITY };
        (best_m, best_off, dist_m)
    }

    /// Target lateral offset from the pit lane centreline at distance `m` (m, + right).
    #[must_use]
    pub fn offset_at(&self, pit: &PitCarState, m: f64) -> f64 {
        let mut off = pit.start_offset_m * (1.0 - smoothstep((m - pit.start_lane_m) / BLEND_IN_M));
        let (box_m, box_off) = self.box_target(pit.box_idx);
        if box_off != 0.0 {
            if pit.state == PitState::Leaving {
                let out_run = js::max(OUT_OF_BOX_M, box_off.abs() * OUT_OF_BOX_PER_OFFSET_M);
                if m >= box_m - 1.0 {
                    off += box_off * (1.0 - smoothstep((m - box_m) / out_run));
                } else {
                    off += box_off;
                }
            } else {
                let into_run = js::max(INTO_BOX_M, box_off.abs() * INTO_BOX_PER_OFFSET_M);
                if m >= box_m - into_run {
                    off += box_off * smoothstep((m - (box_m - into_run)) / into_run);
                }
            }
        }
        off
    }

    /// World `(x, z)` on the pit trajectory at distance `m` for `pit`.
    #[must_use]
    pub fn target_point(&self, pit: &PitCarState, m: f64) -> (f64, f64) {
        let (px, _, pz, tx, tz) = self.point_at(m);
        let off = self.offset_at(pit, m);
        (px - tz * off, pz + tx * off)
    }

    /// Longitudinal distance the car still sits behind `path[0]` before reaching the lane's start (m, ≥ 0).
    #[must_use]
    pub fn behind_start_m(&self, x: f64, z: f64, lane_m: f64) -> f64 {
        let first = self.path[0];
        if lane_m > first.m + 1e-3 {
            return 0.0;
        }
        let (tx, tz) = self.segment_tangent(0);
        js::max(0.0, (first.x - x) * tx + (first.z - z) * tz)
    }

    /// Longitudinal distance past the end of `path` along the final tangent (m; positive once past end).
    #[must_use]
    pub fn past_end_m(&self, x: f64, z: f64) -> f64 {
        let last_idx = self.path.len() - 1;
        let last = self.path[last_idx];
        let (tx, tz) = self.segment_tangent(last_idx - 1);
        (x - last.x) * tx + (z - last.z) * tz
    }

    /// Closed-loop physical driving inputs (`VehicleInputs`) for a car in `InLane`, `InBox`, or `Leaving`.
    /// Zero heap allocations, deterministic `lc_math::det64`.
    #[must_use]
    #[allow(clippy::too_many_lines)]
    pub fn compute_pit_inputs(&self, pit: &mut PitCarState, v: &VehiclePhysics, field_cap_ms: f64, dt: f64) -> VehicleInputs {
        // State 3 (InBox): hold stationary on full brakes like PARKED
        if pit.state == PitState::InBox {
            pit.pedal_i = 0.0;
            pit.throttle = 0.0;
            return VehicleInputs {
                throttle: 0.0,
                brake: 1.0,
                clutch: Some(1.0),
                neutral: Some(v.gear != 0),
                steer: pit.steer,
                ..VehicleInputs::default()
            };
        }

        let speed = v.speed_ms();
        let q = v.quaternion;
        let (ex_x, ex_z) = (1.0 - 2.0 * (q.y * q.y + q.z * q.z), 2.0 * (q.x * q.z - q.w * q.y));
        let (ez_x, ez_z) = (2.0 * (q.x * q.z + q.w * q.y), 1.0 - 2.0 * (q.x * q.x + q.y * q.y));
        let (vx, vz) = (v.velocity.x, v.velocity.z);
        let v_left = vx * ex_x + vz * ex_z;
        let v_fwd = vx * ez_x + vz * ez_z;
        let yaw_rate = v.angular_velocity.y;
        let w = &v.wheels;

        let (box_m, box_off) = self.box_target(pit.box_idx);
        let behind_start = self.behind_start_m(v.position.x, v.position.z, pit.lane_m);
        let to_box = (box_m - pit.lane_m) + behind_start;

        // ---- Steering: pure pursuit along the pit lane polyline + smooth box offset
        let into_run = js::max(INTO_BOX_M, box_off.abs() * INTO_BOX_PER_OFFSET_M);
        let near_box = pit.state == PitState::InLane && to_box < into_run + 10.0;
        let ld = if near_box {
            js::clamp(speed * 0.32, 3.5, 8.0)
        } else {
            js::clamp(speed * 0.35, 5.0, 14.0)
        };
        let m_look = pit.lane_m + ld;
        let (lx, lz) = self.target_point(pit, m_look);
        let (dx, dz) = (lx - v.position.x, lz - v.position.z);
        let dl = js::hypot(dx, dz);
        let alpha = det64::atan2(dx * ex_x + dz * ex_z, dx * ez_x + dz * ez_z);
        let kappa = (2.0 * det64::sin(alpha)) / js::max(2.5, dl);

        let k_yaw = v.wheelbase_m / js::max(10.0, speed);
        let yaw_err = speed * kappa - yaw_rate;
        let yaw_damp = js::clamp((speed - 3.0) / 10.0, 0.0, 1.0);
        let beta = if speed > 2.0 { det64::atan2(v_left, js::max(1.0, v_fwd)) } else { 0.0 };
        let raw = det64::atan(v.wheelbase_m * kappa) + 0.5 * yaw_damp * beta + 0.5 * yaw_damp * k_yaw * yaw_err;
        let delta = if speed > 5.0 {
            let front_peak = {
                let p = 0.5 * (w[0].peak_slip_angle_rad + w[1].peak_slip_angle_rad);
                if p > 0.01 && p.is_finite() { p } else { 0.12 }
            };
            let beta_f = det64::atan2(v_left + yaw_rate * v.cg_to_front_m, js::max(1.0, v_fwd));
            js::clamp(raw, beta_f - front_peak, beta_f + front_peak)
        } else {
            raw
        };
        let compliance = 0.5 * (w[0].compliance_rad + w[1].compliance_rad);
        let want_steer = js::clamp(-(delta - compliance) / js::max(1e-3, v.max_steer_rad), -1.0, 1.0);
        let max_step = PIT_STEER_RATE * dt;
        pit.steer = js::clamp(pit.steer + js::clamp(want_steer - pit.steer, -max_step, max_step), -1.0, 1.0);

        // ---- Longitudinal target speed
        let limit_ms = self.target_limit_ms();
        let mut force_stop = false;
        let mut v_target = if pit.state == PitState::InLane {
            let to_limit = (self.limit_start_m - pit.lane_m) + behind_start;
            let v_entry = if to_limit > 0.0 {
                (limit_ms * limit_ms + 2.0 * pit.entry_decel * js::max(0.0, to_limit - 3.0)).sqrt()
            } else {
                limit_ms
            };
            let mut target = if pit.lane_m >= self.limit_start_m - 3.0 && pit.lane_m <= self.limit_end_m {
                js::min(v_entry, limit_ms)
            } else {
                v_entry
            };
            // Box stopping envelope + safe overshoot stop guard
            if to_box <= 0.3 {
                force_stop = true;
                target = 0.0;
            } else {
                let v_box = (2.0 * BOX_DECEL_MS2 * js::max(0.0, to_box - 0.1)).sqrt();
                let v_box = if to_box > 0.45 { js::max(0.65, v_box) } else { v_box };
                target = js::min(target, v_box);
            }
            target
        } else {
            // Leaving (state 4): hold speed limit until `limit_end_m`, then accelerate smoothly to rejoin
            if pit.lane_m < self.limit_end_m {
                limit_ms
            } else {
                EXIT_SPEED_MS
            }
        };

        // Respect FieldCommand speed cap (including cap_ms == 0 pit-exit traffic hold!)
        if field_cap_ms.is_finite() {
            v_target = js::min(v_target, js::max(0.0, field_cap_ms));
        }
        if v_target <= 0.05 {
            force_stop = true;
        }

        if force_stop {
            pit.pedal_i = 0.0;
            pit.throttle = 0.0;
            let abs = ai_abs(&mut pit.abs, w, speed, v.model, dt);
            let clutch = (speed < 0.8).then_some(1.0);
            return VehicleInputs {
                throttle: 0.0,
                brake: 1.0,
                brake_wheel_scale: if speed > 3.0 { Some(abs) } else { None },
                clutch,
                steer: if pit.steer.is_finite() { pit.steer } else { 0.0 },
                ..VehicleInputs::default()
            };
        }

        // ---- PI speed controller + TC + AI ABS
        let v_err = v_target - speed;
        let pedal_p = 0.55 * v_err;
        let sum = pit.pedal_i + pedal_p;
        if !(sum.abs() >= 1.0 && v_err.signum() == sum.signum()) {
            pit.pedal_i = js::clamp(pit.pedal_i + v_err * 0.8 * dt, -1.0, 1.0);
        }
        let pedal = js::clamp(pit.pedal_i + pedal_p, -1.0, 1.0);

        // Smooth throttle pull-away (gentle while turning sharply out of a pit box)
        let steer_cap = 1.0 - 0.5 * js::clamp((pit.steer.abs() - 0.25) / 0.75, 0.0, 1.0);
        let raw_throttle = js::min(js::max(0.0, pedal), steer_cap);
        let throttle = js::min(raw_throttle, pit.throttle + 2.5 * dt);
        pit.throttle = throttle;
        let brake = js::max(0.0, -pedal);

        let [dl_w, dr_w] = v.driven_wheels;
        let spin = if speed > 0.5 { js::max(w[dl_w].slip_ratio, w[dr_w].slip_ratio) } else { 0.0 };
        pit.tc = if spin > PIT_TC_SPIN { js::max(0.15, pit.tc - 12.0 * dt) } else { js::min(1.0, pit.tc + 4.0 * dt) };
        let abs = ai_abs(&mut pit.abs, w, speed, v.model, dt);
        let select_gear = (v.gear <= 0 && throttle > 0.05).then_some(1);

        VehicleInputs {
            throttle: throttle * pit.tc,
            brake: if brake.is_finite() { brake } else { 0.0 },
            brake_wheel_scale: if brake > 0.0 && speed > 3.0 { Some(abs) } else { None },
            select_gear,
            steer: if pit.steer.is_finite() { pit.steer } else { 0.0 },
            ..VehicleInputs::default()
        }
    }

    /// Digests this pit lane into `h` (only called when loaded).
    pub(super) fn digest(&self, h: &mut Sha256) {
        for x in [self.entry_s, self.exit_s, self.leave_m, self.rejoin_m, self.limit_kmh, self.limit_start_m, self.limit_end_m, self.length_m] {
            h.update(x.to_bits().to_le_bytes());
        }
        h.update((self.path.len() as u64).to_le_bytes());
        for p in &self.path {
            for x in [p.m, p.x, p.y, p.z] {
                h.update(x.to_bits().to_le_bytes());
            }
        }
        h.update((self.boxes.len() as u64).to_le_bytes());
        for b in &self.boxes {
            for x in [b.x, b.y, b.z, b.yaw_rad, b.lane_m, b.offset_m] {
                h.update(x.to_bits().to_le_bytes());
            }
        }
    }
}

impl SimWorld {
    /// The loaded pit lane, if any.
    #[must_use]
    pub fn pit_lane(&self) -> Option<&PitLane> {
        self.pit_lane.as_deref()
    }

    /// Loads the circuit's pit lane geometry, speed-limit zone, and pit boxes from JSON (`pitLaneJson`).
    ///
    /// # Errors
    /// Invalid JSON, unknown keys, non-finite numbers, invalid intervals or speed limit, fewer than 2 path points,
    /// non-ascending `m`, or negative lengths. On error the existing pit lane is untouched.
    pub fn load_pit_lane_json(&mut self, json: &str) -> Result<(), String> {
        let track_len = self.ai.as_deref().map(|f| f.track.length_m);
        let lane = PitLane::from_json_str(json, track_len)?;
        self.pit_lane = Some(Arc::new(lane));
        for slot in &mut self.slots {
            if slot.pit.in_pit_lane() {
                slot.pit_limiter = false;
            }
            slot.pit.clear();
        }
        Ok(())
    }

    /// Schedules an AI pit stop for grid place `car_idx` into pit box `box_idx` with order JSON
    /// `{"compound": ..., "serviceS": ..., "repair": ..., "fuelKg": ...}`.
    ///
    /// # Errors
    /// Requires V4, a loaded pit lane, a valid spawned non-retired car with an active AI driver, valid `box_idx`,
    /// valid order JSON, and a car not already committed to `InLane` / `InBox` / `Leaving`. On error nothing changes.
    pub fn ai_pit_request(&mut self, car_idx: usize, box_idx: usize, json: &str) -> Result<(), String> {
        if self.physics_model != PhysicsModel::V4 {
            return Err("pit request requires V4".into());
        }
        let Some(lane) = self.pit_lane.as_deref() else {
            return Err("pit request: no pit lane loaded".into());
        };
        let k = self.slot_index(car_idx).map_err(|e| e.to_string())?;
        let slot = &self.slots[k];
        if slot.vehicle.model != PhysicsModel::V4 {
            return Err("pit request requires a V4 car".into());
        }
        if slot.driver.is_none() {
            return Err(format!("pit request: car {car_idx} has no AI driver"));
        }
        if slot.retired || slot.field.withdrawn {
            return Err(format!("pit request: car {car_idx} is retired"));
        }
        if slot.pit.in_pit_lane() {
            return Err(format!("pit request: car {car_idx} is already in the pit lane"));
        }
        if lane.boxes.is_empty() {
            if box_idx != 0 {
                return Err(format!("pit request: box {box_idx} invalid when pit lane has no boxes (want 0)"));
            }
        } else if box_idx >= lane.boxes.len() {
            return Err(format!("pit request: box {box_idx} is not 0..{}", lane.boxes.len()));
        }
        let order = PitOrder::from_json_str(json)?;

        let slot = &mut self.slots[k];
        if slot.pit.state == PitState::Requested {
            slot.pit.box_idx = box_idx;
            slot.pit.order = Some(order);
        } else {
            slot.pit.clear();
            slot.pit.state = PitState::Requested;
            slot.pit.box_idx = box_idx;
            slot.pit.order = Some(order);
        }
        Ok(())
    }

    /// Cancels a pending pit request (`PitState::Requested` → `PitState::None`) for grid place `car_idx`.
    /// If the car is already in `None` or committed to the pit lane (`InLane` / `InBox` / `Leaving`), returns `Ok(())`
    /// without modifying its state.
    ///
    /// # Errors
    /// Invalid grid slot or no spawned car at `car_idx`.
    pub fn ai_pit_cancel(&mut self, car_idx: usize) -> Result<(), String> {
        let k = self.slot_index(car_idx).map_err(|e| e.to_string())?;
        let slot = &mut self.slots[k];
        if slot.pit.state == PitState::Requested {
            slot.pit.clear();
        }
        Ok(())
    }

    /// Sequential pit-lane state transitions (runs after `place_cars` and before `step_cars`, only when a pit lane is
    /// loaded). Zero heap allocations.
    #[allow(clippy::too_many_lines)]
    pub(super) fn step_pit_lanes(&mut self) {
        let Some(lane) = self.pit_lane.as_ref().map(Arc::clone) else {
            return;
        };
        let track = self.ai.as_deref().map(|f| Arc::clone(&f.track));
        let rules = self.contact_rules;
        let limit_ms = lane.target_limit_ms();
        let release_m = lane.release_m();
        let first_m = lane.path[0].m;
        let entry_scan_min = js::max(first_m, lane.leave_m - 60.0);
        let entry_scan_max = js::min(lane.length_m, lane.leave_m + 80.0);

        for (i, slot) in self.slots.iter_mut().enumerate() {
            slot.pit.approach_cap_ms = f64::INFINITY;
            if slot.retired || slot.field.withdrawn {
                if slot.pit.state != PitState::None {
                    if slot.pit.in_pit_lane() {
                        slot.pit_limiter = false;
                    }
                    slot.pit.clear();
                }
                continue;
            }
            // (a car standing aside waits where it is, its stop with it)
            if rules.as_ref().is_some_and(|r| r.aside(slot.car_index)) {
                continue;
            }

            let pos = slot.vehicle.position;
            let speed = slot.vehicle.speed_ms();
            // What its driver has to corner and brake with in the lane, at its tyres' grip now, less on a wet road and, in
            // V4, on the lane's own rubber
            let wet = slot.driver.as_ref().is_some_and(|d| d.plan.limits.wet.is_some());
            let hands = slot.driver.as_ref().filter(|_| slot.pit.state != PitState::None).map(|d| {
                let rubber = if wet { rubber_grip(&slot.vehicle) } else { 1.0 };
                let road = if slot.vehicle.model == PhysicsModel::V4 { slot.vehicle.wheel_evo_grip.iter().sum::<f64>() / 4.0 } else { 1.0 };
                let (l, grip) = (&d.plan.limits, tyre_condition_grip(&slot.vehicle.wheels).unwrap_or(1.0) * rubber * road);
                [LANE_LATERAL_SHARE * grip * l.lateral(LANE_GRIP_MS, G), LANE_BRAKING_SHARE * grip * l.braking(LANE_GRIP_MS, G)]
            });
            if let (Some([lateral, braking]), PitState::InLane | PitState::Leaving) = (hands, slot.pit.state) {
                slot.pit.approach_cap_ms = lane.bend_cap_ms(slot.pit.lane_m, slot.pit.lane_m - BEND_SPAN_M, lateral, braking, wet);
            }

            match slot.pit.state {
                PitState::None => {}
                PitState::Requested => {
                    let Some(t) = track.as_deref() else {
                        continue;
                    };
                    let len = t.length_m;
                    let entry_s = lane.entry_s.rem_euclid(len);
                    let s = slot.road.s_m;
                    let to_entry = (entry_s - s).rem_euclid(len);
                    let past = (s - entry_s).rem_euclid(len);

                    if to_entry <= ARM_BEFORE_M || past <= MISSED_PAST_M {
                        slot.pit.armed = true;
                    }

                    // Autonomous pre-entry approach guidance (not under page_racecraft)
                    if !slot.field.page_driven && to_entry <= APPROACH_M {
                        let sample_m = js::min(lane.length_m, lane.leave_m + 20.0);
                        let (epx, _, epz, _, _) = lane.point_at(sample_m);
                        let ep = t.project(epx, epz, Some(entry_s));
                        let side = if ep.lateral_m >= 0.0 { 1.0 } else { -1.0 };
                        let road_w = t.at(&t.width, s);
                        let edge_target = side * js::max(1.0, 0.5 * road_w - 2.0);
                        let blend = smoothstep((APPROACH_M - to_entry) / 220.0);
                        if let Some(d) = slot.driver.as_mut() {
                            let line_here = crate::spline::sample_grid(&d.plan.n, s, d.plan.ds) + d.cfg.line_offset_m;
                            let want_bias = js::clamp((edge_target - line_here) * blend, -6.0, 6.0);
                            d.line_bias_m = want_bias;
                        }
                        let dist_to_limit = to_entry + js::max(0.0, lane.limit_start_m - lane.leave_m);
                        slot.pit.approach_cap_ms = (limit_ms * limit_ms + 2.0 * APPROACH_DECEL_MS2 * js::max(0.0, dist_to_limit - 10.0)).sqrt();
                    }

                    // (on a wet road, the page's cars too)
                    if let Some([lateral, braking]) = hands.filter(|_| to_entry <= APPROACH_M && (wet || !slot.field.page_driven)) {
                        let cap = lane.bend_cap_ms(lane.leave_m - to_entry, lane.leave_m, lateral, braking, wet);
                        slot.pit.approach_cap_ms = js::min(slot.pit.approach_cap_ms, cap);
                    }

                    // Check takeover window (`1 -> 2`)
                    let racing_ok = slot.field.hold == HoldMode::Free
                        && slot.driver.is_some()
                        && slot.control.as_ref().is_none_or(|c| c.mode == AiControlMode::Racing);
                    if racing_ok && (to_entry <= TAKEOVER_WINDOW_M || past <= TAKEOVER_WINDOW_M) {
                        let (proj_m, proj_off, dist_m) = lane.project_range(pos.x, pos.z, entry_scan_min, entry_scan_max);
                        if proj_off.abs() <= MAX_ENTRY_OFFSET_M && dist_m <= MAX_ENTRY_DIST_M {
                            let behind = lane.behind_start_m(pos.x, pos.z, proj_m);
                            let room = js::max(8.0, (lane.limit_start_m - proj_m + behind) - 5.0);
                            let needed = (speed * speed - limit_ms * limit_ms) / (2.0 * room);
                            let entry_decel = js::clamp(needed, ENTRY_DECEL_MIN_MS2, ENTRY_DECEL_MAX_MS2);
                            let service_s = slot.pit.order.map_or(0.0, |o| o.service_s);
                            slot.pit.state = PitState::InLane;
                            slot.pit.start_lane_m = proj_m;
                            slot.pit.start_offset_m = proj_off;
                            slot.pit.lane_m = proj_m;
                            slot.pit.offset_m = proj_off;
                            slot.pit.service_left_s = service_s;
                            slot.pit.serviced = false;
                            slot.pit.entry_decel = entry_decel;
                            slot.pit.approach_cap_ms = f64::INFINITY;
                            slot.pit.pedal_i = 0.0;
                            slot.pit.steer = slot.last_steer;
                            slot.pit.throttle = 0.0;
                            slot.pit.tc = 1.0;
                            slot.pit.abs = [1.0; 4];
                            slot.pit_limiter = proj_m >= lane.limit_start_m - 5.0 && proj_m <= lane.limit_end_m;
                            if let Some(f) = self.ai.as_deref_mut() {
                                f.cars[i].lateral_m = f64::INFINITY;
                            }
                            continue;
                        }
                    }

                    // Missed pit entry after being armed (`1 -> 0`)
                    if slot.pit.armed && past > MISSED_PAST_M && past < 0.5 * len {
                        slot.pit.clear();
                    }
                }
                PitState::InLane => {
                    let lo = js::max(first_m, slot.pit.lane_m - 15.0);
                    let hi = js::min(lane.length_m, slot.pit.lane_m + 60.0);
                    let (proj_m, proj_off, _) = lane.project_range(pos.x, pos.z, lo, hi);
                    slot.pit.lane_m = proj_m;
                    slot.pit.offset_m = proj_off;
                    slot.pit_limiter = proj_m >= lane.limit_start_m - 5.0 && proj_m <= lane.limit_end_m;

                    let (box_m, _) = lane.box_target(slot.pit.box_idx);
                    let behind = lane.behind_start_m(pos.x, pos.z, proj_m);
                    let to_box = (box_m - proj_m) + behind;
                    if to_box <= 0.5 && speed < 0.8 {
                        let service_s = slot.pit.order.map_or(0.0, |o| o.service_s);
                        slot.pit.state = PitState::InBox;
                        slot.pit.service_left_s = service_s;
                        slot.pit.serviced = false;
                        slot.pit.pedal_i = 0.0;
                        slot.pit.throttle = 0.0;
                        slot.pit_limiter = true;
                    }
                }
                PitState::InBox => {
                    slot.pit_limiter = true;
                    slot.pit.service_left_s -= FIXED_DT;
                    if slot.pit.service_left_s <= 0.0 {
                        if !slot.pit.serviced
                            && let Some(order) = slot.pit.order
                        {
                            slot.pit.serviced = true;
                            let idx = usize::from(slot.car_index);
                            if order.fuel_kg > 0.0 {
                                slot.fill_v4_tank(slot.vehicle.fuel_mass_kg() + order.fuel_kg);
                            }
                            let compound = slot.vehicle.config.compound_for_slot(order.compound);
                            slot.vehicle.fit_new_tyre_set(compound);
                            self.tyres[idx].compound = Some(order.compound);
                            if order.repair {
                                slot.repair();
                            }
                        }
                        slot.pit.state = PitState::Leaving;
                        slot.pit.pedal_i = 0.0;
                        slot.pit.throttle = 0.0;
                    }
                }
                PitState::Leaving => {
                    let lo = js::max(first_m, slot.pit.lane_m - 15.0);
                    let hi = js::min(lane.length_m, slot.pit.lane_m + 60.0);
                    let (proj_m, proj_off, _) = lane.project_range(pos.x, pos.z, lo, hi);
                    slot.pit.lane_m = proj_m;
                    slot.pit.offset_m = proj_off;
                    slot.pit_limiter = proj_m <= lane.limit_end_m;

                    // Keep hidden from track traffic until near rejoin so track cars don't swerve beside the pit wall
                    if proj_m < lane.rejoin_m - 20.0
                        && let Some(f) = self.ai.as_deref_mut()
                    {
                        f.cars[i].lateral_m = f64::INFINITY;
                    }

                    let past_end = proj_m >= lane.length_m - 0.5 && lane.past_end_m(pos.x, pos.z) >= 0.0;
                    if proj_m >= release_m || past_end {
                        let (steer, throttle) = (slot.pit.steer, slot.pit.throttle);
                        slot.pit.clear();
                        slot.pit_limiter = false;
                        if let Some(c) = slot.control.as_mut() {
                            c.reset();
                        }
                        if let (Some(d), Some(t)) = (slot.driver.as_mut(), track.as_deref()) {
                            d.reset_for_rejoin(t, slot.road.s_m, slot.road.lateral_m, steer, throttle);
                        }
                        slot.watch = FieldWatch::default();
                    }
                }
            }
        }
    }
}
