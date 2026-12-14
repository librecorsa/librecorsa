//! The tyre helpers `VehiclePhysics.ts` takes from the LC26 tyre model
//! (`src/lib/sim/ac-tyre.ts`): grip lost to tread wear, centrifugal radius
//! growth, the synthetic flat-spot shake and tread dirt.

use lc_math::det64;

use crate::js;

/// Centrifugal radial growth per rad/s of wheel speed (m·s/rad).
pub const TYRE_CENTRIFUGAL_RADIUS_K: f64 = 8.6e-6;
/// Cap on centrifugal radial growth (m).
pub const TYRE_CENTRIFUGAL_MAX_M: f64 = 0.0045;

const WEAR_GRIP_LINEAR: f64 = 0.06;
const WEAR_GRIP_KNEE: f64 = 0.5;
const WEAR_GRIP_QUAD: f64 = 0.5;

/// Tread dirt picked up per metre rolled on grass, gravel and a dusty run-off (`DIRT_PICKUP_PER_M`).
pub const DIRT_PICKUP_GRASS_PER_M: f64 = 0.009;
/// See [`DIRT_PICKUP_GRASS_PER_M`].
pub const DIRT_PICKUP_GRAVEL_PER_M: f64 = 0.0135;
/// See [`DIRT_PICKUP_GRASS_PER_M`].
pub const DIRT_PICKUP_RUNOFF_PER_M: f64 = 0.003;
/// Tread dirt shed per metre rolled on a clean surface (`DIRT_CLEAN_PER_M`).
pub const DIRT_CLEAN_PER_M: f64 = 1.0 / 350.0;

/// Grip multiplier from tread wear (0 new … 1 destroyed): ≈1.8 % lost at 30 % wear, 9 % at 80 %.
#[must_use]
pub fn wear_grip_multiplier(wear: f64) -> f64 {
    let w = js::min(1.0, js::max(0.0, wear));
    let past = js::max(0.0, w - WEAR_GRIP_KNEE);
    // `** 2`: V8's pow answers x · x for an exponent of exactly 2
    1.0 - WEAR_GRIP_LINEAR * w - WEAR_GRIP_QUAD * (past * past)
}

/// Centrifugal radial growth ΔR = k_ω · |ω| (m), capped at 4.5 mm.
#[must_use]
pub fn tyre_centrifugal_growth_m(omega_rad_s: f64) -> f64 {
    js::min(TYRE_CENTRIFUGAL_MAX_M, TYRE_CENTRIFUGAL_RADIUS_K * omega_rad_s.abs())
}

/// Harmonic flat-spot vibration torque (Nm) for a flat-spot `severity`, wheel angle, wheel speed and load
/// (`fz0`: the reference load, 3500 N in the TS default).
#[must_use]
pub fn flat_spot_vibration_nm(severity: f64, wheel_angle_rad: f64, omega_rad_s: f64, fz: f64, fz0: f64) -> f64 {
    let abs_vx = omega_rad_s.abs() * 0.36;
    if severity <= 0.005 || abs_vx <= 2.0 || fz <= 1.0 {
        return 0.0;
    }
    severity * (fz / js::max(500.0, fz0)) * js::min(1.0, abs_vx / 35.0) * 16.0 * det64::sin(wheel_angle_rad * 2.0)
}

/// The surface under a tyre as tread dirt sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DirtSurface {
    /// Loads the tread fastest but for gravel.
    Grass,
    /// Loads the tread fastest.
    Gravel,
    /// A dusty run-off: a third of grass's rate.
    Runoff,
    /// Every other surface: cleans the tread down to the marbles' level.
    Clean,
}

impl DirtSurface {
    /// The surface for a TS surface name (`'grass'`, `'gravel'`, `'runoff'`; any other name is clean).
    #[must_use]
    pub fn from_name(name: &str) -> Self {
        match name {
            "grass" => Self::Grass,
            "gravel" => Self::Gravel,
            "runoff" => Self::Runoff,
            _ => Self::Clean,
        }
    }

    /// Dirt picked up per metre rolled (0 on a clean surface).
    #[must_use]
    pub const fn pickup_per_m(self) -> f64 {
        match self {
            Self::Grass => DIRT_PICKUP_GRASS_PER_M,
            Self::Gravel => DIRT_PICKUP_GRAVEL_PER_M,
            Self::Runoff => DIRT_PICKUP_RUNOFF_PER_M,
            Self::Clean => 0.0,
        }
    }
}

/// Next tread contamination level (0..1) after `dt` rolling at `roll_speed_ms` over `surface`: loose surfaces
/// load the tread by the metres rolled; a clean one settles it at 0.6 × the marble density under it, picking
/// marbles up when cleaner and shedding dirt by the metres rolled when dirtier.
#[must_use]
pub fn advance_tread_dirt(level: f64, surface: DirtSurface, roll_speed_ms: f64, dt: f64, marble_level: f64) -> f64 {
    let v = roll_speed_ms.abs();
    let lv = js::finite_or(level, 0.0);
    let metres = v * dt;
    let pickup = surface.pickup_per_m();
    if pickup > 0.0 {
        return js::min(1.0, lv + pickup * metres);
    }
    let target = 0.6 * js::max(0.0, js::min(1.0, js::finite_or(marble_level, 0.0)));
    if lv < target {
        let marbles = (0.02 + (v / 35.0) * 0.25) * target;
        return js::min(target, lv + marbles * dt);
    }
    js::max(target, lv - DIRT_CLEAN_PER_M * metres)
}
