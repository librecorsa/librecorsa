# Track collider binary ABI (LCTG / LCTW v1)

The page builds a track's ground and wall colliders once (`TrackColliderQuery.toBuffers`,
`TrackWallQuery.toBuffers` in `src/lib/sim/f12026-car/TrackColliderQuery.ts`). These two wire formats carry those
buffers, spatial grids included, to the sim's WASM workers and to the native sidecar, so every side queries the same
triangles in the same cells. Nobody rebuilds a grid.

- TypeScript: `src/lib/sim/transport/track-codec.ts` (`encodeTrackCollider`, `decodeTrackCollider`,
  `encodeTrackWalls`, `decodeTrackWalls`). It has no DOM and no three.js, so it is worker-safe.
- Rust: `crates/lc-track` must decode the same bytes and refuse the same malformed input.
- Tests: `npx tsx src/lib/sim/transport/track-codec-test.ts`.

## Conventions

- All integers and floats are **little-endian**. `f32` and `f64` are IEEE 754. `+Infinity` is allowed only where
  stated.
- Every section starts on an **8-byte boundary** of the blob. Padding bytes are **zero**, and a decoder refuses
  non-zero padding.
- The blob ends exactly at the padded end of its last section. A decoder refuses trailing bytes and any section that
  runs past the end.
- A section's element count comes from the header. Sections are stored back to back in the order listed, each padded
  to 8 bytes. An empty section takes 0 bytes.
- `reserved` fields and unknown flag bits must be zero. A decoder refuses them otherwise.
- **Cell size.** Both grids use square cells of `CELL_SIZE_M = 4` m (`TrackColliderQuery.ts`). The size is not on the
  wire: changing it means a new version.
- **Overflow.** `nx·nz`, `triCount·9`, `segmentCount·6`, section byte sizes and the sum of `nameLen` can pass `u32`.
  A Rust decoder computes them in `u64` with checked arithmetic, then compares them with the blob's length.

## Surface kind codes (`u8`)

| Code | Kind |
|---:|---|
| 0 | road |
| 1 | kerb |
| 2 | sausage |
| 3 | runoff |
| 4 | pitlane |
| 5 | grass |
| 6 | gravel |

Any other code is refused.

## LCTG v1: ground (`TrackColliderBuffers`)

### Header (64 bytes, offset 0)

| Offset | Type | Field | Notes |
|---:|---|---|---|
| 0 | u32 | magic | `0x4754434c` (the bytes `L C T G`) |
| 4 | u32 | version | 1 |
| 8 | f64 | minX | grid origin x (m). Must be finite |
| 16 | f64 | minZ | grid origin z (m). Must be finite |
| 24 | u32 | nx | grid cells along x |
| 28 | u32 | nz | grid cells along z |
| 32 | u32 | flags | bit 0 `fitted`. Other bits must be 0 |
| 36 | u32 | layerCount | at most 255, since a triangle's layer is a `u8` |
| 40 | u32 | triCount | `tris.length / 9` |
| 44 | u32 | uvFloatCount | `triUV.length` |
| 48 | u32 | cellStartLen | `cellStart.length` |
| 52 | u32 | cellTrisLen | `cellTris.length` |
| 56 | u32 | cellSplitLen | `cellSplit.length`, which equals `cellSplitK.length` |
| 60 | u32 | reserved | 0 |

### Layer table (`layerCount` × 64 bytes, offset 64)

Record `i` starts at `64 + 64·i`.

| Offset | Type | Field | Notes |
|---:|---|---|---|
| 0 | u8 | surfaceCode | see the table above |
| 1 | u8 | flags | see the bits below |
| 2 | u16 | pad | 0 |
| 4 | f32 | grip | |
| 8 | f32 | friction | `SurfaceProps.friction` |
| 12 | f32 | wetFriction | |
| 16 | f32 | rollingResistance | |
| 20 | f32 | bumpHeightM | |
| 24 | f32 | bumpLengthM | |
| 28 | f32 | bumpRise | |
| 32 | f32 | vibration | |
| 36 | f32 | maxRiseM | finite or `+Infinity` (no limit) |
| 40 | f32 | uvScaleM | 0 means the layer has no ripple |
| 44 | u32 | nameOffset | byte offset into the `layerNamesUtf8` section |
| 48 | u32 | nameLen | name length in bytes (UTF-8, may be 0) |
| 52 | u8[12] | pad | 0 |

Layer `flags` bits:

| Bit | Mask | Field |
|---:|---:|---|
| 0 | 0x01 | isRoadCollider |
| 1 | 0x02 | tagged |
| 2 | 0x04 | drivable |
| 3 | 0x08 | override |
| 4 | 0x10 | fallback |
| 5 | 0x20 | `props.validTrack` |
| 6–7 | | must be 0 |

Every layer float is finite, except `maxRiseM`, which may also be `+Infinity`. NaN and `−Infinity` are refused by
the encoder and the decoder.

`override` and `fallback` are optional on the TypeScript layer. A decoder sets them only when the bit is on.

**Precision.** The layer's surface numbers are `f32` on the wire. A decoded layer holds `Math.fround` of the page's
`f64` value, and that is the value every consumer should use. On Istanbul Park, at 100 points round the lap, the
ground height moved by at most 1.5 µm against the page's `f64` layers, with the same hit, surface and source at every
point. Geometry and grids are bit-exact.

### Sections (offset `64 + 64·layerCount`, each 8-byte aligned)

