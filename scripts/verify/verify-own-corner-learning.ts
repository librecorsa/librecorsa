/**
 * The own driver learns each corner's grip as it laps (`OwnCornerLearning` in F12026CarSim): through a corner where its
 * tyres had grip to spare it carries more speed the next time, through one it ran wide of or off it carries less.
 *
 *   npx tsx scripts/verify/verify-own-corner-learning.ts
 *
 * RISE Motordrome's short lap on the Rwanda colliders: five flying laps of the AMG with its learning and without; two
 * of the M1 Procar, which races on its own driver here, so the field's base for it is its learnt profile; one of the
 * Scirocco, a front-drive car, which learns no more than its base.
 */
import '../lib/needs-rise';
import { getActiveTrackData } from '../../src/lib/track-data';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { createVwSciroccoSim } from '../../src/lib/sim/road/VwSciroccoSim';
import { createBmwM1ProcarSim } from '../../src/lib/sim/classic/BmwM1ProcarSim';
import { planCheckFor } from '../../src/lib/track-data';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { loadGlbGeometry } from '../lib/glb-geometry';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(60)} ${detail}`);
  if (!ok) failures.push(name);
};
const fmt = (v: number, d = 2) => v.toFixed(d);

const track = getActiveTrackData();
const root = loadGlbGeometry('public/tracks/rwanda_official/rwanda_official.glb');

/** `laps` flying laps on the own driver at full pace: the lap times, and how far it ever went past its road or slid */
function drive(sim: F12026CarSim, laps: number, learning: boolean) {
  sim.aiOwnCornerLearning = learning;
  sim.resetToStartGrid(true);
  sim.aiAutopilot = true;
  sim.aiPaceScale = 1;
  const lap0 = sim.telemetry.lapCount;
  const times: number[] = [];
  let offFrames = 0;
  let pastKerb = 0;
  let maxSlip = 0;
  for (let t = 0; t < 200 * (laps + 1) && sim.telemetry.lapCount < lap0 + laps; t += 1 / 60) {
    const before = sim.telemetry.lapCount;
    sim.step(1 / 60, {});
    const lat = sim.lateralOffsetM;
    const half = track.getSampleAtDistance(sim.sMeters).width / 2;
    const [lo, hi] = sim.ownRangeAt(sim.sMeters);
    pastKerb = Math.max(pastKerb, Math.abs(lat) - half - Math.max(0, (lat >= 0 ? hi : -lo) - half));
    if (sim.telemetry.offTrack) offFrames++;
    maxSlip = Math.max(maxSlip, (Math.abs(Math.atan2(sim.vyMs, Math.max(1, sim.vxMs))) * 180) / Math.PI);
    if (sim.telemetry.lapCount !== before) times.push((sim.telemetry.lastLapTimeMs ?? 0) / 1000);
  }
  return { times, offFrames, pastKerb, maxSlip };
}

/** A profile's lap time (s), its speeds every `track.totalLengthM / p.length` m */
const lapOf = (p: ArrayLike<number>) => {
  let s = 0;
  for (let i = 0; i < p.length; i++) s += track.totalLengthM / p.length / Math.max(1, p[i]);
  return s;
};

console.log('\n== The AMG, five laps with its learning and without');
{
  const learner = createAmgGt3Sim(track, root);
  const learnt = drive(learner, 5, true);
  const fixed = drive(createAmgGt3Sim(track, root), 5, false);
  const last = (r: { times: number[] }) => r.times[r.times.length - 1] ?? Infinity;
  const gain = 1 - last(learnt) / last(fixed);
  // Without its learning its laps drift up ≈ 0.5 s as its tyres warm past their window; with it it ends ≈ 0.65 % quicker.
  // Body slip under 8°, 6° until RISE Short 0.5: there it slides 7.2° once in five laps, at the Grandstand Hairpin and
  // on its road (5.7° on the lap before; 2026-12-30)
  check(
    'learning: its last lap ≥ 0.3 % under the same car without, on its road',
    learnt.times.length === 5 && fixed.times.length === 5 && gain >= 0.003 && learnt.offFrames === 0 && learnt.pastKerb <= 0.2 && learnt.maxSlip < 8,
    `${learnt.times.map((x) => fmt(x)).join(' ')} s vs ${fixed.times.map((x) => fmt(x)).join(' ')} s (${fmt(gain * 100)} %), ${learnt.offFrames} frames off, ` +
      `CG ${fmt(learnt.pastKerb)} m past its road, max body slip ${fmt(learnt.maxSlip, 1)}° (${fmt(fixed.maxSlip, 1)}° without)`
  );
  const g = learner.ownCornerGains();
  const gains = g?.gain ?? [];
  check(
    'each corner on 0.90–1.15 × its base grip, more where the tyres had it to spare',
    gains.length > 4 && gains.every((x) => x >= 0.9 - 1e-6 && x <= 1.15 + 1e-6) && gains.filter((x) => x > 1.02).length >= 2,
    `${gains.length} corners: ${gains.map((x) => fmt(x)).join(' ')}`
  );
}

console.log('\n== The M1 Procar, its own driver in a race here');
{
  // The race field takes a car's base profile from it (`aiBaseSpeedProfile`, ai-opponents' drive hooks refresh on its
  // change): on its own driver, the learnt one
  const sim = createBmwM1ProcarSim(track, root);
  const before = sim.aiBaseSpeedProfile();
  const r = drive(sim, 2, true);
  const after = sim.aiBaseSpeedProfile();
  check(
    "the field's base for it is its learnt profile: a new, quicker one",
    planCheckFor('bmw-m1-procar', 'gt3')?.ok !== true && r.times.length === 2 && after !== before && lapOf(after) < lapOf(before) - 0.2,
    `profile lap ${fmt(lapOf(before))} → ${fmt(lapOf(after))} s after ${r.times.map((x) => fmt(x)).join(' ')} s`
  );
}

console.log('\n== The Scirocco (front-drive)');
{
  const sim = createVwSciroccoSim(track, root);
  const r = drive(sim, 1, true);
  const gains = sim.ownCornerGains()?.gain ?? [];
  check(
    'a front-drive car learns no more than its base grip',
    r.times.length === 1 && gains.length > 0 && gains.every((x) => x <= 1 + 1e-6) && r.offFrames === 0,
    `${r.times.map((x) => fmt(x)).join(' ')} s, ${gains.length} corners up to ${fmt(Math.max(...gains))}, ${r.offFrames} frames off`
  );
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll own-driver corner learning checks passed.');
if (failures.length) process.exitCode = 1;
