//! Contact of `VehiclePhysics.ts` with the road and the barriers: the contact patch under each wheel and its climb up
//! an abrupt rise, and the barrier contacts of the car's outline (with `TrackColliderQuery.ts`'s `wallSweep`,
//! `wallCornerContact` and `wallEndInOutline`, which the barriers' query needs).

use lc_math::det64;
use lc_track::walls::TrackWallQuery;
use lc_track::{GroundHit, GroundQuery, query_contact_patch};

use super::helpers::*;
use super::math3d::Vec3;
use super::state::{VehicleEvent, VehiclePhysics};
use super::FIXED_DT;
use crate::body_outline::{OUTLINE_EDGE_STRIDE, write_outline_edges};
use crate::js;
use crate::v4::PhysicsModel;

/// V4, a wheel under the ground ([`VehiclePhysics::raise_sunk_ground`]): how fast the ground held down to it comes up
/// (m/s), as bodywork in the road is brought up (`body_ground.rs`), and the load it lifts with, as a share of what the
/// wheel carries at a steady speed.
const SUNK_RISE_MS: f64 = 0.5;
const SUNK_LOAD_SHARE: f64 = 1.5;
/// A wheel that meets ground again deeper than this (m) in one sub-step was under it: one that falls 4 m onto a road meets
/// it 8 mm deep, the deepest on a clean lap is 13 mm.
const SUNK_TOUCH_M: f64 = 0.05;
/// The most a tyre is pressed at a step it climbs (m past its rim): the hardest kerb at 75 m/s presses one 12 mm past it.
const SUNK_PAST_RIM_M: f64 = 0.025;

/// Floats per wall segment: ax, az, bx, bz, yMin, yMax.
pub const WALL_SEGMENT_STRIDE: usize = 6;
/// The most corners a car's barrier outline has.
pub const WALL_OUTLINE_MAX: usize = 64;
/// The steepest road (the up of its normal, 60°) a barrier's response follows.
const WALL_ROAD_MIN_UP: f64 = 0.5;
/// A face passing this close (m) to a wall's end meets it there.
const JOINT_TOLERANCE_M: f64 = 0.06;

/// `WallQuery`: barrier walls as vertical 2D segments (an XZ footprint and a height range).
pub trait WallQuery {
    /// `WALL_SEGMENT_STRIDE` floats per segment.
    fn segments(&self) -> &[f32];
    /// Ids of the segments passing within `radius` of (x, z), written to `out`; how many (at most `out.len()`).
    fn near(&self, x: f64, z: f64, radius: f64, out: &mut [i32]) -> usize;
    /// `near` answers from its arguments alone, never from earlier queries.
    fn stateless(&self) -> bool {
        false
    }
}

impl WallQuery for TrackWallQuery {
    fn segments(&self) -> &[f32] {
        TrackWallQuery::segments(self)
    }
    fn near(&self, x: f64, z: f64, radius: f64, out: &mut [i32]) -> usize {
        TrackWallQuery::near(self, x, z, radius, out)
    }
    fn stateless(&self) -> bool {
        true
    }
}

/// `WallHit`: depth past the wall face (m) and the unit XZ normal back out of it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct WallHit {
    pub depth: f64,
    pub nx: f64,
    pub nz: f64,
}

/// `WallEndHit`: a wall's end or corner inside a car's outline, as [`WallHit`], and where it is.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct WallEndHit {
    pub depth: f64,
    pub nx: f64,
    pub nz: f64,
    pub x: f64,
    pub z: f64,
}

#[inline]
fn seg_at(seg: &[f32], i: usize) -> f64 {
    f64::from(seg[i])
}

