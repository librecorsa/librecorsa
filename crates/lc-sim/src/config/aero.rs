//! Aerodynamics: wings, floor and plank, ride-height map, cooling and wake.
//! Field meanings and units are the TS interfaces' (`F12026CarConfig.ts`).

use alloc::vec::Vec;

use super::LutPoints;

config_enum! {
    /// `WingData.name`.
    pub enum WingName {
        /// Front wing.
        FrontWing = "FRONT_WING",
        /// Venturi floor.
        VenturiFloor = "VENTURI_FLOOR",
        /// Rear wing.
        RearWing = "REAR_WING",
    }
}

config_enum! {
    /// `WingData.heightRef`: the ride height an element reads.
    pub enum HeightRef {
        /// The front's.
        Front = "front",
        /// The rear's.
        Rear = "rear",
        /// The mean.
        Mean = "mean",
    }
}

config_struct! {
    /// `WingData.drs`.
    pub struct WingDrs {
        pub cl_mult: f64,
        pub cd_mult: f64,
    }
}

config_struct! {
    /// An aero element (`WingData`).
    pub struct WingData {
        pub name: WingName,
        pub area: f64,
        pub position_z: f64,
        pub angle_deg: f64,
        pub height_ref: HeightRef,
        #[serde(rename = "lutAOA_CL")]
        pub lut_aoa_cl: LutPoints,
        #[serde(rename = "lutAOA_CD")]
        pub lut_aoa_cd: LutPoints,
        #[serde(rename = "lutGH_CL_mult")]
        pub lut_gh_cl_mult: LutPoints,
        #[serde(rename = "lutGH_CD_mult")]
        pub lut_gh_cd_mult: LutPoints,
        pub drs: Option<WingDrs>,
        #[serde(rename = "lutYaw_CL_mult")]
        pub lut_yaw_cl_mult: Option<LutPoints>,
        #[serde(rename = "lutYaw_CD_mult")]
        pub lut_yaw_cd_mult: Option<LutPoints>,
        pub drag_y: Option<f64>,
    }
}

config_struct! {
    /// `AeroData.plank`.
    pub struct Plank {
        pub y: f64,
        pub front_z: f64,
        pub rear_z: f64,
    }
}

config_struct! {
    /// Brake-duct and radiator aero (`AeroCoolingCouplingData`).
    pub struct AeroCoolingCouplingData {
        #[serde(rename = "brakeDuctFrontCdAPerStep")]
        pub brake_duct_front_cd_a_per_step: f64,
        #[serde(rename = "brakeDuctFrontClAPerStep")]
        pub brake_duct_front_cl_a_per_step: f64,
        #[serde(rename = "brakeDuctRearCdAPerStep")]
        pub brake_duct_rear_cd_a_per_step: f64,
        #[serde(rename = "brakeDuctRearClAPerStep")]
        pub brake_duct_rear_cl_a_per_step: f64,
        #[serde(rename = "radiatorCdAPerStep")]
        pub radiator_cd_a_per_step: f64,
        #[serde(rename = "radiatorClAPerStep")]
        pub radiator_cl_a_per_step: f64,
    }
}

config_struct! {
    /// The car's sensitivity to another's wake (`AeroWakeCarSensitivity`).
    pub struct AeroWakeCarSensitivity {
        pub damage_drag_mult: f64,
        pub front_lift_wake_mult: f64,
        pub diffuser_draft_lift_mult: f64,
    }
}

config_struct! {
    /// A point of the plank's outline (`PlankOutlineData.points[]`).
    pub struct PlankOutlinePoint {
        pub x: f64,
        pub z: f64,
        pub skid: bool,
    }
}

config_struct! {
    /// The plank's outline (`PlankOutlineData`).
    pub struct PlankOutlineData {
        pub y: f64,
        pub points: Vec<PlankOutlinePoint>,
    }
}

config_struct! {
    /// The plank's contact (`ExponentialPlankData`).
    pub struct ExponentialPlankData {
        pub k_linear_nm: f64,
        pub k_exp_nm: f64,
        pub beta_per_m: f64,
        pub damp_ns_per_m: f64,
        pub friction_mu: f64,
        pub initial_wear_margin_mm: f64,
        #[serde(rename = "wearMmPerMJ")]
        pub wear_mm_per_mj: f64,
    }
}

config_struct! {
    /// `AeroRideHeightMap.activeAero`.
    pub struct ActiveAero {
        #[serde(rename = "dClAFront")]
        pub d_cl_a_front: f64,
        #[serde(rename = "dClARear")]
        pub d_cl_a_rear: f64,
        #[serde(rename = "dCdA")]
        pub d_cd_a: f64,
    }
}

config_struct! {
    /// A ride-height aero map (`AeroRideHeightMap`): `cl`, `cd` and `balance` are tables over `rearRh` and
    /// `frontRh`, held as the TS holds them.
    pub struct AeroRideHeightMap {
        #[serde(rename = "clA")]
        pub cl_a: f64,
        #[serde(rename = "cdA")]
        pub cd_a: f64,
        pub front_pickup_y: f64,
        pub rear_pickup_y: f64,
        pub rear_rh: Vec<f64>,
        pub front_rh: Vec<f64>,
        pub cl: Vec<Vec<f64>>,
        pub cd: Vec<Vec<f64>>,
        pub balance: Vec<Vec<f64>>,
        pub roll_cl: LutPoints,
        pub roll_cd: LutPoints,
        pub roll_balance: LutPoints,
        pub yaw_cl: LutPoints,
        pub yaw_cd: LutPoints,
        pub yaw_balance: LutPoints,
        pub front_delay_s: f64,
        pub rear_delay_s: f64,
        pub drag_delay_s: f64,
        pub active_aero: ActiveAero,
    }
}

config_struct! {
    /// The car's aero (`AeroData`).
    pub struct AeroData {
        #[serde(rename = "front_lift")]
        pub front_lift: f64,
        #[serde(rename = "rear_lift")]
        pub rear_lift: f64,
        pub drag: f64,
        pub drag_centre_y: Option<f64>,
        pub wings: Vec<WingData>,
        pub lift_normal_to_air: Option<bool>,
        #[serde(rename = "front_target_height")]
        pub front_target_height: f64,
        #[serde(rename = "rear_target_height")]
        pub rear_target_height: f64,
        pub floor_offset_y: f64,
        pub plank: Option<Plank>,
        pub plank_physics: Option<ExponentialPlankData>,
        pub plank_outline: Option<PlankOutlineData>,
        pub cooling: Option<AeroCoolingCouplingData>,
        pub wake_sensitivity: Option<AeroWakeCarSensitivity>,
        pub tow_drag_mult: Option<f64>,
        pub drs_transition_s: f64,
        pub drs_close_throttle: f64,
        pub air_density: f64,
        pub rh_map: Option<AeroRideHeightMap>,
        pub side_force_slope_area: Option<f64>,
        pub side_force_pos_z: Option<f64>,
    }
}
