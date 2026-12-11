/**
 * Where a circuit's barrier colliders stand against its drawn barriers, along a stretch of the lap: for each step, on
 * each side, the road's edge, the collider wall the cars hit (the game's wall query, track-colliders.ts) and the
 * nearest drawn barrier face past the road's edge (the model's own walls, rails, fences and tyre stacks), each as an
 * offset from the centreline (m), and how far inside the drawn barrier the collider stands. A car's side reaches the
 * collider with its centre about half its width inside it: a collider inside the drawn barrier is a wall the player
 * hits in the air in front of the one they see.
 *
 *   npx tsx scripts/tracks/barrier-offsets.ts <circuit> <from m> <to m> [--step 5] [--drawn ARMCO,WALLBOT,...] [--json out.json]
 *   npx tsx scripts/tracks/barrier-offsets.ts <circuit> --at 397,2850 [...]
 *
 * `--at` measures at the lap distances listed instead (where scripts/ai/wall-hit-scan.ts saw a car touch a barrier).
 * `--drawn` names the model's barrier meshes (a mesh name, or its `_chunkN` parts); without it, every mesh under
 * Track_Model whose faces stand near vertical and at least 0.35 m tall counts (signs and buildings too: check the
 * names it prints).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import * as THREE from 'three';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { trackColliders } from '../../src/lib/sim/track-colliders';
import { WALL_SEGMENT_STRIDE } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { loadTrackGeometry } from '../lib/glb-geometry';

const argv = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
const [trackId, fromArg, toArg] = argv;
const at = opt('at', '').split(',').filter(Boolean).map(Number);
if (!trackId || (!at.length && (fromArg === undefined || toArg === undefined))) {
  console.error('usage: barrier-offsets.ts <circuit> (<from m> <to m> [--step 5] | --at s1,s2) [--drawn A,B] [--json out.json]');
  process.exit(2);
}
const step = Number(opt('step', '5'));
const drawnNames = opt('drawn', '').split(',').filter(Boolean);

const raw = JSON.parse(readFileSync(`public/tracks/${trackId}/track_data.json`, 'utf8')) as RawTrackJson;
setActiveTrack(trackId, raw);
const track = getActiveTrackData(1200);
const root = loadTrackGeometry(track);
root.updateMatrixWorld(true);
const walls = trackColliders(root).walls;

/** Drawn barrier faces: near-vertical triangles at least 0.35 m tall, world space, from the named meshes or all scenery */
interface Tri {
  a: THREE.Vector3;
  b: THREE.Vector3;
  c: THREE.Vector3;
  mesh: string;
}
const tris: Tri[] = [];
const isDrawn = (name: string) => {
  const base = name.replace(/_chunk\d+$/, '');
  if (drawnNames.length) return drawnNames.includes(base);
  return !/^Track_(Collider|Surface)/.test(base);
};
root.traverse((o) => {
  const mesh = o as THREE.Mesh;
  if (!mesh.isMesh || !isDrawn(mesh.name)) return;
  const pos = mesh.geometry.getAttribute('position');
  const idx = mesh.geometry.getIndex();
  const count = idx ? idx.count : pos.count;
  const v = (k: number) => new THREE.Vector3().fromBufferAttribute(pos, idx ? idx.getX(k) : k).applyMatrix4(mesh.matrixWorld);
  for (let k = 0; k + 2 < count; k += 3) {
    const a = v(k);
    const b = v(k + 1);
    const c = v(k + 2);
    const n = new THREE.Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a));
    const len = n.length();
    if (len < 1e-9 || Math.abs(n.y) > 0.3 * len) continue;
    if (Math.max(a.y, b.y, c.y) - Math.min(a.y, b.y, c.y) < 0.35) continue;
    tris.push({ a, b, c, mesh: mesh.name.replace(/_chunk\d+$/, '') });
  }
});
/** The faces by the grid cells their plan-view bounds overlap, so a station only looks at those near it */
const CELL_M = 16;
const grid = new Map<string, number[]>();
tris.forEach((tri, k) => {
  const x0 = Math.floor(Math.min(tri.a.x, tri.b.x, tri.c.x) / CELL_M);
  const x1 = Math.floor(Math.max(tri.a.x, tri.b.x, tri.c.x) / CELL_M);
  const z0 = Math.floor(Math.min(tri.a.z, tri.b.z, tri.c.z) / CELL_M);
  const z1 = Math.floor(Math.max(tri.a.z, tri.b.z, tri.c.z) / CELL_M);
  for (let i = x0; i <= x1; i++)
    for (let j = z0; j <= z1; j++) {
      const key = `${i},${j}`;
      const list = grid.get(key);
      if (list) list.push(k);
      else grid.set(key, [k]);
    }
});
const seen = new Int32Array(tris.length).fill(-1);
/** The faces within `r` metres (plan view) of a point, each once */
function trisNear(x: number, z: number, r: number, stamp: number): Tri[] {
  const out: Tri[] = [];
  for (let i = Math.floor((x - r) / CELL_M); i <= Math.floor((x + r) / CELL_M); i++)
    for (let j = Math.floor((z - r) / CELL_M); j <= Math.floor((z + r) / CELL_M); j++)
      for (const k of grid.get(`${i},${j}`) ?? []) {
        if (seen[k] === stamp) continue;
        seen[k] = stamp;
        out.push(tris[k]);
      }
  return out;
}

