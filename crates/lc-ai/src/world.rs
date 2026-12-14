//! A race's cars stepped together at 500 Hz: [`SimWorld`] holds up to [`MAX_GRID_CARS`] car slots and runs each
//! fixed step in two phases.
//!
//! 1. **Cars, in parallel** (Rayon with the `parallel` feature, else one after another): each slot reads only its own
//!    state and the shared, read-only ground / barriers / track evolution, and writes only itself (its AI control,
//!    its car, the barrier hit it reports). No shared mutable state, no heap allocation.
//! 2. **Contact, in canonical order** (always sequential): the pairs `(a, b)`, `a < b`, in slot order, as the TS
//!    field's `resolveContacts` walks them: oriented-box impulses with the field's per-frame caps, each car's knock and
//!    damage in that order, then every car's barrier damage and damage effects (`observeDamage`), then the contact
//!    incidents into a fixed ring.
//!
//! Because phase 1 has no cross-slot data flow and phase 2 never depends on scheduling, a step's result is the same
//! bits on any number of threads.
//!
//! What the TS field does on top that needs the track's centreline (not ported): the AI's autopilot and traffic
//! planning, the wake each car sheds (`track-environment.ts`), rubber laid down, the yellow / VSC rules. The caller
//! gives each AI car its driving inputs (the autopilot's command) and, where it has them, the road frame and wake.

use lc_sim::aero_wake::AeroWakeState;
use lc_sim::vehicle::contact::WallQuery;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{VehicleEvent, VehicleInputs, VehiclePhysics};
use lc_track::{FlatGroundQuery, GroundQuery, TrackColliderQuery, TrackEvolution, TrackEvolutionSample, TrackWallQuery};
use sha2::{Digest, Sha256};

use crate::contact_box::{ContactBox, contact_box_of_vehicle};
use crate::control::{AiCarControl, AiControlCarState, KNOCK_LATERAL_MS, KNOCK_WALL_MS, KNOCK_YAW_RADS};
use crate::damage::{
    CarDamage, CarDamageEffects, DamageImpact, DamageLevel, ImpactSource, Mulberry32, damage_seed, race_damage_seed,
    vehicle_wheel_effects, with_damage_wake,
};
use crate::obb::{
    ObbCarState, ObbDeltas, OBB_FRICTION, OBB_RESTITUTION, RigidBodyCollisionCar, apply_obb_deltas, field_contact_dv_cap, field_contact_yaw_cap, fill_obb,
    resolve_car_to_car_obb_collision, world_to_car_local,
};

/// The grid's car cap.
pub const MAX_GRID_CARS: usize = 20;
/// The fixed step (s): 500 Hz.
pub const FIXED_DT: f64 = 0.002;
/// Contact incidents kept (the oldest is overwritten).
pub const INCIDENT_RING: usize = 64;
/// An AI car this damaged is parked (`overall >= 0.85`, no pit lane to fix it).
const WRECKED_OVERALL: f64 = 0.85;

/// The ground the cars drive on.
#[derive(Debug)]
pub enum Ground {
    Flat(FlatGroundQuery),
    Collider(Box<TrackColliderQuery>),
}

impl Ground {
    fn query(&self) -> &dyn GroundQuery {
        match self {
            Self::Flat(g) => g,
            Self::Collider(g) => g.as_ref(),
        }
    }
}

/// Where a car is on the road, for its AI control's reading of a slide and for the track-evolution sample: the
/// road's heading here (rad, three.js yaw: `atan2(tangent.x, tangent.z)`), its curvature (1/m, + right), the car's
/// distance along it and offset across it (m, + right), and the racing line's offset there.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RoadFrame {
    pub heading_rad: f64,
    pub curvature: f64,
    pub s_m: f64,
    pub lateral_m: f64,
    pub racing_line_lat_m: f64,
}

/// A car-to-car contact (`FieldIncident` `contact`): the slots (a < b), the fixed step, and the closing speed.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ContactIncident {
    pub step: u64,
    pub a: u8,
    pub b: u8,
    pub impact_ms: f64,
}

