/**
 * Checks what the drive's 30 Hz telemetry commit and its twice-a-second weather readout hand the HUD, without a
 * browser:
 *
 *  - `quantizeHudWaterMm`: the water depth the weather badge is given moves a tenth of a millimetre at a time and
 *    still reads the same to every part of the HUD as the sim's own depth, so no surface word, icon or tyre call
 *    moves;
 *  - `TelemetryStructWatch`: it fires on exactly the commits the key string the drive used to build and compare
 *    fired on (the reference below is that string, copied as it stood);
 *  - `createHudTelemetryCommit` / `cloneHudTelemetry`: the other cars and the radar blips come in rows the frame loop
 *    fills again every frame, so a commit must copy their values into rows of its own and a kept snapshot must own
 *    everything it shows.
 *
 *   npx tsx scripts/verify/verify-hud-commit.ts
 */
import assert from 'node:assert/strict';
import { HUD_WATER_EDGES_MM, HUD_WATER_STEP_MM, hudWaterBand, quantizeHudWaterMm } from '../../src/lib/sim/weather-hud';
import { TelemetryStructWatch } from '../../src/lib/sim/telemetry-struct';
import { cloneHudTelemetry, createHudTelemetryCommit } from '../../src/lib/hud-telemetry';
import { recommendedCompound } from '../../src/lib/sim/wet-tyres';
import type { CarTelemetry, PeerTelemetrySummary, RadarBlip, RaceResultEntry } from '../../src/types/f1';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

/* ---------------------------------------------------------------------------------------------- water for the HUD */

/** The surface word every HUD layout sorts the readout into (WeatherBadge `surface`, `trackSurfaceState`) */
const surface = (mm: number) => (mm < 0.03 ? 'dry' : mm < 0.14 ? 'damp' : mm < 1.1 ? 'wet' : 'flooded');
/** The GT-Like strip's drying icon: note it reads 0.03 mm as dry where the word above reads it as damp */
const drying = (mm: number) => mm > 0.03;
/** The pre-race show's wet track */
const showWet = (mm: number) => mm > 0.3;

/** Every hundredth of a millimetre the sim can report, up to a flooded road */
function sweep(): number[] {
  const out: number[] = [];
  for (let hundredths = 0; hundredths <= 400; hundredths++) out.push(hundredths / 100);
  return out;
}

check('the readout keeps every surface word, icon and tyre call of the depth it came from', () => {
  for (const mm of sweep()) {
    const q = quantizeHudWaterMm(mm);
    assert.equal(surface(q), surface(mm), `surface at ${mm} mm → ${q} mm`);
    assert.equal(drying(q), drying(mm), `drying icon at ${mm} mm → ${q} mm`);
    assert.equal(showWet(q), showWet(mm), `pre-race show at ${mm} mm → ${q} mm`);
    assert.equal(recommendedCompound(q, 'soft'), recommendedCompound(mm, 'soft'), `tyre call at ${mm} mm → ${q} mm`);
    assert.equal(recommendedCompound(q, 'medium'), recommendedCompound(mm, 'medium'), `tyre call at ${mm} mm → ${q} mm`);
  }
  // And on each depth a reader turns on, and a hair either side of it
  for (const edge of HUD_WATER_EDGES_MM) {
    for (const mm of [edge - 1e-9, edge, edge + 1e-9]) {
      const q = quantizeHudWaterMm(mm);
      assert.equal(surface(q), surface(mm), `surface at ${mm} mm → ${q} mm`);
      assert.equal(drying(q), drying(mm), `drying icon at ${mm} mm → ${q} mm`);
      assert.equal(showWet(q), showWet(mm), `pre-race show at ${mm} mm → ${q} mm`);
      assert.equal(recommendedCompound(q, 'soft'), recommendedCompound(mm, 'soft'), `tyre call at ${mm} mm → ${q} mm`);
    }
  }
});

