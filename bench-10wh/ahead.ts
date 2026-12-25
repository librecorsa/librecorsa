import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { getActiveTrackData, setActiveTrack } from 'SRC/lib/track-data';
import { aiDriversFor } from 'SRC/lib/sim/ai-opponents';
import { createAmgGt3Sim } from 'SRC/lib/sim/gt3/AmgGt3Sim';
import { createLc26Sim } from 'SRC/lib/sim/f12026-car/Lc26Sim';
import { TrackEnvironment } from 'SRC/lib/sim/track-environment';
import { V4AiField } from 'SRC/lib/sim/v4-ai-field';
import { V4FieldCar, V4FieldPlayerCar } from 'SRC/lib/sim/v4-field-car';
import { settleMemoStats } from 'SRC/lib/sim/f12026-car/settle-memo';
import { settleV4GridAhead } from 'SRC/lib/sim/v4-grid-ahead'; //NEW
import { createHash } from 'node:crypto';
// What the page's own thread does for a race whose cars V4 drives: the field built and lined up, on a made-up ground laid
// along RISE's published centre line (the circuit's own model stays out of this)
const [mode, carName, start, count] = process.argv.slice(2);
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


// Every number and word in a car, but for what it stands on
const digest = (cars: any[]) => { const h = createHash('sha256'); for (const c of cars) { const seen = new Set<object>(); const go = (v: any, k: string) => {
  if (typeof v === 'function' || typeof v === 'symbol') return; if (v === null || typeof v !== 'object') { h.update(`${k}=${Object.is(v, -0) ? '-0' : String(v)};`); return; }
  if (seen.has(v) || ['ground', 'walls', 'track', 'trackRoot', 'collider', 'brakingGuide', 'port', 'player'].includes(k)) return; seen.add(v);
  if (ArrayBuffer.isView(v)) { h.update(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)); return; }
  if (v instanceof Map || v instanceof Set) { for (const x of v as any) go(x, ''); return; }
  for (const q of Object.keys(v)) go(v[q], q); }; go(c, ''); } return h.digest('hex').slice(0, 12); };
const make = carName === 'gt3' ? createAmgGt3Sim : createLc26Sim, standing = start === 'standing', defs = aiDriversFor(+count);
let t = performance.now(); const lap = () => { const d = performance.now() - t; t = performance.now(); return d.toFixed(0); };
const base = make(track, root); const made = lap(); let ahead = '';
if (mode === 'ahead') { let parts = 0, sum = 0; const times: number[] = []; for (const it = settleV4GridAhead(base, track, defs, { aiGrid: 'pace', grid: 'back', startMode: standing ? 'standing' : 'rolling' } as any); ; ) { const a = performance.now(); const { done } = it.next(); const d = performance.now() - a; times.push(d); sum += d; parts++; if (done) break; } times.sort((a, b) => b - a); ahead = ` | ahead ${sum.toFixed(0)} ms in ${parts} parts, longest ${times.slice(0, 4).map((x) => x.toFixed(1)).join(' ')}`; } //NEW
// The player drives a while meanwhile
for (let f = 0; f < 120; f++) base.step(1 / 60, { throttle: 0.4 } as any);
const h0 = settleMemoStats().hits; lap();
const cars = defs.map((_, i) => V4FieldCar.of(base, i + 1, link)); const player = V4FieldPlayerCar.ofPlayer(base, link, base, () => undefined);
const field: any = new V4AiField(link, track, player, defs, new TrackEnvironment(track), cars, 80, { info() {} }, 11); const built = lap(); const h1 = settleMemoStats().hits;
field.startRace(standing); const lined = lap(); const h2 = settleMemoStats().hits;
console.log(`${mode} ${carName} ${start} ${count} AI: car made ${made} | field made ${built} (${h1 - h0} given) | lined up ${lined} (${h2 - h1} given) | together ${+built + +lined}${ahead} | ${digest([...cars, player])} ${JSON.stringify(settleMemoStats())}`);