/// One car of the grid.
#[derive(Debug)]
pub struct CarSlot {
    pub vehicle: VehiclePhysics,
    pub contact_box: ContactBox,
    pub damage: CarDamage,
    /// The AI driver's hands; `None` for a player's car.
    pub control: Option<AiCarControl>,
    /// Stepped on the AI-lite levers (two 1 kHz substeps) unless the world runs every car at 2 kHz.
    pub ai_lite: bool,
    /// The car's code (`YOU`, `AIC`, ...): it seeds the damage dice.
    pub car_code: [u8; 4],
    pub retired: bool,
    /// Touched another car in the last step.
    pub contact: bool,
    /// Contacts counted (a new one after 1 s apart from the same car is not tracked here: every touching step).
    pub contact_steps: u32,
    /// The wake the caller handed the car (before the damage's share).
    pub wake: Option<AeroWakeState>,
    pub road: RoadFrame,
    /// No car coming up behind (the field's `clearBehind`): a stopped AI car may rejoin.
    pub clear_behind: bool,
    /// The steer the car was last driven with (`steerAngleNorm`).
    pub last_steer: f64,
    /// The last barrier hit of the step (`speed_ms`, `local_x`, `local_z`).
    wall_hit: Option<(f64, f64, f64)>,
    evolution: TrackEvolutionSample,
}

impl CarSlot {
    /// A slot for `vehicle` (placed by the caller): its box from its own outline, its damage dice from `code`.
    #[must_use]
    pub fn new(vehicle: VehiclePhysics, code: &str, ai: bool, damage_level: DamageLevel) -> Self {
        let contact_box = contact_box_of_vehicle(&vehicle);
        let mut car_code = [0u8; 4];
        for (d, s) in car_code.iter_mut().zip(code.bytes()) {
            *d = s;
        }
        let damage = CarDamage::new(
            damage_level,
            contact_box.half_length_m,
            contact_box.half_width_m,
            Mulberry32::new(damage_seed(code)),
            contact_box.centre_ahead_m,
        );
        Self {
            vehicle,
            contact_box,
            damage,
            control: ai.then(AiCarControl::default),
            ai_lite: ai,
            car_code,
            retired: false,
            contact: false,
            contact_steps: 0,
            wake: None,
            road: RoadFrame::default(),
            clear_behind: true,
            last_steer: 0.0,
            wall_hit: None,
            evolution: TrackEvolutionSample::default(),
        }
    }

    /// `controlState`: what the AI control reads of the car.
    #[must_use]
    pub fn control_state(&self) -> AiControlCarState {
        control_state_of(&self.vehicle, &self.road, self.last_steer)
    }

    /// The car's code as text.
    #[must_use]
    pub fn code(&self) -> &str {
        let n = self.car_code.iter().position(|&b| b == 0).unwrap_or(4);
        core::str::from_utf8(&self.car_code[..n]).unwrap_or("")
    }

    /// Phase 1: one fixed step of this car alone.
    fn step_alone(&mut self, input: &VehicleInputs, full_2khz: bool, env: &VehicleEnv<'_>, evo: Option<(&TrackEvolution, f64, f64)>) {
        self.contact = false;
        self.vehicle.ai_lite_physics = self.ai_lite && !full_2khz;
        if let Some((e, wetness, severity)) = evo {
            let r = self.road;
            e.sample_into(r.s_m, r.lateral_m, r.racing_line_lat_m, wetness, severity, &mut self.evolution);
            self.vehicle.set_track_evolution_sample(Some(&self.evolution));
        }
        let mut vin = *input;
        if let Some(ctl) = self.control.as_mut() {
            let state = control_state_of(&self.vehicle, &self.road, self.last_steer);
            let out = ctl.update(FIXED_DT, &state, self.clear_behind);
            if !out.autopilot {
                vin = VehicleInputs { throttle: out.inputs.throttle, brake: out.inputs.brake, steer: out.inputs.analog_steer, ..VehicleInputs::default() };
            }
        }
        self.last_steer = if vin.steer.is_finite() { vin.steer } else { 0.0 };
        self.vehicle.step(FIXED_DT, &vin, env);
        let mut hit = None;
        self.vehicle.drain_events(|e| {
            if let VehicleEvent::WallImpact { speed_ms, local_x, local_z } = e {
                hit = Some((speed_ms, local_x, local_z));
            }
        });
        self.wall_hit = hit;
    }

    /// `setDamageEffects`: the damage onto the car (its wheels mapped FR, FL, RR, RL → LF, RF, LR, RR) and through
    /// the wake multipliers.
    fn apply_damage_effects(&mut self, e: &CarDamageEffects) {
        let v = &mut self.vehicle;
        (v.damage_grip, v.damage_toe_rad) = vehicle_wheel_effects(e);
        v.damage_power_mult = e.power_mult;
        v.set_aero_wake_state(with_damage_wake(self.wake, Some(e)), Some(self.wake.map_or(1.0, |w| w.drag_multiplier)), e.drag_mult);
    }

