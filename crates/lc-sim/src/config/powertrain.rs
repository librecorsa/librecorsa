//! Engine, turbo, ERS, performance modes, gearbox, clutch, differential, AWD,
//! e-axle, electric drive and hybrid dials. Field meanings and units are the
//! TS interfaces' (`F12026CarConfig.ts`, `ers-2026.ts`).

use alloc::string::String;
use alloc::vec::Vec;

use super::LutPoints;

config_struct! {
    /// `EngineData.torqueResponseS`: torque lag (s).
    pub struct TorqueResponse {
        pub rise: f64,
        pub fall: f64,
    }
}

config_struct! {
    /// `EngineData.outputPowerCap`.
    pub struct OutputPowerCap {
        pub curve: LutPoints,
        pub vs_speed_kmh: Option<LutPoints>,
    }
}

config_struct! {
    /// The engine (`EngineData`).
    pub struct EngineData {
        pub power_curve: LutPoints,
        pub coast_curve: LutPoints,
        pub throttle_response_curve: LutPoints,
        pub torque_response_s: Option<TorqueResponse>,
        pub wet_pedal_map: Option<bool>,
        pub turbo: Option<TurboData>,
        pub extra_turbos: Option<Vec<TurboData>>,
        pub output_power_cap: Option<OutputPowerCap>,
        #[serde(rename = "ramAirGainPerKPa")]
        pub ram_air_gain_per_kpa: Option<f64>,
        pub torque_by_gear: Option<LutPoints>,
        pub idle_rpm: f64,
        pub inertia: f64,
        pub limiter_cut_s: f64,
        pub air_density_sensitivity: Option<f64>,
    }
}

config_struct! {
    /// `TurboData.antiLag`.
    pub struct AntiLag {
        pub boost: f64,
        pub below_plate: f64,
        pub min_rpm: f64,
    }
}

config_struct! {
    /// A turbo (`TurboData`).
    pub struct TurboData {
        pub max_boost: f64,
        pub reference_rpm: f64,
        pub gamma: f64,
        pub spool_up_s: f64,
        pub spool_ref_rpm: f64,
        pub spool_down_s: f64,
        pub display_max_boost_bar: f64,
        pub throttle_in_boost_law: Option<bool>,
        pub gas_curve: Option<LutPoints>,
        pub anti_lag: Option<AntiLag>,
    }
}

config_struct! {
    /// An MGU-H (`MguHData`).
    pub struct MguHData {
        pub max_harvest_w: f64,
        pub harvest_curve: LutPoints,
        pub motor_max_w: f64,
        pub spool_up_s: f64,
        pub lift_floor_boost_fraction: f64,
    }
}

config_enum! {
    /// `ERSData.regulations`.
    pub enum ErsRegulations {
        /// The 2026 rules.
        Rules2026 = "f1-2026",
        /// The 2025 rules.
        Rules2025 = "f1-2025",
    }
}

config_enum! {
    /// `ERSData.runUp`.
    pub enum ErsRunUp {
        /// Idle.
        Idle = "idle",
        /// Fill.
        Fill = "fill",
    }
}

config_struct! {
    /// `ERSData.liftHarvestEveryGear`.
    pub struct LiftHarvestEveryGear {
        pub max_axle_torque_nm: f64,
    }
}

config_struct! {
    /// `ERSData.mguDemandFilter`.
    pub struct MguDemandFilter {
        pub max_hz: f64,
        pub below_kmh: f64,
    }
}

config_struct! {
    /// `ERSData.pitLaneElectric`.
    pub struct PitLaneElectric {
        pub cruise_kmh: f64,
        pub cruise_s: f64,
        pub max_kmh: f64,
        pub min_soc: f64,
    }
}

