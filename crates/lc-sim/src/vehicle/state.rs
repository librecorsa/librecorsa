//! `VehiclePhysics`'s state: its types (`VehicleInputs`, `VehicleEvent`,
//! `WheelState`, `VehicleTelemetry`, `VehiclePhysicsOptions`), the struct, its
//! constructor and static geometry, and the methods that set or read state
//! outside the step.
//!
//! Where the TS holds a function or object handed in from outside (`ground`,
//! `walls`, `onEvent`, `locateProgress`, `drsEligibleAtDetection`,
//! `flapsBarred`, `ersBrakeAheadAt`), the port takes it as a parameter of the
//! call that uses it and keeps none: events go into a fixed buffer the caller
//! drains. The TS's module scratch read across calls (the body axes `_ex`,
//! `_ey`, `_ez`) are fields.

use alloc::string::String;
use alloc::vec::Vec;

use lc_math::det64;
use lc_track::{GroundHit, SurfaceKind, TrackEvolutionSample};

use super::config_ext::{DrsZone, blanket_temp_c, lut_peak_power_w, races_on_blankets, suspension_supports_heave};
use super::helpers::*;
use super::body_ground::V4Underside;
use super::math3d::{Quat, Vec3};
use crate::aero_road_frame::{AeroSideForceParams, WingAeroLagState, create_wing_aero_lag_state, resolve_aero_side_force_params};
use crate::aero_wake::{AeroWakeState, DEFAULT_AERO_WAKE};
use crate::auto_gearbox::{AutoShiftInput, AutoShiftSchedule, BrakeDownshift, ManualShiftOverride, create_auto_shift_input};
use crate::body_outline::{OutlinePoint, body_outline, convex_hull_indices};
use crate::brake_hydraulics::{BrakeHydraulicParams, brush_peak_brake_slip_ratio, brush_peak_drive_slip_ratio, resolve_brake_hydraulic_params};
use crate::brake_physics::{
    BrakeCompoundKind, BrakeDiscState, create_brake_disc_state, default_disc_thickness_mm, reset_brake_disc_state,
};
use crate::config::{
    AxleSuspensionData, CarPhysicsConfig, DamperControllerData, DrivenAxle, ErsRegulations, PerformanceModeName,
    PhysicsTyreCompound, PowerSteeringData, SuspensionType, TyresCompoundData, WingData,
};
use crate::ers_2026::{CUT_ENERGY_MARGIN_J, Ers2026Control, F1EnergyCircuit, EnergySession};
use crate::js;
use crate::kerb_hits::{KerbHitState, create_kerb_hit_state, kerb_hit_level};
use crate::lut::Lut;
use crate::plank_contact::{PLANK_FAR_M, PLANK_OUTLINE_MAX};
use crate::road_texture::CircuitRoadProfile;
use crate::sim_realism::{FULL_REALISM, SimRealismFlags};
use crate::stall_controller::StallController;
use crate::straight_mode_zones::LapWindow;
use crate::suspension_compliance::{AxleComplianceCoefficients, resolve_axle_compliance};
use crate::suspension_kinematics::{
    AxleKinematicsState, DoubleWishboneHardpoints, DoubleWishboneOptions, KinematicsGeometry, build_double_wishbone_hardpoints,
    create_axle_kinematics_state,
};
use crate::tyre_pressure::{ATMOSPHERIC_PRESSURE_PSI, tyre_gauge_pressure_of_gas};
use crate::v4::mass_v4::{InertiaFigure, MassFigures, MassV4, mass_v4};
use crate::v4::thermal_v4::ThermalV4Corner;
use crate::v4::suspension_v4::{TORSION_DAMPING_PER_STIFFNESS_S, V4SuspensionDynamics, V4SuspensionSetup, V4SuspensionState, default_torsion_nm_per_deg};
use crate::v4::aero_v4::V4AeroState;
use crate::kernels::driveline::SalisburyDiff;
use crate::v4::driveline_v4::{DrivelineV4Params, DrivelineV4State};
use crate::v4::wake_v4::WakeSampleV4;
use crate::v4::{PhysicsModel, V4HeatState, V4TyreState};
use crate::wet_tyres::wetness_from_water;

/// The most events a car holds between drains.
pub const EVENT_CAPACITY: usize = 16;

/// `VehicleInputs`: the driver's (or AI's) controls for a step.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct VehicleInputs {
    pub throttle: f64,
    pub brake: f64,
    pub ignition_cut: Option<f64>,
    pub brake_wheel_scale: Option<[f64; 4]>,
    pub steer: f64,
    pub clutch: Option<f64>,
    pub handbrake: Option<f64>,
    /// Hold the front brakes independently of the service pedal.
    pub burnout: bool,
    pub shift_up: Option<bool>,
    pub shift_down: Option<bool>,
    pub neutral: Option<bool>,
    /// `selectGear`: -1 or 1.
    pub select_gear: Option<i8>,
    pub drs: Option<bool>,
}

/// `VehicleEvent`. A DRS zone is named by its index in the car's zones.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum VehicleEvent {
    ChangedDrsOpen { open: bool },
    ChangedPerformanceMode { mode: PerformanceModeName },
    Gear { gear: i32 },
    DrsDetection { zone: usize, eligible: bool },
    StraightModeAhead,
    WallImpact { speed_ms: f64, local_x: f64, local_z: f64 },
}

/// `VehiclePhysicsOptions`, less what the port takes per call (see the module
/// docs). `config` is required: the TS's default is its F1 car's config.
#[derive(Clone, Debug)]
pub struct VehiclePhysicsOptions {
    pub config: CarPhysicsConfig,
    pub compound: Option<PhysicsTyreCompound>,
    pub performance_mode: Option<PerformanceModeName>,
    pub air_density: Option<f64>,
    pub ambient_c: Option<f64>,
    pub track_temp_c: Option<f64>,
    pub drs_zones: Vec<DrsZone>,
    pub straight_zones: Vec<LapWindow>,
    pub lap_length_m: Option<f64>,
    pub body_plan: Option<Vec<[f64; 2]>>,
    /// Which physics the car runs ([`PhysicsModel::V4`] unless set).
    pub model: PhysicsModel,
}

impl VehiclePhysicsOptions {
    /// The options with only a config.
    #[must_use]
    pub fn new(config: CarPhysicsConfig) -> Self {
        Self {
            config,
            compound: None,
            performance_mode: None,
            air_density: None,
            ambient_c: None,
            track_temp_c: None,
            drs_zones: Vec::new(),
            straight_zones: Vec::new(),
            lap_length_m: None,
            body_plan: None,
            model: PhysicsModel::V4,
        }
    }
}

/// `WheelState`: a corner's suspension, tyre and brake state. The TS's
/// `Float32Array`s are `f32` arrays.
#[derive(Clone, Debug, PartialEq)]
pub struct WheelState {
    pub name: &'static str,
    pub is_front: bool,
    pub is_left: bool,
    pub hardpoint: Vec3,
    pub hardpoint_world: Vec3,
    pub hardpoint_vel: Vec3,
    pub ground: GroundHit,
    pub grounded: bool,
    pub ground_ref_x: f64,
    pub ground_ref_y: f64,
    pub ground_ref_z: f64,
    pub contact_y: f64,
    pub hub_y: f64,
    pub hub_vy: f64,
    pub static_hub_dist: f64,
    pub spring_preload: f64,
    pub compression: f64,
    pub compression_vel: f64,
    pub suspension_force: f64,
    pub bump_stop_travel: f64,
    pub deflection: f64,
    pub loaded_radius: f64,
    pub rolling_radius: f64,
    pub patch_half_length_m: f64,
    pub vertical_rate: f64,
    pub fz: f64,
    pub kerb_hit: KerbHitState,
    pub fx: f64,
    pub fy: f64,
    pub mz: f64,
    pub mz_rack: f64,
    pub mz_twist: f64,
    pub mz_twist_rack: f64,
    pub gyro_steer_nm: f64,
    pub twist_rad: f64,
    pub twist_steer_rad: f64,
    pub mx: f64,
    pub omega: f64,
    pub rotation_rad: f64,
    pub steer_rad: f64,
    pub toe_rad: f64,
    pub compliance_rad: f64,
    pub camber_compliance_rad: f64,
    pub rear_toe_compliance_rad: f64,
    pub caster_trail_m: f64,
    pub scrub_radius_m: f64,
    pub slip_ratio: f64,
    pub tan_slip_angle: f64,
    pub slip_angle_rad: f64,
    pub peak_slip_angle_rad: f64,
    pub peak_brake_slip_ratio: f64,
    pub peak_drive_slip_ratio: f64,
    pub nominal_peak_brake_slip: f64,
    pub nominal_peak_drive_slip: f64,
    pub grip_state: f64,
    pub cornering_stiffness: f64,
    /// Combined slip over the slip the tyre's data calls its peak (the whole patch sliding from 1): the heat's, the
    /// lag's and the scrub's reading of how far the tyre slides.
    pub combined_slip: f64,
    /// Combined slip over the slip where the tyre's force is highest (1 at the most grip), what an aid or a driver aims
    /// at: `combined_slip`, for no tyre has its peak short of its data's (V4 reads no fullness, V3 aims at the data's).
    pub slip_of_peak: f64,
    pub circle_fraction: f64,
    /// V4: the aligning moment's lever behind the patch centre (m); 0 under V3.
    pub pneumatic_trail_m: f64,
    /// V4: load-weighted share of the patch sliding (0–1); 0 under V3.
    pub sliding_fraction: f64,
    /// V4: load-weighted hydroplaning lift against full (0 on the road … 1 aquaplaning); 0 under V3.
    pub hydroplane_ratio: f64,
    /// V4: water swept by the tyre (L/s); 0 under V3.
    pub water_flux: f64,
    pub camber_left_rad: f64,
    pub mu_y: f64,
    pub mu_x: f64,
    pub thermal_grip: f64,
    pub condition_grip: f64,
    pub vx: f64,
    pub vy: f64,
    pub slip_vel_x: f64,
    pub surface_temp_c: f64,
    pub flash_temp_c: f64,
    pub core_temp_c: f64,
    pub band_temps_c: [f64; 3],
    pub band_flash_c: [f64; 3],
    pub band_carcass_temps_c: [f64; 3],
    pub band_core_temps_c: [f64; 3],
    pub band_load_shares: [f64; 3],
    pub rim_temp_c: f64,
    pub gas_temp_c: f64,
    pub circumferential_temps_c: [f32; 16],
    pub circumferential_wear: [f32; 16],
    pub wear: f64,
    pub band_wear: [f64; 3],
    pub band_wear_grip: [f64; 3],
    pub band_heat_history_ks: [f64; 3],
    pub band_heat_grip: [f64; 3],
    pub flat_spot_severity: f64,
    pub flat_spot_radius_drop_m: f64,
    pub grain_level: f64,
    pub blister_level: f64,
    pub dirty_level: f64,
    pub brake_disc: BrakeDiscState,
    pub cold_pressure_psi: f64,
    pub pressure_psi: f64,
    pub brake_pressure: f64,
    pub brake_friction_torque_nm: f64,
    pub brake_torque_nm: f64,
    pub drive_torque_nm: f64,
}

/// `VehicleTelemetry`: what the HUD and the recorders read each step.
#[derive(Clone, Debug, PartialEq)]
pub struct VehicleTelemetry {
    pub speed_kmh: f64,
    pub rpm: f64,
    pub gear: i32,
    pub throttle: f64,
    pub brake: f64,
    pub steer: f64,
    pub clutch_engagement: f64,
    pub clutch_slip: f64,
    pub engine_stalled: bool,
    pub electric_only: bool,
    pub lon_g: f64,
    pub lat_g: f64,
    /// The body's acceleration along its up axis (g), gravity excluded as `lon_g` and `lat_g`.
    pub vert_g: f64,
    /// `WHEEL_SPEED_LF` … `_RR`.
    pub wheel_speed: [f64; 4],
    /// `WHEEL_SR_LF` … `_RR`.
    pub wheel_sr: [f64; 4],
    /// `SLIP_ANGLE_LF` … `_RR`.
    pub slip_angle: [f64; 4],
    /// `BUMPSTOPUP_TRAVEL_LF` … `_RR`.
    pub bumpstop_up_travel: [f64; 4],
    pub tyre_load_n: [f64; 4],
    pub circle_fraction: [f64; 4],
    pub surface: [SurfaceKind; 4],
    pub surface_grip: [f64; 4],
    pub camber_deg: [f64; 4],
    pub tyre_surface_temp_c: [f64; 4],
    pub tyre_core_temp_c: [f64; 4],
    pub tyre_pressure_psi: [f64; 4],
    pub aero_height: f64,
    pub aero_height_front: f64,
    pub aero_height_rear: f64,
    pub aero_balance: f64,
    pub downforce_n: f64,
    pub drag_n: f64,
    pub ers_charge: f64,
    pub ers_current_charge: f64,
    pub ers_max_charge: f64,
    pub ers_max_deploy: f64,
    pub mguk_power: f64,
    pub ers_charging: bool,
    pub lap_deploy_j: f64,
    pub lap_harvest_j: f64,
    pub performance_mode: PerformanceModeName,
    pub drs: f64,
    pub drs_open: bool,
    pub drs_zone: bool,
    pub drs_available: bool,
    pub drs_queued: bool,
    pub wall_contact: bool,
    pub wall_impact_ms: f64,
    pub lsd_locking_torque: f64,
    pub brake_bias: f64,
    pub ffb_torque_norm: f64,
    pub compound: PhysicsTyreCompound,
}

/// `AxleRuntime`.
#[derive(Clone, Debug, PartialEq)]
pub struct AxleRuntime {
    pub spec: AxleSuspensionData,
    pub dampers: DamperControllerData,
    pub heave_active: bool,
    pub heave_free_m: f64,
    pub unsprung_mass: f64,
    pub wheel_inertia: f64,
}

/// `WingRuntime`.
#[derive(Clone, Debug, PartialEq)]
pub struct WingRuntime {
    pub spec: WingData,
    pub aoa_cl: Lut,
    pub aoa_cd: Lut,
    pub gh_cl: Lut,
    pub gh_cd: Lut,
    pub yaw_cl: Option<Lut>,
    pub yaw_cd: Option<Lut>,
}

/// The car's tables (`luts`). The per-mode ones are in `PerformanceModeName` order.
#[derive(Clone, Debug, PartialEq)]
pub struct VehicleLuts {
    pub power: Lut,
    pub coast: Lut,
    pub throttle: Lut,
    pub mguk_deploy: Lut,
    pub mguk_harvest: Lut,
    pub deploy_vs_speed: [Lut; 5],
    pub management: [Option<ManagementLuts>; 5],
    pub deploy_vs_gear: Lut,
    pub torque_by_gear: Option<Lut>,
    pub awd_centre_by_gear: Option<Lut>,
    pub e_axle: Option<Lut>,
    pub mgu_h_harvest: Option<Lut>,
    pub power_cap: Option<Lut>,
    pub power_cap_vs_speed: Option<Lut>,
}

/// The ride-height map's roll and yaw tables (`mapLuts`).
#[derive(Clone, Debug, PartialEq)]
pub struct MapLuts {
    pub roll_cl: Lut,
    pub roll_cd: Lut,
    pub roll_balance: Lut,
    pub yaw_cl: Lut,
    pub yaw_cd: Lut,
    pub yaw_balance: Lut,
}

/// One electric-drive mode's delivery tables (`deliveryLuts`).
#[derive(Clone, Debug, PartialEq)]
pub struct DeliveryLuts {
    pub crank: Vec<Lut>,
    pub axle: Vec<Lut>,
}

/// `plankLog`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PlankLog {
    pub peak_n: [f64; 4],
    pub work_j: [f64; 4],
    pub contact_s: [f64; 4],
    pub min_clear_m: [f64; 4],
    pub span_s: f64,
}

/// `outlineLog`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct OutlineLog {
    pub min_clear_m: [f64; PLANK_OUTLINE_MAX],
    pub contact_s: [f64; PLANK_OUTLINE_MAX],
}

