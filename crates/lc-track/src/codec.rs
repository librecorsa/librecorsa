//! Decoders for a track's collider wire formats, LCTG v1 (ground) and LCTW v1
//! (walls): the bytes `src/lib/sim/transport/track-codec.ts` writes, laid out in
//! `docs/architecture/track-binary-abi.md`. They refuse what the TS decoder
//! refuses, check for check, and nothing more.
//!
//! Sizes from the header are worked out in `u64` with checked arithmetic and
//! compared with the blob's length before anything is allocated. Floats travel
//! as `f32` and are kept as such; a layer's surface numbers are widened to `f64`
//! (the TS `getFloat32`).

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;

use crate::collider::{ColliderLayer, TrackColliderQuery};
use crate::surfaces::{SurfaceKind, SurfaceProps};
use crate::walls::TrackWallQuery;

/// `LCTG` read as a little-endian u32.
pub const LCTG_MAGIC: u32 = 0x4754_434c;
/// `LCTW` read as a little-endian u32.
pub const LCTW_MAGIC: u32 = 0x5754_434c;
pub const LCTG_VERSION: u32 = 1;
pub const LCTW_VERSION: u32 = 1;
pub const LCTG_HEADER_BYTES: usize = 64;
pub const LCTG_LAYER_BYTES: usize = 64;
pub const LCTW_HEADER_BYTES: usize = 48;
pub const SECTION_ALIGN: u64 = 8;

/// LCTG header `flags`: the surfaces were fitted to the road.
pub const LCTG_FLAG_FITTED: u32 = 1;

/// Layer record `flags` bits.
pub mod layer_flag {
    pub const IS_ROAD_COLLIDER: u8 = 1 << 0;
    pub const TAGGED: u8 = 1 << 1;
    pub const DRIVABLE: u8 = 1 << 2;
    pub const OVERRIDE: u8 = 1 << 3;
    pub const FALLBACK: u8 = 1 << 4;
    pub const VALID_TRACK: u8 = 1 << 5;
    /// Every defined bit.
    pub const MASK: u8 = 0x3f;
}

