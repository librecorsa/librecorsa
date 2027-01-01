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
//! With an AI track loaded ([`SimWorld::load_ai_track`]) each step starts with a third, sequential phase 0: every car
//! is placed on the lap in slot order (its distance, offset and speed, into fixed scratch), each car's wake from the
//! cars ahead is set on it (`evaluateAeroWakeDeficit`), and each car's road frame and `clear_behind` are filled in.
//! The autonomous drivers ([`SimWorld::enable_ai_driver`]) then compute their inputs inside phase 1 from that
//! read-only snapshot, so the step stays race-free and thread-count deterministic. Without an AI track nothing of
//! this runs and the step is the one the caller drives (each AI car's command given, the road frame and wake where
//! it has them). Not ported: rubber laid down, the yellow / VSC rules, the marshals moving a stranded car.

use core::fmt;
use std::sync::Arc;

use lc_sim::abi::{
    self, CarPoseFrame, FFB_RING_LEN, HudFrame, InputCommand, RadarEntry, SAB_FFB_RING_OFFSET, SAB_TOTAL_BYTES, TrackSectorEntry,
    TrackSectorFluxBuffer, aero_mode, aero_queue_flag, hud_flag, input_flag, pose_flag, radar_flag,
};
use lc_sim::aero_wake::{AeroWakeState, WakeEmitterCar, evaluate_aero_wake_deficit};
use lc_sim::vehicle::engine_health::EngineHealth;
use lc_sim::config::builtin::{GarageError, GarageTables};
use lc_sim::PhysicsModel;
use lc_sim::serde_json;
use lc_sim::v4::belt::TyreConstruction;
use lc_sim::v4::thermal_v4::tread_condition_grip;
use lc_sim::v4::wake_v4::{LagrangianWakeTrail, WakeEmitterV4, WakeSampleV4, sample_wake_field};
use lc_sim::config::{CarPhysicsConfig, ConfigError, DamperSettingsUnits};
use lc_sim::setup_wire::{ChassisSetup, SetupWireError, decode_chassis_setup_wire};
use lc_sim::sim_realism::{FULL_REALISM, SimRealismFlags};
use lc_sim::vehicle::contact::WallQuery;
use lc_sim::vehicle::step::VehicleEnv;
use lc_sim::vehicle::{CoolingSteps, PerAxle, Vec3, VehicleEvent, VehicleInputs, VehiclePhysics, WheelState};
use lc_sim::wet_tyres::{SLICK_TRAITS, evaluate_wlf_grip_multiplier};
use lc_track::asphalt_thermal::{AsphaltEnv, AsphaltParams, AsphaltThermalGrid};
use lc_track::evolution::{BASELINE_RUBBER, FLUX_SECTORS, best_grip, project_wheels_to_track_s_lat, wetness_from_water};
pub use lc_track::ColliderParts;
use lc_track::{FlatGroundQuery, GroundQuery, SectorFlux64, SurfaceKind, TrackCodecError, TrackColliderQuery, TrackEvolution, TrackEvolutionSample, TrackWallQuery};
use sha2::{Digest, Sha256};

mod field;
mod limits;
mod pit;
mod remote;
mod settled;
mod snapshot;
pub use field::{AI_LINES, DEFAULT_PLAN_GRIP, FieldCar, FieldTargets, HoldMode, contact_severity};
pub use pit::{PitBox, PitCarState, PitLane, PitLanePoint, PitOrder, PitState};
pub use remote::{MAX_REMOTE_CARS, REMOTE_ENTRY_F32, REMOTE_FEED_F32, REMOTE_INCIDENT_BASE, REMOTE_MAX_AGE_S, RemoteBody, RemoteCars, RemoteFeed};
pub use settled::SpawnPlace;
pub use snapshot::{MAX_SNAPSHOT_SLOTS, SnapshotRing};

use crate::circuit::{CircuitRules, DEFAULT_PIT_LIMIT_KMH, OvertakingRules};
use crate::contact_box::{ContactBox, contact_box_of_vehicle};
use crate::control::{AiCarControl, AiControlCarState, AiControlMode, KNOCK_LATERAL_MS, KNOCK_WALL_MS, KNOCK_YAW_RADS};
use crate::driver::{AiDriverConfig, AiDriverState, CarProjection, ROAD_READ_STEPS};
use crate::driver_aids::{DriverAids, DriverAidsConfig, DriverDevices};
use crate::energy_rules::{EnergyButtons, EnergyRules, Lines, RaceControl, judge};
use crate::lap_clock::LapClock;
use crate::fuel::FuelFlow;
use crate::session::{AeroChoice, LiveControls, PitService, RaceSession, TrackSurface, TyreChoice, WeatherSample, apply_low_grip, parse_damage_level};
use crate::planner::DrivePlan;
use crate::spline::AiTrack;
use crate::damage::{
    CarDamage, CarDamageEffects, DamageImpact, DamageLevel, ImpactSource, Mulberry32, STEERING_PULL_THRESHOLD_RAD,
    SteeringPull, damage_seed, race_damage_seed, vehicle_wheel_effects, with_damage_wake,
};
use crate::obb::{
    ObbCarState, ObbDeltas, OBB_FRICTION, OBB_RESTITUTION, RigidBodyCollisionCar, V4_CONTACT_MAX_DYAW_RADS, apply_obb_deltas, field_contact_dv_cap, field_contact_yaw_cap, fill_obb,
    resolve_car_to_car_obb_collision, world_to_car_local,
};

/// The grid's car cap.
pub const MAX_GRID_CARS: usize = 20;
/// The fixed step (s): 500 Hz.
pub const FIXED_DT: f64 = 0.002;
/// The road's temperature (°C) when a V4 world starts its track evolution on its own.
pub const DEFAULT_TRACK_TEMP_C: f64 = 30.0;
/// Contact incidents kept (the oldest is overwritten).
pub const INCIDENT_RING: usize = 64;
/// An AI car this damaged is parked (`overall >= 0.85`, no pit lane to fix it).
const WRECKED_OVERALL: f64 = 0.85;
/// A car this far below the track under it has fallen through the world (launched over a barrier where there is no
/// ground): it is put back (`LOST_BELOW_TRACK_M` of `F12026CarSim`).
pub const LOST_BELOW_TRACK_M: f64 = 15.0;

/// The ground the cars drive on. A collider is shared: worlds on one circuit, and a world's clones, read the same one.
#[derive(Clone, Debug)]
pub enum Ground {
    Flat(FlatGroundQuery),
    Collider(Arc<TrackColliderQuery>),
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
    /// The road's direction here (world x and z; both 0 on a road with no AI track).
    pub tangent: [f64; 2],
    pub curvature: f64,
    pub s_m: f64,
    pub lateral_m: f64,
    pub racing_line_lat_m: f64,
    /// A V4 driven car: its line's own curvature here (1/m, + right), the other bend its AI control may read a slide
    /// against ([`bend_yaw_rate`]). `None` (V3, no driver): the road's alone.
    pub line_curvature: Option<f64>,
}

/// A car's four wheels along the lap and across it (m), as the track evolution orders them: FR, FL, RR, RL.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct WheelsOnRoad {
    s: [f64; 4],
    lat: [f64; 4],
}

/// The vehicle's wheel (LF, RF, LR, RR) in each place of the track evolution's order (FR, FL, RR, RL).
const EVOLUTION_WHEELS: [usize; 4] = [1, 0, 3, 2];

impl WheelsOnRoad {
    /// Each wheel where it stands beside the car (`project_wheels_to_track_s_lat`); by the wheelbase and track where the
    /// road's direction is not known.
    fn of(v: &VehiclePhysics, road: &RoadFrame, lap_m: f64) -> Self {
        let mut out = Self::default();
        let [tx, tz] = road.tangent;
        let known = tx != 0.0 || tz != 0.0;
        let wheels = EVOLUTION_WHEELS.map(|i| known.then_some((v.wheels[i].hardpoint_world.x, v.wheels[i].hardpoint_world.z)));
        let ch = &v.config.chassis;
        let half_track = 0.25 * (ch.track_width_front + ch.track_width_rear);
        project_wheels_to_track_s_lat(
            road.s_m,
            road.lateral_m,
            lap_m,
            (v.position.x, v.position.z),
            (tx, tz),
            (-tz, tx),
            &wheels,
            v.wheelbase_m,
            half_track,
            &mut out.s,
            &mut out.lat,
        );
        out
    }
}

/// The share of its grip a V4 tyre has where the track evolution samples `grip` on a road this wet. The cars' dry grip is
/// fitted to real qualifying laps, driven on a line with its rubber down: that line is the whole of it, and less rubber
/// and marbles each take from it. In the wet the whole of it is on the road that is best there, with less rubber: a
/// polished line takes from it.
pub(crate) fn share_of_best(grip: f64, wetness: f64) -> f64 {
    crate::js::min(1.0, grip / best_grip(wetness))
}

/// Steps two cars must be apart before their next touch is a new contact episode (1 s): one incident is logged per
/// episode, not per step of it. This model's own choice.
pub const EPISODE_CLEAR_STEPS: u64 = 500;

/// m/s: a V4 car lays no rubber slower than this (track-environment.ts `MIN_ROLLING_MS`): one standing on the grid would
/// lay a lap's worth a second.
const ROLLING_MS: f64 = 1.0;

/// m/s: a barrier touch slower than this does not count towards a car's `wall_contact_s` (the TS car's
/// `WALL_CONTACT_MIN_SPEED_MS`).
pub const WALL_CONTACT_MIN_SPEED_MS: f64 = 2.0;

/// Steps between a pair's impacts the cars feel (damage, a knock to their control) within one episode: 8 steps,
/// 16 ms, the TS field's contact pass at 60 frames a second. At 500 Hz every step of a touch rolled the puncture
/// dice and added its damage again; V4 only, so V3 stays the TS's bits. This model's own match of the TS cadence.
pub const CONTACT_FEEL_STEPS: u64 = 8;
/// From this many cars a step's per-car work goes across the pool; below it, it runs on the calling thread.
#[cfg(feature = "parallel")]
const PAR_MIN_CARS: usize = 4;

/// A pair of grid places' contact episode: the last step they touched and the last step the cars felt it (each + 1,
/// 0 never), and whether the episode is logged.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct PairTouch {
    last: u64,
    felt: u64,
    logged: bool,
}

impl PairTouch {
    /// A touch at `step`: whether to log it (the episode's first above 0.5 m/s) and whether the cars feel it.
    fn touch(&mut self, step: u64, impact_ms: f64, v4: bool) -> (bool, bool) {
        if self.last == 0 || step >= self.last - 1 + EPISODE_CLEAR_STEPS {
            self.logged = false;
            self.felt = 0;
        }
        self.last = step + 1;
        // V3 logs every step's touch over 0.5 m/s, as before
        let record = if v4 { !self.logged && impact_ms > 0.5 } else { impact_ms > 0.5 };
        self.logged |= record;
        let feel = !v4 || self.felt == 0 || step >= self.felt - 1 + CONTACT_FEEL_STEPS;
        if feel {
            self.felt = step + 1;
        }
        (record, feel)
    }
}

/// A car-to-car contact (`FieldIncident` `contact`): the slots (a < b), the fixed step, and the closing speed.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ContactIncident {
    pub step: u64,
    pub a: u8,
    pub b: u8,
    pub impact_ms: f64,
    /// Car a's place along the lap (m; 0 without an AI track).
    pub s_m: f64,
}

/// Per-wheel tread-edge track-limit state latched across every 500 Hz V4 step since the last SAB publish.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TrackLimitLatch {
    /// Bits 0..3 (FL, FR, RL, RR): set if that wheel was fully off-track on any step since last publish.
    pub wheel_off_mask: u8,
    /// Set if all 4 wheels were simultaneously off-track (and not in pit lane) on any single step since last publish.
    pub all_four_off: bool,
    /// Max inboard tread distance past the track edge (m) per wheel (FL, FR, RL, RR) since last publish.
    pub wheel_off_m: [f32; 4],
}

/// One car of the grid.
#[derive(Clone, Debug)]
pub struct CarSlot {
    pub vehicle: VehiclePhysics,
    pub contact_box: ContactBox,
    pub damage: CarDamage,
    /// The AI driver's hands; `None` for a player's car.
    pub control: Option<AiCarControl>,
    /// The autonomous driver tracking its plan; `None` for a car the caller drives.
    pub driver: Option<AiDriverState>,
    /// Stepped on the AI-lite levers (two 1 kHz substeps) unless the world runs every car at 2 kHz.
    pub ai_lite: bool,
    /// The car's code (`YOU`, `AIC`, ...): it seeds the damage dice.
    pub car_code: [u8; 4],
    pub retired: bool,
    /// The pit limiter is on (the player's command's `PIT_LIMITER`): the car's speed is held at the lane's limit.
    pub pit_limiter: bool,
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
    /// The car's place on the grid (`0..MAX_GRID_CARS`; 0 is the player's): contact pairs run in this order.
    pub car_index: u8,
    /// The `vehicle_code` it was spawned as.
    pub vehicle_code: u32,
    /// Distance driven since the spawn (m): the car's place along the lap on a road with no AI track.
    pub odometer_m: f64,
    /// The car's lap times on the AI track (the HUD's; nothing in the physics reads them).
    pub lap: LapClock,
    /// The last barrier hit of the step (`speed_ms`, `local_x`, `local_z`).
    wall_hit: Option<(f64, f64, f64)>,
    evolution: TrackEvolutionSample,
    /// Where its wheels were on the road as this step started, for the rubber they take grip from and lay (V4).
    wheels_at: WheelsOnRoad,
    /// The garage's view of the car: its baseline, its tables and the setup on it.
    garage: Option<SlotGarage>,
    /// The player's driver layer (steering assist, rim-rate limit, TC, ABS) on a car the caller drives; `None`: the
    /// car drives on the raw inputs.
    pub aids: Option<Box<DriverAids>>,
    /// The devices of the player's last input frame, which the driver layer reads; `None`: the caller's steer is a
    /// wheel, mouse or touch's.
    pub devices: Option<DriverDevices>,
    /// The car's last sane place on the ground, `[x, y, z, forward x, forward z]` (taken while all four wheels touch it): where
    /// it goes back to when lost on a road with no AI track, and the height it falls from there.
    sane_pose: [f64; 5],
    /// Times the car has been put back after its state blew up or it fell through the world.
    pub recoveries: u32,
    /// Times the marshals have put the car, driven on V4 and stuck, back on the road ([`SimWorld::step_500hz`]).
    pub marshal_recoveries: u32,
    /// s its driver has been on the throttle at a standstill ([`SimWorld::recover_stuck_cars`]).
    stalled_s: f64,
    /// s against a barrier above [`WALL_CONTACT_MIN_SPEED_MS`] since the car was spawned or placed.
    pub wall_contact_s: f64,
    /// What the car burns (its profile's fuel flow).
    pub fuel_flow: FuelFlow,
    /// Its fuel burns (`burnsFuel`: the realism's fuel use or a race's fuel; the session's).
    pub burns_fuel: bool,
    /// What V4 applied to the car at its spawn ([`crate::v4_calibration`]), for the coverage readout.
    pub calibration: crate::v4_calibration::AppliedCalibration,
    /// What the field calls set on the car ([`field`]).
    pub field: FieldCar,
    /// V4 AI pit-stop state ([`pit`]).
    pub pit: PitCarState,
    watch: field::FieldWatch,
    /// The 2026 energy rules the car is driven under on V4 ([`crate::energy_rules`]).
    pub energy: EnergyRules,
    /// V4 per-wheel tread-edge track-limit latch since the last SAB publish.
    pub track_limits: TrackLimitLatch,
}

impl CarSlot {
    /// It burns fuel and has none left.
    fn dry(&self) -> bool {
        self.burns_fuel && self.vehicle.fuel_mass_kg() <= 0.0
    }

    fn fill_v4_tank(&mut self, kg: f64) {
        let g = self.garage.get_or_insert_with(|| SlotGarage { base: SetupBase::of(&self.vehicle.config), tables: None, chassis: ChassisSetup::default(), race_fuel: false });
        let tank = g.tables.unwrap_or(GarageTables::REGISTERED_DEFAULT).fuel_max_kg;
        g.race_fuel = true;
        self.vehicle.set_fuel_mass(kg.min(tank));
        self.vehicle.refresh_static_geometry();
    }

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
        let sane_pose = [vehicle.position.x, vehicle.position.y, vehicle.position.z, vehicle.ez.x, vehicle.ez.z];
        Self {
            vehicle,
            contact_box,
            damage,
            control: ai.then(AiCarControl::default),
            driver: None,
            ai_lite: ai,
            car_code,
            retired: false,
            pit_limiter: false,
            contact: false,
            contact_steps: 0,
            wake: None,
            road: RoadFrame::default(),
            clear_behind: true,
            last_steer: 0.0,
            car_index: 0,
            vehicle_code: 0,
            odometer_m: 0.0,
            lap: LapClock::default(),
            wall_hit: None,
            evolution: TrackEvolutionSample::default(),
            wheels_at: WheelsOnRoad::default(),
            garage: None,
            aids: None,
            devices: None,
            sane_pose,
            recoveries: 0,
            marshal_recoveries: 0,
            stalled_s: 0.0,
            wall_contact_s: 0.0,
            fuel_flow: FuelFlow::default(),
            burns_fuel: false,
            calibration: crate::v4_calibration::AppliedCalibration::default(),
            energy: EnergyRules::default(),
            track_limits: TrackLimitLatch::default(),
            field: FieldCar::default(),
            pit: PitCarState::default(),
            watch: field::FieldWatch::default(),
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

    /// `recoverIfLost`: the integration blew up (a non-finite or impossible state, [`VehiclePhysics::state_is_sane`]) or
    /// the car fell [`LOST_BELOW_TRACK_M`] through the world (below the AI track, or without one below where it last
    /// touched the ground). It goes back on the track, stopped, at its last place
    /// along the lap (the AI track's centre at its last lap distance; on a road without one, the last place and heading
    /// it had on the ground), on the tyres it had where their state is one a tyre can have, and the world steps on. True if it did.
    fn recover_if_lost(&mut self, env: &VehicleEnv<'_>, ai: Option<AiView<'_>>) -> bool {
        let v = &self.vehicle;
        let s = if self.road.s_m.is_finite() { self.road.s_m } else { 0.0 };
        let sane = v.state_is_sane();
        // Below the track under it, or (no AI track) below where it last touched the ground. Never above where it last
        // touched the ground: a ground that lies under the AI track's heights (a world built apart from its track
        // data) is where it was put back, and putting it back there every step (a settle of its springs each) stalled
        // the world
        let floor_y = ai.map_or(self.sane_pose[1], |a| crate::js::min(a.track.world_pos(s, 0.0).1, self.sane_pose[1]));
        let fell = sane && v.position.y < floor_y - LOST_BELOW_TRACK_M;
        if sane && !fell {
            if v.wheels.iter().all(|w| w.grounded) {
                self.sane_pose = [v.position.x, v.position.y, v.position.z, v.ez.x, v.ez.z];
            }
            return false;
        }
        let (x, z, yaw) = if let Some(a) = ai {
            let (x, _, z) = a.track.world_pos(s, 0.0);
            (x, z, a.track.heading_rad(s))
        } else {
            let [x, _, z, fx, fz] = self.sane_pose;
            (x, z, lc_math::det64::atan2(fx, fz))
        };
        self.vehicle.reset(x, z, yaw, 0.0, true, env.ground, env.walls);
        // What steered it carried the blow-up in its integrators: the driver starts again from the centre of the road
        if let Some(d) = self.driver.as_mut() {
            d.start_over();
            if let Some(a) = ai {
                d.hold_lane(a.track, s, 0.0);
            }
        }
        if let Some(c) = self.control.as_mut() {
            c.reset();
        }
        if let Some(a) = self.aids.as_mut() {
            a.reset(&self.vehicle);
        }
        // Where it was put is where it next falls from
        let v = &self.vehicle;
        self.sane_pose = [v.position.x, v.position.y, v.position.z, v.ez.x, v.ez.z];
        self.last_steer = 0.0;
        self.wall_hit = None;
        self.lap.forget_place();
        self.track_limits = TrackLimitLatch::default();
        if self.pit.in_pit_lane() {
            self.pit_limiter = false;
        }
        self.pit.clear();
        self.recoveries += 1;
        true
    }

    /// A car with no flaps that no driver of the sim's has. The page did not always give such a car its place on the lap,
    /// and the laps on the boards were driven that way: an even road takes it as if it had none.
    fn unplaced_on_even_road(&self) -> bool {
        self.driver.is_none() && !self.vehicle.drs_fitted
    }

    /// How far along the lap an even road is read and warmed by this car (its warmth is all there is to read on it).
    fn even_road_s(&self) -> f64 {
        if self.unplaced_on_even_road() { self.odometer_m } else { self.road.s_m }
    }

    /// Phase 1: one fixed step of this car alone.
    #[allow(clippy::too_many_arguments)]
    fn step_alone(
        &mut self,
        input: &VehicleInputs,
        full_2khz: bool,
        env: &VehicleEnv<'_>,
        evo: Option<EvolvingRoad<'_>>,
        ai: Option<AiView<'_>>,
        pit_lane: Option<&PitLane>,
        pit_limit_ms: f64,
    ) {
        self.contact = false;
        self.vehicle.ai_lite_physics = self.ai_lite && !full_2khz;
        if let Some(EvolvingRoad { e, wetness, severity, even }) = evo {
            let r = self.road;
            let s = if even { self.even_road_s() } else { r.s_m };
            e.sample_into(s, r.lateral_m, r.racing_line_lat_m, wetness, severity, &mut self.evolution);
            if even {
                // All of its tyres' grip everywhere on it, and no marbles
                (self.evolution.wheel_grip_multiplier, self.evolution.wheel_marble_level) = ([1.0; 4], [0.0; 4]);
                if let Some(d) = self.driver.as_mut() {
                    d.road_grip = Some(1.0);
                }
            } else if self.vehicle.model == PhysicsModel::V4 {
                // V4: each wheel on the rubber, the marbles and the water under it
                let on = WheelsOnRoad::of(&self.vehicle, &r, e.track_length_m());
                let water = EVOLUTION_WHEELS.map(|i| self.vehicle.wheel_water_depth_mm(i));
                // (a dry wheel beside a wet one is dry, as the tyre has it: `VehiclePhysics::wheel_wetness`)
                let no_film = if water.iter().any(|&mm| mm > 0.0) { 0.0 } else { self.vehicle.wetness };
                e.sample_wheels_into(&on.s, &on.lat, r.racing_line_lat_m, &water, no_film, severity, &mut self.evolution);
                for (g, i) in self.evolution.wheel_grip_multiplier.iter_mut().zip(EVOLUTION_WHEELS) {
                    *g = share_of_best(*g, self.vehicle.wheel_wetness(i));
                }
                self.wheels_at = on;
                // (a driver new or put back on the road reads it at once)
                if let (Some(d), Some(a)) = (self.driver.as_mut(), ai)
                    && (a.reads_road || d.road_grip.is_none())
                {
                    d.read_road(a.track, e, &self.vehicle, r.s_m, severity);
                }
            }
            self.vehicle.set_track_evolution_sample(Some(&self.evolution));
        }
        let mut vin = *input;
        // Only a rear-drive player car can hold its front axle independently. Decide before TC reads the request.
        if vin.burnout {
            let v = &self.vehicle;
            vin.burnout = !self.pit_limiter
                && !self.pit.in_pit_lane()
                && self.driver.is_none()
                && self.control.is_none()
                && v.model == PhysicsModel::V4
                && v.gear == 1
                && v.speed_ms() < lc_sim::vehicle::STANDSTILL_MS
                && v.all_driven_wheels == [2, 3]
                && v.config.e_axle.is_none()
                && vin.brake <= 0.01
                && vin.handbrake.unwrap_or(0.0) <= 0.01;
        }
        // An autonomous driver's speed cap and skill, for its energy
        let (skill, ers_intent) = self.driver.as_ref().map_or((AiDriverConfig::default().skill, None), |d| (d.cfg.skill, d.cfg.ers_intent));
        let mut ai_energy = (self.control.is_some() || self.driver.is_some()).then_some((f64::INFINITY, skill, ers_intent));
        // The page's cap on a driven car's target speed (∞ none: the min leaves the driver's own as it was); a car it
        // holds (on the grid, parked) is on the hold's inputs, its driver and control idle until let go
        let field_cap = crate::js::min(self.field.cap_ms, self.pit.approach_cap_ms);
        let held = self.field.hold_inputs(&self.vehicle);
        if let Some(h) = held {
            vin = h;
        } else if self.pit.in_pit_lane()
            && let Some(lane) = pit_lane
        {
            vin = lane.compute_pit_inputs(&mut self.pit, &self.vehicle, field_cap, FIXED_DT);
        } else if let Some(ctl) = self.control.as_mut() {
            let state = control_state_of(&self.vehicle, &self.road, self.last_steer);
            let out = ctl.update(FIXED_DT, &state, self.clear_behind);
            ai_energy = Some((out.speed_cap_ms, skill, ers_intent));
            if !out.autopilot {
                // Startled, its pedals held as they were for its reaction time: its ABS still works the brake. Spinning
                // or stopped, both feet in, locked: a spinning car sliding on locked wheels goes straight on, and one
                // whose ABS let its wheels roll kept turning (RISE, seed 8: 5.9 m past the edge at lap m 572)
                let brake_wheel_scale = if ctl.mode == AiControlMode::Startled { self.driver.as_mut().and_then(|d| d.held_abs(&self.vehicle, FIXED_DT)) } else { None };
                vin = VehicleInputs {
                    throttle: out.inputs.throttle,
                    brake: out.inputs.brake,
                    brake_wheel_scale,
                    steer: out.inputs.analog_steer,
                    ..VehicleInputs::default()
                };
            } else if let (Some(d), Some(a)) = (self.driver.as_mut(), ai) {
                vin = d.compute_ai_input(a.track, &self.vehicle, a.me, a.cars, crate::js::min(out.speed_cap_ms, field_cap), FIXED_DT);
                vin.drs = Some(ai_flap_press(&self.vehicle, &vin));
            }
        } else if let (Some(d), Some(a)) = (self.driver.as_mut(), ai) {
            vin = d.compute_ai_input(a.track, &self.vehicle, a.me, a.cars, field_cap, FIXED_DT);
            vin.drs = Some(ai_flap_press(&self.vehicle, &vin));
        } else if let Some(aids) = self.aids.as_mut() {
            // The player's own hands: through the driver layer
            let devices = self.devices.unwrap_or(DriverDevices { steer: vin.steer, ..DriverDevices::default() });
            vin = aids.command(&self.vehicle, &vin, &devices, self.last_steer, FIXED_DT);
            aids.drive_downshift(&mut self.vehicle, &vin, FIXED_DT);
            aids.before_step(&self.vehicle);
        }
        self.last_steer = if vin.steer.is_finite() { vin.steer } else { 0.0 };
        // The pit limiter has the last word on the pedals, after the driver layer
        if self.pit_limiter {
            let active_limit_ms = if self.pit.in_pit_lane() {
                pit_lane.map_or(pit_limit_ms, PitLane::hard_limit_ms)
            } else {
                pit_limit_ms
            };
            vin = crate::pit_limiter::speed_limited(&vin, self.vehicle.speed_ms(), active_limit_ms);
        }
        // A dry tank: no power
        if self.dry() {
            vin.ignition_cut = Some(0.0);
        }
        // The 2026 energy rules this step (V4)
        self.energy.apply(&mut self.vehicle, &vin, ai_energy);
        self.vehicle.step(FIXED_DT, &vin, env);
        // (on an even road back to where it last stood, as before; elsewhere to the middle of the road)
        let unplaced = evo.is_some_and(|r| r.even) && self.unplaced_on_even_road();
        if self.recover_if_lost(env, if unplaced { None } else { ai }) {
            return;
        }
        self.observe_track_limits_v4(env.ground, ai.map(|a| a.track));
        // Fuel burnt this step: the car gets lighter step by step
        let fuel = self.vehicle.fuel_mass_kg();
        if self.burns_fuel && fuel > 0.0 {
            let burnt = self.fuel_flow.burn_kg(&self.vehicle, FIXED_DT);
            if burnt > 0.0 {
                self.vehicle.set_fuel_mass(crate::js::max(0.0, fuel - burnt));
            }
        }
        if self.control.is_none()
            && self.driver.is_none()
            && let Some(aids) = self.aids.as_mut()
        {
            aids.after_step(&self.vehicle, FIXED_DT);
        }
        let mut hit = None;
        self.vehicle.drain_events(|e| {
            if let VehicleEvent::WallImpact { speed_ms, local_x, local_z } = e {
                hit = Some((speed_ms, local_x, local_z));
            }
        });
        self.wall_hit = hit;
    }

    /// Evaluates per-wheel tread-edge track limits on this 500 Hz V4 step and latches them into `self.track_limits`.
    fn observe_track_limits_v4(&mut self, ground: &dyn GroundQuery, track: Option<&AiTrack>) {
        let v = &self.vehicle;
        if v.model != PhysicsModel::V4 {
            return;
        }
        let mut mask: u8 = 0;
        let mut off_m = [0.0f32; 4];
        let mut pitlane_wheels: u8 = 0;
        let mut hit = lc_track::GroundHit::default();
        let mut edges = [0.0f64; 4];
        for (i, w) in v.wheels.iter().enumerate() {
            let probe_y = w.hardpoint_world.y + 2.0;
            let centre_hit = if w.grounded {
                w.ground
            } else if ground.query(w.hardpoint_world.x, w.hardpoint_world.z, probe_y, &mut hit) {
                hit
            } else {
                w.ground
            };
            if centre_hit.surface == SurfaceKind::Pitlane {
                pitlane_wheels += 1;
            }
            if centre_hit.props.valid_track {
                continue;
            }
            // Tread-edge grace: a tyre is off only once its whole tread (±0.42 * width) is past the track edge.
            v.tread_edges_xz(i, &mut edges);
            let edge0_valid = ground.query(edges[0], edges[1], probe_y, &mut hit) && hit.props.valid_track;
            let edge1_valid = !edge0_valid && ground.query(edges[2], edges[3], probe_y, &mut hit) && hit.props.valid_track;
            if edge0_valid || edge1_valid {
                continue;
            }
            mask |= 1u8 << i;
            if let Some(track) = track {
                let geo = if w.is_front { &v.tyre(0).data.front } else { &v.tyre(1).data.rear };
                let half_tread = lc_sim::vehicle::TREAD_HALF_WIDTH_SHARE * geo.width;
                let wp = track.project(w.hardpoint_world.x, w.hardpoint_world.z, Some(self.road.s_m));
                let gi = crate::spline::grid_index(wp.s, track.ds, track.n);
                let has_kerb = if wp.lateral_m >= 0.0 { track.kerb_r[gi] != 0 } else { track.kerb_l[gi] != 0 };
                let track_edge_half_width = 0.5 * wp.width + if has_kerb { lc_track::surfaces::KERB_PROFILE_L[4] } else { 0.0 };
                let past = crate::js::max(0.0, (wp.lateral_m.abs() - half_tread) - track_edge_half_width);
                off_m[i] = finite32(past);
            }
        }
        let in_pit = pitlane_wheels >= 2 || self.pit.in_pit_lane() || self.energy.control.pit_lane;
        let all_four = mask == 0x0f && !in_pit;
        self.track_limits.wheel_off_mask |= mask;
        self.track_limits.all_four_off |= all_four;
        for i in 0..4 {
            if off_m[i] > self.track_limits.wheel_off_m[i] {
                self.track_limits.wheel_off_m[i] = off_m[i];
            }
        }
    }

    /// `setDamageEffects`: the damage onto the car (its wheels mapped FR, FL, RR, RL → LF, RF, LR, RR) and through
    /// the wake multipliers.
    fn apply_damage_effects(&mut self, e: &CarDamageEffects) {
        let v = &mut self.vehicle;
        (v.damage_grip, v.damage_toe_rad) = vehicle_wheel_effects(e);
        v.damage_power_mult = e.power_mult;
        v.radiator_block = e.radiator_block;
        v.set_aero_wake_state(with_damage_wake(self.wake, Some(e)), Some(self.wake.map_or(1.0, |w| w.drag_multiplier)), e.drag_mult);
    }

    /// `setAeroWakeState`: the wake the car meets (the damage's share kept on top).
    pub fn set_wake(&mut self, wake: Option<AeroWakeState>) {
        self.wake = wake;
        let e = (!self.damage.pristine()).then(|| self.damage.effects());
        self.vehicle.set_aero_wake_state(with_damage_wake(wake, e.as_ref()), Some(wake.map_or(1.0, |w| w.drag_multiplier)), e.map_or(1.0, |d| d.drag_mult));
    }

    /// A pit stop's repair: the damage and its effects off the car (the radiator cleared), and the car back in the
    /// race if the damage had retired it (its autopilot's control reset). The engine is not repaired: a car whose
    /// engine failed stays out. The damage dice go on as they were.
    fn repair(&mut self) {
        self.damage.reset();
        self.vehicle.damage_grip = [1.0; 4];
        self.vehicle.damage_toe_rad = [0.0; 4];
        self.vehicle.damage_power_mult = 1.0;
        self.vehicle.radiator_block = 0.0;
        let wake = self.wake;
        self.set_wake(wake);
        if self.retired && self.vehicle.engine_health.failed.is_none() {
            self.retired = false;
            if let Some(c) = self.control.as_mut() {
                c.reset();
            }
        }
    }
}

/// The sky over the circuit ([`SimWorld::set_sky`]).
#[derive(Clone, Copy, Debug, PartialEq)]
struct Sky {
    solar_w_m2: f64,
    cloud: f64,
    humidity: f64,
    air_c: f64,
}

/// What the world does for every car, in the coverage readout: the pit limiter holds the lane's limit under the
/// command's `PIT_LIMITER`, and the pose's `IN_PIT` is read from the pit lane's surface.
const WORLD_COVERAGE: &str = r#""pitLimiter":true,"inPit":true"#;

/// The autopilot's flap button (`F12026CarSim.autopilot`): pressed while the flaps may open and are shut, flat out.
fn ai_flap_press(v: &VehiclePhysics, vin: &VehicleInputs) -> bool {
    v.telemetry.drs_available && !v.drs_open && vin.throttle > 0.95
}

/// The live road as a car finds it in phase 1: its evolution, how wet it is and what that costs, and whether it is even
/// ([`SimWorld::road_is_even`]).
#[derive(Clone, Copy)]
struct EvolvingRoad<'a> {
    e: &'a TrackEvolution,
    wetness: f64,
    severity: f64,
    even: bool,
}

