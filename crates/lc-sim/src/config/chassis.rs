//! Chassis, steering, brakes and suspension. Field meanings and units are the
//! TS interfaces' (`F12026CarConfig.ts`).

use alloc::vec::Vec;

use super::LutPoints;

config_struct! {
    /// `ChassisData.inertia` (kg·m²).
    pub struct ChassisInertia {
        pub pitch: f64,
        pub roll: f64,
        pub yaw: f64,
    }
}

config_struct! {
    /// `ChassisData.fuelTank`: the tank's centre (m).
    pub struct FuelTank {
        pub y: f64,
        pub z: f64,
    }
}

config_struct! {
    /// The chassis (`ChassisData`).
    pub struct ChassisData {
        pub total_mass_kg: f64,
        pub front_weight_fraction: f64,
        pub wheelbase: f64,
        pub track_width_front: f64,
        pub track_width_rear: f64,
        pub cg_height: f64,
        pub inertia: ChassisInertia,
        pub unsprung_mass_front: f64,
        pub unsprung_mass_rear: f64,
        pub fuel_tank: Option<FuelTank>,
        pub wheel_inertia_front: f64,
        pub wheel_inertia_rear: f64,
        pub max_road_wheel_deg: f64,
        pub ffb_mechanical_trail_m: Option<f64>,
        pub ffb_reference_nm: Option<f64>,
        #[serde(rename = "steerComplianceDegPerKN")]
        pub steer_compliance_deg_per_kn: Option<f64>,
        pub power_steering: Option<PowerSteeringData>,
        /// The body's half-plan, `[x, z]` points.
        pub body_plan: Option<Vec<[f64; 2]>>,
        pub chassis_torsion: Option<ChassisTorsionData>,
        pub unsprung_inertia_at_hubs: Option<bool>,
    }
}

config_struct! {
    /// Chassis torsion (`ChassisTorsionData`).
    pub struct ChassisTorsionData {
        pub torsional_stiffness_nm_per_deg: f64,
        pub torsional_damping_nms_per_deg: f64,
        pub front_roll_inertia_share: Option<f64>,
        pub max_twist_deg: Option<f64>,
    }
}

config_struct! {
    /// Power steering (`PowerSteeringData`).
    pub struct PowerSteeringData {
        pub steering_ratio: f64,
        pub deadband_nm: f64,
        pub ramp_nm: f64,
        pub max_ratio: f64,
        pub speed_fade_ms: Option<[f64; 2]>,
    }
}

config_enum! {
    /// `BrakesData.discMaterial`.
    pub enum DiscMaterial {
        /// Carbon-ceramic.
        CarbonCeramic = "carbon-ceramic",
        /// Endurance carbon.
        EnduranceCarbon = "endurance-carbon",
        /// Endurance steel.
        EnduranceSteel = "endurance-steel",
    }
}

config_struct! {
    /// `BrakesData.discThicknessMm`.
    pub struct DiscThickness {
        pub front: f64,
        pub rear: f64,
    }
}

config_struct! {
    /// `BrakesData.migration`.
    pub struct BrakeMigration {
        pub amount: f64,
        pub ramp_start: f64,
        pub exponent: Option<f64>,
    }
}

config_struct! {
    /// One axle's brake disc for V4's iron-disc heat model (`BrakeDiscSize`).
    pub struct BrakeDiscSize {
        pub diameter_mm: f64,
        pub thickness_mm: f64,
        pub vented: bool,
        pub ducted: Option<bool>,
    }
}

config_struct! {
    /// The discs' size, front and rear (`BrakeDiscGeometry`).
    pub struct BrakeDiscGeometry {
        pub front: BrakeDiscSize,
        pub rear: BrakeDiscSize,
    }
}

config_struct! {
    /// The brakes (`BrakesData`).
    pub struct BrakesData {
        pub max_torque_nm: f64,
        pub brake_by_wire: Option<bool>,
        #[serde(rename = "front_bias")]
        pub front_bias: f64,
        pub handbrake_torque_nm: Option<f64>,
        pub ebb_step: f64,
        pub disc_material: Option<DiscMaterial>,
        pub pad_mu_curve: Option<LutPoints>,
        pub disc_start_temp_c: Option<f64>,
        pub garage_disc_temp_c: Option<f64>,
        pub disc_thickness_mm: Option<DiscThickness>,
        pub rear_duct_share: Option<f64>,
        pub duct_share: Option<f64>,
        pub disc_geometry: Option<BrakeDiscGeometry>,
        pub migration: Option<BrakeMigration>,
    }
}

config_struct! {
    /// A damper's four rates (`DamperSettingsUnits`).
    pub struct DamperSettingsUnits {
        #[serde(rename = "slow_bump")]
        pub slow_bump: f64,
        #[serde(rename = "fast_bump")]
        pub fast_bump: f64,
        #[serde(rename = "slow_rebound")]
        pub slow_rebound: f64,
        #[serde(rename = "fast_rebound")]
        pub fast_rebound: f64,
    }
}

