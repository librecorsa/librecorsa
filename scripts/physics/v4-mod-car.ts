/**
 * What a car with physics of its own (a mod car's `physics.json`, docs/modding.md) does on V4, beside its base model on V4
 * and beside itself on the physics before V4: 0-100 and 0-200 km/h, its top speed, 100-0 km/h, its grip in a held turn at
 * 80 and 160 km/h, and a flying lap on the autopilot. Each car on the Semi-pro aids, off tyre blankets where it races on
 * them; the most body slip of each run says whether it stayed straight.
 *
 *   npx tsx scripts/physics/v4-mod-car.ts --base <vehicle model> <physics.json> [--track rwanda_official] [--json out.json]
 *
 * Needs the single-thread sim (public/wasm/st, `bash scripts/build-wasm.sh`); the lap needs the circuit's hosted files
 * (`npm run fetch-dev-content`), else it is left out.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createVehicleSim, isVehicleModelId, VEHICLE_MODELS } from '../../src/lib/cars/vehicle-models';
import { modSimProfile } from '../../src/lib/mods/mod-physics';
import { DEFAULT_PLAYER_SETTINGS } from '../../src/lib/settings/player-settings';
import type { CarSimProfile } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { serializeDriverAidsJson } from '../../src/lib/v4-aids-serializer';
import type { VehicleModelId } from '../../src/types/f1';
import { createFlatTestTrack } from '../lib/flat-track';
import { type Circuit, loadCircuit, startOf, STEP_S, V4Car } from './lib/v4-headless';

const G = 9.80665;
/** 500 Hz steps between two readings */
const BATCH = 4;
const DT = BATCH * STEP_S;

export interface Reading {
  x: number;
  z: number;
  /** Heading about world up (rad) */
  yaw: number;
  speedKmh: number;
}
/** A car on a flat pad, whichever sim runs it */
export interface PadCar {
  step(pedals: { throttle: number; brake: number; steer: number }): Reading;
  free(): void;
}
export interface PadReport {
  t100: number | null;
  t200: number | null;
  topKmh: number;
  brakeM: number;
  latG80: number | null;
  latG160: number | null;
  /** The most body slip in the runs up the straight and to a stop (deg) */
  straightSlipDeg: number;
  brakeSlipDeg: number;
}

const yawOf = (x: number, y: number, z: number, w: number) => Math.atan2(2 * (w * y + x * z), 1 - 2 * (y * y + x * x));
const wrapRad = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Body slip between two readings (deg): where the car points against where it goes */
const slipDeg = (a: Reading, b: Reading) => (b.speedKmh < 15 ? 0 : Math.abs((wrapRad(Math.atan2(b.x - a.x, b.z - a.z) - b.yaw) * 180) / Math.PI));

/** The held-turn grip at `kmh` (g): the speed held, the steering wound on over 16 s; null when it can't hold the speed */
function turnG(car: PadCar, kmh: number): number | null {
  let prev = car.step({ throttle: 0, brake: 0, steer: 0 });
  let i = 0.2;
  let best = 0;
  let course = NaN;
  const recent: number[] = [];
  for (let t = 0; t < 18; t += DT) {
    const e = (kmh - prev.speedKmh) / 3.6;
    i = Math.min(1, Math.max(-0.3, i + 0.5 * e * DT));
    const u = 0.25 * e + i;
    const r = car.step({ throttle: Math.max(0, Math.min(1, u)), brake: Math.max(0, Math.min(1, -u)), steer: Math.max(0, Math.min(1, (t - 2) / 16)) });
    const now = Math.atan2(r.x - prev.x, r.z - prev.z);
    if (!Number.isNaN(course)) {
      recent.push((Math.abs(wrapRad(now - course)) / DT) * (r.speedKmh / 3.6));
      if (recent.length > 0.5 / DT) recent.shift();
      const g = recent.reduce((a, b) => a + b, 0) / recent.length / G;
      if (t > 2.5 && Math.abs(r.speedKmh - kmh) < 0.06 * kmh) best = Math.max(best, g);
    }
    if (slipDeg(prev, r) > 25) break;
    course = now;
    prev = r;
  }
  return best > 0.05 ? best : null;
}