/// What a car's driver reads of the field in phase 1: the AI track, every car's place (slot order) and its own slot.
#[derive(Clone, Copy)]
struct AiView<'a> {
    track: &'a AiTrack,
    cars: &'a [CarProjection],
    me: usize,
    /// This is its driver's step to read the road ahead ([`ROAD_READ_STEPS`]).
    reads_road: bool,
}

/// The AI track and phase 0's fixed scratch.
#[derive(Clone, Debug)]
struct AiField {
    /// Shared: a world's clone (a snapshot) does not copy the track
    track: Arc<AiTrack>,
    cars: [CarProjection; MAX_GRID_CARS + MAX_REMOTE_CARS],
    /// Active non-expired remote cars appended into `cars[slots.len()..slots.len() + remote_count]`.
    remote_count: usize,
    emitters: [WakeEmitterCar; MAX_GRID_CARS],
    /// Whether `cars[i].s` is slot `i`'s last place (a hint for its next projection).
    hinted: [bool; MAX_GRID_CARS],
}

/// No car within this far behind (m) coming up faster than [`CLEAR_BEHIND_MS`]: a stopped car may rejoin.
const CLEAR_BEHIND_M: f64 = 150.0;
const CLEAR_BEHIND_MS: f64 = 15.0;

/// The cars of a race and what they drive on. A clone is the whole world as it stands (the collider and the barriers
/// shared, not copied): stepped with the same inputs it goes on as the original does, bit for bit.
#[derive(Clone, Debug)]
pub struct SimWorld {
    slots: Vec<CarSlot>,
    pub ground: Ground,
    pub walls: Option<Arc<TrackWallQuery>>,
    pub track_evolution: Option<TrackEvolution>,
    /// Water on the road for the evolution sample (0..1) and the wet severity.
    pub wetness: f64,
    pub wet_severity: f64,
    /// Every car on four 2 kHz substeps (the native sidecar); off, the player's car runs four and the AI-lite cars two.
    pub all_full_2khz: bool,
    /// Whether every HUD frame carries the start of the state's digest (`state_hash_lo`); off, it reads 0. The digest
    /// covers the whole field, so a host nobody checks it on saves that hash per call. The state itself is the same.
    pub hash_in_hud: bool,
    steps: u64,
    incidents: [ContactIncident; INCIDENT_RING],
    incident_count: u64,
    /// Cars registered at run time by `vehicle_code`, with their garage tables (a later registration of a code
    /// replaces it).
    configs: Vec<(u32, CarPhysicsConfig, GarageTables)>,
    /// The setup each grid place gets (kept for a car spawned later).
    setups: [Option<ChassisSetup>; MAX_GRID_CARS],
    /// The driver layer each grid place gets (kept for a car spawned later); `None`: raw inputs.
    driver_aids: [Option<DriverAidsConfig>; MAX_GRID_CARS],
    /// Standing water on the road (mm).
    water_mm: f64,
    /// The player's FFB samples of the current `step_sab_image` call, oldest first from `ffb_head`.
    ffb: [f32; FFB_RING_LEN],
    ffb_len: usize,
    ffb_head: usize,
    flux: [SectorFlux64; FLUX_SECTORS],
    /// The AI track, when loaded: phase 0 runs and the autonomous drivers drive.
    ai: Option<Box<AiField>>,
    /// The circuit's air for cars spawned from now on (kg/m³); `None` keeps the car's own default.
    air_density: Option<f64>,
    /// The physics cars spawned from now on run (V4 unless set).
    physics_model: PhysicsModel,
    /// V4: each slot's wake trail (slot order), stepped and read only when the world runs V4.
    wake_trails: Box<[LagrangianWakeTrail; MAX_GRID_CARS]>,
    /// The wind over the circuit (m/s, world x and z): every car's air and the wake trails' drift.
    wind_xz: [f64; 2],
    /// The sky over the circuit for the V4 road's heat ([`Self::set_sky`]); `None`: an overcast, sunless sky at the
    /// road's base temperature.
    sky: Option<Sky>,
    /// The road's grip preset and evolution rate ([`Self::set_track_surface_json`]); `None`: natural rubber, real time.
    track_surface: Option<TrackSurface>,
    /// Time trials: the road held at full grip ([`Self::hold_full_grip`]).
    full_grip_held: bool,
    /// The track evolution was started by [`Self::load_ai_track`] for a V4 world (not by the caller): a switch to
    /// V3 drops it again.
    evolution_auto: bool,
    /// The circuit as the cars are told of it (lap, zones, straights, braking points, 2026 energy rules), when loaded.
    circuit: Option<Arc<CircuitRules>>,
    /// Optional V4 sector split gates `[s2_m, s3_m]` along the lap (m), from `CircuitRules::sector_starts_m` or
    /// [`Self::set_sector_gates`].
    sector_gates: Option<[f64; 2]>,
    /// The first grid place whose car finished a lap with a per-lap energy limit and no circuit loaded
    /// ([`Self::lap_energy_without_circuit`]). A diagnostic: nothing reads it back into the physics.
    lap_energy_unreset: Option<u8>,
    /// The overtaking aids each grid place races with (kept for a car spawned later).
    overtaking: [OvertakingRules; MAX_GRID_CARS],
    /// The fuel flow of each registered car (`vehicle_code`), from its envelope's `fuel`.
    fuel_flows: Vec<(u32, FuelFlow)>,
    /// Each registered code's car id (its envelope's `carId`), for [`crate::v4_calibration`], and how its tyres are
    /// built where the envelope says (`tyreConstruction`).
    car_ids: Vec<(u32, Option<String>, Option<TyreConstruction>)>,
    /// The measured limits of registered cars with no table ([`limits`]), and how many were measured.
    own_limits: Vec<limits::OwnLimits>,
    own_limits_measured: u64,
    /// Whether each grid place's fuel burns (kept for a car spawned later).
    fuel_use: [bool; MAX_GRID_CARS],
    /// The session's realism (`setSimRealism`), on every car.
    realism: SimRealismFlags,
    /// Each grid place's weather, tyres, aero package, race session, damage level and cockpit dials
    /// (`crate::session`).
    weather: [Option<WeatherSample>; MAX_GRID_CARS],
    tyres: [TyreChoice; MAX_GRID_CARS],
    aero: [AeroChoice; MAX_GRID_CARS],
    race: [RaceSession; MAX_GRID_CARS],
    /// Race control's calls on each grid place (kept for a car spawned later).
    race_control: [RaceControl; MAX_GRID_CARS],
    damage_levels: [DamageLevel; MAX_GRID_CARS],
    /// Per grid place: whether the engine can be harmed ([`Self::set_engine_wear`]); off.
    engine_wear: [bool; MAX_GRID_CARS],
    live: [LiveControls; MAX_GRID_CARS],
    /// The page's class lines on the AI track and the plans built on them ([`field`]).
    field_lines: field::FieldLines,
    /// Each grid place's racing line while no driver of the sim's has its car ([`Self::set_road_line`]): a line's id, 0
    /// the middle of the road.
    road_line: [u8; MAX_GRID_CARS],
    /// The circuit's pit lane geometry and pit boxes ([`pit`]), shared cheaply across snapshots.
    pit_lane: Option<Arc<PitLane>>,
    /// The last `FieldCommand` latched, and the record of them when one is kept.
    field_cmd_seq: Option<u32>,
    field_cmd_log: Option<Vec<(u64, FieldTargets)>>,
    /// Online: the other players' cars against grid cars ([`remote`]); none until the page first sends them.
    remote: Option<Box<remote::RemoteCars>>,
    /// The record of the remote feeds latched, when one is kept.
    remote_log: Option<Vec<(u64, RemoteFeed)>>,
    /// Each pair of grid places' contact episode (by place, lower first)
    pair_touch: Box<[[PairTouch; MAX_GRID_CARS]; MAX_GRID_CARS]>,
    /// Cars settled for earlier spawns or ahead of the next ([`settled`]), the last used at the end: no part of the race,
    /// shared with a clone of the world
    settled: Vec<Arc<settled::SettledCar>>,
}

impl SimWorld {
    /// An empty world on `ground`.
    #[must_use]
    pub fn new(ground: Ground, walls: Option<TrackWallQuery>) -> Self {
        Self {
            slots: Vec::with_capacity(MAX_GRID_CARS),
            ground,
            walls: walls.map(Arc::new),
            track_evolution: None,
            wetness: 0.0,
            wet_severity: 1.0,
            all_full_2khz: false,
            hash_in_hud: true,
            steps: 0,
            incidents: [ContactIncident::default(); INCIDENT_RING],
            incident_count: 0,
            pair_touch: Box::new([[PairTouch::default(); MAX_GRID_CARS]; MAX_GRID_CARS]),
            configs: Vec::new(),
            setups: [None; MAX_GRID_CARS],
            driver_aids: core::array::from_fn(|_| None),
            water_mm: 0.0,
            ffb: [0.0; FFB_RING_LEN],
            ffb_len: 0,
            ffb_head: 0,
            flux: [SectorFlux64::default(); FLUX_SECTORS],
            ai: None,
            air_density: None,
            physics_model: PhysicsModel::V4,
            wake_trails: Box::new([LagrangianWakeTrail::default(); MAX_GRID_CARS]),
            wind_xz: [0.0; 2],
            sky: None,
            track_surface: None,
            full_grip_held: false,
            evolution_auto: false,
            circuit: None,
            sector_gates: None,
            lap_energy_unreset: None,
            overtaking: [OvertakingRules::None; MAX_GRID_CARS],
            fuel_flows: Vec::new(),
            car_ids: Vec::new(),
            own_limits: Vec::new(),
            own_limits_measured: 0,
            fuel_use: [false; MAX_GRID_CARS],
            realism: FULL_REALISM,
            weather: [None; MAX_GRID_CARS],
            tyres: [TyreChoice::default(); MAX_GRID_CARS],
            aero: [AeroChoice::default(); MAX_GRID_CARS],
            race: [RaceSession::default(); MAX_GRID_CARS],
            race_control: [RaceControl::default(); MAX_GRID_CARS],
            live: [LiveControls::default(); MAX_GRID_CARS],
            damage_levels: [DamageLevel::default(); MAX_GRID_CARS],
            engine_wear: [false; MAX_GRID_CARS],
            field_lines: field::FieldLines::default(),
            road_line: [0; MAX_GRID_CARS],
            pit_lane: None,
            field_cmd_seq: None,
            field_cmd_log: None,
            remote: None,
            remote_log: None,
            settled: Vec::new(),
        }
    }

    /// An empty world on flat ground at y = 0, no barriers: the transport's world until a circuit is loaded. Cars
    /// spawned in it run V4.
    #[must_use]
    pub fn on_flat_ground() -> Self {
        Self::new(Ground::Flat(FlatGroundQuery::new(0.0)), None)
    }

    /// [`Self::on_flat_ground`] running the V3 physics (the TypeScript sim's, bit for bit).
    #[must_use]
    pub fn on_flat_ground_v3() -> Self {
        Self::on_flat_ground().with_physics_model(PhysicsModel::V3)
    }

    /// This world with cars spawned from now on running `model` (see [`Self::set_physics_model`]).
    #[must_use]
    pub fn with_physics_model(mut self, model: PhysicsModel) -> Self {
        self.set_physics_model(model);
        self
    }

    /// Adds a car in the next grid place after the last car's (contact pairs run in that order); its slot index, or
    /// `None` when the grid is full.
    pub fn add_car(&mut self, mut slot: CarSlot) -> Option<usize> {
        let next = self.slots.last().map_or(0, |s| usize::from(s.car_index) + 1);
        if next >= MAX_GRID_CARS {
            return None;
        }
        slot.car_index = u8::try_from(next).ok()?;
        self.slots.push(slot);
        self.forget_projection_hints();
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
            s.vehicle.radiator_block = 0.0;
            // A new race, a sound engine
            s.vehicle.engine_health = Default::default();
            let wake = s.wake;
            s.set_wake(wake);
            s.retired = false;
            s.contact = false;
            s.contact_steps = 0;
            s.track_limits = TrackLimitLatch::default();
            if s.pit.in_pit_lane() {
                s.pit_limiter = false;
            }
            s.pit.clear();
            if let Some(c) = s.control.as_mut() {
                c.reset();
            }
            if let Some(a) = s.aids.as_mut() {
                a.reset(&s.vehicle);
            }
            s.energy.race_started(&mut s.vehicle);
        }
        self.incident_count = 0;
        *self.pair_touch = [[PairTouch::default(); MAX_GRID_CARS]; MAX_GRID_CARS];
        self.start_race_clock();
    }

    /// Starts lap-1 race timing simultaneously for every spawned car at the current sim clock without resetting
    /// damage, dice seeds, or incident logs (for lights-out green-flag timing).
    #[allow(clippy::cast_precision_loss)]
    pub fn start_race_clock(&mut self) {
        let now_s = self.steps as f64 * FIXED_DT;
        let track = self.ai.as_deref().map(|f| &f.track);
        for s in &mut self.slots {
            let initial_progress = track.map_or(f64::NAN, |t| {
                let p = t.project(s.vehicle.position.x, s.vehicle.position.z, None);
                p.s / t.length_m
            });
            s.lap.start_race_lap(now_s, initial_progress);
        }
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
        self.retire_dry_cars();
        self.recover_stuck_cars();
        self.step_field();
        if self.ai.is_some() {
            self.place_cars();
            self.time_laps();
            if self.physics_model == PhysicsModel::V4 {
                self.observe_energy_rules();
            }
        } else if self.track_evolution.is_some() {
            self.place_cars_by_odometer();
        }
        if self.pit_lane.is_some() {
            self.step_pit_lanes();
        }
        if self.physics_model == PhysicsModel::V4 {
            self.step_wakes_v4();
            self.look_at_water();
        }
        self.step_cars(inputs);
        self.resolve_contacts();
        self.resolve_remote_contacts();
        self.observe_damage();
        self.evolve_track();
        self.steps += 1;
    }

    /// Phase 1.
    fn step_cars(&mut self, inputs: &[VehicleInputs; MAX_GRID_CARS]) {
        let ground = &self.ground;
        let walls = self.walls.as_ref();
        let evo = self.track_evolution.as_ref().map(|e| EvolvingRoad { e, wetness: self.wetness, severity: self.wet_severity, even: self.road_is_even() });
        let full = self.all_full_2khz;
        let n = self.slots.len();
        let field = self.ai.as_deref().map(|f| (&f.track, &f.cars[..n + f.remote_count]));
        let pit_lane = self.pit_lane.as_deref();
        let circuit = self.circuit.as_deref();
        let pit_limit_ms = circuit.map_or(DEFAULT_PIT_LIMIT_KMH, |c| c.pit_limit_kmh) / 3.6;
        let v4 = self.physics_model == PhysicsModel::V4;
        let steps = self.steps;
        let trails = &self.wake_trails[..];
        let wetness = self.wetness;
        let run = |i: usize, slot: &mut CarSlot| {
            // V4: each car reads the trails of the others (in slot order, left by `step_wakes_v4`) for its tow, dirty
            // air and cooling, then steps. It reads no other car's slot, so any thread count gives the same bits.
            if v4 {
                let v = &slot.vehicle;
                let w = sample_wake_field(i, [v.position.x, v.position.z], [v.ez.x, v.ez.z], v.speed_ms(), trails, n, wetness);
                slot.vehicle.set_v4_wake(w);
                slot.set_wake(Some(v4_aero_wake(&w)));
            }
            // A car withdrawn from the race stands where it was parked
            if slot.field.withdrawn {
                return;
            }
            let mut env = VehicleEnv::ground(ground.query());
            env.walls = walls.map(|w| w.as_ref() as &dyn WallQuery);
            // Where the car is on the lap: phase 0's place on the AI track, of the position this step starts from
            // (not known without an AI track: no zone, no lap)
            let progress = field.map_or(f64::NAN, |(track, _)| slot.road.s_m / track.length_m);
            let locate = move |_: f64, _: f64| progress;
            let brake_ahead = |s: f64| circuit.map_or(f64::INFINITY, |c| c.brake_ahead_at(s));
            if circuit.is_some() {
                env.locate_progress = Some(&locate);
                env.ers_brake_ahead_at = Some(&brake_ahead);
            }
            // V4's flaps under race control, in a race: shut while the aids are closed, and a DRS zone armed only on the
            // page's verdict at its detection point (a car is told nothing outside a race, nor on V3)
            let control = slot.energy.control;
            let barred = move || control.aids_locked;
            let eligible = move |_: usize| control.detection_ok.unwrap_or(true);
            if v4 && slot.vehicle.in_race {
                env.flaps_barred = Some(&barred);
                env.drs_eligible_at_detection = Some(&eligible);
            }
            let ai = field.map(|(track, cars)| AiView { track, cars, me: i, reads_road: (steps + i as u64) % ROAD_READ_STEPS == 0 });
            slot.step_alone(&inputs[i], full, &env, evo, ai, pit_lane, pit_limit_ms);
        };
        #[cfg(feature = "parallel")]
        if n >= PAR_MIN_CARS {
            use rayon::prelude::{IndexedParallelIterator, IntoParallelRefMutIterator, ParallelIterator};
            self.slots.par_iter_mut().enumerate().for_each(|(i, s)| run(i, s));
            return;
        }
        for (i, s) in self.slots.iter_mut().enumerate() {
            run(i, s);
        }
    }

    /// Phase 2a: `resolveContacts`, pairs in slot order.
    fn resolve_contacts(&mut self) {
        let n = self.slots.len();
        let v4 = self.physics_model == PhysicsModel::V4;
        let mut box_a = RigidBodyCollisionCar::default();
        let mut box_b = RigidBodyCollisionCar::default();
        for a in 0..n {
            for b in (a + 1)..n {
                let (left, right) = self.slots.split_at_mut(b);
                let (sa, sb) = (&mut left[a], &mut right[0]);
                if sa.field.withdrawn || sb.field.withdrawn || sa.pit.skips_contacts() || sb.pit.skips_contacts() {
                    continue;
                }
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
                // The pair's contact episode: a new one after they have been apart for EPISODE_CLEAR_STEPS
                let (pa, pb) = (usize::from(sa.car_index), usize::from(sb.car_index));
                let pt = self.pair_touch.get_mut(pa.min(pb)).and_then(|r| r.get_mut(pa.max(pb)));
                let (record, feel) = pt.map_or((hit.impact_speed_ms > 0.5, true), |pt| pt.touch(self.steps, hit.impact_speed_ms, v4));
                let yaw_cap = if v4 { V4_CONTACT_MAX_DYAW_RADS } else { field_contact_yaw_cap(hit.impact_speed_ms) };
                let dv_cap = field_contact_dv_cap(hit.impact_speed_ms);
                let state_a = sa.control.is_some().then(|| sa.control_state());
                let state_b = sb.control.is_some().then(|| sb.control_state());
                let da = apply_obb_deltas(&mut sa.vehicle, hit.pos_delta_a, hit.vel_delta_a, hit.yaw_delta_a, dv_cap, yaw_cap);
                if feel {
                    after_contact(sa, &box_a, state_a.as_ref(), &da, hit.impact_speed_ms, hit.contact_x, hit.contact_z);
                }
                let db = apply_obb_deltas(&mut sb.vehicle, hit.pos_delta_b, hit.vel_delta_b, hit.yaw_delta_b, dv_cap, yaw_cap);
                if feel {
                    after_contact(sb, &box_b, state_b.as_ref(), &db, hit.impact_speed_ms, hit.contact_x, hit.contact_z);
                }
                if record {
                    #[allow(clippy::cast_possible_truncation)]
                    let k = (self.incident_count % INCIDENT_RING as u64) as usize;
                    #[allow(clippy::cast_possible_truncation)]
                    let rec = ContactIncident { step: self.steps, a: a as u8, b: b as u8, impact_ms: hit.impact_speed_ms, s_m: sa.road.s_m };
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
            // A failed engine (V4) puts the car out
            if slot.vehicle.engine_health.failed.is_some() && !slot.retired {
                slot.retired = true;
                if slot.pit.in_pit_lane() {
                    slot.pit_limiter = false;
                }
                slot.pit.clear();
                if let Some(c) = slot.control.as_mut() {
                    c.retire();
                }
            }
            if slot.damage.pristine() {
                continue;
            }
            let e = slot.damage.effects();
            slot.apply_damage_effects(&e);
            let wrecked = slot.control.is_some() && slot.damage.overall() >= WRECKED_OVERALL;
            if (slot.damage.terminal || wrecked) && !slot.retired {
                slot.retired = true;
                if slot.pit.in_pit_lane() {
                    slot.pit_limiter = false;
                }
                slot.pit.clear();
                if let Some(c) = slot.control.as_mut() {
                    c.retire();
                }
            }
        }
    }

    /// [`Self::state_sha256`] as 64 lowercase hex digits. Allocates its string: call it outside a timed or counted
    /// window.
    #[must_use]
    pub fn state_sha256_hex(&self) -> String {
        self.state_sha256().iter().map(|b| format!("{b:02x}")).collect()
    }

    /// The canonical state digest: every slot's rigid body, wheels, drivetrain, damage and control, then the contact
    /// count, as little-endian bits (no heap).
    #[must_use]
    pub fn state_sha256(&self) -> [u8; 32] {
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
            if let Some(d) = &s.driver {
                for x in d.digest_words() {
                    f(x);
                }
            }
        }
        if self.physics_model == PhysicsModel::V4 {
            if let Some(e) = &self.track_evolution {
                for (r, m) in e.lane_rubber.iter().zip(e.lane_marbles.iter()) {
                    h.update(r.to_bits().to_le_bytes());
                    h.update(m.to_bits().to_le_bytes());
                }
                for x in e.sector_temp_delta_c {
                    h.update(x.to_bits().to_le_bytes());
                }
                if let Some(a) = e.asphalt() {
                    for c in &a.cells {
                        h.update(c.skin_c.to_bits().to_le_bytes());
                        h.update(c.sub_c.to_bits().to_le_bytes());
                    }
                }
            }
            for s in &self.slots {
                h.update(s.odometer_m.to_bits().to_le_bytes());
                h.update(s.wall_contact_s.to_bits().to_le_bytes());
                h.update(s.recoveries.to_le_bytes());
            }
            for t in &self.wake_trails[..self.slots.len()] {
                h.update((t.count as u64).to_le_bytes());
                h.update(u64::from(t.steps).to_le_bytes());
                for k in 0..t.count {
                    let p = t.parcel(k);
                    for x in [p.x, p.z, p.age_s, p.r_m, p.speed_ms, p.cd_a, p.cl_a] {
                        h.update(x.to_bits().to_le_bytes());
                    }
                }
            }
        }
        self.digest_field(&mut h);
        // V4's contact episodes (they gate the damage a touch does): the pairs that have touched
        if self.physics_model == PhysicsModel::V4 {
            for (a, row) in self.pair_touch.iter().enumerate() {
                for (b, t) in row.iter().enumerate() {
                    if t.last != 0 {
                        h.update(((a * MAX_GRID_CARS + b) as u64).to_le_bytes());
                        h.update(t.last.to_le_bytes());
                        h.update(t.felt.to_le_bytes());
                        h.update(u64::from(t.logged).to_le_bytes());
                    }
                }
            }
        }
        h.update(self.incident_count.to_le_bytes());
        // Online's remote bodies, once the page has sent any
        if let Some(r) = &self.remote {
            r.digest(&mut h);
        }
        // V4 pit lane and per-slot pit state, only once a pit lane is loaded (preserves all locked digests)
        if let Some(lane) = &self.pit_lane {
            lane.digest(&mut h);
            for s in &self.slots {
                s.pit.digest(s.car_index, &mut h);
            }
        }
        // V4 sector timing gates and per-slot sector splits, only when configured (preserves all locked digests)
        if let Some([s2, s3]) = self.sector_gates {
            h.update(s2.to_bits().to_le_bytes());
            h.update(s3.to_bits().to_le_bytes());
            for s in &self.slots {
                h.update(u64::from(s.car_index).to_le_bytes());
                s.lap.digest_sectors(&mut h);
            }
        }
        h.finalize().into()
    }
}

