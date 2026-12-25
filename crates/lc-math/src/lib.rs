//! Deterministic math for the LibreCorsa physics kernel.
//!
//! Every function here returns the same bits on every target Rust supports with
//! IEEE 754 basic operations (x86-64 SSE2, aarch64, wasm32):
//!
//! - [`det64`]: `f64` transcendentals, correctly rounded to nearest by `fushimi::cr`.
//!   A correctly rounded result is a pure function of the input bits.
//! - [`det32`]: `f32` (and, with the `simd` feature, `f32x8`) transcendentals from
//!   `alice-det-math`, built from IEEE basic operations in a fixed order.
//! - [`Vec3`], [`Quat`], [`Mat3`]: `f64` linear algebra with a fixed evaluation order
//!   and no fused multiply-add.
//! - [`rodrigues_rotate`], [`sphere3_intersect`], [`relax_exp`]: kernel helpers for
//!   suspension kinematics and tyre contact lag.
//!
//! Std float transcendentals and `mul_add` are banned workspace-wide by `clippy.toml`.
//!
//! The crate source is `no_std`-clean without the `std` feature, but `fushimi`
//! links std itself, so builds still need a target with std (wasm32-unknown-unknown
//! and every desktop target have one).

#![cfg_attr(not(feature = "std"), no_std)]
#![deny(clippy::disallowed_methods)]
#![forbid(unsafe_code)]

mod canon;
pub mod det32;
pub mod det64;
mod geom;
mod golden;
mod mat3;
mod quat;
mod relax;
mod vec3;

pub use canon::{canonicalize_f32, canonicalize_f64, CANONICAL_NAN_F32_BITS, CANONICAL_NAN_F64_BITS};
pub use geom::{
    rodrigues_rotate, rodrigues_rotate_sc, sphere3_intersect, Sphere3Pair, SPHERE3_TANGENT_REL_EPS,
};
pub use golden::{
    determinism_golden_digest, determinism_golden_report, GoldenReport, GOLDEN_SEED, GOLDEN_VECTORS,
};
pub use mat3::Mat3;
pub use quat::Quat;
pub use relax::{relax_exp, relaxation_factor};
pub use vec3::Vec3;
