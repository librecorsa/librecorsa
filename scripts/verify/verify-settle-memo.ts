/**
 * Headless checks for the reuse of grid settles between identical cars (`src/lib/sim/f12026-car/settle-memo.ts`).
 *
 *   npx tsx scripts/verify/verify-settle-memo.ts
 *
 * A car given a stored settle must be, value for value, the car a real settle makes, and must drive the same after it:
 * every check compares the whole state of the car (body, wheels, tyres, drivetrain, telemetry) between a car built with
 * the reuse off and one built with it on.
 *
 *  1. A car built on the track: the first one stores its settle, the next one is given it
 *  2. Grid slots, standing and rolling, on fresh cars
 *  3. An AI field built and started twice (a new field for each race, as the menus build them)
 *  4. It stays off where it can't be sure: the track-sample ground (it remembers where it last projected), a car that
 *     differs in one setting
 *  5. Building a car on the track settles it once
 *  6. A V4 race's grid settled ahead a part at a time (`src/lib/sim/v4-grid-ahead.ts`): the race's cars are given it
 *  7. A V4 race started again: the field's cars, shown on track and in the race's weather till then, are given the rest
 *     they came to on their places at the first start; a car changed since is not
 */
import '../lib/needs-rise';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { VehiclePhysics } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import { MTR_496R_SIM_PROFILE } from '../../src/lib/sim/proto/Mtr496rSim';
import { AiOpponentField } from '../../src/lib/sim/ai-opponents';
import { clearSettleMemo, LEFTOVER, setSettleMemoEnabled, settleMemoStats } from '../../src/lib/sim/f12026-car/settle-memo';
import { aiDriversFor } from '../../src/lib/sim/ai-opponents';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { createLc26Sim } from '../../src/lib/sim/f12026-car/Lc26Sim';
import { TrackEnvironment } from '../../src/lib/sim/track-environment';
import { V4AiField, type V4FieldLinkLike } from '../../src/lib/sim/v4-ai-field';
import { V4FieldCar, V4FieldPlayerCar, type V4FieldPort, type V4FieldPose } from '../../src/lib/sim/v4-field-car';
import { settleV4GridAhead } from '../../src/lib/sim/v4-grid-ahead';
import type { RaceSetup } from '../../src/lib/sim/race-setup';
import { loadGlbGeometry } from '../lib/glb-geometry';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(62)} ${detail}`);
  if (!ok) failures.push(name);
};

setActiveTrack('rwanda_official_short', JSON.parse(readFileSync('public/tracks/rwanda_official_short/track_data.json', 'utf8')) as RawTrackJson);
const track = getActiveTrackData(1200);
const root = loadGlbGeometry(`public${track.meshUrl}`);

/** Every primitive in the car's object graph, with its path (the track and its colliders are shared, not the car's) */
function flatten(o: unknown): { vals: unknown[]; paths: string[] } {
  const vals: unknown[] = [];
  const paths: string[] = [];
  const seen = new Set<object>();
  const shared = new Set(['ground', 'walls', 'track', 'trackRoot', 'collider', 'brakingGuide']);
  const walk = (v: unknown, path: string) => {
    if (v === null || typeof v !== 'object') {
      if (typeof v !== 'function') vals.push(v), paths.push(path);
      return;
    }
    if (seen.has(v)) return;
    seen.add(v);
    if (ArrayBuffer.isView(v)) {
      const a = v as unknown as ArrayLike<number>;
      for (let i = 0; i < a.length; i++) vals.push(a[i]), paths.push(`${path}[${i}]`);
      return;
    }
    if (v instanceof Map) {
      for (const [k, x] of v) walk(x, `${path}<${String(k)}>`);
      return;
    }
    for (const k of Object.keys(v)) if (!shared.has(k)) walk((v as Record<string, unknown>)[k], `${path}.${k}`);
  };
  walk(o, '');
  return { vals, paths };
}
/** The first few values that differ between two cars (none: the same car) */
function differences(a: unknown, b: unknown): string[] {
  const fa = flatten(a);
  const fb = flatten(b);
  const out: string[] = [];
  if (fa.vals.length !== fb.vals.length) out.push(`${fa.vals.length} vs ${fb.vals.length} values`);
  for (let i = 0; i < Math.min(fa.vals.length, fb.vals.length) && out.length < 3; i++) {
    if (!Object.is(fa.vals[i], fb.vals[i])) out.push(`${fa.paths[i]} ${String(fa.vals[i])} vs ${String(fb.vals[i])}`);
  }
  return out;
}
const same = (name: string, a: unknown, b: unknown) => {
  const d = differences(a, b);
  check(name, d.length === 0, d.length ? d.join('; ') : `${flatten(a).vals.length} values equal`);
};
const drive = (cars: F12026CarSim[], seconds: number) => {
  for (const c of cars) c.aiAutopilot = true;
  for (let i = 0; i < seconds * 120; i++) for (const c of cars) c.step(1 / 120, {});
};
const hits = () => settleMemoStats().hits;

// ---- 1. A car built on the track
{
  setSettleMemoEnabled(false);
  const real = new F12026CarSim(track, root, MTR_496R_SIM_PROFILE);
  setSettleMemoEnabled(true);
  clearSettleMemo();
  let t = performance.now();
  const stored = new F12026CarSim(track, root, MTR_496R_SIM_PROFILE);
  const tStored = performance.now() - t;
  const h0 = hits();
  t = performance.now();
  const copied = new F12026CarSim(track, root, MTR_496R_SIM_PROFILE);
  const tCopied = performance.now() - t;
  check('Build: the second identical car is given the first one\'s settle', hits() === h0 + 1, `${tStored.toFixed(0)} ms, then ${tCopied.toFixed(1)} ms`);
  same('Build: the car that stored its settle is the real one', real, stored);
  same('Build: the car given the settle is the real one', real, copied);
  drive([real, copied], 20);
  same('Build: ... and still the same after 20 s on the autopilot', real, copied);
}

// ---- 2. Grid slots, standing and rolling (the default F1 car)
for (const [flying, slot] of [[false, 4], [true, 3]] as const) {
  const kind = flying ? 'rolling' : 'standing';
  setSettleMemoEnabled(false);
  const real = new F12026CarSim(track, root);
  real.resetToStartGrid(flying, slot, flying ? 6 : undefined);
  setSettleMemoEnabled(true);
  new F12026CarSim(track, root).resetToStartGrid(flying, slot, flying ? 6 : undefined);
  const copied = new F12026CarSim(track, root);
  const h0 = hits();
  copied.resetToStartGrid(flying, slot, flying ? 6 : undefined);
  check(`Grid: slot ${slot} ${kind} is reused`, hits() === h0 + 1);
  same(`Grid: slot ${slot} ${kind}, given the settle = settled`, real, copied);
  drive([real, copied], 10);
  same(`Grid: slot ${slot} ${kind}, the same after 10 s on the autopilot`, real, copied);
}

// ---- 3. An AI field built and started twice
{
  const drivers = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'].map((code, i) => ({ code, teamColorHex: '#fff', pace: 0.97 - i * 0.01 }));
  const run = (memoOn: boolean) => {
    setSettleMemoEnabled(memoOn);
    clearSettleMemo();
    const player = new F12026CarSim(track, root);
    const races: { sims: unknown[]; buildMs: number; startMs: number; buildHits: number; startHits: number }[] = [];
    for (let race = 0; race < 2; race++) {
      const h0 = hits();
      let t = performance.now();
      const field = new AiOpponentField(track, player, drivers, undefined, { learning: false, seed: 3 + race });
      field.attachTrackRoot(root as never);
      const buildMs = performance.now() - t;
      const h1 = hits();
      t = performance.now();
      field.startRace(true);
      const startMs = performance.now() - t;
      const h2 = hits();
      for (let i = 0; i < 240; i++) field.update(1 / 120);
      races.push({
        sims: (field as unknown as { cars: { sim: unknown }[] }).cars.map((c) => c.sim),
        buildMs,
        startMs,
        buildHits: h1 - h0,
        startHits: h2 - h1,
      });
    }
    return races;
  };
  const real = run(false);
  const memo = run(true);
  const f = (r: { buildMs: number; startMs: number }[]) => r.map((x) => `${x.buildMs.toFixed(0)}+${x.startMs.toFixed(0)} ms`).join(', ');
  // Counted, not timed (a loaded machine slows both): every AI car is built with the settle of the player's car (they
  // are alike), and in the second race every AI car is given the settle the first race made on its slot
  check('Field: every AI car is built with a copied settle', memo.every((r) => r.buildHits === drivers.length), `build+start off: ${f(real)}; on: ${f(memo)}`);
  check('Field: the second race\'s AI cars start on the first race\'s settles', memo[1].startHits === drivers.length, `${memo[0].startHits}, then ${memo[1].startHits} given`);
  let diffs: string[] = [];
  for (let race = 0; race < 2; race++) {
    real[race].sims.forEach((sim, i) => {
      const d = differences(sim, memo[race].sims[i]);
      if (d.length) diffs = diffs.concat(`race ${race} car ${i}: ${d[0]}`);
    });
  }
  check('Field: every car of both races, 2 s after the start, = settled', diffs.length === 0, diffs.slice(0, 3).join('; '));
  // A refusal turns the reuse off for that settle without failing anything else: a new field in the car that the walk
  // can't read, or the settle swapping an object, would quietly bring the cost back
  check('Field: no settle was refused', settleMemoStats().refused === 0, JSON.stringify(settleMemoStats()));
}

// ---- 4. Off where it can't be sure
{
  setSettleMemoEnabled(true);
  clearSettleMemo();
  const before = { ...settleMemoStats() };
  new F12026CarSim(track, null);
  new F12026CarSim(track, null);
  const after = settleMemoStats();
  check('Off: on the track-sample ground (no track root)', after.hits === before.hits && after.misses === before.misses && after.stored === before.stored);
  const a = new F12026CarSim(track, root);
  const b = new F12026CarSim(track, root);
  const c = new F12026CarSim(track, root);
  b.tireCompound = 'hard';
  a.resetToStartGrid(false, 2);
  const h0 = hits();
  b.resetToStartGrid(false, 2);
  const h1 = hits();
  c.resetToStartGrid(false, 2);
  check('Off: a car on other tyres is not given the settle (its twin is)', h1 === h0 && hits() === h1 + 1, `hits ${h0} → ${h1} → ${hits()}`);
  // verify-step-convergence runs the engine at other step sizes: a settle at one is not one at another
  const engine = VehiclePhysics as unknown as { SUBSTEPS: number };
  const game = engine.SUBSTEPS;
  const h2 = hits();
  engine.SUBSTEPS = game * 2;
  try {
    new F12026CarSim(track, root);
  } finally {
    engine.SUBSTEPS = game;
  }
  check('Off: a car settled at another step size is not given the settle', hits() === h2, `hits ${h2} → ${hits()}`);
}

// ---- 5. One settle per build
{
  setSettleMemoEnabled(false);
  const proto = VehiclePhysics.prototype as unknown as { reset: (...a: unknown[]) => void };
  const reset = proto.reset;
  let settles = 0;
  proto.reset = function (this: unknown, ...a: unknown[]) {
    settles++;
    return reset.apply(this, a);
  };
  new F12026CarSim(track, root);
  proto.reset = reset;
  setSettleMemoEnabled(true);
  check('Build: a car built on the track settles once', settles === 1, `${settles}`);
}

// ---- 6. A V4 race's grid settled ahead
{
  const refusedBefore = settleMemoStats().refused;
  const drivers = aiDriversFor(5);
  const n = drivers.length;
  const noV4 = (pose: (slot: number) => V4FieldPose | null = () => null) => ({
    pose, leadS: 0, place: () => {}, capMs: new Float64Array(20), biasM: new Float64Array(20), frame() {}, dispose() {}, setHold() {}, carFlags: new Uint32Array(20),
    carFuelKg: new Float32Array(20), retire() {}, onIncident: null, setDriver() {}, recoverable: () => false, pits: 'none', carPitState: new Uint8Array(20), pitRequest: () => false,
    pitCancel() {}, snapshotSlots: 0, snapshotSave() {}, snapshotHeld: () => false, snapshotRestore: () => false,
  }) as unknown as V4FieldPort & V4FieldLinkLike;
  type Setup = Pick<RaceSetup, 'aiGrid' | 'grid' | 'startMode'>;
  /** The page's V4 race, made and started: its cars, and how many settles each half was given */
  const race = (player: F12026CarSim, setup: Setup, pose?: (slot: number) => V4FieldPose | null) => {
    const link = noV4(pose);
    const h0 = hits();
    const cars = drivers.map((_, i) => V4FieldCar.of(player, i + 1, link));
    const standIn = V4FieldPlayerCar.ofPlayer(player, link, player, () => {});
    const h1 = hits();
    const field = new V4AiField(link, track, standIn, drivers, new TrackEnvironment(track), cars, 85, { info: () => {} }, 11);
    field.gridOrder = setup.aiGrid;
    field.playerGrid = setup.grid;
    const t = performance.now();
    field.startRace(setup.startMode !== 'rolling');
    return { sims: [...cars, standIn], made: h1 - h0, started: hits() - h1, startMs: performance.now() - t, field, standIn };
  };
  const setups: Setup[] = [
    { aiGrid: 'pace', grid: 'back', startMode: 'standing' },
    { aiGrid: 'reversed', grid: 'middle', startMode: 'rolling' },
  ];
  for (const [car, make] of [['GT3', createAmgGt3Sim], ['LC26', createLc26Sim]] as const) for (const setup of setups) {
    const tag = `Ahead: ${car}, ${setup.startMode}`;
    setSettleMemoEnabled(false);
    const real = race(make(track, root), setup);
    setSettleMemoEnabled(true);
    clearSettleMemo();
    const player = make(track, root);
    const before = flatten(player).vals;
    // The page's other cars go on between the parts, on the same scratch numbers: one drives here
    const other = new F12026CarSim(track, root);
    let parts = 0;
    let longestMs = 0;
    for (const ahead = settleV4GridAhead(player, track, drivers, setup); ; parts++) {
      const t = performance.now();
      const { done } = ahead.next();
      longestMs = Math.max(longestMs, performance.now() - t);
      if (done) break;
      if (parts % 4 === 0) drive([other], 1 / 120);
    }
    const after = flatten(player).vals;
    check(`${tag}: the player's car is left alone`, before.length === after.length && before.every((v, i) => Object.is(v, after[i])));
    const given = race(player, setup);
    // (n cars and the player's stand-in; the player's own car, driven till now, settles for itself)
    check(`${tag}: every car of the race is given its settles`, given.made === n + 1 && given.started === n + 1, `${given.made} made, ${given.started} on the grid, of ${n + 1}; start ${real.startMs.toFixed(0)} -> ${given.startMs.toFixed(0)} ms; ${parts} parts, the longest ${longestMs.toFixed(1)} ms`);
    const diffs = real.sims.flatMap((sim, i) => differences(sim, given.sims[i]).slice(0, 1).map((d) => `car ${i}: ${d}`));
    check(`${tag}: ... and is the car a real settle makes`, diffs.length === 0, diffs.slice(0, 3).join('; '));
  }
  check('Ahead: no settle was refused', settleMemoStats().refused === refusedBefore, JSON.stringify(settleMemoStats()));

  // ---- 7. A V4 race started again
  type Physics = Record<string, unknown> & { wheels: Record<string, unknown>[]; position: { x: number; y: number; z: number } };
  const physicsOf = (sim: unknown) => (sim as { vehicle: Physics }).vehicle;
  /** What the race gives a car, which a rest given back must leave alone, and the shown wheels' turn, which nothing resets */
  const session = ['airDensity', 'ambientC', 'trackTempC', 'trackEvolution', 'wheelEvoGrip', 'windWorld', 'aeroWake', 'wakeTowDragMult', 'lastInputs', 'followInputs', 'lastStepTimeS'];
  for (const [car, make] of [['GT3', createAmgGt3Sim], ['LC26', createLc26Sim]] as const) for (const setup of setups) {
    const tag = `Again: ${car}, ${setup.startMode}`;
    /** A race of ten seconds, started, driven behind a car of the page's own, and started again */
    const twice = (memoOn: boolean) => {
      setSettleMemoEnabled(memoOn);
      clearSettleMemo();
      const ahead = make(track, root);
      ahead.aiAutopilot = true;
      let shown: V4FieldPose | null = null;
      const first = race(make(track, root), setup, () => shown);
      const atFirst = first.sims.map((sim) => flatten(physicsOf(sim)));
      for (let i = 0; i < 600; i++) {
        ahead.step(1 / 60, {});
        const v = physicsOf(ahead) as unknown as VehiclePhysics;
        const t = ahead.telemetry;
        shown = {
          valid: true, flags: 0, pos: v.modelPosition.toArray(), quat: v.quaternion.toArray(), vel: v.velocity.toArray(), yawRate: v.angularVelocity.y, steerAngle: 0.02, speedKmh: t.speedKmh,
          rpm: t.rpm, throttle: 0.7, brake: 0, gear: t.gear, wheelSpinRad: v.wheels.map((w) => w.rotationRad), wheelHubY: v.wheels.map((w) => w.hubY),
        };
        first.standIn.step(1 / 60, {});
        first.field.update(1 / 60);
      }
      const before = settleMemoStats();
      const t = performance.now();
      first.field.startRace(setup.startMode !== 'rolling');
      return { sims: first.sims, atFirst, ms: performance.now() - t, rests: settleMemoStats().rests - before.rests, first };
    };
    const real = twice(false);
    const given = twice(true);
    check(`${tag}: every car of the field is given its rest back`, given.rests === n + 1, `${given.rests} of ${n + 1}; start again ${real.ms.toFixed(0)} -> ${given.ms.toFixed(0)} ms`);
    // The race's weather is still each car's own, as it is after a real settle
    // (the start works the wake out again from where the cars are, a hair apart: to a millionth)
    const close = (k: string, d: string) => {
      const pair = /wake/i.test(k) && d.match(/(\S+) vs (\S+)$/);
      return !!pair && Math.abs(Number(pair[1]) - Number(pair[2])) < 1e-6;
    };
    const kept = real.sims.flatMap((sim, i) => session.flatMap((k) => differences(physicsOf(sim)[k], physicsOf(given.sims[i])[k]).filter((d) => !close(k, d)).map((d) => `car ${i} ${k}${d}`)));
    check(`${tag}: ... and keeps the race's air, track and wake`, kept.length === 0, kept.slice(0, 3).join('; '));
    // A real settle in the race's weather comes to rest a hair from where the first one did: no more than that
    const apart = Math.max(...real.sims.map((sim, i) => {
      const a = physicsOf(sim).position, b = physicsOf(given.sims[i]).position;
      return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    }));
    check(`${tag}: ... within a millimetre of where a real settle puts it`, apart < 1e-3, `${(apart * 1000).toFixed(3)} mm`);
    // And on its wheels as at the first start, to the last bit
    const wheels = ['hubY', 'compression', 'suspensionForce', 'fz', 'loadedRadius', 'contactY'];
    const moved = given.sims.flatMap((sim, i) => {
      const now = flatten(physicsOf(sim)), then = given.atFirst[i];
      const was = new Map(then.paths.map((p, k) => [p, then.vals[k]]));
      return now.paths.flatMap((p, k) => (/^\.(position|quaternion)\b/.test(p) || wheels.some((w) => new RegExp(`^\\.wheels\\.\\d\\.${w}$`).test(p))) && !Object.is(now.vals[k], was.get(p)) ? [`car ${i}${p}`] : []);
    });
    check(`${tag}: ... and as it stood at the first start`, moved.length === 0, moved.slice(0, 3).join('; '));
    // Another tyre on one car: that one settles for itself
    const other = given.sims[0] as F12026CarSim;
    other.tireCompound = other.tireCompound === 'hard' ? 'medium' : 'hard';
    const r0 = settleMemoStats().rests;
    other.resetToStartGrid(setup.startMode === 'rolling', 0, setup.startMode === 'rolling' ? n + 1 : undefined);
    check(`${tag}: a car on other tyres settles for itself`, settleMemoStats().rests === r0);
  }
  // Writing a rest into a car must never reach another: what is copied but not compared belongs to that car alone
  {
    const link = noV4();
    const player = createLc26Sim(track, root);
    const [a, b] = [1, 2].map((slot) => physicsOf(V4FieldCar.of(player, slot, link)));
    const objects = (o: unknown, into = new Set<object>()): Set<object> => {
      if (o === null || typeof o !== 'object' || into.has(o)) return into;
      into.add(o);
      if (!ArrayBuffer.isView(o)) for (const v of o instanceof Map ? o.values() : Object.values(o)) objects(v, into);
      return into;
    };
    const uncompared = (c: Physics) => {
      const parts = [...LEFTOVER.car].filter((k) => !session.includes(k)).map((k) => c[k]);
      return objects([...parts, ...c.wheels.flatMap((w) => [...LEFTOVER.wheel].map((k) => w[k]))]);
    };
    const ofB = objects(b);
    const both = [...uncompared(a)].filter((o) => ofB.has(o));
    check('Again: what a rest writes unseen belongs to one car', both.length === 0, `${both.length} shared`);
    const named = [...LEFTOVER.car].filter((k) => !(k in a)).concat([...LEFTOVER.wheel].filter((k) => !(k in a.wheels[0])));
    check('Again: every field named in settle-memo.ts is one the car has', named.length === 0, named.join(', '));
  }
}

if (failures.length) {
  console.log(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll settle reuse checks passed.');