config_struct! {
    /// An axle's damper controller (`DamperControllerData`).
    pub struct DamperControllerData {
        pub base: DamperSettingsUnits,
        pub heave: DamperSettingsUnits,
        pub roll: DamperSettingsUnits,
        pub pitch: DamperSettingsUnits,
        pub fast_threshold_ms: f64,
        pub fast_rebound_threshold_ms: Option<f64>,
        pub heave_fast_threshold_ms: Option<f64>,
        pub heave_fast_rebound_threshold_ms: Option<f64>,
    }
}

config_struct! {
    /// `BumpStopSettingsUnits.hardStop`.
    pub struct HardStop {
        pub range: f64,
        pub rate: f64,
    }
}

config_struct! {
    /// A bump stop (`BumpStopSettingsUnits`).
    pub struct BumpStopSettingsUnits {
        pub range: f64,
        pub rate: f64,
        pub progression: f64,
        pub hard_stop: Option<HardStop>,
        pub packer_gap: Option<f64>,
        pub damper: Option<f64>,
        pub rising_damper: Option<f64>,
        pub rebound_elastic_share: Option<f64>,
        pub rebound_damper_share: Option<f64>,
    }
}

config_struct! {
    /// Corner springs (`SuspensionSettingUnits`).
    pub struct SuspensionSettingUnits {
        #[serde(rename = "wheel_rate")]
        pub wheel_rate: f64,
        #[serde(rename = "helper_rate")]
        pub helper_rate: f64,
        #[serde(rename = "helper_range")]
        pub helper_range: f64,
        pub progressive_rate: Option<f64>,
    }
}

config_struct! {
    /// A heave spring (`HeaveSpringData`).
    pub struct HeaveSpringData {
        pub rate: f64,
        pub gap: f64,
        pub packer_gap: f64,
        pub packer_rate: f64,
        pub progressive_rate: Option<f64>,
    }
}

config_enum! {
    /// A suspension's kind (`SuspensionTypeEnum`).
    pub enum SuspensionType {
        /// Double wishbone.
        DoubleWishbone = "SuspensionType_DoubleWishbone",
        /// Double wishbone with coilovers.
        DoubleWishboneCoilover = "SuspensionType_DoubleWishboneCoilover",
        /// Strut.
        Strut = "SuspensionType_Strut",
        /// Solid axle.
        Axle = "SuspensionType_Axle",
        /// Multilink.
        Multilink = "SuspensionType_Multilink",
        /// Multilink, newer model.
        MultilinkNew = "SuspensionType_MultilinkNew",
        /// Strut and multilink.
        StrutMultilink = "SuspensionType_StrutMultilink",
    }
}

impl SuspensionType {
    /// Whether it carries a heave spring (`suspensionSupportsHeave`).
    #[must_use]
    pub const fn supports_heave(self) -> bool {
        matches!(self, Self::DoubleWishbone | Self::DoubleWishboneCoilover)
    }
}

config_enum! {
    /// `AxleSuspensionData.actuation`.
    pub enum Actuation {
        /// Pull rod.
        PullRod = "pull_rod",
        /// Push rod.
        PushRod = "push_rod",
    }
}

config_struct! {
    /// An axle's suspension (`AxleSuspensionData`).
    pub struct AxleSuspensionData {
        #[serde(rename = "type")]
        pub kind: SuspensionType,
        pub actuation: Actuation,
        pub static_camber: f64,
        pub camber_gain_kinematic: f64,
        pub springs: SuspensionSettingUnits,
        pub heave: HeaveSpringData,
        pub bump_stop: BumpStopSettingsUnits,
        pub droop_travel: f64,
        pub roll_centre_height: f64,
        pub arb: f64,
        pub allow_no_arb: Option<bool>,
        pub rocker_progressivity_per_m: Option<f64>,
        pub steer_jacking: Option<bool>,
        /// Hardpoints, `[x, y, z]` (m).
        pub hardpoints: Option<Vec<[f64; 3]>>,
        #[serde(rename = "camberComplianceDegPerKN")]
        pub camber_compliance_deg_per_kn: Option<f64>,
        #[serde(rename = "latToeComplianceDegPerKN")]
        pub lat_toe_compliance_deg_per_kn: Option<f64>,
        #[serde(rename = "longToeComplianceDegPerKN")]
        pub long_toe_compliance_deg_per_kn: Option<f64>,
    }
}

config_struct! {
    /// `SuspensionsData.dampers_controller`.
    pub struct DampersController {
        pub front: DamperControllerData,
        pub rear: DamperControllerData,
    }
}

config_struct! {
    /// Both axles' suspensions (`SuspensionsData`).
    pub struct SuspensionsData {
        pub front: AxleSuspensionData,
        pub rear: AxleSuspensionData,
        #[serde(rename = "dampers_controller")]
        pub dampers_controller: DampersController,
    }
}