config_struct! {
    /// The energy recovery system (`ERSData`). `deployPerLapJ` and `harvestPerLapJ` may be +∞ (no cap).
    pub struct ErsData {
        pub torque_lut: LutPoints,
        pub coast_lut: LutPoints,
        #[serde(rename = "ERS_MAX_DEPLOY")]
        pub ers_max_deploy: f64,
        pub max_harvest_w: f64,
        #[serde(rename = "ERS_MAX_CHARGE")]
        pub ers_max_charge: f64,
        #[serde(with = "super::js_f64")]
        pub deploy_per_lap_j: f64,
        #[serde(with = "super::js_f64")]
        pub harvest_per_lap_j: f64,
        pub deploy_efficiency: f64,
        pub harvest_efficiency: f64,
        pub lift_throttle: f64,
        pub top_gear_lift_harvest_w: f64,
        pub lift_harvest_every_gear: Option<LiftHarvestEveryGear>,
        pub deploy_vs_gear: Option<LutPoints>,
        pub regulations: Option<ErsRegulations>,
        pub run_up: Option<ErsRunUp>,
        pub mgu_h: Option<MguHData>,
        pub standing_start_lockout_kmh: Option<f64>,
        pub mgu_demand_filter: Option<MguDemandFilter>,
        pub pit_lane_electric: Option<PitLaneElectric>,
    }
}

config_enum! {
    /// A performance mode (`PerformanceModeName`).
    pub enum PerformanceModeName {
        /// Push.
        Psh = "PSH",
        /// Race.
        Rac = "RAC",
        /// Balanced.
        Bal = "BAL",
        /// Lift and coast.
        Lic = "LIC",
        /// Charge.
        Chr = "CHR",
    }
}

config_struct! {
    /// A performance mode's energy management (`EnergyManagementData`, `ers-2026.ts`).
    pub struct EnergyManagementData {
        #[serde(rename = "deployAboveSPerMJ")]
        pub deploy_above_s_per_mj: LutPoints,
        #[serde(rename = "superclipBelowSPerMJ")]
        pub superclip_below_s_per_mj: LutPoints,
    }
}

config_struct! {
    /// A performance mode (`PerformanceModeData`).
    pub struct PerformanceModeData {
        #[serde(rename = "performance_mode_name")]
        pub performance_mode_name: PerformanceModeName,
        pub deploy_fraction: f64,
        pub deploy_vs_speed: LutPoints,
        pub soc_floor: f64,
        pub brake_harvest_scale: f64,
        pub lift_harvest_scale: f64,
        pub top_gear_clip_harvest_w: f64,
        pub part_throttle_harvest_w: f64,
        pub energy_management: Option<EnergyManagementData>,
        pub coast_torque_scale: f64,
        pub ebb_offset: f64,
    }
}

config_struct! {
    /// The five performance modes (`Record<PerformanceModeName, PerformanceModeData>`).
    pub struct PerformanceModes {
        #[serde(rename = "PSH")]
        pub psh: PerformanceModeData,
        #[serde(rename = "RAC")]
        pub rac: PerformanceModeData,
        #[serde(rename = "BAL")]
        pub bal: PerformanceModeData,
        #[serde(rename = "LIC")]
        pub lic: PerformanceModeData,
        #[serde(rename = "CHR")]
        pub chr: PerformanceModeData,
    }
}

impl PerformanceModes {
    /// The mode named `name`.
    #[must_use]
    pub fn get(&self, name: PerformanceModeName) -> &PerformanceModeData {
        match name {
            PerformanceModeName::Psh => &self.psh,
            PerformanceModeName::Rac => &self.rac,
            PerformanceModeName::Bal => &self.bal,
            PerformanceModeName::Lic => &self.lic,
            PerformanceModeName::Chr => &self.chr,
        }
    }
}

config_struct! {
    /// `GearBoxData.upshiftClutch`.
    pub struct UpshiftClutch {
        pub release_s: f64,
        pub home_s: f64,
    }
}

config_struct! {
    /// `GearBoxData.downshift.blip`.
    pub struct DownshiftBlip {
        pub level: f64,
        pub rise_s: f64,
    }
}

config_struct! {
    /// `GearBoxData.downshift`.
    pub struct Downshift {
        pub neutral_s: f64,
        pub clutch_release_s: f64,
        pub clutch_home_s: f64,
        pub blip: Option<DownshiftBlip>,
        pub over_rev_rpm: Option<f64>,
    }
}

config_enum! {
    /// `GearBoxData.pattern`.
    pub enum GearPattern {
        /// Sequential, a motorcycle's.
        Motorcycle = "motorcycle",
    }
}

