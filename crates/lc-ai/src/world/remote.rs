//! Online: the other players' cars as kinematic bodies against grid cars.
//!
//! Online, each client steps only its own car (and on the host, any local field AI cars); the others are the page's
//! predictions of where their packets put them. The page hands them in once a frame ([`SimWorld::set_remote_cars`]),
//! latched at the start of the next step batch as the field command is. Every step, each body moves on from its latched
//! pose by its velocity and yaw rate (as TS `predictPeer` does with one packet), so a 60 Hz feed neither jumps nor
//! tunnels, and drops out 0.25 s after its data was taken. Contact is the field pairs' own impulse (the boxes, both
//! masses, the same restitution): the local car takes its end, and the body answers with the other until data newer than
//! the hit arrives ([`Pushes`]); the feed's own pose is never moved. The overlap is the local car's half, paced.
//! On top, as for the field's pairs, one incident per contact episode and the damage felt at most every
//! [`super::CONTACT_FEEL_STEPS`] steps, and what one remote may hand each grid slot held to TS's per-frame caps spread
//! over the frame's steps (the turn to V4's sanity limit).
//!
//! On V4, field AI cars also perceive active non-expired remote bodies in phase 0 and resolve OBB contacts against them.

use super::{ContactIncident, FIXED_DT, INCIDENT_RING, MAX_GRID_CARS, PairTouch, PhysicsModel, SimWorld, after_contact, apply_obb_deltas, fill_obb, resolve_car_to_car_obb_collision};
use crate::js;
use crate::obb::{CONTACT_MAX_DV_MS, CONTACT_MAX_POS_M, OBB_FRICTION, OBB_RESTITUTION, ObbCarState, RigidBodyCollisionCar, V4_CONTACT_MAX_DYAW_RADS};
use lc_math::det64;

/// The most remote cars (a room of 20 less this car).
pub const MAX_REMOTE_CARS: usize = 19;
/// `f32`s per remote car in [`SimWorld::set_remote_cars`]: tag, x, y, z, forward x, forward z, vx, vy, vz, yaw rate
/// (rad/s, + turning right, as on the wire), half length, half width, centre ahead (m), mass (kg), yaw inertia
/// (kg m²), age (s).
pub const REMOTE_ENTRY_F32: usize = 16;
/// The `f32`s of a whole feed.
pub const REMOTE_FEED_F32: usize = MAX_REMOTE_CARS * REMOTE_ENTRY_F32;
/// An incident with remote car `k` names it `REMOTE_INCIDENT_BASE + k` (grid places are 0..20).
pub const REMOTE_INCIDENT_BASE: u8 = 32;
/// s: a body's data is used for this long after it was taken, then it is no body.
pub const REMOTE_MAX_AGE_S: f64 = 0.25;

/// One latched feed: each slot's body, if any.
pub type RemoteFeed = [Option<RemoteBody>; MAX_REMOTE_CARS];

/// The most a tag may be: `f32` holds every integer up to 2²⁴ exactly.
const MAX_TAG: f32 = 16_777_215.0;
/// m/s and rad/s: faster is no car (this model's own bounds).
const MAX_SPEED_MS: f64 = 150.0;
const MAX_YAW_RATE_RAD_S: f64 = 10.0;
/// The ranges of a sane box and mass (this model's own).
const HALF_LENGTH_M: (f64, f64) = (0.5, 4.0);
const HALF_WIDTH_M: (f64, f64) = (0.3, 1.5);
const CENTRE_AHEAD_M: f64 = 2.0;
const MASS_KG: (f64, f64) = (50.0, 3000.0);
const YAW_INERTIA_KG_M2: (f64, f64) = (10.0, 10_000.0);
/// m: a body this far outside the AI track's extent (or, with none, this far from the origin) is no car.
const TRACK_MARGIN_M: f64 = 200.0;
const NO_TRACK_EXTENT_M: f64 = 100_000.0;
/// m: no body further from car 0 than this is looked at.
const NEAR_M: f64 = 30.0;

