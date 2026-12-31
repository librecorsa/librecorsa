//! A circuit's ground collider: the triangles of its road collider and tagged
//! surfaces in a uniform 4 m XZ grid, dense cells split into finer ones. Port of
//! the query side of `TrackColliderQuery` (`src/lib/sim/f12026-car/TrackColliderQuery.ts`);
//! the build from a track mesh stays on the page, which hands the result over as
//! an LCTG blob ([`TrackColliderQuery::from_lctg_bytes`]).
//!
//! Queries are vertical rays answered from the grid: a cell lookup, then 2D
//! barycentric tests over the cell's triangles in build order. Each point keeps
//! its highest road-collider, raised (kerb, sausage), any, drivable, overriding
//! and fallback candidate plus up to [`MAX_TAGS`] tagged surfaces, all on the
//! stack, and [`TrackColliderQuery::resolve`] picks the contact from them as the
//! TS does. Queries take `&self` and touch no heap.

use alloc::string::String;
use alloc::vec::Vec;
use core::f64::consts::PI;
use core::fmt;

use crate::codec::{self, TrackCodecError};
use crate::ground::{GROUND_QUERY_MANY_MAX, GroundHit, GroundQuery};
use crate::num::{floor, hypot3, max, min};
use crate::surfaces::{SurfaceKind, SurfaceProps, surface_ripple_m};
use lc_math::det64::sin;

/// Grid cell size (m). Not on the wire: changing it is a new LCTG version.
pub const CELL_SIZE_M: f64 = 4.0;
/// A tagged surface within this of the contact height names it (m).
pub const SURFACE_MATCH_M: f64 = 0.05;
/// Margin of `query_many`'s triangle box test (m).
pub const TRI_BOX_MARGIN_M: f64 = 1e-3;
/// Tagged surfaces kept per point to classify its contact.
pub const MAX_TAGS: usize = 32;
/// Drivable ground more than this over an overriding layer is a level of its own (m).
pub const OVERRIDE_REACH_M: f64 = 1.0;
/// A fallback layer is the ground where there is none within this under it (m).
pub const FALLBACK_OVER_M: f64 = 1.0;
/// `GroundHit::source` of every hit from a track collider; the TS `source` (the
/// node name) is [`TrackColliderQuery::layer_name`] of the hit's `layer_idx`.
pub const SOURCE_TRACK_COLLIDER: &str = "track_collider";
/// The pit road margin's layer name (track-colliders.ts `buildPitRoad`).
pub const PIT_MARGIN_SOURCE: &str = "Track_Surface_Pitlane_Margin";

const CAND_ROAD: usize = 0;
const CAND_RAISED: usize = 1;
const CAND_ANY: usize = 2;
const CAND_DRIVE: usize = 3;
const CAND_OVERRIDE: usize = 4;
const CAND_FALLBACK: usize = 5;
const CAND_SLOTS: usize = 6;
/// No triangle (the TS −1). A triangle index is below the u32 triangle count, so never this.
const NO_TRI: u32 = u32::MAX;

/// Kerbs and sausages: allowed to raise the contact above the road collider.
const fn is_raised(s: SurfaceKind) -> bool {
    matches!(s, SurfaceKind::Kerb | SurfaceKind::Sausage)
}

/// A collider layer's surface tags (the TS `Layer` / `ColliderLayerData`).
#[derive(Clone, Debug, PartialEq)]
pub struct ColliderLayer {
    /// The node's name (the TS hit's `source`).
    pub name: String,
    /// Road collider: provides height but only default tags.
    pub is_road_collider: bool,
    pub surface: SurfaceKind,
    pub grip: f64,
    pub props: SurfaceProps,
    /// Explicitly tagged with `userData.surface`.
    pub tagged: bool,
    /// A swept drivable surface.
    pub drivable: bool,
    /// Metres along the surface per texture u; 0 when the layer has no ripple.
    pub uv_scale_m: f64,
    /// `override`: the ground wherever it lies.
    pub override_ground: bool,
    /// `fallback`: ground only where there is no other.
    pub fallback_ground: bool,
}

