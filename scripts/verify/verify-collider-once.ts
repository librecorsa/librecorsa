/**
 * A circuit's ground is read from its model once: a draft finds the holes and the pit road, and is finished with what
 * they add (`TrackColliderQuery.withAdded`). It has to be, bit for bit, the collider that was built by reading the whole
 * model a second time with those meshes in it:
 *  - on made-up ground of every kind (indexed or not, nested, turned, with slivers, walls and crowded cells), with
 *    meshes added inside its bounds, past them, or none;
 *  - its corners are welded by their own table (`KeyNumbers`), which numbers them as a `Map` does;
 *  - on real circuits through `trackColliders`, the walls too, against the old way of building.
 *
 *   npx tsx scripts/verify/verify-collider-once.ts [trackId ...]
 */
import { existsSync, readFileSync } from 'node:fs';
import * as THREE from 'three';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { createGroundHit, KeyNumbers, TrackColliderQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { trackColliders, type TrackColliders } from '../../src/lib/sim/track-colliders';
import { DEFAULT_SURFACE_TABLE } from '../../src/lib/sim/track-surfaces';
import { loadGlbGeometry, trackModelFiles } from '../lib/glb-geometry';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};

/** The first thing two colliders' data differ in, or '' */
function difference(a: object, b: object): string {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  for (const key of keys) {
    const x = (a as Record<string, unknown>)[key];
    const y = (b as Record<string, unknown>)[key];
    if (ArrayBuffer.isView(x) && ArrayBuffer.isView(y)) {
      const bytes = (v: ArrayBufferView) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
      if (x.constructor !== y.constructor || !bytes(x).equals(bytes(y))) return key;
    } else if (JSON.stringify(x) !== JSON.stringify(y)) return key;
  }
  return '';
}

/** A small deterministic generator, so a failure replays */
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

// --- Made-up ground ---

const KINDS = ['road', 'kerb', 'sausage', 'runoff', 'pitlane', 'gravel', 'grass'] as const;

/** A sheet of ground with bumps, a few slivers and upright faces; its corners shared, or each face's own */
function sheet(rand: () => number, x: number, z: number, sizeM: number, n: number): THREE.Mesh {
  const geom = new THREE.PlaneGeometry(sizeM, sizeM * 0.7, n, n);
  geom.rotateX(-Math.PI / 2);
  const pos = geom.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    pos.setY(i, rand() * 0.4);
    if (rand() < 0.03) pos.setXYZ(i, pos.getX(Math.max(0, i - 1)), pos.getY(Math.max(0, i - 1)) + (rand() < 0.5 ? 0 : 4), pos.getZ(Math.max(0, i - 1)));
  }
  if (rand() < 0.4) geom.deleteAttribute('uv');
  const mesh = new THREE.Mesh(rand() < 0.5 ? geom : geom.toNonIndexed());
  mesh.position.set(x, rand(), z);
  mesh.rotation.y = rand() * 6;
  return mesh;
}