/// `wallCornerContact`: a corner of a car's barrier outline at (px, py, pz) against the segments `ids[..count]`, the
/// car's centre at (cg_x, cg_z) and the corner at (from_x, from_z) at the start of the sub-step. The normal points back
/// toward the centre's side; the depth behind the face, 0 when clear.
#[allow(clippy::too_many_arguments)]
pub fn wall_corner_contact(
    walls: &dyn WallQuery,
    ids: &[i32],
    count: usize,
    px: f64,
    py: f64,
    pz: f64,
    from_x: f64,
    from_z: f64,
    cg_x: f64,
    cg_z: f64,
    y_slack: f64,
    out: &mut WallHit,
) -> f64 {
    let seg = walls.segments();
    let mut first_entry = f64::INFINITY;
    let (mut entry_depth, mut entry_nx, mut entry_nz) = (0.0, 0.0, 0.0);
    let mut first_on_ray = f64::INFINITY;
    let (mut ray_depth, mut ray_nx, mut ray_nz) = (0.0, 0.0, 0.0);
    let mut ray_behind = false;
    for &id in &ids[..count] {
        let o = id as usize * WALL_SEGMENT_STRIDE;
        if py < seg_at(seg, o + 4) - y_slack || py > seg_at(seg, o + 5) + y_slack {
            continue;
        }
        let ax = seg_at(seg, o);
        let az = seg_at(seg, o + 1);
        let dx = seg_at(seg, o + 2) - ax;
        let dz = seg_at(seg, o + 3) - az;
        let len2 = dx * dx + dz * dz;
        if len2 < 1e-6 {
            continue;
        }
        let mut nx = -dz;
        let mut nz = dx;
        let mut sc = (cg_x - ax) * nx + (cg_z - az) * nz;
        if sc * sc < 1e-8 * len2 {
            continue;
        }
        if sc < 0.0 {
            nx = -nx;
            nz = -nz;
            sc = -sc;
        }
        let sp = (px - ax) * nx + (pz - az) * nz;
        if sp >= 0.0 {
            continue;
        }
        let sf = (from_x - ax) * nx + (from_z - az) * nz;
        if sf >= 0.0 {
            let g = sf / (sf - sp);
            let t = ((from_x + (px - from_x) * g - ax) * dx + (from_z + (pz - from_z) * g - az) * dz) / len2;
            if (0.0..=1.0).contains(&t) {
                if g < first_entry {
                    let inv = 1.0 / len2.sqrt();
                    first_entry = g;
                    entry_depth = -sp * inv;
                    entry_nx = nx * inv;
                    entry_nz = nz * inv;
                }
                continue;
            }
        }
        let f = sc / (sc - sp);
        let t = ((cg_x + (px - cg_x) * f - ax) * dx + (cg_z + (pz - cg_z) * f - az) * dz) / len2;
        if t < 0.0 || t > 1.0 || f >= first_on_ray {
            continue;
        }
        let inv = 1.0 / len2.sqrt();
        first_on_ray = f;
        let tq = ((px - ax) * dx + (pz - az) * dz) / len2;
        ray_behind = (0.0..=1.0).contains(&tq);
        ray_depth = -sp * inv;
        ray_nx = nx * inv;
        ray_nz = nz * inv;
    }
    if first_entry != f64::INFINITY {
        out.depth = entry_depth;
        out.nx = entry_nx;
        out.nz = entry_nz;
    } else if first_on_ray != f64::INFINITY && ray_behind {
        out.depth = ray_depth;
        out.nx = ray_nx;
        out.nz = ray_nz;
    } else {
        out.depth = 0.0;
    }
    out.depth
}