/// One point's scan: its best candidate per slot (height, triangle, barycentric
/// u, v) and its tagged surfaces. The TS keeps these on the instance; here they
/// live on the caller's stack.
#[derive(Clone, Copy)]
struct Cands {
    h: [f64; CAND_SLOTS],
    t: [u32; CAND_SLOTS],
    u: [f64; CAND_SLOTS],
    v: [f64; CAND_SLOTS],
    tag_count: usize,
    tag_h: [f64; MAX_TAGS],
    tag_t: [u32; MAX_TAGS],
}

impl Cands {
    /// `clearCandidates`.
    const CLEAR: Self = Self {
        h: [f64::NEG_INFINITY; CAND_SLOTS],
        t: [NO_TRI; CAND_SLOTS],
        u: [0.0; CAND_SLOTS],
        v: [0.0; CAND_SLOTS],
        tag_count: 0,
        tag_h: [0.0; MAX_TAGS],
        tag_t: [0; MAX_TAGS],
    };

    fn set(&mut self, slot: usize, t: u32, u: f64, v: f64, h: f64) {
        self.h[slot] = h;
        self.t[slot] = t;
        self.u[slot] = u;
        self.v[slot] = v;
    }
}

/// A track's ground collider, decoded from LCTG. See the module notes.
#[derive(Clone)]
pub struct TrackColliderQuery {
    /// 9 floats per triangle: a, b, c as x, y, z.
    pub(crate) tris: Vec<f32>,
    pub(crate) tri_layer: Vec<u8>,
    /// Per triangle, its 6 UV floats' offset into `tri_uv`, or −1.
    pub(crate) tri_uv_at: Vec<i32>,
    pub(crate) tri_uv: Vec<f32>,
    /// Unit face normals, 3 floats each (carried, not read by queries).
    pub(crate) tri_normal: Vec<f32>,
    /// Smooth vertex normals, 9 floats each.
    pub(crate) tri_vert_normal: Vec<f32>,
    pub(crate) layers: Vec<ColliderLayer>,
    pub(crate) min_x: f64,
    pub(crate) min_z: f64,
    pub(crate) nx: u32,
    pub(crate) nz: u32,
    /// CSR: cell c's triangles are `cell_tris[cell_start[c]..cell_start[c + 1]]`;
    /// the finer cells of split ones follow the grid's own.
    pub(crate) cell_start: Vec<u32>,
    pub(crate) cell_tris: Vec<u32>,
    /// Per grid cell: −1, or its first finer cell (`cell_split_k` holds k).
    pub(crate) cell_split: Vec<i32>,
    pub(crate) cell_split_k: Vec<u8>,
    /// The surfaces were fitted to the road (`conformSurfaces`).
    pub(crate) fitted: bool,
}

impl fmt::Debug for TrackColliderQuery {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TrackColliderQuery")
            .field("triangles", &self.triangle_count())
            .field("layers", &self.layers.len())
            .field("grid", &(self.nx, self.nz))
            .field("origin", &(self.min_x, self.min_z))
            .field("fitted", &self.fitted)
            .finish_non_exhaustive()
    }
}

impl TrackColliderQuery {
    /// Decodes an LCTG v1 blob (`TrackColliderQuery.fromBuffers(decodeTrackCollider(bytes))`).
    ///
    /// # Errors
    /// A malformed or unsupported blob, refused as the TS decoder refuses it.
    pub fn from_lctg_bytes(bytes: &[u8]) -> Result<Self, TrackCodecError> {
        codec::decode_lctg(bytes)
    }

    /// The same collider from a blob's head and its arrays, taken over without a copy ([`codec::decode_parts`]).
    ///
    /// # Errors
    /// What `from_lctg_bytes` refuses, and an array of another length than the head says.
    pub fn from_parts(head: &[u8], parts: codec::ColliderParts) -> Result<Self, TrackCodecError> {
        codec::decode_parts(head, parts)
    }

    #[must_use]
    pub fn triangle_count(&self) -> usize {
        self.tri_layer.len()
    }

    #[must_use]
    pub fn layers(&self) -> &[ColliderLayer] {
        &self.layers
    }

