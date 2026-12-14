//! Physics V4 stability kernels for the 2 kHz substep (`dt = 0.0005 s`).
//!
//! Each kernel is a closed-form or fixed-iteration solve in `f64`, with every
//! transcendental routed through `lc_math::det64`, so results are bit-identical
//! across native and wasm32 targets.

pub mod driveline;
pub mod inerter;
pub mod kinematics;
pub mod relaxation;

/// Player-car substep, seconds (500 Hz × 4).
pub const SUBSTEP_DT_S: f64 = crate::abi::FIXED_DT_S / crate::abi::PLAYER_SUBSTEPS as f64;
