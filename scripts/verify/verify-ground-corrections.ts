/**
 * Holes in the converted ground filled in code (src/lib/sim/ground-corrections.ts):
 *
 * 1. on a synthetic hole: the drawn ground fills it, its rim meets the ground round it, the ground round it stays; another
 *    number of drawn faces (another model), an open hole without an outline and a circuit with nothing listed stay as
 *    they are;
 * 2. at each listed circuit, with its model on disk: every listed hole has no ground in the model and has it now, on the
 *    listed surfaces, close to the drawn height, its steps at the rim small, and all the ground the model has is as it was.
 *
 *   npx tsx scripts/verify/verify-ground-corrections.ts
 */
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createGroundHit, TrackColliderQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { GROUND_CORRECTIONS, type GroundCorrection, groundCorrections } from '../../src/lib/sim/ground-corrections';
import { trackColliders } from '../../src/lib/sim/track-colliders';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { loadTrackGeometry } from '../lib/glb-geometry';
import { missingCircuitFile, noteSkip } from '../lib/hosted-files';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};
const table = GROUND_CORRECTIONS as Record<string, readonly GroundCorrection[]>;
/** Runs `f` with `list` as `id`'s corrections (null: none) */
function withListed<T>(id: string, list: readonly GroundCorrection[] | null, f: () => T): T {
  const own = table[id];
  if (list) table[id] = list;
  else delete table[id];
  try {
    return f();
  } finally {
    if (own) table[id] = own;
    else delete table[id];
  }
}

/** A level rectangle x0..x1 × z0..z1 at height y, two faces */
function slab(name: string, x0: number, z0: number, x1: number, z1: number, y: number, data: Record<string, unknown>): THREE.Mesh {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute([x0, y, z0, x0, y, z1, x1, y, z1, x0, y, z0, x1, y, z1, x1, y, z0], 3));
  const mesh = new THREE.Mesh(geom);
  mesh.name = name;
  mesh.userData = data;
  return mesh;
}

{
  // Ground round a 10 m square hole, grass drawn over all of it 0.1 m higher
  const root = new THREE.Group();
  root.add(slab('Track_Collider_Road', -40, -40, 40, -5, 0, { collider: 'road' }));
  const grass = { surface: 'grass' };
  root.add(slab('Track_Surface_Grass', -40, -5, -5, 5, 0, grass), slab('Track_Surface_Grass', 5, -5, 40, 5, 0, grass), slab('Track_Surface_Grass', -40, 5, 40, 40, 0, grass));
  const drawn = slab('Lawn_chunk0', -40, -40, 40, 40, 0.1, { materialName: 'LAWN' });
  root.add(drawn);
  root.updateMatrixWorld(true);
  const ground = TrackColliderQuery.fromTrackRoot(root);
  const hit = createGroundHit();
  const listed: GroundCorrection = { at: [0, 0.1, 0], drawn: { LAWN: 'grass' }, faces: 2 };
  const fill = (c: GroundCorrection | null, over = root) => withListed('test', c && [c], () => groundCorrections('test', over, ground));
  const own = fill(listed);
  root.add(...own);
  const now = TrackColliderQuery.fromTrackRoot(root);
  root.remove(...own);
  check('A hole: no ground before, the drawn grass at its drawn height now', !ground.query(0, 0, 2, hit) && now.query(0, 0, 2, hit) && hit.surface === 'grass' && Math.abs(hit.height - 0.1) < 1e-6);
  let step = 0;
  let kept = true;
  for (let k = -4.95; k < 5; k += 0.1)
    for (const [x, z, ox, oz] of [[-4.999, k, -5.001, k], [4.999, k, 5.001, k], [k, -4.999, k, -5.001], [k, 4.999, k, 5.001]]) {
      if (!now.query(x, z, 2, hit)) step = Infinity;
      step = Math.max(step, Math.abs(hit.height));
      kept &&= now.query(ox, oz, 2, hit) && hit.height === 0;
    }
  check('... its rim meets the ground round it', step < 0.002, `${(step * 1000).toFixed(1)} mm at most`);
  check('... and the ground round it is as it was', kept);
  check('Another number of drawn faces (another model) leaves it open', fill({ ...listed, faces: 3 }).length === 0);
  const open = new THREE.Group();
  open.add(slab('Track_Collider_Road', -40, -40, 40, -5, 0, { collider: 'road' }), drawn.clone());
  open.updateMatrixWorld(true);
  const openGround = TrackColliderQuery.fromTrackRoot(open);
  const at = (c: GroundCorrection) => withListed('test', [c], () => groundCorrections('test', open, openGround));
  check('Ground that just ends is no hole', at({ ...listed, at: [0, 0.1, 40] }).length === 0);
  check('... with an outline it is filled within it', at({ ...listed, within: [[-10, -10], [10, -10], [10, 10], [-10, 10]] }).length === 1);
  check('A circuit with nothing listed adds nothing', fill(null).length === 0);
}