// ---- autonomous racing: the AI track, the drivers and phase 0

impl SimWorld {
    /// Loads the AI track: from the next step phase 0 places the cars on it, sets their wake and road frames, and
    /// the autonomous drivers drive. Allocates its scratch once, here.
    pub fn load_ai_track(&mut self, track: AiTrack) {
        self.forget_field_lines();
        let mut track = track;
        track.keep_off_barriers(self.walls.as_deref().filter(|_| self.physics_model == PhysicsModel::V4));
        self.ai = Some(Box::new(AiField {
            track: Arc::new(track),
            cars: [CarProjection::default(); MAX_GRID_CARS + MAX_REMOTE_CARS],
            remote_count: 0,
            emitters: [WakeEmitterCar::default(); MAX_GRID_CARS],
            hinted: [false; MAX_GRID_CARS],
        }));
        self.auto_track_evolution();
    }

    /// [`Self::load_ai_track`] from a circuit's track data (`AiTrack::from_track_data_json`): where each car is on
    /// the lap, for the circuit's zones, its energy sectors and lines, a lap's energy and the wake. On a V4 world it
    /// starts the track evolution as `load_ai_track` does.
    ///
    /// # Errors
    /// Track data that does not build an AI track; nothing changes.
    pub fn load_ai_track_json(&mut self, json: &str) -> Result<(), String> {
        let track = AiTrack::from_track_data_json(json)?;
        self.load_ai_track(track);
        Ok(())
    }

    /// The AI track, when loaded.
    #[must_use]
    pub fn ai_track(&self) -> Option<&AiTrack> {
        self.ai.as_deref().map(|f| &*f.track)
    }

    /// Where barriers take part of the AI's road ([`AiTrack::keep_off_barriers`]): lap distance, and how much is gone from
    /// the left and the right edge there (m), at every point of its grid that loses any.
    #[must_use]
    #[allow(clippy::cast_precision_loss)]
    pub fn ai_road_cuts(&self) -> Vec<f64> {
        let Some(t) = self.ai_track() else { return Vec::new() };
        (0..t.n).filter(|&i| t.cut_l[i] > 0.0 || t.cut_r[i] > 0.0).flat_map(|i| [i as f64 * t.ds, t.cut_l[i], t.cut_r[i]]).collect()
    }

    /// Every car's place on the AI track as phase 0 last took it (slot order); empty without an AI track.
    #[must_use]
    pub fn car_projections(&self) -> &[CarProjection] {
        self.ai.as_deref().map_or(&[], |f| &f.cars[..self.slots.len()])
    }

    /// Puts the car at grid place `car_idx` in the hands of an autonomous driver tracking `plan` (it drives once an
    /// AI track is loaded; the inputs given for its slot are then ignored). With the AI track loaded the driver starts
    /// in the lane the car is in and merges onto its line when the road across is clear. A car without an AI control gets one, so a
    /// knock, a spin and the rejoin are handled as an AI car's.
    ///
    /// # Errors
    /// [`WorldError::CarIndex`] when no car is at that place.
    pub fn enable_ai_driver(&mut self, car_idx: usize, plan: Arc<DrivePlan>, cfg: AiDriverConfig) -> Result<(), WorldError> {
        let idx = grid_place(car_idx)?;
        let slot = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx).ok_or(WorldError::CarIndex(u32::try_from(car_idx).unwrap_or(u32::MAX)))?;
        if slot.control.is_none() {
            slot.control = Some(AiCarControl::default());
        }
        let mut driver = AiDriverState::new(plan, cfg);
        // On an AI track it starts in the lane it is in (a grid slot) and merges onto its line when there is room
        if let Some(f) = self.ai.as_deref() {
            let p = f.track.project(slot.vehicle.position.x, slot.vehicle.position.z, None);
            driver.hold_lane(&f.track, p.s, p.lateral_m);
        }
        slot.driver = Some(driver);
        // (the lock the driver before needed on its line is not this one's)
        slot.take_lock_back();
        Ok(())
    }

    /// The limits the AI driver of the car at grid place `car_idx` plans on: its grip share, then per speed of its
    /// table `[speed (m/s), cornering (g), braking (g), full-throttle acceleration (g)]` on level ground before the grip
    /// share (the plan's level-ground cornering at `v` is `lat_g(v) · G · grip`, its braking `brake_g(v) · G · grip`).
    /// A V4 car with a V4 table plans on it ([`crate::ggv_tables_v4`]), on a wet road on what the water it plans on leaves
    /// of it ([`crate::wet_plan`]). `None` for an empty place or a car with no AI
    /// driver.
    #[must_use]
    pub fn ai_plan_limits(&self, car_idx: usize) -> Option<(f64, Vec<[f64; 4]>)> {
        let idx = grid_place(car_idx).ok()?;
        let d = self.slots.iter().find(|s| usize::from(s.car_index) == idx)?.driver.as_ref()?;
        let l = &d.plan.limits;
        let t = l.table;
        let row = |k: usize| {
            let v = t.speeds_ms[k];
            l.wet.as_ref().map_or([v, t.lat_g[k], t.brake_g[k], t.accel_g[k]], |w| [v, t.lat_g[k] * w.lateral(v), t.brake_g[k] * w.braking(v), l.traction(v) / crate::planner::G])
        };
        Some((l.grip_scale, (0..t.speeds_ms.len()).map(row).collect()))
    }

    /// The unloaded radius (m) of the tyres of the car at grid place `car_idx`, `[front, rear]`, on its current
    /// compound: the radius its physics runs, after any V4 size of the car's tyres
    /// ([`crate::v4_calibration::tyre_size`]), so a renderer puts the tyre's bottom at `wheel_hub_y` less this. `None`
    /// for an empty place.
    #[must_use]
    pub fn tyre_radii_m(&self, car_idx: usize) -> Option<[f64; 2]> {
        let idx = grid_place(car_idx).ok()?;
        let v = &self.slots.iter().find(|s| usize::from(s.car_index) == idx)?.vehicle;
        Some([v.tyre_radius_of(&v.wheels[0]), v.tyre_radius_of(&v.wheels[2])])
    }

    /// How full each grid place's battery is, a share of its store; −1 where there is no car or it has no battery. For
    /// a page whose racecraft decides what the AI cars do with theirs ([`crate::energy_rules::ErsIntent`]).
    #[must_use]
    pub fn battery_shares(&self) -> [f32; MAX_GRID_CARS] {
        let mut out = [-1.0; MAX_GRID_CARS];
        for s in self.slots.iter().filter(|s| has_battery(&s.vehicle)) {
            #[allow(clippy::cast_possible_truncation)]
            let share = (s.vehicle.ers_energy_j / s.vehicle.config.ers.ers_max_charge) as f32;
            out[usize::from(s.car_index)] = share;
        }
        out
    }

    /// The physics cars spawned from now on run; cars already on the grid keep theirs.
    pub fn set_physics_model(&mut self, model: PhysicsModel) {
        self.physics_model = model;
        if model == PhysicsModel::V3 && self.evolution_auto {
            self.track_evolution = None;
            self.evolution_auto = false;
        }
        if model == PhysicsModel::V4 {
            self.auto_track_evolution();
        }
        self.keep_ai_off_barriers();
    }

    /// A V4 tyre has the whole of its grip everywhere on the road: a time trial's ([`Self::hold_full_grip`]), or one the
    /// session has given as even ([`TrackSurface`]).
    fn road_is_even(&self) -> bool {
        self.physics_model == PhysicsModel::V4 && (self.full_grip_held || self.track_surface.is_some_and(|t| t.even))
    }

    /// Starts the live track evolution (`track_length_m` a lap, the road at `base_track_temp_c`, rubber at its
    /// natural level) in place of any before: from the next step every car lays rubber and marbles where it drives
    /// and reads the road's grip there, and in a V4 world the two-layer asphalt runs. Without an AI track a car's
    /// place along the lap is the distance it has driven.
    pub fn init_track_evolution(&mut self, track_length_m: f64, base_track_temp_c: f64) {
        let len = if track_length_m.is_finite() { track_length_m } else { 0.0 };
        let base = if base_track_temp_c.is_finite() { base_track_temp_c } else { DEFAULT_TRACK_TEMP_C };
        let mut e = TrackEvolution::new(len, base);
        if self.physics_model == PhysicsModel::V4 {
            e.enable_asphalt_thermal(AsphaltParams::default());
        }
        // The session's road: its rate and its preset's rubber, or held at full grip
        if let Some(t) = self.track_surface {
            e.time_scale = t.time_scale;
            e.reset_preset(t.preset);
        }
        if self.full_grip_held {
            e.hold_full_grip(true);
        }
        self.track_evolution = Some(e);
        self.evolution_auto = false;
    }

    /// The road's rubber at a start and how fast it evolves ([`TrackSurface`]): the rate, whether it is even and the rain
    /// on it at once, the preset's rubber at the road's next restart ([`Self::reset_track_evolution`], or a new evolution).
    ///
    /// # Errors
    /// JSON that is not a surface; nothing changes.
    pub fn set_track_surface_json(&mut self, json: &str) -> Result<(), String> {
        let t = TrackSurface::from_json_str(json)?;
        self.track_surface = Some(t);
        if let Some(e) = self.track_evolution.as_mut() {
            e.time_scale = t.time_scale;
        }
        Ok(())
    }

    /// Time trials: the road held at full grip, rubber 1 everywhere and no marbles, from now and in any new evolution;
    /// let go, it evolves again from where it is. A V4 tyre has all of its grip everywhere on it.
    pub fn hold_full_grip(&mut self, on: bool) {
        self.full_grip_held = on;
        if let Some(e) = self.track_evolution.as_mut() {
            e.hold_full_grip(on);
        }
    }

    /// The road starts over: even at its preset's rubber ([`Self::set_track_surface_json`], natural until set; full
    /// grip while held), no marbles, no friction heat, the asphalt at the evolution's base temperature.
    ///
    /// # Errors
    /// No evolution running.
    pub fn reset_track_evolution(&mut self) -> Result<(), String> {
        let e = self.track_evolution.as_mut().ok_or("track evolution: none running")?;
        e.reset(self.track_surface.map_or(BASELINE_RUBBER, |t| t.preset.rubber()));
        let base = e.base_track_temp_c;
        if let Some(a) = e.asphalt_mut() {
            *a = AsphaltThermalGrid::new(a.params, base);
        }
        Ok(())
    }

    /// The live track evolution, while one runs: the rubber, marbles and, in a V4 world, the asphalt's temperatures.
    #[must_use]
    pub const fn track_evolution(&self) -> Option<&TrackEvolution> {
        self.track_evolution.as_ref()
    }

    /// The live track evolution to change by hand (a tool's or a test's road): what is written here is the race's road.
    pub fn track_evolution_mut(&mut self) -> Option<&mut TrackEvolution> {
        self.track_evolution.as_mut()
    }

    /// A V4 world with an AI track and no evolution yet starts one over the AI track's lap at
    /// [`DEFAULT_TRACK_TEMP_C`]. V3 worlds never do (the TypeScript sim's races ran without one).
    fn auto_track_evolution(&mut self) {
        if self.physics_model != PhysicsModel::V4 || self.track_evolution.is_some() {
            return;
        }
        if let Some(len) = self.ai.as_deref().map(|f| f.track.length_m) {
            self.init_track_evolution(len, DEFAULT_TRACK_TEMP_C);
            self.evolution_auto = true;
        }
    }

    /// Phase 0 on a road with no AI track while the evolution runs: each car's road frame is its odometer along a
    /// straight lap.
    fn place_cars_by_odometer(&mut self) {
        for slot in &mut self.slots {
            slot.road = RoadFrame { s_m: slot.odometer_m, ..RoadFrame::default() };
        }
    }

    /// Phase 3: each car, in slot order, lays rubber and marbles and heats the road where it is (its sliding power
    /// at its road frame; a V4 car's four wheels each at their own place, as each takes its grip, while it rolls, and only
    /// what the water under it lets through (its dry share, an estimate), unless the road is even); in a V4 world rain takes
    /// rubber and marbles off a road that isn't even, and the asphalt steps one fixed step; every car's odometer moves on.
    fn evolve_track(&mut self) {
        let even = self.road_is_even();
        if let Some(e) = self.track_evolution.as_mut() {
            for slot in &self.slots {
                let (r, v) = (slot.road, &slot.vehicle);
                if even {
                    e.deposit_car_pass(slot.even_road_s(), r.lateral_m, r.racing_line_lat_m, sliding_power_w(v), FIXED_DT);
                } else if v.model == PhysicsModel::V4 {
                    let speed = v.speed_ms();
                    if speed > ROLLING_MS {
                        for (k, i) in EVOLUTION_WHEELS.into_iter().enumerate() {
                            let (s, lat, dry) = (slot.wheels_at.s[k], slot.wheels_at.lat[k], 1.0 - v.wheel_wetness(i));
                            e.deposit_wheel_pass(s, lat, r.racing_line_lat_m, wheel_sliding_power_w(&v.wheels[i], speed), FIXED_DT * dry);
                        }
                    }
                } else {
                    e.deposit_car_pass(r.s_m, r.lateral_m, r.racing_line_lat_m, sliding_power_w(v), FIXED_DT);
                }
            }
            if self.physics_model == PhysicsModel::V4 {
                if let Some(t) = self.track_surface.filter(|t| !even && t.rain > 0.0) {
                    e.rain_on(t.rain, FIXED_DT);
                }
                let base = e.base_track_temp_c;
                let wind = lc_math::det64::sqrt(self.wind_xz[0] * self.wind_xz[0] + self.wind_xz[1] * self.wind_xz[1]);
                let env = match self.sky {
                    Some(s) => AsphaltEnv {
                        air_temp_c: s.air_c,
                        solar_w_m2: s.solar_w_m2,
                        cloud_cover: s.cloud,
                        wind_ms: wind,
                        relative_humidity: s.humidity,
                        water_mm: self.water_mm,
                        deep_temp_c: base,
                    },
                    None => AsphaltEnv { water_mm: self.water_mm, wind_ms: wind, ..AsphaltEnv::neutral(base) },
                };
                e.step_asphalt_thermal(FIXED_DT, &env);
            }
        }
        for slot in &mut self.slots {
            let d = slot.vehicle.speed_ms() * FIXED_DT;
            if d.is_finite() {
                slot.odometer_m += d;
            }
            if !slot.retired && slot.vehicle.wall_contact_step && slot.vehicle.speed_ms() > WALL_CONTACT_MIN_SPEED_MS {
                slot.wall_contact_s += FIXED_DT;
            }
        }
    }

    /// The wind over the circuit (m/s, world x and z) for every car now and every car spawned later that has no
    /// weather of its own ([`Self::set_weather_json`]), and, under V4, the drift of the wake trails. Not finite is
    /// taken as calm.
    pub fn set_wind(&mut self, wind_x_ms: f64, wind_z_ms: f64) {
        let f = |x: f64| if x.is_finite() { x } else { 0.0 };
        self.wind_xz = [f(wind_x_ms), f(wind_z_ms)];
        for s in self.slots.iter_mut().filter(|s| self.weather[usize::from(s.car_index)].is_none()) {
            s.vehicle.wind_world = Vec3::new(self.wind_xz[0], 0.0, self.wind_xz[1]);
        }
    }

    /// The sky over the circuit, for the V4 road's heat from the next step: sunlight on level ground after the cloud
    /// (`solar_w_m2`, W/m², 0..1500), the cloud cover and the air's relative humidity (0..1), and the air's temperature
    /// (`air_c`, °C, −60..70). The road's skin takes the sun, gives heat to the sky (clearer and drier is colder) and
    /// to the air; its deep ground stays at the evolution's base temperature. Until set, the road sits under an
    /// overcast, sunless sky at its base temperature.
    ///
    /// # Errors
    /// A value not finite or out of its range; the sky stays as it was.
    pub fn set_sky(&mut self, solar_w_m2: f64, cloud: f64, humidity: f64, air_c: f64) -> Result<(), String> {
        let check = |x: f64, lo: f64, hi: f64, what: &str| {
            if x.is_finite() && (lo..=hi).contains(&x) { Ok(x) } else { Err(format!("sky: {what} {x} is not in {lo}..{hi}")) }
        };
        self.sky = Some(Sky {
            solar_w_m2: check(solar_w_m2, 0.0, 1500.0, "solarWm2")?,
            cloud: check(cloud, 0.0, 1.0, "cloud")?,
            humidity: check(humidity, 0.0, 1.0, "humidity")?,
            air_c: check(air_c, -60.0, 70.0, "airC")?,
        });
        Ok(())
    }

    /// V4: slot `i`'s wake trail.
    #[must_use]
    pub fn wake_trail(&self, i: usize) -> Option<&LagrangianWakeTrail> {
        (i < self.slots.len()).then(|| &self.wake_trails[i])
    }

    /// V4, before the cars step: each car's trail takes the car's pose and sheds its parcels (one that has left the race
    /// goes on without it, [`LagrangianWakeTrail::step_left`]). Each car then reads the others' trails as it steps
    /// (`step_cars`). Too little work to wake the pool for.
    fn step_wakes_v4(&mut self) {
        let n = self.slots.len();
        let wind = self.wind_xz;
        let emit = |slot: &CarSlot, trail: &mut LagrangianWakeTrail| {
            if slot.field.withdrawn {
                trail.step_left(wind, FIXED_DT);
                return;
            }
            let v = &slot.vehicle;
            let speed = v.speed_ms();
            let (fx, fz) = (v.ez.x, v.ez.z);
            let len = crate::js::max(1e-9, lc_math::det64::sqrt(fx * fx + fz * fz));
            let q = 0.5 * v.air_density * crate::js::max(1.0, speed * speed);
            let e = WakeEmitterV4 {
                x: v.position.x,
                z: v.position.z,
                fwd_x: fx / len,
                fwd_z: fz / len,
                speed_ms: speed,
                cd_a: v.aero_drag_n / q,
                cl_a: v.aero_down_n / q,
                dirty_air: v.v4_dirty_air,
            };
            trail.step(&e, wind, FIXED_DT);
        };
        for (t, s) in self.wake_trails[..n].iter_mut().zip(self.slots.iter()) {
            emit(s, t);
        }
    }

    /// The circuit's air (kg/m³, as [`crate::spline::circuit_air_density_at`] gives it) for every car now and every
    /// car spawned later; for a car with its own weather ([`Self::set_weather_json`]) this is the air at 27 °C, scaled
    /// to its sample's temperature. Not finite or not above 0 is refused (nothing changes).
    pub fn set_air_density(&mut self, rho: f64) {
        if !(rho.is_finite() && rho > 0.0) {
            return;
        }
        self.air_density = Some(rho);
        for s in &mut self.slots {
            // A car with its own weather has the air at its sample's temperature
            s.vehicle.air_density = self.weather[usize::from(s.car_index)].map_or(rho, |w| w.air_density(rho));
        }
    }

    fn forget_projection_hints(&mut self) {
        if let Some(f) = self.ai.as_deref_mut() {
            f.hinted = [false; MAX_GRID_CARS];
        }
    }

    /// Phase 0, after the cars are placed: each car's lap clock reads its place on the lap.
    #[allow(clippy::cast_precision_loss)]
    fn time_laps(&mut self) {
        let Some(f) = self.ai.as_deref() else { return };
        let lap_m = f.track.length_m;
        let now_s = self.steps as f64 * FIXED_DT;
        let sector_fracs = if self.physics_model == PhysicsModel::V4 {
            self.sector_gates.and_then(|[s2, s3]| {
                let (g2, g3) = (s2 / lap_m, s3 / lap_m);
                (g2 > 0.0 && g2 < g3 && g3 < 1.0).then_some([g2, g3])
            })
        } else {
            None
        };
        let min_lap_ms = crate::js::min(45_000.0, (lap_m / 90.0) * 1000.0);
        let min_sector_ms = crate::js::min(8_000.0, min_lap_ms / 5.0);
        for slot in &mut self.slots {
            let laps = slot.lap.laps;
            slot.lap.observe_with_sectors(slot.road.s_m / lap_m, now_s, FIXED_DT, sector_fracs, min_sector_ms);
            if slot.lap.laps != laps && self.circuit.is_none() && self.lap_energy_unreset.is_none() && lap_energy_limited(&slot.vehicle) {
                self.lap_energy_unreset = Some(slot.car_index);
                #[cfg(not(target_arch = "wasm32"))]
                eprintln!(
                    "WARNING lc-ai: grid place {} finished a lap with a per-lap energy limit but no circuit loaded \
                     (load_circuit_json): its lap energy never resets, so later laps run short of charge",
                    slot.car_index
                );
            }
        }
    }

    /// The first grid place whose car finished a lap with a per-lap energy limit (deploy, recharge or an electric
    /// drive's ration) while no circuit was loaded: without [`Self::load_circuit_json`] no car is on a lap
    /// ([`Self::load_circuit_json`]'s note), so that lap's energy is never reset and the laps after it run short of
    /// charge. The page and the sidecar load the circuit before the race; a harness that races a hybrid for laps
    /// must too, and can assert this is `None`. Printed once as a warning off the web.
    #[must_use]
    pub fn lap_energy_without_circuit(&self) -> Option<usize> {
        self.lap_energy_unreset.map(usize::from)
    }

    /// Phase 0, after the cars are placed (V4): each car's 2026 energy rules observe the lines it crossed, in slot
    /// order, every car judged against the others as they were before this phase (running cars only).
    fn observe_energy_rules(&mut self) {
        let Some(f) = self.ai.as_deref() else { return };
        let lap_m = f.track.length_m;
        let n = self.slots.len();
        let circuit = self.circuit.as_deref();
        let lines = circuit.and_then(Lines::of);
        let gap_s = circuit.map_or(crate::energy_rules::DETECTION_GAP_S, Lines::gap_s);
        let mut snap = [(0.0_f64, None::<(u64, f64)>, false); MAX_GRID_CARS];
        for (o, s) in snap.iter_mut().zip(&self.slots) {
            *o = (s.energy.race_dist_m, s.energy.detection_at, !s.retired && s.energy.observed());
        }
        let step = self.steps;
        for (i, slot) in self.slots.iter_mut().enumerate() {
            let p = slot.road.s_m / lap_m;
            let speed = slot.vehicle.speed_ms();
            let others = snap[..n].iter().enumerate().filter(|&(j, o)| j != i && o.2).map(|(_, o)| (o.0, o.1));
            slot.energy.observe(&mut slot.vehicle, p, lap_m, step, lines, |me| judge(me, speed, step, FIXED_DT, lap_m, gap_s, others));
        }
    }

    /// Phase 0: every car's place on the lap in slot order, then its road frame, `clear_behind` and, on V3, its wake
    /// from the cars ahead (V4 reads the trails' in `step_wakes_v4`). Sequential, into fixed scratch: no allocation.
    fn place_cars(&mut self) {
        let Some(f) = self.ai.as_deref_mut() else { return };
        let n = self.slots.len();
        for (i, slot) in self.slots.iter_mut().enumerate() {
            let v = &slot.vehicle;
            let hint = f.hinted[i].then_some(f.cars[i].s);
            let p = f.track.project(v.position.x, v.position.z, hint);
            let speed = v.speed_ms();
            // A car withdrawn from the race or in the pit lane/box is off the road for the other drivers: nothing
            // beside, ahead or in a lane is ever at an infinite offset (its own road frame below is its real one)
            let seen_lat = if slot.field.withdrawn || slot.pit.skips_contacts() { f64::INFINITY } else { p.lateral_m };
            f.cars[i] = CarProjection { s: p.s, lateral_m: seen_lat, speed_ms: speed, across_ms: v.velocity.x * f.track.at(&f.track.rx, p.s) + v.velocity.z * f.track.at(&f.track.rz, p.s) };
            f.emitters[i] = WakeEmitterCar { s_meters: p.s, lateral_offset_m: p.lateral_m, speed_ms: speed };
            f.hinted[i] = true;
            // Its driver's line, or for a car a player has the one it was given
            let line = match slot.driver.as_ref() {
                Some(d) => crate::spline::sample_grid(&d.plan.n, p.s, d.plan.ds) + d.cfg.line_offset_m,
                None => self.field_lines.at(self.road_line[usize::from(slot.car_index)], &f.track, p.s),
            };
            // A V4 driver on its line turns as the line does, not as the road's centre: through a corner its line
            // cuts, the centre's bend is far tighter (Spielberg's Turn 1, R 20 m on the centre at lap m 325, read as
            // 1.6 rad/s of slide at 39 m/s, a spin each lap). Its control reads against the nearer bend (bend_yaw_rate)
            let line_curvature = match slot.driver.as_ref() {
                Some(d) if slot.vehicle.model == PhysicsModel::V4 => Some(crate::spline::sample_grid(&d.plan.kappa, p.s, d.plan.ds)),
                _ => None,
            };
            slot.road = RoadFrame { heading_rad: lc_math::det64::atan2(p.tx, p.tz), tangent: [p.tx, p.tz], curvature: p.kappa, s_m: p.s, lateral_m: p.lateral_m, racing_line_lat_m: line, line_curvature };
        }
        f.remote_count = 0;
        let len = f.track.length_m;
        let v4 = self.physics_model == PhysicsModel::V4;
        if v4 && let Some(r) = self.remote.as_deref() {
            #[allow(clippy::cast_precision_loss)]
            let since = (self.steps - r.latched_step()) as f64 * FIXED_DT;
            for body in r.bodies().iter().flatten() {
                let t = body.age_s + since;
                if t > REMOTE_MAX_AGE_S {
                    continue;
                }
                let (pos, _) = body.at(t);
                let p = f.track.project(pos[0], pos[2], None);
                let speed = crate::js::hypot(body.vel[0], body.vel[2]);
                f.cars[n + f.remote_count] = CarProjection { s: p.s, lateral_m: p.lateral_m, speed_ms: speed, across_ms: body.vel[0] * f.track.at(&f.track.rx, p.s) + body.vel[2] * f.track.at(&f.track.rz, p.s) };
                f.remote_count += 1;
            }
        }
        let total_cars = n + f.remote_count;
        for i in 0..n {
            let me = f.cars[i];
            let wake = (!v4).then(|| evaluate_aero_wake_deficit(me.s, f.emitters[i].lateral_offset_m, me.speed_ms, &f.emitters[..n], len, Some(i), self.wetness));
            let mut clear = true;
            for (j, o) in f.cars[..total_cars].iter().enumerate() {
                let d = f.track.delta_s(me.s, o.s);
                if j != i && d < 0.0 && d > -CLEAR_BEHIND_M && o.speed_ms > CLEAR_BEHIND_MS {
                    clear = false;
                }
            }
            let slot = &mut self.slots[i];
            if !v4 {
                slot.set_wake(wake);
            }
            slot.clear_behind = clear;
        }
    }
}

/// The V4 wake as the car's aero reads it: the trails' tow and downforce multipliers, and their intensity and spray.
fn v4_aero_wake(w: &WakeSampleV4) -> AeroWakeState {
    let (front, rear) = (w.front_downforce_multiplier, w.rear_downforce_multiplier);
    AeroWakeState {
        drag_multiplier: w.drag_multiplier,
        front_downforce_multiplier: front,
        rear_downforce_multiplier: rear,
        total_downforce_multiplier: 0.46 * front + 0.54 * rear,
        cop_front_shift_pct: -100.0 * ((1.0 - front) - (1.0 - rear)) * 0.25,
        wake_intensity: w.wake_intensity,
        spray_intensity: w.spray_intensity,
    }
}