/// `flapStretchCache`.
#[derive(Clone, Debug, PartialEq)]
pub struct FlapStretchCache {
    pub gated: bool,
    pub list: Vec<LapWindow>,
    pub notice_at: Vec<f64>,
}

/// `drsQueue`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DrsQueue {
    pub window: LapWindow,
    pub reached: bool,
    pub waited_s: f64,
}

/// `prevInputs`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PrevInputs {
    pub shift_up: bool,
    pub shift_down: bool,
    pub neutral: bool,
    pub select_gear: i8,
    pub drs: bool,
}

/// `drsFlaps`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DrsFlaps {
    FrontRear,
    Rear,
}

/// `diffActivePhase`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiffPhase {
    Entry,
    Mid,
    Exit,
}

/// `staticToeRad` / `brakeDuctScale`: a value per axle.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PerAxle {
    pub front: f64,
    pub rear: f64,
}

/// `coolingSteps`: garage steps of the cooling openings.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CoolingSteps {
    pub brake_duct_front: f64,
    pub brake_duct_rear: f64,
    pub radiator: f64,
}

/// `PerformanceModeName` as an index into the per-mode tables.
#[must_use]
pub const fn mode_index(m: PerformanceModeName) -> usize {
    match m {
        PerformanceModeName::Psh => 0,
        PerformanceModeName::Rac => 1,
        PerformanceModeName::Bal => 2,
        PerformanceModeName::Lic => 3,
        PerformanceModeName::Chr => 4,
    }
}

const MODES: [PerformanceModeName; 5] =
    [PerformanceModeName::Psh, PerformanceModeName::Rac, PerformanceModeName::Bal, PerformanceModeName::Lic, PerformanceModeName::Chr];

/// The V4 driveline on a car.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct V4DriveState {
    /// The constants, built the first time the car runs the V4 driveline.
    pub params: Option<DrivelineV4Params>,
    pub state: DrivelineV4State,
    /// The setup's turn of the differential's power and coast ramps (°).
    pub ramp_delta_deg: [f64; 2],
    /// The differential last built, and the inputs it was built from.
    pub diff_cache: SalisburyCache,
    /// An automatic's down-shift is on ([`VehiclePhysics::auto_request_shift`]): the clutch waits for the engine.
    pub rev_match: bool,
    /// An up-shift is on and its clutch slips ([`VehiclePhysics::v4_upshift_clutch_nm`]) until the engine meets the gear.
    pub upshift_slips: bool,
    /// The engine's inertia in a brake-by-wire car's rear brakes.
    pub engine_spin: crate::v4::brake_by_wire_v4::EngineSpin,
}

/// A [`SalisburyDiff`] kept with the bits of the inputs it was built from, so a car rebuilds it (and its ramp
/// trigonometry) only when the setup or the lock coefficients change. The diff is a pure function of the key.
#[derive(Clone, Copy, Debug, Default)]
pub struct SalisburyCache {
    key: [u64; 7],
    diff: Option<SalisburyDiff>,
}

impl PartialEq for SalisburyCache {
    fn eq(&self, other: &Self) -> bool {
        self.key == other.key && self.diff.is_some() == other.diff.is_some()
    }
}

impl SalisburyCache {
    /// The diff of [`DrivelineV4Params::salisbury`] on these inputs, built again only when one of them changes.
    pub fn get(&mut self, params: &DrivelineV4Params, inputs: [f64; 6]) -> SalisburyDiff {
        let key = [
            inputs[0].to_bits(),
            inputs[1].to_bits(),
            inputs[2].to_bits(),
            inputs[3].to_bits(),
            inputs[4].to_bits(),
            inputs[5].to_bits(),
            params.i_flange.to_bits(),
        ];
        if let Some(d) = self.diff
            && self.key == key
        {
            return d;
        }
        let d = params.salisbury(inputs[0], inputs[1], inputs[2], inputs[3], inputs[4], inputs[5]);
        self.key = key;
        self.diff = Some(d);
        d
    }
}

/// `VehiclePhysics`: one car.
#[derive(Clone, Debug)]
pub struct VehiclePhysics {
    /// Which physics the car runs; V3 is the TS sim's, bit for bit.
    pub model: PhysicsModel,
    /// The V4 tyre's own state (belts and the contact's slip lag); untouched under V3.
    pub v4: V4TyreState,
    /// The V4 tyre's lasting state (pad, curing, gas, flat spots); untouched under V3.
    pub v4_heat: V4HeatState,
    /// The V4 suspension's geometry, setup and hub state; untouched under V3.
    pub v4_susp: V4SuspensionState,
    /// The V4 aero map, its clicks and lag; untouched under V3.
    pub v4_aero: V4AeroState,
    /// The V4 driveline's constants, setup and shaft state; untouched under V3.
    pub v4_drive: V4DriveState,
    /// The V4 wake this car meets (set by the world), its cooling share read by the brakes and the radiator.
    pub v4_wake: WakeSampleV4,
    pub ai_lite_physics: bool,
    pub ai_lod_tier: u8,
    pub ai_far_detail: bool,
    pub road_profile: Option<&'static CircuitRoadProfile<'static>>,
    pub ai_step_tick: u32,
    pub probe_elapsed_s: f64,

    /// The car's own copy, shared with its clones until one writes it (`setTrackWidthDeltaM` writes its track widths).
    pub config: crate::shared::Shared<CarPhysicsConfig>,
    pub total_mass_kg: f64,
    pub sprung_mass_kg: f64,
    pub cg_to_front_m: f64,
    pub cg_to_rear_m: f64,
    pub wheelbase_m: f64,
    pub driven_wheels: [usize; 2],
    pub coupled_wheels: Option<[usize; 2]>,
    pub all_driven_wheels: Vec<usize>,
    pub driven_pairs: Vec<[usize; 2]>,
    pub centre_coupling_torque_nm: f64,
    pub coupled_lock_torque_nm: f64,
    pub e_axle_wheels: [usize; 2],
    pub e_axle_torque_nm: f64,
    pub e_axle_vectoring: f64,
    pub e_axle_left_share: f64,
    pub e_axle_battery_j: f64,
    pub e_axle_charge: f64,
    pub electric_drive_mode: usize,
    pub delivery_luts: Vec<DeliveryLuts>,
    pub crank_delivery_filter: [f64; 16],
    pub axle_delivery_filter: [f64; 16],
    pub max_steer_rad: f64,
    pub static_toe_rad: PerAxle,
    pub engine_braking_scale: f64,
    pub turbo_wastegate_scale: f64,
    pub brake_duct_scale: PerAxle,
    pub cooling_steps: CoolingSteps,
    pub ice_mechanical_power_w: f64,
    pub driveshaft_power_w: f64,
    pub step_ice_power_sum_w: f64,
    pub last_ice_drive_nm: f64,
    pub last_motor_drive_nm: f64,
    pub step_shaft_power_sum_w: f64,
    pub step_power_samples: u32,
    pub motor_deploy_kw: Option<f64>,
    pub regen_kw: Option<f64>,
    pub coolant_temp_c: f64,
    pub coolant_model: bool,
    pub peak_engine_power_w: f64,
    pub plank_wear_mm: [f64; 4],
    pub steer_compliance_rad_per_n: f64,
    pub axle_compliance: [AxleComplianceCoefficients; 2],
    pub ffb_mechanical_trail_m: f64,
    pub ffb_reference_nm: f64,
    pub power_steering: Option<PowerSteeringData>,
    pub ffb_sum: f64,
    pub ffb_samples: u32,
    pub ffb_subframe_samples: [f64; FFB_SUBFRAME_MAX],
    pub ffb_subframe_len: usize,
    pub ffb_step_sum: f64,
    pub ffb_step_samples: u32,
    pub last_cmd_steer_rad: f64,
    pub cmd_steer_rate_rad_s: f64,

    pub position: Vec3,
    pub quaternion: Quat,
    pub velocity: Vec3,
    pub angular_velocity: Vec3,
    pub model_position: Vec3,

    pub wheels: [WheelState; 4],
    pub telemetry: VehicleTelemetry,

    pub gear: i32,
    pub engine_omega: f64,
    pub auto_shift: bool,
    pub ai_kickdown: bool,
    pub auto_clutch: bool,
    pub ers_energy_j: f64,
    pub lap_deploy_j: f64,
    pub lap_harvest_j: f64,
    pub lap_mgu_h_harvest_j: f64,
    pub lap_direct_deploy_j: f64,
    pub mgu_h_power_w: f64,
    pub standing_start_lockout: bool,
    pub lap_brake_harvest_j: [f64; ERS_LAP_BINS],
    pub last_lap_brake_harvest_j: [f64; ERS_LAP_BINS],
    pub last_lap_brake_known: bool,
    pub lap_from_line: bool,
    pub ers2026: Option<Ers2026Control>,
    pub ers_omega_step: f64,
    pub power_cap_omega_step: f64,
    pub mgu_share_filtered: f64,
    pub performance_mode: PerformanceModeName,
    pub ebb_user: f64,
    pub compound: PhysicsTyreCompound,
    pub turbo_boost_bar: f64,
    pub turbo_boost: f64,
    pub extra_turbo_boosts: Vec<f64>,
    pub turbocharged: bool,
    pub brake_compound: BrakeCompoundKind,
    pub brake_hydraulics: BrakeHydraulicParams,
    pub brake_start_temp_c: f64,
    pub brake_rear_duct_share: f64,
    pub brake_duct_share: f64,
    /// V4's iron discs, front and rear (`BrakesData.discGeometry`, else a GT3's); unused on carbon discs and by V3.
    pub v4_iron_discs: [crate::v4::brake_disc_v4::IronDisc; 2],
    pub dynamic_brake_bias: f64,
    pub live_brake_migration_amount: f64,
    pub diff_entry_level: f64,
    pub diff_mid_level: f64,
    pub diff_exit_level: f64,
    pub diff_entry_default: f64,
    pub diff_exit_default: f64,
    pub diff_active_phase: DiffPhase,
    pub engine_map: f64,
    pub electric_only: bool,
    pub pit_ev_fired: bool,
    pub pit_ev_steady_s: f64,
    pub pit_ev_prev_kmh: f64,

    pub air_density: f64,
    pub ambient_c: f64,
    pub track_temp_c: f64,
    pub base_track_temp_c: f64,
    pub drs_open: bool,
    pub drs_blend: f64,
    pub drs_flaps: DrsFlaps,
    pub flaps_low_grip: Option<bool>,
    pub drs_gated_by_detection: bool,
    pub drs_fitted: bool,
    pub extra_recharge_j: f64,
    pub ers_overtake: bool,
    pub electric_drive_button: bool,
    pub electric_drive_pit_limited: bool,
    pub ers_boost: bool,
    pub ers_overtake_share: f64,
    pub ers_circuit: Option<F1EnergyCircuit>,
    pub ers_session: EnergySession,
    pub ers_low_grip: bool,
    pub ers_run_up_from_m: Option<f64>,
    pub ers_run_up_fill_armed: bool,
    /// Behind the safety car (race control's): in Low Grip no recharge limit applies (C5.2.10).
    pub ers_safety_car: bool,
    /// On an out-lap outside a race, until the line: the circuit's out-lap recharge applies (C5.2.10, the PU
    /// sheet's "out laps other than in Race").
    pub ers_out_lap: bool,
    pub track_progress: f64,
    pub aero_wake: AeroWakeState,
    pub wake_tow_drag_mult: f64,
    pub damage_drag_mult: f64,
    pub damage_grip: [f64; 4],
    pub damage_toe_rad: [f64; 4],
    pub damage_power_mult: f64,
    /// 0..1: the share of the radiator's flow blocked by damage (V4).
    pub radiator_block: f64,
    /// Whether the engine can be harmed (V4, [`super::engine_health`]): its own switch, off by default.
    pub engine_wear: bool,
    /// Seconds left after a placement in which an over-rev does no harm (V4).
    pub engine_grace_s: f64,
    /// The engine's over-rev and boiling damage (V4).
    pub engine_health: super::engine_health::EngineHealth,
    pub track_evolution: TrackEvolutionSample,
    pub wheel_evo_grip: [f64; 4],
    pub wheel_marble_level: [f64; 4],
    pub water_mm: f64,
    pub wheel_water_mm: [f64; 4],
    pub wetness: f64,
    pub wind_world: Vec3,
    pub realism: SimRealismFlags,
    pub in_race: bool,

    pub axles: [AxleRuntime; 2],
    pub front_susp_hardpoints: DoubleWishboneHardpoints,
    pub front_susp_hardpoints_base: DoubleWishboneHardpoints,
    pub front_kin_options: DoubleWishboneOptions,
    pub base_track_width_front_m: f64,
    pub base_track_width_rear_m: f64,
    pub rear_susp_hardpoints: DoubleWishboneHardpoints,
    pub front_kin: AxleKinematicsState,
    pub rear_kin: AxleKinematicsState,
    pub rear_kin_key: [f64; 4],
    pub plank_ground_ref: [f64; 28],
    pub plank_log: PlankLog,
    pub outline_log: OutlineLog,
    pub wings: crate::shared::Shared<Vec<WingRuntime>>,
    /// `tyreByCompound`: each compound's runtimes, front and rear, in the order
    /// first asked for; `tyres` is the entry at `tyre_index`.
    pub tyre_by_compound: crate::shared::Shared<Vec<(PhysicsTyreCompound, [TyreRuntime; 2])>>,
    /// V4: the compounds that cure by their own law rather than the default ([`Self::set_v4_cure`]).
    pub v4_cure_by_compound: Vec<(PhysicsTyreCompound, crate::v4::thermal_v4::CureParams)>,
    /// V4: each front and each rear tyre's own mass (kg), where it is known ([`Self::set_v4_tyre_mass_kg`]): its belt
    /// is its share of it, on every compound (else of its construction's mass for the tyre's size).
    pub v4_tyre_mass_kg: Option<[f64; 2]>,
    /// V4: how the tyres are built ([`Self::set_v4_tyre_construction`]), which sets a belt's mass where the tyre's own
    /// is not known.
    pub v4_tyre_construction: crate::v4::belt::TyreConstruction,
    /// V4: how far above their drawn position each axle's wheels stand at static ride (m; [`Self::set_v4_ride_offset_m`]).
    pub v4_ride_offset_m: [f64; 2],
    /// V4: camber added to each axle's wheels, front and rear (°, + top out; [`Self::set_v4_camber_trim_deg`]).
    pub v4_camber_trim_deg: [f64; 2],
    /// V4: the rear axle is solid, and how far out its springs sit ([`Self::set_v4_solid_rear_axle`]).
    pub v4_solid_rear_axle: Option<f64>,
    /// V4: where the ends of the car's underside meet the road ([`Self::set_v4_underside`]).
    pub v4_underside: Option<V4Underside>,
    /// V4: the dirty air a car of this class leaves the one behind ([`Self::set_v4_dirty_air`]).
    pub v4_dirty_air: Option<crate::v4::wake_v4::DirtyAirV4>,
    /// V4: the car's rules ban inerters ([`Self::ban_v4_inerters`]).
    pub v4_inerters_banned: bool,
    /// V4: what the control unit lets the clutch pass on an up-shift until the engine turns with the new gear (N·m);
    /// `None` keeps it home. V3 ignores it.
    pub v4_upshift_clutch_nm: Option<f64>,
    /// V4: when the control unit starts letting the clutch out after an up-shift and when it is home (s after the
    /// paddle), in place of the config's `upshiftClutch`; `None` keeps the config's. V3 ignores it.
    pub v4_upshift_clutch_s: Option<[f64; 2]>,
    /// V4: how long a dog box's control unit takes to give the drive back after an up-shift's cut (s;
    /// [`crate::v4::driveline_v4::UPSHIFT_RAMP_S`]). V3 ignores it.
    pub v4_upshift_ramp_s: f64,
    /// V4: the engine's swept volume (L), which sets its drag with the throttle open and the spark cut
    /// ([`crate::v4::driveline_v4::open_throttle_drag_nm`]) in a car with a dog box; `None` where it isn't known. V3
    /// ignores it.
    pub v4_engine_size_l: Option<f64>,
    /// V4: the differential's ramps' and preload's share of the config's ([`Self::set_v4_diff_share`]).
    pub v4_diff_share: [f64; 2],
    /// V4: what the config's balance and inertias are of.
    pub v4_mass_figures: MassFigures,
    /// V4: the car's masses about the point it turns on, with the fuel aboard now.
    pub v4_mass: MassV4,
    pub tyre_index: usize,
    pub inertia_body: Vec3,
    pub dry_inertia_body: Vec3,
    pub fuel_kg: f64,
    pub floor_offset_y: f64,
    pub static_rake_deg: f64,
    pub luts: VehicleLuts,
    pub map_luts: Option<MapLuts>,
    pub drs_zones: Vec<DrsZone>,
    pub straight_zones: Vec<LapWindow>,
    pub lap_length_m: f64,
    pub flap_stretch_cache: Option<FlapStretchCache>,
    pub drs_queue: Option<DrsQueue>,
    pub events: [Option<VehicleEvent>; EVENT_CAPACITY],
    pub event_count: usize,
    pub wall_ids: [i32; 256],
    pub wall_probe_points: Vec<Vec3>,
    pub wall_query_radius: f64,
    pub wall_outline: Vec<usize>,
    pub wall_outline_radius: f64,
    pub wall_prev_cg: Vec3,
    pub wall_prev_quat: Quat,
    /// `drsArmedZones`: per zone index.
    pub drs_armed_zones: Vec<bool>,
    pub last_drs_zone: Option<usize>,
    pub wall_contact_now: bool,
    pub pinned_for_settle: bool,
    pub kin_lift: Option<f64>,
    pub kin_hit: GroundHit,
    pub wall_contact_step: bool,
    pub wall_impact_step: f64,
    pub wall_contact_peak_ms: f64,