check('the readout never leaves the band its depth is in', () => {
  const inBand = (mm: number) => {
    const q = quantizeHudWaterMm(mm);
    const [lo, hi] = hudWaterBand(mm);
    if (lo === hi) {
      assert.equal(q, lo, `${mm} mm sits on ${lo} mm and must pass through`);
      return;
    }
    assert.ok(q > lo || (lo === 0 && q === 0), `${mm} mm → ${q} mm is at or under ${lo}`);
    assert.ok(q < hi, `${mm} mm → ${q} mm is at or over ${hi}`);
  };
  for (const mm of sweep()) inBand(mm);
  for (const edge of HUD_WATER_EDGES_MM) for (const mm of [edge - 1e-9, edge, edge + 1e-9]) inBand(mm);
});

check('the readout moves far less often than the sim’s own depth', () => {
  const steps = sweep();
  const was = new Set(steps.map((mm) => Math.round(mm * 100) / 100));
  const now = new Set(steps.map((mm) => quantizeHudWaterMm(mm)));
  assert.ok(now.size * 4 < was.size, `${now.size} readings against ${was.size}`);
  // A road that is merely damp is one reading, so a drying line never re-renders the HUD on its own
  assert.equal(quantizeHudWaterMm(0), 0);
  assert.equal(quantizeHudWaterMm(0.029), 0);
  assert.equal(quantizeHudWaterMm(0.04), quantizeHudWaterMm(0.13));
});

check('the readout is a tenth of a millimetre, a depth a reader turns on, or a narrow band’s middle', () => {
  const edges = new Set<number>(HUD_WATER_EDGES_MM);
  const middles = new Set<number>();
  let lo = 0;
  for (const edge of HUD_WATER_EDGES_MM) {
    middles.add((lo + edge) / 2);
    lo = edge;
  }
  for (const mm of sweep()) {
    const q = quantizeHudWaterMm(mm);
    const onStep = Math.abs(q / HUD_WATER_STEP_MM - Math.round(q / HUD_WATER_STEP_MM)) < 1e-9;
    assert.ok(onStep || edges.has(q) || middles.has(q), `${mm} mm → ${q} mm is none of the three`);
  }
});

check('an impossible depth reads dry', () => {
  assert.equal(quantizeHudWaterMm(Number.NaN), 0);
  assert.equal(quantizeHudWaterMm(-5), 0);
  assert.equal(quantizeHudWaterMm(Number.POSITIVE_INFINITY), 0);
});

/* --------------------------------------------------------------------- the kept snapshot's structural fields */

/** The key the drive built and compared on every commit, as it stood before telemetry-struct.ts */
function telemetryStructKeyOf(t: CarTelemetry): string {
  const r = t.race;
  const results = r?.results;
  const me = results?.find((row) => row.isPlayer);
  const resKey =
    me && results
      ? `${r?.resultsFinal ? 1 : 0}:${results.length}:${me.position}:${me.finishTimeS ?? ''}:${me.dnf ? 1 : 0}:${me.dq ? 1 : 0}:${me.dnfReason ?? ''}:${me.gridPosition ?? ''}:${me.bestLapMs ?? ''}:${me.penaltyS ?? ''}`
      : '';
  return `${t.runId ?? ''}|${r?.phase ?? ''}|${r?.multiplayer ? 1 : 0}|${t.liveTuner?.absAllowed === false ? 0 : 1}|${resKey}`;
}

const row = (over: Partial<RaceResultEntry> = {}): RaceResultEntry => ({
  position: 4,
  driverCode: 'YAL',
  name: 'Yalay',
  teamColorHex: '#ffffff',
  isPlayer: true,
  finishTimeS: 1234.5,
  gapS: 12.25,
  lapsDown: 0,
  lapsCompleted: 18,
  bestLapMs: 91_234,
  dnf: false,
  ...over,
});
const rival = () => row({ isPlayer: false, driverCode: 'RIV', position: 1 });

/** Only the fields the watch and the key read, so a state is a line rather than a whole car's telemetry */
interface Tele {
  runId?: number;
  liveTuner?: { absAllowed: boolean };
  race?: { phase?: string; multiplayer?: boolean; resultsFinal?: boolean; results?: RaceResultEntry[] };
}
const tele = (t: Tele): CarTelemetry => t as unknown as CarTelemetry;