/// `wallEndInOutline`: the deepest end or corner of the segments `ids[..count]` inside a car's convex barrier outline
/// (its `edge_count` edges relative to its centre at (cg_x, cg_z), `radius` bounding it). `out` gets the way to push
/// the car and the end's position; the depth, 0 when none is in.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
pub fn wall_end_in_outline(
    walls: &dyn WallQuery,
    ids: &[i32],
    count: usize,
    cg_x: f64,
    cg_z: f64,
    py: f64,
    edges: &[f64],
    edge_count: usize,
    radius: f64,
    y_slack: f64,
    out: &mut WallEndHit,
) -> f64 {
    let smooth_joint_cos = det64::cos((30.0 * core::f64::consts::PI) / 180.0);
    let seg = walls.segments();
    let r2 = radius * radius;
    out.depth = 0.0;
    for &id in &ids[..count] {
        let o = id as usize * WALL_SEGMENT_STRIDE;
        if py < seg_at(seg, o + 4) - y_slack || py > seg_at(seg, o + 5) + y_slack {
            continue;
        }
        for end in 0..2 {
            let ex = seg_at(seg, o + 2 * end);
            let ez = seg_at(seg, o + 1 + 2 * end);
            let rx = ex - cg_x;
            let rz = ez - cg_z;
            if rx * rx + rz * rz > r2 {
                continue;
            }
            let mut inside = true;
            let mut nearest = f64::NEG_INFINITY;
            let mut nearest_edge = 0;
            for i in 0..edge_count {
                let e = i * OUTLINE_EDGE_STRIDE;
                let d = rx * edges[e] + rz * edges[e + 1] - edges[e + 2];
                if d >= 0.0 {
                    inside = false;
                    break;
                }
                if d > nearest {
                    nearest = d;
                    nearest_edge = i;
                }
            }
            if !inside {
                continue;
            }
            let mut depth = -nearest;
            let mut ux = -edges[nearest_edge * OUTLINE_EDGE_STRIDE];
            let mut uz = -edges[nearest_edge * OUTLINE_EDGE_STRIDE + 1];
            if depth <= out.depth {
                continue;
            }
            let mut faces = 0;
            let mut smooth = true;
            let (mut fx, mut fz, mut sx, mut sz) = (0.0, 0.0, 0.0, 0.0);
            let mut side = 0.0;
            let mut side_dist = -1.0;
            for &jd in &ids[..count] {
                if !smooth {
                    break;
                }
                let oj = jd as usize * WALL_SEGMENT_STRIDE;
                if py < seg_at(seg, oj + 4) - y_slack || py > seg_at(seg, oj + 5) + y_slack {
                    continue;
                }
                let ax = seg_at(seg, oj);
                let az = seg_at(seg, oj + 1);
                let bx = seg_at(seg, oj + 2);
                let bz = seg_at(seg, oj + 3);
                let dx = bx - ax;
                let dz = bz - az;
                let len2 = dx * dx + dz * dz;
                if len2 < 1e-6 {
                    continue;
                }
                let t = js::min(1.0, js::max(0.0, ((ex - ax) * dx + (ez - az) * dz) / len2));
                let gx = ax + t * dx - ex;
                let gz = az + t * dz - ez;
                if gx * gx + gz * gz > JOINT_TOLERANCE_M * JOINT_TOLERANCE_M {
                    continue;
                }
                let len = len2.sqrt();
                let mut tx = dx / len;
                let mut tz = dz / len;
                if faces == 0 {
                    fx = tx;
                    fz = tz;
                } else if (tx * fx + tz * fz).abs() < smooth_joint_cos {
                    smooth = false;
                } else if tx * fx + tz * fz < 0.0 {
                    tx = -tx;
                    tz = -tz;
                }
                sx += tx;
                sz += tz;
                let sc = (cg_x - ax) * -tz + (cg_z - az) * tx;
                if sc.abs() > side_dist {
                    side_dist = sc.abs();
                    side = js::sign(sc);
                }
                faces += 1;
            }
            let sl = js::hypot(sx, sz);
            if faces >= 2 && smooth && sl > 1e-6 && side != 0.0 {
                let wx = (-sz / sl) * side;
                let wz = (sx / sl) * side;
                let mut s = f64::INFINITY;
                for i in 0..edge_count {
                    let e = i * OUTLINE_EDGE_STRIDE;
                    let un = wx * edges[e] + wz * edges[e + 1];
                    if un >= 0.0 {
                        continue;
                    }
                    s = js::min(s, (rx * edges[e] + rz * edges[e + 1] - edges[e + 2]) / un);
                }
                if s <= 3.0 * depth + JOINT_TOLERANCE_M {
                    depth = s;
                    ux = wx;
                    uz = wz;
                }
            }
            if depth <= out.depth {
                continue;
            }
            out.depth = depth;
            out.nx = ux;
            out.nz = uz;
            out.x = ex;
            out.z = ez;
        }
    }
    out.depth
}