    /// `setAeroWakeState`: the wake the car meets (the damage's share kept on top).
    pub fn set_wake(&mut self, wake: Option<AeroWakeState>) {
        self.wake = wake;
        let e = (!self.damage.pristine()).then(|| self.damage.effects());
        self.vehicle.set_aero_wake_state(with_damage_wake(wake, e.as_ref()), Some(wake.map_or(1.0, |w| w.drag_multiplier)), e.map_or(1.0, |d| d.drag_mult));
    }
}

/// The cars of a race and what they drive on.
#[derive(Debug)]
pub struct SimWorld {
    slots: Vec<CarSlot>,
    pub ground: Ground,
    pub walls: Option<TrackWallQuery>,
    pub track_evolution: Option<TrackEvolution>,
    /// Water on the road for the evolution sample (0..1) and the wet severity.
    pub wetness: f64,
    pub wet_severity: f64,
    /// Every car on four 2 kHz substeps (the native sidecar); off, the player's car runs four and the AI-lite cars two.
    pub all_full_2khz: bool,
    steps: u64,
    incidents: [ContactIncident; INCIDENT_RING],
    incident_count: u64,
}

impl SimWorld {
    /// An empty world on `ground`.
    #[must_use]
    pub fn new(ground: Ground, walls: Option<TrackWallQuery>) -> Self {
        Self {
            slots: Vec::with_capacity(MAX_GRID_CARS),
            ground,
            walls,
            track_evolution: None,
            wetness: 0.0,
            wet_severity: 1.0,
            all_full_2khz: false,
            steps: 0,
            incidents: [ContactIncident::default(); INCIDENT_RING],
            incident_count: 0,
        }
    }

    /// Adds a car in the next slot (contact pairs run in slot order); its slot index, or `None` when the grid is full.
    pub fn add_car(&mut self, slot: CarSlot) -> Option<usize> {
        if self.slots.len() >= MAX_GRID_CARS {
            return None;
        }
        self.slots.push(slot);
        Some(self.slots.len() - 1)
    }

    #[must_use]
    pub fn cars(&self) -> &[CarSlot] {
        &self.slots
    }

    pub fn cars_mut(&mut self) -> &mut [CarSlot] {
        &mut self.slots
    }

    /// A race's start (`startRace`'s per-car part): every car's damage repaired and its dice reseeded from the
    /// field's seed and race count, its AI control reset, the contact log cleared.
    pub fn start_race(&mut self, field_seed: u32, race_count: u32) {
        for s in &mut self.slots {
            let seed = race_damage_seed(field_seed, race_count, s.code());
            s.damage.rng = Mulberry32::new(seed);
            s.damage.reset();
            s.vehicle.damage_grip = [1.0; 4];
            s.vehicle.damage_toe_rad = [0.0; 4];
            s.vehicle.damage_power_mult = 1.0;
            let wake = s.wake;
            s.set_wake(wake);
            s.retired = false;
            s.contact = false;
            s.contact_steps = 0;
            if let Some(c) = s.control.as_mut() {
                c.reset();
            }
        }
        self.incident_count = 0;
    }

    /// Fixed steps run.
    #[must_use]
    pub const fn steps(&self) -> u64 {
        self.steps
    }

    /// Contact incidents recorded since the start (the ring keeps the last `INCIDENT_RING`).
    #[must_use]
    pub const fn incident_count(&self) -> u64 {
        self.incident_count
    }

    /// The incidents still in the ring, oldest first.
    pub fn incidents(&self) -> impl Iterator<Item = &ContactIncident> {
        let n = self.incident_count.min(INCIDENT_RING as u64);
        let start = self.incident_count - n;
        #[allow(clippy::cast_possible_truncation)]
        (start..self.incident_count).map(move |i| &self.incidents[(i % INCIDENT_RING as u64) as usize])
    }

    /// One 500 Hz step: every car alone (in parallel), then contact and damage in canonical slot order. `inputs[i]`
    /// drives slot `i` (for an AI car, its autopilot's command, which its control overrides when the driver has lost
    /// the car).
    pub fn step_500hz(&mut self, inputs: &[VehicleInputs; MAX_GRID_CARS]) {
        self.step_cars(inputs);
        self.resolve_contacts();
        self.observe_damage();
        self.steps += 1;
    }