/// TS `resolvePlayerVsRemoteCar`'s constants (`ai-opponents.ts`).
const REMOTE_CONTACT_SLOP_M: f64 = 0.03;
const REMOTE_SLOP_M: f64 = 0.02;
const REMOTE_SEP_RATE_MS: f64 = 1.5;
/// The TS caps (`CONTACT_MAX_*`) are per 60 Hz frame; here each refills at that much per 1/60 s, holding one frame's.
const CAP_FRAMES_PER_S: f64 = 60.0;
/// Steps whose hits on one body are kept as one push, and the pushes kept: together longer than a body's data lives.
const PUSH_STEPS: u64 = 8;
const PUSHES: usize = 24;
/// s: data this much newer than a push ends it even if it doesn't show it. The other world has its own hit when its cars
/// touch, and where each world puts the other's car is good to about a decimetre: 0.1 s at 1 m/s of closing [est].
const PUSH_HOLD_S: f64 = 0.1;

/// One remote car as the page last gave it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RemoteBody {
    /// The page's id for the peer in this slot; a new tag is a new peer, with clean contact state.
    pub tag: u32,
    pub pos: [f64; 3],
    /// Unit forward in (X, Z).
    pub fwd: [f64; 2],
    pub vel: [f64; 3],
    /// rad/s, + turning right (clockwise from above), as on the wire.
    pub yaw_rate_right: f64,
    pub half_length_m: f64,
    pub half_width_m: f64,
    pub centre_ahead_m: f64,
    pub mass_kg: f64,
    pub yaw_inertia_kg_m2: f64,
    /// s since the data was taken, when it was handed in.
    pub age_s: f64,
}

impl RemoteBody {
    /// Where the body is `t` s after its data was taken: moved on by its velocity, its heading turned by its yaw rate
    /// (TS `predictPeer` with one packet: the position by the velocity, the heading about +Y by −yaw rate × t).
    #[must_use]
    pub fn at(&self, t: f64) -> ([f64; 3], [f64; 2]) {
        let pos = [self.pos[0] + self.vel[0] * t, self.pos[1] + self.vel[1] * t, self.pos[2] + self.vel[2] * t];
        let a = -self.yaw_rate_right * t;
        let (s, c) = (det64::sin(a), det64::cos(a));
        // About +Y by a: (x, z) → (x cos a + z sin a, −x sin a + z cos a)
        let fwd = [self.fwd[0] * c + self.fwd[1] * s, -self.fwd[0] * s + self.fwd[1] * c];
        (pos, fwd)
    }

    /// The box the contact solver takes at `t`, with what this world's hits have changed since its data (`p`).
    fn obb(&self, t: f64, p: &PushSum) -> RigidBodyCollisionCar {
        let (pos, f) = self.at(t);
        let (s, c) = (det64::sin(p.turn), det64::cos(p.turn));
        // The heading turns, the velocity is the packet's (the yaw rate turns it within a frame by under a degree)
        RigidBodyCollisionCar {
            x: pos[0] + p.moved[0],
            y: pos[1],
            z: pos[2] + p.moved[1],
            fwd_x: f[0] * c + f[1] * s,
            fwd_z: -f[0] * s + f[1] * c,
            vx: self.vel[0] + p.dv[0],
            vz: self.vel[2] + p.dv[1],
            yaw_rate_rad_s: -self.yaw_rate_right + p.dyaw,
            mass_kg: self.mass_kg,
            yaw_inertia_kg_m2: self.yaw_inertia_kg_m2,
            half_length_m: self.half_length_m,
            half_width_m: self.half_width_m,
            centre_ahead_m: self.centre_ahead_m,
        }
    }

    fn reach_m(&self) -> f64 {
        js::hypot(self.half_length_m + self.centre_ahead_m.abs(), self.half_width_m)
    }
}

/// What this world's hits gave one remote body over [`PUSH_STEPS`] steps from `step`: its end of each impulse, as a
/// speed (m/s, world x and z) and a yaw rate (rad/s, + turning left).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Push {
    /// The steps of its first hit plus one, 0 for none, and of its last.
    step: u64,
    last: u64,
    /// The body's speed by its data at the first hit.
    from: [f64; 2],
    dv: [f64; 2],
    dyaw: f64,
}

/// A body's [`Push`]es, newest over oldest. A hit is one impulse with two ends, and the body's end is only in data the
/// other player's world took after its own side of the hit: until that arrives the body carries it here, or the next step
/// would find it still closing and hit it again, until the local car had all of the closing speed and not its share.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Pushes([Push; PUSHES]);

/// What a body's pushes come to now: its speed and yaw rate, and how far they have moved and turned it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct PushSum {
    dv: [f64; 2],
    dyaw: f64,
    moved: [f64; 2],
    turn: f64,
}