function madeUp(seed: number): { root: THREE.Group; added: THREE.Mesh[] } {
  const rand = rng(seed);
  const root = new THREE.Group();
  root.position.set(rand() * 20 - 10, 0, rand() * 20 - 10);
  const road = sheet(rand, 0, 0, 160, 24);
  road.name = 'Track_Collider_Road';
  road.userData = { collider: 'road' };
  root.add(road);
  for (let i = 0, n = 2 + Math.floor(rand() * 7); i < n; i++) {
    // Now and then a crowd of small faces on one spot (its cells are split), and some a level down in a group
    const crowd = rand() < 0.3;
    const mesh = sheet(rand, rand() * 120 - 60, rand() * 120 - 60, crowd ? 5 : 20 + rand() * 60, crowd ? 24 : 4 + Math.floor(rand() * 16));
    mesh.name = `Track_Surface_${i}`;
    const tags = { surface: KINDS[Math.floor(rand() * KINDS.length)], ...(rand() < 0.3 ? { grip: 0.9 } : {}), ...(rand() < 0.2 ? { maxRiseM: 0.05 } : {}) };
    if (rand() < 0.4) {
      const group = new THREE.Group();
      group.name = mesh.name;
      group.userData = tags;
      group.position.y = 0.2;
      group.add(mesh, sheet(rand, rand() * 50, rand() * 50, 12, 6));
      root.add(group);
    } else {
      mesh.userData = tags;
      root.add(mesh);
    }
  }
  const past = seed % 3 === 0;
  const added = Array.from({ length: seed % 5 }, (_, i) => {
    const mesh = sheet(rand, past ? 200 + i * 30 : rand() * 60 - 30, past ? -150 : rand() * 60 - 30, 25, 12);
    mesh.name = `Track_Surface_Pitlane_${i}`;
    mesh.userData = { surface: KINDS[Math.floor(rand() * KINDS.length)], ...(i % 2 ? { overrideGround: true } : { fallbackGround: true }) };
    return mesh;
  });
  return { root, added };
}

const CASES = 60;
let same = 0;
let sameAnswers = 0;
let asked = 0;
let onGround = 0;
let normals = 0;
let split = 0;
const wrong: string[] = [];
for (let seed = 1; seed <= CASES; seed++) {
  const conformSurfaces = seed % 2 === 0;
  const options = { conformSurfaces, skipConformPass: true };
  const { root, added } = madeUp(seed);
  const draft = TrackColliderQuery.fromTrackRoot(root, DEFAULT_SURFACE_TABLE, { ...options, draft: true });
  const first = TrackColliderQuery.fromTrackRoot(root, DEFAULT_SURFACE_TABLE, options);
  const rand = rng(1000 + seed);
  const a = createGroundHit();
  const b = createGroundHit();
  for (let i = 0; i < 500; i++) {
    const x = rand() * 200 - 100;
    const z = rand() * 200 - 100;
    const y = rand() < 0.5 ? 10 : rand() * 2;
    const hitA = draft.query(x, z, y, a);
    const hitB = first.query(x, z, y, b);
    asked++;
    if (hitB) onGround++;
    if (hitA && !Number.isNaN(a.nx + a.ny + a.nz)) normals++;
    if (hitA === hitB && (!hitB || (Object.is(a.height, b.height) && a.surface === b.surface && Object.is(a.grip, b.grip) && JSON.stringify(a.props) === JSON.stringify(b.props) && a.source === b.source))) sameAnswers++;
  }
  if (added.length) root.add(...added);
  const again = TrackColliderQuery.fromTrackRoot(root, DEFAULT_SURFACE_TABLE, options).toBuffers();
  const once = draft.withAdded(added).toBuffers();
  const d = difference(again, once);
  if (d) wrong.push(`${seed}: ${d}`);
  else same++;
  if (again.cellSplit.some((c) => c >= 0)) split++;
}
check('made-up ground: finished from a draft, the same bytes as built again', same === CASES, wrong.join(', ') || `${same} of ${CASES}, ${split} with crowded cells`);
check("a draft's heights, surfaces and grip are the finished collider's", sameAnswers === asked && onGround > asked / 4, `${sameAnswers} of ${asked}, ${onGround} on the ground`);
check('and it has no normals, so nothing can use them unnoticed', normals === 0);
{
  const { root } = madeUp(1);
  const draft = TrackColliderQuery.fromTrackRoot(root, DEFAULT_SURFACE_TABLE, { draft: true });
  const finished = draft.withAdded([]);
  const throws = (fn: () => unknown) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  check('only a draft can be added to, and once', throws(() => draft.withAdded([])) && throws(() => finished.withAdded([])));
}