config_struct! {
    /// `GearBoxData.gears`: shift points.
    pub struct GearShiftPoints {
        #[serde(rename = "redline_rpm")]
        pub redline_rpm: f64,
        #[serde(rename = "upshift_rpm")]
        pub upshift_rpm: f64,
        #[serde(rename = "downshift_rpm")]
        pub downshift_rpm: f64,
        #[serde(rename = "brake_downshift_rpm")]
        pub brake_downshift_rpm: Option<f64>,
        #[serde(rename = "spin_upshift")]
        pub spin_upshift: Option<bool>,
    }
}

config_struct! {
    /// The gearbox (`GearBoxData`).
    pub struct GearBoxData {
        pub ratios: Vec<f64>,
        pub reverse: f64,
        pub final_drive: f64,
        pub shift_time_s: f64,
        pub downshift_time_s: Option<f64>,
        pub shift_torque_fraction: f64,
        pub upshift_cut_s: Option<f64>,
        pub upshift_neutral_s: Option<f64>,
        pub upshift_clutch: Option<UpshiftClutch>,
        pub upshift_cut_lift: Option<bool>,
        pub downshift: Option<Downshift>,
        pub pattern: Option<GearPattern>,
        pub efficiency: f64,
        pub gears: GearShiftPoints,
    }
}

config_struct! {
    /// The clutch (`ClutchData`).
    pub struct ClutchData {
        pub max_torque_nm: f64,
        pub bite_rpm: f64,
        pub lock_rpm: f64,
        pub launch_rpm: Option<f64>,
        pub anti_stall: Option<bool>,
    }
}

config_struct! {
    /// A limited-slip differential's settings (`DifferentialSettingsUnits`).
    pub struct DifferentialSettingsUnits {
        pub power: f64,
        pub coast: f64,
        pub preload: f64,
        #[serde(rename = "friction_faces")]
        pub friction_faces: f64,
        #[serde(rename = "power_ramp_deg")]
        pub power_ramp_deg: f64,
        #[serde(rename = "coast_ramp_deg")]
        pub coast_ramp_deg: f64,
    }
}

config_enum! {
    /// `DifferentialData.type`.
    pub enum DifferentialType {
        /// A ramp limited-slip differential.
        LsdRamp = "LSD_Ramp",
    }
}

config_struct! {
    /// `DifferentialData.halfshaft`.
    pub struct Halfshaft {
        pub stiffness_nm_per_rad: f64,
        pub damping_nms_per_rad: f64,
    }
}

config_struct! {
    /// `DifferentialData.brakeLock.power` / `.coast`.
    pub struct BrakeLockStage {
        pub torque_nm: f64,
        pub dead_zone: f64,
        pub full_spin: f64,
    }
}

config_struct! {
    /// `DifferentialData.brakeLock`.
    pub struct BrakeLock {
        pub power: BrakeLockStage,
        pub coast: BrakeLockStage,
    }
}

config_struct! {
    /// The differential (`DifferentialData`).
    pub struct DifferentialData {
        #[serde(rename = "type")]
        pub kind: DifferentialType,
        pub settings: DifferentialSettingsUnits,
        pub halfshaft: Option<Halfshaft>,
        pub brake_lock: Option<BrakeLock>,
        pub coast_braking: Option<f64>,
        pub three_phase: Option<bool>,
        pub diff_entry_level: Option<f64>,
        pub diff_mid_level: Option<f64>,
        pub diff_exit_level: Option<f64>,
        pub hi_spd_switch_kmh: Option<f64>,
    }
}

config_struct! {
    /// `AwdData.centre`.
    pub struct AwdCentre {
        pub ramp_nm_per_rad_s: f64,
        pub max_torque_nm: f64,
        pub max_torque_by_gear: Option<LutPoints>,
        pub overrun_torque_nm: Option<f64>,
    }
}

config_struct! {
    /// Four-wheel drive (`AwdData`).
    pub struct AwdData {
        pub centre: AwdCentre,
        pub secondary_diff: DifferentialSettingsUnits,
    }
}

