/**
 * Drawn barriers (a circuit's `barrierMeshes`, Monaco's Armco) as walls: their short faces. A rail bent round a tight
 * corner is drawn in short faces (Monaco's inner rails at Rascasse and Anthony Noghès, issue #404) and must still stop
 * a car, while a rail's rounded end (0.1 m faces) and a lone short face stay out, as they threw cars along the road.
 *
 *   npx tsx scripts/verify/verify-drawn-barrier-runs.ts
 */
import * as THREE from 'three';
import { TrackWallQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

/** An upright 1 m tall barrier through the points (x, z), one quad (two triangles) per pair */
function barrier(points: readonly [number, number][]): THREE.Mesh {
  const pos: number[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const [ax, az] = points[i];
    const [bx, bz] = points[i + 1];
    pos.push(ax, 0, az, bx, 0, bz, bx, 1, bz);
    pos.push(ax, 0, az, bx, 1, bz, ax, 1, az);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return new THREE.Mesh(geom);
}

/** Points along an arc of radius r (m) from angle a0 to a1 (rad) in faces of about `face` m */
function arc(r: number, a0: number, a1: number, face: number): [number, number][] {
  const n = Math.max(1, Math.round((Math.abs(a1 - a0) * r) / face));
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / n;
    return [r * Math.cos(a), r * Math.sin(a)];
  });
}

/** Points along a straight line from (0, 0) in faces of `face` m */
const line = (faces: number, face: number): [number, number][] => Array.from({ length: faces + 1 }, (_, i) => [i * face, 0]);

/** The wall segments a drawn barrier through these points gives (every face taken as facing the road) */
function segmentsOf(points: readonly [number, number][]): number {
  const mesh = barrier(points);
  return new TrackWallQuery([mesh], { drawn: new Set([mesh]), facesRoad: () => true }).segmentCount;
}

const bend = arc(8, 0, Math.PI / 3, 0.3);
check('A rail bent round a corner in 0.3 m faces is a wall all along', segmentsOf(bend) === bend.length - 1, `${segmentsOf(bend)} of ${bend.length - 1} faces`);
const noghes = arc(4, 0, Math.PI / 4, 0.24);
check('…in 0.24 m faces too (the inner rail at Anthony Noghès)', segmentsOf(noghes) === noghes.length - 1, `${segmentsOf(noghes)} of ${noghes.length - 1} faces`);
check('A straight rail in 0.46 m faces is a wall (the inner apex at Rascasse)', segmentsOf(line(6, 0.46)) === 6, `${segmentsOf(line(6, 0.46))} of 6 faces`);
check('A lone 0.3 m face is no wall', segmentsOf(line(1, 0.3)) === 0, `${segmentsOf(line(1, 0.3))} segments`);
check('Three 0.3 m faces end to end (0.9 m) are no wall', segmentsOf(line(3, 0.3)) === 0, `${segmentsOf(line(3, 0.3))} segments`);
const curl = arc(0.15, 0, Math.PI, 0.1);
check("A rail's rounded end in 0.1 m faces is no wall", segmentsOf(curl) === 0, `${segmentsOf(curl)} segments from ${curl.length - 1} faces`);
check('A long face is a wall on its own, as before', segmentsOf(line(1, 2)) === 1, `${segmentsOf(line(1, 2))} segment`);

if (failures.length) {
  console.log(`\n${failures.length} drawn barrier check(s) failed`);
  process.exit(1);
}
console.log('\nAll drawn barrier checks passed.');