/** Every state a commit can be in, in the order a race walks through them, plus the odd ones */
function states(): CarTelemetry[] {
  return [
    tele({}),
    tele({ runId: 1 }),
    tele({ runId: 1, race: { phase: 'lights' } }),
    tele({ runId: 1, race: { phase: 'racing' } }),
    tele({ runId: 1, race: { phase: 'racing', multiplayer: true } }),
    tele({ runId: 1, race: { phase: 'racing' }, liveTuner: { absAllowed: false } }),
    tele({ runId: 1, race: { phase: 'racing' }, liveTuner: { absAllowed: true } }),
    // Results with nobody marked as the player: the key held nothing for them
    tele({ runId: 1, race: { phase: 'finished', results: [rival()] } }),
    tele({ runId: 1, race: { phase: 'finished', results: [rival(), row()] } }),
    tele({ runId: 1, race: { phase: 'finished', results: [rival(), row({ position: 3 })] } }),
    tele({ runId: 1, race: { phase: 'finished', resultsFinal: true, results: [rival(), row({ position: 3 })] } }),
    tele({ runId: 1, race: { phase: 'finished', resultsFinal: true, results: [rival(), row({ position: 3, penaltyS: 5 })] } }),
    tele({ runId: 1, race: { phase: 'finished', resultsFinal: true, results: [rival(), row({ position: 3, dnf: true, dnfReason: 'collision' })] } }),
    tele({ runId: 1, race: { phase: 'finished', resultsFinal: true, results: [rival(), row({ position: 3, dq: true, dnfReason: 'collision' })] } }),
    tele({ runId: 1, race: { phase: 'finished', resultsFinal: true, results: [rival(), row({ position: 3, finishTimeS: null })] } }),
    tele({ runId: 1, race: { phase: 'finished', resultsFinal: true, results: [rival(), row({ position: 3, bestLapMs: null })] } }),
    tele({ runId: 1, race: { phase: 'finished', resultsFinal: true, results: [rival(), row({ position: 3, gridPosition: 7 })] } }),
    // The results go as the next run starts, and the row the watch kept must not speak for it
    tele({ runId: 1, race: { phase: 'racing' } }),
    tele({ runId: 2, race: { phase: 'finished', resultsFinal: true, results: [rival(), row({ position: 3, gridPosition: 7 })] } }),
    tele({ runId: 2 }),
    tele({ runId: 2 }),
  ];
}

check('the watch fires on exactly the commits the key string fired on', () => {
  const watch = new TelemetryStructWatch();
  let key = '';
  const all = states();
  for (let i = 0; i < all.length; i++) {
    const next = telemetryStructKeyOf(all[i]);
    const wasChange = next !== key;
    key = next;
    assert.equal(watch.changed(all[i]), wasChange, `commit ${i} (${next})`);
  }
});

check('the same telemetry twice in a row is no change, and the same values in a new object are no change either', () => {
  const watch = new TelemetryStructWatch();
  const t = states()[10];
  assert.equal(watch.changed(t), true, 'the first commit of a session always publishes');
  assert.equal(watch.changed(t), false);
  const copy = tele({ runId: 1, race: { phase: 'finished', resultsFinal: true, results: [rival(), row({ position: 3 })] } });
  assert.equal(watch.changed(copy), false, 'a results array built again with the same rows is not a change');
  assert.equal(telemetryStructKeyOf(copy), telemetryStructKeyOf(t));
});

check('a primed watch is silent on the telemetry it was primed with', () => {
  const watch = new TelemetryStructWatch();
  const t = states()[3];
  watch.prime(t);
  assert.equal(watch.changed(t), false);
  assert.equal(watch.changed(states()[4]), true);
});


/* -------------------------------------------------------------- the rows the frame loop fills again every frame */

const quad = (v: number): [number, number, number, number] => [v, v, v, v];
const peerRow = (id: string, m: number): PeerTelemetrySummary => ({
  peerId: id,
  driverCode: id.toUpperCase(),
  teamColorHex: '#123456',
  trackDistanceM: m,
  speedKmh: 180,
  gapSeconds: 1.25,
  isAiPeer: true,
});
const blip = (x: number): RadarBlip => ({ x, z: 2, yaw: 0.5, color: '#abcdef' });

