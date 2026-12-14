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

#![deny(clippy::disallowed_methods)]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod abi;
pub mod config;
pub mod kernels;
pub mod lut;
pub mod setup_wire;

#[cfg(test)]
mod tests {
    #[test]
    fn smoke() {
        assert_eq!(crate::abi::ABI_MAGIC.to_be_bytes(), *b"LCV4");
    }
}
