/**
 * Every barrier the cars hit that stands on a circuit's road: along the lap, each wall face (the game's wall query,
 * track-colliders.ts) more than `--margin` metres inside the road's edge, from the road up to a car's height, with
 * where it is, how far in, and what is drawn there.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/tracks/walls-on-road.ts [circuit,...] [--margin 0.3] [--near 0.4] [--json out.json]
 *
 * Without circuits, every one in public/tracks/index.json whose files are here. Two edges are read: the lap's own
 * (`sample.width`), and the ground the cars drive on (`road` or `kerb` under the wall). "drawn" is the height the
 * drawn model's upright faces reach over the road within `--near` metres of the wall there: none is a wall no one can see.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as THREE from 'three';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { trackColliders } from '../../src/lib/sim/track-colliders';
import { createGroundHit, WALL_SEGMENT_STRIDE } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { loadTrackGeometry, trackModelFiles } from '../lib/glb-geometry';

const argv = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
const MARGIN_M = Number(opt('margin', '0.3'));
const STEP_M = 0.5;
/** A wall counts where it stands in this height over the road (m): a car's body */
const BODY_FROM_M = 0.15;
const BODY_TO_M = 1.0;
const DRAWN_NEAR_M = Number(opt('near', '0.4'));
const listed = argv[0] && !argv[0].startsWith('--') ? argv[0].split(',') : (JSON.parse(readFileSync('public/tracks/index.json', 'utf8')) as { id: string }[]).map((t) => t.id);

interface Hit {
  s: number;
  /** The wall's offset nearest the centre line (+ right), and how far inside the road's edge that is (m) */
  off: number;
  inM: number;
  half: number;
  x: number;
  z: number;
  y: number;
  surface: string;
  drawnM: number;
  mesh: string;
  seg: number;
}
export interface Stretch {
  circuit: string;
  from: number;
  to: number;
  side: 'left' | 'right';
  inM: number;
  atM: number;
  offM: number;
  halfM: number;
  x: number;
  z: number;
  surface: string;
  /** Share of the stretch with an upright drawn face at the wall, and those faces' meshes */
  drawnShare: number;
  meshes: string[];
  /** The lowest and highest those faces reach over the road (m) */
  drawnM: [number, number];
  segments: number;
}

