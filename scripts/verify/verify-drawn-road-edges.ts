/**
 * The drawn road's edge where a circuit's track data reaches past it (src/lib/sim/drawn-road-edges.ts).
 *
 * 1. The table: every stretch's edges are finite, one per step, inside the lap; the range is null on a circuit with
 *    none and outside its stretches, the drawn edge inside them, eased in and out over a stretch's taper, and the same
 *    a lap later or earlier.
 * 2. With the hosted files: Dunsfold's runway from Bentley to Bacharach (the track data up to 4 m onto the grass beside
 *    it), the taxiway into Bentley and Bacharach's exit (its width onto the grass past the edge), and Barbagallo's Novus
 *    Corner exit (the side lane past the raised divider): the AI's usable road
 *    (`lateralRangeAt`) of the F1 car and the GT3 keeps the car's outer tyres on the drawn road, and so do the F1 and
 *    GT3 racing lines written there. V4's AI track and line (v4-field-link.ts) end inside the drawn road there too.
 *
 *   npx tsx scripts/verify/verify-drawn-road-edges.ts
 */
import { readFileSync } from 'node:fs';
import { DRAWN_EDGE_STEP_M, DRAWN_ROAD_EDGES, drawnRoadRangeAt } from '../../src/lib/sim/drawn-road-edges';
import { aiLineOffsetM } from '../../src/lib/sim/speed-profile';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { aiTrackJson, fieldLine } from '../../src/lib/v4-field-link';
import type { RacingLineId, VehicleModelId } from '../../src/types/f1';
import { loadGlbGeometry } from '../lib/glb-geometry';
import { hasFile, noteSkip } from '../lib/hosted-files';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(100)} ${detail}`);
  if (!ok) failures.push(name);
};
const near = (a: number, b: number, tol = 0.01) => Math.abs(a - b) <= tol;

// ---- 1. The table and the lookup
console.log('== The table');
for (const [id, stretches] of Object.entries(DRAWN_ROAD_EDGES)) {
  for (const st of stretches) {
    const n = Math.round((st.to - st.from) / DRAWN_EDGE_STEP_M) + 1;
    check(`${id} ${st.from}-${st.to}: one finite edge per ${DRAWN_EDGE_STEP_M} m`, st.edge.length === n && st.edge.every(Number.isFinite), `${st.edge.length} of ${n}`);
  }
}
const HALF = 9;
check('a circuit with no stretch has no range', drawnRoadRangeAt('spielberg', 100, 4300, HALF) === null && drawnRoadRangeAt(undefined, 100, 4300, HALF) === null);
// (the runway from Bentley to Bacharach, on the right)
const dun = DRAWN_ROAD_EDGES.dunsfold.find((st) => st.from === 2290)!;
const DUN_L = 2879.85;
check('dunsfold: no range outside its stretch', drawnRoadRangeAt('dunsfold', 1000, DUN_L, HALF) === null && drawnRoadRangeAt('dunsfold', dun.to + 1, DUN_L, HALF) === null);
const atDun = drawnRoadRangeAt('dunsfold', dun.from + 20 * DRAWN_EDGE_STEP_M, DUN_L, HALF);
check(
  'dunsfold: the drawn edge on the right, the track data on the left',
  atDun !== null && near(atDun[1], Math.min(HALF, dun.edge[20])) && atDun[0] === -HALF,
  JSON.stringify(atDun)
);
const midDun = drawnRoadRangeAt('dunsfold', dun.from + 20.5 * DRAWN_EDGE_STEP_M, DUN_L, HALF);
check('dunsfold: between two steps, between their edges', midDun !== null && near(midDun[1], Math.min(HALF, 0.5 * (dun.edge[20] + dun.edge[21]))), JSON.stringify(midDun));
const lapLater = drawnRoadRangeAt('dunsfold', dun.from + 20 * DRAWN_EDGE_STEP_M + DUN_L, DUN_L, HALF);
const lapEarlier = drawnRoadRangeAt('dunsfold', dun.from + 20 * DRAWN_EDGE_STEP_M - DUN_L, DUN_L, HALF);
const same = (a: [number, number] | null, b: [number, number] | null) => a !== null && b !== null && near(a[0], b[0], 1e-6) && near(a[1], b[1], 1e-6);
check('dunsfold: the same a lap later and a lap earlier', same(lapLater, atDun) && same(lapEarlier, atDun), `${JSON.stringify(lapLater)} ${JSON.stringify(lapEarlier)}`);
const bar = DRAWN_ROAD_EDGES.barbagallo[0];
const BAR_L = 2393.72;
check('barbagallo: a taper either side of its stretch', bar.taperM > 0);
const before = drawnRoadRangeAt('barbagallo', bar.from - bar.taperM / 2, BAR_L, HALF);
const start = drawnRoadRangeAt('barbagallo', bar.from, BAR_L, HALF);
const end = drawnRoadRangeAt('barbagallo', bar.to, BAR_L, HALF);
const after = drawnRoadRangeAt('barbagallo', bar.to + bar.taperM / 2, BAR_L, HALF);
check('barbagallo: the left edge eases in halfway over the taper', before !== null && near(before[0], 0.5 * (-HALF + bar.edge[0])) && before[1] === HALF, JSON.stringify(before));
check('barbagallo: the drawn edge at the stretch start and end', start !== null && near(start[0], bar.edge[0]) && end !== null && near(end[0], bar.edge[bar.edge.length - 1]));
check('barbagallo: … and eases out halfway after it', after !== null && near(after[0], 0.5 * (bar.edge[bar.edge.length - 1] - HALF)), JSON.stringify(after));
check('barbagallo: none past the tapers', drawnRoadRangeAt('barbagallo', bar.from - bar.taperM - 1, BAR_L, HALF) === null && drawnRoadRangeAt('barbagallo', bar.to + bar.taperM + 1, BAR_L, HALF) === null);

// ---- 2. The AI's road and the racing lines on the circuits
const CARS: { car: VehicleModelId; line: RacingLineId }[] = [
  { car: 'f12026-car', line: 'f1' },
  { car: 'amg-gt3', line: 'gt3' },
];
for (const [id, stretches] of Object.entries(DRAWN_ROAD_EDGES)) {
  const data = `public/tracks/${id}/track_data.json`;
  const model = `public/tracks/${id}/${id}.glb`;
  if (!hasFile(data) || !hasFile(model)) {
    noteSkip(`${id}'s AI road and lines`, !hasFile(data) ? data : model);
    continue;
  }
  console.log(`\n== ${id}`);
  setActiveTrack(id, JSON.parse(readFileSync(data, 'utf8')) as RawTrackJson);
  const track = getActiveTrackData(1200);
  const root = loadGlbGeometry(model);
  // V4's road has one width a sample, and its driver keeps a car's middle 1.1 m inside it
  const ai = JSON.parse(aiTrackJson(track)) as { samples: { p: [number, number, number]; w: number }[] };
  for (const { line } of CARS) {
    const out = fieldLine(track, line);
    for (const st of stretches) {
      let road = Infinity;
      let middle = Infinity;
      ai.samples.forEach(({ p, w }, i) => {
        const s = out[i * 2];
        if (s < st.from || s > st.to) return;
        const smp = track.getSampleAtDistance(s);
        const centre = (p[0] - smp.position.x) * smp.binormal.x + (p[2] - smp.position.z) * smp.binormal.z;
        const drawn = drawnRoadRangeAt(id, s, track.totalLengthM, smp.width / 2)!;
        const edge = st.side > 0 ? drawn[1] : drawn[0];
        road = Math.min(road, st.side * (edge - centre) - w / 2);
        middle = Math.min(middle, st.side * (edge - centre - out[i * 2 + 1]));
      });
      check(`${id} ${st.from}-${st.to}: V4's road ends inside the drawn edge (${line})`, road >= 0, `${road.toFixed(2)} m inside at the closest`);
      check(`${id} ${st.from}-${st.to}: V4's ${line} line keeps a car's middle 1.1 m inside it`, middle >= 1.1, `${middle.toFixed(2)} m inside at the closest`);
    }
  }
  for (const { car, line } of CARS) {
    const sim = vehicleModelSpec(car).createSim(track, root) as unknown as {
      lateralRangeAt(s: number): [number, number];
      profile: { config: { chassis: { trackWidthFront: number; trackWidthRear: number } } };
    };
    const ch = sim.profile.config.chassis;
    const halfTrack = 0.5 * Math.max(ch.trackWidthFront, ch.trackWidthRear);
    for (const st of stretches) {
      let worstRange = -Infinity;
      let worstLine = -Infinity;
      let worstS = 0;
      for (let s = st.from; s <= st.to; s += 1) {
        const smp = track.getSampleAtDistance(s);
        const drawn = drawnRoadRangeAt(id, s, track.totalLengthM, smp.width / 2)!;
        const edge = st.side > 0 ? drawn[1] : drawn[0];
        const [lo, hi] = sim.lateralRangeAt(s);
        // How far the outer tyres reach past the drawn edge (m, > 0 past it)
        worstRange = Math.max(worstRange, st.side * ((st.side > 0 ? hi : lo) - edge) + halfTrack);
        const past = st.side * (aiLineOffsetM(smp, line) - edge) + halfTrack;
        if (past > worstLine) {
          worstLine = past;
          worstS = s;
        }
      }
      check(`${id} ${st.from}-${st.to}: the ${car}'s usable road keeps its tyres on the drawn road`, worstRange <= 0, `outer tyres ${(-worstRange).toFixed(2)} m inside the edge at most`);
      check(
        `${id} ${st.from}-${st.to}: the ${line} line keeps the ${car}'s tyres on the drawn road`,
        worstLine <= 0.05,
        worstLine > 0 ? `${worstLine.toFixed(2)} m past it at s ${worstS}` : `${(-worstLine).toFixed(2)} m inside it at the closest`
      );
    }
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}` : '\nAll drawn-road-edge checks passed.');
process.exit(failures.length ? 1 : 0);
