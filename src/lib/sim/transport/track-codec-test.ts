/**
 * Checks the LCTG / LCTW track collider wire codec (track-codec.ts):
 *
 *   npx tsx src/lib/sim/transport/track-codec-test.ts
 *
 *  1. Synthetic multi-layer ground (every surface kind, Infinity maxRiseM, override / fallback, non-ASCII names, dense
 *     cell splits) and walls (empty and not) round-trip: every array bit-exact, every flag and name the same, every
 *     layer float as its f32
 *  2. Header and layer bytes sit at the documented offsets (docs/architecture/track-binary-abi.md)
 *  3. Malformed blobs are refused: bad magic, version, truncated header / section, trailing bytes, bad surface code,
 *     a name outside the name bytes or not UTF-8, non-zero padding, out-of-range indices
 *  4. track-codec.ts touches no DOM or three.js
 *  5. When Istanbul Park's GLB is reachable (this checkout, or the main checkout through git's common dir): its real
 *     ground and walls round-trip bit-exact, and the decoded colliders answer 100 points as the originals do
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { ColliderLayerData, TrackColliderBuffers, TrackWallBuffers } from '../f12026-car/TrackColliderQuery';
import type { SurfaceProps, TrackSurfaceKind } from '../track-surfaces';
import {
  LAYER_FLAG,
  LCTG_FLAG,
  LCTG_HEADER,
  LCTG_HEADER_BYTES,
  LCTG_LAYER,
  LCTG_LAYER_BYTES,
  LCTG_MAGIC,
  LCTW_HEADER,
  LCTW_HEADER_BYTES,
  LCTW_MAGIC,
  SURFACE_CODES,
  TrackCodecError,
  decodeTrackCollider,
  decodeTrackWalls,
  encodeTrackCollider,
  encodeTrackWalls,
} from './track-codec';

const here = path.dirname(new URL(import.meta.url).pathname);
const repo = path.resolve(here, '../../../..');

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  checks++;
  if (!ok) {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ''}`);
  }
}
async function run(section: string, fn: () => void | Promise<void>): Promise<void> {
  const before = failures;
  try {
    await fn();
  } catch (err) {
    failures++;
    console.log(`FAIL  ${section}: threw ${err instanceof Error ? err.stack : String(err)}`);
  }
  console.log(`${failures === before ? 'PASS' : 'FAIL'}  ${section}`);
}
function rejects(fn: () => unknown, pattern: RegExp): boolean {
  try {
    fn();
    return false;
  } catch (err) {
    return err instanceof TrackCodecError && pattern.test(err.message);
  }
}

/** Same bytes, same length, same type */
function sameArray(a: ArrayBufferView, b: ArrayBufferView): boolean {
  if (a.constructor !== b.constructor || a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

type NumericProp = Exclude<keyof SurfaceProps, 'validTrack'>;
const PROP_KEYS: NumericProp[] = ['friction', 'wetFriction', 'rollingResistance', 'bumpHeightM', 'bumpLengthM', 'bumpRise', 'vibration', 'maxRiseM'];
const f32 = Math.fround;

/** A layer as it travels: its floats rounded to f32 */
function asF32(l: ColliderLayerData): ColliderLayerData {
  const props = { ...l.props };
  for (const k of PROP_KEYS) props[k] = f32(l.props[k]);
  const out: ColliderLayerData = { ...l, grip: f32(l.grip), uvScaleM: f32(l.uvScaleM), props };
  if (!out.override) delete out.override;
  if (!out.fallback) delete out.fallback;
  return out;
}
function sameLayer(a: ColliderLayerData, b: ColliderLayerData): string {
  const want = asF32(a);
  const keys = new Set([...Object.keys(want), ...Object.keys(b)]);
  for (const k of keys) {
    if (k === 'props') continue;
    const x = (want as unknown as Record<string, unknown>)[k];
    const y = (b as unknown as Record<string, unknown>)[k];
    if (!Object.is(x, y)) return `${k}: ${String(x)} vs ${String(y)}`;
  }
  const pk = new Set([...Object.keys(want.props), ...Object.keys(b.props)]);
  for (const k of pk) {
    const x = (want.props as unknown as Record<string, unknown>)[k];
    const y = (b.props as unknown as Record<string, unknown>)[k];
    if (!Object.is(x, y)) return `props.${k}: ${String(x)} vs ${String(y)}`;
  }
  return '';
}
function sameCollider(a: TrackColliderBuffers, b: TrackColliderBuffers): string {
  const arrays = ['tris', 'triLayer', 'triUVAt', 'triUV', 'triNormal', 'triVertNormal', 'cellStart', 'cellTris', 'cellSplit', 'cellSplitK'] as const;
  for (const k of arrays) if (!sameArray(a[k], b[k])) return `${k} differs`;
  for (const k of ['minX', 'minZ', 'nx', 'nz', 'fitted'] as const) if (!Object.is(a[k], b[k])) return `${k}: ${a[k]} vs ${b[k]}`;
  if (a.layers.length !== b.layers.length) return `layer count ${a.layers.length} vs ${b.layers.length}`;
  for (let i = 0; i < a.layers.length; i++) {
    const d = sameLayer(a.layers[i], b.layers[i]);
    if (d) return `layer ${i} ${d}`;
  }
  return '';
}
function sameWalls(a: TrackWallBuffers, b: TrackWallBuffers): string {
  for (const k of ['segments', 'cellStart', 'cellSegs'] as const) if (!sameArray(a[k], b[k])) return `${k} differs`;
  for (const k of ['minX', 'minZ', 'nx', 'nz'] as const) if (!Object.is(a[k], b[k])) return `${k}: ${a[k]} vs ${b[k]}`;
  return '';
}

// ---- synthetic data

/** A deterministic PRNG (mulberry32) */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = ['Track_Collider_Road', 'Kerb_Çıkış_T1', 'ソーセージ縁石', 'Runoff → paved', 'Pitlane_Ü', 'Grass 🌱 verge', 'Gravel_Ñ', ''];

function syntheticCollider(seed = 1): TrackColliderBuffers {
  const r = rng(seed);
  const props = (validTrack: boolean, maxRiseM: number): SurfaceProps => ({
    friction: 0.9 + r() * 0.1,
    wetFriction: 0.6 + r() * 0.3,
    rollingResistance: r() * 0.02,
    bumpHeightM: r() * 0.004,
    bumpLengthM: r(),
    bumpRise: r() * 0.02,
    vibration: r(),
    validTrack,
    maxRiseM,
  });
  const layers: ColliderLayerData[] = SURFACE_CODES.map((surface: TrackSurfaceKind, i) => {
    const layer: ColliderLayerData = {
      name: NAMES[i],
      isRoadCollider: i === 0,
      surface,
      grip: 0.8 + r() * 0.3,
      props: props(i < 2, i % 2 ? Infinity : 0.05 + r()),
      tagged: i % 3 !== 0,
      drivable: i !== 2,
      uvScaleM: i === 1 ? 0.65 : 0,
    };
    if (i === 4) layer.override = true;
    if (i === 5) layer.fallback = true;
    return layer;
  });
  // An eighth layer: an empty name, every flag on
  layers.push({ name: NAMES[7], isRoadCollider: true, surface: 'road', grip: 1, props: props(true, Infinity), tagged: true, drivable: true, uvScaleM: 1.5, override: true, fallback: true });

  const triCount = 257;
  const tris = Float32Array.from({ length: triCount * 9 }, () => (r() - 0.5) * 400);
  const triLayer = Uint8Array.from({ length: triCount }, () => Math.floor(r() * layers.length));
  let uvFill = 0;
  const triUVAt = Int32Array.from({ length: triCount }, () => (r() < 0.4 ? -1 : (uvFill += 6) - 6));
  const triUV = Float32Array.from({ length: uvFill }, () => r() * 8);
  const triNormal = Float32Array.from({ length: triCount * 3 }, () => r() * 2 - 1);
  const triVertNormal = Float32Array.from({ length: triCount * 9 }, () => r() * 2 - 1);

  // A 5 x 3 grid with dense cells 0 (2 x 2), 7 (3 x 3) and 14 (7 x 7) split into finer cells after the grid's own
  const nx = 5;
  const nz = 3;
  const cells = nx * nz;
  const cellSplit = new Int32Array(cells).fill(-1);
  const cellSplitK = new Uint8Array(cells);
  let leaves = cells;
  for (const [c, k] of [[0, 2], [7, 3], [14, 7]]) {
    cellSplit[c] = leaves;
    cellSplitK[c] = k;
    leaves += k * k;
  }
  const counts = Array.from({ length: leaves }, (_, l) => (l < cells && cellSplit[l] >= 0 ? 0 : Math.floor(r() * 9)));
  const cellStart = new Uint32Array(leaves + 1);
  for (let l = 0; l < leaves; l++) cellStart[l + 1] = cellStart[l] + counts[l];
  const cellTris = Uint32Array.from({ length: cellStart[leaves] }, () => Math.floor(r() * triCount));
  return { tris, triLayer, triUVAt, triUV, triNormal, triVertNormal, layers, minX: -200.125, minZ: -1234.5e-3, nx, nz, cellStart, cellTris, cellSplit, cellSplitK, fitted: true };
}

function syntheticWalls(seed = 2): TrackWallBuffers {
  const r = rng(seed);
  const segCount = 41;
  const nx = 4;
  const nz = 6;
  const cellStart = new Uint32Array(nx * nz + 1);
  for (let c = 0; c < nx * nz; c++) cellStart[c + 1] = cellStart[c] + Math.floor(r() * 5);
  return {
    segments: Float32Array.from({ length: segCount * 6 }, () => (r() - 0.5) * 900),
    minX: -451.75,
    minZ: 12.0625,
    nx,
    nz,
    cellStart,
    cellSegs: Uint32Array.from({ length: cellStart[nx * nz] }, () => Math.floor(r() * segCount)),
  };
}

// ---- 1-3

async function synthetic(): Promise<void> {
  await run('synthetic ground round-trips: arrays bit-exact, flags, names, f32 layer floats', () => {
    const src = syntheticCollider();
    const bytes = encodeTrackCollider(src);
    check('length is a multiple of 8', bytes.byteLength % 8 === 0, String(bytes.byteLength));
    const back = decodeTrackCollider(bytes);
    const diff = sameCollider(src, back);
    check('decoded equals source', diff === '', diff);
    check('every surface kind present', new Set(back.layers.map((l) => l.surface)).size === 7);
    check('Infinity maxRiseM kept', back.layers.filter((l) => l.props.maxRiseM === Infinity).length === src.layers.filter((l) => l.props.maxRiseM === Infinity).length);
    check('override / fallback only where set', back.layers.map((l) => `${l.override ?? '-'}${l.fallback ?? '-'}`).join(',') === '--,--,--,--,true-,-true,--,truetrue', back.layers.map((l) => `${l.override ?? '-'}${l.fallback ?? '-'}`).join(','));
    check('non-ASCII and empty names', back.layers.map((l) => l.name).join('|') === NAMES.join('|'));
    check('decoded arrays own their buffers', back.tris.byteOffset === 0 && back.tris.buffer.byteLength === back.tris.byteLength && back.cellSplitK.buffer !== back.cellSplit.buffer);
    check('fitted false round-trips', decodeTrackCollider(encodeTrackCollider({ ...src, fitted: false })).fitted === false);
    check('re-encoding is byte-identical', sameArray(encodeTrackCollider(back), bytes));
    // A blob inside a larger buffer at an odd offset (a slice of a download) decodes the same
    const host = new Uint8Array(bytes.byteLength + 3);
    host.set(bytes, 3);
    check('decodes from an unaligned view', sameCollider(src, decodeTrackCollider(host.subarray(3))) === '');
    const empty = syntheticCollider();
    const none: TrackColliderBuffers = { ...empty, tris: new Float32Array(0), triLayer: new Uint8Array(0), triUVAt: new Int32Array(0), triUV: new Float32Array(0), triNormal: new Float32Array(0), triVertNormal: new Float32Array(0), cellTris: new Uint32Array(0), cellStart: new Uint32Array(empty.cellStart.length), cellSplit: empty.cellSplit, layers: [] };
    check('a ground with no triangles or layers round-trips', sameCollider(none, decodeTrackCollider(encodeTrackCollider(none))) === '');
  });

  await run('walls round-trip, empty walls included', () => {
    const src = syntheticWalls();
    const bytes = encodeTrackWalls(src);
    check('length is a multiple of 8', bytes.byteLength % 8 === 0);
    const diff = sameWalls(src, decodeTrackWalls(bytes));
    check('decoded equals source', diff === '', diff);
    const empty: TrackWallBuffers = { segments: new Float32Array(0), minX: 0, minZ: 0, nx: 1, nz: 1, cellStart: new Uint32Array(2), cellSegs: new Uint32Array(0) };
    const eb = encodeTrackWalls(empty);
    check('empty walls round-trip', sameWalls(empty, decodeTrackWalls(eb)) === '' && eb.byteLength === LCTW_HEADER_BYTES + 8, String(eb.byteLength));
    check('walls: a grid of the wrong size refused', rejects(() => encodeTrackWalls({ ...src, nx: src.nx + 1 }), /cell starts for a 5x6 grid/));
    const bare: TrackWallBuffers = { ...empty, cellStart: new Uint32Array(0) };
    check('walls with no grid at all refused', rejects(() => encodeTrackWalls(bare), /0 cell starts for a 1x1 grid/));
  });

  await run('bytes at the documented offsets', () => {
    const src = syntheticCollider();
    const bytes = encodeTrackCollider(src);
    const v = new DataView(bytes.buffer);
    const H = LCTG_HEADER;
    check('LCTG magic reads "LCTG"', new TextDecoder().decode(bytes.subarray(0, 4)) === 'LCTG' && v.getUint32(0, true) === LCTG_MAGIC);
    check('header fields', v.getUint32(H.version, true) === 1 && v.getFloat64(H.minX, true) === src.minX && v.getFloat64(H.minZ, true) === src.minZ &&
      v.getUint32(H.nx, true) === 5 && v.getUint32(H.nz, true) === 3 && v.getUint32(H.flags, true) === LCTG_FLAG.fitted &&
      v.getUint32(H.layerCount, true) === 8 && v.getUint32(H.triCount, true) === 257 && v.getUint32(H.uvFloatCount, true) === src.triUV.length &&
      v.getUint32(H.cellStartLen, true) === src.cellStart.length && v.getUint32(H.cellTrisLen, true) === src.cellTris.length &&
      v.getUint32(H.cellSplitLen, true) === 15 && v.getUint32(H.reserved, true) === 0);
    check('header constants', LCTG_HEADER_BYTES === 64 && LCTG_LAYER_BYTES === 64 && LCTW_HEADER_BYTES === 48 && H.reserved === 60 && LCTG_LAYER.pad12 === 52 && LCTW_HEADER.reserved === 44);
    // Layer 1 (kerb): code 1, flags tagged | drivable | validTrack, its floats and name slot
    const o = LCTG_HEADER_BYTES + LCTG_LAYER_BYTES;
    const L = LCTG_LAYER;
    const k = src.layers[1];
    check('layer record', v.getUint8(o + L.surfaceCode) === 1 && v.getUint8(o + L.flags) === (LAYER_FLAG.tagged | LAYER_FLAG.drivable | LAYER_FLAG.validTrack) &&
      v.getFloat32(o + L.grip, true) === f32(k.grip) && v.getFloat32(o + L.maxRiseM, true) === Infinity && v.getFloat32(o + L.uvScaleM, true) === f32(0.65) &&
      v.getUint32(o + L.nameOffset, true) === new TextEncoder().encode(NAMES[0]).byteLength && v.getUint32(o + L.nameLen, true) === new TextEncoder().encode(NAMES[1]).byteLength);
    // tris start right after the layer table, triLayer after tris padded to 8
    const trisAt = LCTG_HEADER_BYTES + 8 * LCTG_LAYER_BYTES;
    check('tris at header + layers', v.getFloat32(trisAt, true) === src.tris[0] && v.getFloat32(trisAt + 4 * (257 * 9 - 1), true) === src.tris[257 * 9 - 1]);
    const triLayerAt = trisAt + Math.ceil((257 * 9 * 4) / 8) * 8;
    check('triLayer 8-aligned after tris', bytes[triLayerAt] === src.triLayer[0] && bytes[triLayerAt + 256] === src.triLayer[256]);
    const w = encodeTrackWalls(syntheticWalls());
    const wv = new DataView(w.buffer);
    check('LCTW magic reads "LCTW"', new TextDecoder().decode(w.subarray(0, 4)) === 'LCTW' && wv.getUint32(0, true) === LCTW_MAGIC && wv.getUint32(LCTW_HEADER.segmentCount, true) === 41);
  });

  await run('malformed blobs refused', () => {
    const good = encodeTrackCollider(syntheticCollider());
    const edit = (fn: (b: Uint8Array, v: DataView) => void) => {
      const b = good.slice();
      fn(b, new DataView(b.buffer));
      return b;
    };
    const dec = (b: Uint8Array) => () => decodeTrackCollider(b);
    check('bad magic', rejects(dec(edit((b) => (b[0] = 0x58))), /bad magic/));
    check('a wall blob is not a ground blob', rejects(dec(encodeTrackWalls(syntheticWalls())), /bad magic/));
    check('unsupported version', rejects(dec(edit((_, v) => v.setUint32(4, 2, true))), /unsupported version 2/));
    check('truncated header', rejects(dec(good.slice(0, 40)), /truncated header/));
    check('empty input', rejects(dec(new Uint8Array(0)), /truncated header/));
    check('truncated layer table', rejects(dec(good.slice(0, LCTG_HEADER_BYTES + 100)), /truncated layer table/));
    check('truncated section', rejects(dec(good.slice(0, LCTG_HEADER_BYTES + 8 * LCTG_LAYER_BYTES + 1000)), /section tris .*runs past the end/));
    check('truncated last section', rejects(dec(good.slice(0, good.byteLength - 8)), /runs past the end/));
    const longer = new Uint8Array(good.byteLength + 8);
    longer.set(good);
    check('trailing bytes', rejects(dec(longer), /8 bytes past the last section/));
    const L = LCTG_LAYER;
    const layer3 = LCTG_HEADER_BYTES + 3 * LCTG_LAYER_BYTES;
    check('bad surface code', rejects(dec(edit((b) => (b[layer3 + L.surfaceCode] = 7))), /bad surface code 7/));
    check('unknown layer flag', rejects(dec(edit((b) => (b[layer3 + L.flags] |= 0x40))), /unknown flags/));
    check('non-zero layer padding', rejects(dec(edit((b) => (b[layer3 + L.pad12 + 5] = 1))), /padding is not zero/));
    check('name offset outside the names', rejects(dec(edit((_, v) => v.setUint32(layer3 + L.nameOffset, 100000, true))), /name .*outside/));
    check('name length outside the names', rejects(dec(edit((_, v) => v.setUint32(layer3 + L.nameLen, 0xffffffff, true))), /outside|runs past/));
    check('name not UTF-8', rejects(dec(edit((b, v) => {
      const at = good.byteLength - 1;
      // The last name byte sits before the padding: find the name section's last real byte
      let end = at;
      while (b[end] === 0) end--;
      b[end] = 0xff;
      void v;
    })), /not valid UTF-8/));
    check('unknown header flag', rejects(dec(edit((_, v) => v.setUint32(LCTG_HEADER.flags, 3, true))), /unknown header flags/));
    check('non-zero reserved', rejects(dec(edit((_, v) => v.setUint32(LCTG_HEADER.reserved, 1, true))), /reserved/));
    check('non-finite origin', rejects(dec(edit((_, v) => v.setFloat64(LCTG_HEADER.minX, NaN, true))), /not finite/));
    const src = syntheticCollider();
    const trisAt = LCTG_HEADER_BYTES + 8 * LCTG_LAYER_BYTES;
    const triLayerAt = trisAt + Math.ceil((src.tris.byteLength) / 8) * 8;
    check('non-zero section padding', rejects(dec(edit((b) => (b[triLayerAt + 257] = 9))), /non-zero padding after section triLayer/));
    check('triangle layer out of range', rejects(dec(edit((b) => (b[triLayerAt] = 8))), /names layer 8 of 8/));
    const cellTrisAt = (() => {
      let at = trisAt;
      for (const a of [src.tris, src.triLayer, src.triUVAt, src.triUV, src.triNormal, src.triVertNormal, src.cellStart]) at = Math.ceil((at + a.byteLength) / 8) * 8;
      return at;
    })();
    check('cell entry out of range', rejects(dec(edit((_, v) => v.setUint32(cellTrisAt, 257, true))), /names triangle 257/));
    const cellSplitAt = Math.ceil((cellTrisAt + src.cellTris.byteLength) / 8) * 8;
    check('split past the cells', rejects(dec(edit((_, v) => v.setInt32(cellSplitAt, 10000, true))), /splits into/));
    check('split out of order', rejects(dec(edit((_, v) => v.setInt32(cellSplitAt, 16, true))), /splits into 2x2 cells at 16, want k >= 2 at 15/));
    const cellSplitKAt = Math.ceil((cellSplitAt + src.cellSplit.byteLength) / 8) * 8;
    check('split with k < 2', rejects(dec(edit((b) => (b[cellSplitKAt] = 1))), /want k >= 2/));
    check('unsplit cell with k', rejects(dec(edit((b) => (b[cellSplitKAt + 1] = 3))), /not split but has k = 3/));
    check('layer NaN refused on decode', rejects(dec(edit((_, v) => v.setFloat32(layer3 + L.friction, NaN, true))), /friction NaN is not finite/));
    check('layer -Infinity maxRiseM refused', rejects(dec(edit((_, v) => v.setFloat32(layer3 + L.maxRiseM, -Infinity, true))), /maxRiseM -Infinity/));
    check('layer +Infinity grip refused', rejects(dec(edit((_, v) => v.setFloat32(layer3 + L.grip, Infinity, true))), /grip Infinity is not finite/));

    const enc = (patch: Partial<TrackColliderBuffers>) => () => encodeTrackCollider({ ...src, ...patch });
    check('encode: tris not a multiple of 9', rejects(enc({ tris: new Float32Array(10) }), /multiple of 9/));
    check('encode: triLayer length', rejects(enc({ triLayer: new Uint8Array(3) }), /triLayer length/));
    check('encode: unknown surface', rejects(enc({ layers: [{ ...src.layers[0], surface: 'ice' as TrackSurfaceKind }] }), /unknown surface ice|names layer/));
    check('encode: non-integer nx', rejects(enc({ nx: 2.5 }), /nx 2.5 is not a u32/));
    check('encode: NaN layer float', rejects(enc({ layers: src.layers.map((l, i) => (i ? l : { ...l, props: { ...l.props, wetFriction: NaN } })) }), /wetFriction NaN is not finite/));
    check('encode: grid size mismatch', rejects(enc({ nx: 6 }), /15 cell splits for a 6x3 grid/));
    check('encode: last cellStart not the entry count', rejects(enc({ cellTris: src.cellTris.subarray(1) }), /last cellStart/));

    const wgood = encodeTrackWalls(syntheticWalls());
    check('walls: bad magic', rejects(() => decodeTrackWalls(good), /bad magic/));
    check('walls: truncated header', rejects(() => decodeTrackWalls(wgood.slice(0, 47)), /truncated header/));
    check('walls: truncated section', rejects(() => decodeTrackWalls(wgood.slice(0, wgood.byteLength - 16)), /runs past the end/));
    const wbad = wgood.slice();
    new DataView(wbad.buffer).setUint32(4, 9, true);
    check('walls: unsupported version', rejects(() => decodeTrackWalls(wbad), /unsupported version 9/));
    check('walls encode: segments not a multiple of 6', rejects(() => encodeTrackWalls({ ...syntheticWalls(), segments: new Float32Array(7) }), /multiple of 6/));
  });
}

// ---- 4
async function workerSafety(): Promise<void> {
  await run('track-codec.ts: type-only imports, no DOM or three.js', () => {
    const src = readFileSync(path.join(here, 'track-codec.ts'), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const imports = [...code.matchAll(/^\s*import\b([^'"]*)['"]([^'"]+)['"]/gm)];
    check('every import is `import type`', imports.length > 0 && imports.every((m) => /^\s*type\b/.test(m[1])), imports.map((m) => m[0].trim()).join(' | '));
    check('no require() / dynamic import', !/\brequire\(|\bimport\(/.test(code));
    check('no three.js', !/from\s+['"]three/.test(code) && !/\bTHREE\b/.test(code));
    check('no DOM globals', !/\b(window|document|HTMLElement|requestAnimationFrame|localStorage)\b/.test(code));
  });
}

// ---- 5. Istanbul Park, when its GLB is here
function istanbulDir(): string | null {
  const candidates = [path.join(repo, 'public/tracks/istanbul_park')];
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: repo, encoding: 'utf8' }).trim();
    candidates.push(path.join(path.dirname(common), 'public/tracks/istanbul_park'));
  } catch {
    // Not a git checkout
  }
  return candidates.find((d) => existsSync(path.join(d, 'istanbul_park.glb')) && existsSync(path.join(d, 'track_data.json'))) ?? null;
}

async function istanbul(): Promise<void> {
  const dir = istanbulDir();
  if (!dir) {
    console.log('SKIP  Istanbul Park GLB not reachable: real-track round-trip not run');
    return;
  }
  await run(`Istanbul Park (${path.relative(path.dirname(repo), dir)}): real colliders round-trip and answer the same`, async () => {
    const { loadGlbGeometry } = await import('../../../../scripts/lib/glb-geometry');
    const { getActiveTrackData, setActiveTrack } = await import('../../track-data');
    const { createGroundHit, TrackColliderQuery, TrackWallQuery } = await import('../f12026-car/TrackColliderQuery');
    setActiveTrack('istanbul_park', JSON.parse(readFileSync(path.join(dir, 'track_data.json'), 'utf8')));
    const track = getActiveTrackData(1200);
    const root = loadGlbGeometry(path.join(dir, 'istanbul_park.glb'));
    const ground = TrackColliderQuery.fromTrackRoot(root, undefined, { conformSurfaces: true });
    const walls = TrackWallQuery.fromTrackRoot(root);
    const gb = ground.toBuffers();
    const wb = walls.toBuffers();

    const gBytes = encodeTrackCollider(gb);
    const wBytes = encodeTrackWalls(wb);
    const gBack = decodeTrackCollider(gBytes);
    const wBack = decodeTrackWalls(wBytes);
    const gDiff = sameCollider(gb, gBack);
    const wDiff = sameWalls(wb, wBack);
    const splits = gb.cellSplit.reduce((n, s) => n + (s >= 0 ? 1 : 0), 0);
    const leaves = gb.nx * gb.nz + gb.cellSplitK.reduce((n, k) => n + k * k, 0);
    check('real ground grid: nx*nz split entries, nx*nz + sum k^2 + 1 cell starts', gb.cellSplit.length === gb.nx * gb.nz && gb.cellStart.length === leaves + 1, `${gb.cellSplit.length} / ${gb.cellStart.length}`);
    check('real wall grid: nx*nz + 1 cell starts', wb.cellStart.length === wb.nx * wb.nz + 1);
    const { TrackWallQuery: W } = await import('../f12026-car/TrackColliderQuery');
    // Built as a circuit with no wall colliders builds it: no objects
    const noWalls = new W([]);
    check('a wall-less collider (built from no objects) round-trips', sameWalls(noWalls.toBuffers(), decodeTrackWalls(encodeTrackWalls(noWalls.toBuffers()))) === '');
    check('ground: every array bit-exact, layers as f32', gDiff === '', gDiff);
    check('walls: every array bit-exact', wDiff === '', wDiff);
    console.log(`      ${ground.triangleCount} triangles, ${gb.layers.length} layers, ${splits} split cells, ${walls.segmentCount} wall segments; LCTG ${(gBytes.byteLength / 1e6).toFixed(2)} MB, LCTW ${(wBytes.byteLength / 1e3).toFixed(1)} kB`);

    // The reference the native side matches: the original buffers with their layer floats as f32 (geometry untouched)
    const reference = TrackColliderQuery.fromBuffers({ ...gb, layers: gb.layers.map(asF32) });
    const decoded = TrackColliderQuery.fromBuffers(gBack);
    const a = createGroundHit();
    const b = createGroundHit();
    const o = createGroundHit();
    let same = 0;
    let hits = 0;
    let maxDh = 0;
    let sameSurface = 0;
    for (let i = 0; i < 100; i++) {
      const smp = track.getSampleAtDistance((i / 100) * track.totalLengthM);
      const lat = ((i * 37) % 31) - 15;
      const x = smp.position.x + smp.binormal.x * lat;
      const z = smp.position.z + smp.binormal.z * lat;
      const y = smp.position.y + 2;
      const ha = reference.query(x, z, y, a);
      const hb = decoded.query(x, z, y, b);
      const ho = ground.query(x, z, y, o);
      if (ha) hits++;
      if (ha === hb && (!ha || (a.height === b.height && a.nx === b.nx && a.ny === b.ny && a.nz === b.nz && a.surface === b.surface && a.grip === b.grip && a.source === b.source))) same++;
      if (ho && hb) maxDh = Math.max(maxDh, Math.abs(o.height - b.height));
      if (!!ho === !!hb && (!ho || (o.surface === b.surface && o.source === b.source))) sameSurface++;
    }
    check('100 points: decoded ground answers bit-exact as the f32-layer reference', same === 100 && hits >= 90, `${same} / 100 identical, ${hits} on the mesh`);
    // The f32 layer floats move only the surface ripple (kerb / grass / gravel bumps): micrometres
    check('and within 10 µm of the original f64-layer collider', maxDh <= 1e-5, `max |dh| ${maxDh.toExponential(3)} m`);
    console.log(`      max |height - original (f64 layer floats)| over 100 points: ${maxDh.toExponential(3)} m`);
    check('and the same hit, surface and source as the original on all 100', sameSurface === 100, `${sameSurface} / 100`);

    const w1 = TrackWallQuery.fromBuffers(wb);
    const w2 = TrackWallQuery.fromBuffers(wBack);
    const outA = new Int32Array(64);
    const outB = new Int32Array(64);
    let wSame = 0;
    let found = 0;
    for (let i = 0; i < 100; i++) {
      const smp = track.getSampleAtDistance((i / 100) * track.totalLengthM);
      const lat = (i % 2 ? 1 : -1) * (smp.width / 2 + 3);
      const x = smp.position.x + smp.binormal.x * lat;
      const z = smp.position.z + smp.binormal.z * lat;
      const na = w1.near(x, z, 8, outA);
      const nb = w2.near(x, z, 8, outB);
      found += na;
      if (na === nb && outA.subarray(0, na).every((id, k) => id === outB[k])) wSame++;
    }
    check('100 points: decoded walls give the same segments in the same order', wSame === 100 && found > 0, `${wSame} / 100, ${found} segments found`);
  });
}

// A CommonJS run under tsx has no top-level await
void (async () => {
  await synthetic();
  await workerSafety();
  await istanbul();
  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} track codec checks passed.`);
  process.exit(failures ? 1 : 0);
})();