/// `wallSweep`: the CG's path from (ax, az) to (bx, bz) against the segments `ids[..count]`: the first face it crosses
/// (its fraction of the path, -1 when none), with the normal back toward the start and the depth past it at the end.
#[allow(clippy::too_many_arguments)]
pub fn wall_sweep(
    walls: &dyn WallQuery,
    ids: &[i32],
    count: usize,
    ax: f64,
    az: f64,
    bx: f64,
    bz: f64,
    py: f64,
    y_slack: f64,
    out: &mut WallHit,
) -> f64 {
    let seg = walls.segments();
    let rx = bx - ax;
    let rz = bz - az;
    let mut best = -1.0;
    for &id in &ids[..count] {
        let o = id as usize * WALL_SEGMENT_STRIDE;
        if py < seg_at(seg, o + 4) - y_slack || py > seg_at(seg, o + 5) + y_slack {
            continue;
        }
        let cx = seg_at(seg, o);
        let cz = seg_at(seg, o + 1);
        let sx = seg_at(seg, o + 2) - cx;
        let sz = seg_at(seg, o + 3) - cz;
        let den = rx * sz - rz * sx;
        if den.abs() < 1e-12 {
            continue;
        }
        let qx = cx - ax;
        let qz = cz - az;
        let u = (qx * sz - qz * sx) / den;
        let v = (qx * rz - qz * rx) / den;
        if u < 0.0 || u > 1.0 || v < 0.0 || v > 1.0 || (best >= 0.0 && u >= best) {
            continue;
        }
        let len = js::hypot(sx, sz);
        let mut nx = -sz / len;
        let mut nz = sx / len;
        if (ax - cx) * nx + (az - cz) * nz < 0.0 {
            nx = -nx;
            nz = -nz;
        }
        best = u;
        out.nx = nx;
        out.nz = nz;
        out.depth = js::max(0.0, -((bx - cx) * nx + (bz - cz) * nz));
    }
    best
}

impl VehiclePhysics {
    /// `queryContactPatch`: the ground under wheel `i`'s contact patch, the enveloped road height and plane normal over
    /// a patch as long as the tyre's deflection chord and as wide as its tread, headed along the road wheel. False when
    /// nothing is under the patch centre.
    pub fn query_contact_patch(&mut self, i: usize, ground: &dyn GroundQuery) -> bool {
        let (ex, ez) = (self.ex, self.ez);
        let ai_lite = self.ai_lite_physics;
        let w = &self.wheels[i];
        let tyre = self.tyre(if w.is_front { 0 } else { 1 });
        let geo = if w.is_front { &tyre.data.front } else { &tyre.data.rear };
        let r0 = geo.radius;
        let width = geo.width;
        let d = js::min(js::max(0.0, w.deflection), r0);
        let half_length = js::max(CONTACT_PATCH_MIN_HALF_LENGTH_M, (d * (2.0 * r0 - d)).sqrt());
        let c = det64::cos(w.steer_rad);
        let s = det64::sin(w.steer_rad);
        let fx = ez.x * c + ex.x * s;
        let fz = ez.z * c + ex.z * s;
        let fl = (fx * fx + fz * fz).sqrt();
        let p = w.hardpoint_world;
        let w = &mut self.wheels[i];
        // AI opponent cars probe at the hub centre alone; on its side or nose-down any car also probes at the hub alone
        if ai_lite || fl < 1e-3 {
            return ground.query(p.x, p.z, p.y + GROUND_PROBE_UP_M, &mut w.ground);
        }
        query_contact_patch(
            ground,
            p.x,
            p.z,
            p.y + GROUND_PROBE_UP_M,
            fx / fl,
            fz / fl,
            half_length,
            TREAD_HALF_WIDTH_SHARE * width,
            r0,
            CONTACT_MAX_SLOPE,
            &mut w.ground,
        )
    }