/// The yaw rate of the bend a car on `road` turning at `yaw_rate` follows at `vx`: the road's, or (a V4 driven car)
/// its line's where that is nearer its own. A slide is read against the nearer: on its line through a corner the line
/// cuts, the road's centre turns far tighter (Spielberg's Turn 1); held out wide of its line, or along the road's edge
/// inside a line drawn near it, the car follows the road's bend, not the line's. Either alone read 1.6 rad/s of slide
/// in a car turning as the other bend does, and the pick by the nearer has no step as the car moves across the road.
fn bend_yaw_rate(yaw_rate: f64, vx: f64, road: &RoadFrame) -> f64 {
    let on_road = vx * road.curvature;
    match road.line_curvature {
        Some(k) if (yaw_rate - vx * k).abs() < (yaw_rate - on_road).abs() => vx * k,
        _ => on_road,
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
        road_yaw_rate_rad_s: bend_yaw_rate(s.yaw_rate_rad_s, s.vx_ms, road),
        heading_err_rad: lc_math::det64::atan2(lc_math::det64::sin(err), lc_math::det64::cos(err)),
        lateral_m: road.lateral_m,
        steer,
        throttle: v.telemetry.throttle,
        brake: v.telemetry.brake,
        v4: v.model == PhysicsModel::V4,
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

// ---- the transport's side: tracks, cars, setups, water and the shared-buffer image

/// Why a world call was refused. Nothing changes on a refusal.
#[derive(Debug)]
pub enum WorldError {
    /// An `LCTG` / `LCTW` blob that does not decode.
    Track(TrackCodecError),
    /// An `LCS4` setup that does not decode.
    Setup(SetupWireError),
    /// A car config that does not parse.
    Config(ConfigError),
    /// A registration envelope whose `garage` (or shape) is not one.
    Garage(GarageError),
    /// A grid place outside `0..MAX_GRID_CARS`.
    CarIndex(u32),
    /// A `vehicle_code` with no built-in or registered car.
    UnknownVehicle(u32),
    /// A spawn position, heading or speed that is not finite.
    BadPose,
    /// A buffer image shorter than `SAB_TOTAL_BYTES`.
    ShortImage(usize),
    /// A step count outside `1..=MAX_STEPS_PER_CALL`.
    BadSteps(u32),
}

impl fmt::Display for WorldError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Track(e) => write!(f, "track blob: {e:?}"),
            Self::Setup(e) => write!(f, "setup: {e}"),
            Self::Config(e) => write!(f, "car config: {e:?}"),
            Self::Garage(e) => write!(f, "car registration: {e}"),
            Self::CarIndex(i) => write!(f, "car index {i} is not 0..{MAX_GRID_CARS}"),
            Self::UnknownVehicle(c) => write!(f, "vehicle code {c} names no built-in or registered car"),
            Self::BadPose => write!(f, "spawn position, heading or speed is not finite"),
            Self::ShortImage(n) => write!(f, "buffer image of {n} bytes, need {SAB_TOTAL_BYTES}"),
            Self::BadSteps(n) => write!(f, "{n} steps: want 1..={MAX_STEPS_PER_CALL}"),
        }
    }
}

impl std::error::Error for WorldError {}

/// Most fixed steps one `step_sab_image` call runs (2 s).
pub const MAX_STEPS_PER_CALL: u32 = 1000;

/// A car's chassis baseline (`chassisBase`): what the setup's changes are taken from, read off its config before any
/// setup.
#[derive(Clone, Debug)]
struct SetupBase {
    spring: [f64; 2],
    arb: [f64; 2],
    bump_stop_rate: [f64; 2],
    bump_stop_range: [f64; 2],
    max_steer_rad: f64,
    brake_torque_nm: f64,
    diff_preload_nm: f64,
    diff_power: f64,
    diff_coast: f64,
    final_drive: f64,
    awd_centre_max_torque_nm: f64,
    awd_centre_ramp_nm_per_rad_s: f64,
    damper: [DamperSettingsUnits; 2],
    target_height: [f64; 2],
    heave_rate: [f64; 2],
    heave_packer_gap: [f64; 2],
    heave_damper: [DamperSettingsUnits; 2],
    corner_packer: [f64; 2],
}

impl SetupBase {
    fn of(c: &CarPhysicsConfig) -> Self {
        let sp = &c.suspensions;
        let (f, r) = (&sp.front, &sp.rear);
        let (df, dr) = (&sp.dampers_controller.front, &sp.dampers_controller.rear);
        Self {
            spring: [f.springs.wheel_rate, r.springs.wheel_rate],
            arb: [f.arb, r.arb],
            bump_stop_rate: [f.bump_stop.rate, r.bump_stop.rate],
            bump_stop_range: [f.bump_stop.range, r.bump_stop.range],
            max_steer_rad: c.chassis.max_road_wheel_deg * (core::f64::consts::PI / 180.0),
            brake_torque_nm: c.brakes.max_torque_nm,
            diff_preload_nm: c.differential.settings.preload,
            diff_power: c.differential.settings.power,
            diff_coast: c.differential.settings.coast,
            final_drive: c.gearbox.final_drive,
            awd_centre_max_torque_nm: c.awd.as_ref().map_or(0.0, |a| a.centre.max_torque_nm),
            awd_centre_ramp_nm_per_rad_s: c.awd.as_ref().map_or(0.0, |a| a.centre.ramp_nm_per_rad_s),
            damper: [df.base.clone(), dr.base.clone()],
            target_height: [c.aero.front_target_height, c.aero.rear_target_height],
            heave_rate: [f.heave.rate, r.heave.rate],
            heave_packer_gap: [f.heave.packer_gap, r.heave.packer_gap],
            heave_damper: [df.heave.clone(), dr.heave.clone()],
            corner_packer: [f.bump_stop.packer_gap.unwrap_or(0.0), r.bump_stop.packer_gap.unwrap_or(0.0)],
        }
    }
}

/// The garage's view of one car.
#[derive(Clone, Debug)]
struct SlotGarage {
    base: SetupBase,
    /// The car's fuel, steering-ratio, toe and diff tables: a built-in car's own, a registered car's from its
    /// envelope (or [`GarageTables::REGISTERED_DEFAULT`]). `None` only before a car is spawned at the place.
    tables: Option<GarageTables>,
    /// The setup on the car now.
    chassis: ChassisSetup,
    /// A race's fuel load is on board (`SimWorld::set_race_fuel`): a garage change leaves it, as the TS's does.
    race_fuel: bool,
}

/// `pctScale`.
fn pct(p: f64) -> f64 {
    1.0 + p / 100.0
}

/// `applyChassisSetup` (`F12026CarSim`), the parts that reach `VehiclePhysics`: springs, bars, bump stops, packers,
/// third elements, dampers, gearing, toe, caster, track width, torsion, turbo, engine braking, brake ducts and power,
/// the differential, the AWD centre, steering ratio, ride heights, tyre blankets and the fuel load. The wing clicks
/// are the sim's aero preset, outside the vehicle, and are not applied here.
fn apply_chassis_setup(v: &mut VehiclePhysics, g: &mut SlotGarage, setup: &ChassisSetup) {
    let s = lc_sim::setup_wire::clamp_chassis_setup(setup);
    // A new fuel load goes in now, unless a race's is on board; other changes leave the fuel as it is
    #[allow(clippy::float_cmp)]
    let refuel = s.fuel_delta_kg != g.chassis.fuel_delta_kg && !g.race_fuel;
    g.chassis = s;
    if refuel && let Some(t) = g.tables {
        v.set_fuel_mass(t.starting_fuel_kg(s.fuel_delta_kg));
    }
    v.tyre_blankets = if s.tyre_blankets == 0.0 { None } else { Some(s.tyre_blankets > 0.0) };
    let b = &g.base;
    let cfg: &mut lc_sim::config::CarPhysicsConfig = &mut v.config;
    let sus = &mut cfg.suspensions;
    for (i, (spring_pct, arb_pct, stop_rate_pct, stop_range_mm, packer_mm)) in [
        (s.spring_front_pct, s.arb_front_pct, s.bump_stop_rate_front_pct, s.bump_stop_range_front_mm, s.corner_packer_front_mm),
        (s.spring_rear_pct, s.arb_rear_pct, s.bump_stop_rate_rear_pct, s.bump_stop_range_rear_mm, s.corner_packer_rear_mm),
    ]
    .into_iter()
    .enumerate()
    {
        let spec = if i == 0 { &mut sus.front } else { &mut sus.rear };
        spec.springs.wheel_rate = b.spring[i] * pct(spring_pct);
        // A bar is only taken off altogether (−100 %) on a car whose data allows it
        let floor = if spec.allow_no_arb == Some(true) { -100.0 } else { -50.0 };
        spec.arb = b.arb[i] * pct(crate::js::max(floor, arb_pct));
        spec.bump_stop.rate = b.bump_stop_rate[i] * pct(stop_rate_pct);
        spec.bump_stop.range = crate::js::max(0.002, b.bump_stop_range[i] + stop_range_mm / 1000.0);
        spec.bump_stop.packer_gap = Some(crate::js::max(0.0, b.corner_packer[i] + packer_mm / 1000.0));
    }
    for i in 0..2 {
        let front = i == 0;
        let (spec, dc) = if front { (&mut sus.front, &mut sus.dampers_controller.front) } else { (&mut sus.rear, &mut sus.dampers_controller.rear) };
        // Third elements, on a car that has them
        if b.heave_rate[i] > 0.0 {
            let pick = |f: f64, r: f64| if front { f } else { r };
            spec.heave.rate = b.heave_rate[i] * pct(pick(s.heave_spring_front_pct, s.heave_spring_rear_pct));
            spec.heave.packer_gap = crate::js::max(0.001, b.heave_packer_gap[i] + pick(s.heave_packer_front_mm, s.heave_packer_rear_mm) / 1000.0);
            let bd = &b.heave_damper[i];
            dc.heave.slow_bump = bd.slow_bump * pct(pick(s.heave_bump_front_pct, s.heave_bump_rear_pct));
            dc.heave.fast_bump = bd.fast_bump * pct(pick(s.heave_fast_bump_front_pct, s.heave_fast_bump_rear_pct));
            dc.heave.slow_rebound = bd.slow_rebound * pct(pick(s.heave_rebound_front_pct, s.heave_rebound_rear_pct));
            dc.heave.fast_rebound = bd.fast_rebound * pct(pick(s.heave_fast_rebound_front_pct, s.heave_fast_rebound_rear_pct));
        }
        let bd = &b.damper[i];
        let (bump, fast_bump, rebound, fast_rebound) = if front {
            (s.bump_front_pct, s.fast_bump_front_pct, s.rebound_front_pct, s.fast_rebound_front_pct)
        } else {
            (s.bump_rear_pct, s.fast_bump_rear_pct, s.rebound_rear_pct, s.fast_rebound_rear_pct)
        };
        dc.base.slow_bump = bd.slow_bump * pct(bump);
        dc.base.fast_bump = bd.fast_bump * pct(fast_bump);
        dc.base.slow_rebound = bd.slow_rebound * pct(rebound);
        dc.base.fast_rebound = bd.fast_rebound * pct(fast_rebound);
    }
    // A homologated gear set on a car with sets, otherwise the final drive scaled
    if let Some(sets) = cfg.gear_sets.as_ref().filter(|s| !s.is_empty()) {
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss, clippy::cast_precision_loss)]
        let k = crate::js::clamp((s.gear_ratio_set + 0.5).floor(), 0.0, (sets.len() - 1) as f64) as usize;
        let set = &sets[k];
        cfg.gearbox.ratios.clone_from(&set.ratios);
        cfg.gearbox.reverse = set.reverse;
        cfg.gearbox.final_drive = set.final_drive;
    } else if b.final_drive > 0.0 {
        cfg.gearbox.final_drive = b.final_drive * pct(s.final_drive_pct);
    }
    cfg.brakes.max_torque_nm = b.brake_torque_nm * pct(s.brake_power_pct);
    cfg.differential.settings.preload = crate::js::max(0.0, b.diff_preload_nm + s.diff_preload_nm);
    if !g.tables.is_some_and(|t| t.cockpit_diff) {
        cfg.differential.settings.power = crate::js::clamp(b.diff_power + s.diff_power_pct / 100.0, 0.04, 1.0);
        cfg.differential.settings.coast = crate::js::clamp(b.diff_coast + s.diff_coast_pct / 100.0, 0.04, 1.0);
    }
    if let Some(awd) = cfg.awd.as_mut().filter(|_| b.awd_centre_max_torque_nm > 0.0) {
        let scale = crate::js::clamp(pct(s.awd_centre_lock_pct), 0.2, 2.0);
        awd.centre.max_torque_nm = b.awd_centre_max_torque_nm * scale;
        awd.centre.ramp_nm_per_rad_s = b.awd_centre_ramp_nm_per_rad_s * scale;
    }
    cfg.aero.front_target_height = b.target_height[0] + s.ride_height_front_mm / 1000.0;
    cfg.aero.rear_target_height = b.target_height[1] + s.ride_height_rear_mm / 1000.0;
    let turbo = cfg.engine.turbo.is_some();
    let coast_scale = cfg.performance_modes.rac.coast_torque_scale;
    // The vehicle's own copies of the axles (the TS shares one object between the sim and the vehicle)
    v.axles[0].spec = v.config.suspensions.front.clone();
    v.axles[1].spec = v.config.suspensions.rear.clone();
    v.axles[0].dampers = v.config.suspensions.dampers_controller.front.clone();
    v.axles[1].dampers = v.config.suspensions.dampers_controller.rear.clone();
    let deg = core::f64::consts::PI / 180.0;
    let toe0 = g.tables.map_or([0.0; 2], |t| t.static_toe_deg);
    v.static_toe_rad = PerAxle { front: (toe0[0] + s.toe_front_deg) * deg, rear: (toe0[1] + s.toe_rear_deg) * deg };
    v.set_front_caster_delta_deg(s.caster_front_deg);
    v.set_track_width_delta_m(s.track_width_front_mm / 1000.0, s.track_width_rear_mm / 1000.0);
    v.set_chassis_torsion_scale(pct(s.chassis_torsion_pct));
    // V4's heave inerters and corner damper knees (a V3 car carries them unused)
    v.set_v4_suspension_setup([s.heave_inerter_front_pct, s.heave_inerter_rear_pct], [s.damper_knee_front_pct, s.damper_knee_rear_pct]);
    // V4's differential ramps and wing clicks (a V3 car carries them unused)
    v.set_v4_driveline_setup(s.diff_ramp_power_deg, s.diff_ramp_coast_deg);
    v.set_v4_wing_clicks(s.front_wing_clicks, s.rear_wing_clicks);
    v.turbo_wastegate_scale = if turbo { crate::js::clamp(pct(s.turbo_boost_pct), 0.4, 1.0) } else { 1.0 };
    // Never past the engine's whole overrun
    v.engine_braking_scale = crate::js::min(pct(s.engine_braking_pct), 1.0 / crate::js::min(1.0, coast_scale));
    v.brake_duct_scale = PerAxle { front: crate::js::max(0.3, 1.0 + s.brake_duct_front * 0.18), rear: crate::js::max(0.3, 1.0 + s.brake_duct_rear * 0.18) };
    v.cooling_steps = CoolingSteps { brake_duct_front: s.brake_duct_front, brake_duct_rear: s.brake_duct_rear, radiator: s.radiator_tape_steps };
    if let Some(t) = g.tables {
        let ratio = t.steer_ratio_base;
        v.max_steer_rad = (g.base.max_steer_rad * ratio) / (ratio + s.steer_ratio_delta);
    }
    // The mean change lifts the whole body; the difference is rake
    v.ride_height_offset_m = (s.ride_height_front_mm + s.ride_height_rear_mm) / 2000.0;
    v.refresh_static_geometry();
}

/// The player's steering devices from a command, for the driver layer.
fn driver_devices_of(c: &InputCommand) -> DriverDevices {
    let f = |x: f32| if x.is_finite() { f64::from(x) } else { 0.0 };
    DriverDevices {
        steer: f(c.steer),
        pad_steer: f(c.pad_steer),
        kb_steer: f(c.kb_steer),
        steer_left: f(c.steer_left),
        steer_right: f(c.steer_right),
        rim: c.flags & input_flag::STEER_RIM != 0,
    }
}

/// The player's inputs from a command: pedals, steer and the buttons held (the car finds their presses itself).
fn vehicle_inputs_of(c: &InputCommand) -> VehicleInputs {
    let f = |x: f32| if x.is_finite() { f64::from(x) } else { 0.0 };
    let held = |bit: u32| Some(c.flags & bit != 0);
    VehicleInputs {
        throttle: f(c.throttle),
        brake: f(c.brake),
        steer: f(c.steer),
        clutch: (c.flags & input_flag::CLUTCH_BOUND != 0).then(|| f(c.clutch)),
        handbrake: (c.flags & input_flag::HANDBRAKE_BOUND != 0).then(|| f(c.handbrake)),
        burnout: c.flags & input_flag::BURNOUT != 0,
        shift_up: held(input_flag::SHIFT_UP),
        shift_down: held(input_flag::SHIFT_DOWN),
        neutral: held(input_flag::NEUTRAL),
        select_gear: if c.flags & input_flag::SELECT_REVERSE != 0 {
            Some(-1)
        } else if c.flags & input_flag::SELECT_FIRST != 0 {
            Some(1)
        } else {
            None
        },
        drs: held(input_flag::TOGGLE_AERO),
        ..VehicleInputs::default()
    }
}

/// The power the four tyres spend sliding (W): each patch's force against its slip speed, longitudinal (the
/// slip ratio of the wheel's ground speed) and lateral (the slip angle's).
fn sliding_power_w(v: &VehiclePhysics) -> f64 {
    let speed = v.speed_ms();
    let mut p = 0.0;
    for w in &v.wheels {
        p += (w.fx * w.slip_ratio).abs() * speed + (w.fy * w.slip_angle_rad).abs() * speed;
    }
    if p.is_finite() { p } else { 0.0 }
}

/// One tyre's part of [`sliding_power_w`] (W).
fn wheel_sliding_power_w(w: &WheelState, speed: f64) -> f64 {
    let p = (w.fx * w.slip_ratio).abs() * speed + (w.fy * w.slip_angle_rad).abs() * speed;
    if p.is_finite() { p } else { 0.0 }
}

/// Forward (`+Z` of the body) of a rotation, in XZ.
fn forward_xz(v: &VehiclePhysics) -> (f64, f64) {
    let q = &v.quaternion;
    (2.0 * (q.x * q.z + q.w * q.y), 1.0 - 2.0 * (q.x * q.x + q.y * q.y))
}

#[allow(clippy::cast_possible_truncation)]
fn f4(a: [f64; 4]) -> [f32; 4] {
    a.map(|x| x as f32)
}

/// `x` as `f32`, 0 when not finite (no NaN reaches the shared buffer from the V4 fields).
#[allow(clippy::cast_possible_truncation)]
fn finite32(x: f64) -> f32 {
    if x.is_finite() { x as f32 } else { 0.0 }
}

/// A registration's config and garage tables, fuel flow, car id and tyre construction: a bare config, or a
/// `{"config", "garage"}` envelope (a config has no `config` field: it refuses unknown fields, so the two never mix).
#[allow(clippy::type_complexity)]
fn registered_car_of_json(json: &str) -> Result<(CarPhysicsConfig, GarageTables, FuelFlow, Option<String>, Option<TyreConstruction>), WorldError> {
    if let Ok(serde_json::Value::Object(mut obj)) = serde_json::from_str::<serde_json::Value>(json)
        && obj.get("config").is_some_and(serde_json::Value::is_object)
    {
        if let Some(k) = obj.keys().find(|k| !["config", "garage", "fuel", "carId", "tyreConstruction"].contains(&k.as_str())) {
            return Err(WorldError::Garage(GarageError(format!("envelope has no field {k:?}"))));
        }
        let garage = match obj.get("garage") {
            None | Some(serde_json::Value::Null) => GarageTables::REGISTERED_DEFAULT,
            Some(g) => GarageTables::from_json_value(g).map_err(WorldError::Garage)?,
        };
        let fuel = match obj.get("fuel") {
            None | Some(serde_json::Value::Null) => FuelFlow::default(),
            Some(f) => FuelFlow::from_json_value(f).map_err(|e| WorldError::Garage(GarageError(e)))?,
        };
        let car_id = match obj.get("carId") {
            None | Some(serde_json::Value::Null) => None,
            Some(serde_json::Value::String(id)) if !id.is_empty() => Some(id.clone()),
            Some(_) => return Err(WorldError::Garage(GarageError("carId: not a non-empty string".to_string()))),
        };
        let construction = match obj.get("tyreConstruction") {
            None | Some(serde_json::Value::Null) => None,
            Some(serde_json::Value::String(name)) if TyreConstruction::from_name(name).is_some() => TyreConstruction::from_name(name),
            Some(c) => return Err(WorldError::Garage(GarageError(format!("tyreConstruction: not one of radialSlick, biasSlick, f1Slick, treaded ({c})")))),
        };
        let config = CarPhysicsConfig::from_json_value(obj.remove("config").unwrap_or_default()).map_err(WorldError::Config)?;
        return Ok((config, garage, fuel, car_id, construction));
    }
    // A bare config, read from the text as before
    Ok((CarPhysicsConfig::from_json_str(json).map_err(WorldError::Config)?, GarageTables::REGISTERED_DEFAULT, FuelFlow::default(), None, None))
}

/// A built-in car's fuel flow (its TS profile's): the AMG GT3's `fuelFlowKgS`; the LC26's profile gives none.
fn builtin_fuel_flow(vehicle_code: u32) -> FuelFlow {
    if vehicle_code == lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3 { FuelFlow::Constant(0.036) } else { FuelFlow::default() }
}

/// A car's render pose.
#[allow(clippy::cast_possible_truncation)]
fn pose_frame_of(slot: &CarSlot) -> CarPoseFrame {
    let v = &slot.vehicle;
    let t = &v.telemetry;
    let w = &v.wheels;
    let mut p = CarPoseFrame::zeroed();
    // The model origin (CG less `cg_height` along body up), which the renderer places the body mesh at
    p.pos = [v.model_position.x, v.model_position.y, v.model_position.z];
    p.quat = [v.quaternion.x, v.quaternion.y, v.quaternion.z, v.quaternion.w];
    p.vel = [v.velocity.x as f32, v.velocity.y as f32, v.velocity.z as f32];
    p.yaw_rate = v.angular_velocity.y as f32;
    p.steer_angle = (0.5 * (w[0].steer_rad + w[1].steer_rad)) as f32;
    p.speed_kmh = (v.speed_ms() * 3.6) as f32;
    p.rpm = t.rpm as f32;
    p.throttle = t.throttle as f32;
    p.brake = t.brake as f32;
    p.wheel_spin_rad = f4(core::array::from_fn(|i| w[i].rotation_rad));
    p.wheel_hub_y = f4(core::array::from_fn(|i| w[i].hub_y));
    p.wheel_slip_norm = f4(core::array::from_fn(|i| w[i].slip_of_peak));
    p.brake_disc_temp_c = f4(core::array::from_fn(|i| w[i].brake_disc.surface_temp_c));
    p.car_index = u16::from(slot.car_index);
    p.gear = i8::try_from(v.gear).unwrap_or(0);
    p.active_aero_mode = if t.drs_open { aero_mode::X_MODE } else { aero_mode::Z_MODE };
    p.surface_codes = t.surface.map(|k| k as u8);
    if v.model == PhysicsModel::V4 {
        // The water each tyre sweeps (L/s) and the flow through the diffuser: the forward airspeed, less the share
        // of the floor's downforce lost to stall
        p.wheel_water_flux = f4(core::array::from_fn(|i| w[i].water_flux));
        let air = Vec3::new(v.velocity.x - v.wind_world.x, v.velocity.y - v.wind_world.y, v.velocity.z - v.wind_world.z);
        let forward = air.x * v.ez.x + air.y * v.ez.y + air.z * v.ez.z;
        p.diffuser_vel_ms = finite32(forward * (1.0 - v.v4_aero.floor_stall_fraction));
    }
    let mut flags = pose_flag::VALID;
    if slot.car_index == 0 {
        flags |= pose_flag::PLAYER;
    }
    if w.iter().any(|x| x.grounded) {
        flags |= pose_flag::ON_TRACK;
    }
    if t.wall_contact {
        flags |= pose_flag::WALL_CONTACT;
    }
    if slot.retired {
        flags |= pose_flag::RETIRED;
    }
    // In the pit lane: half the car or more (two wheels) on its surface, or driven by the AI pit-lane state machine
    if t.surface.iter().filter(|k| **k == SurfaceKind::Pitlane).count() >= 2 || slot.pit.in_pit_lane() {
        flags |= pose_flag::IN_PIT;
    }
    if t.brake > 0.05 {
        flags |= pose_flag::BRAKE_LIGHT;
    }
    p.flags = flags;
    p
}

/// The V4 car's own HUD fields: the chassis's twist, the pads, the tyres' graining, blistering and flat spots from
/// the V4 heat and the 64-bin flat-spot profile, each patch's pneumatic trail, hydroplaning lift, lock share (how far
/// the wheel is towards locked under braking, 0..1) and marble pickup, and the wake's downforce and cooling deficits
/// from the V4 wake (with or without an AI track).
/// The HUD's damage readout (the page's `PlayerDamageStatus`): the body's zones, each corner's suspension, the damage
/// overall and [`abi::hud_damage_flag`]'s punctures, car out and steering pull.
fn write_hud_damage(h: &mut HudFrame, d: &CarDamage, engine: &EngineHealth) {
    use abi::hud_damage_flag as f;
    h.damage_body = [d.front, d.rear, d.left, d.right].map(|x| x as f32);
    h.damage_suspension = d.suspension.map(|x| x as f32);
    h.damage_overall = d.overall() as f32;
    let mut bits = 0;
    for (p, bit) in d.punctured.iter().zip([f::PUNCTURE_FR, f::PUNCTURE_FL, f::PUNCTURE_RR, f::PUNCTURE_RL]) {
        if *p {
            bits |= bit;
        }
    }
    if d.terminal {
        bits |= f::TERMINAL;
    }
    if engine.failed.is_some() {
        bits |= f::ENGINE_FAILED;
    } else if engine.power_loss > 0.0 {
        bits |= f::ENGINE_DAMAGED;
    }
    bits |= match d.steering_pull(STEERING_PULL_THRESHOLD_RAD) {
        Some(SteeringPull::Left) => f::PULL_LEFT,
        Some(SteeringPull::Right) => f::PULL_RIGHT,
        None => 0,
    };
    h.damage_flags = bits;
}

/// Whether the car has a battery to show: a hybrid's or an electric drive's store, which deploys or harvests. The
/// cars without one carry a placeholder store (1 J, nothing in or out).
fn has_battery(v: &VehiclePhysics) -> bool {
    let e = &v.config.ers;
    e.ers_max_charge > 1.0 && (e.ers_max_deploy > 0.0 || e.max_harvest_w > 0.0)
}

/// The HUD's `ers_mode` ([`abi::hud_ers_mode`]): the car's performance mode where it has the modes to choose from.
fn hud_ers_mode(v: &VehiclePhysics) -> u8 {
    use lc_sim::config::PerformanceModeName as M;
    let cfg = &v.config;
    if !(cfg.ers.ers_max_deploy > 0.0 && cfg.hybrid_dials.is_none() && cfg.electric_drive.is_none()) {
        return abi::hud_ers_mode::NONE;
    }
    match v.performance_mode {
        M::Psh => abi::hud_ers_mode::PSH,
        M::Rac => abi::hud_ers_mode::RAC,
        M::Bal => abi::hud_ers_mode::BAL,
        M::Lic => abi::hud_ers_mode::LIC,
        M::Chr => abi::hud_ers_mode::CHR,
    }
}

/// The HUD's `overtake_state` ([`abi::hud_overtake_state`]) under the 2026 straight-mode rules.
fn hud_overtake_state(e: &EnergyRules, v: &VehiclePhysics) -> u8 {
    if v.model != PhysicsModel::V4 || v.ers2026.is_none() || e.rules != OvertakingRules::StraightMode2026 {
        abi::hud_overtake_state::NONE
    } else if e.in_use {
        abi::hud_overtake_state::IN_USE
    } else if e.available(v.in_race) {
        abi::hud_overtake_state::AVAILABLE
    } else {
        abi::hud_overtake_state::UNAVAILABLE
    }
}

/// `HudFrame.guide_grip`, what the page's braking guide allows for: each tyre's own grip (its tread and pressure, the
/// rubber and marbles under it, any damage) and on a wet road the wet rubber's temperature term at a corner's slip, the
/// four's mean. The water film is the guide's own to plan for. Read by nothing that drives a car.
fn guide_grip(v: &VehiclePhysics) -> f64 {
    let mut sum = 0.0;
    for (i, w) in v.wheels.iter().enumerate() {
        let tyre = v.tyre(usize::from(!w.is_front));
        let c = &v.v4_heat.corners[i];
        let cure = tread_condition_grip(c.xi_cure, w.grain_level, w.blister_level, &tyre.v4_cure);
        let mut g = w.condition_grip * cure * v.wheel_evo_grip[i] * v.damage_grip[i];
        let wetness = v.wheel_wetness(i);
        if wetness > 0.0 {
            let traits = tyre.data.wet_traits.as_ref().unwrap_or(&SLICK_TRAITS);
            g *= evaluate_wlf_grip_multiplier(traits, w.surface_temp_c, GUIDE_SLIP_MS, w.fz, wetness);
        }
        sum += g;
    }
    sum / 4.0
}

