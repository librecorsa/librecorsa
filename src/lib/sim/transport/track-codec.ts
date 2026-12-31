/**
 * Binary wire formats for a track's colliders, so the sim's WASM workers and the native sidecar take in the very same
 * pre-indexed spatial grids the page built (`TrackColliderQuery.toBuffers` / `TrackWallQuery.toBuffers`):
 *
 *   LCTG v1  the ground (`TrackColliderBuffers`)
 *   LCTW v1  the walls (`TrackWallBuffers`)
 *
 * Every integer and float is little-endian; every section starts on an 8-byte boundary, padded with zero bytes. The
 * byte layout is in docs/architecture/track-binary-abi.md (crates/lc-track decodes the same bytes).
 *
 * Worker-safe: no DOM, no three.js (the buffer types are imported as types only and erased).
 *
 * A layer's surface numbers (grip, the `SurfaceProps` floats, `uvScaleM`) travel as f32: a decoded layer holds
 * `Math.fround` of what was encoded, the value the native side sees too. The geometry and grids are bit-exact.
 */
import type { ColliderLayerData, TrackColliderBuffers, TrackWallBuffers } from '../f12026-car/TrackColliderQuery';
import type { TrackSurfaceKind } from '../track-surfaces';

/** 'LCTG' read as a little-endian u32 */
export const LCTG_MAGIC = 0x4754434c;
/** 'LCTW' read as a little-endian u32 */
export const LCTW_MAGIC = 0x5754434c;
export const LCTG_VERSION = 1;
export const LCTW_VERSION = 1;
export const LCTG_HEADER_BYTES = 64;
export const LCTG_LAYER_BYTES = 64;
export const LCTW_HEADER_BYTES = 48;
export const SECTION_ALIGN = 8;

/** LCTG header field offsets */
export const LCTG_HEADER = {
  magic: 0,
  version: 4,
  minX: 8,
  minZ: 16,
  nx: 24,
  nz: 28,
  flags: 32,
  layerCount: 36,
  triCount: 40,
  uvFloatCount: 44,
  cellStartLen: 48,
  cellTrisLen: 52,
  cellSplitLen: 56,
  reserved: 60,
} as const;

/** LCTG header `flags` bits */
export const LCTG_FLAG = { fitted: 1 << 0 } as const;

/** LayerWire field offsets (within each 64-byte record) */
export const LCTG_LAYER = {
  surfaceCode: 0,
  flags: 1,
  pad16: 2,
  grip: 4,
  friction: 8,
  wetFriction: 12,
  rollingResistance: 16,
  bumpHeightM: 20,
  bumpLengthM: 24,
  bumpRise: 28,
  vibration: 32,
  maxRiseM: 36,
  uvScaleM: 40,
  nameOffset: 44,
  nameLen: 48,
  pad12: 52,
} as const;

/** LayerWire `flags` bits */
export const LAYER_FLAG = {
  isRoadCollider: 1 << 0,
  tagged: 1 << 1,
  drivable: 1 << 2,
  override: 1 << 3,
  fallback: 1 << 4,
  validTrack: 1 << 5,
} as const;
const LAYER_FLAG_MASK = 0x3f;

/** LCTW header field offsets */
export const LCTW_HEADER = {
  magic: 0,
  version: 4,
  minX: 8,
  minZ: 16,
  nx: 24,
  nz: 28,
  segmentCount: 32,
  cellStartLen: 36,
  cellSegsLen: 40,
  reserved: 44,
} as const;

/** Surface kind codes (u8) */
export const SURFACE_CODES: readonly TrackSurfaceKind[] = ['road', 'kerb', 'sausage', 'runoff', 'pitlane', 'grass', 'gravel'];
const SURFACE_CODE: Readonly<Record<TrackSurfaceKind, number>> = {
  road: 0,
  kerb: 1,
  sausage: 2,
  runoff: 3,
  pitlane: 4,
  grass: 5,
  gravel: 6,
};