    /// Phase 1.
    fn step_cars(&mut self, inputs: &[VehicleInputs; MAX_GRID_CARS]) {
        let ground = &self.ground;
        let walls = self.walls.as_ref();
        let evo = self.track_evolution.as_ref().map(|e| (e, self.wetness, self.wet_severity));
        let full = self.all_full_2khz;
        let run = |i: usize, slot: &mut CarSlot| {
            let mut env = VehicleEnv::ground(ground.query());
            env.walls = walls.map(|w| w as &dyn WallQuery);
            slot.step_alone(&inputs[i], full, &env, evo);
        };
        #[cfg(feature = "parallel")]
        {
            use rayon::prelude::{IndexedParallelIterator, IntoParallelRefMutIterator, ParallelIterator};
            self.slots.par_iter_mut().enumerate().for_each(|(i, s)| run(i, s));
        }
        #[cfg(not(feature = "parallel"))]
        {
            for (i, s) in self.slots.iter_mut().enumerate() {
                run(i, s);
            }
        }
    }

    /// Phase 2a: `resolveContacts`, pairs in slot order.
    fn resolve_contacts(&mut self) {
        let n = self.slots.len();
        let mut box_a = RigidBodyCollisionCar::default();
        let mut box_b = RigidBodyCollisionCar::default();
        for a in 0..n {
            for b in (a + 1)..n {
                let (left, right) = self.slots.split_at_mut(b);
                let (sa, sb) = (&mut left[a], &mut right[0]);
                let oa = ObbCarState::of(&sa.vehicle);
                let ob = ObbCarState::of(&sb.vehicle);
                // Broad phase in the world: the boxes' reaches, and a car above or below is no contact
                let dx = ob.world_x - oa.world_x;
                let dz = ob.world_z - oa.world_z;
                let reach = sa.contact_box.reach_m + sb.contact_box.reach_m;
                if dx * dx + dz * dz > reach * reach || (ob.world_y - oa.world_y).abs() > 2.0 {
                    continue;
                }
                fill_obb(&oa, &sa.contact_box, &mut box_a);
                fill_obb(&ob, &sb.contact_box, &mut box_b);
                let hit = resolve_car_to_car_obb_collision(&box_a, &box_b, OBB_RESTITUTION, OBB_FRICTION);
                if !hit.collided {
                    continue;
                }
                sa.contact = true;
                sb.contact = true;
                sa.contact_steps += 1;
                sb.contact_steps += 1;
                let yaw_cap = field_contact_yaw_cap(hit.impact_speed_ms);
                let dv_cap = field_contact_dv_cap(hit.impact_speed_ms);
                let state_a = sa.control.is_some().then(|| sa.control_state());
                let state_b = sb.control.is_some().then(|| sb.control_state());
                let da = apply_obb_deltas(&mut sa.vehicle, hit.pos_delta_a, hit.vel_delta_a, hit.yaw_delta_a, dv_cap, yaw_cap);
                after_contact(sa, &box_a, state_a.as_ref(), &da, hit.impact_speed_ms, hit.contact_x, hit.contact_z);
                let db = apply_obb_deltas(&mut sb.vehicle, hit.pos_delta_b, hit.vel_delta_b, hit.yaw_delta_b, dv_cap, yaw_cap);
                after_contact(sb, &box_b, state_b.as_ref(), &db, hit.impact_speed_ms, hit.contact_x, hit.contact_z);
                if hit.impact_speed_ms > 0.5 {
                    #[allow(clippy::cast_possible_truncation)]
                    let k = (self.incident_count % INCIDENT_RING as u64) as usize;
                    #[allow(clippy::cast_possible_truncation)]
                    let rec = ContactIncident { step: self.steps, a: a as u8, b: b as u8, impact_ms: hit.impact_speed_ms };
                    self.incidents[k] = rec;
                    self.incident_count += 1;
                }
            }
        }
    }

    /// Phase 2b: `observeDamage` + `applyDamage` per car in slot order.
    fn observe_damage(&mut self) {
        for slot in &mut self.slots {
            if let Some((speed_ms, local_x, local_z)) = slot.wall_hit.take() {
                if speed_ms >= KNOCK_WALL_MS {
                    let state = slot.control_state();
                    if let Some(c) = slot.control.as_mut() {
                        c.knock(&state, false);
                    }
                }
                let _ = slot.damage.register_impact(&DamageImpact { local_x, local_z, speed_ms, source: ImpactSource::Wall });
            }
            if slot.damage.pristine() {
                continue;
            }
            let e = slot.damage.effects();
            slot.apply_damage_effects(&e);
            let wrecked = slot.control.is_some() && slot.damage.overall() >= WRECKED_OVERALL;
            if (slot.damage.terminal || wrecked) && !slot.retired {
                slot.retired = true;
                if let Some(c) = slot.control.as_mut() {
                    c.retire();
                }
            }
        }
    }

