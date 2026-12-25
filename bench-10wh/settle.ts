import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData, setActiveTrack } from 'SRC/lib/track-data';
import { aiDriversFor } from 'SRC/lib/sim/ai-opponents';
import { createAmgGt3Sim } from 'SRC/lib/sim/gt3/AmgGt3Sim';
import { createLc26Sim } from 'SRC/lib/sim/f12026-car/Lc26Sim';
import { TrackEnvironment } from 'SRC/lib/sim/track-environment';
import { V4AiField } from 'SRC/lib/sim/v4-ai-field';
import { V4FieldCar, V4FieldPlayerCar } from 'SRC/lib/sim/v4-field-car';
import { clearSettleMemo, settleMemoStats } from 'SRC/lib/sim/f12026-car/settle-memo';
// What the page's own thread does for a race whose cars V4 drives: the field built and lined up, on a made-up ground laid
// along RISE's published centre line (the circuit's own model stays out of this)
const mode = process.argv[2];
(globalThis as any).window ??= undefined;
setActiveTrack('rwanda_official', JSON.parse(readFileSync('site/track_data.json', 'utf8')));
const track = getActiveTrackData(1200), L = track.totalLengthM;
let seed = 7; const rand = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
const root = new THREE.Group(); root.name = 'Track_Model';
const ribbon = (name: string, surface: string, r0: number, r1: number, cols: number, tall = 0) => {
  const rows = Math.round(L / 1.5), C = cols + 1, pos = new Float32Array((rows + 1) * C * 3), idx: number[] = [];
  for (let i = 0; i <= rows; i++) { const s = track.getSampleAtDistance((((i % rows) / rows) * L) % L), b = s.binormal, bl = Math.hypot(b.x, b.z) || 1;
    for (let j = 0; j < C; j++) { const d = r0 + ((r1 - r0) * j) / cols, k = (i * C + j) * 3; pos[k] = s.position.x + (b.x / bl) * d; pos[k + 1] = s.position.y + (tall ? (tall * j) / cols : (rand() - 0.5) * 0.004); pos[k + 2] = s.position.z + (b.z / bl) * d; } }
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) { const a = i * C + j, b = a + C; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial()); m.name = name; m.userData.surface = surface; if (tall) m.userData.collider = 'wall'; root.add(m);
};
ribbon('Track_Collider_Road', '', -8, 8, 10); ribbon('Track_Surface_runoff', 'runoff', 8, 18, 5); ribbon('Track_Surface_runoff2', 'runoff', -18, -8, 5);
ribbon('Track_Collider_Wall_L', 'wall', 19, 19.01, 1, 1.2); ribbon('Track_Collider_Wall_R', 'wall', -19, -19.01, 1, 1.2);
const link: any = { pose: () => null, leadS: 0, place: () => {}, capMs: new Float64Array(20).fill(NaN), biasM: new Float64Array(20).fill(NaN), frame() {}, dispose() {}, setHold() {}, startRaceClock() {}, recoverable: () => false, carFlags: new Uint32Array(20), carFuelKg: new Float32Array(20).fill(20), onIncident: null, retire() {}, setDriver() {}, snapshotSlots: 0, pits: 'lacking', carPitState: new Uint8Array(20), pitRequest: () => true, pitCancel() {}, setCarFuel() {}, snapshotSave() {}, snapshotHeld: () => false, snapshotRestore: () => true, prepareSnapshots() {} };

// What a car lined up again starts its settle with that it did not the first time, and where it ends up
type Flat = Map<string, unknown>;
const flat = (o: any): Flat => { const m: Flat = new Map(), seen = new Set<object>(); const go = (v: any, p: string) => {
  if (typeof v === 'function' || typeof v === 'symbol') return; if (v === null || typeof v !== 'object') { m.set(p, v); return; }
  if (seen.has(v)) return; seen.add(v); if (p === '.ground' || p === '.walls') return;
  if (ArrayBuffer.isView(v)) { const a = v as any; for (let i = 0; i < a.length; i++) m.set(`${p}[${i}]`, a[i]); return; }
  if (v instanceof Map || v instanceof Set) { let i = 0; for (const x of v as any) go(x, `${p}{${i++}}`); return; }
  for (const k of Object.keys(v)) go(v[k], Array.isArray(v) ? `${p}[${k}]` : `${p}.${k}`); };
  go(o, ''); return m; };