function scan(id: string): Stretch[] | string {
  const file = `public/tracks/${id}/track_data.json`;
  if (!existsSync(file)) return 'no files here';
  const raw = JSON.parse(readFileSync(file, 'utf8')) as RawTrackJson & { metadata: { mesh: { url: string } } };
  const files = trackModelFiles({ id, meshUrl: raw.metadata.mesh.url });
  if (!existsSync(files.path)) return 'no model here';
  setActiveTrack(id, raw);
  const track = getActiveTrackData(1200);
  const root = loadTrackGeometry(track);
  root.updateMatrixWorld(true);
  const { ground, walls } = trackColliders(root);
  const seg = walls.segments;
  const ids = new Int32Array(16384);
  const ground1 = createGroundHit();
  const hits: Hit[] = [];
  const L = track.totalLengthM;
  for (let s = 0; s < L; s += STEP_M) {
    const m = track.getSampleAtDistance(s);
    const p = m.position;
    const tl = Math.hypot(m.tangent.x, m.tangent.z) || 1;
    const tx = m.tangent.x / tl;
    const tz = m.tangent.z / tl;
    const bl = Math.hypot(m.binormal.x, m.binormal.z) || 1;
    const rx = m.binormal.x / bl;
    const rz = m.binormal.z / bl;
    const half = m.width / 2;
    const reach = half - MARGIN_M;
    const n = walls.near(p.x, p.z, half + 1, ids);
    for (let k = 0; k < n; k++) {
      const o = ids[k] * WALL_SEGMENT_STRIDE;
      const ax = seg[o] - p.x;
      const az = seg[o + 1] - p.z;
      const bx = seg[o + 2] - p.x;
      const bz = seg[o + 3] - p.z;
      // The part of the face within this step of the lap
      const da = ax * tx + az * tz;
      const db = bx * tx + bz * tz;
      const h = STEP_M / 2 + 0.01;
      let u0 = 0;
      let u1 = 1;
      if (Math.abs(db - da) < 1e-9) {
        if (Math.abs(da) > h) continue;
      } else {
        const a = (-h - da) / (db - da);
        const b = (h - da) / (db - da);
        u0 = Math.max(0, Math.min(a, b));
        u1 = Math.min(1, Math.max(a, b));
        if (u0 > u1) continue;
      }
      const lat = (u: number) => (ax + u * (bx - ax)) * rx + (az + u * (bz - az)) * rz;
      const l0 = lat(u0);
      const l1 = lat(u1);
      const across = l0 * l1 < 0;
      const u = across ? u0 + ((u1 - u0) * l0) / (l0 - l1) : Math.abs(l0) < Math.abs(l1) ? u0 : u1;
      const off = across ? 0 : lat(u);
      if (Math.abs(off) >= reach) continue;
      const x = p.x + ax + u * (bx - ax);
      const z = p.z + az + u * (bz - az);
      const on = ground?.query(x, z, p.y + 1.5, ground1) === true;
      const y = on && Math.abs(ground1.height - p.y) < 1.5 ? ground1.height : p.y;
      if (seg[o + 4] > y + BODY_TO_M || seg[o + 5] < y + BODY_FROM_M) continue;
      hits.push({ s, off, inM: half - Math.abs(off), half, x, z, y, surface: on ? (ground1.surface ?? 'none') : 'none', drawnM: 0, mesh: '', seg: ids[k] });
    }
  }
  if (!hits.length) return [];
  drawn(root, hits);
  // Stretches: hits on one side no more than 3 m of lap apart
  const out: Stretch[] = [];
  for (const side of ['left', 'right'] as const) {
    const own = hits.filter((q) => (side === 'left') === q.off < 0).sort((a, b) => a.s - b.s);
    let run: Hit[] = [];
    const flush = () => {
      if (!run.length) return;
      const worst = run.reduce((a, b) => (b.inM > a.inM ? b : a));
      const seen = run.filter((q) => q.drawnM > 0);
      out.push({
        circuit: id,
        from: run[0].s,
        to: run[run.length - 1].s,
        side,
        inM: +worst.inM.toFixed(2),
        atM: worst.s,
        offM: +worst.off.toFixed(2),
        halfM: +worst.half.toFixed(2),
        x: +worst.x.toFixed(1),
        z: +worst.z.toFixed(1),
        surface: [...new Set(run.map((q) => q.surface))].join('/'),
        drawnShare: +(seen.length / run.length).toFixed(2),
        meshes: [...new Set(seen.map((q) => q.mesh))].slice(0, 4),
        drawnM: [+Math.min(...seen.map((q) => q.drawnM), 9).toFixed(2), +Math.max(...seen.map((q) => q.drawnM), 0).toFixed(2)],
        segments: new Set(run.map((q) => q.seg)).size,
      });
      run = [];
    };
    for (const q of own) {
      if (run.length && q.s - run[run.length - 1].s > 3) flush();
      run.push(q);
    }
    flush();
  }
  return out.sort((a, b) => a.from - b.from);
}