/// The slip the guide's wet term is taken at (m/s): a corner's.
const GUIDE_SLIP_MS: f64 = 2.0;

/// The lap's energy left (J). Under the 2026 rules a lap's recharge is limited and its deployment is not; a car with a
/// deploy allowance a lap has what is left of that, as far as its store holds it.
fn write_hud_lap_energy(h: &mut HudFrame, v: &VehiclePhysics) {
    let cap = v.config.ers.deploy_per_lap_j;
    let capped = v.ers2026.is_none() && has_battery(v) && cap > 0.0 && cap.is_finite();
    h.ers_deploy_left_j = if capped { finite32(crate::js::max(0.0, crate::js::min(cap - v.lap_deploy_j, v.ers_energy_j))) } else { -1.0 };
    if v.ers2026.is_some() && has_battery(v) {
        // (no limit, behind the safety car in Low Grip: both read as none)
        let limit = v.ers_recharge_limit_j();
        h.ers_recharge_limit_j = finite32(limit);
        h.ers_recharge_left_j = finite32(crate::js::max(0.0, limit - v.lap_harvest_j));
    }
}

fn write_hud_v4(h: &mut HudFrame, slot: &CarSlot) {
    let v = &slot.vehicle;
    h.guide_grip = finite32(guide_grip(v));
    h.chassis_twist_rad = finite32(v.chassis_twist_rad);
    for (i, w) in v.wheels.iter().enumerate() {
        let c = &v.v4_heat.corners[i];
        h.brake_pad_temp_c[i] = finite32(c.t_pad);
        h.tyre_graining[i] = finite32(c.grain);
        h.tyre_blistering[i] = finite32(c.blister);
        h.flat_spot_amp_mm[i] = finite32(v.v4_heat.flat[i].max_drop_m * 1000.0);
        h.pneumatic_trail_m[i] = finite32(w.pneumatic_trail_m);
        h.hydroplane_lift_frac[i] = finite32(crate::js::clamp(w.hydroplane_ratio, 0.0, 1.0));
        h.lock_share[i] = finite32(crate::js::clamp(-w.slip_ratio, 0.0, 1.0));
        h.marble_pickup[i] = finite32(crate::js::clamp(v.wheel_marble_level[i], 0.0, 1.0));
        h.brake_core_temp_c[i] = finite32(w.brake_disc.core_temp_c);
        h.brake_pad_mu[i] = finite32(w.brake_disc.mu_factor);
        h.tyre_band_wear[i] = w.band_wear.map(finite32);
    }
    h.total_power_kw = finite32(v.driveshaft_power_w / 1000.0);
    write_hud_lap_energy(h, v);
    let mut kerb_hits = [0.0; 4];
    let mut kerb_hz = [0.0; 2];
    v.read_kerb_hits(&mut kerb_hits, &mut kerb_hz);
    h.wheel_kerb_hit = kerb_hits.map(finite32);
    h.kerb_hit_hz = kerb_hz.map(finite32);
    let wk = &v.v4_wake;
    h.wake_df_deficit = finite32(1.0 - 0.5 * (wk.front_downforce_multiplier + wk.rear_downforce_multiplier));
    h.wake_cooling_deficit = finite32(1.0 - wk.cooling_airflow_multiplier);
    h.sector_times_ms_valid = slot.lap.sector_valid_mask;
    h.sector_times_ms = slot.lap.sector_times_ms.map(finite32);
    h.best_sector_times_ms = slot.lap.best_sector_times_ms.map(finite32);
    let mut tl_flags = u32::from(slot.track_limits.wheel_off_mask & 0x0f);
    if slot.track_limits.all_four_off {
        tl_flags |= abi::hud_track_limit_flag::ALL_FOUR_OFF;
    }
    h.track_limit_flags = tl_flags;
    h.wheel_off_edge_m = slot.track_limits.wheel_off_m;
}

impl SimWorld {
    /// Registers (or replaces) the car `vehicle_code` names, from its JSON: any fleet or modded car, without
    /// carrying it in the bundle. A registered code wins over a built-in one. The JSON is either
    ///
    /// - a bare `CarPhysicsConfig`, which gets [`GarageTables::REGISTERED_DEFAULT`] (a 30 kg fuel load, the 12.6
    ///   steering ratio, no static toe, the diff set in the garage), or
    /// - an envelope `{"config": CarPhysicsConfig, "garage": {...}, "fuel": {...}, "carId": "...",
    ///   "tyreConstruction": "..."}` (`v4-aids-serializer.ts` `serializeCarConfigEnvelopeJson`), every field but
    ///   `config` optional: `garage` read by [`GarageTables::from_json_value`], `fuel` by [`FuelFlow::from_json_value`],
    ///   `carId` the car's model id (`"lc25"`, `"oreca-07"`, …), by which a car spawned on V4 gets V4's own values
    ///   ([`crate::v4_calibration`]), and `tyreConstruction` how its tyres are built (`"radialSlick"`, `"biasSlick"`,
    ///   `"f1Slick"` or `"treaded"`, [`TyreConstruction`]), which a car spawned on V4 runs over its id's (a radial
    ///   slick when neither says).
    ///
    /// # Errors
    /// [`WorldError::Config`] when the JSON (or the envelope's `config`) is not a car config, [`WorldError::Garage`]
    /// when the envelope has another field, its `garage` or `fuel` does not read, its `carId` is not a non-empty
    /// string or its `tyreConstruction` not one of the four. The car registered before stays.
    pub fn register_car_config_json(&mut self, vehicle_code: u32, json: &str) -> Result<(), WorldError> {
        let (config, garage, fuel, car_id, construction) = registered_car_of_json(json)?;
        self.forget_own_limits(vehicle_code);
        match self.fuel_flows.iter_mut().find(|(c, _)| *c == vehicle_code) {
            Some(entry) => entry.1 = fuel,
            None => self.fuel_flows.push((vehicle_code, fuel)),
        }
        match self.car_ids.iter_mut().find(|(c, ..)| *c == vehicle_code) {
            Some(entry) => (entry.1, entry.2) = (car_id, construction),
            None => self.car_ids.push((vehicle_code, car_id, construction)),
        }
        match self.configs.iter_mut().find(|(c, ..)| *c == vehicle_code) {
            Some(entry) => {
                entry.1 = config;
                entry.2 = garage;
            }
            None => self.configs.push((vehicle_code, config, garage)),
        }
        Ok(())
    }

    /// The player's driver layer for grid place `car_idx`, from its JSON (`driver_aids::DriverAidsConfig`): the
    /// steering assist, the rim-rate limit, the TC and the ABS, and the gearbox automation onto the car. It is kept
    /// for the place, so a car spawned there later gets it; the car there now gets it at once, its controllers from
    /// rest. A layer that is off (`enabled: false`) takes it away: the car drives on the raw inputs again.
    ///
    /// # Errors
    /// A bad index, or JSON that is not a driver layer (the message names the field); the layer before stays.
    pub fn set_driver_aids(&mut self, car_idx: usize, json: &str) -> Result<(), String> {
        let idx = grid_place(car_idx).map_err(|e| e.to_string())?;
        let config = DriverAidsConfig::from_json_str(json)?;
        let config = config.enabled.then_some(config);
        if let Some(slot) = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx) {
            slot.aids = config.clone().map(|c| Box::new(DriverAids::new(c, &mut slot.vehicle)));
        }
        self.driver_aids[idx] = config;
        Ok(())
    }

    /// The steering devices of grid place `car_idx`'s next steps, for [`Self::step_500hz`] (`step_sab_image` reads
    /// them off the input frame): which of keys, stick, wheel, mouse or touch steers, for the driver layer.
    ///
    /// # Errors
    /// [`WorldError::CarIndex`]; nothing is set when no car is there.
    pub fn set_driver_devices(&mut self, car_idx: usize, devices: DriverDevices) -> Result<(), WorldError> {
        let idx = grid_place(car_idx)?;
        if let Some(slot) = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx) {
            slot.devices = Some(devices);
        }
        Ok(())
    }

    /// The circuit's ground, from an `LCTG` blob (`track-codec.ts`).
    ///
    /// # Errors
    /// [`WorldError::Track`] when the blob does not decode.
    pub fn load_track_lctg(&mut self, bytes: &[u8]) -> Result<(), WorldError> {
        self.ground = Ground::Collider(Arc::new(TrackColliderQuery::from_lctg_bytes(bytes).map_err(WorldError::Track)?));
        Ok(())
    }

    /// The circuit's ground from an `LCTG` blob's head and its arrays, taken over without a copy.
    ///
    /// # Errors
    /// [`WorldError::Track`] when they do not make a collider.
    pub fn load_track_parts(&mut self, head: &[u8], parts: ColliderParts) -> Result<(), WorldError> {
        self.ground = Ground::Collider(Arc::new(TrackColliderQuery::from_parts(head, parts).map_err(WorldError::Track)?));
        Ok(())
    }

    /// The circuit's ground, already decoded and shared with other worlds on it.
    pub fn set_collider(&mut self, collider: Arc<TrackColliderQuery>) {
        self.ground = Ground::Collider(collider);
    }

    /// The circuit's barriers, already decoded and shared with other worlds on it.
    pub fn set_walls(&mut self, walls: Option<Arc<TrackWallQuery>>) {
        self.walls = walls;
        self.keep_ai_off_barriers();
    }

    /// The AI's road, where the circuit is loaded, short of what these barriers stand on.
    fn keep_ai_off_barriers(&mut self) {
        let walls = self.walls.as_deref().filter(|_| self.physics_model == PhysicsModel::V4);
        if let Some(ai) = self.ai.as_deref_mut() {
            Arc::make_mut(&mut ai.track).keep_off_barriers(walls);
        }
    }

    /// The circuit's barriers, from an `LCTW` blob.
    ///
    /// # Errors
    /// [`WorldError::Track`] when the blob does not decode.
    pub fn load_walls_lctw(&mut self, bytes: &[u8]) -> Result<(), WorldError> {
        self.walls = Some(Arc::new(TrackWallQuery::from_lctw_bytes(bytes).map_err(WorldError::Track)?));
        self.keep_ai_off_barriers();
        Ok(())
    }

    /// The `LCS4` setup (`setup-wire.ts`) for grid place `car_idx`: put on the car now if it is there, and on the car
    /// spawned there later.
    ///
    /// # Errors
    /// [`WorldError::CarIndex`] or [`WorldError::Setup`]; the setup already there stays.
    pub fn load_setup_lcs4(&mut self, car_idx: usize, bytes: &[u8]) -> Result<(), WorldError> {
        let idx = grid_place(car_idx)?;
        let setup = decode_chassis_setup_wire(bytes).map_err(WorldError::Setup)?;
        self.setups[idx] = Some(setup);
        if let Some(slot) = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx) {
            // (a setup's steering ratio is on the car's own lock)
            let lent = slot.take_lock_back();
            let g = slot.garage.get_or_insert_with(|| SlotGarage { base: SetupBase::of(&slot.vehicle.config), tables: None, chassis: ChassisSetup::default(), race_fuel: false });
            apply_chassis_setup(&mut slot.vehicle, g, &setup);
            if let Some(rad) = lent {
                slot.lend_lock(rad);
            }
        }
        Ok(())
    }

    /// A car of `vehicle_code` at grid place `car_idx` (0 is the player's, on four 2 kHz substeps; the others AI-lite
    /// on two unless `all_full_2khz`), seated on the ground at (x, z) heading `yaw_rad` at `speed_ms`, with the setup
    /// loaded for that place. A car already there is replaced. `y` is the caller's height: the car is seated on the
    /// topmost surface at (x, z), as `reset` places it, so `y` is checked but not used.
    ///
    /// # Errors
    /// [`WorldError::CarIndex`], [`WorldError::UnknownVehicle`], [`WorldError::Config`] or [`WorldError::BadPose`].
    #[allow(clippy::too_many_arguments)]
    pub fn spawn_car(&mut self, car_idx: usize, vehicle_code: u32, x: f64, y: f64, z: f64, yaw_rad: f64, speed_ms: f64) -> Result<(), WorldError> {
        let idx = grid_place(car_idx)?;
        if ![x, y, z, yaw_rad, speed_ms].iter().all(|v| v.is_finite()) {
            return Err(WorldError::BadPose);
        }
        let car = self.settled_car(self.spawn_inputs(idx, vehicle_code, [x, z, yaw_rad, speed_ms])?);
        let (mut v, g) = (car.vehicle.clone(), car.garage.clone());
        let (car_id, construction, tyres) = (&car.inputs.car_id, car.inputs.construction, car.inputs.tyres);
        // The set's cold pressures over the compound's own, and a cold start spent once the car is out (`resetToStartGrid`)
        tyres.apply_cold_pressures(&mut v);
        v.cold_garage_start = false;
        self.race[idx].apply_to(&mut v);
        self.live[idx].apply_to(&mut v, g.tables.is_some_and(|t| t.cockpit_diff));
        let energy = EnergyRules::at_spawn(self.overtaking[idx], self.race_control[idx], &mut v, speed_ms);
        let code = car_code_of(idx);
        v.engine_wear = self.engine_wear[idx];
        let mut slot = CarSlot::new(v, core::str::from_utf8(&code).unwrap_or("CAR"), idx != 0, self.damage_levels[idx]);
        #[allow(clippy::cast_possible_truncation)]
        {
            slot.car_index = idx as u8;
        }
        slot.vehicle_code = vehicle_code;
        slot.garage = Some(g);
        // V4's own flow for a measured car, else the profile's (the registration's, or the built-in's)
        let v4_flow = if slot.vehicle.model == PhysicsModel::V4 { car_id.as_deref().and_then(crate::v4_calibration::fuel_flow) } else { None };
        slot.fuel_flow = match (v4_flow, self.fuel_flows.iter().find(|(c, _)| *c == vehicle_code)) {
            (Some(f), _) => f,
            (None, Some((_, f))) => f.clone(),
            (None, None) => builtin_fuel_flow(vehicle_code),
        };
        slot.burns_fuel = self.fuel_use[idx];
        slot.calibration = crate::v4_calibration::AppliedCalibration::of(car_id.as_deref(), slot.vehicle.model);
        if slot.vehicle.model == PhysicsModel::V4 && construction.is_some() {
            slot.calibration.tyre_construction = construction;
        }
        slot.energy = energy;
        // The place's driver layer, from rest
        slot.aids = self.driver_aids[idx].clone().map(|c| Box::new(DriverAids::new(c, &mut slot.vehicle)));
        // The wake trails go by slot: a new car starts with none, and one put in between moves the later cars' along
        let n = self.slots.len();
        match self.slots.binary_search_by_key(&slot.car_index, |s| s.car_index) {
            Ok(k) => {
                self.slots[k] = slot;
                self.wake_trails[k] = LagrangianWakeTrail::default();
            }
            Err(k) => {
                self.slots.insert(k, slot);
                self.wake_trails[k..=n].rotate_right(1);
                self.wake_trails[k] = LagrangianWakeTrail::default();
            }
        }
        self.forget_projection_hints();
        Ok(())
    }

    /// The circuit as the cars are told of it, for every car now and later: the JSON the TS session builds (see
    /// [`CircuitRules`]). Where a car is on the lap is its place on the AI track ([`Self::load_ai_track`]); without
    /// one no car is on a lap, so no zone opens and the lap's energy never resets.
    ///
    /// # Errors
    /// JSON that is not a circuit; nothing changes.
    pub fn load_circuit_json(&mut self, json: &str) -> Result<(), String> {
        let c = Arc::new(CircuitRules::from_json_str(json)?);
        let gates_changed = self.sector_gates != c.sector_starts_m;
        for s in &mut self.slots {
            CircuitRules::apply_to(Some(&c), self.overtaking[usize::from(s.car_index)], &mut s.vehicle);
            if gates_changed {
                s.lap.reset_sectors();
            }
        }
        self.sector_gates = c.sector_starts_m;
        self.circuit = Some(c);
        Ok(())
    }

    /// Sets the V4 sector split gates along the lap (`s2_m` completes S1 / starts S2, `s3_m` completes S2 / starts S3).
    ///
    /// # Errors
    /// Non-finite values, `!(0 < s2_m < s3_m)`, or `s3_m >= track_length` when an AI track or circuit is loaded;
    /// nothing changes on error.
    pub fn set_sector_gates(&mut self, s2_m: f64, s3_m: f64) -> Result<(), String> {
        if !(s2_m.is_finite() && s3_m.is_finite() && s2_m > 0.0 && s2_m < s3_m) {
            return Err(format!("sector gates: [{s2_m}, {s3_m}] must be finite with 0 < s2_m < s3_m"));
        }
        if let Some(f) = self.ai.as_deref()
            && s3_m >= f.track.length_m
        {
            return Err(format!("sector gates: s3_m ({s3_m}) must be < track length ({})", f.track.length_m));
        }
        if let Some(c) = self.circuit.as_deref()
            && s3_m >= c.lap_length_m
        {
            return Err(format!("sector gates: s3_m ({s3_m}) must be < circuit lapLengthM ({})", c.lap_length_m));
        }
        self.sector_gates = Some([s2_m, s3_m]);
        for s in &mut self.slots {
            s.lap.reset_sectors();
        }
        Ok(())
    }

    /// Configured sector split gates `[s2_m, s3_m]` (m), if any.
    #[must_use]
    pub const fn sector_gates(&self) -> Option<[f64; 2]> {
        self.sector_gates
    }

    /// Whether grid place `car_idx`'s fuel burns (`burnsFuel`: the realism's fuel use, or a race's fuel load), for
    /// the car there now and one spawned later. Off unless the session turns it on, as in the TS.
    ///
    /// # Errors
    /// A bad index.
    pub fn set_fuel_use(&mut self, car_idx: usize, on: bool) -> Result<(), WorldError> {
        let idx = grid_place(car_idx)?;
        self.fuel_use[idx] = on;
        if let Some(s) = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx) {
            s.burns_fuel = on;
        }
        Ok(())
    }

    /// `setRaceFuel`: a race's fuel load in the car at grid place `car_idx`, in kg. `Some((need_kg, own_offset))` puts
    /// in `need_kg` plus, with `own_offset` (the player's car), the garage's `fuelDeltaKg`, within the car's tank
    /// (`GarageTables` `fuel_min_kg`..`fuel_max_kg`); a garage change then leaves it. `None` takes the race's load out
    /// and fills the garage's. A spawn at the place fills the garage's, as the TS's start does (a race puts its load in
    /// after the start). Whether it burns is [`Self::set_fuel_use`]'s.
    ///
    /// # Errors
    /// A bad index, no car at the place, or a `need_kg` that is not finite.
    pub fn set_race_fuel(&mut self, car_idx: usize, load: Option<(f64, bool)>) -> Result<(), String> {
        let idx = grid_place(car_idx).map_err(|e| e.to_string())?;
        if load.is_some_and(|(kg, _)| !kg.is_finite()) {
            return Err("race fuel: needKg is not a number".into());
        }
        let s = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx).ok_or_else(|| format!("race fuel: no car at grid place {idx}"))?;
        let g = s.garage.get_or_insert_with(|| SlotGarage { base: SetupBase::of(&s.vehicle.config), tables: None, chassis: ChassisSetup::default(), race_fuel: false });
        let t = g.tables.unwrap_or(GarageTables::REGISTERED_DEFAULT);
        let kg = match load {
            Some((need, own)) => {
                let offset = if own { g.chassis.fuel_delta_kg } else { 0.0 };
                crate::js::max(t.fuel_min_kg, crate::js::min(t.fuel_max_kg, need + offset))
            }
            None => t.starting_fuel_kg(g.chassis.fuel_delta_kg),
        };
        g.race_fuel = load.is_some();
        s.vehicle.set_fuel_mass(kg);
        s.vehicle.refresh_static_geometry();
        Ok(())
    }

    /// Restore a V4 field car's remaining fuel, including amounts below the garage minimum.
    ///
    /// # Errors
    /// The place is empty, outside the field or the player's, the car is V3, or the load is negative or nonfinite.
    pub fn set_car_fuel(&mut self, car_idx: usize, kg: f64, burns: bool) -> Result<(), String> {
        let idx = grid_place(car_idx).map_err(|e| e.to_string())?;
        if idx == 0 || !kg.is_finite() || kg < 0.0 {
            return Err("field fuel requires a field slot and a finite nonnegative load".into());
        }
        let s = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx).ok_or_else(|| format!("field fuel: no car at grid place {idx}"))?;
        if s.vehicle.model != PhysicsModel::V4 {
            return Err("field fuel requires V4".into());
        }
        s.fill_v4_tank(kg);
        s.burns_fuel = burns;
        self.fuel_use[idx] = burns;
        Ok(())
    }

    /// A pit stop's work on grid place `car_idx`'s car ([`PitService`]): a new set of tyres
    /// ([`VehiclePhysics::fit_new_tyre_set`]), its compound also the place's for a later spawn, and the damage repaired,
    /// the car back in the race if the damage had retired it. V4 can also add fuel. The battery keeps its charge.
    ///
    /// # Errors
    /// A bad index or JSON, no car at the place or refuelling on V3. A refusal changes nothing.
    pub fn pit_service_json(&mut self, car_idx: usize, json: &str) -> Result<(), String> {
        let idx = grid_place(car_idx).map_err(|e| e.to_string())?;
        let work = PitService::from_json_str(json)?;
        let Some(s) = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx) else {
            return Err(format!("pit service: no car at grid place {idx}"));
        };
        if let Some(kg) = work.fuel_kg {
            if s.vehicle.model != PhysicsModel::V4 {
                return Err("refuelling requires V4".into());
            }
            if kg > 0.0 {
                s.fill_v4_tank(s.vehicle.fuel_mass_kg() + kg);
            }
        }
        if work.new_set {
            let v = &mut s.vehicle;
            let compound = work.compound.map_or(v.compound, |c| v.config.compound_for_slot(c));
            v.fit_new_tyre_set(compound);
            if work.compound.is_some() {
                self.tyres[idx].compound = work.compound;
            }
        }
        if work.repair {
            s.repair();
        }
        Ok(())
    }

    /// The session's realism (`setSimRealism`, [`crate::session::sim_realism_from_json`]): the tread wear and
    /// graining scale, the share of the temperature and the water's grip loss, on every car now and every car spawned
    /// later. [`FULL_REALISM`] until set, as the TS's default.
    ///
    /// # Errors
    /// The JSON is not a level or the flags; the realism already set stays.
    pub fn set_sim_realism_json(&mut self, json: &str) -> Result<(), String> {
        let flags = crate::session::sim_realism_from_json(json)?;
        self.realism = flags;
        for s in &mut self.slots {
            s.vehicle.realism = flags;
        }
        Ok(())
    }

    /// The circuit the cars are told of, when loaded.
    #[must_use]
    pub fn circuit(&self) -> Option<&CircuitRules> {
        self.circuit.as_deref()
    }

    /// The overtaking aids grid place `car_idx` races with (`setOvertakingRules`): `"straight-mode-2026"`,
    /// `"drs-rear"` or `"none"` (the default: no flaps). A car's flaps open only on a loaded circuit's zones.
    ///
    /// # Errors
    /// A bad index or name; nothing changes.
    pub fn set_overtaking_rules(&mut self, car_idx: usize, rules: &str) -> Result<(), String> {
        let idx = grid_place(car_idx).map_err(|e| e.to_string())?;
        let rules = OvertakingRules::parse(rules)?;
        self.overtaking[idx] = rules;
        let low_grip = self.weather[idx].is_some_and(|w| w.low_grip);
        if let Some(s) = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx) {
            CircuitRules::apply_to(self.circuit.as_deref(), rules, &mut s.vehicle);
            apply_low_grip(&mut s.vehicle, low_grip, rules);
            s.energy.rules = rules;
        }
        Ok(())
    }

    /// The weather under the car at grid place `car_idx` (`setWeatherSample`; the JSON of [`WeatherSample`]), for the
    /// car there now and one spawned later: its water, wetness, air temperature and density, wind, road temperature
    /// and race control's low-grip call. It stands over the world's own water and wind for that car.
    ///
    /// # Errors
    /// A bad index or sample; nothing changes.
    pub fn set_weather_json(&mut self, car_idx: usize, json: &str) -> Result<(), String> {
        let idx = grid_place(car_idx).map_err(|e| e.to_string())?;
        let w = WeatherSample::from_json_str(json)?;
        self.weather[idx] = Some(w);
        let (rho, rules) = (self.air_density, self.overtaking[idx]);
        if let Some(s) = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx) {
            let rho_27 = rho.unwrap_or(s.vehicle.config.aero.air_density);
            w.apply_to(&mut s.vehicle, rho_27, rules);
        }
        Ok(())
    }

    /// The tyres of grid place `car_idx` (the JSON of [`TyreChoice`]): a compound given fits a new set on the car there
    /// now; its cold pressures and camber go on it now; all of it, and the cold start, on a car spawned there later.
    ///
    /// # Errors
    /// A bad index or choice; nothing changes.
    pub fn set_tyres_json(&mut self, car_idx: usize, json: &str) -> Result<(), String> {
        let idx = grid_place(car_idx).map_err(|e| e.to_string())?;
        let t = TyreChoice::from_json_str(json)?;
        self.tyres[idx] = t;
        if let Some(s) = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx) {
            let v = &mut s.vehicle;
            if let Some(c) = t.compound {
                let compound = v.config.compound_for_slot(c);
                v.set_compound(compound);
            }
            t.apply_camber(v);
            t.apply_cold_pressures(v);
        }
        Ok(())
    }

    /// The aero package of grid place `car_idx` (the JSON of [`AeroChoice`]), for the car there now and one spawned
    /// later.
    ///
    /// # Errors
    /// A bad index or package; nothing changes.
    pub fn set_aero_json(&mut self, car_idx: usize, json: &str) -> Result<(), String> {
        let idx = grid_place(car_idx).map_err(|e| e.to_string())?;
        let a = AeroChoice::from_json_str(json)?;
        self.aero[idx] = a;
        if let Some(s) = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx) {
            s.vehicle.set_v4_aero_package_deg(a.package_deg);
        }
        Ok(())
    }

    /// Whether the car at grid place `car_idx` races, and its energy session (the JSON of [`RaceSession`]), now and
    /// for a car spawned there later.
    ///
    /// # Errors
    /// A bad index or session; nothing changes.
    pub fn set_race_session_json(&mut self, car_idx: usize, json: &str) -> Result<(), String> {
        let idx = grid_place(car_idx).map_err(|e| e.to_string())?;
        let r = RaceSession::from_json_str(json)?;
        self.race[idx] = r;
        if let Some(s) = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx) {
            let was_racing = s.vehicle.in_race;
            r.apply_to(&mut s.vehicle);
            s.energy.session_changed(&mut s.vehicle, was_racing);
        }
        Ok(())
    }

    /// Race control's calls on the car at grid place `car_idx` (the JSON patch of [`RaceControl`]: `{"aidsLocked"?,
    /// "safetyCar"?, "pitLane"?, "autoOvertake"?}`), now and for a car spawned there later. Under the 2026 rules on V4:
    /// Overtake disabled while `aidsLocked` or `safetyCar` (B7.2.2 c, e), no recharge limit behind the safety car in
    /// Low Grip (C5.2.10), the lap ended where `pitLane` turns on (C5.2.2), and the player's Automatic Overtake.
    ///
    /// # Errors
    /// A bad index or JSON; nothing changes.
    pub fn set_race_control_json(&mut self, car_idx: usize, json: &str) -> Result<(), String> {
        let idx = grid_place(car_idx).map_err(|e| e.to_string())?;
        let rc = self.race_control[idx].patched(json)?;
        self.race_control[idx] = rc;
        if let Some(s) = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx) {
            s.energy.set_control(rc, &mut s.vehicle);
        }
        Ok(())
    }

    /// The energy buttons held by the driver of the car at grid place `car_idx` from the next step (a caller of
    /// [`Self::step_500hz`]; [`Self::step_sab_image`] takes the player's from its input frame).
    ///
    /// # Errors
    /// [`WorldError::CarIndex`] when no car is at that place.
    pub fn set_energy_buttons(&mut self, car_idx: usize, buttons: EnergyButtons) -> Result<(), WorldError> {
        let idx = grid_place(car_idx)?;
        let slot = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx).ok_or(WorldError::CarIndex(u32::try_from(car_idx).unwrap_or(u32::MAX)))?;
        slot.energy.buttons = buttons;
        Ok(())
    }

    /// The cockpit dials of grid place `car_idx` turned while driving (the JSON of [`LiveControls`], `setLiveTuner`'s
    /// patch): brake bias, engine map, ERS mode and the TC, TC2, TC slip-angle and ABS levels. The fields a call
    /// carries go on the car there at once, its controllers running on, and are kept for a car spawned there later;
    /// a later [`Self::set_driver_aids`] sets the levels anew. Neither `PROTOCOL_VERSION` nor the input frame changes.
    ///
    /// # Errors
    /// A bad index or JSON; nothing changes.
    pub fn set_live_controls_json(&mut self, car_idx: usize, json: &str) -> Result<(), String> {
        let idx = grid_place(car_idx).map_err(|e| e.to_string())?;
        let (now, after) = LiveControls::from_json_str(json, &self.live[idx])?;
        self.live[idx] = after;
        if let Some(c) = self.driver_aids[idx].as_mut() {
            now.apply_to_aids(c);
        }
        if let Some(s) = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx) {
            let cockpit_diff = s.garage.as_ref().and_then(|g| g.tables).is_some_and(|t| t.cockpit_diff);
            now.apply_to(&mut s.vehicle, cockpit_diff);
            if let Some(a) = s.aids.as_mut() {
                now.apply_to_aids(&mut a.config);
            }
        }
        Ok(())
    }

    /// The damage level of grid place `car_idx` (`"off"`, `"reduced"`, the default, or `"full"`), for the car there
    /// now and one spawned later.
    ///
    /// # Errors
    /// A bad index or name; nothing changes.
    pub fn set_damage_level(&mut self, car_idx: usize, level: &str) -> Result<(), String> {
        let idx = grid_place(car_idx).map_err(|e| e.to_string())?;
        let level = parse_damage_level(level)?;
        self.damage_levels[idx] = level;
        if let Some(s) = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx) {
            s.damage.level = level;
        }
        Ok(())
    }

    /// Whether the engine of the car at grid place `car_idx` can be harmed (V4: over-rev, boiling coolant, a radiator
    /// blocked by front damage; [`lc_sim::vehicle::engine_health`]), for the car there and every later spawn. Off by
    /// default, and independent of the damage setting: off, the model is inert.
    ///
    /// # Errors
    /// A bad index.
    pub fn set_engine_wear(&mut self, car_idx: usize, on: bool) -> Result<(), String> {
        let idx = grid_place(car_idx).map_err(|e| e.to_string())?;
        self.engine_wear[idx] = on;
        if let Some(s) = self.slots.iter_mut().find(|s| usize::from(s.car_index) == idx) {
            s.vehicle.engine_wear = on;
        }
        Ok(())
    }

    /// Which V4 parts the car at grid place `car_idx` runs, and which it falls back to V3 for
    /// ([`lc_sim::v4::coverage`]); `None` for an empty place or a bad index.
    #[must_use]
    pub fn v4_coverage(&self, car_idx: usize) -> Option<lc_sim::v4::coverage::V4Coverage> {
        let idx = grid_place(car_idx).ok()?;
        self.slots.iter().find(|s| usize::from(s.car_index) == idx).map(|s| s.vehicle.v4_coverage())
    }

    /// What V4 applied to the car at grid place `car_idx` at its spawn ([`crate::v4_calibration::AppliedCalibration`]);
    /// `None` for an empty place or a bad index.
    #[must_use]
    pub fn v4_calibration(&self, car_idx: usize) -> Option<&crate::v4_calibration::AppliedCalibration> {
        let idx = grid_place(car_idx).ok()?;
        self.slots.iter().find(|s| usize::from(s.car_index) == idx).map(|s| &s.calibration)
    }

    /// [`Self::v4_coverage`] as JSON, for a debug readout: `{v4, tyre: [front, rear], aeroMap4d, wishbone: [front,
    /// rear], drivelineCn, heaveInerter: [front, rear]}`, all booleans, what the world does for every car
    /// ([`WORLD_COVERAGE`]: `pitLimiter`, `inPit`), and `calibration`, what V4 applied to the car
    /// ([`crate::v4_calibration::AppliedCalibration::to_json`]: `identified: false` is a car registered without a
    /// `carId`, which runs its config as given).
    ///
    /// # Errors
    /// A bad index, or no car at the place.
    pub fn v4_coverage_json(&self, car_idx: usize) -> Result<String, String> {
        let c = self.v4_coverage(car_idx).ok_or_else(|| format!("v4 coverage: no car at grid place {car_idx}"))?;
        let parts = lc_sim::serde_json::to_string(&c).map_err(|e| e.to_string())?;
        // The parts in their own order, what the world does for the car, then the calibration
        let k = self.v4_calibration(car_idx).map(crate::v4_calibration::AppliedCalibration::to_json).unwrap_or_default();
        Ok(format!("{},{WORLD_COVERAGE},\"calibration\":{k}}}", parts.strip_suffix('}').unwrap_or(&parts)))
    }

    /// Standing water on the road (mm; not finite or below 0 is dry), for every car now and later that has no weather
    /// of its own ([`Self::set_weather_json`]).
    pub fn set_water_mm(&mut self, water_mm: f64) {
        let mm = if water_mm.is_finite() { crate::js::max(0.0, water_mm) } else { 0.0 };
        self.water_mm = mm;
        self.wetness = wetness_from_water(mm);
        for s in self.slots.iter_mut().filter(|s| self.weather[usize::from(s.car_index)].is_none()) {
            s.vehicle.water_mm = mm;
        }
    }

    /// Standing water on the road (mm).
    #[must_use]
    pub const fn water_mm(&self) -> f64 {
        self.water_mm
    }

    /// The transport's step (`WasmSimWorldLike.step_500hz`): `steps` fixed steps on a 23,808-byte image of the shared
    /// buffer. Reads the command in command slot 0 (the player's inputs; every other car coasts on neutral inputs
    /// until the AI drives them); writes every grid place into pose slot 0 (a place with no car all zero), the
    /// player's HUD into HUD slot 0, the track flux into flux slot 0, the player's FFB samples of these steps oldest
    /// first at the ring's start (the newest `FFB_RING_LEN` when there are more) and their count into the header's
    /// `ffb_write_idx`. Returns the tick (fixed steps run, wrapping at 2³²). No heap.
    ///
    /// # Errors
    /// [`WorldError::ShortImage`] or [`WorldError::BadSteps`], before anything is stepped or written.
    pub fn step_sab_image(&mut self, sab: &mut [u8], steps: u32) -> Result<u32, WorldError> {
        if sab.len() < SAB_TOTAL_BYTES {
            return Err(WorldError::ShortImage(sab.len()));
        }
        if steps == 0 || steps > MAX_STEPS_PER_CALL {
            return Err(WorldError::BadSteps(steps));
        }
        self.latch_field_command(sab);
        self.latch_remote_cars();
        let cmd = InputCommand::read_le(&sab[abi::sab_cmd_offset(0)..]);
        let player = vehicle_inputs_of(&cmd);
        let mut inputs = [VehicleInputs::default(); MAX_GRID_CARS];
        let player_slot = self.slots.iter().position(|s| s.car_index == 0);
        if let Some(k) = player_slot {
            inputs[k] = player;
            self.slots[k].devices = Some(driver_devices_of(&cmd));
            self.slots[k].pit_limiter = cmd.flags & input_flag::PIT_LIMITER != 0;
            self.slots[k].energy.buttons = EnergyButtons {
                overtake: cmd.flags & input_flag::OVERTAKE != 0,
                manual_override: cmd.flags & input_flag::MANUAL_OVERRIDE != 0,
            };
        }
        self.ffb_len = 0;
        self.ffb_head = 0;
        for _ in 0..steps {
            self.step_500hz(&inputs);
            #[allow(clippy::cast_possible_truncation)]
            let sample = player_slot.map_or(0.0, |k| self.slots[k].vehicle.telemetry.ffb_torque_norm as f32);
            let at = (self.ffb_head + self.ffb_len) % FFB_RING_LEN;
            self.ffb[at] = if sample.is_finite() { sample } else { 0.0 };
            if self.ffb_len < FFB_RING_LEN {
                self.ffb_len += 1;
            } else {
                self.ffb_head = (self.ffb_head + 1) % FFB_RING_LEN;
            }
        }
        #[allow(clippy::cast_possible_truncation)]
        let tick = self.steps as u32;
        self.write_poses(sab);
        self.write_field(sab, tick);
        self.write_hud(sab, tick, &cmd, player_slot);
        self.write_flux(sab, tick);
        for slot in &mut self.slots {
            slot.track_limits = TrackLimitLatch::default();
        }
        for k in 0..self.ffb_len {
            let at = SAB_FFB_RING_OFFSET + k * 4;
            sab[at..at + 4].copy_from_slice(&self.ffb[(self.ffb_head + k) % FFB_RING_LEN].to_le_bytes());
        }
        #[allow(clippy::cast_possible_truncation)]
        abi::write_header_ffb_write_idx(sab, self.ffb_len as u32);
        Ok(tick)
    }

    fn write_poses(&self, sab: &mut [u8]) {
        let empty = CarPoseFrame::zeroed();
        let mut next = self.slots.iter().enumerate().peekable();
        for place in 0..MAX_GRID_CARS {
            let at = abi::sab_pose_offset(0, place);
            match next.next_if(|(_, s)| usize::from(s.car_index) == place) {
                Some((k, s)) => {
                    let mut frame = pose_frame_of(s);
                    if let Some(f) = self.ai.as_deref() {
                        #[allow(clippy::cast_possible_truncation)]
                        {
                            frame.track_s = f.cars[k].s as f32;
                        }
                    } else if let Some(e) = self.track_evolution.as_ref() {
                        // No AI track: the place along the evolution's lap the car lays its rubber at
                        frame.track_s = finite32(s.road.s_m % e.track_length_m());
                    }
                    frame.write_le(&mut sab[at..]);
                }
                None => empty.write_le(&mut sab[at..]),
            }
        }
    }

    #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss, clippy::too_many_lines)]
    fn write_hud(&self, sab: &mut [u8], tick: u32, cmd: &InputCommand, player_slot: Option<usize>) {
        let mut h = HudFrame::zeroed();
        h.abi_magic = abi::ABI_MAGIC;
        h.abi_version = abi::ABI_VERSION;
        h.tick_seq = tick;
        h.sim_time_s = self.steps as f64 * FIXED_DT;
        h.water_depth_mm = self.water_mm as f32;
        h.active_car_count = self.slots.len() as u32;
        if self.hash_in_hud {
            let digest = self.state_sha256();
            let mut lo = [0u8; 8];
            lo.copy_from_slice(&digest[..8]);
            h.state_hash_lo = u64::from_le_bytes(lo);
        }
        if let Some(k) = player_slot {
            let slot = &self.slots[k];
            let v = &slot.vehicle;
            let t = &v.telemetry;
            let w = &v.wheels;
            h.speed_kmh = (v.speed_ms() * 3.6) as f32;
            h.rpm = t.rpm as f32;
            h.redline_rpm = v.config.gearbox.gears.redline_rpm as f32;
            h.shift_rpm = v.config.gearbox.gears.upshift_rpm as f32;
            h.throttle = t.throttle as f32;
            h.brake = t.brake as f32;
            h.clutch = if cmd.flags & input_flag::CLUTCH_BOUND != 0 && cmd.clutch.is_finite() { cmd.clutch } else { 0.0 };
            h.steer_norm = t.steer as f32;
            h.lat_g = t.lat_g as f32;
            h.lon_g = t.lon_g as f32;
            h.vert_g = t.vert_g as f32;
            let now_s = self.steps as f64 * FIXED_DT;
            h.current_lap_ms = slot.lap.current_s(now_s) * 1000.0;
            h.last_lap_ms = slot.lap.last_s * 1000.0;
            h.best_lap_ms = slot.lap.best_s * 1000.0;
            h.lap_count = u16::try_from(slot.lap.laps).unwrap_or(u16::MAX);
            h.ers_mode = hud_ers_mode(v);
            h.overtake_state = hud_overtake_state(&slot.energy, v);
            h.yaw_rate_rad_s = v.angular_velocity.y as f32;
            let q = &v.quaternion;
            h.pitch_rad = lc_math::det64::asin(js_clamp1(2.0 * (q.w * q.x - q.y * q.z))) as f32;
            h.roll_rad = lc_math::det64::atan2(2.0 * (q.w * q.z + q.x * q.y), 1.0 - 2.0 * (q.x * q.x + q.z * q.z)) as f32;
            let (road_pitch, road_roll) = v.road_relative_pitch_roll_rad();
            (h.road_pitch_rad, h.road_roll_rad) = (road_pitch as f32, road_roll as f32);
            h.ride_height_front_m = t.aero_height_front as f32;
            h.ride_height_rear_m = t.aero_height_rear as f32;
            h.rack_torque_nm = (w[0].mz_rack + w[1].mz_rack) as f32;
            h.ffb_norm = t.ffb_torque_norm as f32;
            h.fuel_kg = v.fuel_mass_kg() as f32;
            h.fuel_capacity_kg = slot.garage.as_ref().and_then(|g| g.tables).map_or(0.0, |t| t.fuel_max_kg) as f32;
            h.ers_energy_j = t.ers_current_charge as f32;
            h.ers_capacity_j = t.ers_max_charge as f32;
            h.ers_deploy_kw = (crate::js::max(0.0, t.mguk_power) / 1000.0) as f32;
            h.ers_harvest_kw = (crate::js::max(0.0, -t.mguk_power) / 1000.0) as f32;
            h.gear = i8::try_from(v.gear).unwrap_or(0);
            h.active_aero_mode = if t.drs_open { aero_mode::X_MODE } else { aero_mode::Z_MODE };
            h.race_pos = 1;
            h.race_total = self.slots.len() as u8;
            let mut flags = 0;
            if t.wall_contact {
                flags |= hud_flag::WALL_CONTACT;
            }
            if t.engine_stalled {
                flags |= hud_flag::ENGINE_STALLED;
            }
            if slot.pit_limiter {
                flags |= hud_flag::PIT_LIMITER;
            }
            if let Some(a) = slot.aids.as_ref().map(|a| a.activity()) {
                if a.tc_active() {
                    flags |= hud_flag::TC_ACTIVE;
                }
                if a.abs_active() {
                    flags |= hud_flag::ABS_ACTIVE;
                }
            }
            if has_battery(v) {
                flags |= hud_flag::HAS_BATTERY;
            }
            if v.ers_boost {
                flags |= hud_flag::ERS_BOOST;
            }
            if slot.energy.auto_now {
                flags |= hud_flag::OVERTAKE_AUTO;
            }
            if slot.energy.motor_push {
                flags |= hud_flag::MOTOR_PUSH;
            }
            h.flag_bits = flags;
            write_hud_damage(&mut h, &slot.damage, &v.engine_health);
            h.downforce_n = [v.aero_front_n as f32, (v.aero_down_n - v.aero_front_n) as f32];
            h.drag_n = v.aero_drag_n as f32;
            h.coolant_temp_c = v.coolant_temp_c as f32;
            h.power_derate = v.coolant_derate() as f32;
            h.brake_bias_front = v.dynamic_brake_bias as f32;
            h.lost_recoveries = slot.recoveries;
            h.wall_contact_s = slot.wall_contact_s as f32;
            h.ambient_temp_c = v.ambient_c as f32;
            h.track_temp_c = v.track_temp_c as f32;
            let mut q = 0;
            for (on, bit) in [(t.drs_zone, aero_queue_flag::ZONE), (t.drs_available, aero_queue_flag::AVAILABLE), (t.drs_open, aero_queue_flag::OPEN), (t.drs_queued, aero_queue_flag::QUEUED)] {
                if on {
                    q |= bit;
                }
            }
            h.drs_or_aero_queue = q;
            for (i, x) in w.iter().enumerate() {
                h.tyre_surface_temp_c[i] = x.band_temps_c.map(|c| c as f32);
                h.tyre_bulk_temp_c[i] = x.band_core_temps_c.map(|c| c as f32);
                h.tyre_grip_carcass_temp_c[i] = x.band_carcass_temps_c.map(|c| c as f32);
                h.tyre_carcass_temp_c[i] = x.core_temp_c as f32;
                h.tyre_gas_temp_c[i] = x.gas_temp_c as f32;
                h.tyre_pressure_kpa[i] = (x.pressure_psi * 6.894_757_293_168_361) as f32;
                h.rim_temp_c[i] = x.rim_temp_c as f32;
                h.brake_disc_temp_c[i] = x.brake_disc.surface_temp_c as f32;
                h.tyre_wear[i] = x.wear as f32;
                h.tyre_graining[i] = x.grain_level as f32;
                h.tyre_blistering[i] = x.blister_level as f32;
                h.flat_spot_amp_mm[i] = (x.flat_spot_radius_drop_m * 1000.0) as f32;
                h.slip_ratio[i] = x.slip_ratio as f32;
                h.slip_angle_rad[i] = x.slip_angle_rad as f32;
                h.normal_load_n[i] = x.fz as f32;
                h.wheel_rpm[i] = (x.omega * (30.0 / core::f64::consts::PI)) as f32;
                h.susp_travel_m[i] = x.compression as f32;
            }
            // Every other car, in grid order, in the player's frame (x right, z ahead)
            let (fx, fz) = forward_xz(v);
            let yaw_p = lc_math::det64::atan2(fx, fz);
            for (e, other) in self.slots.iter().filter(|s| s.car_index != slot.car_index).enumerate() {
                let (dx, dz) = (other.vehicle.position.x - v.position.x, other.vehicle.position.z - v.position.z);
                let (ox, oz) = forward_xz(&other.vehicle);
                let d = lc_math::det64::atan2(ox, oz) - yaw_p;
                h.radar[e] = RadarEntry {
                    rel_x_m: (dz * fx - dx * fz) as f32,
                    rel_z_m: (dx * fx + dz * fz) as f32,
                    rel_yaw_rad: lc_math::det64::atan2(lc_math::det64::sin(d), lc_math::det64::cos(d)) as f32,
                    flags_and_pos: radar_flag::VALID,
                };
            }
        }
        if let (Some(f), Some(k)) = (self.ai.as_deref(), player_slot) {
            let c = f.cars[k];
            h.track_s_m = c.s as f32;
            h.lateral_offset_m = self.slots[k].road.lateral_m as f32;
            h.wake_df_deficit = (1.0 - self.slots[k].wake.map_or(1.0, |w| w.total_downforce_multiplier)) as f32;
        }
        if let Some(k) = player_slot {
            let slot = &self.slots[k];
            if slot.vehicle.model == PhysicsModel::V4 {
                write_hud_v4(&mut h, slot);
                if self.ai.is_none() && let Some(e) = self.track_evolution.as_ref() {
                    h.track_s_m = finite32(slot.road.s_m % e.track_length_m());
                }
            }
        }
        h.write_le(&mut sab[abi::sab_hud_offset(0)..]);
    }

    #[allow(clippy::cast_possible_truncation)]
    fn write_flux(&mut self, sab: &mut [u8], tick: u32) {
        let mut b = TrackSectorFluxBuffer::zeroed();
        b.seq = tick;
        if let Some(e) = self.track_evolution.as_ref() {
            e.downsample_flux_64(self.water_mm as f32, &mut self.flux);
            b.sector_count = FLUX_SECTORS as u32;
            b.track_length_m = e.track_length_m() as f32;
            b.base_track_temp_c = e.base_track_temp_c as f32;
            let base = e.base_track_temp_c as f32;
            for (o, f) in b.sectors.iter_mut().zip(self.flux.iter()) {
                *o = TrackSectorEntry {
                    rubber: f.rubber_line,
                    marbles: f.marbles_offline,
                    water_depth_mm: f.standing_water_mm,
                    drying_ribbon: 1.0 - f.wetness_line,
                    temp_delta_c: f.track_temp_c - base,
                    spray_flux: 0.0,
                    dirty_gravel: 0.0,
                    _pad: 0.0,
                };
            }
            // Spray: the water the V4 tyres throw (L/s), into the sector each car is in
            if self.water_mm > 0.0 {
                let len = e.track_length_m();
                for slot in &self.slots {
                    let thrown: f64 = slot.vehicle.wheels.iter().map(|w| w.water_flux).sum();
                    let u = slot.road.s_m / len;
                    if !(thrown > 0.0 && u.is_finite()) {
                        continue;
                    }
                    let frac = u - u.floor();
                    #[allow(clippy::cast_sign_loss)]
                    let g = ((frac * FLUX_SECTORS as f64) as usize).min(FLUX_SECTORS - 1);
                    b.sectors[g].spray_flux += thrown as f32;
                }
            }
        }
        b.write_le(&mut sab[abi::sab_flux_offset(0)..]);
    }
}