let seenAt: Map<string, Flat>[] = []; let round = -1;
(globalThis as any).__settle = (car: object, inputs: number[]) => { if (round >= 0) { const k = inputs.slice(0, 3).join(); if (!seenAt[round].has(k)) seenAt[round].set(k, flat(car)); } };
const poseOf = (c: any) => { const q = c.worldQuaternion, p = c.worldPosition; return [p.x, p.y, p.z, Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x)), c.vxMs]; };
for (const [car, make] of [['gt3', createAmgGt3Sim], ['lc26', createLc26Sim]] as const) for (const standing of [true, false]) for (const driven of [false, true]) {
  clearSettleMemo(); seenAt = []; round = -1;
  const base = make(track, root);
  const player = V4FieldPlayerCar.ofPlayer(base, link, base, () => undefined), defs = aiDriversFor(5);
  const cars = defs.map((_, i) => V4FieldCar.of(base, i + 1, link));
  const field: any = new V4AiField(link, track, player, defs, new TrackEnvironment(track), cars, 80, { info() {} }, 11);
  const slots = () => new Map<number, number[]>(field.cars.map((c: any) => [c.gridSlot, poseOf(c.sim)]));
  const poses: Map<number, number[]>[] = [];
  for (round = 0; round < 3; round++) {
    seenAt.push(new Map()); clearSettleMemo(); field.startRace(standing); poses.push(slots());
    if (driven) for (const c of field.cars) for (let f = 0; f < 30; f++) { const s = track.getSampleAtDistance((300 + f) % L); (c.sim as any).followExternalPose({ pos: [s.position.x, s.position.y, s.position.z], quat: [0, 0.3, 0, 0.954], vel: [10, 0, 40], yawRate: 0.1, steerAngle: 0.02, speedKmh: 150, rpm: 9000, throttle: 0.8, brake: 0, gear: 4, wheelSpinRad: [1, 2, 3, 4], wheelHubY: [s.position.y + 0.33, s.position.y + 0.33, s.position.y + 0.33, s.position.y + 0.33], valid: true, flags: 0 }, 1 / 60); }
  }
  const tag = `${car} ${standing ? 'standing' : 'rolling'}${driven ? ', driven between' : ''}`;
  console.log(`== ${tag}: grid slots ${[...poses[0].keys()].join()}`);
  for (const r of [1, 2]) { let same = 0, max = 0, n = 0; for (const [k, p] of poses[r]) { const q = poses[0].get(k); if (!q) continue; n++; if (p.every((x, i) => Object.is(x, q[i]))) same++; max = Math.max(max, ...p.map((x, i) => Math.abs(x - q[i]))); } console.log(`   round ${r}: ${same} of ${n} cars end in the first round's place bit for bit (furthest ${max.toExponential(2)})`); }
  for (const r of [1, 2]) { const by = new Map<string, [number, unknown, unknown]>(); let at = 0; for (const [k, b] of seenAt[r]) { const a = seenAt[0].get(k); if (!a) continue; at++; for (const p of new Set([...a.keys(), ...b.keys()])) if (!Object.is(a.get(p), b.get(p))) { const e = by.get(p); if (e) e[0]++; else by.set(p, [1, a.get(p), b.get(p)]); } }
    console.log(`   round ${r}: ${seenAt[r].size} settles, ${at} at a place of round 0, ${by.size} values differ before them`);
    if (r === 1) { const names = new Map<string, [number, string]>(); for (const [p, [n, a, b]] of by) { const k = p.replace(/\[\d+\]/g, '[]').replace(/\{\d+\}/g, '{}').replace(/\.(x|y|z|w|_x|_y|_z|_w)$/, '.*'); const e = names.get(k); if (e) e[0]++; else names.set(k, [1, `${String(a)} -> ${String(b)}`]); } for (const [k, [n, ex]] of names) console.log(`      ${n}x ${k}: ${ex}`); }
    if (r === 2) { let d = 0; for (const [k, b] of seenAt[2]) { const a = seenAt[1].get(k); if (a) for (const p of b.keys()) if (!Object.is(a.get(p), b.get(p))) d++; } console.log(`   round 2 against round 1: ${d} values differ`); } }
}