config_struct! {
    /// An e-axle's battery (`EAxleBattery`).
    pub struct EAxleBattery {
        pub discharge_s: f64,
        pub engine_charge_w: Option<f64>,
    }
}

config_struct! {
    /// A motor on the axle the engine does not drive (`EAxleData`).
    pub struct EAxleData {
        pub torque_lut: LutPoints,
        pub battery: Option<EAxleBattery>,
        pub vectoring: Option<f64>,
    }
}

config_enum! {
    /// What a delivery stage reads (`DeliveryInput`).
    pub enum DeliveryInput {
        /// Throttle pedal.
        Throttle = "throttle",
        /// Brake pedal.
        Brake = "brake",
        /// Gear.
        Gear = "gear",
        /// Road speed (km/h).
        SpeedKmh = "speedKmh",
        /// Engine speed.
        Rpm = "rpm",
        /// Largest slip ratio.
        SlipRatioMax = "slipRatioMax",
        /// Mean slip ratio.
        SlipRatioAvg = "slipRatioAvg",
        /// Lateral g.
        LatG = "latG",
        /// Steering.
        Steer = "steer",
        /// Oversteer.
        Oversteer = "oversteer",
        /// Largest front slip angle.
        FrontSlipAngleMax = "frontSlipAngleMax",
        /// Mean front slip angle.
        FrontSlipAngleAvg = "frontSlipAngleAvg",
        /// Largest rear slip angle.
        RearSlipAngleMax = "rearSlipAngleMax",
        /// Mean rear slip angle.
        RearSlipAngleAvg = "rearSlipAngleAvg",
        /// Rear to front wheel speed.
        RearSpeedRatio = "rearSpeedRatio",
        /// Nothing (a constant).
        None = "none",
    }
}

config_enum! {
    /// How a stage joins the ones before it (`DeliveryStage.combine`).
    pub enum DeliveryCombine {
        /// Added.
        Add = "add",
        /// Multiplied.
        Mult = "mult",
    }
}

config_struct! {
    /// A stage of a motor's delivery control (`DeliveryStage`).
    pub struct DeliveryStage {
        pub input: DeliveryInput,
        pub combine: DeliveryCombine,
        pub lut: LutPoints,
        pub min: f64,
        pub max: f64,
        pub filter_s: Option<f64>,
    }
}

config_struct! {
    /// An electric drive mode (`ElectricDriveMode`).
    pub struct ElectricDriveMode {
        pub name: String,
        pub crank: Option<Vec<DeliveryStage>>,
        pub axle: Option<Vec<DeliveryStage>>,
        pub engine_charge_w: Option<f64>,
        pub hold_charge: Option<f64>,
    }
}

config_struct! {
    /// `ElectricDriveAccounting`.
    pub struct ElectricDriveAccounting {
        pub crank_discharge_s: f64,
        pub axle_discharge_s: Option<f64>,
        pub charge_per_j: f64,
        pub recovery: Option<f64>,
        pub brake_rear_correction_nm: Option<f64>,
        pub heat_charge_per_s: Option<f64>,
        pub button_override: Option<bool>,
        pub brake_charge_only: Option<bool>,
        pub ai_button: Option<bool>,
    }
}

config_struct! {
    /// A hybrid's or an electric car's drive modes and battery (`ElectricDriveData`). `deployPerLapJ` may be +∞.
    pub struct ElectricDriveData {
        pub modes: Vec<ElectricDriveMode>,
        pub default_mode: f64,
        #[serde(default, with = "super::js_f64::option")]
        pub deploy_per_lap_j: Option<f64>,
        pub electric_only: Option<bool>,
        pub regen_max_g: Option<f64>,
        pub accounting: Option<ElectricDriveAccounting>,
    }
}

config_struct! {
    /// A prototype's hybrid dials (`EnduranceHybridDialsData`).
    pub struct EnduranceHybridDialsData {
        pub deploy_steps_kw: Vec<f64>,
        pub default_deploy_index: f64,
        pub regen_steps_kw: Vec<f64>,
        pub default_regen_index: f64,
        pub min_deploy_speed_kmh: f64,
        pub soc_target: Option<f64>,
    }
}