/// A malformed or unsupported track blob. Each variant is one of the TS
/// decoder's refusals (`TrackCodecError` there).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TrackCodecError {
    TruncatedHeader { len: usize, need: usize },
    BadMagic(u32),
    UnsupportedVersion(u32),
    UnknownHeaderFlags(u32),
    ReservedNotZero,
    OriginNotFinite,
    TooManyLayers(u32),
    TruncatedLayerTable { layers: u32 },
    BadSurfaceCode { layer: usize, code: u8 },
    UnknownLayerFlags { layer: usize, flags: u8 },
    LayerPaddingNotZero { layer: usize },
    LayerFloatNotFinite { layer: usize, field: &'static str },
    /// A section, or its padding, runs past the end of the blob.
    SectionPastEnd { section: &'static str },
    PaddingNotZero { section: &'static str },
    TrailingBytes(u64),
    NameOutOfRange { layer: usize },
    NameNotUtf8 { layer: usize },
    TriangleLayerOutOfRange { tri: usize, layer: u8 },
    TriangleUvOutOfRange { tri: usize, at: i32 },
    /// A grid needs at least one cell (two cell starts).
    GridTooSmall { cell_starts: usize },
    CellStartNotZero(u32),
    CellStartEnd { last: u32, entries: usize },
    CellStartPastEnd { at: usize },
    CellStartDecreases { at: usize },
    CellEntryOutOfRange { at: usize, item: u32, count: usize },
    SplitCount { got: usize, want: u64 },
    SplitOutOfOrder { cell: usize },
    UnsplitWithK { cell: usize, k: u8 },
    CellStartCount { got: usize, want: u64 },
    /// A size from the header does not fit the arithmetic (or this machine).
    SizeOverflow,
    /// An array handed over on its own ([`decode_parts`]) is not as long as the header says.
    PartLength { part: &'static str, got: usize, want: u64 },
}

impl fmt::Display for TrackCodecError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TruncatedHeader { len, need } => write!(f, "truncated header ({len} of {need} bytes)"),
            Self::BadMagic(m) => write!(f, "bad magic 0x{m:08x}"),
            Self::UnsupportedVersion(v) => write!(f, "unsupported version {v}"),
            Self::UnknownHeaderFlags(v) => write!(f, "unknown header flags 0x{v:x}"),
            Self::ReservedNotZero => write!(f, "reserved header field is not zero"),
            Self::OriginNotFinite => write!(f, "grid origin is not finite"),
            Self::TooManyLayers(n) => write!(f, "{n} layers (a triangle's layer is a u8)"),
            Self::TruncatedLayerTable { layers } => write!(f, "truncated layer table ({layers} layers)"),
            Self::BadSurfaceCode { layer, code } => write!(f, "layer {layer} has bad surface code {code}"),
            Self::UnknownLayerFlags { layer, flags } => write!(f, "layer {layer} has unknown flags 0x{flags:x}"),
            Self::LayerPaddingNotZero { layer } => write!(f, "layer {layer} padding is not zero"),
            Self::LayerFloatNotFinite { layer, field } => write!(f, "layer {layer} {field} is not finite"),
            Self::SectionPastEnd { section } => write!(f, "section {section} runs past the end"),
            Self::PaddingNotZero { section } => write!(f, "non-zero padding after section {section}"),
            Self::TrailingBytes(n) => write!(f, "{n} bytes past the last section"),
            Self::NameOutOfRange { layer } => write!(f, "layer {layer} name outside the name bytes"),
            Self::NameNotUtf8 { layer } => write!(f, "layer {layer} name is not valid UTF-8"),
            Self::TriangleLayerOutOfRange { tri, layer } => write!(f, "triangle {tri} names layer {layer}"),
            Self::TriangleUvOutOfRange { tri, at } => write!(f, "triangle {tri} UVs at {at} past the UV floats"),
            Self::GridTooSmall { cell_starts } => write!(f, "{cell_starts} cell starts (a grid has at least one cell)"),
            Self::CellStartNotZero(v) => write!(f, "cellStart[0] = {v}, want 0"),
            Self::CellStartEnd { last, entries } => write!(f, "last cellStart {last}, want the {entries} cell entries"),
            Self::CellStartPastEnd { at } => write!(f, "cellStart[{at}] past the cell entries"),
            Self::CellStartDecreases { at } => write!(f, "cellStart decreases at {at}"),
            Self::CellEntryOutOfRange { at, item, count } => write!(f, "cell entry {at} names item {item} of {count}"),
            Self::SplitCount { got, want } => write!(f, "{got} cell splits, want {want}"),
            Self::SplitOutOfOrder { cell } => write!(f, "cell {cell} splits out of order (want k >= 2 at the next finer cell)"),
            Self::UnsplitWithK { cell, k } => write!(f, "cell {cell} is not split but has k = {k}"),
            Self::CellStartCount { got, want } => write!(f, "{got} cell starts, want {want}"),
            Self::SizeOverflow => write!(f, "a size from the header overflows"),
            Self::PartLength { part, got, want } => write!(f, "{part} has {got} entries, want {want}"),
        }
    }
}

impl core::error::Error for TrackCodecError {}

type Result<T> = core::result::Result<T, TrackCodecError>;

fn u32_at(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

fn f32_at(b: &[u8], at: usize) -> f32 {
    f32::from_bits(u32_at(b, at))
}

fn f64_at(b: &[u8], at: usize) -> f64 {
    let mut a = [0u8; 8];
    a.copy_from_slice(&b[at..at + 8]);
    f64::from_le_bytes(a)
}

fn align8(n: u64) -> Result<u64> {
    n.checked_add(SECTION_ALIGN - 1).map(|v| v / SECTION_ALIGN * SECTION_ALIGN).ok_or(TrackCodecError::SizeOverflow)
}

/// Sections back to back from `at`, each padded with zeros to 8 bytes (the TS `Reader`).
struct Reader<'a> {
    bytes: &'a [u8],
    at: u64,
}