/** The pad tests on `make`'s car, put down at a speed (km/h) each time */
export async function padReport(make: (speedKmh: number) => Promise<PadCar>): Promise<PadReport> {
  const out: PadReport = { t100: null, t200: null, topKmh: 0, brakeM: NaN, latG80: null, latG160: null, straightSlipDeg: 0, brakeSlipDeg: 0 };
  const go = await make(0);
  let prev = go.step({ throttle: 0, brake: 0, steer: 0 });
  let plateau = { v: 0, t: 0 };
  for (let t = 0; t < 180; t += DT) {
    const r = go.step({ throttle: 1, brake: 0, steer: 0 });
    if (out.t100 === null && r.speedKmh >= 100) out.t100 = t;
    if (out.t200 === null && r.speedKmh >= 200) out.t200 = t;
    out.topKmh = Math.max(out.topKmh, r.speedKmh);
    out.straightSlipDeg = Math.max(out.straightSlipDeg, slipDeg(prev, r));
    prev = r;
    if (r.speedKmh > plateau.v + 0.4) plateau = { v: r.speedKmh, t };
    else if (t - plateau.t > 8) break;
  }
  go.free();
  const from = Math.min(110, 0.9 * out.topKmh);
  const stop = await make(from);
  prev = stop.step({ throttle: 0, brake: 0, steer: 0 });
  let at: Reading | null = null;
  const to = Math.min(100, from - 5);
  for (let t = 0; t < 30; t += DT) {
    const r = stop.step({ throttle: 0, brake: t > 0.3 ? 1 : 0, steer: 0 });
    if (at === null && r.speedKmh <= to) at = r;
    out.brakeSlipDeg = Math.max(out.brakeSlipDeg, slipDeg(prev, r));
    prev = r;
    if (r.speedKmh < 1) break;
  }
  if (at) out.brakeM = Math.hypot(prev.x - at.x, prev.z - at.z);
  stop.free();
  for (const kmh of [80, 160] as const) {
    if (kmh > 0.92 * out.topKmh) continue;
    const car = await make(kmh);
    out[kmh === 80 ? 'latG80' : 'latG160'] = turnG(car, kmh);
    car.free();
  }
  return out;
}

const aidsOf = (vehicle: VehicleModelId, profile: CarSimProfile, own: CarSimProfile | null) => {
  const d = profile.assistDials.semi_pro;
  return serializeDriverAidsJson(vehicle, { ...DEFAULT_PLAYER_SETTINGS, assistPreset: 'semi_pro' }, { tcLevel: d.tcLevel, tc2Level: d.tc2Level, tcSlipAngleLevel: 0, absLevel: d.absLevel }, true, true, null, own);
};

/** `vehicle` (on `own`, its own physics) on V4's flat pad */
export function v4Pad(vehicle: VehicleModelId, own: CarSimProfile | null): (kmh: number) => Promise<PadCar> {
  const profile = own ?? VEHICLE_MODELS[vehicle].simProfile!;
  return async (kmh) => {
    const car = await V4Car.create(vehicle, null, { x: 0, y: 0, z: 0, yawRad: 0, speedMs: kmh / 3.6 }, { own, aids: aidsOf(vehicle, profile, own) });
    return {
      step(p) {
        const r = car.step(BATCH, p);
        return { x: r.x, z: r.z, yaw: yawOf(r.qx, r.qy, r.qz, r.qw), speedKmh: r.speedKmh };
      },
      free: () => car.free(),
    };
  };
}

/** The same on the physics before V4 */
function tsPad(vehicle: VehicleModelId, own: CarSimProfile): (kmh: number) => Promise<PadCar> {
  const pad = createFlatTestTrack(30_000, 4000);
  return async (kmh) => {
    const sim = createVehicleSim(vehicle, pad, null, undefined, own);
    sim.assistPreset = 'semi_pro';
    sim.teleportToDistance?.(4000, kmh / 3.6);
    return {
      step(p) {
        sim.step(DT, { throttle: p.throttle, brake: p.brake, analogSteer: p.steer, steerRim: true });
        const q = sim.worldQuaternion;
        return { x: sim.worldPosition.x, z: sim.worldPosition.z, yaw: yawOf(q.x, q.y, q.z, q.w), speedKmh: sim.telemetry.speedKmh };
      },
      free: () => undefined,
    };
  };
}

export interface LapReport {
  /** The first flying lap and the one after it (s; null: not finished) */
  laps: (number | null)[];
  topKmh: number;
  /** The most body slip on it (deg) and the longest it held past 25° (s) */
  slipDeg: number;
  slideS: number;
}