    /// The node name of layer `idx` (a hit's `layer_idx`): the TS hit's `source`.
    #[must_use]
    pub fn layer_name(&self, idx: u16) -> Option<&str> {
        self.layers.get(usize::from(idx)).map(|l| l.name.as_str())
    }

    #[must_use]
    pub fn fitted(&self) -> bool {
        self.fitted
    }

    /// Grid origin (m) and cells along x and z.
    #[must_use]
    pub fn grid(&self) -> (f64, f64, u32, u32) {
        (self.min_x, self.min_z, self.nx, self.nz)
    }

    /// `cellSplit`: per grid cell, −1 or its first finer cell, and k.
    #[must_use]
    pub fn cell_splits(&self) -> (&[i32], &[u8]) {
        (&self.cell_split, &self.cell_split_k)
    }

    #[must_use]
    pub fn tri_normal(&self, t: usize) -> [f32; 3] {
        [self.tri_normal[t * 3], self.tri_normal[t * 3 + 1], self.tri_normal[t * 3 + 2]]
    }

    /// `cellAt`: the grid cell of (x, z), or its finer cell in a split one; `None`
    /// off the grid (and for a NaN coordinate, which finds nothing in the TS).
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    fn cell_at(&self, x: f64, z: f64) -> Option<usize> {
        let fx = (x - self.min_x) / CELL_SIZE_M;
        let fz = (z - self.min_z) / CELL_SIZE_M;
        if !(fx >= 0.0 && fz >= 0.0 && fx < f64::from(self.nx) && fz < f64::from(self.nz)) {
            return None;
        }
        let cx = floor(fx);
        let cz = floor(fz);
        // In [0, nx) and [0, nz): exact as integers
        let cell = cz as usize * self.nx as usize + cx as usize;
        let first = self.cell_split[cell];
        if first < 0 {
            return Some(cell);
        }
        let kf = f64::from(self.cell_split_k[cell]);
        let k = usize::from(self.cell_split_k[cell]);
        let sz = min(kf - 1.0, floor((fz - cz) * kf)) as usize;
        let sx = min(kf - 1.0, floor((fx - cx) * kf)) as usize;
        Some(first as usize + sz * k + sx)
    }

    /// Point over triangle `t` (barycentric u, v) at height `h`: `addCandidate`.
    fn add_candidate(&self, c: &mut Cands, t: u32, u: f64, v: f64, h: f64) {
        let layer = &self.layers[usize::from(self.tri_layer[t as usize])];
        if layer.fallback_ground {
            if h > c.h[CAND_FALLBACK] {
                c.set(CAND_FALLBACK, t, u, v, h);
            }
            return;
        }
        if layer.override_ground && h > c.h[CAND_OVERRIDE] {
            c.set(CAND_OVERRIDE, t, u, v, h);
        }
        if layer.is_road_collider {
            if h > c.h[CAND_ROAD] {
                c.set(CAND_ROAD, t, u, v, h);
            }
            return;
        }
        if is_raised(layer.surface) && h > c.h[CAND_RAISED] {
            c.set(CAND_RAISED, t, u, v, h);
        }
        if h > c.h[CAND_ANY] {
            c.set(CAND_ANY, t, u, v, h);
        }
        if layer.drivable && h > c.h[CAND_DRIVE] {
            c.set(CAND_DRIVE, t, u, v, h);
        }
        if layer.tagged && c.tag_count < MAX_TAGS {
            c.tag_h[c.tag_count] = h;
            c.tag_t[c.tag_count] = t;
            c.tag_count += 1;
        }
    }

    /// The triangle's corners a, b, c as f64 (the TS reads a `Float32Array`).
    fn corner(&self, o: usize) -> f64 {
        f64::from(self.tris[o])
    }

