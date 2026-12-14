//! How much of the simulation's realism is on (`src/lib/sim/sim-realism.ts`):
//! tyre wear, the thermal grip window, fuel use, cold garage starts and rain.

/// The realism a session runs at (`SimRealismFlags`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SimRealismFlags {
    /// Tread wear multiplier (0: tyres never wear).
    pub tyre_wear_scale: f64,
    /// Share of the thermal grip loss applied (0: always in the window).
    pub thermal_grip_scale: f64,
    /// Whether the car burns fuel.
    pub fuel_use: bool,
    /// Whether a garage start brings cold tyres and brakes.
    pub cold_garage_start: bool,
    /// Share of the water's grip loss applied.
    pub wet_severity: f64,
}

/// The realism levels (`SimRealism`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum SimRealism {
    /// No wear, a quarter of the thermal loss, half the rain.
    Casual,
    /// Wear, half the thermal loss, three quarters of the rain.
    Standard,
    /// Everything.
    Full,
}

/// `SIM_REALISM_FLAGS.casual`.
pub const CASUAL_REALISM: SimRealismFlags =
    SimRealismFlags { tyre_wear_scale: 0.0, thermal_grip_scale: 0.25, fuel_use: false, cold_garage_start: false, wet_severity: 0.5 };
/// `SIM_REALISM_FLAGS.standard`.
pub const STANDARD_REALISM: SimRealismFlags =
    SimRealismFlags { tyre_wear_scale: 1.0, thermal_grip_scale: 0.5, fuel_use: false, cold_garage_start: false, wet_severity: 0.75 };
/// `SIM_REALISM_FLAGS.full`, the default (`FULL_REALISM`).
pub const FULL_REALISM: SimRealismFlags =
    SimRealismFlags { tyre_wear_scale: 1.0, thermal_grip_scale: 1.0, fuel_use: false, cold_garage_start: true, wet_severity: 1.0 };

impl SimRealism {
    /// Every level, in the TS order.
    pub const ALL: [Self; 3] = [Self::Casual, Self::Standard, Self::Full];

    /// The level's flags (`SIM_REALISM_FLAGS[level]`).
    #[must_use]
    pub const fn flags(self) -> SimRealismFlags {
        match self {
            Self::Casual => CASUAL_REALISM,
            Self::Standard => STANDARD_REALISM,
            Self::Full => FULL_REALISM,
        }
    }

    /// The TS key.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Casual => "casual",
            Self::Standard => "standard",
            Self::Full => "full",
        }
    }
}

/// A thermal grip multiplier `thermal` with only `thermal_grip_scale` of its loss applied.
#[must_use]
pub fn realism_thermal_grip(thermal: f64, flags: &SimRealismFlags) -> f64 {
    1.0 - (1.0 - thermal) * flags.thermal_grip_scale
}
