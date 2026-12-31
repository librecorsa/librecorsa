//! Track surfaces, the ground under a tyre and the road's evolution over a
//! session, for the physics kernel:
//!
//! - [`surfaces`]: the surface table, plough drag, kerb profile and ripple.
//! - [`ground`]: [`GroundHit`], the [`GroundQuery`] trait and [`FlatGroundQuery`].
//! - [`contact_patch`]: the 5-point enveloping contact patch.
//! - [`enveloping`]: the V4 tyre's 3 × 5 enveloping patch and its effective road plane.
//! - [`patch_load`]: tread-strip load shares and the overturning moment.
//! - [`evolution`]: the 256 × 5 rubber / marble / temperature grid and its
//!   64-sector flux for the renderer.
//! - [`asphalt_thermal`]: the V4 road's two-layer (skin / subsurface) asphalt temperature.
//! - [`codec`]: the LCTG / LCTW decoders for a track's collider blobs.
//! - [`collider`]: [`TrackColliderQuery`], the track's ground in a 4 m grid.
//! - [`walls`]: [`TrackWallQuery`], the barrier wall segments in a 4 m grid.
//!
//! Ported line by line from the TypeScript sim (`src/lib/sim/`), checked against
//! vectors the TS modules produced (`tests/oracle/`). `no_std` with `alloc`: only
//! the decoders allocate (the collider's arrays, once); every query runs on the
//! stack. Transcendentals come from `lc_math::det64`.

#![cfg_attr(not(test), no_std)]
#![deny(clippy::disallowed_methods)]
#![deny(unsafe_code)]

extern crate alloc;

pub mod asphalt_thermal;
pub mod codec;
pub mod collider;
pub mod contact_patch;
pub mod enveloping;
pub mod evolution;
pub mod ground;
pub mod num;
pub mod patch_load;
pub mod surfaces;
pub mod walls;

pub use asphalt_thermal::{AsphaltCell, AsphaltEnv, AsphaltParams, AsphaltThermalGrid};
pub use codec::{ColliderParts, TrackCodecError};
pub use collider::{ColliderLayer, TrackColliderQuery};
pub use contact_patch::{ContactPatch, query_contact_patch};
pub use enveloping::{EnvelopedContact, EnvelopingPatch3x5};
pub use evolution::{SectorFlux64, SurfaceGripPreset, TrackEvolution, TrackEvolutionSample, TrackEvolutionState};
pub use ground::{FlatGroundQuery, GroundHit, GroundQuery};
pub use surfaces::{DEFAULT_SURFACE_TABLE, SurfaceKind, SurfaceProps, SurfaceTable};
pub use walls::{TrackWallQuery, WALL_SEGMENT_STRIDE};

/// Crate name, for smoke tests and diagnostics.
pub const CRATE_NAME: &str = env!("CARGO_PKG_NAME");

#[cfg(test)]
mod tests {
    #[test]
    fn smoke() {
        assert_eq!(super::CRATE_NAME, "lc-track");
    }
}