| # | Section | Type | Count |
|---:|---|---|---|
| 1 | tris | f32 | `triCount·9`: per triangle, vertices a, b, c as x, y, z |
| 2 | triLayer | u8 | `triCount` |
| 3 | triUVAt | i32 | `triCount`: index of the triangle's 6 UV floats in `triUV`, or −1 (no UVs) |
| 4 | triUV | f32 | `uvFloatCount` |
| 5 | triNormal | f32 | `triCount·3` |
| 6 | triVertNormal | f32 | `triCount·9` |
| 7 | cellStart | u32 | `cellStartLen` |
| 8 | cellTris | u32 | `cellTrisLen` |
| 9 | cellSplit | i32 | `cellSplitLen` |
| 10 | cellSplitK | u8 | `cellSplitLen` |
| 11 | layerNamesUtf8 | u8 | sum of all `nameLen` |

Section `n+1` starts at `align8(start(n) + count(n)·size(n))`. The blob's length is `align8(end of section 11)`.

A triangle's 6 UV floats are `u_a, v_a, u_b, v_b, u_c, v_c`, for its vertices a, b, c in `tris` order. Its normal is
`triNormal[3t .. 3t+3)` (x, y, z), and its vertex normals are `triVertNormal[9t .. 9t+9)` (a, b, c, each x, y, z).

### Grid semantics

The grid is CSR, as `TrackColliderQuery` uses it.

- A query point's grid coordinates are `fx = (x − minX) / CELL_SIZE_M` and `fz = (z − minZ) / CELL_SIZE_M`. A
  point with `fx < 0`, `fz < 0`, `fx ≥ nx` or `fz ≥ nz` is off the grid and has no ground. Otherwise `cx = floor(fx)`,
  `cz = floor(fz)`, and the cell is `c = cz·nx + cx`.
- `cellSplit` has exactly `nx·nz` entries, one per grid cell. An entry is −1 (with `cellSplitK[c] = 0`), or the first
  of the `k × k` finer cells the cell is split into, with `k = cellSplitK[c] ≥ 2`.
- In a split cell, the point's finer cell is
  `cellSplit[c] + min(k − 1, floor((fz − cz)·k))·k + min(k − 1, floor((fx − cx)·k))`.
- The finer cells follow the grid's own `nx·nz` cells in `cellStart`, in the order of the cells they split. The first
  split starts at `nx·nz`, and each next one starts right after the previous one's `k²` cells.
  So `cellStartLen = nx·nz + Σ k² + 1`.
- A cell's (or finer cell's) triangles are `cellTris[cellStart[c] .. cellStart[c+1])`, in build order. A split cell's
  own range is empty.

### Decoder validation

A decoder refuses:
- a bad magic or an unsupported version;
- a truncated header, layer table or section, or trailing bytes;
- a bad surface code, unknown flag bits, or non-zero padding or reserved fields;
- a non-finite grid origin;
- a name whose `nameOffset + nameLen` lies outside the name bytes, or that is not valid UTF-8;
- any `triLayer ≥ layerCount`;
- any `triUVAt` other than −1 whose 6 floats run past `triUV`;
- a `cellStart` that does not start at 0, decreases, or does not end at `cellTrisLen`;
- any `cellTris` value ≥ `triCount`;
- a `cellSplitLen` other than `nx·nz`;
- a split out of the order above, a split with `k < 2`, or an unsplit cell with `k ≠ 0`;
- a `cellStartLen` other than `nx·nz + Σ k² + 1`.

## LCTW v1: walls (`TrackWallBuffers`)

### Header (48 bytes, offset 0)

| Offset | Type | Field | Notes |
|---:|---|---|---|
| 0 | u32 | magic | `0x5754434c` (the bytes `L C T W`) |
| 4 | u32 | version | 1 |
| 8 | f64 | minX | finite |
| 16 | f64 | minZ | finite |
| 24 | u32 | nx | |
| 28 | u32 | nz | |
| 32 | u32 | segmentCount | `segments.length / 6` |
| 36 | u32 | cellStartLen | |
| 40 | u32 | cellSegsLen | |
| 44 | u32 | reserved | 0 |

### Sections (offset 48, each 8-byte aligned)

| # | Section | Type | Count |
|---:|---|---|---|
| 1 | segments | f32 | `segmentCount·6`: per segment `ax, az, bx, bz, yMin, yMax` (`WALL_SEGMENT_STRIDE`) |
| 2 | cellStart | u32 | `cellStartLen` |
| 3 | cellSegs | u32 | `cellSegsLen` |

The wall grid has exactly `nx·nz` cells and no splits, so `cellStartLen = nx·nz + 1`. A segment is listed in every
cell its XZ box overlaps. To look up a point, clamp `floor((x − minX) / CELL_SIZE_M)` to `[0, nx − 1]`, and the same
for z.

A track with no walls is valid. `TrackWallQuery` builds it as a 1 × 1 grid at the origin, with `cellStart = [0, 0]`
and no segments.

A decoder refuses:
- a bad magic, an unsupported version, a truncated header or section, or trailing bytes;
- non-zero padding or reserved fields;
- a non-finite origin;
- a `cellStartLen` other than `nx·nz + 1`;
- a `cellStart` that does not start at 0, decreases, or does not end at `cellSegsLen`;
- any `cellSegs` value ≥ `segmentCount`.

## Measured sizes

On Istanbul Park, with the colliders built as `verify-collider-buffers.ts` builds them:
- **Ground:** 65,320 triangles, 6 layers and 2 split cells give an LCTG of 8.56 MB.
- **Walls:** 2,166 wall segments give an LCTW of 619 kB.