    pub time_accumulator: f64,
    pub last_step_time_s: f64,
    pub prev_inputs: PrevInputs,
    pub drs_requested: bool,
    pub shift_timer: f64,
    pub pending_shift: i8,
    pub pattern_lock_s: f64,
    pub manual_shift: ManualShiftOverride,
    pub auto_shift_schedule: AutoShiftSchedule,
    pub auto_shift_in: AutoShiftInput,
    pub since_upshift_s: f64,
    pub since_downshift_s: f64,
    pub limiter_timer: f64,
    pub clutch_engagement: f64,
    pub clutch_slip_norm: f64,
    pub stall: StallController,
    pub ice_plate: f64,
    pub ice_arb_plate: f64,
    pub lsd_lock_torque: f64,
    pub shaft_twist_mean_rad: f64,
    pub shaft_twist_half_diff_rad: f64,
    pub chassis_twist_rad: f64,
    pub cold_garage_start: bool,
    pub tyre_blankets: Option<bool>,
    pub chassis_twist_vel_rad_s: f64,
    pub front_steer_jacking: bool,
    pub torsion_k: f64,
    pub torsion_c: f64,
    pub base_torsion_k: f64,
    pub base_torsion_c: f64,
    pub torsion_front_share: f64,
    pub torsion_max_rad: f64,
    pub roll_torque_front: f64,
    pub hub_prev_ang_vel: Vec3,
    pub hub_prev_ang_vel_set: bool,
    pub roll_torque_rear: f64,
    pub mguk_torque: f64,
    pub aero_front_n: f64,
    pub aero_down_n: f64,
    pub aero_drag_n: f64,
    pub aero_yaw_deg: f64,
    pub ride_front: f64,
    pub ride_rear: f64,
    pub map_aero_front_n: f64,
    pub map_aero_rear_n: f64,
    pub map_aero_drag_n: f64,
    pub wing_aero_lag: WingAeroLagState,
    pub aero_side_params: AeroSideForceParams,
    pub drag_at_elements: bool,
    pub prev_velocity: Vec3,
    pub body_specific_force: Vec3,
    pub force: Vec3,
    pub torque: Vec3,
    pub last_inputs: VehicleInputs,
    pub ride_height_offset_m: f64,

    /// The body axes `updateBasis` sets (`_ex`, `_ey`, `_ez`).
    pub ex: Vec3,
    pub ey: Vec3,
    pub ez: Vec3,
}

/// `lutPeakPowerW`'s `new Lut` and the others: a validated config's table.
fn lut(points: &[[f64; 2]]) -> Lut {
    Lut::new(points).expect("a config table is a valid Lut")
}

/// A compound's runtimes, front and rear. V4 puts the tyre's peak at the slip its data gives for it: it reads no
/// `curve_fullness`, which would move the peak short of that; V3 keeps it, as the TS car. When a compound authors a
/// valid V4-only single-law thermal curve (`v4_thermal_performance_curve`), V4 reads it in place of
/// `thermal_performance_curve` while V3 ignores it; an empty or invalid optional curve falls back to the base curve.
fn tyre_pair_of(data: &TyresCompoundData, model: PhysicsModel) -> [TyreRuntime; 2] {
    let mut pair = [create_tyre_runtime(data, false), create_tyre_runtime(data, true)];
    if model == PhysicsModel::V4 {
        for rt in &mut pair {
            if let Some(brush) = rt.brush.as_mut() {
                brush.fullness = 0.0;
            }
            if let Some(curve) = rt.data.thermal_data.v4_thermal_performance_curve.as_deref()
                && curve.iter().all(|p| p[0].is_finite() && p[1].is_finite() && p[1] > 0.0)
                && let Ok(thermal) = Lut::new(curve)
            {
                rt.thermal = thermal;
                rt.peak_window_c = grip_curve_peak_window_c(curve);
            }
        }
    }
    pair
}

/// `mkWheel` before the blanket state and static geometry run.
fn make_wheel(i: usize, cfg: &CarPhysicsConfig, a: f64, b: f64, ffb_trail: f64, brake: (f64, BrakeCompoundKind)) -> WheelState {
    let ch = &cfg.chassis;
    let susp = &cfg.suspensions;
    let (tf, tr) = (ch.track_width_front * 0.5, ch.track_width_rear * 0.5);
    let is_front = i < 2;
    let is_left = i % 2 == 0;
    let x = (if is_left { 1.0 } else { -1.0 }) * (if is_front { tf } else { tr });
    let (start_c, compound) = brake;
    let thickness = cfg
        .brakes
        .disc_thickness_mm
        .as_ref()
        .map(|d| if is_front { d.front } else { d.rear })
        .unwrap_or_else(|| default_disc_thickness_mm(compound, is_front));
    WheelState {
        name: WHEEL_NAMES[i],
        is_front,
        is_left,
        hardpoint: Vec3::new(x, 0.0, if is_front { a } else { -b }),
        hardpoint_world: Vec3::ZERO,
        hardpoint_vel: Vec3::ZERO,
        ground: GroundHit::default(),
        grounded: false,
        ground_ref_x: 0.0,
        ground_ref_y: 0.0,
        ground_ref_z: 0.0,
        contact_y: f64::NAN,
        hub_y: 0.0,
        hub_vy: 0.0,
        static_hub_dist: 0.0,
        spring_preload: 0.0,
        compression: 0.0,
        compression_vel: 0.0,
        suspension_force: 0.0,
        bump_stop_travel: if is_front { susp.front.bump_stop.range } else { susp.rear.bump_stop.range },
        deflection: 0.0,
        loaded_radius: 0.0,
        rolling_radius: 0.0,
        patch_half_length_m: 0.0,
        vertical_rate: 0.0,
        fz: 0.0,
        kerb_hit: create_kerb_hit_state(),
        fx: 0.0,
        fy: 0.0,
        mz: 0.0,
        mz_rack: 0.0,
        mz_twist: 0.0,
        mz_twist_rack: 0.0,
        gyro_steer_nm: 0.0,
        twist_rad: 0.0,
        twist_steer_rad: f64::NAN,
        mx: 0.0,
        omega: 0.0,
        rotation_rad: 0.0,
        steer_rad: 0.0,
        toe_rad: 0.0,
        compliance_rad: 0.0,
        camber_compliance_rad: 0.0,
        rear_toe_compliance_rad: 0.0,
        caster_trail_m: ffb_trail,
        scrub_radius_m: if is_front { 0.014 } else { 0.01 },
        slip_ratio: 0.0,
        tan_slip_angle: 0.0,
        slip_angle_rad: 0.0,
        peak_slip_angle_rad: 0.0,
        peak_brake_slip_ratio: 0.1,
        peak_drive_slip_ratio: 0.1,
        nominal_peak_brake_slip: 0.1,
        nominal_peak_drive_slip: 0.1,
        grip_state: 1.0,
        cornering_stiffness: 0.0,
        combined_slip: 0.0,
        slip_of_peak: 0.0,
        circle_fraction: 0.0,
        pneumatic_trail_m: 0.0,
        sliding_fraction: 0.0,
        hydroplane_ratio: 0.0,
        water_flux: 0.0,
        camber_left_rad: 0.0,
        mu_y: 0.0,
        mu_x: 0.0,
        thermal_grip: 1.0,
        condition_grip: 1.0,
        vx: 0.0,
        vy: 0.0,
        slip_vel_x: 0.0,
        surface_temp_c: 70.0,
        flash_temp_c: 0.0,
        core_temp_c: 70.0,
        band_temps_c: [70.0; 3],
        band_flash_c: [0.0; 3],
        band_carcass_temps_c: [70.0; 3],
        band_core_temps_c: [70.0; 3],
        band_load_shares: [1.0 / 3.0; 3],
        rim_temp_c: 70.0,
        gas_temp_c: 70.0,
        circumferential_temps_c: [70.0; 16],
        circumferential_wear: [0.0; 16],
        wear: 0.0,
        band_wear: [0.0; 3],
        band_wear_grip: [1.0; 3],
        band_heat_history_ks: [0.0; 3],
        band_heat_grip: [1.0; 3],
        flat_spot_severity: 0.0,
        flat_spot_radius_drop_m: 0.0,
        grain_level: 0.0,
        blister_level: 0.0,
        dirty_level: 0.0,
        brake_disc: create_brake_disc_state(start_c, compound, cfg.brakes.pad_mu_curve.as_deref(), thickness),
        cold_pressure_psi: 0.0,
        pressure_psi: 0.0,
        brake_pressure: 0.0,
        brake_friction_torque_nm: 0.0,
        brake_torque_nm: 0.0,
        drive_torque_nm: 0.0,
    }
}

impl VehiclePhysics {
    /// `FIXED_DT`.
    pub const FIXED_DT: f64 = super::FIXED_DT;
    /// `SUBSTEPS`.
    pub const SUBSTEPS: usize = super::SUBSTEPS;