    /// `climbStep`: a tyre meets an abrupt rise along its contact arc: the contact height climbs at most
    /// travel·√(d / 2R) per step instead of jumping. Gentle grades and drops pass straight through.
    pub fn climb_step(&mut self, i: usize, h: f64) {
        let r0 = {
            let w = &self.wheels[i];
            let tyre = self.tyre(if w.is_front { 0 } else { 1 });
            if w.is_front { tyre.data.front.radius } else { tyre.data.rear.radius }
        };
        let v4 = self.model == PhysicsModel::V4;
        let was = self.wheels[i].contact_y;
        if v4 {
            let w = &self.wheels[i];
            let under = was.is_nan() && w.ground.height - (w.hub_y - r0) > SUNK_TOUCH_M;
            if (under || self.v4.sunk[i]) && self.raise_sunk_ground(i, r0, h) {
                return;
            }
        }
        let w = &mut self.wheels[i];
        let g = &mut w.ground;
        let rise = g.height - w.contact_y;
        // Nothing to climb when the tyre is already clear of the new surface (or was airborne)
        if rise.is_nan() || rise <= 0.0 || w.hub_y - r0 >= g.height {
            w.contact_y = g.height;
            return;
        }
        let travel = js::hypot(w.hardpoint_vel.x, w.hardpoint_vel.z) * h;
        let d = js::min(rise, r0);
        let allowed = js::max(js::max(travel * 0.25, travel * (d / (2.0 * r0)).sqrt()), STEP_CLIMB_MIN_M);
        w.contact_y = if rise > allowed { w.contact_y + allowed } else { g.height };
        g.height = w.contact_y;
        if v4 && rise > allowed {
            // V4: a step higher than the tyre can take: it pushes no harder, and the wheel goes on under the ground
            // (never a fall: a car that lands on the flat or on a slope climbs no step)
            let deepest = self.wheels[i].hub_y - r0 + self.sunk_most_m(i, r0);
            let w = &mut self.wheels[i];
            if w.contact_y > deepest {
                self.v4.sunk[i] = true;
                w.contact_y = js::min(deepest, was);
                w.ground.height = w.contact_y;
            }
        }
    }

    /// V4: the most a step can press tyre `i` (m).
    fn sunk_most_m(&self, i: usize, r0: f64) -> f64 {
        let front = self.wheels[i].is_front;
        let data = &self.tyre(if front { 0 } else { 1 }).data;
        r0 - (if front { data.front.rim_radius } else { data.rear.rim_radius }) + SUNK_PAST_RIM_M
    }

