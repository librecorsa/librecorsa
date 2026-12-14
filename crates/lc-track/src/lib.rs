//! Track surfaces, the ground under a tyre and the road's evolution over a
//! session, for the physics kernel:
//!
//! - [`surfaces`]: the surface table, plough drag, kerb profile and ripple.
//! - [`ground`]: [`GroundHit`], the [`GroundQuery`] trait and [`FlatGroundQuery`].
//!
//! Ported line by line from the TypeScript sim (`src/lib/sim/`). `no_std` without `alloc`:
//! nothing here can touch the heap. Transcendentals come from `lc_math::det64`.

#![cfg_attr(not(test), no_std)]
#![deny(clippy::disallowed_methods)]
#![deny(unsafe_code)]

pub mod ground;
pub mod num;
pub mod surfaces;

pub use ground::{FlatGroundQuery, GroundHit, GroundQuery};
pub use surfaces::{DEFAULT_SURFACE_TABLE, SurfaceKind, SurfaceProps, SurfaceTable};

/// Crate name, for smoke tests and diagnostics.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");

#[cfg(test)]
mod tests {
    #[test]
    fn smoke() {
        assert_eq!(super::CRATE_NAME, "lc-track");
    }
}
