import * as THREE from 'three';
import { writeFileSync } from 'node:fs';
import { DEFAULT_SURFACE_TABLE } from 'SRC/lib/sim/track-surfaces';
import { TrackColliderQuery, TrackWallQuery } from 'SRC/lib/sim/f12026-car/TrackColliderQuery';
import { encodeTrackCollider, encodeTrackWalls } from 'SRC/lib/sim/transport/track-codec';
// A made-up 5 km lap: road, run-off, grass and a barrier each side, with a few centimetres of unevenness
let seed = 7; const rand = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
const L = 760, wob = (a: number) => L * (1 + 0.05 * Math.sin(5 * a));
const roadY = (a: number, r: number) => 4 * Math.sin(3 * a) + 0.02 * r * Math.sin(2 * a);
function ribbon(surface: string, r0: number, r1: number, cols: number, tall = 0) {
  const rows = 3000, C = cols + 1, pos = new Float32Array((rows + 1) * C * 3), idx: number[] = [];
  for (let i = 0; i <= rows; i++) for (let j = 0; j < C; j++) {
    const a = ((i % rows) / rows) * Math.PI * 2, d = r0 + ((r1 - r0) * j) / cols, r = wob(a) + d, k = (i * C + j) * 3;
    pos[k] = r * Math.cos(a); pos[k + 1] = roadY(a, d) + (tall ? (tall * j) / cols : (rand() - 0.5) * 0.006); pos[k + 2] = r * Math.sin(a);
  }
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) { const a = i * C + j, b = a + C; idx.push(a, a + 1, b, b, a + 1, b + 1); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial()); m.userData.surface = surface; m.name = 'Track_Surface_' + surface; return m;
}
const parts = [ribbon('road', -7, 7, 10), ribbon('runoff', 7, 16, 6), ribbon('runoff', -16, -7, 6), ribbon('grass', 16, 40, 4), ribbon('grass', -40, -16, 4)];
const ground = new TrackColliderQuery(parts.map((object) => ({ object })) as never, DEFAULT_SURFACE_TABLE);
const walls = new TrackWallQuery([ribbon('wall', 18, 18.01, 1, 1.2), ribbon('wall', -18, -18.01, 1, 1.2)]);
writeFileSync('site/lctg.bin', encodeTrackCollider(ground.toBuffers())); writeFileSync('site/lctw.bin', encodeTrackWalls(walls.toBuffers()));
const n = 1600, pts = Array.from({ length: n }, (_, i) => { const a = (i / n) * Math.PI * 2, r = wob(a); return [r * Math.cos(a), roadY(a, 0), r * Math.sin(a)]; });
let len = 0; const at: number[] = []; pts.forEach((p, i) => { at.push(len); const q = pts[(i + 1) % n]; len += Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]); });
const grid = Array.from({ length: 20 }, (_, i) => { const k = n - 6 - 3 * i, p = pts[k], q = pts[k + 1], yaw = Math.atan2(q[0] - p[0], q[2] - p[2]), s = i % 2 ? 2.2 : -2.2; return [p[0] + Math.cos(yaw) * s, p[1], p[2] - Math.sin(yaw) * s, yaw]; });
writeFileSync('site/lap.json', JSON.stringify({ ai: JSON.stringify({ metadata: { lengthMeters: len }, samples: pts.map((p) => ({ p, w: 14, b: 0 })) }), line: at.flatMap((s) => [s, 0]), grid }));
console.log('lap', len.toFixed(0), 'm');
