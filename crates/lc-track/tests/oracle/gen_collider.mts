/**
 * Reference vectors for crates/lc-track's LCTG / LCTW decoders, `TrackColliderQuery` and `TrackWallQuery`, produced
 * by the TypeScript modules they port: src/lib/sim/transport/track-codec.ts and src/lib/sim/f12026-car/TrackColliderQuery.ts.
 * Every reference answer comes from `fromBuffers(decode…(bytes))`: the collider as a worker or the native side gets it.
 *
 *   synth      A small collider and walls built from meshes by the TS constructors (every resolve branch: road collider,
 *              drivable bands, raised kerbs with a capped rise, override and fallback layers, a bridge, a dense cell
 *              split into finer cells, UV ripple), their blobs (base64), the TS answers at a lattice of points and at
 *              cell and finer-cell edges, `queryMany` groups, `near` lists, and malformed blobs with the TS verdict.
 *              Committed: crates/lc-track/tests/oracle/collider_synth.txt
 *   istanbul   Istanbul Park's real ground (65,320 triangles) and walls (2,166 segments), built as the codec test builds
 *              them. The blobs (8.6 MB) go to a directory outside git; the answers at track points are committed:
 *              crates/lc-track/tests/oracle/istanbul_park.txt, with each blob's length and SHA-256.
 *
 * Floats are 16 hex digits of their f64 bits; ints are decimal. Run from a copy of the worktree's src/ and scripts/lib
 * next to the main checkout's node_modules (byte-identical sources; tsx resolves `@/` from the copy's tsconfig.json):
 *   O=<scratch>; mkdir -p $O/scripts $O/public/tracks; rsync -a <worktree>/src $O/; rsync -a <worktree>/scripts/lib $O/scripts/
 *   cp <worktree>/{tsconfig.json,package.json} $O/; ln -s <main>/node_modules $O/node_modules
 *   ln -s <main>/public/tracks/istanbul_park $O/public/tracks/istanbul_park
 *   cd $O && LC_TS_SRC=$O/src ./node_modules/.bin/tsx <worktree>/crates/lc-track/tests/oracle/gen_collider.mts synth \
 *     <worktree>/crates/lc-track/tests/oracle/collider_synth.txt
 *   cd $O && LC_TS_SRC=$O/src ./node_modules/.bin/tsx <worktree>/crates/lc-track/tests/oracle/gen_collider.mts istanbul \
 *     $O/public/tracks/istanbul_park <worktree>/target/lc-track-oracle <worktree>/crates/lc-track/tests/oracle/istanbul_park.txt
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const SRC = process.env.LC_TS_SRC;
if (!SRC) throw new Error('set LC_TS_SRC to the src/ copy');
// The same `three` the TS modules load (CommonJS, from the copy's node_modules), so `instanceof THREE.Mesh` holds
const THREE = createRequire(`${SRC}/x.js`)('three');
const tcq = await import(`${SRC}/lib/sim/f12026-car/TrackColliderQuery.ts`);
const codec = await import(`${SRC}/lib/sim/transport/track-codec.ts`);

const lines: string[] = [];
const dv = new DataView(new ArrayBuffer(8));
const hex = (v: number) => {
  dv.setFloat64(0, v, false);
  return dv.getUint32(0, false).toString(16).padStart(8, '0') + dv.getUint32(4, false).toString(16).padStart(8, '0');
};
const KINDS = ['road', 'kerb', 'sausage', 'runoff', 'pitlane', 'grass', 'gravel'];
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** The layer index a hit names: its `source`, the first layer of that name */
function layerIndex(layers: { name: string }[], source: string): number {
  const i = layers.findIndex((l) => l.name === source);
  if (i < 0) throw new Error(`no layer named ${source}`);
  return i;
}

/** `<ok> [h nx ny nz surface layer]`: a full hit */
function hitFields(ok: boolean, h: { height: number; nx: number; ny: number; nz: number; surface: string; source: string }, layers: { name: string }[]): string {
  if (!ok) return '0';
  return `1 ${hex(h.height)} ${hex(h.nx)} ${hex(h.ny)} ${hex(h.nz)} ${KINDS.indexOf(h.surface)} ${layerIndex(layers, h.source)}`;
}

type Ground = InstanceType<typeof tcq.TrackColliderQuery>;
type Walls = InstanceType<typeof tcq.TrackWallQuery>;

/**
 * query + queryBase at one point: `q <x> <z> <probe> <query fields> | <base ok> <base fields>`. queryBase writes `out`
 * whenever query found ground, even when it then answers false (a kerb alone); its fields are `=` when they are
 * query's, and absent when query found nothing
 */
function recPoint(g: Ground, layers: { name: string }[], x: number, z: number, probe: number): void {
  const a = tcq.createGroundHit();
  const ok = g.query(x, z, probe, a);
  const b = tcq.createGroundHit();
  const okB = g.queryBase(x, z, probe, b);
  const qa = hitFields(ok, a, layers);
  const qb = ok ? hitFields(true, b, layers) : '';
  lines.push(`q ${hex(x)} ${hex(z)} ${hex(probe)} ${qa} | ${okB ? 1 : 0}${ok ? ' ' + (qb === qa ? '=' : qb.slice(2)) : ''}`);
}

