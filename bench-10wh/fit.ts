import * as THREE from 'three';
import { createHash } from 'node:crypto';
import { DEFAULT_SURFACE_TABLE } from 'SRC/lib/sim/track-surfaces';
import { TrackColliderQuery } from 'SRC/lib/sim/f12026-car/TrackColliderQuery';
import { fitVisualRoad } from 'SRC/lib/render/fit-visual-road';
import { fillRoadSeams } from 'SRC/lib/render/seam-fill';
// A made-up scanned circuit: a lap of asphalt, paint, terrain, overlays, barriers and far scenery over a ground that
// lies a few centimetres off it. Sizes: vertices of the asphalt, of the rest near the road, of paint, and far away
const [, , mode, kind, repArg] = process.argv;
const SIZE = { okayama: { L: 590, road: 51_000, near: 650_000, paint: 0, far: 600_000 }, vegas: { L: 990, road: 148_000, near: 3_000_000, paint: 700_000, far: 1_300_000 } }[kind as 'okayama']!;
let seed = 7; const rand = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
const wob = (a: number) => SIZE.L * (1 + 0.14 * Math.sin(5 * a));
const roadY = (a: number, r: number) => 4 * Math.sin(3 * a) + 0.02 * r * Math.sin(2 * a);
/** `n` vertices as a ribbon r0..r1 from the centre line, `off` over the ground, `noise` of height; quantized like a scan */
function ribbon(name: string, n: number, cols: number, r0: number, r1: number, off: number, noise: number, quant: boolean, tall = 0): THREE.Mesh {
  const rows = Math.max(3, Math.round(n / (cols + 1)) - 1), C = cols + 1;
  const pos = new Float32Array((rows + 1) * C * 3);
  for (let i = 0; i <= rows; i++) for (let j = 0; j < C; j++) {
    const a = (i / rows) * Math.PI * 2, d = r0 + ((r1 - r0) * j) / cols, r = wob(a) + d, k = (i * C + j) * 3;
    pos[k] = r * Math.cos(a); pos[k + 1] = roadY(a, d) + off + (tall ? (tall * j) / cols : 0) + (rand() - 0.5) * noise; pos[k + 2] = r * Math.sin(a);
  }
  const idx = new Uint32Array(rows * cols * 6); let o = 0;
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) { const a = i * C + j, b = a + C; idx[o++] = a; idx[o++] = a + 1; idx[o++] = b; idx[o++] = b; idx[o++] = a + 1; idx[o++] = b + 1; }
  const g = new THREE.BufferGeometry(); const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ name }));
  if (quant) { // 16-bit positions under a scaled node, as the compressed models have them
    const R = 1600, q = new Int16Array(pos.length); for (let i = 0; i < pos.length; i++) q[i] = Math.round((pos[i] / R) * 32767);
    g.setAttribute('position', new THREE.BufferAttribute(q, 3, true)); m.scale.setScalar(R);
  } else g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array((pos.length / 3) * 2).map(() => rand()), 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return m;
}
const groundPart = (surface: string, r0: number, r1: number, cols: number) => { const m = ribbon('G', 3000 * (cols + 1), cols, r0, r1, 0, 0.01, false); m.userData.surface = surface; m.name = 'Track_Surface_' + surface; return { object: m }; };
function model() {
  seed = 7;
  const root = new THREE.Group(), tm = new THREE.Group(); tm.name = 'Track_Model'; root.add(tm);
  tm.add(ribbon('Asphalt', SIZE.road, 12, -7, 7, 0.03, 0.06, false));
  if (SIZE.paint) for (let k = 0; k < 4; k++) { const m = ribbon('Kerb', SIZE.paint / 4, 6, -7 + k * 3.5, -5.5 + k * 3.5, 0.04, 0.06, false); (m.material as THREE.Material).userData.depthOffset = 1; tm.add(m); }
  const parts = 12, per = SIZE.near / parts;
  for (let k = 0; k < parts; k++) {
    if (k < 4) tm.add(ribbon('Line' + k, per, 8, -6.8 + 3 * k, -5.6 + 3 * k, 0.035, 0.06, false));
    else if (k < 10) { const s = k % 2 ? 1 : -1, w = Math.floor((k - 4) / 2) * 5; tm.add(ribbon('Terrain' + k, per, 20, s * (7.05 + w), s * (12 + w), 0.0, 0.2, false)); }
    else tm.add(ribbon('Barrier' + k, per, 6, (k % 2 ? 1 : -1) * 11, (k % 2 ? 1 : -1) * 11.3, 0, 0.02, false, 1.2));
  }
  for (let k = 0; k < 6; k++) tm.add(ribbon('Far' + k, SIZE.far / 6, 60, 80 + k * 40, 118 + k * 40, 3, 4, false));
  return root;
}
const ground = new TrackColliderQuery([groundPart('road', -7, 7, 10), groundPart('runoff', 7, 16, 6), groundPart('runoff', -16, -7, 6), groundPart('grass', 16, 40, 4), groundPart('grass', -40, -16, 4)] as never, DEFAULT_SURFACE_TABLE);
const lap = Array.from({ length: 1200 }, (_, i) => { const a = (i / 1200) * Math.PI * 2; return { x: wob(a) * Math.cos(a), z: wob(a) * Math.sin(a), reach: 22 }; });
const fit: number[] = [], seam: number[] = []; let digest = '', moved = 0, all = 0;
for (let i = 0; i < Number(repArg); i++) {
  const root = model(); const before: ArrayLike<number>[] = [];
  root.traverse((o: any) => { if (o.isMesh) before.push(o.geometry.attributes.position.array.slice()); });
  (globalThis as any).gc?.();
  let t = performance.now(); fitVisualRoad(root, ground, ['Asphalt']); fit.push(performance.now() - t);
  if (!digest) { let q = 0; root.traverse((o: any) => { if (!o.isMesh) return; const a = o.geometry.attributes.position.array, b = before[q++]; all += a.length / 3; for (let k = 1; k < a.length; k += 3) if (a[k] !== b[k]) moved++; }); }
  t = performance.now(); fillRoadSeams(root, ['Asphalt'], { lap }); seam.push(performance.now() - t);
  const h = createHash('sha256'); root.traverse((o: any) => { if (o.isMesh) { for (const n of Object.keys(o.geometry.attributes).sort()) { const a = o.geometry.attributes[n].array; h.update(n).update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)); } h.update(o.userData.onGround ? 'g' : '-'); } });
  const d = h.digest('hex').slice(0, 12); if (digest && d !== digest) throw new Error('not the same twice'); digest = d;
}
const s = (v: number[]) => { v.sort((a, b) => a - b); return `${v[v.length >> 1].toFixed(0)} (${v[0].toFixed(0)}-${v.at(-1)!.toFixed(0)})`; };
console.log(`${kind.padEnd(8)} ${mode.padEnd(4)} ${all} vertices, ${moved} moved | fit ms ${s(fit).padEnd(20)} seams ms ${s(seam).padEnd(18)} ${digest}`);
