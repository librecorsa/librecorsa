//! Car physics configuration: the TS `CarPhysicsConfig`
//! (`src/lib/sim/f12026-car/F12026CarConfig.ts`) as typed Rust, read from the
//! JSON the TS configs export to.
//!
//! Every interface a `CarPhysicsConfig` holds is a struct here, field for
//! field: a TS optional field is an `Option`, a `Partial<…>` a struct of
//! `Option`s, a string union an enum, `LutPoints` a [`LutPoints`]. Every struct
//! refuses fields it does not know (`deny_unknown_fields`), so a config that
//! deserializes has had nothing dropped. `tests/config_ts.rs` checks the field
//! names and optionality of each struct against the TS interfaces, and every
//! number of the two presets against the TS values to the bit.
//!
//! The JSON is what the TS objects print (`tests/oracle/gen_sim.mts`), with
//! two additions JSON lacks: −0 is written `-0.0`, and a lap-energy cap with no
//! cap (`Infinity` in the TS) is the string `"Infinity"` (see [`js_f64`]).
//! Parse with `serde_json`'s `float_roundtrip`, so every number reads back
//! as the TS's double.
//!
//! [`CarPhysicsConfig::amg_gt3`] and [`CarPhysicsConfig::lc26_tuned`] are the
//! TS `AMG_GT3_CONFIG` and `LC26_TUNED_CONFIG`, exported to `data/`.

use alloc::collections::BTreeMap;
use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;

pub use crate::lut::LutPoints;