    /// The single-point scan of `query`: every triangle of the point's cell under
    /// `probe_y`, in the cell's order. False off the grid.
    fn scan(&self, x: f64, z: f64, probe_y: f64, c: &mut Cands) -> bool {
        let Some(cell) = self.cell_at(x, z) else { return false };
        *c = Cands::CLEAR;
        for k in self.cell_start[cell] as usize..self.cell_start[cell + 1] as usize {
            let t = self.cell_tris[k];
            let o = t as usize * 9;
            let ax = self.corner(o);
            let az = self.corner(o + 2);
            let v0x = self.corner(o + 3) - ax;
            let v0z = self.corner(o + 5) - az;
            let v1x = self.corner(o + 6) - ax;
            let v1z = self.corner(o + 8) - az;
            let px = x - ax;
            let pz = z - az;
            let den = v0x * v1z - v1x * v0z;
            if den.abs() < 1e-12 {
                continue;
            }
            let u = (px * v1z - v1x * pz) / den;
            let v = (v0x * pz - px * v0z) / den;
            if u < -1e-6 || v < -1e-6 || u + v > 1.0 + 1e-6 {
                continue;
            }
            let ay = self.corner(o + 1);
            let h = ay + u * (self.corner(o + 4) - ay) + v * (self.corner(o + 7) - ay);
            if h > probe_y {
                continue;
            }
            self.add_candidate(c, t, u, v, h);
        }
        true
    }

    /// `rippleAt`: the ripple of triangle `t`'s surface at barycentric (u, v), m.
    #[allow(clippy::neg_cmp_op_on_partial_ord)]
    fn ripple_at(&self, t: u32, bu: f64, bv: f64) -> f64 {
        let layer = &self.layers[usize::from(self.tri_layer[t as usize])];
        let uo = self.tri_uv_at[t as usize];
        if !(layer.uv_scale_m > 0.0) || uo < 0 {
            return 0.0;
        }
        #[allow(clippy::cast_sign_loss)]
        let uo = uo as usize;
        let uv = |i: usize| f64::from(self.tri_uv[uo + i]);
        let bw = 1.0 - bu - bv;
        let u = bw * uv(0) + bu * uv(2) + bv * uv(4);
        let v = bw * uv(1) + bu * uv(3) + bv * uv(5);
        surface_ripple_m(&layer.props, u * layer.uv_scale_m, sin(PI * min(1.0, max(0.0, v))))
    }