for (const [id, listed] of Object.entries(GROUND_CORRECTIONS)) {
  const missing = missingCircuitFile(id);
  if (missing) {
    noteSkip(`${id}'s ground`, missing);
    continue;
  }
  setActiveTrack(id, JSON.parse(readFileSync(`public/tracks/${id}/track_data.json`, 'utf8')) as RawTrackJson);
  const track = getActiveTrackData(1200);
  const was = withListed(id, null, () => trackColliders(loadTrackGeometry(track)).ground);
  const now = trackColliders(loadTrackGeometry(track)).ground;
  if (!was || !now) throw new Error(`${id}: no road collider`);
  const a = createGroundHit();
  const b = createGroundHit();
  for (const c of listed) {
    const [cx, y, cz] = c.at;
    const s = track.projectWorldToTrack(cx, cz).s;
    const kinds = new Set(Object.values(c.drawn));
    let filled = 0;
    let other = 0;
    let changed = 0;
    let crossings = 0;
    let steps = 0;
    let worst = 0;
    for (const along of [0, 1])
      for (let r = -50; r <= 50; r += 0.5) {
        let last: { y: number; fill: boolean } | null = null;
        for (let q = -50; q <= 50; q += 0.05) {
          const x = cx + (along ? r : q);
          const z = cz + (along ? q : r);
          const on = now.query(x, z, y + 4, a);
          const before = was.query(x, z, y + 4, b);
          // (a kerb over the hole is a wheel's ground before and after; with ground under it now it may stand on that)
          if (before && b.surface !== 'kerb' && (!on || a.height !== b.height || a.surface !== b.surface)) changed++;
          if (!on) {
            last = null;
            continue;
          }
          if (!before) {
            filled++;
            if (!kinds.has(a.surface!)) other++;
          }
          if (last && last.fill === before) {
            crossings++;
            const d = Math.abs(a.height - last.y);
            worst = Math.max(worst, d);
            if (d > 0.03) steps++;
          }
          last = { y: a.height, fill: !before };
        }
      }
    const name = `${id}, ${s.toFixed(0)} m`;
    check(`${name}: no ground in the model, filled now`, !was.query(cx, cz, y + 4, b) && now.query(cx, cz, y + 4, a) && Math.abs(a.height - y) < 0.05, `${(filled * 0.05 * 0.5 * 0.5).toFixed(0)} m²`);
    check(`${name}: on the listed surfaces`, other === 0);
    check(`${name}: its rim is no step`, worst < 0.06 && steps <= 0.03 * crossings, `${steps} of ${crossings} crossings over 3 cm, ${(worst * 100).toFixed(1)} cm at most`);
    check(`${name}: the ground round it is as it was`, changed === 0);
  }
}

if (failures.length) {
  console.log(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll ground correction checks passed.');