    /// V4: a wheel under the ground that should carry it, where no tyre can be: back over ground past the far edge of a
    /// hole in the mesh, over the end of one layer and under another, rolled back onto its treads, at a step it can't
    /// climb. The tyre's spring took the whole depth at once (0.4 m is 200 kN) and threw the car 15 m up. The ground is
    /// held down to the wheel instead and comes up at [`SUNK_RISE_MS`] while the tyre carries less than
    /// [`SUNK_LOAD_SHARE`] of its share of the car's weight and downforce: the car is lifted out gently, and given no more
    /// than that. True while the wheel is held.
    fn raise_sunk_ground(&mut self, i: usize, r0: f64, h: f64) -> bool {
        let most = self.sunk_most_m(i, r0);
        let w = &self.wheels[i];
        let (g, v) = (&w.ground, w.hardpoint_vel);
        let (ground, bottom) = (g.height, w.hub_y - r0);
        // The held ground runs on with the road's own slope
        let was = w.contact_y - (g.nx * v.x + g.nz * v.z) * h / js::max(0.2, g.ny);
        let aero_n = if w.is_front { self.aero_front_n } else { self.aero_down_n - self.aero_front_n };
        let lifting_n = SUNK_LOAD_SHARE * (self.static_corner_load(w.is_front) + 0.5 * js::max(0.0, aero_n));
        let soft = js::min(most, lifting_n / js::max(1.0, self.tyre_vertical_rate(w)));
        let held = if was.is_nan() {
            bottom + soft
        } else {
            let up = if was < bottom + soft { js::min(bottom + soft, was + SUNK_RISE_MS * h) } else { was };
            js::min(js::max(up, bottom), bottom + most)
        };
        self.v4.sunk[i] = ground > held;
        if self.v4.sunk[i] {
            let w = &mut self.wheels[i];
            w.contact_y = held;
            w.ground.height = held;
        }
        self.v4.sunk[i]
    }

    /// `applyWallContacts`: the car's outline (its probes, and the edges between them) against the barriers, from
    /// where it was at the start of the sub-step to where it is now: an impulse with a capped rebound and wall friction
    /// per contact, and the body pushed back out along the contact's normal by its depth. `ground`: the road under the
    /// car, whose tilt V4's response follows ([`VehiclePhysics::wall_road_up`]).
    #[allow(clippy::too_many_lines)]
    pub fn apply_wall_contacts(&mut self, walls: Option<&dyn WallQuery>, ground: &dyn GroundQuery) {
        let was_touching = self.wall_contact_now;
        self.wall_contact_now = false;
        let Some(walls) = walls else { return };
        let prev = self.wall_prev_cg;
        let radius = {
            let p = self.position;
            self.wall_query_radius + js::hypot(p.x - prev.x, p.z - prev.z)
        };
        let n = walls.near(self.position.x, self.position.z, radius, &mut self.wall_ids);
        if n == 0 {
            return;
        }
        let road = self.wall_road_up(ground);
        let mut impact = 0.0f64;
        let mut hit_x = 0.0;
        let mut hit_z = 0.0;
        let mut budget = (WALL_MAX_PUSH_MS * FIXED_DT) / self.active_substeps() as f64;
        let mut hit = WallHit::default();
        let (px, pz, py) = (self.position.x, self.position.z, self.position.y);
        if wall_sweep(walls, &self.wall_ids, n, prev.x, prev.z, px, pz, py, WALL_Y_SLACK_M, &mut hit) >= 0.0 {
            self.wall_contact_now = true;
            self.wall_push(hit.nx, hit.nz, hit.depth + WALL_SKIN_M, road);
            impact = js::max(impact, self.wall_impulse(Vec3::new(0.0, 0.0, 0.0), hit.nx, hit.nz, road));
        }
        for k in 0..self.wall_probe_points.len() {
            let probe = self.wall_probe_points[k];
            let mut r = probe;
            r.apply_quaternion(self.quaternion);
            let mut from = probe;
            from.apply_quaternion(self.wall_prev_quat).add(prev);
            let p = self.position;
            let depth = wall_corner_contact(
                walls,
                &self.wall_ids,
                n,
                p.x + r.x,
                p.y + r.y,
                p.z + r.z,
                from.x,
                from.z,
                p.x,
                p.z,
                WALL_Y_SLACK_M,
                &mut hit,
            );
            if depth <= 0.0 {
                continue;
            }
            self.wall_contact_now = true;
            r.y = 0.0;
            let hit_ms = self.wall_impulse(r, hit.nx, hit.nz, road);
            if hit_ms > impact {
                impact = hit_ms;
                hit_x = probe.x;
                hit_z = probe.z;
            }
            let push = js::min(depth, budget);
            budget -= push;
            self.wall_push(hit.nx, hit.nz, push + WALL_SKIN_M, road);
        }
        // Wall ends and corners between the probes
        let mut edges = [0.0f64; WALL_OUTLINE_MAX * OUTLINE_EDGE_STRIDE];
        self.outline_edges(self.quaternion, &mut edges);
        let edge_count = self.wall_outline.len();
        let mut off = Vec3::new(0.0, self.wall_probe_points[0].y, 0.0);
        off.apply_quaternion(self.quaternion);
        let py = self.position.y + off.y;
        let mut end_hit = WallEndHit::default();
        for _ in 0..WALL_END_PASSES {
            let p = self.position;
            let depth = wall_end_in_outline(
                walls,
                &self.wall_ids,
                n,
                p.x,
                p.z,
                py,
                &edges,
                edge_count,
                self.wall_outline_radius,
                WALL_Y_SLACK_M,
                &mut end_hit,
            );
            if depth <= 0.0 {
                break;
            }
            self.wall_contact_now = true;
            let r = Vec3::new(end_hit.x - p.x, 0.0, end_hit.z - p.z);
            let hit_ms = self.wall_impulse(r, end_hit.nx, end_hit.nz, road);
            if hit_ms > impact {
                impact = hit_ms;
                // The contact point in the body frame
                let mut b = r;
                b.apply_quaternion(self.quaternion.inverted());
                hit_x = b.x;
                hit_z = b.z;
            }
            let push = js::min(depth, budget);
            budget -= push;
            self.wall_push(end_hit.nx, end_hit.nz, push + WALL_SKIN_M, road);
        }
        if self.wall_contact_now {
            self.wall_contact_step = true;
            // A new hit, or a harder one while still scraping along
            if !was_touching {
                self.wall_contact_peak_ms = 0.0;
            }
            let harder = impact >= self.wall_contact_peak_ms + WALL_IMPACT_HARDER_MS;
            self.wall_contact_peak_ms = js::max(self.wall_contact_peak_ms, impact);
            self.wall_impact_step = js::max(self.wall_impact_step, impact);
            if (!was_touching || harder) && impact >= WALL_IMPACT_EVENT_MS {
                self.emit(VehicleEvent::WallImpact { speed_ms: impact, local_x: hit_x, local_z: hit_z });
            }
        }
    }

