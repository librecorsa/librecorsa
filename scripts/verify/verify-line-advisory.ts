/**
 * The racing line, its live braking guide and the track-edge lines are advisory: drawing them, in any style, with the
 * braking points following grip or not, changes nothing a car does.
 *   npx tsx scripts/verify/verify-line-advisory.ts
 *
 * Drives the player's car on the autopilot (three cars, dry and wet) and an AI race on RISE Motordrome
 * (scripts/physics/drive-fingerprint.ts), hashing every car's state and lap clock after every step: with nothing drawn,
 * then with everything drive-session.ts does each frame (the live guide's update, the HUD fields it rewrites, the
 * racing line and the edge lines recoloured from it) in several styles, then with following off. Every hash must be
 * the same. (Run against the commit before these changes, the same fingerprints come out: see the script's --compare.)
 */
import '../lib/use-procedural-track';
import { driveFingerprints, type FrameHook } from '../physics/drive-fingerprint';
import { LiveBrakingGuide } from '../../src/lib/sim/live-braking-guide';
import { sampleProfile, type BrakingGuide } from '../../src/lib/sim/speed-profile';
import { evaluateDynamicBrakingUrgency } from '../../src/lib/sim/track-occupancy';
import { createRacingLineVisual, type RacingLineVisual } from '../../src/lib/render/racing-line-visual';
import { createTrackEdgeVisual, type TrackEdgeVisual } from '../../src/lib/render/track-edge-visual';
import type { RacingLineStyle } from '../../src/lib/render/racing-line-style';
import type { BuiltTrackData } from '../../src/lib/track-data';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};

const OPTS = { soloS: 30, raceS: 30 };

/** drive-session.ts's frame for the player's car: the live guide, the HUD fields it rewrites, the line and the edges */
function drawnHook(style: Partial<RacingLineStyle>, follow: boolean, stats: { solves: number; frames: number }): FrameHook {
  let track: BuiltTrackData | null = null;
  let line: RacingLineVisual | null = null;
  let edges: TrackEdgeVisual | null = null;
  let live = new LiveBrakingGuide();
  let lastCar: unknown = null;
  let lastShown: BrakingGuide | null = null;
  let lastRevision: number | undefined;
  return (car, dtS, t) => {
    if (t !== track) {
      track = t;
      line = createRacingLineVisual(t);
      edges = createTrackEdgeVisual(t);
      line.setStyle(style);
      edges.setStyle({ length: style.length ?? 'lap', warning: style.warning ?? 'normal', colour: style.edgeColour ?? 'braking' });
    }
    if (car !== lastCar) {
      lastCar = car;
      live = new LiveBrakingGuide();
    }
    const tel = car.telemetry;
    const own = car.brakingGuide ?? null;
    const shown = live.update(own, { grip: tel.guideGrip, massKg: tel.guideMassKg }, dtS, follow);
    if (shown !== lastShown || shown?.revision !== lastRevision) stats.solves++;
    lastShown = shown;
    lastRevision = shown?.revision;
    if (shown && shown !== own) {
      const L = t.totalLengthM;
      const s = car.sMeters;
      tel.brakingUrgency = evaluateDynamicBrakingUrgency(t, s, car.vxMs, (s + 25) % L, shown);
      if (!tel.aiAutopilot) tel.targetCornerSpeedKmh = Math.round(sampleProfile(shown.speedMs, s, L) * 3.6);
    }
    const frame = { carS: car.sMeters, carSpeedMs: car.vxMs, guide: shown };
    line!.update(frame);
    edges!.update(frame, true);
    stats.frames++;
  };
}

const started = Date.now();
const base = driveFingerprints(OPTS);
const runs: { label: string; style: Partial<RacingLineStyle>; follow: boolean }[] = [
  { label: 'the defaults (whole lap, following grip), edge lines in braking colour', style: { edgeColour: 'braking' }, follow: true },
  { label: 'braking zones only, short, chevrons, one colour, early warning', style: { shows: 'zones', length: 'short', shape: 'chevrons', colour: 'single', warning: 'early' }, follow: true },
  { label: 'following grip off, ribbon, late warning', style: { shape: 'ribbon', warning: 'late' }, follow: false },
];
for (const r of runs) {
  const stats = { solves: 0, frames: 0 };
  const prints = driveFingerprints({ ...OPTS, frameHook: drawnHook(r.style, r.follow, stats) });
  const diff = Object.keys(base).filter((k) => prints[k] !== base[k]);
  check(`Drawn with ${r.label}: every car and lap clock bit-identical`, diff.length === 0 && stats.frames > 0, diff.length ? `differs: ${diff.join(', ')}` : `${Object.keys(base).length} runs, ${stats.frames} frames drawn, shown guide changed ${stats.solves}×`);
}
for (const [k, v] of Object.entries(base)) console.log(`      ${k.padEnd(30)} ${v}`);
console.log(`      (${((Date.now() - started) / 1000).toFixed(0)} s)`);

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll advisory checks passed.');