{
  // Keys as the welded corners make them: past 32 bits, seen again and again, more of them than was said
  const rand = rng(5);
  let wrongNumbers = 0;
  let seen = 0;
  for (const span of [50, 3000, 4e9, 3e13]) {
    for (const expected of [1, 700, 40_000]) {
      const map = new Map<number, number>();
      const numbers = new KeyNumbers(expected);
      const keys: number[] = [];
      for (let i = 0; i < 20_000; i++) {
        const key = i % 3 && keys.length ? keys[Math.floor(rand() * keys.length)] + (i % 5 ? 0 : 1) : Math.floor(rand() * span);
        keys.push(key);
        if (!map.has(key)) map.set(key, map.size);
        if (numbers.of(key) !== map.get(key)) wrongNumbers++;
      }
      if (numbers.count !== map.size) wrongNumbers++;
      seen += map.size;
    }
  }
  check('the welded corners are numbered as a Map numbers them', wrongNumbers === 0, `${seen} keys`);
}

// --- Real circuits ---

/** `trackColliders` as it built the ground before: in full, then in full again with the added meshes in the root */
function oldWay(root: THREE.Object3D): TrackColliders {
  const real = TrackColliderQuery.fromTrackRoot;
  TrackColliderQuery.fromTrackRoot = (from, table, options = {}) => {
    const { conformSurfaces } = options;
    const full = real.call(TrackColliderQuery, from, table, { ...options, draft: false });
    full.withAdded = (added) => (added.length ? real.call(TrackColliderQuery, from, table, { conformSurfaces, skipConformPass: true }) : full);
    return full;
  };
  try {
    return trackColliders(root);
  } finally {
    TrackColliderQuery.fromTrackRoot = real;
  }
}

const timed = (fn: () => TrackColliders): { made: TrackColliders; ms: number } => {
  const t0 = performance.now();
  const made = fn();
  return { made, ms: performance.now() - t0 };
};

const tracks = process.argv.slice(2).length ? process.argv.slice(2) : ['rwanda_official', 'rwanda_official_short'];
for (const id of tracks) {
  const dataPath = `public/tracks/${id}/track_data.json`;
  if (!existsSync(dataPath)) {
    console.log(`SKIP  ${id}: no track data here (a hosted circuit not downloaded)`);
    continue;
  }
  setActiveTrack(id, JSON.parse(readFileSync(dataPath, 'utf8')) as RawTrackJson);
  const track = getActiveTrackData(1200);
  const model = trackModelFiles({ id, meshUrl: track.meshUrl });
  if (!existsSync(model.path)) {
    console.log(`SKIP  ${id}: no model here (a hosted circuit not downloaded)`);
    continue;
  }
  const load = () => loadGlbGeometry(model.path, model.shared);
  // Each from its own copy of the model: fitting the surfaces changes it. The first pair warms the code up
  let old = timed(() => oldWay(load()));
  let now = timed(() => trackColliders(load()));
  const roots = Array.from({ length: 6 }, () => load());
  const olds: number[] = [];
  const nows: number[] = [];
  for (let i = 0; i < 6; i += 2) {
    old = timed(() => oldWay(roots[i]));
    now = timed(() => trackColliders(roots[i + 1]));
    olds.push(old.ms);
    nows.push(now.ms);
  }
  const mid = (v: number[]) => v.sort((p, q) => p - q)[v.length >> 1].toFixed(0);
  const was = old.made.ground?.toBuffers();
  const is = now.made.ground?.toBuffers();
  const added = is?.layers.filter((l) => l.override || l.fallback).map((l) => l.name) ?? [];
  const d = was && is ? difference(was, is) : 'no ground';
  check(`${id}: the ground is the old way's, bit for bit`, !d, d || `${is!.tris.length / 9} triangles, added: ${added.join(' ')}`);
  check(`${id}: and so are the walls`, !difference(old.made.walls.toBuffers(), now.made.walls.toBuffers()));
  console.log(`      ${id}: all colliders in ${mid(nows)} ms, ${mid(olds)} ms the old way`);
}

console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nAll collider build checks passed');
process.exit(failures.length ? 1 : 0);
