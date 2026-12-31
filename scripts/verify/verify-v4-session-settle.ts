/**
 * The session's own car in a V4 race run again (v4-field-car.ts `V4FieldPlayerCar`, settle-memo.ts `placeFollowed`): it
 * is given the rest it came to at the first start, to the last bit, and V4 the same spawn; changed since, it settles
 * again.
 *
 *   node scripts/verify/run-verify.mjs v4-session-settle
 *
 * The field is made as drive-session.ts makes it, the session's car follows V4 poses as the page has it follow them
 * (`advanceSessionCar`), and the race is started again. Every case is held against the same drive with no reuse at all.
 */
import '../lib/needs-rise';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { VehiclePhysics } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import { clearSettleMemo, setSettleMemoEnabled } from '../../src/lib/sim/f12026-car/settle-memo';
import { aiDriversFor } from '../../src/lib/sim/ai-opponents';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { createLc26Sim } from '../../src/lib/sim/f12026-car/Lc26Sim';
import { DEFAULT_CHASSIS_SETUP } from '../../src/lib/sim/car-setup';
import { TrackEnvironment } from '../../src/lib/sim/track-environment';
import { V4AiField, type V4FieldLinkLike } from '../../src/lib/sim/v4-ai-field';
import { V4FieldCar, V4FieldPlayerCar, type V4FieldPort, type V4FieldPose } from '../../src/lib/sim/v4-field-car';
import type { RaceSetup } from '../../src/lib/sim/race-setup';
import { advanceSessionCar } from '../../src/lib/v4-session-car';
import { yawOfQuaternion } from '../../src/lib/v4-session-adapter';
import { loadGlbGeometry } from '../lib/glb-geometry';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(70)} ${detail}`);
  if (!ok) failures.push(name);
};

setActiveTrack('rwanda_official_short', JSON.parse(readFileSync('public/tracks/rwanda_official_short/track_data.json', 'utf8')) as RawTrackJson);
const track = getActiveTrackData(1200);
const root = loadGlbGeometry(`public${track.meshUrl}`);

/** The settle's sub-steps the car `counted` has run since `substeps` was last set to 0 */
let counted: unknown = null;
let substeps = 0;
{
  const proto = VehiclePhysics.prototype as unknown as { substep: (...a: unknown[]) => unknown };
  const substep = proto.substep;
  proto.substep = function (this: unknown, ...a: unknown[]) {
    if (this === counted) substeps++;
    return substep.apply(this, a);
  };
}

/** Every primitive in the car's physics, by its path (the track and its colliders are shared, not the car's) */
function flatten(o: unknown): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const seen = new Set<object>();
  const shared = new Set(['ground', 'walls', 'track', 'trackRoot', 'collider', 'brakingGuide']);
  const walk = (v: unknown, path: string) => {
    if (v === null || typeof v !== 'object') {
      if (typeof v !== 'function') out.set(path, v);
      return;
    }
    if (seen.has(v)) return;
    seen.add(v);
    if (ArrayBuffer.isView(v)) {
      const a = v as unknown as ArrayLike<number>;
      for (let i = 0; i < a.length; i++) out.set(`${path}[${i}]`, a[i]);
      return;
    }
    if (v instanceof Map) {
      for (const [k, x] of v) walk(x, `${path}<${String(k)}>`);
      return;
    }
    for (const k of Object.keys(v)) if (!shared.has(k)) walk((v as Record<string, unknown>)[k], `${path}.${k}`);
  };
  walk(o, '');
  return out;
}

/**
 * What a reset has never set, whether it settles or not: the pedals and the step last driven (and the telemetry's copy of
 * them), how far each drawn wheel has turned, the kerb buzz's clocks
 */
const SHOWN = /^\.(lastInputs|followInputs|lastStepTimeS)\b|^\.telemetry\.(throttle|brake|steer)$|^\.wheels\.\d\.(rotationRad$|kerbHit\b)/;
const differences = (a: Map<string, unknown>, b: Map<string, unknown>, but: RegExp | null = null): string[] => {
  const keys = new Set([...a.keys(), ...b.keys()]);
  return [...keys].filter((k) => !but?.test(k) && !Object.is(a.get(k), b.get(k))).map((k) => `${k} ${String(a.get(k))} -> ${String(b.get(k))}`);
};
const brief = (d: string[]) => (d.length ? `${d.length}: ${d.slice(0, 3).join('; ')}` : '');

/** A field's link with no V4 behind it, whose cars are where `pose` says */
const noV4 = (pose: () => V4FieldPose | null) => ({
  pose, leadS: 0, place: () => {}, capMs: new Float64Array(20), biasM: new Float64Array(20), frame() {}, dispose() {}, setHold() {}, carFlags: new Uint32Array(20),
  carFuelKg: new Float32Array(20), retire() {}, onIncident: null, setDriver() {}, recoverable: () => false, pits: 'none', carPitState: new Uint8Array(20), pitRequest: () => false,
  pitCancel() {}, snapshotSlots: 0, snapshotSave() {}, snapshotHeld: () => false, snapshotRestore: () => false,
}) as unknown as V4FieldPort & V4FieldLinkLike;

type Setup = Pick<RaceSetup, 'aiGrid' | 'grid' | 'startMode'>;

interface Start {
  state: Map<string, unknown>;
  /** What V4 is spawned from (drive-session.ts `car()`, v4-session-adapter.ts) */
  spawn: number[];
  substeps: number;
  ms: number;
}

/** A change made to the car between two starts, and how it is taken back (not always to the last bit) */
type Change = [name: string, make: (car: F12026CarSim) => void, undo: (car: F12026CarSim) => void];

const tyres = (car: F12026CarSim, psi: number, camber: number) => {
  const t = car.getTyreSetup();
  const p = t.coldPressurePsi;
  car.setTyreSetup({ coldPressurePsi: { fl: p.fl + psi, fr: p.fr + psi, rl: p.rl + psi, rr: p.rr + psi }, camberDeg: { front: t.camberDeg.front + camber, rear: t.camberDeg.rear + camber } });
};
const weather = (car: F12026CarSim, ambientC: number, waterMm: number) =>
  car.setWeatherSample({ waterMm, lineWaterMm: waterMm, wetness: waterMm > 0 ? 0.8 : 0, ambientC, rain: 0 });
const damaged = (car: F12026CarSim, over: Partial<NonNullable<Parameters<F12026CarSim['setDamageEffects']>[0]>>) =>
  car.setDamageEffects({ frontDownforceMult: 1, rearDownforceMult: 1, dragMult: 1, wheelGripMult: [1, 1, 1, 1], wheelToeRad: [0, 0, 0, 0], powerMult: 1, ...over });

let compoundWas: F12026CarSim['tireCompound'];
const CHANGES: Change[] = [
  ['cold pressures', (c) => tyres(c, 1, 0), (c) => tyres(c, -1, 0)],
  ['camber', (c) => tyres(c, 0, 0.3), (c) => tyres(c, 0, -0.3)],
  ['ride height and springs', (c) => c.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, rideHeightFrontMm: 4, springRearPct: 10 }), (c) => c.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP })],
  ['garage fuel', (c) => c.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, fuelDeltaKg: -10 }), (c) => c.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP })],
  [
    'tyre compound',
    (c) => {
      compoundWas = c.tireCompound;
      c.tireCompound = compoundWas === 'hard' ? 'medium' : 'hard';
    },
    (c) => (c.tireCompound = compoundWas),
  ],
  ['bent suspension', (c) => damaged(c, { wheelGripMult: [0.9, 1, 1, 1], wheelToeRad: [0.01, 0, 0, 0] }), (c) => c.setDamageEffects(null)],
  ['wing damage (aero only)', (c) => damaged(c, { frontDownforceMult: 0.6, dragMult: 1.1 }), (c) => c.setDamageEffects(null)],
  ['warmer air', (c) => weather(c, 36, 0), (c) => weather(c, 27, 0)],
  ['a wet road', (c) => weather(c, 27, 1.5), (c) => weather(c, 27, 0)],
];

/**
 * The page's V4 race in `make`'s car, started, driven for ten seconds following V4, and started again; then each change,
 * a start with it and one with it taken back. `reuse` off: no settle is ever given
 */
function drive(make: typeof createLc26Sim, setup: Setup, reuse: boolean, changes: Change[]): { starts: Map<string, Start> } {
  setSettleMemoEnabled(reuse);
  clearSettleMemo();
  // V4's cars are where a car of the page's own drives
  const ahead = make(track, root) as F12026CarSim;
  ahead.aiAutopilot = true;
  let shown: V4FieldPose | null = null;
  const car = make(track, root) as F12026CarSim;
  car.resetToStartGrid(false);
  // (the air every session gives its car before it is driven)
  weather(car, 27, 0);
  car.setDamageEffects(null);
  const link = noV4(() => shown);
  const drivers = aiDriversFor(5);
  const cars = drivers.map((_, i) => V4FieldCar.of(car, i + 1, link));
  const standIn = V4FieldPlayerCar.ofPlayer(car, link, car, () => {}, car.vehicle);
  const field = new V4AiField(link, track, standIn, drivers, new TrackEnvironment(track), cars, 85, { info: () => {} }, 11);
  field.gridOrder = setup.aiGrid;
  field.playerGrid = setup.grid;
  const starts = new Map<string, Start>();
  const start = (name: string) => {
    counted = car.vehicle;
    substeps = 0;
    const t = performance.now();
    field.startRace(setup.startMode !== 'rolling');
    const ms = performance.now() - t;
    counted = null;
    const q = car.worldQuaternion;
    const p = car.worldPosition;
    starts.set(name, { state: flatten(car.vehicle), spawn: [p.x, p.y, p.z, yawOfQuaternion(q), car.telemetry.speedMs], substeps, ms });
  };
  start('first');
  for (let i = 0; i < 600; i++) {
    ahead.step(1 / 60, {});
    const v = ahead.vehicle;
    const t = ahead.telemetry;
    shown = {
      valid: true, flags: 0, pos: v.modelPosition.toArray(), quat: v.quaternion.toArray() as [number, number, number, number], vel: v.velocity.toArray(), yawRate: v.angularVelocity.y, steerAngle: 0.02, speedKmh: t.speedKmh,
      rpm: t.rpm, throttle: 0.7, brake: 0, gear: t.gear, wheelSpinRad: v.wheels.map((w) => w.rotationRad) as [number, number, number, number], wheelHubY: v.wheels.map((w) => w.hubY) as [number, number, number, number],
    };
    advanceSessionCar(car, () => shown, 1 / 60, {});
    standIn.step(1 / 60, {});
    field.update(1 / 60);
  }
  // (a run started over clears the damage, drive-session.ts `resetRun`)
  car.setDamageEffects(null);
  start('again');
  // Each change is made to a car that has just been given a rest as it stood, so it is the change that is seen
  for (const [name, change, undo] of changes) {
    change(car);
    start(name);
    undo(car);
    start(`${name}, taken back`);
    start(`${name}, then as it stood`);
  }
  // A car that has been near other barriers since still holds their numbers in its wall query's buffer
  start('before the walls');
  (car.vehicle as unknown as { wallIds: Int32Array }).wallIds.fill(7);
  start('after the walls');
  return { starts };
}

const same = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
const setups: Setup[] = [
  { aiGrid: 'pace', grid: 'back', startMode: 'standing' },
  { aiGrid: 'reversed', grid: 'middle', startMode: 'rolling' },
];

for (const [name, make] of [['GT3', createAmgGt3Sim], ['LC26', createLc26Sim]] as const) {
  for (const setup of setups) {
    const tag = `${name}, ${setup.startMode}`;
    // (every change on one car and start of each kind: the rest of the cases are the same code)
    const changes = (name === 'LC26') === (setup.startMode === 'standing') ? CHANGES : [];
    const real = drive(make as typeof createLc26Sim, setup, false, changes).starts;
    const given = drive(make as typeof createLc26Sim, setup, true, changes).starts;
    const [rf, ra, gf, ga] = [real.get('first')!, real.get('again')!, given.get('first')!, given.get('again')!];

    check(`${tag}: the first start is the one a real settle makes`, differences(rf.state, gf.state).length === 0 && same(rf.spawn, gf.spawn), brief(differences(rf.state, gf.state)));
    check(`${tag}: started again, the car runs no settle`, ga.substeps === 0, `${ga.substeps} sub-steps (${ra.substeps} without reuse); the whole field's start ${ra.ms.toFixed(0)} -> ${ga.ms.toFixed(0)} ms`);
    check(`${tag}: ... stands as at the first start, to the last bit`, differences(gf.state, ga.state, SHOWN).length === 0, brief(differences(gf.state, ga.state, SHOWN)));
    check(`${tag}: ... and V4 is given the same spawn`, same(gf.spawn, ga.spawn), `${gf.spawn.join(', ')} -> ${ga.spawn.join(', ')}`);
    const realMoved = Math.hypot(...ra.spawn.slice(0, 3).map((x, i) => x - rf.spawn[i]));
    console.log(`      (without reuse the same restart puts the spawn ${(realMoved * 1000).toFixed(4)} mm from the first start's)`);

    const [before, after] = [given.get('before the walls')!, given.get('after the walls')!];
    const walls = differences(before.state, after.state, SHOWN);
    check(`${tag}: other barriers in the wall query's buffer: no settle, the same car`, after.substeps === 0 && walls.length === 0 && same(before.spawn, after.spawn), `${after.substeps} sub-steps${brief(walls) ? `; ${brief(walls)}` : ''}`);

    for (const [change] of changes) {
      const r = real.get(change)!;
      const g = given.get(change)!;
      const d = differences(r.state, g.state, SHOWN);
      check(`${tag}: ${change}: the car settles again`, g.substeps > 0 && differences(gf.state, g.state, SHOWN).length > 0, `${g.substeps} sub-steps`);
      check(`${tag}: ${change}: ... to what a real settle gives, and that spawn`, d.length === 0 && same(r.spawn, g.spawn), brief(d));
      const back = given.get(`${change}, taken back`)!;
      const held = given.get(`${change}, then as it stood`)!;
      const h = differences(back.state, held.state, SHOWN);
      check(`${tag}: ${change}: taken back, started twice: the second runs no settle`, held.substeps === 0 && h.length === 0 && same(back.spawn, held.spawn), `${back.substeps} then ${held.substeps} sub-steps${brief(h) ? `; ${brief(h)}` : ''}`);
    }
  }
}

// The page hands the field the session car's physics
check(
  "drive-session.ts gives the field the session car's physics",
  /V4FieldPlayerCar\.ofPlayer\(base, link, car, \(\) => \{[^}]*\}, base\.vehicle\);/.test(readFileSync('src/lib/drive-session.ts', 'utf8'))
);

if (failures.length) {
  console.log(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nThe session\'s car is given its first rest again, and only as it was.');