/// A struct of the config: `Debug`, `Clone`, `PartialEq`, serde both ways, unknown fields refused, camelCase JSON
/// names unless a field says otherwise.
macro_rules! config_struct {
    ($(#[$m:meta])* pub struct $name:ident { $($body:tt)* }) => {
        $(#[$m])*
        #[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        pub struct $name { $($body)* }
    };
}

/// A string union of the TS as an enum: serde both ways, the variants' JSON names as given.
macro_rules! config_enum {
    ($(#[$m:meta])* pub enum $name:ident { $($(#[$vm:meta])* $variant:ident = $json:literal,)* }) => {
        $(#[$m])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, serde::Serialize, serde::Deserialize)]
        pub enum $name {
            $($(#[$vm])* #[serde(rename = $json)] $variant,)*
        }

        impl $name {
            /// The name the TS uses.
            #[must_use]
            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $json,)*
                }
            }
        }
    };
}

mod aero;
pub mod builtin;
mod chassis;
mod powertrain;
mod tyres;

pub use aero::*;
pub use chassis::*;
pub use powertrain::*;
pub use tyres::*;

/// The JSON of `AMG_GT3_CONFIG`.
pub const AMG_GT3_JSON: &str = include_str!("../../data/amg_gt3.json");
/// The JSON of `LC26_TUNED_CONFIG`.
pub const LC26_TUNED_JSON: &str = include_str!("../../data/lc26_tuned.json");

config_enum! {
    /// The axle the engine drives (`drivenAxle`).
    pub enum DrivenAxle {
        /// Front-wheel drive.
        Front = "front",
        /// Rear-wheel drive.
        Rear = "rear",
    }
}

config_enum! {
    /// A tyre compound of the simulator (`PhysicsTyreCompound`).
    pub enum PhysicsTyreCompound {
        /// F1 super soft.
        F1SuperSoft = "PhysicsTyreCompound_F1_SuperSoft",
        /// F1 soft.
        F1Soft = "PhysicsTyreCompound_F1_Soft",
        /// F1 medium.
        F1Medium = "PhysicsTyreCompound_F1_Medium",
        /// F1 hard.
        F1Hard = "PhysicsTyreCompound_F1_Hard",
        /// F1 intermediate.
        F1Intermediate = "PhysicsTyreCompound_F1_Intermediate",
        /// F1 wet.
        F1Wet = "PhysicsTyreCompound_F1_Wet",
        /// GT3 soft.
        Gt3Soft = "PhysicsTyreCompound_GT3_Soft",
        /// GT3 medium.
        Gt3Medium = "PhysicsTyreCompound_GT3_Medium",
        /// GT3 hard.
        Gt3Hard = "PhysicsTyreCompound_GT3_Hard",
        /// GT3 intermediate.
        Gt3Intermediate = "PhysicsTyreCompound_GT3_Intermediate",
        /// GT3 wet.
        Gt3Wet = "PhysicsTyreCompound_GT3_Wet",
        /// Prototype soft.
        ProtoSoft = "PhysicsTyreCompound_Proto_Soft",
        /// Prototype medium.
        ProtoMedium = "PhysicsTyreCompound_Proto_Medium",
        /// Prototype hard.
        ProtoHard = "PhysicsTyreCompound_Proto_Hard",
        /// Prototype intermediate.
        ProtoIntermediate = "PhysicsTyreCompound_Proto_Intermediate",
        /// Prototype wet.
        ProtoWet = "PhysicsTyreCompound_Proto_Wet",
        /// Road tyre.
        RoadStreet = "PhysicsTyreCompound_Road_Street",
        /// Kart slick.
        KartSlick = "PhysicsTyreCompound_Kart_Slick",
    }
}

config_enum! {
    /// A compound slot of the garage (`CompoundSlot`).
    pub enum CompoundSlot {
        /// Super soft.
        Supersoft = "supersoft",
        /// Soft.
        Soft = "soft",
        /// Medium.
        Medium = "medium",
        /// Hard.
        Hard = "hard",
        /// Intermediate.
        Intermediate = "intermediate",
        /// Wet.
        Wet = "wet",
    }
}

config_struct! {
    /// The compound in each slot (`compoundSlots`).
    pub struct CompoundSlots {
        pub soft: PhysicsTyreCompound,
        pub medium: PhysicsTyreCompound,
        pub hard: PhysicsTyreCompound,
        pub intermediate: PhysicsTyreCompound,
        pub wet: PhysicsTyreCompound,
        pub supersoft: Option<PhysicsTyreCompound>,
    }
}

config_struct! {
    /// A homologated gear set (`gearSets[]`).
    pub struct GearSet {
        pub label: String,
        pub ratios: Vec<f64>,
        pub reverse: f64,
        pub final_drive: f64,
    }
}

config_struct! {
    /// A car's physics (`CarPhysicsConfig`).
    pub struct CarPhysicsConfig {
        pub screen_name: String,
        pub driven_axle: Option<DrivenAxle>,
        pub awd: Option<AwdData>,
        pub e_axle: Option<EAxleData>,
        pub electric_drive: Option<ElectricDriveData>,
        pub chassis: ChassisData,
        pub engine: EngineData,
        pub ers: ErsData,
        pub performance_modes: PerformanceModes,
        pub gearbox: GearBoxData,
        pub clutch: ClutchData,
        pub differential: DifferentialData,
        pub brakes: BrakesData,
        pub suspensions: SuspensionsData,
        pub aero: AeroData,
        /// A `Partial<Record<…>>`: the compounds the car has, in compound order.
        pub tyre_compounds: BTreeMap<PhysicsTyreCompound, TyresCompoundData>,
        pub compound_slots: CompoundSlots,
        pub qualifying_slot: Option<CompoundSlot>,
        pub hybrid_dials: Option<EnduranceHybridDialsData>,
        pub gear_sets: Option<Vec<GearSet>>,
    }
}

/// Why a config could not be read.
#[derive(Debug)]
pub struct ConfigError(serde_json::Error);

impl ConfigError {
    /// The JSON error: line, column and what was wrong.
    #[must_use]
    pub fn json(&self) -> &serde_json::Error {
        &self.0
    }
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "car physics config: {}", self.0)
    }
}

impl core::error::Error for ConfigError {
    fn source(&self) -> Option<&(dyn core::error::Error + 'static)> {
        Some(&self.0)
    }
}

impl CarPhysicsConfig {
    /// A config from its JSON (any car's: the presets, the fleet, a mod).
    ///
    /// # Errors
    /// Malformed JSON, a missing required field, an unknown field anywhere, a value of the wrong type.
    pub fn from_json_str(json: &str) -> Result<Self, ConfigError> {
        serde_json::from_str(json).map_err(ConfigError)
    }

    /// A config from JSON already parsed (the `config` of a registration envelope).
    ///
    /// # Errors
    /// As [`Self::from_json_str`], but for malformed JSON.
    pub fn from_json_value(json: serde_json::Value) -> Result<Self, ConfigError> {
        serde_json::from_value(json).map_err(ConfigError)
    }

    /// The config as JSON, absent optional fields left out (as the TS prints it, but for `-0.0` and `"Infinity"`).
    ///
    /// # Errors
    /// Only if serde_json cannot write a value, which a config does not hold.
    pub fn to_json_value(&self) -> Result<serde_json::Value, ConfigError> {
        let mut v = serde_json::to_value(self).map_err(ConfigError)?;
        strip_nulls(&mut v);
        Ok(v)
    }

    /// The Mercedes-AMG GT3 (`AMG_GT3_CONFIG`).
    ///
    /// # Panics
    /// Never: the embedded JSON is checked by the crate's tests.
    #[must_use]
    pub fn amg_gt3() -> Self {
        Self::from_json_str(AMG_GT3_JSON).expect("data/amg_gt3.json is a CarPhysicsConfig")
    }

    /// The LC26 as tuned (`LC26_TUNED_CONFIG`).
    ///
    /// # Panics
    /// Never: the embedded JSON is checked by the crate's tests.
    #[must_use]
    pub fn lc26_tuned() -> Self {
        Self::from_json_str(LC26_TUNED_JSON).expect("data/lc26_tuned.json is a CarPhysicsConfig")
    }

    /// The compound in `slot`, the soft's for a slot the car leaves empty (`compoundForSlot`).
    #[must_use]
    pub fn compound_for_slot(&self, slot: CompoundSlot) -> PhysicsTyreCompound {
        let s = &self.compound_slots;
        match slot {
            CompoundSlot::Supersoft => s.supersoft.unwrap_or(s.soft),
            CompoundSlot::Soft => s.soft,
            CompoundSlot::Medium => s.medium,
            CompoundSlot::Hard => s.hard,
            CompoundSlot::Intermediate => s.intermediate,
            CompoundSlot::Wet => s.wet,
        }
    }

    /// The dry slot a car starts on when V4 drives it (`v4StartCompoundSlot`), the player's and the AI's alike: the
    /// medium on a car whose medium is a GT3 or prototype slick other than its softest; every other car its softest.
    #[must_use]
    pub fn v4_start_slot(&self) -> CompoundSlot {
        use PhysicsTyreCompound as C;
        let s = &self.compound_slots;
        let softest = if s.supersoft.is_some() { CompoundSlot::Supersoft } else { CompoundSlot::Soft };
        let gt_or_proto = matches!(
            s.medium,
            C::Gt3Soft | C::Gt3Medium | C::Gt3Hard | C::Gt3Intermediate | C::Gt3Wet | C::ProtoSoft | C::ProtoMedium | C::ProtoHard | C::ProtoIntermediate | C::ProtoWet
        );
        if gt_or_proto && s.medium != self.compound_for_slot(softest) { CompoundSlot::Medium } else { softest }
    }

    /// The data of `compound`, if the car has it (`compoundData`, which throws where this is `None`).
    #[must_use]
    pub fn compound_data(&self, compound: PhysicsTyreCompound) -> Option<&TyresCompoundData> {
        self.tyre_compounds.get(&compound)
    }
}

fn strip_nulls(v: &mut serde_json::Value) {
    match v {
        serde_json::Value::Object(m) => {
            m.retain(|_, x| !x.is_null());
            for x in m.values_mut() {
                strip_nulls(x);
            }
        }
        serde_json::Value::Array(a) => a.iter_mut().for_each(strip_nulls),
        _ => {}
    }
}

/// A number that may be non-finite: JSON has no `Infinity`, so `"Infinity"`, `"-Infinity"` and `"NaN"` stand for
/// them (`String(n)` in the TS). Used where a TS config holds `Infinity` (no lap-energy cap).
pub mod js_f64 {
    use core::fmt;

    use serde::de::{self, Visitor};
    use serde::{Deserializer, Serializer};

    struct NumVisitor;

    impl Visitor<'_> for NumVisitor {
        type Value = f64;

        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str("a number, \"Infinity\", \"-Infinity\" or \"NaN\"")
        }

        fn visit_f64<E: de::Error>(self, v: f64) -> Result<f64, E> {
            Ok(v)
        }

        #[allow(clippy::cast_precision_loss)]
        fn visit_u64<E: de::Error>(self, v: u64) -> Result<f64, E> {
            Ok(v as f64)
        }

        #[allow(clippy::cast_precision_loss)]
        fn visit_i64<E: de::Error>(self, v: i64) -> Result<f64, E> {
            Ok(v as f64)
        }

        fn visit_str<E: de::Error>(self, v: &str) -> Result<f64, E> {
            match v {
                "Infinity" => Ok(f64::INFINITY),
                "-Infinity" => Ok(f64::NEG_INFINITY),
                "NaN" => Ok(f64::NAN),
                _ => Err(E::invalid_value(de::Unexpected::Str(v), &self)),
            }
        }
    }

    /// Reads a number or one of the three strings.
    ///
    /// # Errors
    /// Anything else.
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<f64, D::Error> {
        d.deserialize_any(NumVisitor)
    }

    /// Writes a finite number as a number, the others as their strings.
    ///
    /// # Errors
    /// The serializer's.
    #[allow(clippy::trivially_copy_pass_by_ref)]
    pub fn serialize<S: Serializer>(v: &f64, s: S) -> Result<S::Ok, S::Error> {
        if v.is_finite() {
            s.serialize_f64(*v)
        } else if v.is_nan() {
            s.serialize_str("NaN")
        } else if *v > 0.0 {
            s.serialize_str("Infinity")
        } else {
            s.serialize_str("-Infinity")
        }
    }

    /// [`js_f64`](self) for an optional field.
    pub mod option {
        use serde::{Deserialize, Deserializer, Serializer};

        #[derive(Deserialize)]
        struct Num(#[serde(with = "super")] f64);

        /// Reads an absent field as `None`, else as [`super::deserialize`].
        ///
        /// # Errors
        /// A value that is not a number or one of the three strings.
        pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<f64>, D::Error> {
            Ok(Option::<Num>::deserialize(d)?.map(|n| n.0))
        }

        /// Writes `None` as null, else as [`super::serialize`].
        ///
        /// # Errors
        /// The serializer's.
        #[allow(clippy::ref_option)]
        pub fn serialize<S: Serializer>(v: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
            match v {
                Some(x) => super::serialize(x, s),
                None => s.serialize_none(),
            }
        }
    }
}
