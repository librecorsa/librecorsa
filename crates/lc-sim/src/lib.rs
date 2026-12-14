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

#![deny(clippy::disallowed_methods)]
#![forbid(unsafe_code)]

extern crate alloc;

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
pub mod sim_realism;
pub mod stall_controller;
pub mod steering_torque;
pub mod straight_mode_zones;
pub mod suspension_compliance;
pub mod suspension_kinematics;
pub mod tyre_aux;
pub mod tyre_flash_thermal;
pub mod tyre_pressure;
pub mod vehicle;
pub mod wet_tyres;

/// JavaScript's `Math` semantics where they differ from `f64`'s, for the ports
/// of the TS modules: `Math.max` / `Math.min` answer NaN if either side is NaN
/// and order `-0 < +0`; `f64::max` / `f64::min` drop a NaN instead.
pub(crate) mod js {
    /// `Math.max(a, b)`.
    #[inline]
    #[must_use]
    pub fn max(a: f64, b: f64) -> f64 {
        if a.is_nan() || b.is_nan() {
            f64::NAN
        } else if a > b {
            a
        } else if b > a {
            b
        } else if a.is_sign_positive() {
            a
        } else {
            b
        }
    }

    /// `Math.min(a, b)`.
    #[inline]
    #[must_use]
    pub fn min(a: f64, b: f64) -> f64 {
        if a.is_nan() || b.is_nan() {
            f64::NAN
        } else if a < b {
            a
        } else if b < a {
            b
        } else if a.is_sign_negative() {
            a
        } else {
            b
        }
    }

    /// `Number.isFinite(x)`.
    #[inline]
    #[must_use]
    pub fn finite_or(x: f64, fallback: f64) -> f64 {
        if x.is_finite() { x } else { fallback }
    }

    /// `Math.pow(x, y)`: `lc_math::det64::powf`, but NaN for a NaN exponent and
    /// for a base of ±1 to an infinite power, where IEEE `pow` gives 1.
    #[inline]
    #[must_use]
    pub fn pow(x: f64, y: f64) -> f64 {
        if y.is_nan() || (y.is_infinite() && x.abs() == 1.0) { f64::NAN } else { lc_math::det64::powf(x, y) }
    }

    /// `Math.round(x)`: the nearest integer, halves upward; `-0` for
    /// `-0.5 <= x <= -0`. `x - floor(x)` is exact, so no double rounding.
    #[inline]
    #[must_use]
    pub fn round(x: f64) -> f64 {
        if !x.is_finite() || x == 0.0 {
            return x;
        }
        let r = x.floor();
        let out = if x - r >= 0.5 { r + 1.0 } else { r };
        if out == 0.0 && x < 0.0 { -0.0 } else { out }
    }

    /// `Math.sign(x)`: -1, -0, +0, 1 or NaN.
    #[inline]
    #[must_use]
    pub fn sign(x: f64) -> f64 {
        if x > 0.0 {
            1.0
        } else if x < 0.0 {
            -1.0
        } else {
            x
        }
    }

    /// V8's `Math.hypot(x, y)`: the larger magnitude times the square root of
    /// the Kahan-summed squares of both over it (`src/builtins/math.tq`). Only
    /// IEEE operations, so the same bits on every target; ∞ beats NaN.
    #[must_use]
    pub fn hypot(x: f64, y: f64) -> f64 {
        hypot_of(&[x, y])
    }

    /// V8's `Math.hypot(x, y, z)`, as [`hypot`].
    #[must_use]
    pub fn hypot3(x: f64, y: f64, z: f64) -> f64 {
        hypot_of(&[x, y, z])
    }

    /// V8's `Math.hypot` over `vs`, in their order.
    fn hypot_of(vs: &[f64]) -> f64 {
        let mut m = 0.0;
        let mut nan = false;
        for &v in vs {
            if v.is_nan() {
                nan = true;
            } else if v.abs() > m {
                m = v.abs();
            }
        }
        if m == f64::INFINITY {
            return f64::INFINITY;
        }
        if nan {
            return f64::NAN;
        }
        if m == 0.0 {
            return 0.0;
        }
        let (mut sum, mut comp) = (0.0_f64, 0.0_f64);
        for &v in vs {
            let n = v.abs() / m;
            let summand = n * n - comp;
            let pre = sum + summand;
            comp = (pre - sum) - summand;
            sum = pre;
        }
        sum.sqrt() * m
    }
}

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