/** A malformed or unsupported track blob, or buffers that can't be encoded */
export class TrackCodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TrackCodecError';
  }
}

const fail = (msg: string): never => {
  throw new TrackCodecError(msg);
};
const align = (n: number) => Math.ceil(n / SECTION_ALIGN) * SECTION_ALIGN;
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const U32_MAX = 0xffffffff;

type Typed = Float32Array | Uint8Array | Int32Array | Uint32Array;
type TypedCtor<T extends Typed> = { new (length: number): T; readonly BYTES_PER_ELEMENT: number };

function u32(name: string, v: number): number {
  if (!Number.isInteger(v) || v < 0 || v > U32_MAX) fail(`${name} ${v} is not a u32`);
  return v;
}

// --- writing ---

class Writer {
  readonly bytes: Uint8Array;
  readonly view: DataView;
  at: number;
  constructor(total: number, start: number) {
    this.bytes = new Uint8Array(total);
    this.view = new DataView(this.bytes.buffer);
    this.at = start;
  }
  /** One section at the current (8-aligned) offset, then zero padding to the next boundary */
  section(arr: Typed): void {
    if (LITTLE_ENDIAN || arr.BYTES_PER_ELEMENT === 1) {
      this.bytes.set(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), this.at);
    } else {
      const v = this.view;
      for (let i = 0; i < arr.length; i++) {
        const o = this.at + i * 4;
        if (arr instanceof Float32Array) v.setFloat32(o, arr[i], true);
        else if (arr instanceof Int32Array) v.setInt32(o, arr[i], true);
        else v.setUint32(o, arr[i], true);
      }
    }
    this.at = align(this.at + arr.byteLength);
  }
}

// --- reading ---

class Reader {
  readonly view: DataView;
  at: number;
  constructor(
    readonly bytes: Uint8Array,
    start: number,
    readonly what: string
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.at = start;
  }
  /** A copy of the next section (its own buffer: transferable, aligned), then past its padding */
  section<T extends Typed>(ctor: TypedCtor<T>, count: number, name: string): T {
    const size = count * ctor.BYTES_PER_ELEMENT;
    const end = this.at + size;
    if (end > this.bytes.byteLength) fail(`${this.what}: section ${name} (${size} bytes at ${this.at}) runs past the end (${this.bytes.byteLength})`);
    const out = new ctor(count);
    if (LITTLE_ENDIAN || ctor.BYTES_PER_ELEMENT === 1) {
      new Uint8Array(out.buffer).set(this.bytes.subarray(this.at, end));
    } else {
      for (let i = 0; i < count; i++) {
        const o = this.at + i * 4;
        out[i] = out instanceof Float32Array ? this.view.getFloat32(o, true) : out instanceof Int32Array ? this.view.getInt32(o, true) : this.view.getUint32(o, true);
      }
    }
    const padded = align(end);
    if (padded > this.bytes.byteLength) fail(`${this.what}: section ${name} padding runs past the end`);
    for (let i = end; i < padded; i++) if (this.bytes[i] !== 0) fail(`${this.what}: non-zero padding after section ${name}`);
    this.at = padded;
    return out;
  }
}