impl Pushes {
    /// A hit at `step` that gave the body, `from` its data's speed, `dv` and `dyaw`.
    fn add(&mut self, step: u64, from: [f64; 2], dv: [f64; 2], dyaw: f64) {
        #[allow(clippy::cast_possible_truncation)]
        let p = &mut self.0[(step / PUSH_STEPS % PUSHES as u64) as usize];
        if p.step == 0 || (p.step - 1) / PUSH_STEPS != step / PUSH_STEPS {
            *p = Push { step: step + 1, from, ..Push::default() };
        }
        p.last = step;
        p.dv = [p.dv[0] + dv[0], p.dv[1] + dv[1]];
        p.dyaw += dyaw;
    }

    /// The pushes that data taken `t` s ago with the body at `vel` doesn't have yet, at `step`: those of older data, and
    /// of data up to [`PUSH_HOLD_S`] newer that doesn't show half of the push.
    fn since(&self, step: u64, t: f64, vel: [f64; 2]) -> PushSum {
        let mut sum = PushSum::default();
        for p in &self.0 {
            if p.step == 0 {
                continue;
            }
            #[allow(clippy::cast_precision_loss)]
            let [ago, last] = [p.step - 1, p.last].map(|s| (step - s) as f64 * FIXED_DT);
            let shown = (vel[0] - p.from[0]) * p.dv[0] + (vel[1] - p.from[1]) * p.dv[1];
            let newer = last > t + 0.5 * FIXED_DT;
            if newer && (last > t + PUSH_HOLD_S || shown > 0.5 * (p.dv[0] * p.dv[0] + p.dv[1] * p.dv[1])) {
                continue;
            }
            sum.dv = [sum.dv[0] + p.dv[0], sum.dv[1] + p.dv[1]];
            sum.dyaw += p.dyaw;
            sum.moved = [sum.moved[0] + p.dv[0] * ago, sum.moved[1] + p.dv[1] * ago];
            sum.turn += p.dyaw * ago;
        }
        sum
    }
}

/// What one remote may still hand car 0: position (m), speed (m/s), yaw rate (rad/s).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Budget {
    pos: f64,
    dv: f64,
    dyaw: f64,
}

impl Budget {
    const FULL: Self = Self { pos: CONTACT_MAX_POS_M, dv: CONTACT_MAX_DV_MS, dyaw: V4_CONTACT_MAX_DYAW_RADS };

    fn refill(&mut self) {
        let k = CAP_FRAMES_PER_S * FIXED_DT;
        self.pos = js::min(CONTACT_MAX_POS_M, self.pos + CONTACT_MAX_POS_M * k);
        self.dv = js::min(CONTACT_MAX_DV_MS, self.dv + CONTACT_MAX_DV_MS * k);
        self.dyaw = js::min(V4_CONTACT_MAX_DYAW_RADS, self.dyaw + V4_CONTACT_MAX_DYAW_RADS * k);
    }
}

/// The remote cars: the feed waiting for the next batch, the latched bodies and each grid/remote pair's contact state.
#[derive(Clone, Debug, PartialEq)]
pub struct RemoteCars {
    pending: Option<RemoteFeed>,
    bodies: RemoteFeed,
    /// The step the bodies were latched at.
    latched_step: u64,
    touch: [[PairTouch; MAX_REMOTE_CARS]; MAX_GRID_CARS],
    budget: [[Budget; MAX_REMOTE_CARS]; MAX_GRID_CARS],
    pushes: [Pushes; MAX_REMOTE_CARS],
}

impl Default for RemoteCars {
    fn default() -> Self {
        Self {
            pending: None,
            bodies: [None; MAX_REMOTE_CARS],
            latched_step: 0,
            touch: [[PairTouch::default(); MAX_REMOTE_CARS]; MAX_GRID_CARS],
            budget: [[Budget::FULL; MAX_REMOTE_CARS]; MAX_GRID_CARS],
            pushes: [Pushes::default(); MAX_REMOTE_CARS],
        }
    }
}

impl RemoteCars {
    /// The latched bodies (a slot with none is `None`).
    #[must_use]
    pub fn bodies(&self) -> &RemoteFeed {
        &self.bodies
    }

    /// The step at which [`Self::bodies`] was latched.
    #[must_use]
    pub(super) const fn latched_step(&self) -> u64 {
        self.latched_step
    }