/** Offsets (from the centreline, + right) where the plane square to the lap at `p` (normal `t`) cuts a segment */
function cut(p: THREE.Vector3, t: THREE.Vector3, r: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number | null {
  const da = (a.x - p.x) * t.x + (a.z - p.z) * t.z;
  const db = (b.x - p.x) * t.x + (b.z - p.z) * t.z;
  if (da * db > 0 || da === db) return null;
  const u = da / (da - db);
  const x = a.x + u * (b.x - a.x);
  const z = a.z + u * (b.z - a.z);
  return (x - p.x) * r.x + (z - p.z) * r.z;
}

interface Row {
  s: number;
  half: number;
  colliderL: number | null;
  colliderR: number | null;
  drawnL: number | null;
  drawnR: number | null;
  drawnMeshL: string | null;
  drawnMeshR: string | null;
}
const rows: Row[] = [];
const ids = new Int32Array(4096);
const stations: number[] = [];
if (at.length) stations.push(...at);
else for (let s = Number(fromArg); s <= Number(toArg) + 1e-6; s += step) stations.push(s);
for (const [stamp, s] of stations.entries()) {
  const sample = track.getSampleAtDistance(s);
  const p = sample.position;
  const t = new THREE.Vector3(sample.tangent.x, 0, sample.tangent.z).normalize();
  const r = new THREE.Vector3(sample.binormal.x, 0, sample.binormal.z).normalize();
  const half = sample.width / 2;
  // The collider: the nearest wall face past the road's edge on each side
  let colliderL: number | null = null;
  let colliderR: number | null = null;
  const n = walls.near(p.x, p.z, 45, ids);
  for (let k = 0; k < n; k++) {
    const o = ids[k] * WALL_SEGMENT_STRIDE;
    const seg = walls.segments;
    const off = cut(p, t, r, new THREE.Vector3(seg[o], 0, seg[o + 1]), new THREE.Vector3(seg[o + 2], 0, seg[o + 3]));
    if (off === null || Math.abs(off) > 45) continue;
    if (off < 0 && (colliderL === null || off > colliderL)) colliderL = off;
    if (off > 0 && (colliderR === null || off < colliderR)) colliderR = off;
  }
  // The drawn barrier: the nearest drawn face past the road's edge less half a metre (a wall can stand on the edge)
  let drawnL: number | null = null;
  let drawnR: number | null = null;
  let drawnMeshL: string | null = null;
  let drawnMeshR: string | null = null;
  for (const tri of trisNear(p.x, p.z, 50, stamp)) {
    if (Math.abs((tri.a.x - p.x) * t.x + (tri.a.z - p.z) * t.z) > 30) continue;
    // Only faces at about the road's height here (not a bridge or a grandstand's roof above it)
    const ymin = Math.min(tri.a.y, tri.b.y, tri.c.y);
    if (ymin > p.y + 4 || Math.max(tri.a.y, tri.b.y, tri.c.y) < p.y - 6) continue;
    for (const [a, b] of [
      [tri.a, tri.b],
      [tri.b, tri.c],
      [tri.c, tri.a],
    ] as const) {
      const off = cut(p, t, r, a, b);
      if (off === null || Math.abs(off) < half - 0.5 || Math.abs(off) > 45) continue;
      if (off < 0 && (drawnL === null || off > drawnL)) {
        drawnL = off;
        drawnMeshL = tri.mesh;
      }
      if (off > 0 && (drawnR === null || off < drawnR)) {
        drawnR = off;
        drawnMeshR = tri.mesh;
      }
    }
  }
  rows.push({ s, half, colliderL, colliderR, drawnL, drawnR, drawnMeshL, drawnMeshR });
}

const f = (v: number | null) => (v === null ? '     -' : v.toFixed(2).padStart(6));
const gap = (collider: number | null, drawn: number | null) => (collider === null || drawn === null ? '     -' : (Math.abs(drawn) - Math.abs(collider)).toFixed(2).padStart(6));
console.log(`${trackId}: ${tris.length} drawn barrier faces${drawnNames.length ? ` (${drawnNames.join(', ')})` : ''}; offsets from the centreline (m, + right)`);
console.log('     s   edge | colL  drawnL  inside | colR  drawnR  inside | drawn left / right');
for (const r of rows) {
  console.log(
    `${r.s.toFixed(0).padStart(6)} ${r.half.toFixed(2).padStart(6)} |${f(r.colliderL)}${f(r.drawnL)}  ${gap(r.colliderL, r.drawnL)} |${f(r.colliderR)}${f(r.drawnR)}  ${gap(r.colliderR, r.drawnR)} | ${r.drawnMeshL ?? '-'} / ${r.drawnMeshR ?? '-'}`
  );
}
if (opt('json', '')) writeFileSync(opt('json', ''), JSON.stringify({ trackId, step, drawn: drawnNames, rows }, null, 1));
process.exit(0);
