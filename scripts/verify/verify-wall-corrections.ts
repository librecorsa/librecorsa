/**
 * Converted walls put right in code (src/lib/sim/wall-corrections.ts):
 *
 * 1. on synthetic walls: a listed stretch's faces go and its new line stands in their place, ends joined; a wall that no
 *    longer has them all (a newer model), and a circuit with nothing listed, stay as they are;
 * 2. at the Spielberg inner loop, with its model on disk: the converted wall came up to 3.4 m onto the road in three
 *    places with nothing drawn there, and a car stopped dead at 745 m. No wall stands inside the lap's edge in those
 *    stretches now, each new line joins the wall it leaves and meets again, and every other wall is as it was.
 *
 *   npx tsx scripts/verify/verify-wall-corrections.ts
 */
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { TrackWallQuery, WALL_SEGMENT_STRIDE } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { trackColliders } from '../../src/lib/sim/track-colliders';
import { WALL_CORRECTIONS, wallCorrection } from '../../src/lib/sim/wall-corrections';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { loadTrackGeometry } from '../lib/glb-geometry';
import { missingCircuitFile, noteSkip } from '../lib/hosted-files';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};
const INNER = 'spielberg_inner';
type P = readonly [number, number];
type Face = [number, number, number, number];
const faces = (w: TrackWallQuery): Face[] => Array.from({ length: w.segmentCount }, (_, i) => Array.from(w.segments.subarray(i * WALL_SEGMENT_STRIDE, i * WALL_SEGMENT_STRIDE + 4)) as Face);
const at = (x: number, z: number, p: P) => Math.hypot(x - p[0], z - p[1]) < 0.03;
const isFace = (f: Face, p: P, q: P) => (at(f[0], f[1], p) && at(f[2], f[3], q)) || (at(f[0], f[1], q) && at(f[2], f[3], p));
const has = (list: Face[], line: readonly P[]) => line.slice(1).filter((q, k) => list.some((f) => isFace(f, line[k], q))).length;

/** An upright converted wall 4 m tall along `line` */
function wall(line: readonly P[]): THREE.Mesh {
  const pos: number[] = [];
  for (let k = 0; k + 1 < line.length; k++) {
    const [ax, az] = line[k];
    const [bx, bz] = line[k + 1];
    pos.push(ax, 0, az, bx, 0, bz, bx, 4, bz, ax, 0, az, bx, 4, bz, ax, 4, az);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const mesh = new THREE.Mesh(geom);
  mesh.name = 'Track_Collider_Wall_Right';
  return mesh;
}

{
  const [first, second] = WALL_CORRECTIONS[INNER];
  const root = new THREE.Group();
  root.add(wall([[0, 40], ...first.was, [60, 10]]));
  const fix = wallCorrection(INNER, TrackWallQuery.fromTrackRoot(root));
  if (fix) root.add(fix.add);
  const now = faces(TrackWallQuery.fromTrackRoot(root, [], undefined, fix?.leaveOut));
  check('A listed stretch: its faces go and the new line takes their place', has(now, first.was) === 0 && has(now, first.now) === first.now.length - 1, `${now.length} faces`);
  check('... the wall either side of it stays', has(now, [[0, 40], first.was[0]]) === 1 && has(now, [first.was[first.was.length - 1], [60, 10]]) === 1);
  check('... a stretch the wall does not have adds nothing', has(now, second.now) === 0);
  const newer = new THREE.Group();
  newer.add(wall(first.was.slice(1)));
  check('A wall without all of its faces (a newer model) stays as it is', wallCorrection(INNER, TrackWallQuery.fromTrackRoot(newer)) === null);
  check('A circuit with nothing listed stays as it is', wallCorrection('spielberg', TrackWallQuery.fromTrackRoot(root)) === null);
  check('Each new line runs between the same two points', Object.values(WALL_CORRECTIONS).flat().every((c) => String(c.was[0]) === String(c.now[0]) && String(c.was[c.was.length - 1]) === String(c.now[c.now.length - 1])));
}

const missing = missingCircuitFile(INNER);
if (missing) noteSkip("the Spielberg inner loop's walls", missing);
else {
  setActiveTrack(INNER, JSON.parse(readFileSync(`public/tracks/${INNER}/track_data.json`, 'utf8')) as RawTrackJson);
  const track = getActiveTrackData(1200);
  const root = loadTrackGeometry(track);
  const before = faces(TrackWallQuery.fromTrackRoot(root));
  const now = faces(trackColliders(root).walls);
  /** How far outside the lap's edge a face stands at its nearest (m), against the lap from `from` to `to` */
  const clear = (f: Face, from: number, to: number) => {
    let least = Infinity;
    for (let s = from; s <= to; s += 0.25) {
      const c = track.getSampleAtDistance(s);
      const dx = f[2] - f[0];
      const dz = f[3] - f[1];
      const u = Math.max(0, Math.min(1, ((c.position.x - f[0]) * dx + (c.position.z - f[1]) * dz) / (dx * dx + dz * dz)));
      least = Math.min(least, Math.hypot(f[0] + u * dx - c.position.x, f[1] + u * dz - c.position.z) - c.width / 2);
    }
    return least;
  };
  const ROAD_CLEAR_M = 0.1;
  for (const [i, c] of WALL_CORRECTIONS[INNER].entries()) {
    const s = c.was.map((p) => track.projectWorldToTrack(p[0], p[1]).s);
    const [from, to] = [Math.min(...s) - 5, Math.max(...s) + 5];
    const worst = (list: Face[]) => list.reduce((m, f) => Math.min(m, clear(f, from, to)), Infinity);
    check(`Stretch ${i + 1}: the model's own wall is on the road there`, has(before, c.was) === c.was.length - 1 && worst(before) < -1.5, `${worst(before).toFixed(2)} m outside the edge, ${from.toFixed(0)}-${to.toFixed(0)} m`);
    check(`Stretch ${i + 1}: no wall inside the road's edge now`, worst(now) >= ROAD_CLEAR_M, `${worst(now).toFixed(2)} m outside it at the nearest`);
    check(`Stretch ${i + 1}: the new line stands, joined to the wall at both ends`, has(now, c.now) === c.now.length - 1 && [c.now[0], c.now[c.now.length - 1]].every((p) => now.filter((f) => at(f[0], f[1], p) || at(f[2], f[3], p)).length === 2));
  }
  const listed = (f: Face) => WALL_CORRECTIONS[INNER].some((c) => [c.was, c.now].some((line) => line.slice(1).some((q, k) => isFace(f, line[k], q))));
  check('Every other wall is as it was', JSON.stringify(before.filter((f) => !listed(f))) === JSON.stringify(now.filter((f) => !listed(f))), `${now.filter((f) => !listed(f)).length} faces`);
}

if (failures.length) {
  console.log(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll wall correction checks passed.');