fn js_clamp1(x: f64) -> f64 {
    crate::js::clamp(x, -1.0, 1.0)
}

fn grid_place(car_idx: usize) -> Result<usize, WorldError> {
    if car_idx < MAX_GRID_CARS { Ok(car_idx) } else { Err(WorldError::CarIndex(u32::try_from(car_idx).unwrap_or(u32::MAX))) }
}

/// A grid place's damage-dice code: `YOU` for the player's, `A01`..`A19` for the others.
fn car_code_of(idx: usize) -> [u8; 3] {
    if idx == 0 {
        *b"YOU"
    } else {
        #[allow(clippy::cast_possible_truncation)]
        [b'A', b'0' + (idx / 10) as u8, b'0' + (idx % 10) as u8]
    }
}

#[cfg(test)]
mod v4_suspension_setup_tests {
    use super::*;
    use lc_math::det64;
    use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
    use lc_sim::setup_wire::encode_chassis_setup_wire_array;

    /// The world digest of the player's car after 1,000 steps of a launch, a stop and a weave, on `setup` loaded as
    /// `LCS4` bytes.
    fn run(model: PhysicsModel, code: u32, setup: &ChassisSetup) -> String {
        let mut w = SimWorld::on_flat_ground();
        w.set_physics_model(model);
        w.load_setup_lcs4(0, &encode_chassis_setup_wire_array(setup)).expect("setup decodes");
        w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, 45.0).expect("spawns");
        let mut inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
        for s in 0..1000u32 {
            let t = f64::from(s) / 500.0;
            inputs[0] = VehicleInputs {
                throttle: if t < 0.8 { 1.0 } else { 0.0 },
                brake: if (0.8..1.5).contains(&t) { 0.9 } else { 0.0 },
                steer: 0.15 * det64::sin(t * 6.0),
                ..VehicleInputs::default()
            };
            w.step_500hz(&inputs);
        }
        assert_eq!(w.cars()[0].vehicle.model, model);
        w.state_sha256_hex()
    }

    /// A slider's wire name and a setting of it.
    type Slider = (&'static str, fn(&mut ChassisSetup));

    #[test]
    fn lcs4_v4_suspension_sliders_move_v4_and_leave_v3() {
        let base = ChassisSetup::default();
        let sliders: [Slider; 4] = [
            ("heaveInerterFrontPct", |s| s.heave_inerter_front_pct = 50.0),
            ("heaveInerterRearPct", |s| s.heave_inerter_rear_pct = -50.0),
            ("damperKneeFrontPct", |s| s.damper_knee_front_pct = 100.0),
            ("damperKneeRearPct", |s| s.damper_knee_rear_pct = -50.0),
        ];
        for (car, code) in [("LC26", VEHICLE_CODE_LC26), ("AMG GT3", VEHICLE_CODE_AMG_GT3)] {
            let v3 = run(PhysicsModel::V3, code, &base);
            let v4 = run(PhysicsModel::V4, code, &base);
            println!("{car}: V3 {v3}, V4 {v4}");
            assert_ne!(v3, v4);
            let mut seen = vec![v4];
            for (name, set) in sliders {
                let mut s = base;
                set(&mut s);
                let d3 = run(PhysicsModel::V3, code, &s);
                let d4 = run(PhysicsModel::V4, code, &s);
                println!("  {name}: V3 {d3}, V4 {d4}");
                assert_eq!(d3, v3, "{car}: {name} moved a V3 car");
                // The LC26's rules ban inerters, and the GT3 has none for a negative setting to take from
                if name.starts_with("heaveInerter") && (code == VEHICLE_CODE_LC26 || name == "heaveInerterRearPct") {
                    assert_eq!(d4, seen[0], "{car}: {name} on an axle that has no inerter");
                    continue;
                }
                assert!(!seen.contains(&d4), "{car}: {name} left the V4 car as it was");
                seen.push(d4);
            }
        }
    }

    #[test]
    fn lcs4_v4_driveline_and_wing_sliders_move_v4_and_leave_v3() {
        let base = ChassisSetup::default();
        let sliders: [Slider; 4] = [
            ("diffRampPowerDeg", |s| s.diff_ramp_power_deg = -12.0),
            ("diffRampCoastDeg", |s| s.diff_ramp_coast_deg = -12.0),
            ("frontWingClicks", |s| s.front_wing_clicks = 6.0),
            ("rearWingClicks", |s| s.rear_wing_clicks = 6.0),
        ];
        for (car, code) in [("LC26", VEHICLE_CODE_LC26), ("AMG GT3", VEHICLE_CODE_AMG_GT3)] {
            let v3 = run(PhysicsModel::V3, code, &base);
            let v4 = run(PhysicsModel::V4, code, &base);
            let mut seen = vec![v4];
            for (name, set) in sliders {
                let mut s = base;
                set(&mut s);
                let d3 = run(PhysicsModel::V3, code, &s);
                let d4 = run(PhysicsModel::V4, code, &s);
                println!("{car} {name}: V3 {d3}, V4 {d4}");
                assert_eq!(d3, v3, "{car}: {name} moved a V3 car");
                assert!(!seen.contains(&d4), "{car}: {name} left the V4 car as it was");
                seen.push(d4);
            }
        }
    }
}

#[cfg(all(test, feature = "parallel"))]
mod v4_wake_world_tests {
    use super::*;
    use lc_math::det64;
    use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};

    const CARS: usize = 8;
    const STEPS: u32 = 1500;

    /// Eight cars, every third a GT3, in two columns 9 m apart nose to tail at 45-52 m/s in a 5 m/s crosswind, each
    /// weaving: their wake trails, tows and any contacts on a pool of `threads` threads. The digest, the trails'
    /// parcels, the lowest drag multiplier a car met and the contact incidents.
    fn race(model: PhysicsModel, threads: usize) -> (String, usize, f64, u64) {
        let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().expect("pool");
        pool.install(|| {
            let mut w = SimWorld::on_flat_ground();
            w.set_physics_model(model);
            w.set_wind(5.0, -1.0);
            for k in 0..CARS {
                let code = if k % 3 == 1 { VEHICLE_CODE_AMG_GT3 } else { VEHICLE_CODE_LC26 };
                #[allow(clippy::cast_precision_loss)]
                let (row, col) = ((k / 2) as f64, (k % 2) as f64);
                w.spawn_car(k, code, (col - 0.5) * 3.2, 0.0, 300.0 - row * 9.0, 0.0, 45.0 + row * 2.0).expect("spawns");
            }
            w.start_race(7, 1);
            let mut inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
            let mut min_drag = 1.0f64;
            for s in 0..STEPS {
                let t = f64::from(s) / 500.0;
                for (k, inp) in inputs.iter_mut().take(CARS).enumerate() {
                    #[allow(clippy::cast_precision_loss)]
                    let kf = k as f64;
                    *inp = VehicleInputs {
                        throttle: if k < 2 { 0.45 } else { 0.8 },
                        brake: if k < 2 && (1.4..1.7).contains(&t) { 0.5 } else { 0.0 },
                        steer: 0.03 * det64::sin(t * 2.3 + kf * 0.7),
                        ..VehicleInputs::default()
                    };
                }
                w.step_500hz(&inputs);
                for c in w.cars() {
                    min_drag = crate::js::min(min_drag, c.vehicle.v4_wake.drag_multiplier);
                }
            }
            let parcels = (0..CARS).filter_map(|i| w.wake_trail(i)).map(|t| t.count).sum();
            (w.state_sha256_hex(), parcels, min_drag, w.incident_count())
        })
    }

    #[test]
    fn v4_wake_world_same_bits_on_1_2_4_8_threads() {
        let (v3, v3_parcels, _, _) = race(PhysicsModel::V3, 1);
        assert_eq!(v3_parcels, 0, "V3 sheds no trail");
        let mut first: Option<String> = None;
        for threads in [1, 2, 4, 8] {
            let (d, parcels, min_drag, contacts) = race(PhysicsModel::V4, threads);
            println!("V4 {CARS} cars, {threads} thread(s): {d}; {parcels} wake parcels, lowest drag multiplier met {min_drag:.3}, {contacts} contact incidents");
            assert!(parcels == CARS * lc_sim::v4::wake_v4::WAKE_NODES && min_drag < 0.95 && contacts > 0);
            match &first {
                None => first = Some(d),
                Some(f) => assert_eq!(&d, f, "{threads} threads changed the V4 world"),
            }
        }
        println!("V3 {CARS} cars: {v3}");
        assert_ne!(first.as_deref(), Some(v3.as_str()));
    }
}