/** For each hit, the top over the road of the drawn model's upright faces within `DRAWN_NEAR_M` of it */
function drawn(root: THREE.Object3D, hits: Hit[]): void {
  const CELL = 4;
  const cells = new Map<string, Hit[]>();
  for (const q of hits)
    for (const dx of [-DRAWN_NEAR_M, DRAWN_NEAR_M])
      for (const dz of [-DRAWN_NEAR_M, DRAWN_NEAR_M]) {
        const key = `${Math.floor((q.x + dx) / CELL)},${Math.floor((q.z + dz) / CELL)}`;
        const list = cells.get(key) ?? [];
        if (!list.includes(q)) list.push(q);
        cells.set(key, list);
      }
  const xs = hits.map((q) => q.x);
  const zs = hits.map((q) => q.z);
  const lo = [xs.reduce((a, b) => Math.min(a, b)) - 1, zs.reduce((a, b) => Math.min(a, b)) - 1];
  const hi = [xs.reduce((a, b) => Math.max(a, b)) + 1, zs.reduce((a, b) => Math.max(a, b)) + 1];
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const tri = new THREE.Triangle();
  const n = new THREE.Vector3();
  const near = new THREE.Vector3();
  const at = new THREE.Vector3();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || /^Track_(Collider|Surface)/.test(mesh.name) || mesh.userData.collider || mesh.userData.hidden) return;
    const pos = mesh.geometry.getAttribute('position');
    const idx = mesh.geometry.getIndex();
    const count = idx ? idx.count : pos.count;
    for (let k = 0; k + 2 < count; k += 3) {
      for (let c = 0; c < 3; c++) v[c].fromBufferAttribute(pos, idx ? idx.getX(k + c) : k + c).applyMatrix4(mesh.matrixWorld);
      const x0 = Math.min(v[0].x, v[1].x, v[2].x);
      const x1 = Math.max(v[0].x, v[1].x, v[2].x);
      const z0 = Math.min(v[0].z, v[1].z, v[2].z);
      const z1 = Math.max(v[0].z, v[1].z, v[2].z);
      if (x1 < lo[0] || x0 > hi[0] || z1 < lo[1] || z0 > hi[1]) continue;
      tri.set(v[0], v[1], v[2]);
      tri.getNormal(n);
      if (Math.abs(n.y) > 0.7) continue;
      const top = Math.max(v[0].y, v[1].y, v[2].y);
      const bottom = Math.min(v[0].y, v[1].y, v[2].y);
      for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++)
        for (let j = Math.floor(z0 / CELL); j <= Math.floor(z1 / CELL); j++)
          for (const q of cells.get(`${i},${j}`) ?? []) {
            if (top < q.y + BODY_FROM_M || bottom > q.y + 2.5 || top - q.y <= q.drawnM) continue;
            // Its nearest point to the wall, at a car's body height
            for (const hy of [0.3, 0.7]) {
              tri.closestPointToPoint(at.set(q.x, Math.min(top, Math.max(bottom, q.y + hy)), q.z), near);
              if ((near.x - q.x) ** 2 + (near.z - q.z) ** 2 > DRAWN_NEAR_M ** 2) continue;
              q.drawnM = Math.min(2.5, top - q.y);
              q.mesh = mesh.name.replace(/_chunk\d+$/, '');
              break;
            }
          }
    }
  });
}

const all: Stretch[] = [];
for (const id of listed) {
  let found: Stretch[] | string;
  try {
    found = scan(id);
  } catch (e) {
    found = `failed: ${(e as Error).message}`;
  }
  if (typeof found === 'string') {
    console.log(`${id}: ${found}`);
    continue;
  }
  all.push(...found);
  console.log(`${id}: ${found.length ? '' : 'clear'}`);
  for (const r of found)
    console.log(
      `  ${r.from.toFixed(1)}-${r.to.toFixed(1)} ${r.side}: ${r.inM} m in at ${r.atM.toFixed(1)} (${r.offM} of ±${r.halfM}), (${r.x}, ${r.z}), on ${r.surface}, ${r.segments} faces, drawn ${Math.round(100 * r.drawnShare)} %${r.meshes.length ? ` ${r.meshes.join(', ')} ${r.drawnM[0]}-${r.drawnM[1]} m tall` : ''}`
    );
}
const json = opt('json', '');
if (json) writeFileSync(json, JSON.stringify(all, null, 1));
