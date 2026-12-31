//! Tyre compounds: geometry, force model, heat, pressure, camber, wear and
//! wet traits. Field meanings and units are the TS interfaces'
//! (`F12026CarConfig.ts`, `wet-tyres.ts`). The `…Partial` structs are the TS
//! `Partial<…>` a rear axle overrides with: every field optional.

use alloc::string::String;

use super::LutPoints;

config_struct! {
    /// A tyre's size (`TyreGeometry`).
    pub struct TyreGeometry {
        pub width: f64,
        pub radius: f64,
        pub rim_radius: f64,
        pub vertical_rate_scale: f64,
        pub radius_growth_per_rad_s: Option<f64>,
    }
}

config_enum! {
    /// `TyresModelData.curve`.
    pub enum TyreCurve {
        /// The magic formula.
        Magic = "magic",
        /// The brush model.
        Brush = "brush",
    }
}

/// `TyresModelData` and its `Partial`: one field list, two structs.
macro_rules! tyres_model_data {
    ($($(#[$fm:meta])* $field:ident: $req:ident $ty:ty,)*) => {
        config_struct! {
            /// A compound's force model (`TyresModelData`).
            pub struct TyresModelData {
                $($(#[$fm])* pub $field: tyres_model_data!(@ty $req $ty),)*
            }
        }
        config_struct! {
            /// `Partial<TyresModelData>`.
            pub struct TyresModelDataPartial {
                $($(#[$fm])* pub $field: Option<$ty>,)*
            }
        }
    };
    (@ty req $ty:ty) => { $ty };
    (@ty opt $ty:ty) => { Option<$ty> };
}

tyres_model_data! {
    #[serde(rename = "Dy0")]
    dy0: req f64,
    #[serde(rename = "Dx0")]
    dx0: req f64,
    ls_exp_y: req f64,
    ls_exp_x: req f64,
    #[serde(rename = "Fz0")]
    fz0: req f64,
    #[serde(rename = "friction_limit_angle")]
    friction_limit_angle: opt f64,
    #[serde(rename = "pKy2")]
    p_ky2: req f64,
    #[serde(rename = "slip_ratio_limit")]
    slip_ratio_limit: req f64,
    #[serde(rename = "new_combined")]
    new_combined: req bool,
    #[serde(rename = "fx_shift_SA")]
    fx_shift_sa: req f64,
    #[serde(rename = "fx_scale_SA")]
    fx_scale_sa: req f64,
    #[serde(rename = "fy_shift_SR")]
    fy_shift_sr: req f64,
    #[serde(rename = "fy_scale_SR")]
    fy_scale_sr: req f64,
    #[serde(rename = "use_slip_falloff")]
    use_slip_falloff: req bool,
    #[serde(rename = "falloff_level")]
    falloff_level: req f64,
    #[serde(rename = "falloff_slope")]
    falloff_slope: req f64,
    relaxation_length_x: req f64,
    relaxation_length_y: req f64,
    rolling_resistance: req f64,
    rolling_resistance_speed_sq: opt f64,
    rolling_resistance_slip_gain: opt f64,
    rolling_resistance_slip_max: opt f64,
    vertical_damping: req f64,
    trail_share: opt f64,
    dy_curve: opt LutPoints,
    dx_curve: opt LutPoints,
    curve: opt TyreCurve,
    curve_fullness: opt f64,
    peak_slip_load_gain: opt f64,
    #[serde(rename = "peakSlipLoadRefN")]
    peak_slip_load_ref_n: opt f64,
    peak_slip_pressure_gain: opt f64,
    combined_exponent: opt f64,
    long_stiffness_mult: opt f64,
    speed_sensitivity: opt f64,
    brake_dx_mod: opt f64,
}

config_struct! {
    /// `TyresThermalPatchData.tread`: graining and blistering.
    pub struct TreadData {
        pub grain_gain: f64,
        pub grain_gamma: f64,
        pub blister_gain: f64,
        pub blister_gamma: f64,
        pub wear_off_with_slip: Option<bool>,
    }
}

config_struct! {
    /// `TyresThermalPatchData.pressureHeat`.
    pub struct PressureHeat {
        pub slip_gain: f64,
        pub crown_gain: f64,
    }
}

/// `TyresThermalPatchData.surfaceCooling`: two or three conductances.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(untagged)]
pub enum SurfaceCooling {
    /// `[number, number]`.
    Two([f64; 2]),
    /// `[number, number, number]`.
    Three([f64; 3]),
}

impl SurfaceCooling {
    /// The values.
    #[must_use]
    pub fn as_slice(&self) -> &[f64] {
        match self {
            Self::Two(v) => v,
            Self::Three(v) => v,
        }
    }
}

config_struct! {
    /// `Partial<RimGasCavityThermalData>`: the rim and gas cavity's heat (every field optional where a config
    /// gives it, as the TS types `rimGas`).
    pub struct RimGasCavityThermalDataPartial {
        #[serde(rename = "rimHeatCapacityJK")]
        pub rim_heat_capacity_jk: Option<f64>,
        #[serde(rename = "rimBrakeOverlapAreaM2")]
        pub rim_brake_overlap_area_m2: Option<f64>,
        pub disc_to_rim_emissivity: Option<f64>,
        #[serde(rename = "discToRimConvectionWK")]
        pub disc_to_rim_convection_wk: Option<[f64; 2]>,
        #[serde(rename = "rimToAmbientConvectionWK")]
        pub rim_to_ambient_convection_wk: Option<[f64; 2]>,
        #[serde(rename = "rimToGasConductanceWK")]
        pub rim_to_gas_conductance_wk: Option<f64>,
        #[serde(rename = "carcassToGasConductanceWK")]
        pub carcass_to_gas_conductance_wk: Option<f64>,
        #[serde(rename = "gasHeatCapacityJK")]
        pub gas_heat_capacity_jk: Option<f64>,
        pub carcass_volume_stretch_per_psi: Option<f64>,
    }
}

/// `TyresThermalPatchData` and its `Partial`.
///
/// `v4_thermal_performance_curve` is omitted from `Debug` when `None` so cars that do not author an optional V4 curve
/// keep the exact `Debug` representation (and GGV measurement key) they had before the field existed.
macro_rules! tyres_thermal_data {
    ($($(#[$fm:meta])* $field:ident: $req:ident $ty:ty,)*) => {
        /// A compound's heat model (`TyresThermalPatchData`).
        #[derive(Clone, PartialEq, serde::Serialize, serde::Deserialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        pub struct TyresThermalPatchData {
            $($(#[$fm])* pub $field: tyres_thermal_data!(@ty $req $ty),)*
        }

        impl core::fmt::Debug for TyresThermalPatchData {
            fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
                let mut s = f.debug_struct("TyresThermalPatchData");
                $(tyres_thermal_data!(@dbg s, self, $field, $req);)*
                s.finish()
            }
        }

        /// `Partial<TyresThermalPatchData>`.
        #[derive(Clone, PartialEq, serde::Serialize, serde::Deserialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        pub struct TyresThermalPatchDataPartial {
            $($(#[$fm])* pub $field: Option<$ty>,)*
        }

        impl core::fmt::Debug for TyresThermalPatchDataPartial {
            fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
                let mut s = f.debug_struct("TyresThermalPatchDataPartial");
                $(tyres_thermal_data!(@dbg s, self, $field, $req);)*
                s.finish()
            }
        }
    };
    (@ty req $ty:ty) => { $ty };
    (@ty opt $ty:ty) => { Option<$ty> };
    (@ty opt_omit_none_dbg $ty:ty) => { Option<$ty> };
    (@dbg $s:ident, $self:ident, $field:ident, opt_omit_none_dbg) => {
        if $self.$field.is_some() {
            $s.field(stringify!($field), &$self.$field);
        }
    };
    (@dbg $s:ident, $self:ident, $field:ident, $other:ident) => {
        $s.field(stringify!($field), &$self.$field);
    };
}

tyres_thermal_data! {
    thermal_performance_curve: req LutPoints,
    v4_thermal_performance_curve: opt_omit_none_dbg LutPoints,
    #[serde(rename = "optimalTempC")]
    optimal_temp_c: req [f64; 2],
    surface_heat_capacity: req f64,
    core_heat_capacity: req f64,
    slip_heat_share: req f64,
    hysteresis: req f64,
    surface_to_core: req f64,
    surface_cooling: req SurfaceCooling,
    core_cooling: req [f64; 2],
    slip_heat_at_peak: opt bool,
    surface_hysteresis: opt f64,
    road_conductance: opt f64,
    strip_camber_shift: opt f64,
    thermal_vertical_k: req f64,
    #[serde(rename = "thermalVerticalRefC")]
    thermal_vertical_ref_c: req f64,
    tread: opt TreadData,
    pressure_heat: opt PressureHeat,
    subsurface_heat_capacity: opt f64,
    surface_to_subsurface_transfer: opt f64,
    subsurface_to_core_transfer: opt f64,
    friction_heat_to_subsurface: opt f64,
    rolling_heat_to_subsurface: opt f64,
    dry_overheat_sensitivity: opt f64,
    rim_gas: opt RimGasCavityThermalDataPartial,
    heat_history_loss: opt f64,
}

/// `TyresPressureData` and its `Partial`.
macro_rules! tyres_pressure_data {
    ($($(#[$fm:meta])* $field:ident: $req:ident $ty:ty,)*) => {
        config_struct! {
            /// A compound's pressures (`TyresPressureData`).
            pub struct TyresPressureData {
                $($(#[$fm])* pub $field: tyres_pressure_data!(@ty $req $ty),)*
            }
        }
        config_struct! {
            /// `Partial<TyresPressureData>`.
            pub struct TyresPressureDataPartial {
                $($(#[$fm])* pub $field: Option<$ty>,)*
            }
        }
    };
    (@ty req $ty:ty) => { $ty };
    (@ty opt $ty:ty) => { Option<$ty> };
}

tyres_pressure_data! {
    optimal_psi: req f64,
    set_psi: opt f64,
    pressure_spring_curve: req LutPoints,
    pressure_rolling_gain: opt f64,
    pressure_grip_sensitivity: req f64,
    pressure_grip_loss_per_psi: opt f64,
    #[serde(rename = "coldRefC")]
    cold_ref_c: req f64,
    #[serde(rename = "blanketC")]
    blanket_c: opt f64,
}

/// `TyresCamberData` and its `Partial`.
macro_rules! tyres_camber_data {
    ($($(#[$fm:meta])* $field:ident: $req:ident $ty:ty,)*) => {
        config_struct! {
            /// A compound's camber response (`TyresCamberData`).
            pub struct TyresCamberData {
                $($(#[$fm])* pub $field: tyres_camber_data!(@ty $req $ty),)*
            }
        }
        config_struct! {
            /// `Partial<TyresCamberData>`.
            pub struct TyresCamberDataPartial {
                $($(#[$fm])* pub $field: Option<$ty>,)*
            }
        }
    };
    (@ty req $ty:ty) => { $ty };
    (@ty opt $ty:ty) => { Option<$ty> };
}

tyres_camber_data! {
    camber_gain: req f64,
    #[serde(rename = "contact_camber_c1")]
    contact_camber_c1: req f64,
    #[serde(rename = "contact_camber_c2")]
    contact_camber_c2: req f64,
    dcamber0: req f64,
    dcamber1: req f64,
    dcamber_lut: opt LutPoints,
    #[serde(rename = "dcamber0_x")]
    dcamber0_x: req f64,
    #[serde(rename = "dcamber1_x")]
    dcamber1_x: req f64,
}

config_struct! {
    /// A rain tyre's water response (`WetTyreTraits`, `wet-tyres.ts`).
    pub struct WetTyreTraits {
        pub dry_grip: f64,
        pub wet_grip: f64,
        pub clear_mm: f64,
        pub tread_depth_mm: Option<f64>,
        #[serde(rename = "tempShiftC")]
        pub temp_shift_c: f64,
        pub dry_wear_scale: f64,
        pub dry_heat_scale: f64,
        pub wet_wear_scale: f64,
    }
}

config_struct! {
    /// `TyresCompoundData.wear`: grip (%) against the tread worn.
    pub struct TyreWear {
        pub curve: LutPoints,
        pub load_scaled: Option<bool>,
        #[serde(rename = "loadRefN")]
        pub load_ref_n: Option<f64>,
    }
}

config_struct! {
    /// `TyresCompoundData.rearOverride`: the rear axle's own values, merged over the compound's (a field at a time
    /// for the model, camber and pressures, and for the heat where given; the wear whole).
    pub struct RearOverride {
        pub model_data: Option<TyresModelDataPartial>,
        pub camber_data: Option<TyresCamberDataPartial>,
        pub pressure_data: Option<TyresPressureDataPartial>,
        pub thermal_data: Option<TyresThermalPatchDataPartial>,
        pub wear: Option<TyreWear>,
    }
}

config_enum! {
    /// `TyresCompoundData.shortName`.
    pub enum TyreShortName {
        /// Super soft.
        Ss = "SS",
        /// Soft.
        S = "S",
        /// Medium.
        M = "M",
        /// Hard.
        H = "H",
        /// Intermediate.
        I = "I",
        /// Wet.
        W = "W",
    }
}

config_struct! {
    /// A tyre compound (`TyresCompoundData`).
    pub struct TyresCompoundData {
        pub name: String,
        pub short_name: TyreShortName,
        #[serde(rename = "tyre_compound")]
        pub tyre_compound: super::PhysicsTyreCompound,
        pub wet_traits: Option<WetTyreTraits>,
        pub wear: Option<TyreWear>,
        pub flat_spot_softness: Option<f64>,
        pub front: TyreGeometry,
        pub rear: TyreGeometry,
        pub model_data: TyresModelData,
        pub thermal_data: TyresThermalPatchData,
        pub pressure_data: TyresPressureData,
        pub camber_data: TyresCamberData,
        pub rear_override: Option<RearOverride>,
    }
}