/** A car's telemetry as the frame loop hands it over, with the fields the commit copies */
function liveTelemetry(peers: PeerTelemetrySummary[], radar: RadarBlip[]): CarTelemetry {
  return {
    tireTempsC: quad(80),
    brakeTempsC: quad(400),
    wheelSlipRatios: quad(0.02),
    wheelSlipAnglesDeg: quad(1),
    wheelLoadsN: quad(3000),
    wheelRideHeightsMm: quad(40),
    suspensionTravelMm: quad(10),
    tireWearPct: quad(5),
    tireGripFactor: quad(0.98),
    wheelSurfaces: ['asphalt', 'asphalt', 'asphalt', 'asphalt'],
    peers,
    radar,
  } as unknown as CarTelemetry;
}

check('a commit copies the other cars and the radar into rows of its own', () => {
  const commit = createHudTelemetryCommit();
  const peers = [peerRow('a', 100), peerRow('b', 200)];
  const radar = [blip(1.5)];
  const live = liveTelemetry(peers, radar);
  const first = commit(live, { steerInput: 0, steerLockDeg: 400 });
  assert.notEqual(first.peers?.[0], peers[0], 'the row the frame loop fills again must not be handed on');
  assert.notEqual(first.radar?.[0], radar[0]);
  assert.equal(first.peers?.[0]?.trackDistanceM, 100);
  assert.equal(first.radar?.[0]?.x, 1.5);
  // The frame loop fills its pooled rows again: what the HUD was given must not move
  peers[0].trackDistanceM = 999;
  peers[0].peerId = 'z';
  radar[0].x = -9;
  assert.equal(first.peers?.[0]?.trackDistanceM, 100);
  assert.equal(first.peers?.[0]?.peerId, 'a');
  assert.equal(first.radar?.[0]?.x, 1.5);
});

check('two commits in a row fill different sets, so the one React is showing is never written into', () => {
  const commit = createHudTelemetryCommit();
  const peers = [peerRow('a', 100)];
  const radar = [blip(1.5)];
  const live = liveTelemetry(peers, radar);
  const first = commit(live, { steerInput: 0, steerLockDeg: 400 });
  peers[0].trackDistanceM = 250;
  radar[0].x = 3;
  const second = commit(live, { steerInput: 0, steerLockDeg: 400 });
  assert.notEqual(first.peers, second.peers, 'a new list every commit, as React expects');
  assert.notEqual(first.peers?.[0], second.peers?.[0]);
  assert.equal(first.peers?.[0]?.trackDistanceM, 100, 'the commit before last still reads as it did');
  assert.equal(second.peers?.[0]?.trackDistanceM, 250);
  assert.equal(first.radar?.[0]?.x, 1.5);
  assert.equal(second.radar?.[0]?.x, 3);
});

check('a shorter field keeps the rows it had, and a longer one grows', () => {
  const commit = createHudTelemetryCommit();
  const three = commit(liveTelemetry([peerRow('a', 1), peerRow('b', 2), peerRow('c', 3)], []), { steerInput: 0, steerLockDeg: 400 });
  assert.equal(three.peers?.length, 3);
  const one = commit(liveTelemetry([peerRow('a', 1)], []), { steerInput: 0, steerLockDeg: 400 });
  assert.equal(one.peers?.length, 1);
  const four = commit(liveTelemetry([peerRow('a', 1), peerRow('b', 2), peerRow('c', 3), peerRow('d', 4)], []), { steerInput: 0, steerLockDeg: 400 });
  assert.equal(four.peers?.length, 4);
  assert.equal(four.peers?.[3]?.trackDistanceM, 4);
});

check('a kept snapshot owns every row it shows', () => {
  const commit = createHudTelemetryCommit();
  const live = liveTelemetry([peerRow('a', 100)], [blip(1.5)]);
  const kept = cloneHudTelemetry(commit(live, { steerInput: 0, steerLockDeg: 400 }));
  // Two more commits fill both of the commit's sets again
  for (const m of [200, 300]) commit(liveTelemetry([peerRow('a', m)], [blip(m)]), { steerInput: 0, steerLockDeg: 400 });
  assert.equal(kept.peers?.[0]?.trackDistanceM, 100);
  assert.equal(kept.radar?.[0]?.x, 1.5);
  assert.equal(kept.tireTempsC[0], 80);
});

console.log(`\n${passed} checks passed`);