    /// `outlineEdges`: the outline's edges at attitude `q`, relative to the CG.
    pub fn outline_edges(&self, q: super::math3d::Quat, out: &mut [f64]) {
        let mut corners = [0.0f64; WALL_OUTLINE_MAX * 2];
        let k = self.wall_outline.len();
        for (i, &idx) in self.wall_outline.iter().enumerate() {
            let mut p = self.wall_probe_points[idx];
            p.apply_quaternion(q);
            corners[2 * i] = p.x;
            corners[2 * i + 1] = p.z;
        }
        write_outline_edges(&corners, k, out);
    }

    /// V4: the up of the road the car stands on, where it is not level, for its barrier contacts (a wall stands square
    /// to the road): square to the plane through the ground under its four wheels, or with a wheel off the ground, the
    /// ground's own under the centre of gravity. None on level ground, with no ground there, and on V3.
    fn wall_road_up(&self, ground: &dyn GroundQuery) -> Option<Vec3> {
        if self.model != PhysicsModel::V4 {
            return None;
        }
        let up = if self.wheels.iter().all(|w| w.grounded) {
            let at = |i: usize| {
                let w = &self.wheels[i];
                Vec3::new(w.hardpoint_world.x, w.ground.height, w.hardpoint_world.z)
            };
            // The diagonals: a kerb under one wheel tilts the plane by a degree or two, not by its own slope
            let (mut a, mut b, mut up) = (Vec3::ZERO, Vec3::ZERO, Vec3::ZERO);
            a.sub_vectors(at(3), at(0));
            b.sub_vectors(at(2), at(1));
            up.cross_vectors(a, b);
            if up.y < 0.0 {
                up.multiply_scalar(-1.0);
            }
            up.normalize();
            up
        } else {
            let p = self.position;
            let mut hit = GroundHit::default();
            if !ground.query(p.x, p.z, p.y, &mut hit) {
                return None;
            }
            Vec3::new(hit.nx, hit.ny, hit.nz)
        };
        ((up.x != 0.0 || up.z != 0.0) && up.y > WALL_ROAD_MIN_UP).then_some(up)
    }