impl<'a> Reader<'a> {
    /// The next section's bytes (`count` elements of `size` bytes), then past its padding.
    fn section(&mut self, count: u64, size: u64, name: &'static str) -> Result<&'a [u8]> {
        let len = self.bytes.len() as u64;
        let end = count.checked_mul(size).and_then(|n| n.checked_add(self.at)).ok_or(TrackCodecError::SizeOverflow)?;
        if end > len {
            return Err(TrackCodecError::SectionPastEnd { section: name });
        }
        let padded = align8(end)?;
        if padded > len {
            return Err(TrackCodecError::SectionPastEnd { section: name });
        }
        // Both bounds are within the slice, so they fit a usize
        let (start, end, padded) = (to_usize(self.at)?, to_usize(end)?, to_usize(padded)?);
        if self.bytes[end..padded].iter().any(|&b| b != 0) {
            return Err(TrackCodecError::PaddingNotZero { section: name });
        }
        self.at = padded as u64;
        Ok(&self.bytes[start..end])
    }
}

fn to_usize(v: u64) -> Result<usize> {
    usize::try_from(v).map_err(|_| TrackCodecError::SizeOverflow)
}

fn f32s(b: &[u8]) -> Vec<f32> {
    b.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
}

fn u32s(b: &[u8]) -> Vec<u32> {
    b.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
}

fn i32s(b: &[u8]) -> Vec<i32> {
    b.chunks_exact(4).map(|c| i32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
}

/// The TS `headerOf`: long enough, then the magic, then the version.
fn header(bytes: &[u8], size: usize, magic: u32, version: u32) -> Result<()> {
    if bytes.len() < size {
        return Err(TrackCodecError::TruncatedHeader { len: bytes.len(), need: size });
    }
    let m = u32_at(bytes, 0);
    if m != magic {
        return Err(TrackCodecError::BadMagic(m));
    }
    let v = u32_at(bytes, 4);
    if v != version {
        return Err(TrackCodecError::UnsupportedVersion(v));
    }
    Ok(())
}

/// The TS `checkGrid`: CSR starting at 0, never decreasing, ending at the entry
/// count, every entry naming one of `item_count` items.
fn check_grid(cell_start: &[u32], items: &[u32], item_count: usize) -> Result<()> {
    if cell_start.len() < 2 {
        return Err(TrackCodecError::GridTooSmall { cell_starts: cell_start.len() });
    }
    if cell_start[0] != 0 {
        return Err(TrackCodecError::CellStartNotZero(cell_start[0]));
    }
    let last = cell_start[cell_start.len() - 1];
    if last as usize != items.len() {
        return Err(TrackCodecError::CellStartEnd { last, entries: items.len() });
    }
    for i in 0..cell_start.len() {
        if cell_start[i] as usize > items.len() {
            return Err(TrackCodecError::CellStartPastEnd { at: i });
        }
        if i > 0 && cell_start[i] < cell_start[i - 1] {
            return Err(TrackCodecError::CellStartDecreases { at: i });
        }
    }
    for (at, &item) in items.iter().enumerate() {
        if item as usize >= item_count {
            return Err(TrackCodecError::CellEntryOutOfRange { at, item, count: item_count });
        }
    }
    Ok(())
}

/// One 64-byte layer record, checked as the TS decoder checks it.
fn layer_record(bytes: &[u8], i: usize) -> Result<(ColliderLayer, u32, u32)> {
    use layer_flag as lf;
    let o = LCTG_HEADER_BYTES + i * LCTG_LAYER_BYTES;
    let r = &bytes[o..o + LCTG_LAYER_BYTES];
    let code = r[0];
    let surface = SurfaceKind::from_u8(code).ok_or(TrackCodecError::BadSurfaceCode { layer: i, code })?;
    let flags = r[1];
    if flags & !lf::MASK != 0 {
        return Err(TrackCodecError::UnknownLayerFlags { layer: i, flags });
    }
    if r[2] != 0 || r[3] != 0 || r[52..64].iter().any(|&b| b != 0) {
        return Err(TrackCodecError::LayerPaddingNotZero { layer: i });
    }
    let f = |off: usize| f64::from(f32_at(r, off));
    let grip = f(4);
    let props = SurfaceProps {
        friction: f(8),
        wet_friction: f(12),
        rolling_resistance: f(16),
        bump_height_m: f(20),
        bump_length_m: f(24),
        bump_rise: f(28),
        vibration: f(32),
        valid_track: flags & lf::VALID_TRACK != 0,
        max_rise_m: f(36),
    };
    let uv_scale_m = f(40);
    // checkLayerFloats: all finite, but maxRiseM may also be +Infinity
    let named = [
        ("grip", grip),
        ("friction", props.friction),
        ("wetFriction", props.wet_friction),
        ("rollingResistance", props.rolling_resistance),
        ("bumpHeightM", props.bump_height_m),
        ("bumpLengthM", props.bump_length_m),
        ("bumpRise", props.bump_rise),
        ("vibration", props.vibration),
        ("uvScaleM", uv_scale_m),
    ];
    for (field, v) in named {
        if !v.is_finite() {
            return Err(TrackCodecError::LayerFloatNotFinite { layer: i, field });
        }
    }
    if !(props.max_rise_m.is_finite() || props.max_rise_m == f64::INFINITY) {
        return Err(TrackCodecError::LayerFloatNotFinite { layer: i, field: "maxRiseM" });
    }
    let layer = ColliderLayer {
        name: String::new(),
        is_road_collider: flags & lf::IS_ROAD_COLLIDER != 0,
        surface,
        grip,
        props,
        tagged: flags & lf::TAGGED != 0,
        drivable: flags & lf::DRIVABLE != 0,
        uv_scale_m,
        override_ground: flags & lf::OVERRIDE != 0,
        fallback_ground: flags & lf::FALLBACK != 0,
    };
    Ok((layer, u32_at(r, 44), u32_at(r, 48)))
}

/// An LCTG blob's header and layer table: what `decode_lctg` and `decode_parts` read alike.
struct Head {
    min_x: f64,
    min_z: f64,
    fitted: bool,
    tri_count: u64,
    tri_floats: u64,
    tri_normal_floats: u64,
    uv_float_count: u64,
    cell_start_len: u64,
    cell_tris_len: u64,
    cell_split_len: u64,
    /// Each layer without its name, and the name's offset and length
    wire: Vec<(ColliderLayer, u32, u32)>,
    names_len: u64,
    /// Where the sections start
    start: u64,
}

fn collider_head(bytes: &[u8]) -> Result<Head> {
    header(bytes, LCTG_HEADER_BYTES, LCTG_MAGIC, LCTG_VERSION)?;
    let flags = u32_at(bytes, 32);
    if flags & !LCTG_FLAG_FITTED != 0 {
        return Err(TrackCodecError::UnknownHeaderFlags(flags));
    }
    if u32_at(bytes, 60) != 0 {
        return Err(TrackCodecError::ReservedNotZero);
    }
    let layer_count = u32_at(bytes, 36);
    let tri_count = u64::from(u32_at(bytes, 40));
    let uv_float_count = u64::from(u32_at(bytes, 44));
    let cell_start_len = u64::from(u32_at(bytes, 48));
    let cell_tris_len = u64::from(u32_at(bytes, 52));
    let cell_split_len = u64::from(u32_at(bytes, 56));
    let min_x = f64_at(bytes, 8);
    let min_z = f64_at(bytes, 16);
    if !min_x.is_finite() || !min_z.is_finite() {
        return Err(TrackCodecError::OriginNotFinite);
    }
    if layer_count > 255 {
        return Err(TrackCodecError::TooManyLayers(layer_count));
    }
    let start = LCTG_HEADER_BYTES + layer_count as usize * LCTG_LAYER_BYTES;
    if start > bytes.len() {
        return Err(TrackCodecError::TruncatedLayerTable { layers: layer_count });
    }
    let mut wire = Vec::with_capacity(layer_count as usize);
    for i in 0..layer_count as usize {
        wire.push(layer_record(bytes, i)?);
    }

    let names_len = wire.iter().try_fold(0u64, |n, w| n.checked_add(u64::from(w.2))).ok_or(TrackCodecError::SizeOverflow)?;
    Ok(Head {
        min_x,
        min_z,
        fitted: flags & LCTG_FLAG_FITTED != 0,
        tri_count,
        tri_floats: tri_count.checked_mul(9).ok_or(TrackCodecError::SizeOverflow)?,
        tri_normal_floats: tri_count.checked_mul(3).ok_or(TrackCodecError::SizeOverflow)?,
        uv_float_count,
        cell_start_len,
        cell_tris_len,
        cell_split_len,
        wire,
        names_len,
        start: start as u64,
    })
}

/// The layers with their names, from the name bytes.
fn named_layers(wire: Vec<(ColliderLayer, u32, u32)>, names: &[u8]) -> Result<Vec<ColliderLayer>> {
    let names_len = names.len() as u64;
    let mut layers = Vec::with_capacity(wire.len());
    for (i, (mut layer, name_offset, name_len)) in wire.into_iter().enumerate() {
        let (off, len) = (u64::from(name_offset), u64::from(name_len));
        if off > names_len || len > names_len - off {
            return Err(TrackCodecError::NameOutOfRange { layer: i });
        }
        let raw = &names[to_usize(off)?..to_usize(off + len)?];
        let s = core::str::from_utf8(raw).map_err(|_| TrackCodecError::NameNotUtf8 { layer: i })?;
        // TextDecoder drops one leading byte-order mark
        layer.name = String::from(s.strip_prefix('\u{feff}').unwrap_or(s));
        layers.push(layer);
    }
    Ok(layers)
}

/// The end of the blob: nothing may follow the names.
fn at_end(r: &Reader<'_>) -> Result<()> {
    let len = r.bytes.len() as u64;
    if r.at != len {
        return Err(TrackCodecError::TrailingBytes(len - r.at));
    }
    Ok(())
}

/// Decodes an LCTG v1 blob (`decodeTrackCollider`).
///
/// # Errors
/// Whatever the TS decoder refuses (see [`TrackCodecError`]).
pub fn decode_lctg(bytes: &[u8]) -> Result<TrackColliderQuery> {
    let h = collider_head(bytes)?;
    let mut r = Reader { bytes, at: h.start };
    let tris = r.section(h.tri_floats, 4, "tris")?;
    let tri_layer = r.section(h.tri_count, 1, "triLayer")?;
    let tri_uv_at = r.section(h.tri_count, 4, "triUVAt")?;
    let tri_uv = r.section(h.uv_float_count, 4, "triUV")?;
    let tri_normal = r.section(h.tri_normal_floats, 4, "triNormal")?;
    let tri_vert_normal = r.section(h.tri_floats, 4, "triVertNormal")?;
    let cell_start = r.section(h.cell_start_len, 4, "cellStart")?;
    let cell_tris = r.section(h.cell_tris_len, 4, "cellTris")?;
    let cell_split = r.section(h.cell_split_len, 4, "cellSplit")?;
    let cell_split_k = r.section(h.cell_split_len, 1, "cellSplitK")?;
    let names = r.section(h.names_len, 1, "layerNamesUtf8")?;
    at_end(&r)?;
    let layers = named_layers(h.wire, names)?;

    let q = TrackColliderQuery {
        tris: f32s(tris),
        tri_layer: tri_layer.to_vec(),
        tri_uv_at: i32s(tri_uv_at),
        tri_uv: f32s(tri_uv),
        tri_normal: f32s(tri_normal),
        tri_vert_normal: f32s(tri_vert_normal),
        layers,
        min_x: h.min_x,
        min_z: h.min_z,
        nx: u32_at(bytes, 24),
        nz: u32_at(bytes, 28),
        cell_start: u32s(cell_start),
        cell_tris: u32s(cell_tris),
        cell_split: i32s(cell_split),
        cell_split_k: cell_split_k.to_vec(),
        fitted: h.fitted,
    };
    check_collider_indices(&q)?;
    Ok(q)
}

/// A collider's arrays, handed over as they are (`TrackColliderBuffers`).
#[derive(Clone, Debug, Default)]
pub struct ColliderParts {
    pub tris: Vec<f32>,
    pub tri_layer: Vec<u8>,
    pub tri_uv_at: Vec<i32>,
    pub tri_uv: Vec<f32>,
    pub tri_normal: Vec<f32>,
    pub tri_vert_normal: Vec<f32>,
    pub cell_start: Vec<u32>,
    pub cell_tris: Vec<u32>,
    pub cell_split: Vec<i32>,
    pub cell_split_k: Vec<u8>,
}

/// The collider `decode_lctg` makes of a blob, from the blob's head (its header, layer table and layer names, with the
/// sections between left out: `encodeTrackColliderHead`) and its arrays, which are kept, not copied. A blob is held
/// twice while it is decoded, over 400 MB on a long circuit: more than a phone's browser has left.
///
/// # Errors
/// What `decode_lctg` refuses, and an array of another length than the header says.
pub fn decode_parts(head: &[u8], parts: ColliderParts) -> Result<TrackColliderQuery> {
    let h = collider_head(head)?;
    let mut r = Reader { bytes: head, at: h.start };
    let names = r.section(h.names_len, 1, "layerNamesUtf8")?;
    at_end(&r)?;
    let lengths = [
        ("tris", parts.tris.len(), h.tri_floats),
        ("triLayer", parts.tri_layer.len(), h.tri_count),
        ("triUVAt", parts.tri_uv_at.len(), h.tri_count),
        ("triUV", parts.tri_uv.len(), h.uv_float_count),
        ("triNormal", parts.tri_normal.len(), h.tri_normal_floats),
        ("triVertNormal", parts.tri_vert_normal.len(), h.tri_floats),
        ("cellStart", parts.cell_start.len(), h.cell_start_len),
        ("cellTris", parts.cell_tris.len(), h.cell_tris_len),
        ("cellSplit", parts.cell_split.len(), h.cell_split_len),
        ("cellSplitK", parts.cell_split_k.len(), h.cell_split_len),
    ];
    for (part, got, want) in lengths {
        if got as u64 != want {
            return Err(TrackCodecError::PartLength { part, got, want });
        }
    }
    let q = TrackColliderQuery {
        tris: parts.tris,
        tri_layer: parts.tri_layer,
        tri_uv_at: parts.tri_uv_at,
        tri_uv: parts.tri_uv,
        tri_normal: parts.tri_normal,
        tri_vert_normal: parts.tri_vert_normal,
        layers: named_layers(h.wire, names)?,
        min_x: h.min_x,
        min_z: h.min_z,
        nx: u32_at(head, 24),
        nz: u32_at(head, 28),
        cell_start: parts.cell_start,
        cell_tris: parts.cell_tris,
        cell_split: parts.cell_split,
        cell_split_k: parts.cell_split_k,
        fitted: h.fitted,
    };
    check_collider_indices(&q)?;
    Ok(q)
}

/// The TS `checkColliderIndices`: every triangle's layer and UVs, the grid and its splits in range.
fn check_collider_indices(q: &TrackColliderQuery) -> Result<()> {
    let tri_count = q.tri_layer.len();
    for t in 0..tri_count {
        if usize::from(q.tri_layer[t]) >= q.layers.len() {
            return Err(TrackCodecError::TriangleLayerOutOfRange { tri: t, layer: q.tri_layer[t] });
        }
        let uv = q.tri_uv_at[t];
        if uv != -1 && (uv < 0 || i64::from(uv) + 6 > q.tri_uv.len() as i64) {
            return Err(TrackCodecError::TriangleUvOutOfRange { tri: t, at: uv });
        }
    }
    check_grid(&q.cell_start, &q.cell_tris, tri_count)?;
    // One split entry per grid cell. A split cell's k x k finer cells follow the grid's own cells in cellStart, in the
    // order of the cells they split: the first at nx*nz, each next right after the last
    let cells = u64::from(q.nx) * u64::from(q.nz);
    if q.cell_split.len() as u64 != cells {
        return Err(TrackCodecError::SplitCount { got: q.cell_split.len(), want: cells });
    }
    let mut leaves = cells;
    for (i, (&s, &k)) in q.cell_split.iter().zip(&q.cell_split_k).enumerate() {
        if s == -1 {
            if k != 0 {
                return Err(TrackCodecError::UnsplitWithK { cell: i, k });
            }
            continue;
        }
        if i64::from(s) != leaves as i64 || k < 2 {
            return Err(TrackCodecError::SplitOutOfOrder { cell: i });
        }
        leaves += u64::from(k) * u64::from(k);
    }
    if q.cell_start.len() as u64 != leaves + 1 {
        return Err(TrackCodecError::CellStartCount { got: q.cell_start.len(), want: leaves + 1 });
    }
    Ok(())
}

/// Decodes an LCTW v1 blob (`decodeTrackWalls`).
///
/// # Errors
/// Whatever the TS decoder refuses (see [`TrackCodecError`]).
pub fn decode_lctw(bytes: &[u8]) -> Result<TrackWallQuery> {
    header(bytes, LCTW_HEADER_BYTES, LCTW_MAGIC, LCTW_VERSION)?;
    if u32_at(bytes, 44) != 0 {
        return Err(TrackCodecError::ReservedNotZero);
    }
    let min_x = f64_at(bytes, 8);
    let min_z = f64_at(bytes, 16);
    if !min_x.is_finite() || !min_z.is_finite() {
        return Err(TrackCodecError::OriginNotFinite);
    }
    let segment_count = u64::from(u32_at(bytes, 32));
    let mut r = Reader { bytes, at: LCTW_HEADER_BYTES as u64 };
    let segments = r.section(segment_count * 6, 4, "segments")?;
    let cell_start = r.section(u64::from(u32_at(bytes, 36)), 4, "cellStart")?;
    let cell_segs = r.section(u64::from(u32_at(bytes, 40)), 4, "cellSegs")?;
    if r.at != bytes.len() as u64 {
        return Err(TrackCodecError::TrailingBytes(bytes.len() as u64 - r.at));
    }
    let (nx, nz) = (u32_at(bytes, 24), u32_at(bytes, 28));
    let cell_start = u32s(cell_start);
    let cell_segs = u32s(cell_segs);
    // checkWallGrid: exactly nx*nz cells, no splits
    let want = u64::from(nx) * u64::from(nz) + 1;
    if cell_start.len() as u64 != want {
        return Err(TrackCodecError::CellStartCount { got: cell_start.len(), want });
    }
    let segment_count = to_usize(segment_count)?;
    check_grid(&cell_start, &cell_segs, segment_count)?;
    Ok(TrackWallQuery { segments: f32s(segments), segment_count, min_x, min_z, nx, nz, cell_start, cell_segs })
}