    /// The constructor: no reset and no settle, as the TS's.
    #[must_use]
    #[allow(clippy::too_many_lines)]
    pub fn new(options: VehiclePhysicsOptions) -> Self {
        let VehiclePhysicsOptions {
            config: cfg,
            compound,
            performance_mode,
            air_density,
            ambient_c,
            track_temp_c,
            drs_zones,
            straight_zones,
            lap_length_m,
            body_plan,
            model,
        } = options;
        let compound = compound.unwrap_or(cfg.compound_slots.soft);
        let performance_mode = performance_mode.unwrap_or(PerformanceModeName::Rac);
        let air_density = air_density.unwrap_or(cfg.aero.air_density);
        let ambient_c = ambient_c.unwrap_or(27.0);
        let track_temp_c = track_temp_c.unwrap_or(41.0);
        let ch = &cfg.chassis;
        let total_mass_kg = ch.total_mass_kg;
        let sprung_mass_kg = ch.total_mass_kg - 2.0 * ch.unsprung_mass_front - 2.0 * ch.unsprung_mass_rear;
        let wheelbase_m = ch.wheelbase;
        let cg_to_front_m = ch.wheelbase * (1.0 - ch.front_weight_fraction);
        let cg_to_rear_m = ch.wheelbase * ch.front_weight_fraction;
        let max_steer_rad = ch.max_road_wheel_deg * DEG2RAD;
        let gears = &cfg.gearbox.gears;
        let auto_shift_schedule = AutoShiftSchedule {
            upshift_rpm: gears.upshift_rpm,
            limiter_rpm: gears.redline_rpm,
            downshift_rpm: gears.downshift_rpm,
            lug_rpm: AUTO_LUG_SHARE * gears.downshift_rpm,
            downshift_margin_rpm: 300.0,
            upshift_max_brake: f64::INFINITY,
            lift_throttle: 0.0,
            downshift_hold_s: Some(AUTO_DOWNSHIFT_HOLD_S),
            brake_downshift: gears
                .brake_downshift_rpm
                .map(|rpm| BrakeDownshift { rpm, pedal: AUTO_BRAKE_DOWNSHIFT_PEDAL, gap_s: AUTO_BRAKE_DOWNSHIFT_GAP_S }),
            upshift_while_spinning: gears.spin_upshift == Some(true),
        };
        let steer_compliance_rad_per_n = (ch.steer_compliance_deg_per_kn.unwrap_or(0.0) * DEG2RAD) / 1000.0;
        let ffb_mechanical_trail_m = ch.ffb_mechanical_trail_m.unwrap_or(DEFAULT_FFB_MECHANICAL_TRAIL_M);
        let ffb_reference_nm = ch.ffb_reference_nm.unwrap_or(FFB_REFERENCE_NM);
        let brake_compound = cfg.brakes.disc_material.unwrap_or(BrakeCompoundKind::CarbonCeramic);
        let brake_start_temp_c = cfg.brakes.disc_start_temp_c.unwrap_or(380.0);
        let front_driven = cfg.driven_axle == Some(DrivenAxle::Front);
        let driven_wheels = if front_driven { [0, 1] } else { [2, 3] };
        let coupled_wheels = cfg.awd.as_ref().map(|_| if front_driven { [2, 3] } else { [0, 1] });
        let e_axle_wheels = if front_driven { [2, 3] } else { [0, 1] };
        let e_axle_vectoring = clamp(cfg.e_axle.as_ref().and_then(|e| e.vectoring).unwrap_or(0.0), 0.0, 1.0);
        let e_axle_battery_j = match (&cfg.e_axle, cfg.e_axle.as_ref().and_then(|e| e.battery.as_ref())) {
            (Some(e), Some(bat)) => bat.discharge_s * lut_peak_power_w(&e.torque_lut),
            _ => 0.0,
        };
        let delivery_luts: Vec<DeliveryLuts> = cfg.electric_drive.as_ref().map_or_else(Vec::new, |ed| {
            ed.modes
                .iter()
                .map(|m| DeliveryLuts {
                    crank: m.crank.as_deref().unwrap_or(&[]).iter().map(|st| lut(&st.lut)).collect(),
                    axle: m.axle.as_deref().unwrap_or(&[]).iter().map(|st| lut(&st.lut)).collect(),
                })
                .collect()
        });
        let electric_drive_mode = cfg.electric_drive.as_ref().map_or(0, |ed| {
            // clamp(Math.round(defaultMode), 0, modes.length - 1), as an index
            let i = clamp(js::round(ed.default_mode), 0.0, ed.modes.len() as f64 - 1.0);
            if i.is_nan() { 0 } else { i as usize }
        });
        let driven_pairs: Vec<[usize; 2]> = match coupled_wheels {
            Some(c) => alloc::vec![driven_wheels, c],
            None => alloc::vec![driven_wheels],
        };
        let all_driven_wheels: Vec<usize> = driven_pairs.iter().flatten().copied().collect();
        let dry_inertia_body = Vec3::new(ch.inertia.pitch, ch.inertia.yaw, ch.inertia.roll);
        let front_steer_jacking = cfg.suspensions.front.steer_jacking == Some(true);
        let tor = ch.chassis_torsion.as_ref();
        let mut base_torsion_k = tor.map_or(0.0, |t| t.torsional_stiffness_nm_per_deg * RAD2DEG);
        let mut base_torsion_c = tor.map_or(0.0, |t| t.torsional_damping_nms_per_deg * RAD2DEG);
        if model == PhysicsModel::V4 && base_torsion_k <= 0.0 {
            // V4: a chassis always twists; the class's stiffness where the car's data gives none
            let heave = [&cfg.suspensions.front, &cfg.suspensions.rear].iter().any(|a| suspension_supports_heave(a.kind) && a.heave.rate > 0.0);
            base_torsion_k = default_torsion_nm_per_deg(heave) * RAD2DEG;
            base_torsion_c = base_torsion_k * TORSION_DAMPING_PER_STIFFNESS_S;
        }
        let torsion_front_share = clamp(tor.and_then(|t| t.front_roll_inertia_share).unwrap_or(0.46), 0.2, 0.8);
        let torsion_max_rad = tor.and_then(|t| t.max_twist_deg).unwrap_or(2.5) * DEG2RAD;
        let (mut motor_deploy_kw, mut regen_kw) = (None, None);
        if cfg.electric_drive.is_none() {
            if let Some(d) = &cfg.hybrid_dials {
                motor_deploy_kw = js_index(&d.deploy_steps_kw, d.default_deploy_index);
                regen_kw = js_index(&d.regen_steps_kw, d.default_regen_index);
            }
        }
        let coolant_model = cfg.aero.cooling.is_some();
        let mut peak_kw = 1.0;
        for p in &cfg.engine.power_curve {
            peak_kw = js::max(peak_kw, p[1]);
        }
        let peak_engine_power_w = peak_kw * 1000.0;
        let static_rake_deg = det64::asin((cfg.aero.rear_target_height - cfg.aero.front_target_height) / ch.wheelbase) * RAD2DEG;
        let susp = &cfg.suspensions;
        let mk_axle = |spec: &AxleSuspensionData, dampers: &DamperControllerData, mass: f64, inertia: f64| AxleRuntime {
            spec: spec.clone(),
            dampers: dampers.clone(),
            heave_active: suspension_supports_heave(spec.kind),
            heave_free_m: spec.heave.gap,
            unsprung_mass: mass,
            wheel_inertia: inertia,
        };
        let axles = [
            mk_axle(&susp.front, &susp.dampers_controller.front, ch.unsprung_mass_front, ch.wheel_inertia_front),
            mk_axle(&susp.rear, &susp.dampers_controller.rear, ch.unsprung_mass_rear, ch.wheel_inertia_rear),
        ];
        let wings: Vec<WingRuntime> = cfg
            .aero
            .wings
            .iter()
            .map(|spec| WingRuntime {
                spec: spec.clone(),
                aoa_cl: lut(&spec.lut_aoa_cl),
                aoa_cd: lut(&spec.lut_aoa_cd),
                gh_cl: lut(&spec.lut_gh_cl_mult),
                gh_cd: lut(&spec.lut_gh_cd_mult),
                yaw_cl: spec.lut_yaw_cl_mult.as_deref().map(lut),
                yaw_cd: spec.lut_yaw_cd_mult.as_deref().map(lut),
            })
            .collect();
        let drag_at_elements = cfg.aero.wings.iter().any(|w| w.drag_y.is_some());
        let wing_aero_lag = create_wing_aero_lag_state(wings.len());
        let aero_side_params = resolve_aero_side_force_params(&cfg.aero, ch);
        let extra_turbo_boosts = alloc::vec![0.0; cfg.engine.extra_turbos.as_ref().map_or(0, Vec::len)];
        let modes = &cfg.performance_modes;
        let luts = VehicleLuts {
            power: lut(&cfg.engine.power_curve),
            coast: lut(&cfg.engine.coast_curve),
            throttle: lut(&cfg.engine.throttle_response_curve),
            mguk_deploy: lut(&cfg.ers.torque_lut),
            mguk_harvest: lut(&cfg.ers.coast_lut),
            deploy_vs_gear: lut(cfg.ers.deploy_vs_gear.as_deref().unwrap_or(&[[0.0, 1.0], [1.0, 1.0]])),
            torque_by_gear: cfg.engine.torque_by_gear.as_deref().map(lut),
            awd_centre_by_gear: cfg.awd.as_ref().and_then(|a| a.centre.max_torque_by_gear.as_deref()).map(lut),
            e_axle: cfg.e_axle.as_ref().map(|e| lut(&e.torque_lut)),
            mgu_h_harvest: cfg.ers.mgu_h.as_ref().map(|m| lut(&m.harvest_curve)),
            power_cap: cfg.engine.output_power_cap.as_ref().map(|c| lut(&c.curve)),
            power_cap_vs_speed: cfg.engine.output_power_cap.as_ref().and_then(|c| c.vs_speed_kmh.as_deref()).map(lut),
            deploy_vs_speed: MODES.map(|m| lut(&modes.get(m).deploy_vs_speed)),
            management: MODES.map(|m| management_luts(modes.get(m))),
        };
        let map_luts = cfg.aero.rh_map.as_ref().map(|rh| MapLuts {
            roll_cl: lut(&rh.roll_cl),
            roll_cd: lut(&rh.roll_cd),
            roll_balance: lut(&rh.roll_balance),
            yaw_cl: lut(&rh.yaw_cl),
            yaw_cd: lut(&rh.yaw_cd),
            yaw_balance: lut(&rh.yaw_balance),
        });
        let live_brake_migration_amount = cfg.brakes.migration.as_ref().map_or(0.015, |m| m.amount);
        let diff_entry_level = cfg.differential.diff_entry_level.unwrap_or(4.0);
        let diff_mid_level = cfg.differential.diff_mid_level.unwrap_or(5.0);
        let diff_exit_level = cfg.differential.diff_exit_level.unwrap_or(6.0);
        let geometry = if susp.front.actuation == crate::config::Actuation::PullRod { KinematicsGeometry::F1 } else { KinematicsGeometry::Gt3 };
        // V4: an axle whose data states no rocker progression runs its springs as the data gives them (0 per m), in
        // place of the TS default (1.15 per m on a push rod, 1.35 on a pull rod) that no car's data states: on a
        // converted car with linear springs it stiffened them 12-17 % at 25 mm of bump. A stated value is kept; V3
        // keeps the TS default.
        let stated_rocker = |r: Option<f64>| if model == PhysicsModel::V4 { Some(r.unwrap_or(0.0)) } else { r };
        let front_kin_options = DoubleWishboneOptions {
            geometry,
            static_caster_trail_m: Some(ffb_mechanical_trail_m),
            rocker_progressivity_per_m: stated_rocker(susp.front.rocker_progressivity_per_m),
            is_strut: susp.front.kind == SuspensionType::Strut,
        };
        let front_susp_hardpoints_base =
            build_double_wishbone_hardpoints(susp.front.hardpoints.as_deref(), true, Some(susp.front.actuation), &front_kin_options);
        let rear_susp_hardpoints = build_double_wishbone_hardpoints(
            susp.rear.hardpoints.as_deref(),
            false,
            Some(susp.rear.actuation),
            &DoubleWishboneOptions {
                geometry,
                static_caster_trail_m: Some(ffb_mechanical_trail_m),
                rocker_progressivity_per_m: stated_rocker(susp.rear.rocker_progressivity_per_m),
                is_strut: susp.rear.kind == SuspensionType::Strut,
            },
        );
        let axle_compliance = [resolve_axle_compliance(&susp.front, true), resolve_axle_compliance(&susp.rear, false)];
        let wheels = core::array::from_fn(|i| {
            make_wheel(i, &cfg, cg_to_front_m, cg_to_rear_m, ffb_mechanical_trail_m, (brake_start_temp_c, brake_compound))
        });
        let soft = cfg.compound_data(compound).expect("the car has its compound");
        let tyre_pair = tyre_pair_of(soft, model);
        let py = cfg.aero.floor_offset_y + 0.2;
        let outline: Vec<OutlinePoint> = body_outline(&cfg, &tyre_pair[0].data, body_plan.as_deref().or(ch.body_plan.as_deref()));
        let wall_probe_points: Vec<Vec3> = outline.iter().map(|p| Vec3::new(p.x, py, p.z)).collect();
        let mut wall_outline_radius = f64::NEG_INFINITY;
        for p in &wall_probe_points {
            wall_outline_radius = js::max(wall_outline_radius, js::hypot(p.x, p.z));
        }
        let wall_outline = convex_hull_indices(&outline);
        assert!(wall_outline.len() <= 32, "barrier outline of {} corners", wall_outline.len());
        let drs_armed_zones = alloc::vec![false; drs_zones.len()];
        let ers2026 = (cfg.ers.regulations == Some(ErsRegulations::Rules2026)).then(Ers2026Control::default);
        let ers_energy_j = cfg.ers.ers_max_charge;
        let turbocharged = cfg.engine.turbo.is_some();
        let engine_omega = cfg.engine.idle_rpm * RPM2RADS;
        let base_track_width_front_m = ch.track_width_front;
        let base_track_width_rear_m = ch.track_width_rear;
        let brake_hydraulics = resolve_brake_hydraulic_params(&cfg.brakes);
        let brake_rear_duct_share = cfg.brakes.rear_duct_share.unwrap_or(1.0);
        let brake_duct_share = cfg.brakes.duct_share.unwrap_or(1.0);
        let v4_iron_discs = {
            use crate::v4::brake_disc_v4::{DEFAULT_FRONT, DEFAULT_REAR, IronDisc};
            let g = cfg.brakes.disc_geometry.as_ref();
            [IronDisc::new(g.map_or(&DEFAULT_FRONT, |g| &g.front)), IronDisc::new(g.map_or(&DEFAULT_REAR, |g| &g.rear))]
        };
        let power_steering = ch.power_steering.clone();
        let telemetry = blank_telemetry(compound, performance_mode, ers_energy_j, cfg.ers.ers_max_charge, cfg.ers.ers_max_deploy);

        let mut car = Self {
            model,
            v4: V4TyreState::default(),
            v4_heat: V4HeatState::default(),
            v4_susp: V4SuspensionState::default(),
            v4_aero: V4AeroState::default(),
            v4_drive: V4DriveState::default(),
            v4_wake: WakeSampleV4::default(),
            ai_lite_physics: false,
            ai_lod_tier: 1,
            ai_far_detail: false,
            road_profile: None,
            ai_step_tick: 0,
            probe_elapsed_s: 0.0,
            total_mass_kg,
            sprung_mass_kg,
            cg_to_front_m,
            cg_to_rear_m,
            wheelbase_m,
            driven_wheels,
            coupled_wheels,
            all_driven_wheels,
            driven_pairs,
            centre_coupling_torque_nm: 0.0,
            coupled_lock_torque_nm: 0.0,
            e_axle_wheels,
            e_axle_torque_nm: 0.0,
            e_axle_vectoring,
            e_axle_left_share: 0.5,
            e_axle_battery_j,
            e_axle_charge: 1.0,
            electric_drive_mode,
            delivery_luts,
            crank_delivery_filter: [0.0; 16],
            axle_delivery_filter: [0.0; 16],
            max_steer_rad,
            static_toe_rad: PerAxle { front: 0.0, rear: 0.0 },
            engine_braking_scale: 1.0,
            turbo_wastegate_scale: 1.0,
            brake_duct_scale: PerAxle { front: 1.0, rear: 1.0 },
            cooling_steps: CoolingSteps::default(),
            ice_mechanical_power_w: 0.0,
            driveshaft_power_w: 0.0,
            step_ice_power_sum_w: 0.0,
            last_ice_drive_nm: 0.0,
            last_motor_drive_nm: 0.0,
            step_shaft_power_sum_w: 0.0,
            step_power_samples: 0,
            motor_deploy_kw,
            regen_kw,
            coolant_temp_c: 90.0,
            coolant_model,
            peak_engine_power_w,
            plank_wear_mm: [0.0; 4],
            steer_compliance_rad_per_n,
            axle_compliance,
            ffb_mechanical_trail_m,
            ffb_reference_nm,
            power_steering,
            ffb_sum: 0.0,
            ffb_samples: 0,
            ffb_subframe_samples: [0.0; FFB_SUBFRAME_MAX],
            ffb_subframe_len: 0,
            ffb_step_sum: 0.0,
            ffb_step_samples: 0,
            last_cmd_steer_rad: f64::NAN,
            cmd_steer_rate_rad_s: 0.0,
            position: Vec3::ZERO,
            quaternion: Quat::IDENTITY,
            velocity: Vec3::ZERO,
            angular_velocity: Vec3::ZERO,
            model_position: Vec3::ZERO,
            wheels,
            telemetry,
            gear: 1,
            engine_omega,
            auto_shift: true,
            ai_kickdown: false,
            auto_clutch: true,
            ers_energy_j,
            lap_deploy_j: 0.0,
            lap_harvest_j: 0.0,
            lap_mgu_h_harvest_j: 0.0,
            lap_direct_deploy_j: 0.0,
            mgu_h_power_w: 0.0,
            standing_start_lockout: false,
            lap_brake_harvest_j: [0.0; ERS_LAP_BINS],
            last_lap_brake_harvest_j: [0.0; ERS_LAP_BINS],
            last_lap_brake_known: false,
            lap_from_line: false,
            ers2026,
            ers_omega_step: 0.0,
            power_cap_omega_step: 0.0,
            mgu_share_filtered: 1.0,
            performance_mode,
            ebb_user: 0.0,
            compound,
            turbo_boost_bar: 1.0,
            turbo_boost: 0.0,
            extra_turbo_boosts,
            turbocharged,
            brake_compound,
            brake_hydraulics,
            brake_start_temp_c,
            brake_rear_duct_share,
            brake_duct_share,
            v4_iron_discs,
            dynamic_brake_bias: 0.56,
            live_brake_migration_amount,
            diff_entry_level,
            diff_mid_level,
            diff_exit_level,
            diff_entry_default: diff_entry_level,
            diff_exit_default: diff_exit_level,
            diff_active_phase: DiffPhase::Mid,
            engine_map: 1.0,
            electric_only: false,
            pit_ev_fired: false,
            pit_ev_steady_s: 0.0,
            pit_ev_prev_kmh: 0.0,
            air_density,
            ambient_c,
            track_temp_c,
            base_track_temp_c: track_temp_c,
            drs_open: false,
            drs_blend: 0.0,
            drs_flaps: DrsFlaps::FrontRear,
            flaps_low_grip: None,
            drs_gated_by_detection: true,
            drs_fitted: true,
            extra_recharge_j: 0.0,
            ers_overtake: false,
            electric_drive_button: false,
            electric_drive_pit_limited: false,
            ers_boost: false,
            ers_overtake_share: 1.0,
            ers_circuit: None,
            ers_session: EnergySession::Practice,
            ers_low_grip: false,
            ers_run_up_from_m: None,
            ers_run_up_fill_armed: false,
            ers_safety_car: false,
            ers_out_lap: false,
            track_progress: f64::NAN,
            aero_wake: DEFAULT_AERO_WAKE,
            wake_tow_drag_mult: 1.0,
            damage_drag_mult: 1.0,
            damage_grip: [1.0; 4],
            damage_toe_rad: [0.0; 4],
            damage_power_mult: 1.0,
            radiator_block: 0.0,
            engine_wear: false,
            engine_grace_s: 0.0,
            engine_health: super::engine_health::EngineHealth::default(),
            track_evolution: TrackEvolutionSample::default(),
            wheel_evo_grip: [1.0; 4],
            wheel_marble_level: [0.0; 4],
            water_mm: 0.0,
            wheel_water_mm: [0.0; 4],
            wetness: 0.0,
            wind_world: Vec3::ZERO,
            realism: FULL_REALISM,
            in_race: false,
            axles,
            front_susp_hardpoints: front_susp_hardpoints_base.clone(),
            front_susp_hardpoints_base,
            front_kin_options,
            base_track_width_front_m,
            base_track_width_rear_m,
            rear_susp_hardpoints,
            front_kin: create_axle_kinematics_state(),
            rear_kin: create_axle_kinematics_state(),
            rear_kin_key: [f64::NAN; 4],
            plank_ground_ref: [0.0; 28],
            plank_log: PlankLog { peak_n: [0.0; 4], work_j: [0.0; 4], contact_s: [0.0; 4], min_clear_m: [PLANK_FAR_M; 4], span_s: 0.0 },
            outline_log: OutlineLog { min_clear_m: [PLANK_FAR_M; PLANK_OUTLINE_MAX], contact_s: [0.0; PLANK_OUTLINE_MAX] },
            wings: wings.into(),
            tyre_by_compound: alloc::vec![(compound, tyre_pair)].into(),
            v4_cure_by_compound: Vec::new(),
            v4_tyre_mass_kg: None,
            v4_tyre_construction: crate::v4::belt::TyreConstruction::RadialSlick,
            v4_ride_offset_m: [0.0; 2],
            v4_camber_trim_deg: [0.0; 2],
            v4_solid_rear_axle: None,
            v4_underside: None,
            v4_dirty_air: None,
            v4_inerters_banned: false,
            v4_upshift_clutch_nm: None,
            v4_upshift_clutch_s: None,
            v4_upshift_ramp_s: crate::v4::driveline_v4::UPSHIFT_RAMP_S,
            v4_engine_size_l: None,
            v4_diff_share: [1.0; 2],
            v4_mass_figures: MassFigures::default(),
            v4_mass: MassV4::default(),
            tyre_index: 0,
            inertia_body: dry_inertia_body,
            dry_inertia_body,
            fuel_kg: 0.0,
            floor_offset_y: cfg.aero.floor_offset_y,
            static_rake_deg,
            luts,
            map_luts,
            drs_zones,
            straight_zones,
            lap_length_m: lap_length_m.unwrap_or(0.0),
            flap_stretch_cache: None,
            drs_queue: None,
            events: [None; EVENT_CAPACITY],
            event_count: 0,
            wall_ids: [0; 256],
            wall_query_radius: wall_outline_radius + 0.5,
            wall_probe_points,
            wall_outline,
            wall_outline_radius,
            wall_prev_cg: Vec3::ZERO,
            wall_prev_quat: Quat::IDENTITY,
            drs_armed_zones,
            last_drs_zone: None,
            wall_contact_now: false,
            pinned_for_settle: false,
            kin_lift: None,
            kin_hit: GroundHit::default(),
            wall_contact_step: false,
            wall_impact_step: 0.0,
            wall_contact_peak_ms: 0.0,
            time_accumulator: 0.0,
            last_step_time_s: 0.0,
            prev_inputs: PrevInputs::default(),
            drs_requested: false,
            shift_timer: 0.0,
            pending_shift: 0,
            pattern_lock_s: 0.0,
            manual_shift: ManualShiftOverride::default(),
            auto_shift_schedule,
            auto_shift_in: create_auto_shift_input(),
            since_upshift_s: f64::INFINITY,
            since_downshift_s: f64::INFINITY,
            limiter_timer: 0.0,
            clutch_engagement: 1.0,
            clutch_slip_norm: 0.0,
            stall: StallController::default(),
            ice_plate: 0.0,
            ice_arb_plate: 0.0,
            lsd_lock_torque: 0.0,
            shaft_twist_mean_rad: 0.0,
            shaft_twist_half_diff_rad: 0.0,
            chassis_twist_rad: 0.0,
            cold_garage_start: false,
            tyre_blankets: None,
            chassis_twist_vel_rad_s: 0.0,
            front_steer_jacking,
            torsion_k: base_torsion_k,
            torsion_c: base_torsion_c,
            base_torsion_k,
            base_torsion_c,
            torsion_front_share,
            torsion_max_rad,
            roll_torque_front: 0.0,
            hub_prev_ang_vel: Vec3::ZERO,
            hub_prev_ang_vel_set: false,
            roll_torque_rear: 0.0,
            mguk_torque: 0.0,
            aero_front_n: 0.0,
            aero_down_n: 0.0,
            aero_drag_n: 0.0,
            aero_yaw_deg: 0.0,
            ride_front: 0.0,
            ride_rear: 0.0,
            map_aero_front_n: 0.0,
            map_aero_rear_n: 0.0,
            map_aero_drag_n: 0.0,
            wing_aero_lag,
            aero_side_params,
            drag_at_elements,
            prev_velocity: Vec3::ZERO,
            body_specific_force: Vec3::ZERO,
            force: Vec3::ZERO,
            torque: Vec3::ZERO,
            last_inputs: VehicleInputs::default(),
            ride_height_offset_m: 0.0,
            ex: Vec3::ZERO,
            ey: Vec3::ZERO,
            ez: Vec3::ZERO,
            config: cfg.into(),
        };
        car.set_tyre_blanket_state();
        car.compute_static_geometry();
        car.dynamic_brake_bias = car.brake_bias();
        car.telemetry.brake_bias = car.dynamic_brake_bias;
        // V4: the 4D aero map is sampled here, with the car, so no step allocates (the first V4 aero step still
        // builds it for a car switched to V4 after it was built)
        if car.model == PhysicsModel::V4 && car.config.aero.rh_map.is_none() {
            car.v4_aero.map = Some(alloc::sync::Arc::new(crate::v4::aero_v4::AeroMap4D::from_config(&car.config)));
        }
        car
    }