function headerOf(bytes: Uint8Array, size: number, magic: number, version: number, what: string): DataView {
  if (!(bytes instanceof Uint8Array)) fail(`${what}: expected a Uint8Array`);
  if (bytes.byteLength < size) fail(`${what}: truncated header (${bytes.byteLength} of ${size} bytes)`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const m = view.getUint32(0, true);
  if (m !== magic) fail(`${what}: bad magic 0x${m.toString(16).padStart(8, '0')}`);
  const v = view.getUint32(4, true);
  if (v !== version) fail(`${what}: unsupported version ${v}`);
  return view;
}

const finite = (name: string, v: number) => (Number.isFinite(v) ? v : fail(`${name} ${v} is not finite`));

function checkGrid(what: string, cellStart: Uint32Array, items: Uint32Array, itemCount: number, itemName: string): void {
  // CSR: starts at 0, never decreases, ends at the entry count (cell c reads cellStart[c + 1])
  if (cellStart.length < 2) fail(`${what}: ${cellStart.length} cell starts (a grid has at least one cell)`);
  if (cellStart[0] !== 0) fail(`${what}: cellStart[0] = ${cellStart[0]}, want 0`);
  if (cellStart[cellStart.length - 1] !== items.length) fail(`${what}: last cellStart ${cellStart[cellStart.length - 1]}, want the ${items.length} cell entries`);
  for (let i = 0; i < cellStart.length; i++) {
    if (cellStart[i] > items.length) fail(`${what}: cellStart[${i}] = ${cellStart[i]} past the ${items.length} cell entries`);
    if (i > 0 && cellStart[i] < cellStart[i - 1]) fail(`${what}: cellStart decreases at ${i}`);
  }
  for (let i = 0; i < items.length; i++) if (items[i] >= itemCount) fail(`${what}: cell entry ${i} names ${itemName} ${items[i]} of ${itemCount}`);
}

// --- LCTG: the ground ---

function layerFlags(l: ColliderLayerData): number {
  return (
    (l.isRoadCollider ? LAYER_FLAG.isRoadCollider : 0) |
    (l.tagged ? LAYER_FLAG.tagged : 0) |
    (l.drivable ? LAYER_FLAG.drivable : 0) |
    (l.override ? LAYER_FLAG.override : 0) |
    (l.fallback ? LAYER_FLAG.fallback : 0) |
    (l.props.validTrack ? LAYER_FLAG.validTrack : 0)
  );
}

/** Every layer float is finite, but `maxRiseM` may also be +Infinity (no limit) */
function checkLayerFloats(what: string, i: number, grip: number, p: ColliderLayerData['props'], uvScaleM: number): void {
  const named: [string, number][] = [
    ['grip', grip],
    ['friction', p.friction],
    ['wetFriction', p.wetFriction],
    ['rollingResistance', p.rollingResistance],
    ['bumpHeightM', p.bumpHeightM],
    ['bumpLengthM', p.bumpLengthM],
    ['bumpRise', p.bumpRise],
    ['vibration', p.vibration],
    ['uvScaleM', uvScaleM],
  ];
  for (const [name, v] of named) if (!Number.isFinite(v)) fail(`${what}: layer ${i} ${name} ${v} is not finite`);
  if (!(Number.isFinite(p.maxRiseM) || p.maxRiseM === Infinity)) fail(`${what}: layer ${i} maxRiseM ${p.maxRiseM} is neither finite nor +Infinity`);
}

/** Checks the buffers hang together (lengths, indices) before they are written; returns the triangle count */
function checkCollider(b: TrackColliderBuffers): number {
  const what = 'encodeTrackCollider';
  u32('nx', b.nx);
  u32('nz', b.nz);
  if (b.tris.length % 9 !== 0) fail(`${what}: tris length ${b.tris.length} is not a multiple of 9`);
  const triCount = b.tris.length / 9;
  if (b.triLayer.length !== triCount) fail(`${what}: triLayer length ${b.triLayer.length}, want ${triCount}`);
  if (b.triUVAt.length !== triCount) fail(`${what}: triUVAt length ${b.triUVAt.length}, want ${triCount}`);
  if (b.triNormal.length !== triCount * 3) fail(`${what}: triNormal length ${b.triNormal.length}, want ${triCount * 3}`);
  if (b.triVertNormal.length !== triCount * 9) fail(`${what}: triVertNormal length ${b.triVertNormal.length}, want ${triCount * 9}`);
  if (b.cellSplitK.length !== b.cellSplit.length) fail(`${what}: cellSplitK length ${b.cellSplitK.length}, want ${b.cellSplit.length}`);
  if (b.layers.length > 255) fail(`${what}: ${b.layers.length} layers (a triangle's layer is a u8)`);
  return triCount;
}

/** Index checks shared by both sides: every triangle's layer and UVs, the grid and its splits in range */
function checkColliderIndices(what: string, b: TrackColliderBuffers, triCount: number): void {
  for (let t = 0; t < triCount; t++) {
    if (b.triLayer[t] >= b.layers.length) fail(`${what}: triangle ${t} names layer ${b.triLayer[t]} of ${b.layers.length}`);
    const uv = b.triUVAt[t];
    if (uv !== -1 && (uv < 0 || uv + 6 > b.triUV.length)) fail(`${what}: triangle ${t} UVs at ${uv} past the ${b.triUV.length} UV floats`);
  }
  checkGrid(what, b.cellStart, b.cellTris, triCount, 'triangle');
  // One split entry per grid cell. A split cell's k x k finer cells follow the grid's own cells in cellStart, in the
  // order of the cells they split: the first at nx*nz, each next right after the last (splitDenseCells)
  const cells = b.nx * b.nz;
  if (b.cellSplit.length !== cells) fail(`${what}: ${b.cellSplit.length} cell splits for a ${b.nx}x${b.nz} grid`);
  let leaves = cells;
  for (let i = 0; i < cells; i++) {
    const s = b.cellSplit[i];
    const k = b.cellSplitK[i];
    if (s === -1) {
      if (k !== 0) fail(`${what}: cell ${i} is not split but has k = ${k}`);
      continue;
    }
    if (s !== leaves || k < 2) fail(`${what}: cell ${i} splits into ${k}x${k} cells at ${s}, want k >= 2 at ${leaves}`);
    leaves += k * k;
  }
  if (b.cellStart.length !== leaves + 1) fail(`${what}: ${b.cellStart.length} cell starts, want ${leaves + 1} (${cells} cells and their splits)`);
}

export function encodeTrackCollider(buffers: TrackColliderBuffers): Uint8Array {
  return writeCollider(buffers, true);
}

/**
 * The blob without its sections: header, layer table and layer names. The sim takes it with the arrays themselves
 * (lc-wasm `load_track_parts`), so a long circuit's 200 MB are not written out a second time on the way
 */
export function encodeTrackColliderHead(buffers: TrackColliderBuffers): Uint8Array {
  return writeCollider(buffers, false);
}

function writeCollider(buffers: TrackColliderBuffers, withSections: boolean): Uint8Array {
  const what = 'encodeTrackCollider';
  const b = buffers;
  const triCount = checkCollider(b);
  checkColliderIndices(what, b, triCount);
  const encoder = new TextEncoder();
  const names = b.layers.map((l) => encoder.encode(l.name));
  const namesLen = names.reduce((n, a) => n + a.byteLength, 0);

  const sections: Typed[] = withSections ? [b.tris, b.triLayer, b.triUVAt, b.triUV, b.triNormal, b.triVertNormal, b.cellStart, b.cellTris, b.cellSplit, b.cellSplitK] : [];
  const start = LCTG_HEADER_BYTES + b.layers.length * LCTG_LAYER_BYTES;
  const total = sections.reduce((at, s) => align(at + s.byteLength), start) + align(namesLen);

  const w = new Writer(total, start);
  const h = w.view;
  const H = LCTG_HEADER;
  h.setUint32(H.magic, LCTG_MAGIC, true);
  h.setUint32(H.version, LCTG_VERSION, true);
  h.setFloat64(H.minX, finite('minX', b.minX), true);
  h.setFloat64(H.minZ, finite('minZ', b.minZ), true);
  h.setUint32(H.nx, u32('nx', b.nx), true);
  h.setUint32(H.nz, u32('nz', b.nz), true);
  h.setUint32(H.flags, b.fitted ? LCTG_FLAG.fitted : 0, true);
  h.setUint32(H.layerCount, b.layers.length, true);
  h.setUint32(H.triCount, triCount, true);
  h.setUint32(H.uvFloatCount, b.triUV.length, true);
  h.setUint32(H.cellStartLen, b.cellStart.length, true);
  h.setUint32(H.cellTrisLen, b.cellTris.length, true);
  h.setUint32(H.cellSplitLen, b.cellSplit.length, true);
  h.setUint32(H.reserved, 0, true);

  const L = LCTG_LAYER;
  let nameAt = 0;
  b.layers.forEach((l, i) => {
    const o = LCTG_HEADER_BYTES + i * LCTG_LAYER_BYTES;
    const code = SURFACE_CODE[l.surface];
    if (code === undefined) fail(`${what}: layer ${i} has unknown surface ${String(l.surface)}`);
    h.setUint8(o + L.surfaceCode, code);
    h.setUint8(o + L.flags, layerFlags(l));
    const p = l.props;
    checkLayerFloats(what, i, l.grip, p, l.uvScaleM);
    h.setFloat32(o + L.grip, l.grip, true);
    h.setFloat32(o + L.friction, p.friction, true);
    h.setFloat32(o + L.wetFriction, p.wetFriction, true);
    h.setFloat32(o + L.rollingResistance, p.rollingResistance, true);
    h.setFloat32(o + L.bumpHeightM, p.bumpHeightM, true);
    h.setFloat32(o + L.bumpLengthM, p.bumpLengthM, true);
    h.setFloat32(o + L.bumpRise, p.bumpRise, true);
    h.setFloat32(o + L.vibration, p.vibration, true);
    h.setFloat32(o + L.maxRiseM, p.maxRiseM, true);
    h.setFloat32(o + L.uvScaleM, l.uvScaleM, true);
    h.setUint32(o + L.nameOffset, nameAt, true);
    h.setUint32(o + L.nameLen, names[i].byteLength, true);
    nameAt += names[i].byteLength;
  });

  for (const s of sections) w.section(s);
  for (const n of names) {
    w.bytes.set(n, w.at);
    w.at += n.byteLength;
  }
  return w.bytes;
}

export function decodeTrackCollider(bytes: Uint8Array): TrackColliderBuffers {
  const what = 'decodeTrackCollider';
  const h = headerOf(bytes, LCTG_HEADER_BYTES, LCTG_MAGIC, LCTG_VERSION, what);
  const H = LCTG_HEADER;
  const flags = h.getUint32(H.flags, true);
  if (flags & ~LCTG_FLAG.fitted) fail(`${what}: unknown header flags 0x${flags.toString(16)}`);
  if (h.getUint32(H.reserved, true) !== 0) fail(`${what}: reserved header field is not zero`);
  const layerCount = h.getUint32(H.layerCount, true);
  const triCount = h.getUint32(H.triCount, true);
  const uvFloatCount = h.getUint32(H.uvFloatCount, true);
  const cellStartLen = h.getUint32(H.cellStartLen, true);
  const cellTrisLen = h.getUint32(H.cellTrisLen, true);
  const cellSplitLen = h.getUint32(H.cellSplitLen, true);
  const minX = h.getFloat64(H.minX, true);
  const minZ = h.getFloat64(H.minZ, true);
  if (!Number.isFinite(minX) || !Number.isFinite(minZ)) fail(`${what}: grid origin is not finite`);
  if (layerCount > 255) fail(`${what}: ${layerCount} layers (a triangle's layer is a u8)`);

  const start = LCTG_HEADER_BYTES + layerCount * LCTG_LAYER_BYTES;
  if (start > bytes.byteLength) fail(`${what}: truncated layer table (${layerCount} layers)`);
  const L = LCTG_LAYER;
  const wire = Array.from({ length: layerCount }, (_, i) => {
    const o = LCTG_HEADER_BYTES + i * LCTG_LAYER_BYTES;
    const code = h.getUint8(o + L.surfaceCode);
    const surface = SURFACE_CODES[code] ?? fail(`${what}: layer ${i} has bad surface code ${code}`);
    const lf = h.getUint8(o + L.flags);
    if (lf & ~LAYER_FLAG_MASK) fail(`${what}: layer ${i} has unknown flags 0x${lf.toString(16)}`);
    if (h.getUint16(o + L.pad16, true) !== 0) fail(`${what}: layer ${i} padding is not zero`);
    for (let k = 0; k < 12; k++) if (h.getUint8(o + L.pad12 + k) !== 0) fail(`${what}: layer ${i} padding is not zero`);
    const f = (off: number) => h.getFloat32(o + off, true);
    const layer: ColliderLayerData = {
      name: '',
      isRoadCollider: (lf & LAYER_FLAG.isRoadCollider) !== 0,
      surface,
      grip: f(L.grip),
      props: {
        friction: f(L.friction),
        wetFriction: f(L.wetFriction),
        rollingResistance: f(L.rollingResistance),
        bumpHeightM: f(L.bumpHeightM),
        bumpLengthM: f(L.bumpLengthM),
        bumpRise: f(L.bumpRise),
        vibration: f(L.vibration),
        validTrack: (lf & LAYER_FLAG.validTrack) !== 0,
        maxRiseM: f(L.maxRiseM),
      },
      tagged: (lf & LAYER_FLAG.tagged) !== 0,
      drivable: (lf & LAYER_FLAG.drivable) !== 0,
      uvScaleM: f(L.uvScaleM),
    };
    checkLayerFloats(what, i, layer.grip, layer.props, layer.uvScaleM);
    // Optional on the layer type: set only when on, as the collider builds them
    if (lf & LAYER_FLAG.override) layer.override = true;
    if (lf & LAYER_FLAG.fallback) layer.fallback = true;
    return { layer, nameOffset: h.getUint32(o + L.nameOffset, true), nameLen: h.getUint32(o + L.nameLen, true) };
  });

  const r = new Reader(bytes, start, what);
  const tris = r.section(Float32Array, triCount * 9, 'tris');
  const triLayer = r.section(Uint8Array, triCount, 'triLayer');
  const triUVAt = r.section(Int32Array, triCount, 'triUVAt');
  const triUV = r.section(Float32Array, uvFloatCount, 'triUV');
  const triNormal = r.section(Float32Array, triCount * 3, 'triNormal');
  const triVertNormal = r.section(Float32Array, triCount * 9, 'triVertNormal');
  const cellStart = r.section(Uint32Array, cellStartLen, 'cellStart');
  const cellTris = r.section(Uint32Array, cellTrisLen, 'cellTris');
  const cellSplit = r.section(Int32Array, cellSplitLen, 'cellSplit');
  const cellSplitK = r.section(Uint8Array, cellSplitLen, 'cellSplitK');
  const namesLen = wire.reduce((n, w) => n + w.nameLen, 0);
  const names = r.section(Uint8Array, namesLen, 'layerNamesUtf8');
  if (r.at !== bytes.byteLength) fail(`${what}: ${bytes.byteLength - r.at} bytes past the last section`);

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const layers = wire.map(({ layer, nameOffset, nameLen }, i) => {
    if (nameOffset > namesLen || nameLen > namesLen - nameOffset) fail(`${what}: layer ${i} name (${nameOffset} + ${nameLen}) outside the ${namesLen} name bytes`);
    try {
      layer.name = decoder.decode(names.subarray(nameOffset, nameOffset + nameLen));
    } catch {
      fail(`${what}: layer ${i} name is not valid UTF-8`);
    }
    return layer;
  });

  const out: TrackColliderBuffers = {
    tris,
    triLayer,
    triUVAt,
    triUV,
    triNormal,
    triVertNormal,
    layers,
    minX,
    minZ,
    nx: h.getUint32(H.nx, true),
    nz: h.getUint32(H.nz, true),
    cellStart,
    cellTris,
    cellSplit,
    cellSplitK,
    fitted: (flags & LCTG_FLAG.fitted) !== 0,
  };
  checkColliderIndices(what, out, triCount);
  return out;
}

// --- LCTW: the walls ---

/** The wall grid has exactly nx*nz cells (no splits), even with no walls (a 1 x 1 grid) */
function checkWallGrid(what: string, b: TrackWallBuffers, segmentCount: number): void {
  if (b.cellStart.length !== b.nx * b.nz + 1) fail(`${what}: ${b.cellStart.length} cell starts for a ${b.nx}x${b.nz} grid, want ${b.nx * b.nz + 1}`);
  checkGrid(what, b.cellStart, b.cellSegs, segmentCount, 'segment');
}

export function encodeTrackWalls(buffers: TrackWallBuffers): Uint8Array {
  const what = 'encodeTrackWalls';
  const b = buffers;
  if (b.segments.length % 6 !== 0) fail(`${what}: segments length ${b.segments.length} is not a multiple of 6`);
  const segmentCount = b.segments.length / 6;
  u32('nx', b.nx);
  u32('nz', b.nz);
  checkWallGrid(what, b, segmentCount);
  const sections: Typed[] = [b.segments, b.cellStart, b.cellSegs];
  const total = sections.reduce((at, s) => align(at + s.byteLength), LCTW_HEADER_BYTES);
  const w = new Writer(total, LCTW_HEADER_BYTES);
  const h = w.view;
  const H = LCTW_HEADER;
  h.setUint32(H.magic, LCTW_MAGIC, true);
  h.setUint32(H.version, LCTW_VERSION, true);
  h.setFloat64(H.minX, finite('minX', b.minX), true);
  h.setFloat64(H.minZ, finite('minZ', b.minZ), true);
  h.setUint32(H.nx, u32('nx', b.nx), true);
  h.setUint32(H.nz, u32('nz', b.nz), true);
  h.setUint32(H.segmentCount, segmentCount, true);
  h.setUint32(H.cellStartLen, b.cellStart.length, true);
  h.setUint32(H.cellSegsLen, b.cellSegs.length, true);
  h.setUint32(H.reserved, 0, true);
  for (const s of sections) w.section(s);
  return w.bytes;
}

export function decodeTrackWalls(bytes: Uint8Array): TrackWallBuffers {
  const what = 'decodeTrackWalls';
  const h = headerOf(bytes, LCTW_HEADER_BYTES, LCTW_MAGIC, LCTW_VERSION, what);
  const H = LCTW_HEADER;
  if (h.getUint32(H.reserved, true) !== 0) fail(`${what}: reserved header field is not zero`);
  const minX = h.getFloat64(H.minX, true);
  const minZ = h.getFloat64(H.minZ, true);
  if (!Number.isFinite(minX) || !Number.isFinite(minZ)) fail(`${what}: grid origin is not finite`);
  const segmentCount = h.getUint32(H.segmentCount, true);
  const r = new Reader(bytes, LCTW_HEADER_BYTES, what);
  const segments = r.section(Float32Array, segmentCount * 6, 'segments');
  const cellStart = r.section(Uint32Array, h.getUint32(H.cellStartLen, true), 'cellStart');
  const cellSegs = r.section(Uint32Array, h.getUint32(H.cellSegsLen, true), 'cellSegs');
  if (r.at !== bytes.byteLength) fail(`${what}: ${bytes.byteLength - r.at} bytes past the last section`);
  const out = { segments, minX, minZ, nx: h.getUint32(H.nx, true), nz: h.getUint32(H.nz, true), cellStart, cellSegs };
  checkWallGrid(what, out, segmentCount);
  return out;
}