    fn latch(&mut self, bodies: &RemoteFeed, step: u64) {
        for (k, b) in bodies.iter().enumerate() {
            // A new peer in the slot (or the slot emptied): clean contact state for every grid place
            if b.map(|b| b.tag) != self.bodies[k].map(|b| b.tag) {
                for car_idx in 0..MAX_GRID_CARS {
                    self.touch[car_idx][k] = PairTouch::default();
                    self.budget[car_idx][k] = Budget::FULL;
                }
                self.pushes[k] = Pushes::default();
            }
        }
        self.bodies = *bodies;
        self.latched_step = step;
    }

    pub(super) fn digest(&self, h: &mut sha2::Sha256) {
        use sha2::Digest;
        h.update(self.latched_step.to_le_bytes());
        for (k, b) in self.bodies.iter().enumerate() {
            let Some(b) = b else { continue };
            h.update((k as u64).to_le_bytes());
            h.update(u64::from(b.tag).to_le_bytes());
            for x in [
                b.pos[0], b.pos[1], b.pos[2], b.fwd[0], b.fwd[1], b.vel[0], b.vel[1], b.vel[2], b.yaw_rate_right, b.half_length_m, b.half_width_m,
                b.centre_ahead_m, b.mass_kg, b.yaw_inertia_kg_m2, b.age_s,
            ] {
                h.update(x.to_bits().to_le_bytes());
            }
            let t = &self.touch[0][k];
            for x in [t.last, t.felt, u64::from(t.logged)] {
                h.update(x.to_le_bytes());
            }
            let g = &self.budget[0][k];
            for x in [g.pos, g.dv, g.dyaw] {
                h.update(x.to_bits().to_le_bytes());
            }
            for p in self.pushes[k].0.iter().filter(|p| p.step != 0) {
                h.update(p.step.to_le_bytes());
                h.update(p.last.to_le_bytes());
                for x in [p.from[0], p.from[1], p.dv[0], p.dv[1], p.dyaw] {
                    h.update(x.to_bits().to_le_bytes());
                }
            }
            for car_idx in 1..MAX_GRID_CARS {
                let t = &self.touch[car_idx][k];
                let g = &self.budget[car_idx][k];
                if t.last != 0 || *g != Budget::FULL {
                    h.update((car_idx as u64).to_le_bytes());
                    for x in [t.last, t.felt, u64::from(t.logged)] {
                        h.update(x.to_le_bytes());
                    }
                    for x in [g.pos, g.dv, g.dyaw] {
                        h.update(x.to_bits().to_le_bytes());
                    }
                }
            }
        }
    }
}

fn within(x: f64, (lo, hi): (f64, f64)) -> bool {
    x >= lo && x <= hi
}

/// One entry of a feed made safe: `None` when its tag is 0 or not a whole number in 1..2²⁴, or anything in it is not
/// finite or out of its bounds (an absurd packet is no car, never a push). `extent` is the world's `[min x, min y, min
/// z, max x, max y, max z]` a car may be in.
fn sane_entry(e: &[f32], extent: &[f64; 6]) -> Option<RemoteBody> {
    if e.iter().any(|x| !x.is_finite()) {
        return None;
    }
    let tag = e[0];
    if !(1.0..=MAX_TAG).contains(&tag) || tag.fract() != 0.0 {
        return None;
    }
    let v = |i: usize| f64::from(e[i]);
    let (fx, fz) = (v(4), v(5));
    let fl = js::hypot(fx, fz);
    if !(0.9..=1.1).contains(&fl) {
        return None;
    }
    let pos = [v(1), v(2), v(3)];
    let vel = [v(6), v(7), v(8)];
    let speed = det64::sqrt(vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2]);
    let ok = speed <= MAX_SPEED_MS
        && v(9).abs() <= MAX_YAW_RATE_RAD_S
        && within(v(10), HALF_LENGTH_M)
        && within(v(11), HALF_WIDTH_M)
        && v(12).abs() <= CENTRE_AHEAD_M
        && within(v(13), MASS_KG)
        && within(v(14), YAW_INERTIA_KG_M2)
        && within(v(15), (0.0, REMOTE_MAX_AGE_S))
        && (0..3).all(|i| pos[i] >= extent[i] && pos[i] <= extent[i + 3]);
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    ok.then(|| RemoteBody {
        tag: tag as u32,
        pos,
        fwd: [fx / fl, fz / fl],
        vel,
        yaw_rate_right: v(9),
        half_length_m: v(10),
        half_width_m: v(11),
        centre_ahead_m: v(12),
        mass_kg: v(13),
        yaw_inertia_kg_m2: v(14),
        age_s: v(15),
    })
}

