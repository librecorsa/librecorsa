//! A circuit's barrier walls: vertical 2D segments (XZ footprint and height
//! range) in a uniform 4 m XZ grid. Port of the query side of `TrackWallQuery`
//! (`src/lib/sim/f12026-car/TrackColliderQuery.ts`), decoded from an LCTW blob.

use alloc::vec::Vec;
use core::fmt;

use crate::codec::{self, TrackCodecError};
use crate::collider::CELL_SIZE_M;
use crate::num::{floor, max, min};

/// Floats per wall segment: ax, az, bx, bz, yMin, yMax.
pub const WALL_SEGMENT_STRIDE: usize = 6;

/// A track's barrier walls, decoded from LCTW.
#[derive(Clone)]
pub struct TrackWallQuery {
    /// [`WALL_SEGMENT_STRIDE`] floats per segment.
    pub(crate) segments: Vec<f32>,
    pub(crate) segment_count: usize,
    pub(crate) min_x: f64,
    pub(crate) min_z: f64,
    pub(crate) nx: u32,
    pub(crate) nz: u32,
    /// CSR: cell c lists `cell_segs[cell_start[c]..cell_start[c + 1]]`, each
    /// segment in every cell its XZ box overlaps.
    pub(crate) cell_start: Vec<u32>,
    pub(crate) cell_segs: Vec<u32>,
}

impl fmt::Debug for TrackWallQuery {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TrackWallQuery")
            .field("segments", &self.segment_count)
            .field("grid", &(self.nx, self.nz))
            .field("origin", &(self.min_x, self.min_z))
            .finish_non_exhaustive()
    }
}

impl TrackWallQuery {
    /// Decodes an LCTW v1 blob (`TrackWallQuery.fromBuffers(decodeTrackWalls(bytes))`).
    ///
    /// # Errors
    /// A malformed or unsupported blob, refused as the TS decoder refuses it.
    pub fn from_lctw_bytes(bytes: &[u8]) -> Result<Self, TrackCodecError> {
        codec::decode_lctw(bytes)
    }

    /// [`WALL_SEGMENT_STRIDE`] floats per segment.
    #[must_use]
    pub fn segments(&self) -> &[f32] {
        &self.segments
    }

    #[must_use]
    pub fn segment_count(&self) -> usize {
        self.segment_count
    }

    /// Grid origin (m) and cells along x and z.
    #[must_use]
    pub fn grid(&self) -> (f64, f64, u32, u32) {
        (self.min_x, self.min_z, self.nx, self.nz)
    }

    /// `near`: the ids of the segments passing within `radius` of (x, z), written
    /// to `out` in the order the TS finds them (cells row by row, each cell's
    /// list in order, a segment only where first met); returns how many, at most
    /// `out.len()`.
    ///
    /// The TS marks each segment it meets with a per-query stamp. Here a segment
    /// already written to `out` is skipped instead: the same answer (one that
    /// failed the distance test fails it again), with `&self` and no state.
    #[allow(clippy::cast_possible_truncation, clippy::cast_possible_wrap, clippy::cast_sign_loss)]
    pub fn near(&self, x: f64, z: f64, radius: f64, out: &mut [i32]) -> usize {
        if self.segment_count == 0 {
            return 0;
        }
        let s = &self.segments;
        let r2 = radius * radius;
        let cell = |v: f64, lo: f64, n: u32| min(f64::from(n) - 1.0, max(0.0, floor((v - lo) / CELL_SIZE_M)));
        let (cx0, cx1) = (cell(x - radius, self.min_x, self.nx), cell(x + radius, self.min_x, self.nx));
        let (cz0, cz1) = (cell(z - radius, self.min_z, self.nz), cell(z + radius, self.min_z, self.nz));
        // A NaN bound runs no loop in the TS
        if cx0.is_nan() || cx1.is_nan() || cz0.is_nan() || cz1.is_nan() {
            return 0;
        }
        let (cx0, cx1, cz0, cz1) = (cx0 as usize, cx1 as usize, cz0 as usize, cz1 as usize);
        let mut count = 0;
        for cz in cz0..=cz1 {
            for cx in cx0..=cx1 {
                let c = cz * self.nx as usize + cx;
                for &seg in &self.cell_segs[self.cell_start[c] as usize..self.cell_start[c + 1] as usize] {
                    let i = seg as usize;
                    let o = i * WALL_SEGMENT_STRIDE;
                    let ax = f64::from(s[o]);
                    let az = f64::from(s[o + 1]);
                    let dx = f64::from(s[o + 2]) - ax;
                    let dz = f64::from(s[o + 3]) - az;
                    let len2 = dx * dx + dz * dz;
                    let t = if len2 > 0.0 { min(1.0, max(0.0, ((x - ax) * dx + (z - az) * dz) / len2)) } else { 0.0 };
                    let ex = ax + t * dx - x;
                    let ez = az + t * dz - z;
                    if ex * ex + ez * ez > r2 {
                        continue;
                    }
                    // The id as an Int32Array stores it
                    let id = i as i32;
                    if out[..count].contains(&id) {
                        continue;
                    }
                    if count >= out.len() {
                        return count;
                    }
                    out[count] = id;
                    count += 1;
                }
            }
        }
        count
    }
}