    /// `resolve`: the point's ground from its scanned candidates, into `out`;
    /// false when it has none. Unless `full`, only the height is written. Without
    /// `raised`, kerbs and sausages are left out.
    #[allow(clippy::too_many_lines)]
    fn resolve(&self, c: &Cands, out: &mut GroundHit, full: bool, raised: bool) -> bool {
        let layer_of = |t: u32| &self.layers[usize::from(self.tri_layer[t as usize])];
        let (road_h, road_t) = (c.h[CAND_ROAD], c.t[CAND_ROAD]);
        let (raised_h, raised_t) = (c.h[CAND_RAISED], c.t[CAND_RAISED]);
        let drive_h = c.h[CAND_DRIVE];
        let drive_t = c.t[CAND_DRIVE];

        let mut base = None::<usize>;
        let mut base_h = f64::NEG_INFINITY;
        // Ground over the overriding layer by more than OVERRIDE_REACH_M is another level (a bridge over it): driven on
        let over_t = c.t[CAND_OVERRIDE];
        let top_h = max(if drive_t != NO_TRI { drive_h } else { f64::NEG_INFINITY }, if road_t != NO_TRI { road_h } else { f64::NEG_INFINITY });
        if over_t != NO_TRI && top_h <= c.h[CAND_OVERRIDE] + OVERRIDE_REACH_M {
            base = Some(CAND_OVERRIDE);
        } else if drive_t != NO_TRI && (road_t == NO_TRI || drive_h >= road_h - 0.5) {
            base = Some(CAND_DRIVE);
        } else if road_t != NO_TRI {
            base = Some(CAND_ROAD);
        }
        if let Some(b) = base {
            base_h = c.h[b];
        }
        // A fallback layer where there is no ground, or none near under it
        if c.t[CAND_FALLBACK] != NO_TRI && (base.is_none() || c.h[CAND_FALLBACK] > base_h + FALLBACK_OVER_M) {
            base = Some(CAND_FALLBACK);
            base_h = c.h[CAND_FALLBACK];
        }

        // (contact slot, contact height, normal slot)
        let (contact, mut contact_h, normal) = if let Some(b) = base {
            let match_m = if self.fitted { SURFACE_MATCH_M } else { 0.0 };
            if raised && raised_t != NO_TRI && raised_h >= base_h - match_m && raised_h <= base_h + 0.6 {
                let max_rise = layer_of(raised_t).props.max_rise_m;
                let h = min(max(base_h, raised_h), base_h + max_rise);
                let normal = if raised_h > base_h + max_rise + 0.01 { b } else { CAND_RAISED };
                (CAND_RAISED, h, normal)
            } else {
                (b, base_h, b)
            }
        } else if !raised {
            return false;
        } else if raised_t != NO_TRI {
            (CAND_RAISED, raised_h, CAND_RAISED)
        } else if c.t[CAND_ANY] != NO_TRI {
            (CAND_ANY, c.h[CAND_ANY], CAND_ANY)
        } else {
            return false;
        };
        let (contact_t, contact_u, contact_v) = (c.t[contact], c.u[contact], c.v[contact]);
        if !full {
            out.height = contact_h + self.ripple_at(contact_t, contact_u, contact_v);
            return true;
        }

        // Classify: the top-most tagged surface near the contact height (on fitted surfaces a kerb or sausage first),
        // else the contact layer itself
        let mut best_tag_t = NO_TRI;
        let mut best_tag_h = f64::NEG_INFINITY;
        let mut best_tag_raised = false;
        let contact_layer = layer_of(contact_t);
        if is_raised(contact_layer.surface) || contact_layer.override_ground {
            best_tag_t = contact_t;
        } else {
            for i in 0..c.tag_count {
                let th = c.tag_h[i];
                if (th - contact_h).abs() <= SURFACE_MATCH_M {
                    let is_r = self.fitted && is_raised(layer_of(c.tag_t[i]).surface);
                    if (is_r && !best_tag_raised) || (is_r == best_tag_raised && th > best_tag_h) {
                        best_tag_h = th;
                        best_tag_t = c.tag_t[i];
                        best_tag_raised = is_r;
                    }
                }
            }
        }
        let tag_t = if best_tag_t != NO_TRI { best_tag_t } else { contact_t };
        let tag_idx = self.tri_layer[tag_t as usize];
        let tag_layer = &self.layers[usize::from(tag_idx)];

        contact_h += self.ripple_at(contact_t, contact_u, contact_v);

        let (normal_t, normal_u, normal_v) = (c.t[normal], c.u[normal], c.v[normal]);
        let vo = normal_t as usize * 9;
        let vn = |i: usize| f64::from(self.tri_vert_normal[vo + i]);
        let w = 1.0 - normal_u - normal_v;
        let nx = w * vn(0) + normal_u * vn(3) + normal_v * vn(6);
        let ny = w * vn(1) + normal_u * vn(4) + normal_v * vn(7);
        let nz = w * vn(2) + normal_u * vn(5) + normal_v * vn(8);
        // `Math.hypot(...) || 1`: 0 and NaN both read as 1
        let len = hypot3(nx, ny, nz);
        let inv_len = 1.0 / if len == 0.0 || len.is_nan() { 1.0 } else { len };

        out.height = contact_h;
        out.nx = nx * inv_len;
        out.ny = ny * inv_len;
        out.nz = nz * inv_len;
        out.surface = tag_layer.surface;
        out.grip = tag_layer.grip;
        out.props = tag_layer.props;
        out.source = SOURCE_TRACK_COLLIDER;
        out.layer_idx = u16::from(tag_idx);
        true
    }
}

impl GroundQuery for TrackColliderQuery {
    /// The ground under (x, z), considering only surfaces at or below `probe_y`;
    /// false when nothing is underneath (airborne).
    fn query(&self, x: f64, z: f64, probe_y: f64, out: &mut GroundHit) -> bool {
        let mut c = Cands::CLEAR;
        self.scan(x, z, probe_y, &mut c) && self.resolve(&c, out, true, true)
    }