/** A decoded layer: `L <i> <name utf8 hex | -> <surface> <flag bits> <grip friction wetFriction rollingResistance bumpHeightM bumpLengthM bumpRise vibration maxRiseM uvScaleM>` */
function recLayers(b: { layers: Record<string, any>[]; minX: number; minZ: number; nx: number; nz: number; fitted: boolean; tris: Float32Array }): void {
  lines.push(`meta ${hex(b.minX)} ${hex(b.minZ)} ${b.nx} ${b.nz} ${b.fitted ? 1 : 0} ${b.tris.length / 9}`);
  b.layers.forEach((l, i) => {
    const F = codec.LAYER_FLAG;
    const flags = (l.isRoadCollider ? F.isRoadCollider : 0) | (l.tagged ? F.tagged : 0) | (l.drivable ? F.drivable : 0) | (l.override ? F.override : 0) | (l.fallback ? F.fallback : 0) | (l.props.validTrack ? F.validTrack : 0);
    const p = l.props;
    const floats = [l.grip, p.friction, p.wetFriction, p.rollingResistance, p.bumpHeightM, p.bumpLengthM, p.bumpRise, p.vibration, p.maxRiseM, l.uvScaleM];
    lines.push(`L ${i} ${Buffer.from(l.name, 'utf8').toString('hex') || '-'} ${KINDS.indexOf(l.surface)} ${flags} ${floats.map(hex).join(' ')}`);
  });
}

/** queryMany over `xs, zs` with `fullCount`: `m <n> <full> <probe> <xs..> <zs..> <mask> then per found point its fields (h only past fullCount)` */
function recMany(g: Ground, layers: { name: string }[], xs: number[], zs: number[], probe: number, full: number): void {
  const outs = xs.map(() => tcq.createGroundHit());
  const mask = g.queryMany(xs, zs, xs.length, probe, outs, full);
  const per = outs.map((o, i) => (!(mask & (1 << i)) ? '' : i < full ? hitFields(true, o, layers).slice(2) : hex(o.height)));
  lines.push(`m ${xs.length} ${full} ${hex(probe)} ${xs.map(hex).join(' ')} ${zs.map(hex).join(' ')} ${mask} ${per.filter((s) => s).join(' ')}`.trimEnd());
}

/** near: `n <x> <z> <r> <cap> <count> <ids..>` */
function recNear(w: Walls, x: number, z: number, r: number, cap: number): number {
  const out = new Int32Array(cap);
  const n = w.near(x, z, r, out);
  lines.push(`n ${hex(x)} ${hex(z)} ${hex(r)} ${cap} ${n}${n ? ' ' + Array.from(out.subarray(0, n)).join(' ') : ''}`);
  return n;
}

// ---------------------------------------------------------------------------------------------------------------------
// synth

const grade = (x: number, z: number) => 0.02 * x + 0.01 * z;

/** A grid mesh over [x0, x1] × [z0, z1] in `sx` × `sz` steps; `keep` drops quads; `uv` adds TEXCOORD_0 */
function gridMesh(name: string, x0: number, z0: number, x1: number, z1: number, sx: number, sz: number, y: (x: number, z: number) => number,
  opts: { userData?: Record<string, unknown>; uv?: (x: number, z: number) => [number, number]; keep?: (x: number, z: number) => boolean } = {}) {
  const nx = Math.max(1, Math.round((x1 - x0) / sx));
  const nz = Math.max(1, Math.round((z1 - z0) / sz));
  const pos: number[] = [];
  const uv: number[] = [];
  for (let j = 0; j <= nz; j++) {
    for (let i = 0; i <= nx; i++) {
      const x = x0 + ((x1 - x0) * i) / nx;
      const z = z0 + ((z1 - z0) * j) / nz;
      pos.push(x, y(x, z), z);
      if (opts.uv) uv.push(...opts.uv(x, z));
    }
  }
  const index: number[] = [];
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i;
      const cx = x0 + ((x1 - x0) * (i + 0.5)) / nx;
      const cz = z0 + ((z1 - z0) * (j + 0.5)) / nz;
      if (opts.keep && !opts.keep(cx, cz)) continue;
      // Alternate the diagonal, as exported quads do
      if ((i + j) % 2) index.push(a, a + nx + 1, a + 1, a + 1, a + nx + 1, a + nx + 2);
      else index.push(a, a + nx + 2, a + 1, a, a + nx + 1, a + nx + 2);
    }
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  if (opts.uv) geom.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geom.setIndex(index);
  const mesh = new THREE.Mesh(geom);
  mesh.name = name;
  Object.assign(mesh.userData, opts.userData ?? {});
  return mesh;
}

