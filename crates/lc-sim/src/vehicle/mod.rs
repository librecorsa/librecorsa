//! `VehiclePhysics.ts`: the car's rigid body, wheels, tyres, drivetrain, aero
//! and heat, ported in parts.
//!
//! - [`aero`]: the wake as the car feels it, the wing and ride-height-map aero, the side force, the plank.
//! - [`contact`]: the contact patch under each wheel, its climb up a rise, and the barriers.
//! - [`controls`]: the driver's inputs, gear selection and shifts, and the flaps.
//! - [`math3d`]: `THREE.Vector3` / `THREE.Quaternion` in three's op order.
//! - [`config_ext`]: the `F12026CarConfig.ts` helpers the config module lacks.
//! - [`drivetrain`]: gears, the hybrid's delivery and energy bookkeeping, `solveDrivetrain`.
//! - [`engine_health`]: V4's over-rev and boiling damage, a blocked radiator.
//! - [`helpers`]: the module's pure helpers and constants.
//! - [`reset`]: a car placed on the road at rest or rolling, its springs settled.
//! - [`state`]: the `VehiclePhysics` struct, its constructor and state methods.
//! - [`substep`]: one rigid-body sub-step.
//! - [`step`]: the fixed step, its outer step and the outputs.
//! - [`thermal`]: tyre, brake, rim, gas and coolant heat.

pub mod aero;
pub mod body_ground;
pub mod config_ext;
pub mod contact;
pub mod controls;
pub mod drivetrain;
pub mod engine_health;
pub mod helpers;
pub mod math3d;
pub mod reset;
pub mod state;
pub mod step;
pub mod substep;
pub mod thermal;

pub use helpers::*;
pub use math3d::{EulerOrder, Quat, Vec3};
pub use state::*;

/// The outer fixed step (s): 500 Hz.
pub const FIXED_DT: f64 = 0.002;
/// Sub-steps per outer step (2 kHz).
pub const SUBSTEPS: usize = 4;