#[cfg(test)]
mod pose_frame_tests {
    use super::*;
    use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};

    /// The model origin a pose must carry: the CG less `cg_height` along the body's up axis.
    fn model_origin(v: &VehiclePhysics) -> [f64; 3] {
        let h = v.config.chassis.cg_height;
        [v.position.x - v.ey.x * h, v.position.y - v.ey.y * h, v.position.z - v.ey.z * h]
    }

    fn assert_pose_is_model_origin(slot: &CarSlot, when: &str) {
        let v = &slot.vehicle;
        let p = pose_frame_of(slot);
        let want = model_origin(v);
        for k in 0..3 {
            assert!((p.pos[k] - want[k]).abs() < 1e-12, "{when}: pos {:?} vs model origin {want:?}", p.pos);
        }
        // Below the CG by its height, not at it
        let drop = v.position.y - p.pos[1];
        assert!(drop > 0.5 * v.config.chassis.cg_height, "{when}: pose only {drop} m below the CG");
    }

    #[test]
    fn the_hud_carries_each_strips_grip_carcass_temperature() {
        use lc_sim::abi::{self, HudFrame, InputCommand, SAB_TOTAL_BYTES};
        let mut w = SimWorld::on_flat_ground();
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).expect("spawns");
        let mut sab = vec![0u8; SAB_TOTAL_BYTES];
        let mut cmd = InputCommand::zeroed();
        cmd.throttle = 0.8;
        cmd.steer = 0.3;
        cmd.write_le(&mut sab[abi::sab_cmd_offset(0)..]);
        w.step_sab_image(&mut sab, 500).expect("steps");
        let h = HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]);
        let wheels = &w.cars()[0].vehicle.wheels;
        for (i, wh) in wheels.iter().enumerate() {
            assert_eq!(h.tyre_grip_carcass_temp_c[i], wh.band_carcass_temps_c.map(|c| c as f32), "corner {i}");
        }
        // Worked: the strips differ from each other and from the surface
        assert!(h.tyre_grip_carcass_temp_c.iter().flatten().any(|&c| c != h.tyre_grip_carcass_temp_c[0][0]));
        assert_ne!(h.tyre_grip_carcass_temp_c, h.tyre_surface_temp_c);
    }

    #[test]
    fn a_touch_is_one_incident_and_felt_at_62_5_hz_under_v4() {
        // Touching every step for 1 s: one record, a feel every 8 steps; apart under 1 s, the same episode
        let mut p = PairTouch::default();
        let (mut records, mut feels) = (0, 0);
        for step in 100..600 {
            let (r, f) = p.touch(step, 4.0, true);
            records += u32::from(r);
            feels += u32::from(f);
        }
        assert_eq!((records, feels), (1, 63));
        assert_eq!(p.touch(1098, 4.0, true), (false, true), "499 steps after the last touch: the same episode");
        assert_eq!(p.touch(1598, 4.0, true), (true, true), "500 steps apart: a new one");
        // A graze under 0.5 m/s is felt but opens no record; the episode's first real knock does
        let mut q = PairTouch::default();
        assert_eq!(q.touch(10, 0.2, true), (false, true));
        assert_eq!(q.touch(11, 3.0, true), (true, false));
        // V3: every step recorded and felt, as before
        let mut v3 = PairTouch::default();
        assert!((0..50).all(|s| v3.touch(s, 4.0, false) == (true, true)));
    }

    /// An LCTW blob of two barriers along z at x = ±6 m, z ±200 m, every 4 m cell listing both.
    fn two_barriers_lctw() -> Vec<u8> {
        let (nx, nz) = (4u32, 100u32);
        let cells = (nx * nz) as usize;
        let mut b = Vec::new();
        b.extend_from_slice(&0x5754_434c_u32.to_le_bytes());
        b.extend_from_slice(&1u32.to_le_bytes());
        b.extend_from_slice(&(-8.0f64).to_le_bytes());
        b.extend_from_slice(&(-200.0f64).to_le_bytes());
        for w in [nx, nz, 2, nx * nz + 1, 2 * nx * nz, 0] {
            b.extend_from_slice(&w.to_le_bytes());
        }
        for x in [-6.0f32, 6.0] {
            for f in [x, -200.0, x, 200.0, -1.0, 3.0] {
                b.extend_from_slice(&f.to_le_bytes());
            }
        }
        for k in 0..=cells {
            b.extend_from_slice(&(2 * k as u32).to_le_bytes());
        }
        while b.len() % 8 != 0 {
            b.push(0);
        }
        for _ in 0..cells {
            b.extend_from_slice(&0u32.to_le_bytes());
            b.extend_from_slice(&1u32.to_le_bytes());
        }
        b
    }

    #[test]
    fn the_hud_counts_car_0s_seconds_on_a_barrier_and_its_recoveries() {
        use lc_sim::abi::{self, HudFrame, InputCommand, SAB_TOTAL_BYTES};
        let mut w = SimWorld::on_flat_ground();
        w.load_walls_lctw(&two_barriers_lctw()).expect("walls");
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 15.0).expect("spawns");
        let mut sab = vec![0u8; SAB_TOTAL_BYTES];
        let mut cmd = InputCommand::zeroed();
        cmd.throttle = 0.6;
        cmd.steer = 0.4;
        cmd.write_le(&mut sab[abi::sab_cmd_offset(0)..]);
        let (mut touching, mut expect) = (0u32, 0.0f64);
        for _ in 0..1500 {
            w.step_sab_image(&mut sab, 1).expect("steps");
            let v = &w.cars()[0].vehicle;
            if v.wall_contact_step {
                touching += 1;
                if v.speed_ms() > WALL_CONTACT_MIN_SPEED_MS {
                    expect += FIXED_DT;
                }
            }
        }
        let h = HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]);
        assert!(touching > 0, "the car reached a barrier");
        #[allow(clippy::float_cmp)]
        {
            assert_eq!(w.cars()[0].wall_contact_s, expect, "a step's time per step on a barrier above 2 m/s");
            assert_eq!(h.wall_contact_s, expect as f32);
        }
        assert!(expect > 0.0);
        assert_eq!(h.lost_recoveries, w.cars()[0].recoveries);
        // Placed: from 0 again
        w.place_car(0, 0.0, 0.0, 0.0, 0.0, 0.0).expect("places");
        w.step_sab_image(&mut sab, 1).expect("steps");
        let h = HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]);
        assert_eq!(h.wall_contact_s, 0.0);
    }

    #[test]
    fn the_hud_carries_the_cars_aero_coolant_brake_bias_and_battery() {
        use lc_sim::abi::{self, HudFrame, InputCommand, SAB_TOTAL_BYTES, hud_flag};
        for (code, battery) in [(VEHICLE_CODE_AMG_GT3, false), (VEHICLE_CODE_LC26, true)] {
            let mut w = SimWorld::on_flat_ground();
            w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, 50.0).expect("spawns");
            let mut sab = vec![0u8; SAB_TOTAL_BYTES];
            let mut cmd = InputCommand::zeroed();
            cmd.throttle = 0.4;
            cmd.brake = 0.3;
            cmd.write_le(&mut sab[abi::sab_cmd_offset(0)..]);
            w.step_sab_image(&mut sab, 500).expect("steps");
            // Hot, to put a derate on the frame
            w.cars_mut()[0].vehicle.coolant_temp_c = 125.0;
            w.step_sab_image(&mut sab, 1).expect("steps");
            let h = HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]);
            let v = &w.cars()[0].vehicle;
            assert_eq!(h.downforce_n, [v.aero_front_n as f32, (v.aero_down_n - v.aero_front_n) as f32], "{code}");
            assert_eq!(h.drag_n, v.aero_drag_n as f32);
            assert_eq!(h.coolant_temp_c, v.coolant_temp_c as f32);
            assert_eq!(h.power_derate, v.coolant_derate() as f32);
            assert_eq!(h.brake_bias_front, v.dynamic_brake_bias as f32);
            assert!(h.downforce_n.iter().all(|&f| f > 0.0) && h.drag_n > 0.0, "{code}: at speed: {:?} {}", h.downforce_n, h.drag_n);
            assert!(h.brake_bias_front > 0.3 && h.brake_bias_front < 0.8, "{code}: {}", h.brake_bias_front);
            assert_eq!(h.flag_bits & hud_flag::HAS_BATTERY != 0, battery, "{code}: battery");
            println!("{code}: {:?} N down, {} N drag, coolant {} °C derate {}, bias {}", h.downforce_n, h.drag_n, h.coolant_temp_c, h.power_derate, h.brake_bias_front);
        }
    }

    #[test]
    fn the_hud_carries_the_power_the_brakes_the_tread_bands_and_the_laps_energy() {
        use lc_sim::abi::{self, HudFrame, InputCommand, SAB_TOTAL_BYTES};
        let mut w = SimWorld::on_flat_ground();
        w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 30.0).expect("spawns");
        let mut sab = vec![0u8; SAB_TOTAL_BYTES];
        let mut cmd = InputCommand::zeroed();
        cmd.throttle = 1.0;
        cmd.steer = 0.2;
        cmd.write_le(&mut sab[abi::sab_cmd_offset(0)..]);
        w.step_sab_image(&mut sab, 500).expect("steps");
        let h = HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]);
        let v = &w.cars()[0].vehicle;
        assert_eq!(h.total_power_kw, (v.driveshaft_power_w / 1000.0) as f32);
        assert!(h.total_power_kw > 100.0, "flat out: {} kW", h.total_power_kw);
        for (i, wh) in v.wheels.iter().enumerate() {
            assert_eq!(h.brake_core_temp_c[i], wh.brake_disc.core_temp_c as f32, "corner {i}");
            assert_eq!(h.brake_pad_mu[i], wh.brake_disc.mu_factor as f32, "corner {i}");
            assert_eq!(h.tyre_band_wear[i], wh.band_wear.map(|x| x as f32), "corner {i}");
        }
        assert!(h.brake_core_temp_c.iter().all(|&t| t > 0.0) && h.tyre_band_wear.iter().flatten().any(|&x| x > 0.0));
        // The 2026 rules: a limit on the lap's recharge, none on its deployment
        let limit = v.ers_recharge_limit_j();
        assert_eq!(h.ers_recharge_limit_j, limit as f32);
        assert_eq!(h.ers_recharge_left_j, (limit - v.lap_harvest_j) as f32);
        assert_eq!(h.ers_deploy_left_j, -1.0);
        // A cap on the lap's deployment: what is left of it, as far as the store holds it
        let v = &mut w.cars_mut()[0].vehicle;
        v.ers2026 = None;
        v.config.ers.deploy_per_lap_j = 4_000_000.0;
        (v.lap_deploy_j, v.ers_energy_j) = (1_500_000.0, 3_000_000.0);
        let mut h = HudFrame::zeroed();
        write_hud_lap_energy(&mut h, v);
        assert_eq!((h.ers_deploy_left_j, h.ers_recharge_limit_j), (2_500_000.0, 0.0));
        v.ers_energy_j = 1_000_000.0;
        write_hud_lap_energy(&mut h, v);
        assert_eq!(h.ers_deploy_left_j, 1_000_000.0);
        v.config.ers.deploy_per_lap_j = f64::INFINITY;
        write_hud_lap_energy(&mut h, v);
        assert_eq!(h.ers_deploy_left_j, -1.0);
    }

    /// Minimal LCTG v1 collider for tests: smooth asphalt on `x <= 0`, a ridged kerb (`bump_height_m`, `bump_length_m`)
    /// on `x >= 0`, for `z in [-10, 200]`.
    fn ridged_kerb_lctg(bump_height_m: f32, bump_length_m: f32) -> Vec<u8> {
        use lc_track::codec::{LCTG_MAGIC, LCTG_VERSION, layer_flag as lf};
        use lc_track::SurfaceKind;

        let mut b = Vec::new();
        let push_pad8 = |buf: &mut Vec<u8>| {
            while buf.len() % 8 != 0 {
                buf.push(0);
            }
        };
        let push_u32 = |buf: &mut Vec<u8>, v: u32| buf.extend_from_slice(&v.to_le_bytes());
        let push_i32 = |buf: &mut Vec<u8>, v: i32| buf.extend_from_slice(&v.to_le_bytes());
        let push_f32 = |buf: &mut Vec<u8>, v: f32| buf.extend_from_slice(&v.to_le_bytes());
        let push_f64 = |buf: &mut Vec<u8>, v: f64| buf.extend_from_slice(&v.to_le_bytes());

        // 2 layers (0: road x in [-10, 0], 1: ridged kerb x in [0, 2]), 4 tris (2 per quad),
        // grid cells of 4 m covering x in [-12, 12] (nx=6) and z in [-12, 212] (nz=56).
        let min_x = -12.0_f64;
        let min_z = -12.0_f64;
        let nx = 6u32;
        let nz = 56u32;
        let cells = (nx * nz) as usize;
        let z0 = -10.0_f32;
        let z1 = 210.0_f32;
        let uv_scale_m = z1 - z0; // 220 m -> u = (z - z0) / 220 -> u * uv_scale_m = z - z0

        // Header (64 B)
        push_u32(&mut b, LCTG_MAGIC);
        push_u32(&mut b, LCTG_VERSION);
        push_f64(&mut b, min_x);
        push_f64(&mut b, min_z);
        push_u32(&mut b, nx);
        push_u32(&mut b, nz);
        push_u32(&mut b, 0); // flags
        push_u32(&mut b, 2); // layer_count
        push_u32(&mut b, 4); // tri_count
        push_u32(&mut b, 12); // uv_float_count (2 kerb tris * 6 floats)
        push_u32(&mut b, (cells + 1) as u32); // cell_start_len
        push_u32(&mut b, (cells * 4) as u32); // cell_tris_len
        push_u32(&mut b, cells as u32); // cell_split_len
        push_u32(&mut b, 0); // reserved
        assert_eq!(b.len(), 64);

        let name0 = b"road";
        let name1 = b"kerb";
        let write_layer = |buf: &mut Vec<u8>, surface: SurfaceKind, flags: u8, bh: f32, bl: f32, br: f32, uv_s: f32, noff: u32, nlen: u32| {
            let start = buf.len();
            buf.push(surface as u8);
            buf.push(flags);
            buf.push(0);
            buf.push(0);
            push_f32(buf, 1.0); // grip
            push_f32(buf, 1.0); // friction
            push_f32(buf, 0.8); // wet_friction
            push_f32(buf, 0.015); // rolling_resistance
            push_f32(buf, bh); // bump_height_m
            push_f32(buf, bl); // bump_length_m
            push_f32(buf, br); // bump_rise
            push_f32(buf, 0.0); // vibration
            push_f32(buf, 0.5); // max_rise_m
            push_f32(buf, uv_s); // uv_scale_m
            push_u32(buf, noff);
            push_u32(buf, nlen);
            buf.extend_from_slice(&[0u8; 12]);
            assert_eq!(buf.len() - start, 64);
        };
        write_layer(&mut b, SurfaceKind::Road, lf::IS_ROAD_COLLIDER | lf::TAGGED | lf::DRIVABLE | lf::VALID_TRACK, 0.0, 1.0, 0.0, 0.0, 0, name0.len() as u32);
        write_layer(&mut b, SurfaceKind::Kerb, lf::TAGGED | lf::DRIVABLE | lf::VALID_TRACK, bump_height_m, bump_length_m, 0.25, uv_scale_m, name0.len() as u32, name1.len() as u32);

        // tris: 4 * 9 f32 (x, y, z)
        let tri_verts: [[[f32; 3]; 3]; 4] = [
            // Road quad: x in [-10, 0], z in [z0, z1]
            [[-10.0, 0.0, z0], [0.0, 0.0, z0], [0.0, 0.0, z1]],
            [[-10.0, 0.0, z0], [0.0, 0.0, z1], [-10.0, 0.0, z1]],
            // Kerb quad: x in [0, 2], z in [z0, z1] (raised 2 mm above road so it wins contact; v = x/2 -> ~0.43 at FL/RL)
            [[0.0, 0.002, z0], [2.0, 0.002, z0], [2.0, 0.002, z1]],
            [[0.0, 0.002, z0], [2.0, 0.002, z1], [0.0, 0.002, z1]],
        ];
        for tri in tri_verts {
            for v in tri {
                for c in v {
                    push_f32(&mut b, c);
                }
            }
        }
        push_pad8(&mut b);
        // tri_layer
        b.extend_from_slice(&[0, 0, 1, 1]);
        push_pad8(&mut b);
        // tri_uv_at (-1 for road, 0 and 6 for kerb)
        for v in [-1, -1, 0, 6] {
            push_i32(&mut b, v);
        }
        push_pad8(&mut b);
        // tri_uv: [u0, v0, u1, v1, u2, v2] for the 2 kerb tris
        for uv in [0.0_f32, 0.0, 0.0, 1.0, 1.0, 1.0, 0.0, 0.0, 1.0, 1.0, 1.0, 0.0] {
            push_f32(&mut b, uv);
        }
        push_pad8(&mut b);
        // tri_normal: 4 * [0, 1, 0]
        for _ in 0..4 {
            for c in [0.0_f32, 1.0, 0.0] {
                push_f32(&mut b, c);
            }
        }
        push_pad8(&mut b);
        // tri_vert_normal: 4 * 3 * [0, 1, 0]
        for _ in 0..12 {
            for c in [0.0_f32, 1.0, 0.0] {
                push_f32(&mut b, c);
            }
        }
        push_pad8(&mut b);
        // cell_start: [0, 4, 8, ..., cells * 4]
        for c in 0..=cells {
            push_u32(&mut b, (c * 4) as u32);
        }
        push_pad8(&mut b);
        // cell_tris: every cell sees all 4 tris
        for _ in 0..cells {
            for i in 0..4u32 {
                push_u32(&mut b, i);
            }
        }
        push_pad8(&mut b);
        // cell_split: [-1; cells]
        for _ in 0..cells {
            push_i32(&mut b, -1);
        }
        push_pad8(&mut b);
        // cell_split_k: [0; cells]
        b.resize(b.len() + cells, 0);
        push_pad8(&mut b);
        // layerNamesUtf8
        b.extend_from_slice(name0);
        b.extend_from_slice(name1);
        push_pad8(&mut b);
        b
    }

    #[test]
    fn the_hud_carries_physical_kerb_hits_and_front_downforce() {
        use lc_sim::abi::{self, HudFrame, InputCommand, SAB_TOTAL_BYTES};
        let lctg = ridged_kerb_lctg(0.025, 1.0);
        let mut w = SimWorld::on_flat_ground();
        w.load_track_lctg(&lctg).expect("loads ridged kerb collider");
        // Spawn straddling x = 0 so left wheels (body +X) ride the 1.0 m ridged kerb and right wheels ride smooth asphalt.
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 25.0).expect("spawns");
        let mut sab = vec![0u8; SAB_TOTAL_BYTES];
        let mut cmd = InputCommand::zeroed();
        cmd.throttle = 0.35;
        cmd.write_le(&mut sab[abi::sab_cmd_offset(0)..]);
        // Drive ~1.0 s (500 fixed steps at 500 Hz) across the 1.0 m ridges at ~25 m/s (~25 Hz).
        let mut max_fl = 0.0_f32;
        let mut max_hz_l = 0.0_f32;
        let mut last_h = HudFrame::zeroed();
        for _ in 0..50 {
            w.step_sab_image(&mut sab, 10).expect("steps");
            last_h = HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]);
            max_fl = max_fl.max(last_h.wheel_kerb_hit[0]);
            max_hz_l = max_hz_l.max(last_h.kerb_hit_hz[0]);
        }
        assert!(max_fl > 0.25 && max_fl <= 1.0, "expected live FL kerb hit in (0.25, 1], got {max_fl}");
        assert!(max_hz_l > 15.0 && max_hz_l < 40.0, "expected ~25 Hz physical kerb rate on left side, got {max_hz_l}");
        assert_eq!(last_h.wheel_kerb_hit[1], 0.0, "FR on smooth asphalt should have 0 kerb hit");
        assert_eq!(last_h.kerb_hit_hz[1], 0.0, "right side on smooth asphalt should have 0 Hz");
        assert!(last_h.downforce_n[0] > 0.0, "expected positive front downforce at speed, got {}", last_h.downforce_n[0]);

        // Move completely onto smooth asphalt (x = -5) and wait > KERB_HIT_RATE_HOLD_S (0.25 s): hits and Hz clear to 0.
        w.place_car(0, -5.0, 0.0, 10.0, 0.0, 25.0).expect("places on smooth asphalt");
        w.step_sab_image(&mut sab, 250).expect("steps on asphalt");
        let clean = HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]);
        assert_eq!(clean.wheel_kerb_hit, [0.0; 4], "kerb hits must clear on asphalt");
        assert_eq!(clean.kerb_hit_hz, [0.0; 2], "kerb Hz must clear on asphalt");
        assert!(clean.downforce_n[0] > 0.0, "front downforce stays live on asphalt");
    }

    #[test]
    fn the_hud_carries_the_damage_readout() {
        use lc_sim::abi::{self, HudFrame, InputCommand, SAB_TOTAL_BYTES, hud_damage_flag as f};
        let mut w = SimWorld::on_flat_ground();
        w.set_damage_level(0, "full").expect("level");
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0.0, 0.0, 0.0, 0.0, 0.0).expect("spawns");
        let mut sab = vec![0u8; SAB_TOTAL_BYTES];
        InputCommand::zeroed().write_le(&mut sab[abi::sab_cmd_offset(0)..]);
        w.step_sab_image(&mut sab, 1).expect("steps");
        let h = HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]);
        assert_eq!((h.damage_body, h.damage_suspension, h.damage_overall, h.damage_flags), ([0.0; 4], [0.0; 4], 0.0, 0), "pristine");
        {
            let d = &mut w.cars_mut()[0].damage;
            d.reset();
            (d.front, d.rear, d.left, d.right) = (0.6, 0.1, 0.25, 0.0);
            d.suspension = [0.5, 0.0, 0.0, 0.75];
            d.punctured = [false, true, false, true];
            d.terminal = true;
        }
        w.step_sab_image(&mut sab, 1).expect("steps");
        let h = HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]);
        let d = &w.cars()[0].damage;
        assert_eq!(h.damage_body, [0.6, 0.1, 0.25, 0.0]);
        assert_eq!(h.damage_suspension, [0.5, 0.0, 0.0, 0.75]);
        assert_eq!(h.damage_overall, d.overall() as f32);
        assert!(h.damage_overall > 0.0);
        let pull = match d.steering_pull(STEERING_PULL_THRESHOLD_RAD) {
            Some(SteeringPull::Left) => f::PULL_LEFT,
            Some(SteeringPull::Right) => f::PULL_RIGHT,
            None => 0,
        };
        assert_eq!(h.damage_flags, f::PUNCTURE_FL | f::PUNCTURE_RL | f::TERMINAL | pull);
        // A repair clears the readout
        w.pit_service_json(0, r#"{"newSet": false, "repair": true}"#).expect("repairs");
        w.step_sab_image(&mut sab, 1).expect("steps");
        let h = HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]);
        assert_eq!((h.damage_body, h.damage_suspension, h.damage_overall, h.damage_flags), ([0.0; 4], [0.0; 4], 0.0, 0), "repaired");
    }

    #[test]
    fn the_pose_carries_the_model_origin_from_spawn_on() {
        for model in [PhysicsModel::V3, PhysicsModel::V4] {
            for code in [VEHICLE_CODE_LC26, VEHICLE_CODE_AMG_GT3] {
                let mut w = SimWorld::on_flat_ground();
                w.set_physics_model(model);
                w.spawn_car(0, code, 1.0, 0.0, 5.0, 0.3, 0.0).expect("spawns");
                assert_pose_is_model_origin(&w.cars()[0], "at spawn, before any step");
                let mut inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
                inputs[0].throttle = 0.6;
                inputs[0].steer = 0.2;
                for _ in 0..500 {
                    w.step_500hz(&inputs);
                }
                assert_pose_is_model_origin(&w.cars()[0], "after 1 s of driving");
                // Settled on flat ground the model origin sits near the road: within the ride height and tyre
                // squash of y = 0, well below the CG
                let p = pose_frame_of(&w.cars()[0]);
                assert!(p.pos[1].abs() < 0.15, "{model:?} {code}: model origin {} m off the road", p.pos[1]);
                // Respawning resets it at once
                w.spawn_car(0, code, -4.0, 0.0, 20.0, 0.0, 0.0).expect("respawns");
                assert_pose_is_model_origin(&w.cars()[0], "after a respawn");
            }
        }
    }
}