impl SimWorld {
    /// Where a remote car may be: the AI track's extent and [`TRACK_MARGIN_M`] round it, or, with no AI track, a
    /// large box round the origin.
    fn remote_extent(&self) -> [f64; 6] {
        let Some(t) = self.ai.as_deref().map(|f| &*f.track) else {
            return [-NO_TRACK_EXTENT_M, -NO_TRACK_EXTENT_M, -NO_TRACK_EXTENT_M, NO_TRACK_EXTENT_M, NO_TRACK_EXTENT_M, NO_TRACK_EXTENT_M];
        };
        let mut e = [f64::INFINITY, f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        for i in 0..t.n {
            for (a, x) in [t.x[i], t.y[i], t.z[i]].into_iter().enumerate() {
                e[a] = js::min(e[a], x);
                e[a + 3] = js::max(e[a + 3], x);
            }
        }
        for a in 0..3 {
            e[a] -= TRACK_MARGIN_M;
            e[a + 3] += TRACK_MARGIN_M;
        }
        e
    }

    /// The page's remote cars for the next step batch: [`MAX_REMOTE_CARS`] entries of [`REMOTE_ENTRY_F32`] `f32`s, in
    /// slots the page keeps for each peer the whole session. An entry with tag 0, or anything not finite or out of
    /// bounds, is no car in that slot. Latched at the start of the next [`Self::step_sab_image`]; a later call before
    /// then replaces this one.
    ///
    /// # Errors
    /// A feed of another length; nothing changes.
    pub fn set_remote_cars(&mut self, feed: &[f32]) -> Result<(), String> {
        if feed.len() != REMOTE_FEED_F32 {
            return Err(format!("remote cars: {} numbers, not {REMOTE_FEED_F32} ({MAX_REMOTE_CARS} × {REMOTE_ENTRY_F32})", feed.len()));
        }
        let extent = self.remote_extent();
        let mut bodies = [None; MAX_REMOTE_CARS];
        for (k, e) in feed.chunks_exact(REMOTE_ENTRY_F32).enumerate() {
            bodies[k] = sane_entry(e, &extent);
        }
        self.remote.get_or_insert_with(Box::default).pending = Some(bodies);
        Ok(())
    }

    /// Latches `bodies` now (a replay of [`Self::recorded_remote_cars`], or a headless test).
    pub fn apply_remote_cars(&mut self, bodies: &RemoteFeed) {
        let step = self.steps;
        self.remote.get_or_insert_with(Box::default).latch(bodies, step);
        if let Some(log) = self.remote_log.as_mut() {
            log.push((step, *bodies));
        }
    }

    /// The remote cars as latched, if any were ever given.
    #[must_use]
    pub fn remote_cars(&self) -> Option<&RemoteCars> {
        self.remote.as_deref()
    }

    /// Starts (`true`) or stops recording each latched remote feed as `(step, bodies)`; returns what was recorded.
    pub fn record_remote_cars(&mut self, on: bool) -> Option<Vec<(u64, RemoteFeed)>> {
        if on { self.remote_log.replace(Vec::new()) } else { self.remote_log.take() }
    }

    /// The recording so far.
    #[must_use]
    pub fn recorded_remote_cars(&self) -> Option<&[(u64, RemoteFeed)]> {
        self.remote_log.as_deref()
    }

    /// The step batch's start: the waiting feed, if any, latched.
    pub(super) fn latch_remote_cars(&mut self) {
        if let Some(bodies) = self.remote.as_mut().and_then(|r| r.pending.take()) {
            self.apply_remote_cars(&bodies);
        }
    }

    /// Phase 2a's online half: every eligible spawned car against every remote body, after the field's pairs.
    pub(super) fn resolve_remote_contacts(&mut self) {
        // V3's remote contacts are the page's own (TS `resolvePlayerVsRemoteCar`)
        if self.physics_model != PhysicsModel::V4 {
            return;
        }
        let rules = self.contact_rules;
        let Some(r) = self.remote.as_deref_mut() else { return };
        for row in &mut r.budget {
            for b in row {
                b.refill();
            }
        }
        // The cars have taken this step already, and the bodies must have too: a step behind, a body at 50 m/s is 10 cm
        // back, so the car behind touches it early and the car in front late, after the other world's hit is over
        #[allow(clippy::cast_precision_loss)]
        let since = (self.steps + 1 - r.latched_step) as f64 * FIXED_DT;
        let mut box_a = RigidBodyCollisionCar::default();
        for (slot_pos, slot) in self.slots.iter_mut().enumerate() {
            if slot.retired || slot.field.withdrawn || slot.pit.skips_contacts() {
                continue;
            }
            let car_idx = usize::from(slot.car_index);
            if car_idx >= MAX_GRID_CARS {
                continue;
            }
            for k in 0..MAX_REMOTE_CARS {
                let Some(body) = r.bodies[k] else { continue };
                let t = body.age_s + since;
                if t > REMOTE_MAX_AGE_S || rules.as_ref().is_some_and(|c| c.apart_from_remote(slot.car_index, k)) {
                    continue;
                }
                let ob = body.obb(t, &r.pushes[k].since(self.steps + 1, t, [body.vel[0], body.vel[2]]));
                let oa = ObbCarState::of(&slot.vehicle);
                // Broad phase: the boxes' reaches, and a car above or below is no contact
                let (dx, dz) = (ob.x - oa.world_x, ob.z - oa.world_z);
                let reach = js::min(NEAR_M, slot.contact_box.reach_m + body.reach_m());
                if dx * dx + dz * dz > reach * reach || (ob.y - oa.world_y).abs() > 2.0 {
                    continue;
                }
                fill_obb(&oa, &slot.contact_box, &mut box_a);
                let hit = resolve_car_to_car_obb_collision(&box_a, &ob, OBB_RESTITUTION, OBB_FRICTION);
                // The body is a prediction, good to about a decimetre: an overlap within the slop is no contact
                if !hit.collided || hit.penetration_m <= REMOTE_CONTACT_SLOP_M {
                    continue;
                }
                // This car's half of the overlap, paced; what one remote hands it held to TS's per-frame caps per 1/60 s
                let g = &mut r.budget[car_idx][k];
                let sep = js::min(js::min(js::max(0.0, 0.5 * hit.penetration_m - REMOTE_SLOP_M), REMOTE_SEP_RATE_MS * FIXED_DT), g.pos);
                let pos = [-hit.nx * sep, -hit.nz * sep];
                let dv = js::hypot(hit.vel_delta_a[0], hit.vel_delta_a[1]);
                // One share for the whole impulse, both cars' ends of it
                let kv = if dv > g.dv { g.dv / dv } else { 1.0 };
                let ky = if hit.yaw_delta_a.abs() > g.dyaw { g.dyaw / hit.yaw_delta_a.abs() } else { 1.0 };
                let share = js::min(kv, ky);
                let vel = [hit.vel_delta_a[0] * share, hit.vel_delta_a[1] * share];
                let yaw = hit.yaw_delta_a * share;
                let state = slot.control.is_some().then(|| slot.control_state());
                let d = apply_obb_deltas(&mut slot.vehicle, pos, vel, yaw, CONTACT_MAX_DV_MS, V4_CONTACT_MAX_DYAW_RADS);
                g.pos -= js::hypot(d.dx, d.dz);
                g.dv -= js::hypot(d.dvx, d.dvz);
                g.dyaw -= d.dyaw.abs();
                r.pushes[k].add(self.steps, [body.vel[0], body.vel[2]], [hit.vel_delta_b[0] * share, hit.vel_delta_b[1] * share], hit.yaw_delta_b * share);
                slot.contact = true;
                slot.contact_steps += 1;
                let (record, feel) = r.touch[car_idx][k].touch(self.steps, hit.impact_speed_ms, true);
                if feel {
                    after_contact(slot, &box_a, state.as_ref(), &d, hit.impact_speed_ms, hit.contact_x, hit.contact_z);
                }
                if record {
                    #[allow(clippy::cast_possible_truncation)]
                    let i = (self.incident_count % INCIDENT_RING as u64) as usize;
                    #[allow(clippy::cast_possible_truncation)]
                    let rec = ContactIncident { step: self.steps, a: slot_pos as u8, b: REMOTE_INCIDENT_BASE + k as u8, impact_ms: hit.impact_speed_ms, s_m: slot.road.s_m };
                    self.incidents[i] = rec;
                    self.incident_count += 1;
                }
            }
        }
    }
}
