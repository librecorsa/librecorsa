/**
 * A held car's hot-lap starts on V4, before it comes off hold. On every circuit, from the start the page puts it at:
 * with nobody steering for 1 s at full throttle no wheel leaves the road and kerbs, and with V4's driver it hits no
 * barrier and never has all four wheels off in 5 s. Where it fails, the start is tried again at V4's own pace at that
 * spot (its driver's speed there at the end of a flying lap): if that cures it, the start speed is the cause.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/physics/v4-held-starts.ts mx5-cup,euronascar [--tracks a,b] [--write]
 *
 * `--write` puts the curing speeds into src/lib/sim/v4-start-speeds.json, which the game's hot-lap start reads.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import speeds from '../../src/lib/sim/v4-start-speeds.json';
import { CARS } from '../../src/lib/cars/car-registry';
import { VEHICLE_MODELS } from '../../src/lib/cars/vehicle-models';
import { POSE_FLAG } from '../../src/lib/sim/transport/abi';
import type { VehicleModelId } from '../../src/types/f1';
import { type Circuit, loadCircuit, startOf, STEP_S, v4Revision, V4Car, wheelFootprint, wheelsOffRoad } from './lib/v4-headless';

const argv = process.argv.slice(2);
const IDS = (argv[0] && !argv[0].startsWith('--') ? argv[0].split(',') : []) as VehicleModelId[];
const opt = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const index = JSON.parse(readFileSync('public/tracks/index.json', 'utf8')) as { id: string; type?: string; unlisted?: boolean }[];
const TRACKS = opt('tracks')?.split(',') ?? index.filter((t) => !t.unlisted && t.type !== 'hillclimb').map((t) => t.id);
const WRITE = argv.includes('--write');
const TABLE = speeds as Record<string, Record<string, number>>;
const BATCH = 8;
const DRIVER = { skill: 1, aggression: 0.5 };

interface Start {
  speedMs: number;
  s: number;
  line: string;
  /** Most wheels off in the hands-off second */
  handsOff: number;
  wall: boolean;
  allFour: boolean;
  bad: boolean;
}

/** The page's hot-lap start of `vehicle` on `c`, checked both ways */
async function check(c: Circuit, vehicle: VehicleModelId): Promise<Start> {
  const { car: ts, start } = startOf(c, vehicle, true);
  const wheels = wheelFootprint(ts);
  const line = ts.racingLineId ?? 'f1';

  let car = await V4Car.create(vehicle, c, start);
  let handsOff = 0;
  for (let t = 0; t < 1; t += BATCH * STEP_S) {
    const p = car.step(BATCH, { throttle: 1, brake: 0, steer: 0 });
    handsOff = Math.max(handsOff, wheelsOffRoad(c, wheels, p).off);
  }
  car.free();

  car = await V4Car.create(vehicle, c, start, { driver: DRIVER, line, asPlayer: true });
  let wall = false;
  let allFour = false;
  for (let t = 0; t < 5; t += BATCH * STEP_S) {
    const p = car.step(BATCH);
    wall ||= (p.flags & POSE_FLAG.WALL_CONTACT) !== 0;
    allFour ||= wheelsOffRoad(c, wheels, p).off === wheels.length;
  }
  car.free();
  return { speedMs: start.speedMs, s: start.s, line, handsOff, wall, allFour, bad: handsOff > 0 || wall || allFour };
}

/** V4's driver's speed (m/s) at the start's spot after a lap of its own, or null where it never gets back there */
async function paceAt(c: Circuit, vehicle: VehicleModelId, at: Start): Promise<number | null> {
  const { start } = startOf(c, vehicle, true);
  // Put down slowly, so the first corner is one it can take
  const car = await V4Car.create(vehicle, c, { ...start, speedMs: start.speedMs * 0.5 }, { driver: DRIVER, line: at.line, asPlayer: true });
  const L = c.track.totalLengthM;
  let prev = at.s;
  let gone = 0;
  try {
    for (let t = 0; t < 600; t += BATCH * STEP_S) {
      const p = car.step(BATCH);
      gone += ((((p.s - prev) % L) + 1.5 * L) % L) - 0.5 * L;
      prev = p.s;
      if (gone >= L) return p.speedKmh / 3.6;
    }
    return null;
  } finally {
    car.free();
  }
}

const kmh = (ms: number) => Math.round(ms * 3.6);
const why = (s: Start) => [s.handsOff > 0 ? `${s.handsOff} wheel(s) off hands-off` : '', s.wall ? 'wall' : '', s.allFour ? 'all four off' : ''].filter(Boolean).join(', ');

async function main(): Promise<void> {
  if (!IDS.length || IDS.some((id) => !VEHICLE_MODELS[id])) throw new Error('give the car ids, comma-separated');
  console.log(`V4 physics revision ${await v4Revision()}; ${TRACKS.length} circuits`);
  for (const id of IDS) {
    const also = CARS.filter((car) => car.physics === id && car.id !== id).map((car) => car.id);
    if (also.length) console.log(`STOP: ${id}'s physics also drives ${also.join(', ')}: their starts would move with it`);
    // Measured as the drive plan alone places it
    for (const row of Object.values(TABLE)) delete row[id];
  }
  const rows: string[] = [];
  const detail: string[] = [];
  for (const vehicle of IDS) {
    let checked = 0;
    let handsOff = 0;
    let bad = 0;
    let cured = 0;
    const left: string[] = [];
    for (const track of TRACKS) {
      const c = loadCircuit(track);
      if (!c) {
        if (vehicle === IDS[0]) console.log(`SKIP  ${track}: files not here`);
        continue;
      }
      checked++;
      const first = await check(c, vehicle);
      if (first.handsOff > 0) handsOff++;
      if (!first.bad) continue;
      bad++;
      const pace = await paceAt(c, vehicle, first);
      let after: Start | null = null;
      if (pace !== null && pace < first.speedMs) {
        (TABLE[track] ??= {})[vehicle] = Math.round(pace * 10) / 10;
        after = await check(c, vehicle);
        if (after.bad) delete TABLE[track][vehicle];
      }
      if (after && !after.bad) {
        cured++;
        detail.push(`${vehicle} ${track}: ${why(first)} at ${kmh(first.speedMs)} km/h; clean at V4's ${kmh(after.speedMs)}`);
      } else {
        left.push(track);
        detail.push(`${vehicle} ${track}: ${why(first)} at ${kmh(first.speedMs)} km/h; not the speed (V4's pace there ${pace === null ? 'not reached' : `${kmh(pace)}`}${after ? `, still ${why(after)}` : ''})`);
      }
      console.log(detail[detail.length - 1]);
    }
    rows.push(`| ${vehicle} | ${checked} | ${handsOff} | ${bad} | ${cured} | ${left.length ? left.join(', ') : 'none'} |`);
  }
  console.log('\n| car | circuits | off hands-off | failed | cured by V4 pace | still failing |\n|---|---|---|---|---|---|');
  console.log(rows.join('\n'));
  if (WRITE) {
    const sorted = Object.fromEntries(Object.entries(TABLE).filter(([, row]) => Object.keys(row).length).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync('src/lib/sim/v4-start-speeds.json', `${JSON.stringify(sorted, null, 2)}\n`);
    console.log(`\nwritten: src/lib/sim/v4-start-speeds.json (${Object.keys(sorted).length} circuits)`);
  }
}

void main().then(() => process.exit(0)).catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