    /// The canonical state digest: every slot's rigid body, wheels, drivetrain, damage and control, then the contact
    /// count, as little-endian bits. Allocates its hex string: call it outside a timed or counted window.
    #[must_use]
    pub fn state_sha256_hex(&self) -> String {
        let mut h = Sha256::new();
        h.update(self.steps.to_le_bytes());
        for s in &self.slots {
            let v = &s.vehicle;
            let mut f = |x: f64| h.update(x.to_bits().to_le_bytes());
            for x in [v.position.x, v.position.y, v.position.z, v.quaternion.x, v.quaternion.y, v.quaternion.z, v.quaternion.w] {
                f(x);
            }
            for x in [v.velocity.x, v.velocity.y, v.velocity.z, v.angular_velocity.x, v.angular_velocity.y, v.angular_velocity.z] {
                f(x);
            }
            for w in &v.wheels {
                for x in [w.omega, w.compression, w.compression_vel, w.slip_ratio, w.slip_angle_rad, w.fx, w.fy, w.fz] {
                    f(x);
                }
            }
            f(f64::from(v.gear));
            f(v.rpm());
            let d = &s.damage;
            for x in [d.front, d.rear, d.left, d.right] {
                f(x);
            }
            for x in d.suspension {
                f(x);
            }
            f(f64::from(u8::from(d.terminal)));
            f(f64::from(s.contact_steps));
            #[allow(clippy::cast_precision_loss)]
            f(s.control.as_ref().map_or(-1.0, |c| c.mode as u8 as f64));
        }
        h.update(self.incident_count.to_le_bytes());
        h.finalize().iter().map(|b| format!("{b:02x}")).collect()
    }
}

/// `controlState` of a car on `road`, last driven with `steer`.
fn control_state_of(v: &VehiclePhysics, road: &RoadFrame, steer: f64) -> AiControlCarState {
    let s = ObbCarState::of(v);
    let (qx, qy, qz, qw) = (s.qx, s.qy, s.qz, s.qw);
    let heading = lc_math::det64::atan2(2.0 * (qx * qz + qw * qy), 1.0 - 2.0 * (qx * qx + qy * qy));
    let err = heading - road.heading_rad;
    AiControlCarState {
        vx_ms: s.vx_ms,
        vy_ms: s.vy_ms,
        yaw_rate_rad_s: s.yaw_rate_rad_s,
        road_yaw_rate_rad_s: s.vx_ms * road.curvature,
        heading_err_rad: lc_math::det64::atan2(lc_math::det64::sin(err), lc_math::det64::cos(err)),
        lateral_m: road.lateral_m,
        steer,
        throttle: v.telemetry.throttle,
        brake: v.telemetry.brake,
    }
}

/// `afterContact`: one car's side of a contact after its deltas went on: a knock big enough startles its driver, and
/// an impact over 1 m/s damages it where it landed.
fn after_contact(slot: &mut CarSlot, b: &RigidBodyCollisionCar, before: Option<&AiControlCarState>, d: &ObbDeltas, impact_ms: f64, cx: f64, cz: f64) {
    if let (Some(ctl), Some(before)) = (slot.control.as_mut(), before) {
        // The lateral part of the speed change, in the car's own frame (left = (fwdZ, −fwdX))
        let dv_lat = (d.dvx * b.fwd_z - d.dvz * b.fwd_x).abs();
        if d.dyaw.abs() > KNOCK_YAW_RADS || dv_lat > KNOCK_LATERAL_MS || impact_ms > 3.0 {
            ctl.knock(before, d.dyaw.abs() > 2.0 * KNOCK_YAW_RADS || dv_lat > 2.0 * KNOCK_LATERAL_MS || impact_ms > 4.0);
        }
    }
    if impact_ms > 1.0 {
        let (lx, lz) = world_to_car_local(cx, cz, b.x, b.z, b.fwd_x, b.fwd_z);
        let _ = slot.damage.register_impact(&DamageImpact { local_x: lx, local_z: lz, speed_ms: impact_ms, source: ImpactSource::Car });
    }
}
