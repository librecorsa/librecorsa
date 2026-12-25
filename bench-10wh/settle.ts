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
const out: Record<string, number[]> = {}; const time = <T,>(k: string, f: () => T): T => { const t = performance.now(); const r = f(); (out[k] ??= []).push(performance.now() - t); return r; };
for (const [car, make] of [['gt3', createAmgGt3Sim], ['lc26', createLc26Sim]] as const) for (let rep = 0; rep < 4; rep++) {
  clearSettleMemo();
  const base = time(`${car} one car made`, () => make(track, root));
  time(`${car} put on a hot lap`, () => base.resetToStartGrid(true, 0, undefined, false, true));
  time(`${car} again`, () => base.resetToStartGrid(true, 0, undefined, false, true));
  for (const n of [5, 19]) for (const standing of [true, false]) {
    clearSettleMemo(); const before = settleMemoStats().misses;
    const field = time(`${car} ${n} AI cars, field built (${standing ? 'standing' : 'rolling'})`, () => { const player = V4FieldPlayerCar.ofPlayer(base, link, base, () => undefined), defs = aiDriversFor(n); const cars = defs.map((_, i) => V4FieldCar.of(base, i + 1, link)); return new V4AiField(link, track, player, defs, new TrackEnvironment(track), cars, 80, { info() {} }); });
    time(`${car} ${n} AI cars, lined up (${standing ? 'standing' : 'rolling'})`, () => field.startRace(standing));
    if (rep === 3) console.log(`${mode} ${car} ${n} ${standing}: ${settleMemoStats().misses - before} settles run, on colliders ${base.onTrackColliders}, refused ${settleMemoStats().refused}`);
    time(`${car} ${n} AI cars, race again (${standing ? 'standing' : 'rolling'})`, () => field.startRace(standing));
    time(`${car} ${n} AI cars, a new field on the same grid (${standing ? 'standing' : 'rolling'})`, () => { const player = V4FieldPlayerCar.ofPlayer(base, link, base, () => undefined), defs = aiDriversFor(n); const cars = defs.map((_, i) => V4FieldCar.of(base, i + 1, link)); new V4AiField(link, track, player, defs, new TrackEnvironment(track), cars, 80, { info() {} }).startRace(standing); });
  }
}
// (the first round warms the JIT)
for (const [k, v] of Object.entries(out)) { const w = v.slice(1).sort((a, b) => a - b); console.log(`${mode.padEnd(4)} ${k.padEnd(62)} ${w[w.length >> 1].toFixed(0).padStart(6)} ms (${w[0].toFixed(0)}-${w.at(-1)!.toFixed(0)}), first ${v[0].toFixed(0)}`); }