    /// The body moved `dist` out of a wall along its horizontal normal. On a road that is not level (`road`, its up) it
    /// keeps its height over the road, and its wheels go with it.
    fn wall_push(&mut self, nx: f64, nz: f64, dist: f64, road: Option<Vec3>) {
        self.position.x += nx * dist;
        self.position.z += nz * dist;
        if let Some(up) = road {
            let rise = -(up.x * (nx * dist) + up.z * (nz * dist)) / up.y;
            self.position.y += rise;
            for w in &mut self.wheels {
                w.hub_y += rise;
            }
        }
    }

    /// `wallImpulse`: the barrier impulse at the lever arm `r` (its x and z) against a wall with normal (nx, nz): the
    /// into-wall speed becomes a capped rebound and wall friction scrubs the sliding speed. The into-wall speed (m/s, 0
    /// when the point is already leaving).
    ///
    /// With `road` none the normal and the lever are level. With the up of a tilted road they lie in its plane: a car
    /// climbing a banking into the wall loses the climb with the rest of its speed into it, the hit turns it only about
    /// the road's normal, and the wheels' own vertical speeds take their share.
    pub fn wall_impulse(&mut self, mut r: Vec3, nx: f64, nz: f64, road: Option<Vec3>) -> f64 {
        let mut n = Vec3::new(nx, 0.0, nz);
        if let Some(up) = road {
            n.add_scaled_vector(up, -n.dot(up)).normalize();
            r.y = -(up.x * r.x + up.z * r.z) / up.y;
        }
        let mut v = Vec3::default();
        v.cross_vectors(self.angular_velocity, r).add(self.velocity);
        let vn = v.dot(n);
        if vn >= 0.0 {
            return 0.0;
        }
        let (velocity_was, spin_was) = (self.velocity, self.angular_velocity);
        let jn = (js::min(WALL_RESTITUTION * -vn, WALL_MAX_REBOUND_MS) - vn) / self.inverse_mass_along(r, n);
        let mut j = n;
        j.multiply_scalar(jn);
        self.apply_impulse_at(j, r);
        v.cross_vectors(self.angular_velocity, r).add(self.velocity);
        v.add_scaled_vector(n, -v.dot(n));
        match road {
            Some(up) => {
                v.add_scaled_vector(up, -v.dot(up));
            }
            None => v.y = 0.0,
        }
        let vt = v.length();
        if vt > 1e-4 {
            v.divide_scalar(vt);
            let jt = js::min(vt / self.inverse_mass_along(r, v), WALL_FRICTION * jn);
            let mut j = v;
            j.multiply_scalar(-jt);
            self.apply_impulse_at(j, r);
        }
        if road.is_some() {
            let (mut dv, mut dw) = (Vec3::ZERO, Vec3::ZERO);
            dv.sub_vectors(self.velocity, velocity_was);
            dw.sub_vectors(self.angular_velocity, spin_was);
            for w in &mut self.wheels {
                let (mut at, mut d) = (Vec3::ZERO, Vec3::ZERO);
                at.sub_vectors(w.hardpoint_world, self.position);
                d.cross_vectors(dw, at).add(dv);
                w.hub_vy += d.y;
            }
        }
        -vn
    }
}