    // -----------------------------------------------------------------------------------------------------------------
    // AI level of detail

    /// `setAiLodTier`.
    pub fn set_ai_lod_tier(&mut self, tier: u8) {
        if !self.ai_lite_physics {
            self.ai_lod_tier = 1;
            self.ai_far_detail = false;
            return;
        }
        self.ai_lod_tier = tier;
        self.ai_far_detail = tier >= 2;
    }

    /// `setAiPlayerGap`.
    pub fn set_ai_player_gap(&mut self, gap_m: f64) {
        if !self.ai_lite_physics {
            return;
        }
        let far = AI_LITE_LEVERS.far_distance_m;
        self.ai_far_detail = if self.ai_far_detail { gap_m > far - 50.0 } else { gap_m > far };
        self.ai_lod_tier = if self.ai_far_detail { 2 } else { 1 };
    }

    /// `activeSubsteps`.
    #[must_use]
    pub fn active_substeps(&self) -> usize {
        if !self.ai_lite_physics {
            return Self::SUBSTEPS;
        }
        if self.ai_far_detail { AI_LITE_LEVERS.far_substeps as usize } else { 2 }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Events

    /// `onEvent`: the event into the buffer (dropped when it is full).
    pub fn emit(&mut self, e: VehicleEvent) {
        if self.event_count < EVENT_CAPACITY {
            self.events[self.event_count] = Some(e);
            self.event_count += 1;
        }
    }

    /// The events since the last drain, oldest first.
    pub fn drain_events(&mut self, mut f: impl FnMut(VehicleEvent)) {
        for e in self.events.iter_mut().take(self.event_count) {
            if let Some(e) = e.take() {
                f(e);
            }
        }
        self.event_count = 0;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Tyres

    /// `tyres[axle]`.
    #[must_use]
    pub fn tyre(&self, axle: usize) -> &TyreRuntime {
        &self.tyre_by_compound[self.tyre_index].1[axle]
    }

    /// `tyreRadiusOf`.
    #[must_use]
    pub fn tyre_radius_of(&self, w: &WheelState) -> f64 {
        let tyre = self.tyre(if w.is_front { 0 } else { 1 });
        if w.is_front { tyre.data.front.radius } else { tyre.data.rear.radius }
    }

    /// `groundYUnder`.
    #[must_use]
    pub fn ground_y_under(&self, w: &WheelState) -> f64 {
        if w.grounded {
            return w.ground.height;
        }
        js::min(w.ground.height, w.hub_y - self.tyre_radius_of(w))
    }

    /// `tyreBottomY`.
    #[must_use]
    pub fn tyre_bottom_y(&self, w: &WheelState) -> f64 {
        let r0 = self.tyre_radius_of(w);
        if w.grounded && (w.hub_y - w.ground.height) * w.ground.ny < r0 { w.ground.height } else { w.hub_y - r0 }
    }

    /// `tyreRuntimes`: the compound's entry in the cache, built the first time.
    pub fn tyre_runtimes(&mut self, compound: PhysicsTyreCompound) -> usize {
        if let Some(i) = self.tyre_by_compound.iter().position(|(c, _)| *c == compound) {
            return i;
        }
        let data = self.config.compound_data(compound).expect("the car has the compound");
        let mut pair = tyre_pair_of(data, self.model);
        if let Some((_, cure)) = self.v4_cure_by_compound.iter().find(|(c, _)| *c == compound) {
            pair[0].v4_cure = *cure;
            pair[1].v4_cure = *cure;
        }
        self.tyre_by_compound.push((compound, pair));
        self.tyre_by_compound.len() - 1
    }

    /// `tyreStartTempC`.
    #[must_use]
    pub fn tyre_start_temp_c(&self, t: &TyresCompoundData) -> f64 {
        let p = &t.pressure_data;
        let own = races_on_blankets(p);
        if self.tyre_blankets.unwrap_or(own) {
            return blanket_temp_c(t);
        }
        if p.blanket_c.is_some() || own {
            return if self.cold_garage_start { self.ambient_c } else { p.blanket_c.unwrap_or(p.cold_ref_c) };
        }
        p.cold_ref_c
    }

    /// `setTyreBlanketState`: a fresh set at its start temperature.
    pub fn set_tyre_blanket_state(&mut self) {
        let disc_c = match self.config.brakes.garage_disc_temp_c {
            Some(c) if self.cold_garage_start => c,
            _ => self.brake_start_temp_c,
        };
        for i in 0..4 {
            let axle = if self.wheels[i].is_front { 0 } else { 1 };
            let rt = &self.tyre_by_compound[self.tyre_index].1[axle];
            let t = &rt.data;
            let start_c = self.tyre_start_temp_c(t);
            let cold_psi = default_cold_pressure_psi(t);
            let (cold_ref_c, stretch) = (t.pressure_data.cold_ref_c, rt.rim_gas.carcass_volume_stretch_per_psi);
            let (nb, nd) = match rt.brush.as_ref().filter(|_| self.model == PhysicsModel::V4) {
                // V4: where the force peaks, as each sub-step publishes it
                Some(b) => {
                    let aim = b.tan_peak0 * b.force_peak_share();
                    (brush_peak_brake_slip_ratio(aim, b.long_stiffness_mult), brush_peak_drive_slip_ratio(aim, b.long_stiffness_mult))
                }
                None => (rt.nominal_peak_brake_slip, rt.nominal_peak_drive_slip),
            };
            self.plank_wear_mm = [0.0; 4];
            self.coolant_temp_c = 90.0;
            let (compound, pad) = (self.brake_compound, self.config.brakes.pad_mu_curve.as_deref());
            let w = &mut self.wheels[i];
            w.cold_pressure_psi = cold_psi;
            w.surface_temp_c = start_c;
            w.flash_temp_c = 0.0;
            w.core_temp_c = start_c;
            w.band_temps_c = [start_c; 3];
            w.band_flash_c = [0.0; 3];
            w.band_carcass_temps_c = [start_c; 3];
            w.band_core_temps_c = [start_c; 3];
            w.gas_temp_c = start_c;
            w.rim_temp_c = start_c;
            #[allow(clippy::cast_possible_truncation)]
            let start_f32 = start_c as f32;
            w.circumferential_temps_c = [start_f32; 16];
            w.circumferential_wear = [0.0; 16];
            w.wear = 0.0;
            w.band_wear = [0.0; 3];
            w.band_wear_grip = [1.0; 3];
            w.band_heat_history_ks = [0.0; 3];
            w.band_heat_grip = [1.0; 3];
            w.flat_spot_severity = 0.0;
            w.flat_spot_radius_drop_m = 0.0;
            w.grain_level = 0.0;
            w.blister_level = 0.0;
            w.dirty_level = 0.0;
            w.nominal_peak_brake_slip = nb;
            w.nominal_peak_drive_slip = nd;
            w.peak_brake_slip_ratio = nb;
            w.peak_drive_slip_ratio = nd;
            w.grip_state = 1.0;
            w.condition_grip = 1.0;
            w.brake_pressure = 0.0;
            w.brake_friction_torque_nm = 0.0;
            let thickness = w.brake_disc.initial_thickness_mm;
            reset_brake_disc_state(&mut w.brake_disc, disc_c, compound, pad, thickness);
            w.pressure_psi = tyre_gauge_pressure_of_gas(w.cold_pressure_psi, cold_ref_c, w.gas_temp_c, stretch);
            // V4: a fresh, sealed, uncured tyre, round, its pad at the disc's temperature
            self.v4_heat.corners[i] = ThermalV4Corner::at(start_c, disc_c, w.pressure_psi);
            self.v4_heat.flat[i].clear();
        }
    }

    /// A pit stop's new set of `compound` (the same compound or another): each tyre's wear, graining, blistering, flat
    /// spots, heat history, curing and gas are those of a new set at its start temperature (off its blankets where it
    /// has them), and a puncture goes with the old set. The brakes, the coolant and the plank are the car's own and keep
    /// their state. Each wheel's cold pressure keeps its offset from the compound's own pressure, as the setup sheet
    /// states it.
    pub fn fit_new_tyre_set(&mut self, compound: PhysicsTyreCompound) {
        let mut offset_psi = [0.0; 4];
        for (i, o) in offset_psi.iter_mut().enumerate() {
            let w = &self.wheels[i];
            *o = w.cold_pressure_psi - default_cold_pressure_psi(&self.tyre(if w.is_front { 0 } else { 1 }).data);
        }
        let (plank_wear_mm, coolant_temp_c) = (self.plank_wear_mm, self.coolant_temp_c);
        let brakes: [(BrakeDiscState, f64, f64); 4] =
            core::array::from_fn(|i| (self.wheels[i].brake_disc, self.wheels[i].brake_pressure, self.wheels[i].brake_friction_torque_nm));
        let pads: [(f64, f64, f64); 4] = core::array::from_fn(|i| {
            let c = &self.v4_heat.corners[i];
            (c.t_disc, c.t_pad, c.pad_interface_c)
        });
        self.compound = compound;
        self.tyre_index = self.tyre_runtimes(compound);
        self.set_tyre_blanket_state();
        self.plank_wear_mm = plank_wear_mm;
        self.coolant_temp_c = coolant_temp_c;
        for i in 0..4 {
            let w = &mut self.wheels[i];
            (w.brake_disc, w.brake_pressure, w.brake_friction_torque_nm) = brakes[i];
            w.cold_pressure_psi += offset_psi[i];
            let c = &mut self.v4_heat.corners[i];
            (c.t_disc, c.t_pad, c.pad_interface_c) = pads[i];
        }
        self.refresh_tyre_pressures();
    }

    /// V4: opens a leak in `wheel`'s tyre (`leak_per_s` ≈ 0.02 a slow puncture, ≈ 2 a blow-out). The gas bleeds
    /// out through the next heat steps and the belt's stiffness falls with the pressure. No effect under V3.
    ///
    /// Automatic puncture triggers are intentionally deferred: no production callers invoke this yet (currently
    /// exercised only by tests), and fitting a new set via [`Self::fit_new_tyre_set`] clears any active leak.
    pub fn puncture_tyre(&mut self, wheel: usize, leak_per_s: f64) {
        if wheel < 4 {
            self.v4_heat.corners[wheel].puncture(leak_per_s);
        }
    }

    /// `refreshTyrePressures`.
    pub fn refresh_tyre_pressures(&mut self) {
        for i in 0..4 {
            let rt = self.tyre(if self.wheels[i].is_front { 0 } else { 1 });
            let (cold_ref_c, stretch) = (rt.data.pressure_data.cold_ref_c, rt.rim_gas.carcass_volume_stretch_per_psi);
            let w = &mut self.wheels[i];
            w.pressure_psi = tyre_gauge_pressure_of_gas(w.cold_pressure_psi, cold_ref_c, w.gas_temp_c, stretch);
            if self.model == PhysicsModel::V4 {
                // V4: the cavity holds only what gas a puncture has left
                let m = self.v4_heat.corners[i].gas_mass_ratio;
                w.pressure_psi = js::max(0.0, (w.pressure_psi + ATMOSPHERIC_PRESSURE_PSI) * m - ATMOSPHERIC_PRESSURE_PSI);
                self.v4_heat.corners[i].pressure_psi = w.pressure_psi;
            }
        }
    }

    /// `setCompound`.
    pub fn set_compound(&mut self, compound: PhysicsTyreCompound) {
        self.compound = compound;
        self.tyre_index = self.tyre_runtimes(compound);
        self.set_tyre_blanket_state();
    }

    /// `tyreOptimum`: the axle's optimal pressure and temperature window.
    #[must_use]
    pub fn tyre_optimum(&self, axle: usize) -> (f64, [f64; 2]) {
        let d = &self.tyre(axle).data;
        (d.pressure_data.optimal_psi, d.thermal_data.optimal_temp_c)
    }

    /// `tyreWearToCliff`: the most worn band's share of the way to its cliff.
    #[must_use]
    pub fn tyre_wear_to_cliff(&self) -> f64 {
        let mut most = 0.0;
        for w in &self.wheels {
            let cliff = self.tyre(if w.is_front { 0 } else { 1 }).wear_cliff;
            for bw in w.band_wear {
                most = js::max(most, bw / cliff);
            }
        }
        most
    }

    /// `treadEdgesXZ`: the tread's two edges under wheel `i` in the ground plane.
    pub fn tread_edges_xz(&self, i: usize, out: &mut [f64; 4]) {
        let w = &self.wheels[i];
        let geo = if w.is_front { &self.tyre(0).data.front } else { &self.tyre(1).data.rear };
        let half = TREAD_HALF_WIDTH_SHARE * geo.width;
        let tx = Vec3::new(1.0, 0.0, 0.0).rotated(self.quaternion);
        let tz = Vec3::new(0.0, 0.0, 1.0).rotated(self.quaternion);
        let c = det64::cos(w.steer_rad);
        let s = det64::sin(w.steer_rad);
        let mut fx = tz.x * c + tx.x * s;
        let mut fz = tz.z * c + tx.z * s;
        let fl = (fx * fx + fz * fz).sqrt();
        if fl < 1e-3 {
            fx = -tx.z;
            fz = tx.x;
        } else {
            fx /= fl;
            fz /= fl;
        }
        let p = w.hardpoint_world;
        out[0] = p.x + fz * half;
        out[1] = p.z - fx * half;
        out[2] = p.x - fz * half;
        out[3] = p.z + fx * half;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Mass, fuel, static geometry

    /// `fuelMassKg`.
    #[must_use]
    pub fn fuel_mass_kg(&self) -> f64 {
        self.fuel_kg
    }

    /// `setFuelMass`: the car's mass and inertia with `kg` of fuel aboard.
    pub fn set_fuel_mass(&mut self, kg: f64) {
        let fuel = if kg.is_finite() { js::max(0.0, kg) } else { 0.0 };
        if fuel == self.fuel_kg {
            return;
        }
        let ch = &self.config.chassis;
        self.fuel_kg = fuel;
        self.total_mass_kg = ch.total_mass_kg + fuel;
        self.sprung_mass_kg = self.total_mass_kg - 2.0 * ch.unsprung_mass_front - 2.0 * ch.unsprung_mass_rear;
        if self.model == PhysicsModel::V4 {
            self.refresh_v4_mass();
            return;
        }
        let s = self.total_mass_kg / ch.total_mass_kg;
        self.inertia_body.copy(self.dry_inertia_body).multiply_scalar(s);
    }

    /// V4: what the config's balance and inertias are of, set before the car is placed; V3 reads them its own way.
    pub fn set_v4_mass_figures(&mut self, figures: MassFigures) {
        self.v4_mass_figures = figures;
        if self.model == PhysicsModel::V4 {
            self.compute_static_geometry();
        }
    }

    /// V4: the masses about the point the car turns on, and its inertia, from the config, the fuel and the ride height.
    fn refresh_v4_mass(&mut self) {
        let ch = &self.config.chassis;
        let mut figures = self.v4_mass_figures;
        if ch.unsprung_inertia_at_hubs == Some(true) {
            // This config says so itself
            figures.inertia = InertiaFigure::BodyWithHubYaw;
        }
        let radius = [self.tyre(0).data.front.radius, self.tyre(1).data.rear.radius];
        self.v4_mass = mass_v4(ch, figures, self.fuel_kg, radius, self.ride_height_offset_m);
        self.inertia_body = Vec3::from_array(self.v4_mass.inertia);
    }

    /// `staticCornerLoad`: one corner's share of the car at rest (N).
    #[must_use]
    pub fn static_corner_load(&self, front: bool) -> f64 {
        let ch = &self.config.chassis;
        // V4: all that rides on the springs, where it is
        let ahead_nm = if self.model == PhysicsModel::V4 { self.v4_mass.sprung[1] * G } else { self.fuel_kg * G * ch.fuel_tank.as_ref().map_or(0.0, |t| t.z) };
        let tank_shift_n = ahead_nm / ch.wheelbase;
        let sprung_n = self.sprung_mass_kg * G * (if front { ch.front_weight_fraction } else { 1.0 - ch.front_weight_fraction });
        0.5 * (sprung_n + if front { tank_shift_n } else { -tank_shift_n })
            + (if front { ch.unsprung_mass_front } else { ch.unsprung_mass_rear }) * G
    }

    /// `staticPitchSin`.
    #[must_use]
    pub fn static_pitch_sin(&self) -> f64 {
        let aero = &self.config.aero;
        let built = aero.rh_map.as_ref().map_or(0.0, |m| m.rear_pickup_y - m.front_pickup_y);
        (aero.rear_target_height - aero.front_target_height - built) / self.config.chassis.wheelbase
    }

    /// `refreshStaticGeometry`.
    pub fn refresh_static_geometry(&mut self) {
        self.compute_static_geometry();
    }

    /// `computeStaticGeometry`: each corner's static hub distance and spring
    /// preload, and each axle's heave free travel.
    pub fn compute_static_geometry(&mut self) {
        if self.model == PhysicsModel::V4 {
            self.refresh_v4_mass();
        }
        // V4: the wishbones are rebuilt from the hardpoints on the next sub-step
        self.v4_susp.params = None;
        let sin_t = self.static_pitch_sin();
        let cos_t = (1.0 - sin_t * sin_t).sqrt();
        let cg_y = self.config.chassis.cg_height + self.ride_height_offset_m;
        for i in 0..4 {
            let is_front = self.wheels[i].is_front;
            let ai = if is_front { 0 } else { 1 };
            let r0 = self.tyre_radius_of(&self.wheels[i]);
            let fz = self.static_corner_load(is_front);
            let rate = self.tyre_vertical_rate(&self.wheels[i]);
            let w = &mut self.wheels[i];
            let hp_y = cg_y + w.hardpoint.y * cos_t - w.hardpoint.z * sin_t;
            let hub_y = r0 - fz / rate;
            w.static_hub_dist = (hp_y - hub_y) / cos_t;
            let axle = &mut self.axles[ai];
            let load = fz - axle.unsprung_mass * G;
            let springs = &axle.spec.springs;
            let heave = &axle.spec.heave;
            let preloaded = axle.heave_active && heave.rate > 0.0 && heave.gap <= 0.0;
            let mut lo = 0.0;
            let mut hi = spring_deflection_for(load, springs);
            let mut k = 0;
            while preloaded && k < 50 {
                let mid = 0.5 * (lo + hi);
                if spring_force(mid, springs) + 0.5 * heave.rate * mid > load {
                    hi = mid;
                } else {
                    lo = mid;
                }
                k += 1;
            }
            w.spring_preload = hi;
            axle.heave_free_m = if preloaded { -hi } else { heave.gap };
        }
    }

    /// `tyreVerticalRate`: the tyre's vertical rate at its pressure and carcass temperature (N/m).
    #[must_use]
    pub fn tyre_vertical_rate(&self, w: &WheelState) -> f64 {
        let t = self.tyre(if w.is_front { 0 } else { 1 });
        let geo = if w.is_front { &t.data.front } else { &t.data.rear };
        let thermal = tyre_carcass_stiffness_factor(&t.data.thermal_data, w.core_temp_c);
        t.pressure_spring.evaluate(w.pressure_psi) * geo.vertical_rate_scale * thermal
    }

    /// `setFrontCasterDeltaDeg`: the front's caster moved by `delta_deg`, its
    /// upper ball joints moved fore or aft to suit.
    pub fn set_front_caster_delta_deg(&mut self, delta_deg: f64) {
        self.v4_susp.params = None;
        if !delta_deg.is_finite() || delta_deg.abs() < 1e-6 {
            self.front_susp_hardpoints = self.front_susp_hardpoints_base.clone();
            return;
        }
        let b = &self.front_susp_hardpoints_base;
        let dy = js::max(0.05, b.tyre_top[1] - b.tyre_bottom[1]);
        let kz0 = b.tyre_top[2] - b.tyre_bottom[2];
        let caster0 = det64::atan2(-kz0, dy);
        let caster1 = clamp(caster0 + delta_deg * DEG2RAD, -10.0 * DEG2RAD, 30.0 * DEG2RAD);
        let dz = -dy * det64::tan(caster1) - kz0;
        let raw = [
            [b.car_top_front[0], b.car_top_front[1], b.car_top_front[2] + dz],
            [b.car_top_rear[0], b.car_top_rear[1], b.car_top_rear[2] + dz],
            b.car_bottom_front,
            b.car_bottom_rear,
            [b.tyre_top[0], b.tyre_top[1], b.tyre_top[2] + dz],
            b.tyre_bottom,
            b.car_steer,
            b.tyre_steer,
        ];
        self.front_susp_hardpoints = build_double_wishbone_hardpoints(Some(&raw), true, Some(b.actuation), &self.front_kin_options);
    }

    /// `setTrackWidthDeltaM`: the track widths moved from the car's own (the
    /// car's config copy takes them, as the TS's does).
    pub fn set_track_width_delta_m(&mut self, front_delta_m: f64, rear_delta_m: f64) {
        let tf = js::max(0.4, self.base_track_width_front_m + if front_delta_m.is_finite() { front_delta_m } else { 0.0 });
        let tr = js::max(0.4, self.base_track_width_rear_m + if rear_delta_m.is_finite() { rear_delta_m } else { 0.0 });
        self.config.chassis.track_width_front = tf;
        self.config.chassis.track_width_rear = tr;
        self.wheels[0].hardpoint.x = tf * 0.5;
        self.wheels[1].hardpoint.x = -tf * 0.5;
        self.wheels[2].hardpoint.x = tr * 0.5;
        self.wheels[3].hardpoint.x = -tr * 0.5;
    }

    /// V4: the car's class has its own dirty air (`None`: the default wake's). V3 ignores it.
    pub fn set_v4_dirty_air(&mut self, dirty_air: Option<crate::v4::wake_v4::DirtyAirV4>) {
        self.v4_dirty_air = dirty_air.filter(|d| d.loss_10m >= 0.0 && d.loss_10m <= 1.0 && d.decay_m > 0.0 && d.decay_m.is_finite());
    }

    /// V4: the car carries no heave inerter, whatever the setup asks: its rules ban them. V3 has none.
    pub fn ban_v4_inerters(&mut self) {
        self.v4_inerters_banned = true;
    }

    /// V4: the heave inerters' and corner damper knees' setup, front and rear (%); V3 ignores it.
    pub fn set_v4_suspension_setup(&mut self, heave_inerter_pct: [f64; 2], damper_knee_pct: [f64; 2]) {
        let f = |x: f64, lo: f64, hi: f64| clamp(if x.is_finite() { x } else { 0.0 }, lo, hi);
        self.v4_susp.setup = V4SuspensionSetup {
            heave_inerter_pct: heave_inerter_pct.map(|x| f(x, -100.0, 100.0)),
            damper_knee_pct: damper_knee_pct.map(|x| f(x, -50.0, 100.0)),
        };
    }

    /// V4: `compound` cures by `cure` (`None`: the default law), on the tyres fitted now and later; V3 has no curing.
    pub fn set_v4_cure(&mut self, compound: PhysicsTyreCompound, cure: Option<crate::v4::thermal_v4::CureParams>) {
        self.v4_cure_by_compound.retain(|(c, _)| *c != compound);
        if let Some(cure) = cure {
            self.v4_cure_by_compound.push((compound, cure));
        }
        let law = cure.unwrap_or_default();
        for (_, pair) in self.tyre_by_compound.iter_mut().filter(|(c, _)| *c == compound) {
            pair[0].v4_cure = law;
            pair[1].v4_cure = law;
        }
    }

    /// V4: the tyres' own masses (kg, each front and each rear; `None`: sized from the tyre), set before the car is
    /// placed; V3 has no belt.
    pub fn set_v4_tyre_mass_kg(&mut self, mass_kg: Option<[f64; 2]>) {
        self.v4_tyre_mass_kg = mass_kg;
    }

    /// V4: how the tyres are built (a radial slick unless set), set before the car is placed; V3 has no belt.
    pub fn set_v4_tyre_construction(&mut self, construction: crate::v4::belt::TyreConstruction) {
        self.v4_tyre_construction = construction;
    }

    /// V4: how far above where its hardpoints are drawn each axle's wheels stand at static ride (m, front and rear;
    /// below it for a minus), for a car whose data draws them elsewhere: its linkage starts from there, with the camber,
    /// the toe and all else it has there. `static_camber` and the static toe stay the drawn position's. V3 ignores it.
    pub fn set_v4_ride_offset_m(&mut self, offset_m: [f64; 2]) {
        self.v4_ride_offset_m = offset_m;
        self.v4_susp.params = None;
    }

    /// V4: camber each axle's wheels have on top of the suspension's own (°, + top out, front and rear), for a car whose
    /// alignment at rest a document gives in place of its data's. The garage's camber and its changes stay under it. V3
    /// ignores it.
    pub fn set_v4_camber_trim_deg(&mut self, trim_deg: [f64; 2]) {
        self.v4_camber_trim_deg = trim_deg;
    }

    /// V4: the rear wheels sit on a solid axle, whose springs and dampers stand `spring_base` of the way from the car's
    /// centreline to its wheels (`None`: each on its own). The config's rear arms stand in for its links: they meet on the
    /// centreline at the height the axle is located at across the car. The wheels then stay square to the axle, it takes its
    /// lateral force to the body in one place, and its springs, dampers and stops hold it by their own spread as it tilts. V3
    /// ignores it.
    pub fn set_v4_solid_rear_axle(&mut self, spring_base: Option<f64>) {
        self.v4_solid_rear_axle = spring_base.map(|s| clamp(if s.is_finite() { s } else { 1.0 }, 0.0, 1.0));
        self.rear_kin_key = [f64::NAN; 4];
    }

    /// V4: where the ends of the underside meet the road while the car is upright (`None`: the plank alone). V3 ignores it.
    pub fn set_v4_underside(&mut self, underside: Option<V4Underside>) {
        self.v4_underside = underside;
    }

    /// V4: the differential's ramp angles turned from the car's (°, power and coast; each −20..20); V3 ignores them.
    pub fn set_v4_driveline_setup(&mut self, diff_ramp_power_deg: f64, diff_ramp_coast_deg: f64) {
        let f = |x: f64| clamp(if x.is_finite() { x } else { 0.0 }, -20.0, 20.0);
        self.v4_drive.ramp_delta_deg = [f(diff_ramp_power_deg), f(diff_ramp_coast_deg)];
    }

    /// V4: what share of the config's ramps and of its preload the differential locks with. The solve's coefficients are
    /// each side's own, so while it slips its two half-shafts differ by 2 · (preload + k · T): data that gives that
    /// difference itself is half of it on both. V3 ignores it.
    pub fn set_v4_diff_share(&mut self, ramps: f64, preload: f64) {
        let f = |x: f64| clamp(if x.is_finite() { x } else { 1.0 }, 0.0, 1.0);
        self.v4_diff_share = [f(ramps), f(preload)];
    }

    /// V4: the wings' setup clicks (front, rear; each −25..25), the aero map resampled when they change; V3 ignores
    /// them.
    pub fn set_v4_wing_clicks(&mut self, front_clicks: f64, rear_clicks: f64) {
        let f = |x: f64| clamp(if x.is_finite() { x } else { 0.0 }, -25.0, 25.0);
        self.v4_aero.clicks = [f(front_clicks), f(rear_clicks)];
        self.retrim_v4_wings();
    }

    /// V4: the car's own wing click size (°, front and rear; the garage's `WING_CLICK_DEG`, each 0..5), in place of
    /// the default 0.5° / 1.0°; V3 ignores it.
    pub fn set_v4_wing_click_deg(&mut self, click_deg: [f64; 2]) {
        let f = |x: f64| clamp(if x.is_finite() { x } else { 0.0 }, 0.0, 5.0);
        self.v4_aero.click_deg = Some([f(click_deg[0]), f(click_deg[1])]);
        self.retrim_v4_wings();
    }

    /// V4: the aero package's wing angles (°, front and rear, each −90..90: the profile's `aeroPackagesDeg` of the
    /// preset on); V3 ignores them.
    pub fn set_v4_aero_package_deg(&mut self, package_deg: [f64; 2]) {
        let f = |x: f64| clamp(if x.is_finite() { x } else { 0.0 }, -90.0, 90.0);
        self.v4_aero.package_deg = [f(package_deg[0]), f(package_deg[1])];
        self.retrim_v4_wings();
    }

    fn retrim_v4_wings(&mut self) {
        let trim = self.v4_aero.trim_deg();
        if let Some(m) = self.v4_aero.map.as_mut()
            && m.retrims(trim)
        {
            alloc::sync::Arc::make_mut(m).set_trim_deg(trim);
        }
    }

    /// V4: the wake the world finds this car in; its drag and downforce multipliers reach the aero through
    /// [`Self::set_aero_wake_state`], its cooling share the brakes and the radiator.
    pub fn set_v4_wake(&mut self, wake: WakeSampleV4) {
        self.v4_wake = wake;
    }

    /// V4: share of the floors' downforce lost to stall (0..1).
    #[must_use]
    pub const fn floor_stall_fraction(&self) -> f64 {
        self.v4_aero.floor_stall_fraction
    }

    /// V4: the diffuser's vertical speed (m/s, + rising).
    #[must_use]
    pub const fn diffuser_vel_ms(&self) -> f64 {
        self.v4_aero.diffuser_vel_ms
    }

    /// V4: the chassis's torsional flex, front structure against rear (rad).
    #[must_use]
    pub const fn theta_flex_rad(&self) -> f64 {
        self.chassis_twist_rad
    }

    /// V4: the chassis's torsional flex rate (rad/s).
    #[must_use]
    pub const fn theta_flex_vel_rads(&self) -> f64 {
        self.chassis_twist_vel_rad_s
    }

    /// `setChassisTorsionScale`.
    pub fn set_chassis_torsion_scale(&mut self, scale: f64) {
        if self.base_torsion_k <= 0.0 {
            return;
        }
        let s = clamp(if scale.is_finite() { scale } else { 1.0 }, 0.25, 2.5);
        self.torsion_k = self.base_torsion_k * s;
        self.torsion_c = self.base_torsion_c * s.sqrt();
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Outside conditions

    /// `setAeroWakeState`: `tow_drag_mult` defaults to the wake's drag multiplier (1 without one).
    pub fn set_aero_wake_state(&mut self, wake: Option<AeroWakeState>, tow_drag_mult: Option<f64>, damage_drag_mult: f64) {
        let tow = tow_drag_mult.unwrap_or_else(|| wake.map_or(1.0, |w| w.drag_multiplier));
        self.aero_wake = wake.unwrap_or(DEFAULT_AERO_WAKE);
        self.wake_tow_drag_mult = if tow.is_finite() { tow } else { 1.0 };
        self.damage_drag_mult = if damage_drag_mult.is_finite() { damage_drag_mult } else { 1.0 };
    }

    /// `towDragMultiplier`.
    #[must_use]
    pub fn tow_drag_multiplier(&self) -> f64 {
        let tow = self.wake_tow_drag_mult;
        if tow == 1.0 { 1.0 } else { 1.0 - self.config.aero.tow_drag_mult.unwrap_or(1.0) * (1.0 - tow) }
    }

    /// `towBrakeLossMs2`.
    #[must_use]
    pub fn tow_brake_loss_ms2(&self) -> f64 {
        let m = self.tow_drag_multiplier();
        if m < 1.0 && m > 0.05 { (self.aero_drag_n * (1.0 - m)) / m / self.total_mass_kg } else { 0.0 }
    }

    /// `setTrackEvolutionSample`. The Rust sample always carries per-wheel
    /// arrays (`[FR, FL, RR, RL]`); a non-finite entry falls back to the scalar.
    pub fn set_track_evolution_sample(&mut self, sample: Option<&TrackEvolutionSample>) {
        let s = sample.copied().unwrap_or_default();
        self.track_evolution = s;
        let scalar_grip = if s.grip_multiplier.is_finite() { s.grip_multiplier } else { 1.0 };
        let scalar_marble = if s.marble_level.is_finite() { s.marble_level } else { 0.0 };
        let (wg, wm) = (s.wheel_grip_multiplier, s.wheel_marble_level);
        for (i, j) in [(0, 1), (1, 0), (2, 3), (3, 2)] {
            self.wheel_evo_grip[i] = if wg[j].is_finite() { wg[j] } else { scalar_grip };
            self.wheel_marble_level[i] = if wm[j].is_finite() { wm[j] } else { scalar_marble };
        }
        let t = s.track_temp_c;
        self.track_temp_c = if t.is_finite() { t } else { self.base_track_temp_c };
    }

    /// `wheelWaterDepthMm`.
    #[must_use]
    pub fn wheel_water_depth_mm(&self, i: usize) -> f64 {
        let w = &self.wheel_water_mm;
        if w[0] > 0.0 || w[1] > 0.0 || w[2] > 0.0 || w[3] > 0.0 { w[i] } else { self.water_mm }
    }

    /// `wheelWetness`.
    #[must_use]
    pub fn wheel_wetness(&self, i: usize) -> f64 {
        let w = &self.wheel_water_mm;
        if w[0] > 0.0 || w[1] > 0.0 || w[2] > 0.0 || w[3] > 0.0 {
            return if w[i] > 0.0 { wetness_from_water(w[i]) } else { 0.0 };
        }
        if self.water_mm > 0.0 { wetness_from_water(self.water_mm) } else { self.wetness }
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Force feedback and kerbs

    /// `takeFfbAverage`.
    pub fn take_ffb_average(&mut self) -> f64 {
        let mean = if self.ffb_samples > 0 { self.ffb_sum / f64::from(self.ffb_samples) } else { self.telemetry.ffb_torque_norm };
        self.ffb_sum = 0.0;
        self.ffb_samples = 0;
        mean
    }

    /// `readKerbHits`: each corner's kerb hit level, and each side's hit rate (Hz).
    pub fn read_kerb_hits(&self, hits: &mut [f64; 4], hz: &mut [f64; 2]) {
        *hz = [0.0; 2];
        for (i, w) in self.wheels.iter().enumerate() {
            hits[i] = kerb_hit_level(&w.kerb_hit, self.static_corner_load(w.is_front));
            let side = if w.is_left { 0 } else { 1 };
            hz[side] = js::max(hz[side], w.kerb_hit.hit_rate_hz);
        }
    }

    /// `takeFfbSubframeSamples`: the sub-step samples since the last take into
    /// `out`, their count returned; none: the last torque, negated.
    pub fn take_ffb_subframe_samples(&mut self, out: &mut [f64; FFB_SUBFRAME_MAX]) -> usize {
        if self.ffb_subframe_len == 0 {
            out[0] = -self.telemetry.ffb_torque_norm;
            return 1;
        }
        let n = self.ffb_subframe_len;
        out[..n].copy_from_slice(&self.ffb_subframe_samples[..n]);
        self.ffb_subframe_len = 0;
        n
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Modes and energy

    /// `setPerformanceMode`.
    pub fn set_performance_mode(&mut self, mode: PerformanceModeName) {
        if mode == self.performance_mode {
            return;
        }
        self.performance_mode = mode;
        self.emit(VehicleEvent::ChangedPerformanceMode { mode });
    }

    /// `electricDriveModes`: the modes' names.
    pub fn electric_drive_modes(&self) -> impl Iterator<Item = &String> {
        self.config.electric_drive.iter().flat_map(|ed| ed.modes.iter().map(|m| &m.name))
    }

    /// `setElectricDriveMode`.
    pub fn set_electric_drive_mode(&mut self, index: f64) {
        let Some(ed) = &self.config.electric_drive else { return };
        if !index.is_finite() {
            return;
        }
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let i = clamp(js::round(index), 0.0, ed.modes.len() as f64 - 1.0) as usize;
        if i == self.electric_drive_mode {
            return;
        }
        self.electric_drive_mode = i;
        self.crank_delivery_filter = [0.0; 16];
        self.axle_delivery_filter = [0.0; 16];
    }

    /// `resetLapEnergy`.
    pub fn reset_lap_energy(&mut self, at_line: bool) {
        if self.ers2026.is_some() && at_line && self.lap_from_line {
            self.last_lap_brake_harvest_j = self.lap_brake_harvest_j;
            self.last_lap_brake_known = true;
        }
        self.lap_from_line = at_line;
        self.lap_deploy_j = 0.0;
        self.lap_harvest_j = 0.0;
        self.lap_mgu_h_harvest_j = 0.0;
        self.lap_direct_deploy_j = 0.0;
        self.lap_brake_harvest_j = [0.0; ERS_LAP_BINS];
    }

    /// The car enters the pit lane: its lap ends there, and the next begins (C5.2.2).
    pub fn end_lap_at_pit_entry(&mut self) {
        self.reset_lap_energy(false);
    }

    /// `armStandingStart`.
    pub fn arm_standing_start(&mut self) {
        if let Some(e) = self.ers2026.as_mut() {
            e.arm_standing_start();
        }
    }

    /// `ersClipping`.
    #[must_use]
    pub fn ers_clipping(&self) -> bool {
        self.ers2026.as_ref().is_some_and(Ers2026Control::clipping)
    }

    /// `ersCanBoost`.
    #[must_use]
    pub fn ers_can_boost(&self) -> bool {
        let Some(e) = &self.ers2026 else { return self.ers_energy_j > 0.0 };
        if e.is_standing_start() || self.ers_energy_j <= CUT_ENERGY_MARGIN_J {
            return false;
        }
        if self.ers_low_grip {
            return self.config.performance_modes.get(self.performance_mode).deploy_fraction > 0.0;
        }
        true
    }

    /// `brakeBias` (get): the front share at the mode's and driver's EBB steps.
    #[must_use]
    pub fn brake_bias(&self) -> f64 {
        let br = &self.config.brakes;
        let steps = self.config.performance_modes.get(self.performance_mode).ebb_offset + self.ebb_user;
        clamp(br.front_bias + br.ebb_step * steps, js::min(0.3, br.front_bias), js::max(0.88, br.front_bias))
    }

    /// `brakeBias` (set): the driver's EBB steps that give `val`.
    pub fn set_brake_bias(&mut self, val: f64) {
        let br = &self.config.brakes;
        let want = clamp(val, js::min(0.3, br.front_bias), js::max(0.88, br.front_bias));
        self.ebb_user = (want - br.front_bias) / br.ebb_step - self.config.performance_modes.get(self.performance_mode).ebb_offset;
    }

    /// `rpm`.
    #[must_use]
    pub fn rpm(&self) -> f64 {
        self.engine_omega * RADS2RPM
    }

    /// `speedMs`.
    #[must_use]
    pub fn speed_ms(&self) -> f64 {
        self.velocity.length()
    }

    /// Car-to-car contact as world deltas (`F12026CarSim.applyRigidBodyCollision`): the push in (X, Z) (m), the
    /// velocity change in (X, Z) (m/s) and the yaw-rate change about +Y (rad/s, + counter-clockwise from above).
    /// Ignored unless all five are finite.
    pub fn apply_rigid_body_collision(&mut self, pos_delta_x: f64, pos_delta_z: f64, vel_delta_x: f64, vel_delta_z: f64, yaw_rate_delta_rad_s: f64) {
        if ![pos_delta_x, pos_delta_z, vel_delta_x, vel_delta_z, yaw_rate_delta_rad_s].iter().all(|v| v.is_finite()) {
            return;
        }
        self.position.x += pos_delta_x;
        self.position.z += pos_delta_z;
        self.velocity.x += vel_delta_x;
        self.velocity.z += vel_delta_z;
        self.angular_velocity.y += yaw_rate_delta_rad_s;
    }

    /// `unsteppedS`.
    #[must_use]
    pub fn unstepped_s(&self) -> f64 {
        self.time_accumulator
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Dynamic state and sanity

    /// `clearDynamicState`.
    pub fn clear_dynamic_state(&mut self) {
        // The V4 tyre's belts, slip lags and probe at rest, and the V4 hubs' coupling to the body
        self.v4 = V4TyreState::default();
        self.v4_susp.dynamics = V4SuspensionDynamics::default();
        self.v4_aero.clear_dynamic();
        self.v4_drive.state = DrivelineV4State::default();
        self.v4_drive.engine_spin = crate::v4::brake_by_wire_v4::EngineSpin::default();
        for w in &mut self.wheels {
            w.compression = 0.0;
            w.compression_vel = 0.0;
            w.suspension_force = 0.0;
            w.deflection = 0.0;
            w.loaded_radius = 0.0;
            w.rolling_radius = 0.0;
            w.fz = 0.0;
            w.fx = 0.0;
            w.fy = 0.0;
            w.mz = 0.0;
            w.mz_rack = 0.0;
            w.mz_twist = 0.0;
            w.mz_twist_rack = 0.0;
            w.gyro_steer_nm = 0.0;
            w.twist_rad = 0.0;
            w.twist_steer_rad = f64::NAN;
            w.patch_half_length_m = 0.0;
            w.mx = 0.0;
            w.vx = 0.0;
            w.vy = 0.0;
            w.slip_vel_x = 0.0;
            w.slip_angle_rad = 0.0;
            w.cornering_stiffness = 0.0;
            w.combined_slip = 0.0;
            w.slip_of_peak = 0.0;
            w.circle_fraction = 0.0;
            w.camber_left_rad = 0.0;
            w.steer_rad = 0.0;
            w.toe_rad = 0.0;
            w.mu_x = 0.0;
            w.mu_y = 0.0;
            w.brake_pressure = 0.0;
            w.brake_friction_torque_nm = 0.0;
            w.brake_torque_nm = 0.0;
            w.drive_torque_nm = 0.0;
            if !w.rotation_rad.is_finite() {
                w.rotation_rad = 0.0;
            }
            if !w.band_load_shares.iter().all(|x| x.is_finite()) {
                w.band_load_shares = [1.0 / 3.0; 3];
            }
            // Its filtered loads weigh the steering: one that is not a number would stay so for good
            if !(w.kerb_hit.load_fast_n + w.kerb_hit.load_mean_n + w.kerb_hit.hit_pow_n2 + w.kerb_hit.hit_rate_hz).is_finite() {
                w.kerb_hit = create_kerb_hit_state();
            }
        }
        self.clutch_engagement = 1.0;
        self.clutch_slip_norm = 0.0;
        self.stall.reset();
        self.ice_plate = 0.0;
        self.ice_arb_plate = 0.0;
        self.lsd_lock_torque = 0.0;
        self.centre_coupling_torque_nm = 0.0;
        self.coupled_lock_torque_nm = 0.0;
        self.e_axle_torque_nm = 0.0;
        self.e_axle_charge = 1.0;
        self.shaft_twist_mean_rad = 0.0;
        self.shaft_twist_half_diff_rad = 0.0;
        self.chassis_twist_rad = 0.0;
        self.chassis_twist_vel_rad_s = 0.0;
        self.step_ice_power_sum_w = 0.0;
        self.step_shaft_power_sum_w = 0.0;
        self.step_power_samples = 0;
        if !self.coolant_temp_c.is_finite() {
            self.coolant_temp_c = 90.0;
        }
        self.hub_prev_ang_vel_set = false;
        self.roll_torque_front = 0.0;
        self.roll_torque_rear = 0.0;
        self.mguk_torque = 0.0;
        self.power_cap_omega_step = 0.0;
        self.last_ice_drive_nm = 0.0;
        self.last_motor_drive_nm = 0.0;
        self.aero_front_n = 0.0;
        self.aero_down_n = 0.0;
        self.aero_drag_n = 0.0;
        self.ride_front = 0.0;
        self.ride_rear = 0.0;
        self.body_specific_force = Vec3::ZERO;
        self.turbo_boost = 0.0;
        self.extra_turbo_boosts.fill(0.0);
        self.ffb_sum = 0.0;
        self.ffb_samples = 0;
        self.ffb_subframe_samples = [0.0; FFB_SUBFRAME_MAX];
        self.telemetry.ffb_torque_norm = 0.0;
        if !self.ers_energy_j.is_finite() {
            self.ers_energy_j = self.config.ers.ers_max_charge;
        }
        if !self.fuel_kg.is_finite() {
            // What the car still weighs over its dry mass is its fuel
            self.set_fuel_mass(self.total_mass_kg - self.config.chassis.total_mass_kg);
        }
    }

    /// `tyreStateSane`: every tyre and brake temperature, wear and pressure in range.
    #[must_use]
    pub fn tyre_state_sane(&self) -> bool {
        let tyre_c = |c: f64| c > -100.0 && c < 1500.0;
        let disc_c = |c: f64| c > -100.0 && c < 2500.0;
        self.wheels.iter().all(|w| {
            tyre_c(w.surface_temp_c)
                && tyre_c(w.flash_temp_c)
                && tyre_c(w.core_temp_c)
                && w.band_temps_c.iter().all(|&c| tyre_c(c))
                && w.band_flash_c.iter().all(|&c| tyre_c(c))
                && w.band_carcass_temps_c.iter().all(|&c| tyre_c(c))
                && w.band_core_temps_c.iter().all(|&c| tyre_c(c))
                && w.circumferential_temps_c.iter().all(|&c| tyre_c(f64::from(c)))
                && w.circumferential_wear.iter().all(|c| c.is_finite())
                && w.wear.is_finite()
                && w.band_wear.iter().all(|x| x.is_finite())
                && w.band_heat_history_ks.iter().all(|x| x.is_finite())
                && w.flat_spot_severity.is_finite()
                && w.grain_level.is_finite()
                && w.blister_level.is_finite()
                && w.dirty_level.is_finite()
                && w.pressure_psi > 0.0
                && w.pressure_psi < 200.0
                && tyre_c(w.rim_temp_c)
                && tyre_c(w.gas_temp_c)
                && w.brake_disc.disc_thickness_mm.is_finite()
                && disc_c(w.brake_disc.surface_temp_c)
                && disc_c(w.brake_disc.core_temp_c)
                && w.brake_disc.mu_factor.is_finite()
        })
    }

    /// `stateIsSane`: the body and wheels, the fuel and the battery's energy finite, the car not flung.
    #[must_use]
    pub fn state_is_sane(&self) -> bool {
        let (p, v, w, q) = (self.position, self.velocity, self.angular_velocity, self.quaternion);
        let sum = p.x + p.y + p.z + v.x + v.y + v.z + w.x + w.y + w.z + q.x + q.y + q.z + q.w + self.engine_omega + self.chassis_twist_rad;
        if !(sum + self.fuel_kg + self.ers_energy_j).is_finite() {
            return false;
        }
        if v.length_sq() > BLOWN_UP_SPEED_MS * BLOWN_UP_SPEED_MS || w.length_sq() > BLOWN_UP_SPIN_RADS * BLOWN_UP_SPIN_RADS {
            return false;
        }
        self.wheels.iter().all(|wh| {
            (wh.omega
                + wh.hub_y
                + wh.hub_vy
                + wh.slip_ratio
                + wh.tan_slip_angle
                + wh.compliance_rad
                + wh.camber_compliance_rad
                + wh.rear_toe_compliance_rad
                + wh.twist_rad)
                .is_finite()
        })
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Body frame, forces, impulses

    /// `updateBasis`: the body axes from the orientation.
    pub fn update_basis(&mut self) {
        [self.ex, self.ey, self.ez] = self.quaternion.basis();
    }

    /// `addForceAt`: a force at a world point, into the step's force and torque.
    pub fn add_force_at(&mut self, f: Vec3, point: Vec3) {
        self.force.add(f);
        let mut r = Vec3::ZERO;
        r.sub_vectors(point, self.position);
        let mut t = Vec3::ZERO;
        t.cross_vectors(r, f);
        self.torque.add(t);
    }

    /// `addDragAtCentre`: drag `air · −per_ms` at the drag centre
    /// (`centre_y`: the config's `dragCentreY`, 0 without one, by default).
    pub fn add_drag_at_centre(&mut self, air: Vec3, per_ms: f64, centre_y: Option<f64>) {
        let centre_y = centre_y.unwrap_or_else(|| self.config.aero.drag_centre_y.unwrap_or(0.0));
        let mut f = air;
        f.multiply_scalar(-per_ms);
        let mut p = Vec3::new(0.0, centre_y, 0.0).rotated(self.quaternion);
        p.add(self.position);
        self.add_force_at(f, p);
    }

    /// `wheelGyroSteerNm`: the spinning wheel's gyroscopic moment about its steering axis.
    #[must_use]
    pub fn wheel_gyro_steer_nm(&self, w: &WheelState, fw: Vec3) -> f64 {
        let axle = &self.axles[if w.is_front { 0 } else { 1 }];
        let camber_rate = (if w.is_left { 1.0 } else { -1.0 }) * axle.spec.camber_gain_kinematic * DEG2RAD * w.compression_vel;
        let p = self.angular_velocity.dot(fw) - camber_rate;
        -axle.wheel_inertia * w.omega * p
    }

    /// `axleTwistRad`: the axle's share of the chassis twist.
    #[must_use]
    pub fn axle_twist_rad(&self, front: bool) -> f64 {
        (if front { 1.0 - self.torsion_front_share } else { -self.torsion_front_share }) * self.chassis_twist_rad
    }

    /// `addHubInertiaMoments`: the hubs' masses carried at their own places
    /// rather than at the centre of mass.
    pub fn add_hub_inertia_moments(&mut self, h: f64, twisting: bool) {
        let cg_y = self.config.chassis.cg_height + self.ride_height_offset_m;
        let bsf = self.body_specific_force;
        let mut hub_acc = bsf;
        hub_acc.add_scaled_vector(self.ey, -bsf.dot(self.ey));
        let mut hub_s = Vec3::ZERO;
        let mut r = Vec3::ZERO;
        let mut tmp = Vec3::ZERO;
        for i in 0..4 {
            let w = &self.wheels[i];
            let ai = if w.is_front { 0 } else { 1 };
            let radius = self.tyre_radius_of(w);
            let m = self.axles[ai].unsprung_mass;
            r.set(w.hardpoint.x, radius - cg_y, w.hardpoint.z).apply_quaternion(self.quaternion);
            hub_s.add_scaled_vector(r, m);
            tmp.cross_vectors(hub_acc, r).multiply_scalar(m);
            self.torque.add(tmp);
            if !twisting {
                continue;
            }
            if w.is_front {
                self.roll_torque_front += tmp.dot(self.ez);
            } else {
                self.roll_torque_rear += tmp.dot(self.ez);
            }
        }
        let w = self.angular_velocity;
        if self.hub_prev_ang_vel_set {
            let mut alpha = Vec3::ZERO;
            alpha.sub_vectors(w, self.hub_prev_ang_vel).divide_scalar(h);
            self.force.sub(*tmp.cross_vectors(alpha, hub_s));
        }
        r.cross_vectors(w, hub_s);
        self.force.sub(*tmp.cross_vectors(w, r));
        self.hub_prev_ang_vel = w;
        self.hub_prev_ang_vel_set = true;
    }

    /// V4: what moving the car's masses, each where it is, asks for about the point the car turns on ([`MassV4`]): with
    /// `S` a set of parts' first moment and `a` that point's acceleration less gravity, a moment `S × a`, and with the
    /// car's own turning a force `α × S + ω × (ω × S)`, both taken from the last sub-step's motion. The hubs move with
    /// the body along and across the road only, so up the car's own axis just the sprung parts count. At rest what is
    /// left is the sprung mass's and the fuel's weight at their own places.
    pub fn add_mass_moments_v4(&mut self, h: f64, twisting: bool) {
        let in_world = |s: [f64; 2], q: Quat| Vec3::new(0.0, s[0], s[1]).rotated(q);
        let q = self.quaternion;
        let ey = self.ey;
        let sprung = in_world(self.v4_mass.sprung, q);
        let hubs = self.v4_mass.hubs.map(|s| in_world(s, q));
        let mut all = sprung;
        all.add(hubs[0]).add(hubs[1]);
        // Along and across the car, then up it. A car held for its settle stands, whatever its tyres pull
        let mut along = self.body_specific_force;
        if self.pinned_for_settle {
            (along.x, along.z) = (0.0, 0.0);
        }
        let up_n = along.dot(ey);
        along.add_scaled_vector(ey, -up_n);
        let mut up = ey;
        up.multiply_scalar(up_n);
        let mut t = Vec3::ZERO;
        t.cross_vectors(along, all);
        self.torque.add(t);
        t.cross_vectors(up, sprung);
        self.torque.add(t);
        if twisting {
            // Each axle's hubs pull on their own end of the chassis
            self.roll_torque_front += t.cross_vectors(along, hubs[0]).dot(self.ez);
            self.roll_torque_rear += t.cross_vectors(along, hubs[1]).dot(self.ez);
        }
        let w = self.angular_velocity;
        if self.hub_prev_ang_vel_set {
            let mut alpha = Vec3::ZERO;
            alpha.sub_vectors(w, self.hub_prev_ang_vel).divide_scalar(h);
            let drag = |s: Vec3| {
                let (mut f, mut spin, mut r) = (Vec3::ZERO, Vec3::ZERO, Vec3::ZERO);
                f.cross_vectors(alpha, s);
                r.cross_vectors(w, s);
                f.add(*spin.cross_vectors(w, r));
                f
            };
            let (flat, lift) = (drag(all), drag(sprung));
            self.force.sub(flat);
            self.force.add_scaled_vector(ey, flat.dot(ey) - lift.dot(ey));
        }
        self.hub_prev_ang_vel = w;
        self.hub_prev_ang_vel_set = true;
    }

    /// `rollMomentOf`: a force's moment about the body's long axis through the centre of mass.
    #[must_use]
    pub fn roll_moment_of(&self, f: Vec3, point: Vec3) -> f64 {
        let rx = point.x - self.position.x;
        let ry = point.y - self.position.y;
        let rz = point.z - self.position.z;
        let ez = self.ez;
        ez.x * (ry * f.z - rz * f.y) + ez.y * (rz * f.x - rx * f.z) + ez.z * (rx * f.y - ry * f.x)
    }

    /// `stepChassisTwist`: the chassis twist mode, implicit, over `h`.
    pub fn step_chassis_twist(&mut self, h: f64) {
        let af = self.torsion_front_share;
        let ar = 1.0 - af;
        let tau = ar * self.roll_torque_front - af * self.roll_torque_rear;
        self.roll_torque_front = 0.0;
        self.roll_torque_rear = 0.0;
        let inv_i = 1.0 / js::max(1e-6, af * ar * self.inertia_body.z);
        let k = self.torsion_k;
        let c = self.torsion_c;
        self.chassis_twist_vel_rad_s =
            (self.chassis_twist_vel_rad_s + h * inv_i * (tau - k * self.chassis_twist_rad)) / (1.0 + h * c * inv_i + h * h * k * inv_i);
        let next = self.chassis_twist_rad + h * self.chassis_twist_vel_rad_s;
        if next.abs() > self.torsion_max_rad {
            self.chassis_twist_rad = js::sign(next) * self.torsion_max_rad;
            self.chassis_twist_vel_rad_s = 0.0;
        } else {
            self.chassis_twist_rad = next;
        }
    }

    /// `applyInverseInertia`: I⁻¹ v in the world frame.
    #[must_use]
    pub fn apply_inverse_inertia(&self, v: Vec3) -> Vec3 {
        let qi = self.quaternion.inverted();
        let mut out = v.rotated(qi);
        out.set(out.x / self.inertia_body.x, out.y / self.inertia_body.y, out.z / self.inertia_body.z);
        out.rotated(self.quaternion)
    }

    /// `inverseMassAlong`: the effective inverse mass at offset `r` along `d`.
    #[must_use]
    pub fn inverse_mass_along(&self, r: Vec3, d: Vec3) -> f64 {
        let mut rxd = Vec3::ZERO;
        rxd.cross_vectors(r, d);
        let w2 = self.apply_inverse_inertia(rxd);
        rxd.cross_vectors(w2, r);
        1.0 / self.total_mass_kg + d.dot(rxd)
    }

    /// `applyImpulseAt`: impulse `j` at offset `r`.
    pub fn apply_impulse_at(&mut self, j: Vec3, r: Vec3) {
        self.velocity.add_scaled_vector(j, 1.0 / self.total_mass_kg);
        let mut rxd = Vec3::ZERO;
        rxd.cross_vectors(r, j);
        let w2 = self.apply_inverse_inertia(rxd);
        self.angular_velocity.add(w2);
    }
}

/// `arr[i] ?? null` for a JS index: `None` unless `i` is a whole in-range index.
fn js_index(arr: &[f64], i: f64) -> Option<f64> {
    if !(i >= 0.0 && i.fract() == 0.0) {
        return None;
    }
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let k = i as usize;
    arr.get(k).copied()
}

/// `createTelemetry`, before the brake bias is known.
fn blank_telemetry(
    compound: PhysicsTyreCompound,
    performance_mode: PerformanceModeName,
    ers_energy_j: f64,
    ers_max_charge: f64,
    ers_max_deploy: f64,
) -> VehicleTelemetry {
    VehicleTelemetry {
        speed_kmh: 0.0,
        rpm: 0.0,
        gear: 1,
        throttle: 0.0,
        brake: 0.0,
        steer: 0.0,
        clutch_engagement: 0.0,
        clutch_slip: 0.0,
        engine_stalled: false,
        electric_only: false,
        lon_g: 0.0,
        lat_g: 0.0,
        vert_g: 0.0,
        wheel_speed: [0.0; 4],
        wheel_sr: [0.0; 4],
        slip_angle: [0.0; 4],
        bumpstop_up_travel: [0.0; 4],
        tyre_load_n: [0.0; 4],
        circle_fraction: [0.0; 4],
        surface: [SurfaceKind::Road; 4],
        surface_grip: [1.0; 4],
        camber_deg: [0.0; 4],
        tyre_surface_temp_c: [0.0; 4],
        tyre_core_temp_c: [0.0; 4],
        tyre_pressure_psi: [0.0; 4],
        aero_height: 0.0,
        aero_height_front: 0.0,
        aero_height_rear: 0.0,
        aero_balance: 0.0,
        downforce_n: 0.0,
        drag_n: 0.0,
        ers_charge: 1.0,
        ers_current_charge: ers_energy_j,
        ers_max_charge,
        ers_max_deploy,
        mguk_power: 0.0,
        ers_charging: false,
        lap_deploy_j: 0.0,
        lap_harvest_j: 0.0,
        performance_mode,
        drs: 0.0,
        drs_open: false,
        drs_zone: false,
        drs_available: false,
        drs_queued: false,
        wall_contact: false,
        wall_impact_ms: 0.0,
        lsd_locking_torque: 0.0,
        brake_bias: 0.0,
        ffb_torque_norm: 0.0,
        compound,
    }
}