#[cfg(test)]
mod registration_tests {
    use super::*;
    use lc_math::det64;
    use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};
    use lc_sim::config::{AMG_GT3_JSON, LC26_TUNED_JSON};

    const CODE: u32 = 40;

    /// The digest of a car of `code` after 600 steps of a launch and a weave, with a setup that moves the fuel, toe and
    /// steering ratio.
    fn drive(w: &mut SimWorld, code: u32) -> String {
        let setup = ChassisSetup { fuel_delta_kg: 12.0, toe_front_deg: 0.05, steer_ratio_delta: 1.0, ..ChassisSetup::default() };
        w.load_setup_lcs4(0, &lc_sim::setup_wire::encode_chassis_setup_wire_array(&setup)).expect("setup decodes");
        w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, 30.0).expect("spawns");
        let mut inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
        for s in 0..600u32 {
            let t = f64::from(s) / 500.0;
            inputs[0] = VehicleInputs { throttle: 0.8, steer: 0.2 * det64::sin(t * 5.0), ..VehicleInputs::default() };
            w.step_500hz(&inputs);
        }
        w.state_sha256_hex()
    }

    fn envelope(config: &str, garage: &str) -> String {
        format!("{{\"config\": {config},\n\"garage\": {garage}}}")
    }

    #[test]
    fn an_envelope_with_a_built_in_cars_tables_drives_as_the_built_in_car() {
        let lc26_garage = r#"{"wing_click_deg":[0.1,0.14],"fuel_default_kg":40,"fuel_min_kg":5,"fuel_max_kg":110,"steer_ratio_base":11,"static_toe_deg":[0,0],"cockpit_diff":true}"#;
        for model in [PhysicsModel::V3, PhysicsModel::V4] {
            let mut built_in = SimWorld::on_flat_ground();
            built_in.set_physics_model(model);
            let want = drive(&mut built_in, VEHICLE_CODE_LC26);
            let mut registered = SimWorld::on_flat_ground();
            registered.set_physics_model(model);
            // Under its id: V4 knows by it that the car's rules ban inerters
            let lc26 = format!(r#"{{"config": {LC26_TUNED_JSON}, "garage": {lc26_garage}, "tyreConstruction": "f1Slick", "carId": "lc26"}}"#);
            registered.register_car_config_json(CODE, &lc26).expect("registers");
            assert_eq!(drive(&mut registered, CODE), want, "{model:?}: the LC26 as an envelope");
            // A bare config has no cockpit diff and the GT3's tables: not the built-in LC26
            let mut bare = SimWorld::on_flat_ground();
            bare.set_physics_model(model);
            bare.register_car_config_json(CODE, LC26_TUNED_JSON).expect("registers");
            assert_ne!(drive(&mut bare, CODE), want, "{model:?}: the bare LC26 config");
            // A bare GT3 config gets the GT3's own tables; under the AMG's id it is the built-in AMG, V4's values included
            let mut gt3 = SimWorld::on_flat_ground();
            gt3.set_physics_model(model);
            let want_gt3 = drive(&mut gt3, VEHICLE_CODE_AMG_GT3);
            let mut gt3_id = SimWorld::on_flat_ground();
            gt3_id.set_physics_model(model);
            gt3_id.register_car_config_json(CODE, &format!(r#"{{"config": {AMG_GT3_JSON}, "carId": "amg-gt3"}}"#)).expect("registers");
            assert_eq!(drive(&mut gt3_id, CODE), want_gt3, "{model:?}: the GT3 config under its id");
            // Without the id V4 cannot know the car, so it runs the config as given (its mass is the TS sim's)
            let mut bare_gt3 = SimWorld::on_flat_ground();
            bare_gt3.set_physics_model(model);
            bare_gt3.register_car_config_json(CODE, AMG_GT3_JSON).expect("registers");
            assert_eq!(drive(&mut bare_gt3, CODE) == want_gt3, model == PhysicsModel::V3, "{model:?}: the bare GT3 config");
        }
    }

    #[test]
    fn an_envelopes_tyre_construction_rules_over_its_cars_id() {
        let built = |json: &str, model: PhysicsModel| {
            let mut w = SimWorld::on_flat_ground();
            w.set_physics_model(model);
            w.register_car_config_json(CODE, json).expect("registers");
            w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).expect("spawns");
            (w.cars()[0].vehicle.v4_tyre_construction, w.cars()[0].calibration.tyre_construction)
        };
        // Each name, on a car with no id: run as named, and the readout says so
        for c in TyreConstruction::ALL {
            let json = format!(r#"{{"config": {AMG_GT3_JSON}, "tyreConstruction": "{}"}}"#, c.as_str());
            assert_eq!(built(&json, PhysicsModel::V4), (c, Some(c)), "{c:?}");
        }
        // Neither says: a radial slick, none read out
        assert_eq!(built(&envelope(AMG_GT3_JSON, "null"), PhysicsModel::V4), (TyreConstruction::RadialSlick, None));
        // The id's own (the LC26 is an F1 slick), and the envelope's over it
        let lc26 = |c: &str| format!(r#"{{"config": {LC26_TUNED_JSON}, "carId": "lc26"{c}}}"#);
        assert_eq!(built(&lc26(""), PhysicsModel::V4).0, TyreConstruction::F1Slick);
        assert_eq!(built(&lc26(r#", "tyreConstruction": "treaded""#), PhysicsModel::V4), (TyreConstruction::Treaded, Some(TyreConstruction::Treaded)));
        // V3 has no belt: left as it was
        assert_eq!(built(&lc26(r#", "tyreConstruction": "treaded""#), PhysicsModel::V3).0, TyreConstruction::RadialSlick);
        // A null is no value; any other is refused, and the car registered before stays
        assert_eq!(built(&format!(r#"{{"config": {AMG_GT3_JSON}, "tyreConstruction": null}}"#), PhysicsModel::V4).0, TyreConstruction::RadialSlick);
        let mut w = SimWorld::on_flat_ground();
        for bad in [r#""radial""#, "3", r#""F1Slick""#] {
            let json = format!(r#"{{"config": {AMG_GT3_JSON}, "tyreConstruction": {bad}}}"#);
            assert!(matches!(w.register_car_config_json(CODE, &json), Err(WorldError::Garage(_))), "{bad}");
        }
    }

    #[test]
    fn the_envelopes_garage_reaches_the_car() {
        let mut w = SimWorld::on_flat_ground();
        // A bare config: never an empty tank
        w.register_car_config_json(CODE, AMG_GT3_JSON).expect("registers");
        w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).expect("spawns");
        assert_eq!(w.cars()[0].vehicle.fuel_mass_kg(), 30.0);
        // The short names: fuel, toe and steering ratio
        let garage = r#"{"fuel_kg": 18.5, "static_toe_deg": [-0.12, 0.2], "steer_ratio": 14.0, "cockpit_diff": false}"#;
        w.register_car_config_json(CODE, &envelope(AMG_GT3_JSON, garage)).expect("registers");
        w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).expect("spawns");
        let v = &w.cars()[0].vehicle;
        let deg = core::f64::consts::PI / 180.0;
        assert_eq!(v.fuel_mass_kg(), 18.5);
        assert_eq!((v.static_toe_rad.front, v.static_toe_rad.rear), (-0.12 * deg, 0.2 * deg));
        let lock = v.max_steer_rad;
        // A steering-ratio change scales the lock on the envelope's ratio
        w.load_setup_lcs4(0, &lc_sim::setup_wire::encode_chassis_setup_wire_array(&ChassisSetup { steer_ratio_delta: 2.0, ..ChassisSetup::default() }))
            .expect("setup decodes");
        let v = &w.cars()[0].vehicle;
        assert!((v.max_steer_rad - lock * 14.0 / 16.0).abs() < 1e-12, "lock {} from {lock}", v.max_steer_rad);
        // No garage at all in an envelope is the registered default
        w.register_car_config_json(CODE, &format!("{{\"config\": {AMG_GT3_JSON}}}")).expect("registers");
        w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).expect("spawns");
        assert_eq!(w.cars()[0].vehicle.fuel_mass_kg(), 30.0);
        // Refusals leave the registration as it was
        for bad in [
            envelope(AMG_GT3_JSON, r#"{"fuel_kg": -3}"#),
            envelope(AMG_GT3_JSON, r#"{"toe": [0, 0]}"#),
            format!("{{\"config\": {AMG_GT3_JSON}, \"extra\": 1}}"),
            envelope("{}", "{}"),
            "{}".to_owned(),
        ] {
            assert!(w.register_car_config_json(CODE, &bad).is_err(), "{bad:.60} registered");
        }
        w.spawn_car(0, CODE, 0.0, 0.0, 0.0, 0.0, 0.0).expect("spawns");
        assert_eq!(w.cars()[0].vehicle.fuel_mass_kg(), 30.0);
    }
}

#[cfg(test)]
mod driver_aids_tests {
    use super::*;
    use crate::driver_aids::{DriverDevices, SteeringSource};
    use lc_math::det64;
    use lc_sim::config::builtin::{VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26};

    const SEMI_PRO: &str = r#"{"enabled": true, "tc_level": 3, "tc2_level": 4, "abs_level": 3}"#;

    fn world(code: u32, speed_ms: f64, aids: Option<&str>) -> SimWorld {
        let mut w = SimWorld::on_flat_ground();
        if let Some(j) = aids {
            w.set_driver_aids(0, j).expect("aids read");
        }
        w.spawn_car(0, code, 0.0, 0.0, 0.0, 0.0, speed_ms).expect("spawns");
        w
    }

    fn drive(w: &mut SimWorld, steps: u32, input: VehicleInputs, devices: Option<DriverDevices>) {
        let mut inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
        inputs[0] = input;
        if let Some(d) = devices {
            w.set_driver_devices(0, d).expect("place");
        }
        for _ in 0..steps {
            w.step_500hz(&inputs);
        }
    }

    fn max_rear_slip(w: &mut SimWorld, steps: u32, input: VehicleInputs) -> f64 {
        let mut inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
        inputs[0] = input;
        let mut m = 0.0f64;
        for _ in 0..steps {
            w.step_500hz(&inputs);
            let wh = &w.cars()[0].vehicle.wheels;
            m = m.max(wh[2].slip_ratio.max(wh[3].slip_ratio));
        }
        m
    }

    #[test]
    fn aids_that_are_off_leave_the_car_on_its_raw_inputs() {
        let input = VehicleInputs { throttle: 1.0, steer: 0.3, ..VehicleInputs::default() };
        let mut raw = world(VEHICLE_CODE_LC26, 20.0, None);
        drive(&mut raw, 400, input, None);
        let mut off = world(VEHICLE_CODE_LC26, 20.0, Some(r#"{"enabled": false, "tc_level": 6}"#));
        drive(&mut off, 400, input, None);
        assert!(off.cars()[0].aids.is_none());
        assert_eq!(off.state_sha256_hex(), raw.state_sha256_hex());
        // Taken away again after it was on
        let mut w = world(VEHICLE_CODE_LC26, 20.0, Some(SEMI_PRO));
        assert!(w.cars()[0].aids.is_some());
        w.set_driver_aids(0, "{}").unwrap();
        assert!(w.cars()[0].aids.is_none());
    }

    #[test]
    fn tc_holds_a_launch_the_raw_car_spins_up_and_leaves_a_clean_one_alone() {
        let input = VehicleInputs { throttle: 1.0, ..VehicleInputs::default() };
        for code in [VEHICLE_CODE_LC26, VEHICLE_CODE_AMG_GT3] {
            let mut raw_w = world(code, 0.0, None);
            let raw = max_rear_slip(&mut raw_w, 1500, input);
            let mut w = world(code, 0.0, Some(SEMI_PRO));
            let held = max_rear_slip(&mut w, 1500, input);
            let (v_raw, v_tc) = (raw_w.cars()[0].vehicle.speed_ms(), w.cars()[0].vehicle.speed_ms());
            println!("car {code}: rear slip raw {raw:.3}, TC 3 {held:.3}; {v_raw:.1} vs {v_tc:.1} m/s after 3 s");
            if raw > 0.12 {
                // The LC26 spins its rears up flat out; TC 3 holds them near their peak
                assert!(held < 0.75 * raw, "car {code}: TC let {held} through, raw {raw}");
            } else {
                // The GT3's launch does not spin up: TC 3 takes nothing from it
                assert!(held <= raw + 1e-9 && v_tc > 0.98 * v_raw, "car {code}: TC took a clean launch ({v_tc} vs {v_raw} m/s)");
            }
            assert!(v_tc > 15.0, "car {code}: TC held it to {v_tc} m/s");
        }
    }

    #[test]
    fn abs_keeps_the_fronts_off_lock_where_the_raw_car_locks() {
        let input = VehicleInputs { brake: 1.0, ..VehicleInputs::default() };
        let lock = |w: &mut SimWorld| {
            let mut inputs: [VehicleInputs; MAX_GRID_CARS] = core::array::from_fn(|_| VehicleInputs::default());
            inputs[0] = input;
            let mut worst = 0.0f64;
            let mut abs_seen = false;
            for _ in 0..600 {
                w.step_500hz(&inputs);
                let c = &w.cars()[0];
                if c.vehicle.speed_ms() > 10.0 {
                    worst = worst.max(-c.vehicle.wheels[0].slip_ratio).max(-c.vehicle.wheels[1].slip_ratio);
                }
                abs_seen |= c.aids.as_ref().is_some_and(|a| a.activity().abs_active());
            }
            (worst, abs_seen)
        };
        let (raw, _) = lock(&mut world(VEHICLE_CODE_AMG_GT3, 50.0, None));
        let (held, seen) = lock(&mut world(VEHICLE_CODE_AMG_GT3, 50.0, Some(SEMI_PRO)));
        println!("GT3 front lock from 180 km/h: raw {raw:.3}, ABS 3 {held:.3}");
        assert!(seen, "the ABS never acted");
        assert!(held < 0.5 * raw && held < 0.3, "ABS 3 let the fronts reach {held} (raw {raw})");
    }

    #[test]
    fn a_held_key_turns_the_car_right_within_the_fronts_grip() {
        for kmh in [80.0, 180.0] {
            let mut w = world(VEHICLE_CODE_LC26, kmh / 3.6, Some(SEMI_PRO));
            let keys = DriverDevices { steer: 1.0, kb_steer: 1.0, ..DriverDevices::default() };
            let input = VehicleInputs { throttle: 0.35, steer: 1.0, ..VehicleInputs::default() };
            drive(&mut w, 750, input, Some(keys));
            let c = &w.cars()[0];
            let v = &c.vehicle;
            assert_eq!(c.aids.as_ref().unwrap().source(), Some(SteeringSource::Keyboard));
            // Right is − yaw about +y; the assist holds the rack short of full lock and the car does not spin
            let yaw = v.angular_velocity.y;
            let beta = det64::atan2(v.velocity.dot(v.ex), v.velocity.dot(v.ez)).abs();
            println!("{kmh} km/h: steer {:.3}, yaw {yaw:.3} rad/s, beta {beta:.3}", c.last_steer);
            assert!(yaw < -0.05, "{kmh} km/h: yaw {yaw}");
            assert!(c.last_steer > 0.0 && c.last_steer < 1.0, "{kmh} km/h: steer {}", c.last_steer);
            assert!(beta < 0.2, "{kmh} km/h: slid to {beta} rad");
        }
    }

    #[test]
    fn the_rack_follows_a_mouse_at_the_hands_speed_and_a_rim_at_once() {
        let mut w = world(VEHICLE_CODE_AMG_GT3, 20.0, Some(SEMI_PRO));
        let lock_deg = w.cars()[0].vehicle.config.chassis.max_road_wheel_deg * 12.6;
        let mouse = DriverDevices { steer: 1.0, ..DriverDevices::default() };
        drive(&mut w, 1, VehicleInputs { steer: 1.0, ..VehicleInputs::default() }, Some(mouse));
        let step = 900.0 / lock_deg * FIXED_DT;
        assert!((w.cars()[0].last_steer - step).abs() < 1e-12, "{} vs {step}", w.cars()[0].last_steer);
        let rim = DriverDevices { steer: -0.7, rim: true, ..DriverDevices::default() };
        drive(&mut w, 1, VehicleInputs { steer: -0.7, ..VehicleInputs::default() }, Some(rim));
        assert_eq!(w.cars()[0].last_steer, -0.7);
    }

    #[test]
    fn the_layer_stays_with_its_place_and_restarts_on_a_spawn() {
        let mut w = SimWorld::on_flat_ground();
        // Set before the car is there, kept for its spawn, with the gearbox automation onto the car
        w.set_driver_aids(0, r#"{"enabled": true, "tc_level": 5, "auto_shift": false, "auto_clutch": false}"#).unwrap();
        w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        let c = &w.cars()[0];
        assert!(c.aids.is_some() && !c.vehicle.auto_shift && !c.vehicle.auto_clutch);
        drive(&mut w, 300, VehicleInputs { throttle: 1.0, ..VehicleInputs::default() }, None);
        // A respawn starts its controllers from rest; the determinism holds through it
        w.spawn_car(0, VEHICLE_CODE_LC26, 0.0, 0.0, 0.0, 0.0, 0.0).unwrap();
        let fresh = DriverAids::new(w.driver_aids[0].clone().unwrap(), &mut w.slots[0].vehicle);
        // (Debug text: the learned peak's base starts as NaN, which is never equal to itself)
        assert_eq!(format!("{:?}", w.cars()[0].aids.as_ref().unwrap()), format!("{:?}", Box::new(fresh)));
        let run = || {
            let mut w = world(VEHICLE_CODE_LC26, 30.0, Some(SEMI_PRO));
            let keys = DriverDevices { steer: -1.0, kb_steer: -1.0, ..DriverDevices::default() };
            drive(&mut w, 500, VehicleInputs { throttle: 1.0, steer: -1.0, ..VehicleInputs::default() }, Some(keys));
            w.state_sha256_hex()
        };
        assert_eq!(run(), run());
    }

    #[test]
    fn burnout_heats_driven_tyres_and_releases() {
        for code in [VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26] {
            let mut w = world(code, 0.0, Some(SEMI_PRO));
            let mut sab = vec![0u8; SAB_TOTAL_BYTES];
            let mut cmd = InputCommand::zeroed();
            cmd.flags = input_flag::BURNOUT;
            cmd.write_le(&mut sab[abi::sab_cmd_offset(0)..]);
            let start = w.cars()[0].vehicle.wheels[2].surface_temp_c;
            for _ in 0..10 {
                w.step_sab_image(&mut sab, 25).unwrap();
            }
            let v = &w.cars()[0].vehicle;
            assert!(v.wheels[2].surface_temp_c <= start, "holding the button alone added heat");
            let core = v.wheels[2].core_temp_c;
            cmd.throttle = 1.0;
            cmd.write_le(&mut sab[abi::sab_cmd_offset(0)..]);
            for _ in 0..50 {
                w.step_sab_image(&mut sab, 25).unwrap();
                let v = &w.cars()[0].vehicle;
                assert_eq!(v.gear, 1);
                assert!(v.speed_ms() < 1.0, "car {code} rolled away");
            }
            let v = &w.cars()[0].vehicle;
            let hud = HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]);
            for i in 0..2 {
                let (front, rear) = (&v.wheels[i], &v.wheels[i + 2]);
                assert!(front.omega.abs() < 1.0 && rear.omega > 30.0);
                assert!(front.surface_temp_c <= start && rear.surface_temp_c > start + 5.0);
                assert!(f64::from(hud.tyre_carcass_temp_c[i + 2]) > core);
                assert!(rear.wear > front.wear);
            }
            cmd.flags = 0;
            cmd.write_le(&mut sab[abi::sab_cmd_offset(0)..]);
            for _ in 0..20 {
                w.step_sab_image(&mut sab, 25).unwrap();
            }
            let v = &w.cars()[0].vehicle;
            assert!(v.speed_ms() > 2.0 && v.wheels[0].brake_pressure < 0.01);
            assert_eq!(w.cars()[0].aids.as_ref().unwrap().config.tc_level, 3.0);
        }
    }

    #[test]
    fn burnout_respects_speed_gear_brakes_and_limiter() {
        let mut w = world(VEHICLE_CODE_AMG_GT3, 10.0, Some(SEMI_PRO));
        let request = VehicleInputs { burnout: true, throttle: 1.0, ..VehicleInputs::default() };
        drive(&mut w, 1, request, None);
        assert!(!w.cars()[0].vehicle.last_inputs.burnout);
        let mut w = world(VEHICLE_CODE_AMG_GT3, 0.0, Some(SEMI_PRO));
        for input in [VehicleInputs { brake: 1.0, ..request }, VehicleInputs { handbrake: Some(1.0), ..request }] {
            drive(&mut w, 1, input, None);
            assert!(!w.cars()[0].vehicle.last_inputs.burnout);
        }
        w.slots[0].pit_limiter = true;
        drive(&mut w, 1, request, None);
        assert!(!w.cars()[0].vehicle.last_inputs.burnout);
        w.slots[0].pit_limiter = false;
        w.slots[0].vehicle.gear = -1;
        drive(&mut w, 1, request, None);
        assert!(!w.cars()[0].vehicle.last_inputs.burnout);
    }

    #[test]
    fn the_hud_lights_tc_while_it_cuts() {
        let mut w = world(VEHICLE_CODE_LC26, 20.0, Some(SEMI_PRO));
        let mut sab = vec![0u8; SAB_TOTAL_BYTES];
        let mut cmd = InputCommand::zeroed();
        // Flat out in a turn: straight on, the rear tyres may hold all the engine has
        cmd.throttle = 1.0;
        cmd.steer = 0.3;
        cmd.write_le(&mut sab[abi::sab_cmd_offset(0)..]);
        let mut lit = false;
        for _ in 0..30 {
            w.step_sab_image(&mut sab, 25).unwrap();
            let h = HudFrame::read_le(&sab[abi::sab_hud_offset(0)..]);
            lit |= h.flag_bits & hud_flag::TC_ACTIVE != 0;
        }
        assert!(lit, "TC never lit flat out in a turn");
    }
}

/// Whether a car's energy is rationed per lap: an ERS with a finite deploy or recharge allowance a lap (the 2026
/// rules' recharge comes from the circuit, so a 2026 car always is), or an electric drive with a finite deploy ration.
fn lap_energy_limited(v: &VehiclePhysics) -> bool {
    let e = &v.config.ers;
    let ers = e.ers_max_deploy > 0.0
        && (v.ers2026.is_some()
            || (e.deploy_per_lap_j > 0.0 && e.deploy_per_lap_j.is_finite())
            || (e.harvest_per_lap_j > 0.0 && e.harvest_per_lap_j.is_finite()));
    let ed = v.config.electric_drive.as_ref().and_then(|d| d.deploy_per_lap_j).is_some_and(f64::is_finite);
    ers || ed
}

#[cfg(test)]
mod stuck_car_tests {
    //! A driven V4 car that cannot get going again is put back on the road (`SimWorld::recover_stuck_cars`), in a race
    //! and in a measured lap. The road is a ring 14 m wide of 100 m radius about the origin, with a pocket of two
    //! barriers on its outer edge at lap m 150 that a nose in it cannot leave forwards.
    use super::*;
    use crate::spline::CenterlineSample;
    use lc_sim::config::builtin::VEHICLE_CODE_AMG_GT3;

    const RADIUS: f64 = 100.0;
    const POCKET_S: f64 = 150.0;

    /// The ring as an AI track, driven towards +z where it crosses the x axis, at lap m [`POCKET_S`].
    fn ring() -> AiTrack {
        let points: Vec<CenterlineSample> = (0..360)
            .map(|i| {
                let (s, c) = lc_math::det64::sin_cos(f64::from(i) * core::f64::consts::PI / 180.0 - POCKET_S / RADIUS);
                CenterlineSample { x: RADIUS * c, y: 0.0, z: RADIUS * s, width: 14.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
            })
            .collect();
        AiTrack::from_centerline(&points, 2.0 * core::f64::consts::PI * RADIUS).expect("a ring")
    }

    /// An LCTW blob of the pocket's two barriers: along the road, 2 m outside it, and across it from `inner_x`.
    fn pocket_lctw(inner_x: f32) -> Vec<u8> {
        let barriers: [[f32; 4]; 2] = [[109.0, -20.0, 109.0, 20.0], [inner_x, 3.5, 109.0, 3.5]];
        let (nx, nz, n) = (8u32, 12u32, 2u32);
        let mut b = Vec::new();
        for w in [0x5754_434c_u32, 1] {
            b.extend_from_slice(&w.to_le_bytes());
        }
        for x in [88.0f64, -24.0] {
            b.extend_from_slice(&x.to_le_bytes());
        }
        for w in [nx, nz, n, nx * nz + 1, n * nx * nz, 0] {
            b.extend_from_slice(&w.to_le_bytes());
        }
        for s in barriers {
            for f in s.into_iter().chain([-1.0, 3.0]) {
                b.extend_from_slice(&f.to_le_bytes());
            }
        }
        for k in 0..=nx * nz {
            b.extend_from_slice(&(n * k).to_le_bytes());
        }
        while b.len() % 8 != 0 {
            b.push(0);
        }
        for k in 0..n * nx * nz {
            b.extend_from_slice(&(k % n).to_le_bytes());
        }
        b
    }

    /// The ring, and the AMG GT3 at grid place 1 standing nose first in the pocket with the AI's driver on it.
    fn stuck(model: PhysicsModel) -> SimWorld {
        stuck_in(&pocket_lctw(101.5), model)
    }

    fn stuck_in(barriers: &[u8], model: PhysicsModel) -> SimWorld {
        let mut w = SimWorld::on_flat_ground().with_physics_model(model);
        w.load_walls_lctw(barriers).expect("barriers");
        w.load_ai_track(ring());
        w.spawn_car(1, VEHICLE_CODE_AMG_GT3, 105.5, 0.0, 0.0, core::f64::consts::PI / 4.0, 0.0).expect("spawns");
        w.enable_ai_driver_on_line(1, 0, r#"{"skill":1.0}"#).expect("drives");
        w
    }

    fn run(w: &mut SimWorld, seconds: u32) {
        let inputs = core::array::from_fn(|_| VehicleInputs::default());
        for _ in 0..seconds * 500 {
            w.step_500hz(&inputs);
        }
    }

    /// Under this (m/s) a car has not left the pocket.
    const STUCK_SPEED_MS: f64 = 2.0;

    #[test]
    fn the_ais_road_ends_short_of_a_barrier_standing_in_it() {
        let world = |model| SimWorld::on_flat_ground().with_physics_model(model);
        let mut w = world(PhysicsModel::V4);
        w.load_walls_lctw(&pocket_lctw(101.5)).expect("barriers");
        w.load_ai_track(ring());
        let track = w.ai_track().expect("a track").clone();
        // The barrier across the road's outside half: from 1.56 m left of its middle to past its edge, 7 m out
        let at = POCKET_S + 3.5;
        assert!((track.at(&track.cut_l, at) - 5.64).abs() < 0.05, "{}", track.at(&track.cut_l, at));
        let (lo, hi) = AiDriverState::road_range(&track, at);
        assert!((lo + 0.26).abs() < 0.05 && (hi - 5.9).abs() < 0.05, "{lo} to {hi}");
        // Eased in ahead of it and out behind it, and nothing cut elsewhere: the barrier along the road stands outside it
        let cuts: Vec<f64> = (3..=60).map(|d| track.at(&track.cut_l, at + f64::from(d))).collect();
        assert!(cuts.windows(2).all(|c| c[1] <= c[0] && c[0] - c[1] < 0.3) && cuts[42] == 0.0, "{cuts:?}");
        assert!(track.cut_r.iter().all(|&c| c == 0.0) && track.at(&track.cut_l, at + 200.0) == 0.0);
        // Whichever is loaded first; and V3's drivers keep the road they had
        let mut w = world(PhysicsModel::V4);
        w.load_ai_track(ring());
        w.load_walls_lctw(&pocket_lctw(101.5)).expect("barriers");
        assert_eq!(w.ai_track(), Some(&track));
        let mut v3 = world(PhysicsModel::V3);
        v3.load_walls_lctw(&pocket_lctw(101.5)).expect("barriers");
        v3.load_ai_track(ring());
        assert_eq!(v3.ai_track(), Some(&ring()));
    }

    #[test]
    fn a_car_stuck_against_a_barrier_is_put_back_and_drives_on() {
        let mut w = stuck(PhysicsModel::V4);
        run(&mut w, 8);
        let c = &w.cars()[0];
        assert!(c.vehicle.speed_ms() < STUCK_SPEED_MS && c.marshal_recoveries == 0, "still against it after 8 s: {} m/s", c.vehicle.speed_ms());
        run(&mut w, 17);
        let c = &w.cars()[0];
        assert_eq!((c.marshal_recoveries, c.recoveries, c.retired), (1, 0, false));
        assert!(c.vehicle.speed_ms() > 20.0 && c.road.lateral_m.abs() < 3.0, "racing on the road: {} m/s, {} m off its centre", c.vehicle.speed_ms(), c.road.lateral_m);
        assert!(c.control.as_ref().is_some_and(AiCarControl::racing));
        // V3 as the TS sim has it: its field puts the car back, not the world
        let mut v3 = stuck(PhysicsModel::V3);
        run(&mut v3, 25);
        assert_eq!(v3.cars()[0].marshal_recoveries, 0);
    }

    #[test]
    fn a_car_stuck_with_an_empty_tank_retires_where_it_is() {
        let mut w = stuck(PhysicsModel::V4);
        run(&mut w, 8);
        // Held, it waits for whoever holds it, dry or not
        let s = &mut w.slots[0];
        (s.burns_fuel, s.field.hold) = (true, HoldMode::Parked);
        s.vehicle.set_fuel_mass(0.0);
        run(&mut w, 1);
        assert!(!w.cars()[0].retired);
        w.slots[0].field.hold = HoldMode::Free;
        run(&mut w, 25);
        let c = &w.cars()[0];
        assert_eq!((c.retired, c.field.withdrawn, c.marshal_recoveries, c.recoveries), (true, true, 0, 0));
        assert!(c.road.lateral_m.abs() > 3.0, "not put back on the road: {} m off its centre", c.road.lateral_m);
    }

    #[test]
    fn a_car_the_page_or_a_hold_has_is_left_where_it_is() {
        let mut page = stuck(PhysicsModel::V4);
        page.set_page_racecraft(1, true).expect("a driven car");
        let mut held = stuck(PhysicsModel::V4);
        held.set_car_hold(1, 2, 0).expect("holds");
        let mut told_to_stop = stuck(PhysicsModel::V4);
        told_to_stop.slots[0].field.cap_ms = 0.0;
        for (what, w) in [("page", &mut page), ("held", &mut held), ("told to stop", &mut told_to_stop)] {
            run(w, 20);
            assert_eq!(w.cars()[0].marshal_recoveries, 0, "{what}");
        }
    }

    #[test]
    fn a_car_is_put_back_beside_one_standing_on_its_line() {
        let mut w = stuck(PhysicsModel::V4);
        w.spawn_car(2, VEHICLE_CODE_AMG_GT3, RADIUS, 0.0, 0.0, 0.0, 0.0).expect("spawns");
        w.enable_ai_driver_on_line(2, 0, "{}").expect("drives");
        w.set_car_hold(2, 2, 0).expect("holds");
        while w.cars()[0].marshal_recoveries == 0 && w.steps() < 25 * 500 {
            w.step_500hz(&core::array::from_fn(|_| VehicleInputs::default()));
        }
        let (a, b) = (&w.cars()[0], &w.cars()[1]);
        let apart = (a.road.lateral_m - b.road.lateral_m).abs();
        assert_eq!(a.marshal_recoveries, 1);
        assert!(apart > a.contact_box.half_width_m + b.contact_box.half_width_m + 0.3 && a.road.lateral_m.abs() < 6.0, "{apart} m between them, {} m off the centre", a.road.lateral_m);
        run(&mut w, 5);
        let (a, b) = (&w.cars()[0], &w.cars()[1]);
        assert!(a.contact_steps == 0 && b.contact_steps == 0 && a.vehicle.speed_ms() > 10.0, "drove away without a touch at {} m/s", a.vehicle.speed_ms());
    }

    #[test]
    fn a_measured_lap_is_taken_after_a_stuck_car_is_put_back() {
        let numbers = |json: &str| {
            let v: lc_sim::serde_json::Value = lc_sim::serde_json::from_str(json).expect("json");
            (v["lapS"].as_f64().expect("a time"), v["fuelKgPerLap"].as_f64().expect("fuel"))
        };
        let length = ring().length_m;
        let mut free = SimWorld::on_flat_ground();
        free.load_ai_track(ring());
        let clean = numbers(&free.measure_lap(VEHICLE_CODE_AMG_GT3, 0, r#"{"fuelKg": 40}"#).expect("a lap"));
        let mut w = stuck(PhysicsModel::V4);
        w.set_car_fuel(1, 40.0, true).expect("fuel");
        let after = numbers(&w.flying_lap(length).expect("a lap after the marshals"));
        assert_eq!(w.cars()[0].marshal_recoveries, 1);
        // (a flying lap of the ring, whatever the car did before it: its tyres are at another heat)
        assert!((after.0 / clean.0 - 1.0).abs() < 0.05 && (after.1 / clean.1 - 1.0).abs() < 0.3, "{after:?} against {clean:?}");

        // The road shut from edge to edge: given up after three goes, long before the 1200 s a lap may take
        let mut shut = stuck_in(&pocket_lctw(88.0), PhysicsModel::V4);
        let err = shut.flying_lap(length).expect_err("no lap");
        assert!(err.contains("3 times") && shut.steps() < 60 * 500, "{err} after {} s", shut.steps() / 500);
    }
}