/** A vertical wall along the polyline `pts`, from y0 to y1 (two triangles per panel) */
function wallMesh(name: string, pts: [number, number][], y0: number, y1: number) {
  const pos: number[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    pos.push(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y0, az, bx, y1, bz, ax, y1, az);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const mesh = new THREE.Mesh(geom);
  mesh.name = name;
  mesh.userData.collider = 'wall';
  return mesh;
}

function synthGround(): Ground {
  const hole = (x: number, z: number) => !(x > 48 && z < 6);
  const sources = [
    { object: gridMesh('Track_Collider_Road', 0, 0, 60, 40, 6, 6.6667, (x, z) => grade(x, z) - 0.02, { keep: hole, userData: { collider: 'road' } }), isRoadCollider: true },
    { object: gridMesh('Track_Asphalt_Road', 0, 10, 60, 22, 4, 4, (x, z) => grade(x, z) + 0.03 * Math.sin(x / 5), { userData: { surface: 'road' } }) },
    { object: gridMesh('Track_Kerbs', 0, 22, 60, 23.2, 3, 0.6, (x, z) => grade(x, z) + 0.03 * Math.sin((Math.PI * (z - 22)) / 1.2), { userData: { surface: 'kerb' }, uv: (x, z) => [x / 6, (z - 22) / 1.2] }) },
    { object: gridMesh('Kerb_Çıkış_Sausage', 0, 8.6, 60, 9.4, 4, 0.8, (x, z) => grade(x, z) + 0.08, { userData: { surface: 'sausage', maxRiseM: 0.03 } }) },
    { object: gridMesh('Track_Runoff_Paint', 0, 23.2, 60, 30, 5, 3.4, (x, z) => grade(x, z) - 0.02, { userData: { surface: 'runoff', grip: 0.5 } }) },
    { object: gridMesh('Terrain', 0, 0, 60, 40, 7.5, 8, (x, z) => grade(x, z) - 0.06, { keep: hole, userData: { surface: 'grass', grip: 0.7 } }) },
    { object: gridMesh('Gravel 🌱 trap', 40, 26, 56, 38, 4, 4, (x, z) => grade(x, z) - 0.04, { userData: { surface: 'gravel', uvScaleM: 2.5 }, uv: (x, z) => [x / 2.5, (z - 26) / 12] }) },
    { object: gridMesh('Pit road', 4, 30, 20, 38, 4, 4, (x, z) => grade(x, z) - 0.3, { userData: { surface: 'pitlane', overrideGround: true } }) },
    { object: gridMesh('Bridge deck (fallback)', 50, 0, 60, 8, 5, 4, (x, z) => grade(x, z) + 1.8, { userData: { surface: 'road', fallbackGround: true } }) },
    { object: gridMesh('Overpass', 10, 31, 16, 37, 3, 3, (x, z) => grade(x, z) + 4, { userData: { surface: 'road' } }) },
    { object: gridMesh('Track_Kerbs_Dense', 44.1, 12.1, 47.9, 15.9, 0.38, 0.38, (x, z) => grade(x, z) + 0.035 + 0.01 * Math.sin(3 * x), { userData: { surface: 'kerb' }, uv: (x, z) => [x / 6, (z - 12.1) / 3.8] }) },
    { object: wallMesh('Track_Asphalt_Road_Skirt', [[0, 10], [20, 10]], -1, 0.3), surface: 'road' },
    { object: gridMesh('Grass verge', 0, 30, 30, 31, 5, 1, (x, z) => grade(x, z) - 0.01, { userData: { surface: 'grass' } }) },
    // A kerb fitted 2 cm under the road: carries the wheel and names the surface only on a fitted collider
    { object: gridMesh('Sunken kerb', 30, 14, 40, 16, 2.5, 1, (x, z) => grade(x, z) + 0.03 * Math.sin(x / 5) - 0.02, { userData: { surface: 'kerb' } }) },
    // In the hole, clear of every base: a kerb alone, and an untagged mesh alone
    { object: gridMesh('Lone kerb', 48.2, 1, 49.8, 4, 0.8, 1.5, (x, z) => grade(x, z) + 0.02, { userData: { surface: 'kerb' } }) },
    { object: gridMesh('Untagged prop', 48.2, 4.5, 49.8, 6, 0.8, 1.5, (x, z) => grade(x, z)) },
    // Thirty-four tagged decals stacked over one spot: more than the 32 tags a point keeps
    ...Array.from({ length: 34 }, (_, k) => ({ object: gridMesh(`Decal ${k}`, 2, 38, 4, 39.5, 2, 1.5, (x, z) => grade(x, z) - 0.04 - 0.001 * k, { userData: { surface: 'grass' } }) })),
  ];
  return new tcq.TrackColliderQuery(sources, undefined, { conformSurfaces: true });
}

function synthWalls(): Walls {
  const curve: [number, number][] = Array.from({ length: 13 }, (_, i) => [20 + 10 * Math.cos((Math.PI * i) / 12), 31.5 + 5 * Math.sin((Math.PI * i) / 12)]);
  const objects = [
    wallMesh('Track_Collider_Wall_Left', Array.from({ length: 21 }, (_, i) => [i * 3, 7.5] as [number, number]), 0, 1.2),
    wallMesh('Track_Collider_Wall_Right', curve, 0, 1),
    wallMesh('Track_Collider_Wall_Diag', [[2, 2], [58, 38]], 0, 1),
    wallMesh('Track_Collider_Wall_Stub', [[33.3, 12.2], [33.9, 12.25]], 0, 0.8),
  ];
  return new tcq.TrackWallQuery(objects);
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');

/** Section start offsets of an LCTG blob (from its header) */
function lctgSections(bytes: Uint8Array): Record<string, number> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const L = v.getUint32(36, true);
  const tri = v.getUint32(40, true);
  const counts: [string, number][] = [
    ['tris', tri * 36], ['triLayer', tri], ['triUVAt', tri * 4], ['triUV', v.getUint32(44, true) * 4], ['triNormal', tri * 12], ['triVertNormal', tri * 36],
    ['cellStart', v.getUint32(48, true) * 4], ['cellTris', v.getUint32(52, true) * 4], ['cellSplit', v.getUint32(56, true) * 4], ['cellSplitK', v.getUint32(56, true)], ['names', 0],
  ];
  const out: Record<string, number> = {};
  let at = 64 + 64 * L;
  for (const [k, n] of counts) {
    out[k] = at;
    at = Math.ceil((at + n) / 8) * 8;
  }
  return out;
}

type Op = { op: 'set'; at: number; bytes: number[] } | { op: 'trunc'; len: number } | { op: 'append'; n: number };
const u32le = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const f32le = (v: number) => Array.from(new Uint8Array(new Float32Array([v]).buffer));
const f64le = (v: number) => Array.from(new Uint8Array(new Float64Array([v]).buffer));
function apply(base: Uint8Array, op: Op): Uint8Array {
  if (op.op === 'trunc') return base.slice(0, op.len);
  if (op.op === 'append') {
    const b = new Uint8Array(base.byteLength + op.n);
    b.set(base);
    return b;
  }
  const b = base.slice();
  b.set(op.bytes, op.at);
  return b;
}
/** The TS refusal's reason, as one word the Rust test maps its error variants to */
function category(msg: string): string {
  const cats: [RegExp, string][] = [
    [/truncated header/, 'header'], [/bad magic/, 'magic'], [/unsupported version/, 'version'], [/unknown header flags/, 'hflags'],
    [/reserved/, 'reserved'], [/origin is not finite/, 'origin'], [/layers \(a triangle/, 'layercount'], [/truncated layer table/, 'layertable'],
    [/bad surface code/, 'surface'], [/unknown flags/, 'lflags'], [/padding is not zero/, 'lpad'], [/is not finite|neither finite/, 'lfloat'],
    [/runs past the end/, 'past'], [/non-zero padding after/, 'pad'], [/past the last section/, 'trailing'], [/name .*outside/, 'name'],
    [/not valid UTF-8/, 'utf8'], [/names layer/, 'trilayer'], [/UVs at/, 'uv'], [/at least one cell/, 'gridsmall'], [/cellStart\[0\]/, 'cs0'],
    [/last cellStart/, 'csend'], [/past the .* cell entries/, 'cspast'], [/cellStart decreases/, 'csdec'], [/names (triangle|segment)/, 'entry'],
    [/cell splits for/, 'splitcount'], [/splits into/, 'splitorder'], [/not split but has/, 'unsplitk'], [/cell starts/, 'cscount'],
  ];
  for (const [re, c] of cats) if (re.test(msg)) return c;
  throw new Error(`uncategorised: ${msg}`);
}
function recReject(kind: 'g' | 'w', name: string, base: Uint8Array, op: Op): void {
  const b = apply(base, op);
  let verdict = 'ok';
  let names = '';
  try {
    const out = kind === 'g' ? codec.decodeTrackCollider(b) : codec.decodeTrackWalls(b);
    if (kind === 'g') names = ' ' + (out as { layers: { name: string }[] }).layers.map((l) => Buffer.from(l.name, 'utf8').toString('hex') || '-').join(',');
  } catch (e) {
    if (!(e instanceof codec.TrackCodecError)) throw e;
    verdict = category((e as Error).message);
  }
  const args = op.op === 'set' ? `${op.at} ${Buffer.from(op.bytes).toString('hex')}` : op.op === 'trunc' ? `${op.len}` : `${op.n}`;
  lines.push(`r ${kind} ${name} ${verdict} ${op.op} ${args}${names}`);
}

function synth(outFile: string): void {
  const built = synthGround();
  const gBytes = codec.encodeTrackCollider(built.toBuffers());
  const walls = synthWalls();
  const wBytes = codec.encodeTrackWalls(walls.toBuffers());
  const noWalls = new tcq.TrackWallQuery([]);
  const ewBytes = codec.encodeTrackWalls(noWalls.toBuffers());
  // Walls whose grid sections need padding: 3 cell starts and 1 entry (12 and 4 bytes, each padded to 8)
  const pwBytes = codec.encodeTrackWalls({ segments: new Float32Array([1, 2, 3, 6, 0, 1]), minX: 0.5, minZ: -3, nx: 1, nz: 2, cellStart: new Uint32Array([0, 1, 1]), cellSegs: new Uint32Array([0]) });
  // The reference: the colliders as decoded, fitted and (the header flag cleared) not
  const unfitted = gBytes.slice();
  new DataView(unfitted.buffer).setUint32(32, 0, true);
  const grounds: [string, Ground][] = [
    ['fitted', tcq.TrackColliderQuery.fromBuffers(codec.decodeTrackCollider(gBytes))],
    ['unfitted', tcq.TrackColliderQuery.fromBuffers(codec.decodeTrackCollider(unfitted))],
  ];
  const w = tcq.TrackWallQuery.fromBuffers(codec.decodeTrackWalls(wBytes));
  const gb = codec.decodeTrackCollider(gBytes);
  lines.push(`lctg ${b64(gBytes)}`);
  lines.push(`lctw ${b64(wBytes)}`);
  lines.push(`lctw_empty ${b64(ewBytes)}`);
  lines.push(`lctw_pad ${b64(pwBytes)}`);
  recLayers(gb);
  const splits = Array.from(gb.cellSplit as Int32Array).map((s, c) => [s, c, gb.cellSplitK[c]]).filter(([s]) => s >= 0);
  console.error(`synth: ${gb.tris.length / 9} triangles, ${gb.layers.length} layers, grid ${gb.nx}x${gb.nz} at (${gb.minX}, ${gb.minZ}), splits ${JSON.stringify(splits)}; LCTG ${gBytes.byteLength} B, LCTW ${wBytes.byteLength} B (${walls.segmentCount} segments)`);

  for (const [label, g] of grounds) {
    lines.push(`ground ${label}`);
    const layers = gb.layers;
    // The unfitted reading on a third of everything
    const sub = label === 'fitted' ? 1 : 3;
    // A lattice over the collider and past its edges; a low probe (under the overpass, over the bridge deck) every third point
    for (let i = 0; i < 22 * 16; i += sub) {
      const x = -1.5 + (i % 22) * 2.95 + ((i * 7) % 10) * 0.031;
      const z = -1.5 + Math.floor(i / 22) * 2.85 + ((i * 3) % 10) * 0.027;
      recPoint(g, layers, x, z, i % 3 === 1 ? 3.0 + grade(x, z) : 100);
    }
    // The bands' edges and the kerbs, densely across them
    for (let i = 0; i < 112; i += sub) {
      const x = 1.3 + ((i * 3.77) % 57);
      const z = [8.55, 8.62, 9.0, 9.38, 9.45, 9.99, 10.01, 21.99, 22.0, 22.3, 22.6, 22.9, 23.19, 23.21, 29.99, 30.01][i % 16];
      recPoint(g, layers, x, z, 100);
    }
    if (sub > 1) {
      for (let gi = 0; gi < 12; gi++) {
        const x = 0.7 + ((gi * 7.31) % 58);
        const z = 0.4 + ((gi * 3.17) % 39);
        recMany(g, layers, [x, x + 0.1, x - 0.1, x, x], [z, z, z, z + 0.15, z - 0.15], 100, gi % 2 ? 1 : 5);
      }
      continue;
    }
    // Grid cell edges and the finer cells' edges of the split ones, just either side
    for (let cx = 0; cx <= gb.nx; cx += 3) {
      for (const e of [-1e-9, 0, 1e-9]) recPoint(g, layers, gb.minX + 4 * cx + e, gb.minZ + 4 * 4 + 1.3, 100);
    }
    for (const [, c, k] of splits) {
      const cx = c % gb.nx;
      const cz = (c - cx) / gb.nx;
      for (let j = 0; j <= k; j++) {
        for (const e of [-1e-9, 0, 1e-9]) {
          recPoint(g, layers, gb.minX + 4 * cx + (4 * j) / k + e, gb.minZ + 4 * cz + 1.7, 100);
          recPoint(g, layers, gb.minX + 4 * cx + 2.1, gb.minZ + 4 * cz + (4 * j) / k + e, 100);
        }
      }
    }
    // The sunken kerb, the lone kerb, the untagged prop and the decal stack
    for (let i = 0; i < 30; i++) recPoint(g, layers, 30.2 + i * 0.33, 14.1 + (i % 7) * 0.27, 100);
    for (let i = 0; i < 24; i += sub) recPoint(g, layers, 48.3 + (i % 4) * 0.45, [1.2, 2.5, 3.9, 4.7, 5.5, 5.9][i % 6], 100);
    for (let i = 0; i < 6; i += sub) recPoint(g, layers, 2.2 + i * 0.3, 38.6, 100);
    // Off the grid and NaN
    for (const [x, z] of [[gb.minX - 1e-9, 10], [gb.minX + 4 * gb.nx, 10], [10, gb.minZ + 4 * gb.nz], [NaN, 10], [10, Infinity]]) recPoint(g, layers, x, z, 100);
    // queryMany: contact-patch groups (some straddling cells), height-only past point 0 on odd groups
    for (let gi = 0; gi < 36; gi++) {
      const x = 0.7 + ((gi * 7.31) % 58);
      const z = 0.4 + ((gi * 3.17) % 39);
      const xs = [x, x + 0.1, x - 0.1, x, x];
      const zs = [z, z, z, z + 0.15, z - 0.15];
      recMany(g, layers, xs, zs, gi % 4 === 0 ? 3.0 + grade(x, z) : 100, gi % 2 ? 1 : 5);
    }
    // Eight points over a cell corner (the TS's most), every one full
    for (let gi = 0; gi < 12; gi++) {
      const x = gb.minX + 4 * (1 + gi) ;
      const z = gb.minZ + 4 * (1 + (gi % 8));
      const xs = [-0.3, 0.3, -0.3, 0.3, 0, 0.05, -0.05, 0.31].map((d) => x + d);
      const zs = [-0.2, -0.2, 0.2, 0.2, 0, 0.05, -0.05, -0.31].map((d) => z + d);
      recMany(g, layers, xs, zs, 100, 8);
    }
  }

  lines.push('walls');
  let found = 0;
  for (let i = 0; i < 150; i++) {
    const x = -3 + ((i * 4.37) % 66);
    const z = -3 + ((i * 2.91) % 46);
    const r = [0.5, 3, 8, 25][i % 4];
    found += recNear(w, x, z, r, i % 7 === 0 ? 3 : 64);
  }
  for (const [x, z, r] of [[NaN, 5, 3], [5, 5, -1], [5, 5, Infinity], [30, 7.5, 0]]) recNear(w, x, z, r, 64);
  console.error(`synth walls: ${found} segments found over 150 near queries`);

  // Malformed blobs and their TS verdicts
  const s = lctgSections(gBytes);
  const L = gb.layers.length;
  const lay = (i: number) => 64 + 64 * i;
  const namesLen = gb.layers.reduce((n: number, l: { name: string }) => n + Buffer.byteLength(l.name, 'utf8'), 0);
  const rej = (name: string, op: Op) => recReject('g', name, gBytes, op);
  rej('good', { op: 'append', n: 0 });
  rej('bad_magic', { op: 'set', at: 0, bytes: [0x58] });
  rej('version_2', { op: 'set', at: 4, bytes: u32le(2) });
  rej('header_40', { op: 'trunc', len: 40 });
  rej('empty', { op: 'trunc', len: 0 });
  rej('layer_table', { op: 'trunc', len: 64 + 100 });
  rej('trunc_tris', { op: 'trunc', len: s.tris + 1000 });
  rej('trunc_last', { op: 'trunc', len: gBytes.byteLength - 8 });
  rej('trunc_1', { op: 'trunc', len: gBytes.byteLength - 1 });
  rej('trailing_8', { op: 'append', n: 8 });
  rej('trailing_1', { op: 'append', n: 1 });
  rej('surface_7', { op: 'set', at: lay(3), bytes: [7] });
  rej('surface_255', { op: 'set', at: lay(0), bytes: [255] });
  rej('layer_flag_40', { op: 'set', at: lay(3) + 1, bytes: [gBytes[lay(3) + 1] | 0x40] });
  rej('layer_flag_80', { op: 'set', at: lay(1) + 1, bytes: [gBytes[lay(1) + 1] | 0x80] });
  rej('pad16', { op: 'set', at: lay(2) + 3, bytes: [1] });
  rej('pad12', { op: 'set', at: lay(3) + 52 + 5, bytes: [1] });
  rej('name_offset', { op: 'set', at: lay(3) + 44, bytes: u32le(100000) });
  rej('name_len_max', { op: 'set', at: lay(3) + 48, bytes: u32le(0xffffffff) });
  rej('name_offset_end', { op: 'set', at: lay(L - 1) + 44, bytes: u32le(namesLen) });
  const nameAt = (i: number) => s.names + gb.layers.slice(0, i).reduce((n: number, l: { name: string }) => n + Buffer.byteLength(l.name, 'utf8'), 0);
  rej('utf8_ff', { op: 'set', at: nameAt(1) + 2, bytes: [0xff] });
  rej('utf8_overlong', { op: 'set', at: nameAt(1), bytes: [0xc0, 0x80] });
  rej('utf8_surrogate', { op: 'set', at: nameAt(1), bytes: [0xed, 0xa0, 0x80] });
  rej('utf8_cut', { op: 'set', at: nameAt(3) + 4, bytes: [0xc4] });
  rej('name_bom', { op: 'set', at: nameAt(1), bytes: [0xef, 0xbb, 0xbf] });
  rej('hflags_3', { op: 'set', at: 32, bytes: u32le(3) });
  rej('hflags_top', { op: 'set', at: 32, bytes: u32le(0x80000001) });
  rej('reserved', { op: 'set', at: 60, bytes: u32le(1) });
  rej('minx_nan', { op: 'set', at: 8, bytes: f64le(NaN) });
  rej('minz_inf', { op: 'set', at: 16, bytes: f64le(Infinity) });
  rej('minx_ninf', { op: 'set', at: 8, bytes: f64le(-Infinity) });
  rej('layers_256', { op: 'set', at: 36, bytes: u32le(256) });
  rej('layers_200', { op: 'set', at: 36, bytes: u32le(200) });
  rej('layers_minus1', { op: 'set', at: 36, bytes: u32le(L - 1) });
  rej('tricount_plus1', { op: 'set', at: 40, bytes: u32le(gb.tris.length / 9 + 1) });
  rej('tricount_max', { op: 'set', at: 40, bytes: u32le(0xffffffff) });
  rej('uvcount_max', { op: 'set', at: 44, bytes: u32le(0xffffffff) });
  rej('celltris_len_max', { op: 'set', at: 52, bytes: u32le(0xffffffff) });
  const tri = gb.tris.length / 9;
  if (tri % 8 === 0) throw new Error('want padding after triLayer');
  rej('section_pad', { op: 'set', at: s.triLayer + tri, bytes: [9] });
  rej('trilayer_L', { op: 'set', at: s.triLayer, bytes: [L] });
  rej('trilayer_255', { op: 'set', at: s.triLayer + 5, bytes: [255] });
  const uvTri = Array.from(gb.triUVAt as Int32Array).findIndex((u) => u >= 0);
  rej('uvat_minus2', { op: 'set', at: s.triUVAt + 4 * uvTri, bytes: u32le(-2 >>> 0) });
  rej('uvat_past', { op: 'set', at: s.triUVAt + 4 * uvTri, bytes: u32le(gb.triUV.length - 5) });
  rej('uvat_last', { op: 'set', at: s.triUVAt + 4 * uvTri, bytes: u32le(gb.triUV.length - 6) });
  rej('uvat_none', { op: 'set', at: s.triUVAt + 4 * uvTri, bytes: u32le(0xffffffff) });
  rej('cs0', { op: 'set', at: s.cellStart, bytes: u32le(1) });
  rej('cs_dec', { op: 'set', at: s.cellStart + 4 * 3, bytes: u32le(gb.cellTris.length) });
  rej('cs_past', { op: 'set', at: s.cellStart + 4 * 3, bytes: u32le(gb.cellTris.length + 1) });
  rej('cs_end', { op: 'set', at: s.cellStart + 4 * (gb.cellStart.length - 1), bytes: u32le(gb.cellTris.length - 1) });
  rej('celltri_tri', { op: 'set', at: s.cellTris, bytes: u32le(tri) });
  rej('celltri_last', { op: 'set', at: s.cellTris + 4 * (gb.cellTris.length - 1), bytes: u32le(0xffffffff) });
  const firstSplit = splits[0][1] as number;
  const unsplit = Array.from(gb.cellSplit as Int32Array).findIndex((x) => x < 0);
  rej('split_far', { op: 'set', at: s.cellSplit + 4 * firstSplit, bytes: u32le(10000) });
  rej('split_order', { op: 'set', at: s.cellSplit + 4 * firstSplit, bytes: u32le((splits[0][0] as number) + 1) });
  rej('split_minus2', { op: 'set', at: s.cellSplit + 4 * firstSplit, bytes: u32le(-2 >>> 0) });
  rej('split_k1', { op: 'set', at: s.cellSplitK + firstSplit, bytes: [1] });
  rej('split_k_more', { op: 'set', at: s.cellSplitK + firstSplit, bytes: [(splits[0][2] as number) + 1] });
  rej('unsplit_k3', { op: 'set', at: s.cellSplitK + unsplit, bytes: [3] });
  rej('unsplit_now_split', { op: 'set', at: s.cellSplit + 4 * unsplit, bytes: u32le(gb.nx * gb.nz) });
  rej('nx_plus1', { op: 'set', at: 24, bytes: u32le(gb.nx + 1) });
  rej('nz_0', { op: 'set', at: 28, bytes: u32le(0) });
  rej('friction_nan', { op: 'set', at: lay(3) + 8, bytes: f32le(NaN) });
  rej('maxrise_ninf', { op: 'set', at: lay(3) + 36, bytes: f32le(-Infinity) });
  rej('maxrise_inf', { op: 'set', at: lay(3) + 36, bytes: f32le(Infinity) });
  rej('maxrise_nan', { op: 'set', at: lay(3) + 36, bytes: f32le(NaN) });
  rej('grip_inf', { op: 'set', at: lay(3) + 4, bytes: f32le(Infinity) });
  rej('uvscale_nan', { op: 'set', at: lay(2) + 40, bytes: f32le(NaN) });
  rej('vibration_ninf', { op: 'set', at: lay(4) + 32, bytes: f32le(-Infinity) });
  rej('bumprise_neg0', { op: 'set', at: lay(4) + 28, bytes: f32le(-0) });
  rej('tri_nan_kept', { op: 'set', at: s.tris + 4, bytes: f32le(NaN) });

  const wrej = (name: string, op: Op) => recReject('w', name, wBytes, op);
  const wv = new DataView(wBytes.buffer);
  const segs = wv.getUint32(32, true);
  const csAt = 48 + Math.ceil((segs * 24) / 8) * 8;
  const csLen = wv.getUint32(36, true);
  const segsAt = Math.ceil((csAt + csLen * 4) / 8) * 8;
  wrej('good', { op: 'append', n: 0 });
  recReject('w', 'ground_blob', gBytes, { op: 'append', n: 0 });
  wrej('header_47', { op: 'trunc', len: 47 });
  wrej('trunc_16', { op: 'trunc', len: wBytes.byteLength - 16 });
  wrej('trunc_1', { op: 'trunc', len: wBytes.byteLength - 1 });
  wrej('trailing_8', { op: 'append', n: 8 });
  wrej('version_9', { op: 'set', at: 4, bytes: u32le(9) });
  wrej('reserved', { op: 'set', at: 44, bytes: u32le(1) });
  wrej('minx_nan', { op: 'set', at: 8, bytes: f64le(NaN) });
  wrej('minz_ninf', { op: 'set', at: 16, bytes: f64le(-Infinity) });
  wrej('nx_plus1', { op: 'set', at: 24, bytes: u32le(wv.getUint32(24, true) + 1) });
  wrej('segcount_plus1', { op: 'set', at: 32, bytes: u32le(segs + 1) });
  wrej('segcount_max', { op: 'set', at: 32, bytes: u32le(0xffffffff) });
  wrej('cs0', { op: 'set', at: csAt, bytes: u32le(1) });
  wrej('cs_dec', { op: 'set', at: csAt + 8, bytes: u32le(0xffffff) });
  wrej('entry', { op: 'set', at: segsAt, bytes: u32le(segs) });
  wrej('seg_nan_kept', { op: 'set', at: 48, bytes: f32le(NaN) });
  recReject('w', 'empty_good', ewBytes, { op: 'append', n: 0 });
  recReject('w', 'empty_cs1', ewBytes, { op: 'set', at: 52, bytes: u32le(1) });
  if (pwBytes.byteLength !== 48 + 24 + 16 + 8) throw new Error(`padded walls: ${pwBytes.byteLength} bytes`);
  recReject('w', 'pad_good', pwBytes, { op: 'append', n: 0 });
  recReject('w', 'pad_cellstart', pwBytes, { op: 'set', at: 48 + 24 + 12, bytes: [1] });
  recReject('w', 'pad_cellsegs', pwBytes, { op: 'set', at: 48 + 24 + 16 + 7, bytes: [0x80] });
  recReject('w', 'pad_trunc_pad', pwBytes, { op: 'trunc', len: 48 + 24 + 16 + 4 });

  writeFileSync(outFile, lines.join('\n') + '\n');
  console.error(`wrote ${outFile}: ${lines.length} records, ${(Buffer.byteLength(lines.join('\n')) / 1e3).toFixed(0)} kB`);
}

// ---------------------------------------------------------------------------------------------------------------------
// istanbul

async function istanbul(dir: string, blobDir: string, outFile: string): Promise<void> {
  const { loadGlbGeometry } = await import(`${SRC}/../scripts/lib/glb-geometry.ts`);
  const { getActiveTrackData, setActiveTrack } = await import(`${SRC}/lib/track-data.ts`);
  setActiveTrack('istanbul_park', JSON.parse(readFileSync(path.join(dir, 'track_data.json'), 'utf8')));
  const track = getActiveTrackData(1200);
  const root = loadGlbGeometry(path.join(dir, 'istanbul_park.glb'));
  const built = tcq.TrackColliderQuery.fromTrackRoot(root, undefined, { conformSurfaces: true });
  const builtWalls = tcq.TrackWallQuery.fromTrackRoot(root);
  const gBytes = codec.encodeTrackCollider(built.toBuffers());
  const wBytes = codec.encodeTrackWalls(builtWalls.toBuffers());
  mkdirSync(blobDir, { recursive: true });
  writeFileSync(path.join(blobDir, 'istanbul_park.lctg'), gBytes);
  writeFileSync(path.join(blobDir, 'istanbul_park.lctw'), wBytes);
  const gb = codec.decodeTrackCollider(gBytes);
  const g = tcq.TrackColliderQuery.fromBuffers(gb);
  const w = tcq.TrackWallQuery.fromBuffers(codec.decodeTrackWalls(wBytes));
  const layers = gb.layers;
  console.error(`istanbul: ${gb.tris.length / 9} triangles, walls ${w.segmentCount}; layers ${JSON.stringify(layers.map((l: Record<string, unknown>) => [l.name, l.surface, l.isRoadCollider, l.tagged, l.drivable, l.override ?? false, l.fallback ?? false, (l.props as { maxRiseM: number }).maxRiseM, l.uvScaleM]))}`);
  lines.push(`blob lctg ${gBytes.byteLength} ${sha256(gBytes)}`);
  lines.push(`blob lctw ${wBytes.byteLength} ${sha256(wBytes)}`);
  recLayers(gb);

  let hits = 0;
  // Round the lap: across the road and well off it, probes 2 m over the road, and 0.5 m under it every fifth point
  const N = 320;
  for (let i = 0; i < N; i++) {
    const smp = track.getSampleAtDistance((i / N) * track.totalLengthM);
    const lat = ((i * 37) % 41) - 20;
    const x = smp.position.x + smp.binormal.x * lat;
    const z = smp.position.z + smp.binormal.z * lat;
    const probe = smp.position.y + (i % 5 === 4 ? -0.5 : 2);
    recPoint(g, layers, x, z, probe);
    if (lines[lines.length - 1].startsWith('q ') && lines[lines.length - 1].split(' ')[4] === '1') hits++;
  }
  // The split cells: a lattice of their finer cells' edges and centres, either side of each edge
  const splits = Array.from(gb.cellSplit as Int32Array).map((s, c) => [s, c, gb.cellSplitK[c]]).filter(([s]) => s >= 0);
  for (const [, c, k] of splits) {
    const cx = c % gb.nx;
    const cz = (c - cx) / gb.nx;
    for (let j = 0; j <= k; j++) {
      for (const e of [-1e-7, 0, 1e-7, 2 / k]) {
        recPoint(g, layers, gb.minX + 4 * cx + (4 * j) / k + e, gb.minZ + 4 * cz + 4 * ((j * 0.37) % 1), 1e4);
        recPoint(g, layers, gb.minX + 4 * cx + 4 * ((j * 0.61) % 1), gb.minZ + 4 * cz + (4 * j) / k + e, 1e4);
      }
    }
  }
  // 4 m cell edges along the lap, and off the grid
  for (let i = 0; i < 60; i++) {
    const smp = track.getSampleAtDistance(((i + 0.5) / 60) * track.totalLengthM);
    const ex = gb.minX + 4 * Math.round((smp.position.x - gb.minX) / 4);
    recPoint(g, layers, ex + [-1e-7, 0, 1e-7][i % 3], smp.position.z, smp.position.y + 2);
  }
  for (const [x, z] of [[gb.minX - 0.01, gb.minZ + 100], [gb.minX + 4 * gb.nx, gb.minZ + 100], [gb.minX + 100, gb.minZ + 4 * gb.nz + 1e-9]]) recPoint(g, layers, x, z, 1e4);
  // queryMany: five-point patches on the lap (height only past the centre on odd ones), eight points over cell corners
  for (let i = 0; i < 120; i++) {
    const smp = track.getSampleAtDistance(((i + 0.25) / 120) * track.totalLengthM);
    const lat = ((i * 13) % 25) - 12;
    const x = smp.position.x + smp.binormal.x * lat;
    const z = smp.position.z + smp.binormal.z * lat;
    const fx = smp.tangent.x;
    const fz = smp.tangent.z;
    const xs = [x, x + fx * 0.12, x - fx * 0.12, x + fz * 0.16, x - fz * 0.16];
    const zs = [z, z + fz * 0.12, z - fz * 0.12, z - fx * 0.16, z + fx * 0.16];
    recMany(g, layers, xs, zs, smp.position.y + 2, i % 2 ? 1 : 5);
  }
  for (let i = 0; i < 40; i++) {
    const smp = track.getSampleAtDistance(((i + 0.75) / 40) * track.totalLengthM);
    const x = gb.minX + 4 * Math.round((smp.position.x - gb.minX) / 4);
    const z = gb.minZ + 4 * Math.round((smp.position.z - gb.minZ) / 4);
    const xs = [-0.3, 0.3, -0.3, 0.3, 0, 0.05, -0.05, 0.31].map((d) => x + d);
    const zs = [-0.2, -0.2, 0.2, 0.2, 0, 0.05, -0.05, -0.31].map((d) => z + d);
    recMany(g, layers, xs, zs, smp.position.y + 2, 8);
  }
  // Walls: both road edges, and points with wide radii (segments listed in many cells)
  let found = 0;
  for (let i = 0; i < 240; i++) {
    const smp = track.getSampleAtDistance((i / 240) * track.totalLengthM);
    const lat = (i % 2 ? 1 : -1) * (smp.width / 2 + 3);
    const x = smp.position.x + smp.binormal.x * lat;
    const z = smp.position.z + smp.binormal.z * lat;
    found += recNear(w, x, z, [8, 2, 20][i % 3], i % 10 === 0 ? 4 : 64);
  }
  writeFileSync(outFile, lines.join('\n') + '\n');
  console.error(`wrote ${outFile}: ${lines.length} records (${hits} of ${N} lap points on the ground, ${splits.length} split cells, ${found} wall segments found), ${(Buffer.byteLength(lines.join('\n')) / 1e3).toFixed(0)} kB`);
}

const [mode, ...args] = process.argv.slice(2);
if (mode === 'synth') synth(args[0]);
else if (mode === 'istanbul') await istanbul(args[0], args[1], args[2]);
else throw new Error('usage: gen_collider.mts synth <out> | istanbul <track dir> <blob dir> <out>');
