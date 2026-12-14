//! LibreCorsa Physics V4 simulation kernel.
//!
//! - [`abi`]: the shared binary ABI that the sim worker, the HUD and the native
//!   sidecar read and write through one `SharedArrayBuffer`.
//! - [`kernels`]: the 2 kHz stability kernels (suspension kinematics, heave
//!   inerter, driveline torsion and differential, contact-patch relaxation).
//! - [`lut`]: the piecewise-linear lookup table the TS `Lut` is.

#![deny(clippy::disallowed_methods)]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod abi;
pub mod kernels;
pub mod lut;

#[cfg(test)]
mod tests {
    #[test]
    fn smoke() {
        assert_eq!(crate::abi::ABI_MAGIC.to_be_bytes(), *b"LCV4");
    }
}
