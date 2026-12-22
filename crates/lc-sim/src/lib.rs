//! LibreCorsa Physics V4 simulation kernel.
//!
//! - [`abi`]: the shared binary ABI that the sim worker, the HUD and the native
//!   sidecar read and write through one `SharedArrayBuffer`.
//! - [`kernels`]: the 2 kHz stability kernels (suspension kinematics, heave
//!   inerter, driveline torsion and differential, contact-patch relaxation).
//! - [`config`]: a car's physics configuration (`CarPhysicsConfig`) from the
//!   JSON the TS configs export to, and the two presets it ships.
//! - [`lut`]: the piecewise-linear lookup table every curve of a config is.
//! - [`setup_wire`]: the 260-byte LCS4 chassis-setup wire and its clamping.
//! - The V3 tyre, brake and realism modules `VehiclePhysics.ts` builds on:
//!   [`tyre_pressure`], [`tyre_aux`], [`flat_spot`], [`brush_tyre`],
//!   [`tyre_flash_thermal`], [`wet_tyres`], [`brake_physics`],
//!   [`brake_hydraulics`] and [`sim_realism`].
//! - The V3 kinematics, steering, aero, driveline and road modules
//!   `VehiclePhysics.ts` builds on: [`suspension_kinematics`],
//!   [`suspension_compliance`], [`steering_torque`], [`aero_wake`],
//!   [`aero_road_frame`], [`stall_controller`], [`auto_gearbox`],
//!   [`ers_2026`], [`kerb_hits`], [`plank_contact`], [`body_outline`],
//!   [`road_texture`] and [`straight_mode_zones`].
//! - [`vehicle`]: `VehiclePhysics.ts` itself, ported in parts.
//! - [`v4`]: the V4 tyre ([`PhysicsModel::V4`]); V3 stays the default.

#![deny(clippy::disallowed_methods)]
#![forbid(unsafe_code)]

extern crate alloc;

/// The JSON crate the configs are read with, for the crates that read registrations and driver layers beside them.
pub use serde_json;

pub mod abi;
pub mod aero_road_frame;
pub mod aero_wake;
pub mod auto_gearbox;
pub mod body_outline;
pub mod brake_hydraulics;
pub mod brake_physics;
pub mod brush_tyre;
pub mod config;
pub mod ers_2026;
pub mod flat_spot;
pub mod kerb_hits;
pub mod kernels;
pub mod lut;
pub mod plank_contact;
pub mod road_texture;
pub mod setup_wire;
pub mod shared;
pub mod sim_realism;
pub mod stall_controller;
pub mod steering_torque;
pub mod straight_mode_zones;
pub mod suspension_compliance;
pub mod suspension_kinematics;
pub mod tyre_aux;
pub mod tyre_flash_thermal;
pub mod tyre_pressure;
pub mod v4;
pub mod vehicle;
pub mod wet_tyres;

pub use v4::PhysicsModel;

/// V4's physics revision: bumped whenever how a V4 car drives changes (the locked V4 digests move), so a page, a
/// replay or a board can tell laps from different V4 physics apart. `lc-ai`'s `determinism_threads` pins it with the
/// V4 digests.
pub const V4_PHYSICS_REVISION: u32 = 7;

pub(crate) mod js;

#[cfg(test)]
mod tests {
    use super::js;

    #[test]
    fn smoke() {
        assert_eq!(crate::abi::ABI_MAGIC.to_be_bytes(), *b"LCV4");
    }

    #[test]
    fn js_max_min_order_signed_zeros_and_keep_nan() {
        for (a, b) in [(0.0, -0.0), (-0.0, 0.0)] {
            assert!(js::max(a, b).is_sign_positive() && js::max(a, b) == 0.0);
            assert!(js::min(a, b).is_sign_negative() && js::min(a, b) == 0.0);
        }
        assert!(js::max(f64::NAN, 1.0).is_nan() && js::max(1.0, f64::NAN).is_nan());
        assert!(js::min(f64::NAN, 1.0).is_nan() && js::min(1.0, f64::NAN).is_nan());
        assert_eq!(js::max(-1.0, 2.0), 2.0);
        assert_eq!(js::min(-1.0, 2.0), -1.0);
        assert_eq!(js::finite_or(f64::INFINITY, 3.0), 3.0);
        assert!(js::finite_or(-0.0, 3.0).is_sign_negative());
    }

    #[test]
    fn js_pow_keeps_maths_nans() {
        for (x, y) in [(1.0, f64::INFINITY), (1.0, f64::NEG_INFINITY), (-1.0, f64::INFINITY), (1.0, f64::NAN), (0.5, f64::NAN)] {
            assert!(js::pow(x, y).is_nan(), "pow({x}, {y})");
        }
        assert_eq!(js::pow(f64::NAN, 0.0), 1.0);
        assert_eq!(js::pow(0.0, f64::INFINITY), 0.0);
        assert_eq!(js::pow(2.0, 0.5), core::f64::consts::SQRT_2);
    }

    #[test]
    fn js_hypot_is_v8s() {
        assert_eq!(js::hypot(3.0, 4.0), 5.0);
        assert_eq!(js::hypot(f64::NAN, f64::NEG_INFINITY), f64::INFINITY);
        assert!(js::hypot(f64::NAN, 1.0).is_nan());
        assert!(js::hypot(-0.0, 0.0).to_bits() == 0);
        assert_eq!(js::hypot(-1e300, 1e300), 1e300 * core::f64::consts::SQRT_2);
        assert_eq!(js::hypot3(2.0, -3.0, 6.0), 7.0);
        assert_eq!(js::hypot3(f64::NAN, 1.0, f64::INFINITY), f64::INFINITY);
        assert!(js::hypot3(0.0, f64::NAN, 1.0).is_nan());
        assert!(js::hypot3(-0.0, 0.0, -0.0).to_bits() == 0);
    }
}