    /// `query`'s ground with the kerbs and sausages left out. As in the TS, `out`
    /// holds `query`'s answer when only a kerb is there (and false comes back).
    fn query_base(&self, x: f64, z: f64, probe_y: f64, out: &mut GroundHit) -> Option<bool> {
        let mut c = Cands::CLEAR;
        if !(self.scan(x, z, probe_y, &mut c) && self.resolve(&c, out, true, true)) {
            return Some(false);
        }
        Some(self.resolve(&c, out, true, false))
    }

    fn stateless(&self) -> bool {
        true
    }

    /// `queryMany`: up to [`GROUND_QUERY_MANY_MAX`] points, each answered exactly
    /// as `query` would; points in the same cell share one pass over its triangles.
    #[allow(clippy::similar_names)]
    fn query_many(&self, xs: &[f64], zs: &[f64], probe_y: f64, outs: &mut [GroundHit], full_count: usize) -> Option<u16> {
        const N: usize = GROUND_QUERY_MANY_MAX;
        let n = xs.len().min(zs.len()).min(outs.len()).min(N);
        let mut cells = [None::<usize>; N];
        let mut pending = 0u32;
        for i in 0..n {
            cells[i] = self.cell_at(xs[i], zs[i]);
            if cells[i].is_some() {
                pending |= 1 << i;
            }
        }
        let mut cands = [Cands::CLEAR; N];
        let mut slots = [0usize; N];
        let mut gx = [0.0f64; N];
        let mut gz = [0.0f64; N];
        let mut found = 0u16;
        while pending != 0 {
            // The points sharing the lowest pending point's cell, scanned together
            let cell = cells[pending.trailing_zeros() as usize];
            let mut m = 0;
            let (mut x0, mut x1, mut z0, mut z1) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
            for i in 0..n {
                if (pending >> i) & 1 != 0 && cells[i] == cell {
                    slots[m] = i;
                    gx[m] = xs[i];
                    gz[m] = zs[i];
                    x0 = min(x0, xs[i]);
                    x1 = max(x1, xs[i]);
                    z0 = min(z0, zs[i]);
                    z1 = max(z1, zs[i]);
                    m += 1;
                    pending &= !(1 << i);
                    cands[i] = Cands::CLEAR;
                }
            }
            let Some(cell) = cell else { continue };
            x0 -= TRI_BOX_MARGIN_M;
            x1 += TRI_BOX_MARGIN_M;
            z0 -= TRI_BOX_MARGIN_M;
            z1 += TRI_BOX_MARGIN_M;
            for k in self.cell_start[cell] as usize..self.cell_start[cell + 1] as usize {
                let t = self.cell_tris[k];
                let o = t as usize * 9;
                let (ax, az) = (self.corner(o), self.corner(o + 2));
                let (bx, bz) = (self.corner(o + 3), self.corner(o + 5));
                let (cx, cz) = (self.corner(o + 6), self.corner(o + 8));
                // Triangles clear of the whole group's box are skipped for every point at once
                if (ax > x1 && bx > x1 && cx > x1) || (ax < x0 && bx < x0 && cx < x0) || (az > z1 && bz > z1 && cz > z1) || (az < z0 && bz < z0 && cz < z0) {
                    continue;
                }
                let v0x = bx - ax;
                let v0z = bz - az;
                let v1x = cx - ax;
                let v1z = cz - az;
                let den = v0x * v1z - v1x * v0z;
                if den.abs() < 1e-12 {
                    continue;
                }
                for j in 0..m {
                    let px = gx[j] - ax;
                    let pz = gz[j] - az;
                    let u = (px * v1z - v1x * pz) / den;
                    let v = (v0x * pz - px * v0z) / den;
                    if u < -1e-6 || v < -1e-6 || u + v > 1.0 + 1e-6 {
                        continue;
                    }
                    let ay = self.corner(o + 1);
                    let h = ay + u * (self.corner(o + 4) - ay) + v * (self.corner(o + 7) - ay);
                    if h > probe_y {
                        continue;
                    }
                    self.add_candidate(&mut cands[slots[j]], t, u, v, h);
                }
            }
            for &p in &slots[..m] {
                if self.resolve(&cands[p], &mut outs[p], p < full_count, true) {
                    found |= 1 << p;
                }
            }
        }
        Some(found)
    }
}
