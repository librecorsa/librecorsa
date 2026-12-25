//! Ground queries: "what is under this XZ point, at or below `probe_y`". Port of the
//! `GroundHit` / `GroundQuery` / `FlatGroundQuery` part of
//! `src/lib/sim/f12026-car/TrackColliderQuery.ts`.
//!
//! Queries take `&self`, so one ground can answer every car (Rayon) at once: a
//! ground that needs scratch space keeps it on the stack.

use crate::surfaces::{DEFAULT_SURFACE_TABLE, SurfaceKind, SurfaceProps};

/// Most points one [`GroundQuery::query_many`] answers: a 3 × 5 contact patch
/// fits. (The TS takes 8; its five-point patch fits both.)
pub const GROUND_QUERY_MANY_MAX: usize = 16;

/// [`GroundHit::layer_idx`] of a hit that names no collider layer (an analytic
/// ground such as [`FlatGroundQuery`]).
pub const LAYER_NONE: u16 = u16::MAX;

/// `source` of a [`FlatGroundQuery`] hit.
pub const SOURCE_FLAT: &str = "flat";

/// What a query found. `Copy`, no heap: hot paths keep these on the stack.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GroundHit {
    /// Contact height (world Y, m).
    pub height: f64,
    /// Unit surface normal (world).
    pub nx: f64,
    pub ny: f64,
    pub nz: f64,
    pub surface: SurfaceKind,
    /// The surface's grip (`userData.grip`, or its table friction).
    pub grip: f64,
    /// The surface's entry in the track's surface table.
    pub props: SurfaceProps,
    /// What answered (e.g. [`SOURCE_FLAT`]). A ground of named layers leaves
    /// the node name (the TS `source`) to look up from `layer_idx`.
    pub source: &'static str,
    /// The collider layer the surface tags came from, or [`LAYER_NONE`]. An index
    /// rather than a name keeps the hit `Copy` and off the heap.
    pub layer_idx: u16,
}

impl Default for GroundHit {
    /// `createGroundHit()`.
    fn default() -> Self {
        Self {
            height: 0.0,
            nx: 0.0,
            ny: 1.0,
            nz: 0.0,
            surface: SurfaceKind::Road,
            grip: 1.0,
            props: DEFAULT_SURFACE_TABLE.0[SurfaceKind::Road as usize],
            source: "",
            layer_idx: LAYER_NONE,
        }
    }
}

/// Anything that can answer "what is under this XZ point, at or below `probe_y`".
pub trait GroundQuery {
    /// Writes the ground under (x, z) into `out`; false (and `out` left as it
    /// was) when there is none at or below `probe_y`.
    fn query(&self, x: f64, z: f64, probe_y: f64, out: &mut GroundHit) -> bool;

    /// The ground with the kerbs left out (what a kerb stands on). `None` when the
    /// ground cannot say (the TS optional `queryBase` is absent).
    fn query_base(&self, _x: f64, _z: f64, _probe_y: f64, _out: &mut GroundHit) -> Option<bool> {
        None
    }

    /// A smooth analytic surface with nothing for a contact patch to envelope:
    /// tyres probe it at their centre alone.
    fn smooth(&self) -> bool {
        false
    }

    /// `query` answers from the point alone, never from earlier queries.
    fn stateless(&self) -> bool {
        false
    }

    /// Whether the road's micro-texture (`lc_sim::road_texture`, and a circuit's slab profile) lies on this ground under
    /// the tyres and the plank. Every ground the game drives on has it; a test rig's ideal plank (a flat-track tyre
    /// tester's belt) says no.
    fn micro_texture(&self) -> bool {
        true
    }

    /// `query` for up to [`GROUND_QUERY_MANY_MAX`] nearby points at once, for a
    /// ground that can share work between them: `min(xs, zs, outs)` points, at
    /// most [`GROUND_QUERY_MANY_MAX`]. Bit i of the mask is set when point i has
    /// ground (in `outs[i]`); points from `full_count` on may get only their
    /// height. `None` when the ground has no such query (the TS optional
    /// `queryMany` is absent): callers then query point by point.
    fn query_many(&self, _xs: &[f64], _zs: &[f64], _probe_y: f64, _outs: &mut [GroundHit], _full_count: usize) -> Option<u16> {
        None
    }
}

/// Infinite flat ground (tests, garage).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FlatGroundQuery {
    pub height: f64,
    pub surface: SurfaceKind,
    pub grip: f64,
}

impl FlatGroundQuery {
    /// Road at `height`, with the road's table friction as its grip.
    #[must_use]
    pub const fn new(height: f64) -> Self {
        Self::with_surface(height, SurfaceKind::Road)
    }

    /// `surface` at `height`, with that surface's table friction as its grip.
    #[must_use]
    pub const fn with_surface(height: f64, surface: SurfaceKind) -> Self {
        Self { height, surface, grip: DEFAULT_SURFACE_TABLE.0[surface as usize].friction }
    }
}

impl Default for FlatGroundQuery {
    fn default() -> Self {
        Self::new(0.0)
    }
}

impl GroundQuery for FlatGroundQuery {
    fn query(&self, _x: f64, _z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
        if self.height > probe_y {
            return false;
        }
        out.height = self.height;
        out.nx = 0.0;
        out.ny = 1.0;
        out.nz = 0.0;
        out.surface = self.surface;
        out.grip = self.grip;
        out.props = DEFAULT_SURFACE_TABLE.0[self.surface as usize];
        out.source = SOURCE_FLAT;
        out.layer_idx = LAYER_NONE;
        true
    }

    fn smooth(&self) -> bool {
        true
    }

    fn stateless(&self) -> bool {
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flat_ground_answers_below_the_probe_only() {
        let g = FlatGroundQuery::with_surface(1.5, SurfaceKind::Grass);
        let mut h = GroundHit::default();
        assert!(!g.query(3.0, 4.0, 1.0, &mut h));
        assert_eq!(h, GroundHit::default(), "a miss leaves the hit alone");
        assert!(g.query(3.0, 4.0, 1.5, &mut h));
        assert_eq!((h.height, h.nx, h.ny, h.nz, h.surface, h.grip, h.source, h.layer_idx), (1.5, 0.0, 1.0, 0.0, SurfaceKind::Grass, 0.6, "flat", LAYER_NONE));
        assert_eq!(h.props, DEFAULT_SURFACE_TABLE[SurfaceKind::Grass]);
        assert!(g.smooth() && g.stateless());
        assert_eq!(g.query_base(0.0, 0.0, 9.0, &mut h), None);
        assert_eq!(g.query_many(&[0.0], &[0.0], 9.0, core::slice::from_mut(&mut h), 1), None);
    }
}