/** Two flying laps on V4's driver at full skill */
export async function v4Lap(c: Circuit, vehicle: VehicleModelId, own: CarSimProfile | null): Promise<LapReport> {
  const { car: ts, start } = startOf(c, vehicle, true, own);
  const car = await V4Car.create(vehicle, c, start, { driver: { skill: 1, aggression: 0.5 }, line: ts.racingLineId ?? 'f1', own, asPlayer: true });
  const out: LapReport = { laps: [], topKmh: 0, slipDeg: 0, slideS: 0 };
  let prev: Reading | null = null;
  let lastS = NaN;
  let crossed: number | null = null;
  let slide = 0;
  for (let t = 0; t < 700 && out.laps.length < 2; t += DT) {
    const r = car.step(BATCH);
    const at: Reading = { x: r.x, z: r.z, yaw: yawOf(r.qx, r.qy, r.qz, r.qw), speedKmh: r.speedKmh };
    if (prev) {
      const slip = slipDeg(prev, at);
      out.slipDeg = Math.max(out.slipDeg, slip);
      slide = slip > 25 ? slide + DT : 0;
      out.slideS = Math.max(out.slideS, slide);
    }
    prev = at;
    out.topKmh = Math.max(out.topKmh, r.speedKmh);
    if (lastS > 0.8 * c.track.totalLengthM && r.s < 0.2 * c.track.totalLengthM) {
      const line = t - (DT * r.s) / Math.max(1, r.speedKmh / 3.6) / DT;
      if (crossed !== null) out.laps.push(line - crossed);
      crossed = line;
    }
    lastS = r.s;
  }
  car.free();
  while (out.laps.length < 2) out.laps.push(null);
  return out;
}

function tsLap(c: Circuit, vehicle: VehicleModelId, own: CarSimProfile): LapReport {
  c.activate();
  const sim = createVehicleSim(vehicle, c.track, c.root, undefined, own);
  sim.resetToStartGrid(true);
  sim.aiAutopilot = true;
  sim.aiPaceScale = 1;
  const out: LapReport = { laps: [], topKmh: 0, slipDeg: 0, slideS: 0 };
  const lap0 = sim.telemetry.lapCount;
  let seen = lap0;
  for (let t = 0; t < 900 && out.laps.length < 2; t += 1 / 60) {
    sim.step(1 / 60, {});
    out.topKmh = Math.max(out.topKmh, sim.telemetry.speedKmh);
    if (sim.telemetry.lapCount > seen) {
      seen = sim.telemetry.lapCount;
      if (seen > lap0) out.laps.push((sim.telemetry.lastLapTimeMs ?? 0) / 1000);
    }
  }
  while (out.laps.length < 2) out.laps.push(null);
  return out;
}

const f = (x: number | null | undefined, d = 2) => (x === null || x === undefined || !Number.isFinite(x) ? '-' : x.toFixed(d));

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const opt = (name: string) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : undefined);
  const base = opt('base');
  const named = new Set(['base', 'track', 'json'].flatMap((o) => (argv.includes(`--${o}`) ? [argv.indexOf(`--${o}`), argv.indexOf(`--${o}`) + 1] : [])));
  const file = argv.find((_, i) => !named.has(i));
  if (!file || !base || !isVehicleModelId(base) || !VEHICLE_MODELS[base].simProfile) {
    console.error('usage: npx tsx scripts/physics/v4-mod-car.ts --base <vehicle model> <physics.json> [--track rwanda_official] [--json out.json]');
    process.exit(1);
  }
  const made = modSimProfile(VEHICLE_MODELS[base].simProfile, JSON.parse(readFileSync(file, 'utf8')), 'mod:report/car');
  if (!made.ok) {
    console.error(made.errors.join('\n'));
    process.exit(1);
  }
  const own = made.profile;
  const c = loadCircuit(opt('track') ?? 'rwanda_official');
  const rows: { name: string; pad: PadReport; lap: LapReport | null }[] = [];
  rows.push({ name: `${base} on V4`, pad: await padReport(v4Pad(base, null)), lap: c && (await v4Lap(c, base, null)) });
  rows.push({ name: 'the mod on V4', pad: await padReport(v4Pad(base, own)), lap: c && (await v4Lap(c, base, own)) });
  rows.push({ name: 'the mod before V4', pad: await padReport(tsPad(base, own)), lap: c && tsLap(c, base, own) });
  console.log(`${'car'.padEnd(26)} 0-100  0-200   top   100-0  g@80  g@160  slip(up,stop)   laps            top   slip`);
  for (const { name, pad: p, lap: l } of rows)
    console.log(
      `${name.padEnd(26)} ${f(p.t100).padStart(5)} ${f(p.t200).padStart(6)} ${f(p.topKmh, 0).padStart(5)} ${f(p.brakeM, 1).padStart(6)} ${f(p.latG80).padStart(5)} ${f(p.latG160).padStart(6)}   ${f(p.straightSlipDeg, 1).padStart(4)} ${f(p.brakeSlipDeg, 1).padStart(4)}     ${l ? `${l.laps.map((x) => f(x, 2)).join(' ')} ${f(l.topKmh, 0)}  ${f(l.slipDeg, 1)} (${f(l.slideS, 2)} s past 25°)` : 'no circuit here'}`,
    );
  const json = opt('json');
  if (json) writeFileSync(json, JSON.stringify(rows, null, 1));
}

if (process.argv[1]?.endsWith('v4-mod-car.ts')) void main();
