/**
 * The race rule Fuel use (race-fuel.ts, issue #441): off, an AI race is the race it was to the last bit and nothing
 * touches a car's fuel; on, every car leaves its grid with the fuel its own lap needs for the distance and a lap in
 * reserve, burns it and gets lighter, and no AI car runs dry. Each car's measured lap (the Tier 3 rail's, trimmed) is
 * held against its full-physics lap on a circuit the trims were not measured on; the player's load moves with their
 * garage's starting fuel, a load cut under the need can run dry, and leaving the race puts the garage's load back.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-fuel-use.ts [trackId] [--cars all|amg-gt3,...]
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createVehicleSim, vehicleModelSpec, VEHICLE_MODELS } from '../../src/lib/cars/vehicle-models';
import { AiOpponentField, aiDriversFor, raceFuelPlanGrip } from '../../src/lib/sim/ai-opponents';
import { aiTrackFor } from '../../src/lib/sim/ai/ai-track';
import { driveLineOf, makeDrivePlan, type AiDrivePlan } from '../../src/lib/sim/ai/drive-plan';
import { carLimitsFor } from '../../src/lib/sim/ai/ggv';
import { DEFAULT_CHASSIS_SETUP, FUEL_LOAD } from '../../src/lib/sim/car-setup';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import {
  leadInLaps,
  RACE_FUEL_MEASURE_MARGIN,
  RACE_FUEL_PACE,
  RACE_FUEL_RESERVE_LAPS,
  raceFuelLaps,
  raceFuelNeedKg,
  raceStartFuel,
  railFuelThrottle,
} from '../../src/lib/sim/race-fuel';
import { DEFAULT_RACE_SETUP, parseRaceSetup } from '../../src/lib/sim/race-setup';
import { SIM_TICK_S } from '../../src/lib/sim/runtime/sim-protocol';
import { weeklyRaceTerms } from '../../src/lib/sim/session-race-setup';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { aiLineOffsetM } from '../../src/lib/sim/speed-profile';
import { TrackEnvironment } from '../../src/lib/sim/track-environment';
import { DEFAULT_SESSION_CONDITIONS } from '../../src/lib/sim/weather';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import type { VehicleModelId } from '../../src/types/f1';
import { loadGlbGeometry } from '../lib/glb-geometry';
import { missingCircuitFile } from '../lib/hosted-files';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};

const args = process.argv.slice(2);
const carsAt = args.indexOf('--cars');
const carsArg = carsAt >= 0 ? args[carsAt + 1] : 'all';
const positional = args.filter((a, i) => !a.startsWith('--') && (carsAt < 0 || i !== carsAt + 1));
// Not one of the circuits the rail trims were measured on (race-fuel.ts `RAIL_FUEL_TRIM`)
const trackId = positional[0] ?? 'rwanda_official_short';
const missing = missingCircuitFile(trackId);
if (missing) {
  console.log(`SKIP  ${trackId}: ${missing} isn't here (a hosted circuit not downloaded, or sealed with no content key)`);
  process.exit(0);
}
setActiveTrack(trackId, JSON.parse(readFileSync(`public/tracks/${trackId}/track_data.json`, 'utf8')) as RawTrackJson);
const track = getActiveTrackData(1200);
const root = loadGlbGeometry(`public${track.meshUrl}`);
const L = track.totalLengthM;
const at = aiTrackFor(track);

/** The plan the field measures a car's lap on (ai-opponents.ts `raceFuelLapOf`) */
function measurePlan(car: SimulatorCar): AiDrivePlan {
  const lineId = car.racingLineId ?? 'f1';
  const offsets = new Float64Array(at.n);
  for (let i = 0; i < at.n; i++) offsets[i] = aiLineOffsetM(track.getSampleAtDistance(i * at.ds), lineId);
  return makeDrivePlan(at, driveLineOf(at, offsets), carLimitsFor(car.vehicleId, raceFuelPlanGrip(car.vehicleId, lineId)));
}

// ---- 1. The rule's arithmetic
{
  check('a race over laps needs its laps', raceFuelLaps(12, undefined, 90) === 12);
  check('a timed race needs the laps run in its time and the one under way at the flag', raceFuelLaps(5, 20, 90) === 14, `${raceFuelLaps(5, 20, 90)} laps`);
  check(
    'the need is the laps, the run to the line and the reserve, with the margin',
    Math.abs(raceFuelNeedKg({ kgPerLap: 2 }, 10, 0.25) - 2 * RACE_FUEL_MEASURE_MARGIN * (10 + 0.25 + RACE_FUEL_RESERVE_LAPS)) < 1e-9
  );
  check('a grid spot behind the line runs the rest of the lap to it', Math.abs(leadInLaps(L - 100, L) - 100 / L) < 1e-9 && leadInLaps(50, L) === 0);
  const tank = { minKg: 5, maxKg: 100 };
  const ai = raceStartFuel({ needKg: 40, ownOffset: false }, -30, tank);
  check("an AI car takes the need exactly, whatever the player's garage says, and is spared", ai.kg === 40 && ai.spared);
  const more = raceStartFuel({ needKg: 40, ownOffset: true }, 12, tank);
  check('more starting fuel in the garage adds to the need, and the car is spared', more.kg === 52 && more.spared);
  const less = raceStartFuel({ needKg: 40, ownOffset: true }, -15, tank);
  check('less starting fuel in the garage takes the load under the need: not spared', less.kg === 25 && !less.spared);
  check('a load stays within the tank', raceStartFuel({ needKg: 99, ownOffset: true }, 20, tank).kg === 100);
  check(
    "the rail burns on the throttle the full-physics driver holds",
    railFuelThrottle(true, false, 0.2) === 1 && railFuelThrottle(false, true, 0.9) === 0 && railFuelThrottle(false, false, 0.4) === 0.4
  );
}

// ---- 2. The setting: off by default, remembered, never in a weekly race or a career round
{
  check('Fuel use is off by default', DEFAULT_RACE_SETUP.fuelUse === false);
  check('a saved race setup keeps it', parseRaceSetup({ ...DEFAULT_RACE_SETUP, fuelUse: true }).fuelUse === true);
  check('an older saved setup without it reads off', parseRaceSetup({ ...DEFAULT_RACE_SETUP, fuelUse: undefined }).fuelUse === false);
  check("a weekly race's terms keep it off", weeklyRaceTerms({ laps: 10, vehicle: 'amg-gt3' }).fuelUse === false);
}

// ---- 3. Every car's measured lap covers its full-physics lap (a circuit the trims were not measured on)
/**
 * How far a full-physics lap may run over the measured lap × margin. The same car's lap comes out a little apart on
 * another machine (the Vanwall 680: 98 % here on arm64, just over 100 % on the x64 CI runner), and the race's reserve
 * lap covers that much over a race
 */
const MACHINE_DRIFT = 1.02;
{
  const ids = (carsArg === 'all' ? Object.keys(VEHICLE_MODELS) : carsArg.split(',')) as VehicleModelId[];
  const short: string[] = [];
  const off: string[] = [];
  let measured = 0;
  let worst = { id: '', ratio: 0 };
  for (const id of ids) {
    const host = createVehicleSim(id, track, root);
    if (!(host instanceof F12026CarSim)) continue;
    const plan = measurePlan(host);
    const lap = host.raceFuelLap(plan);
    if (!lap) {
      // A car whose tank does not hold two laps here (a kart on a Grand Prix circuit): its race runs on fixed loads
      off.push(`${id} (no lap on a tank)`);
      continue;
    }
    // The car's own physics over a flying lap at the measured pace
    const car = host.createAiPeerCar();
    car.aiAutopilot = true;
    car.aiPaceScale = RACE_FUEL_PACE;
    car.aiPlan = plan;
    car.resetToStartGrid(true, 0, undefined, false, true);
    car.setRaceFuel({ needKg: 1e3, ownOffset: false });
    const lap0 = car.telemetry.lapCount;
    let fuel0 = -1;
    let phys: { kg: number; lapS: number } | null = null;
    for (let t = 0; t < 900 && !phys; t += 1 / 120) {
      car.step(1 / 120, {});
      const laps = car.telemetry.lapCount - lap0;
      if (laps === 1 && fuel0 < 0) fuel0 = car.vehicle.fuelMassKg;
      if (laps >= 2) phys = { kg: fuel0 - car.vehicle.fuelMassKg, lapS: (car.telemetry.lastLapTimeMs ?? 0) / 1000 };
    }
    if (!phys || phys.lapS > lap.lapS * 1.2) {
      off.push(`${id} (went off on its own physics)`);
      continue;
    }
    measured++;
    const ratio = phys.kg / (lap.kgPerLap * RACE_FUEL_MEASURE_MARGIN);
    if (ratio > worst.ratio) worst = { id, ratio };
    if (ratio > MACHINE_DRIFT) short.push(`${id} ${phys.kg.toFixed(3)} > ${(lap.kgPerLap * RACE_FUEL_MEASURE_MARGIN).toFixed(3)} kg`);
  }
  check(
    "every car's fuel per lap (measured lap × margin) covers its full-physics lap at race pace, within the machines' drift",
    measured > 0 && short.length === 0,
    `${measured} cars, the closest ${worst.id} at ${(100 * worst.ratio).toFixed(1)} %${short.length ? `; short: ${short.join(', ')}` : ''}`
  );
  check('most cars measured here (the rest run on fixed loads or went off)', measured >= ids.length - 4, off.length ? `left out: ${off.join(', ')}` : '');
}

// ---- 4. A race
interface FieldCarView {
  sim: SimulatorCar;
  isPlayer: boolean;
  ai: unknown;
  retired: boolean;
  lodTier: 1 | 2 | 3;
  finishTimeS: number | null;
}
interface FieldView {
  cars: FieldCarView[];
  raceTimeS: number;
  raceLaps: number;
  raceMinutes: number | undefined;
  gridOrder: string;
  playerGrid: string;
}

function makeField(vehicle: VehicleModelId, opts: { fuel: boolean; laps: number; minutes?: number; opponents?: number; fuelDeltaKg?: number }) {
  const player = vehicleModelSpec(vehicle).createSim(track, root) as SimulatorCar;
  player.aiAutopilot = false;
  player.assistPreset = 'semi_pro';
  player.autoGearbox = true;
  player.tireCompound = 'medium';
  if (opts.fuelDeltaKg !== undefined) player.applyChassisSetup?.({ ...DEFAULT_CHASSIS_SETUP, fuelDeltaKg: opts.fuelDeltaKg });
  player.resetToStartGrid(false);
  const env = new TrackEnvironment(track, DEFAULT_SESSION_CONDITIONS);
  const field = new AiOpponentField(track, player, aiDriversFor(opts.opponents ?? 9), env, { skill: 80, seed: 41, damage: 'off' });
  const f = field as unknown as FieldView;
  f.raceLaps = opts.laps;
  f.raceMinutes = opts.minutes;
  f.gridOrder = 'qualifying';
  f.playerGrid = 'middle';
  field.fuelUse = opts.fuel;
  field.startRace(true);
  player.aiAutopilot = true;
  return { player, env, field, view: f };
}

/** Steps the race as the sim runtime does, `each` after every block, to `untilS` or every car's flag */
function run(r: ReturnType<typeof makeField>, untilS: number, each?: (b: number) => void): void {
  const blocks = Math.round(untilS / (2 * SIM_TICK_S));
  for (let b = 0; b < blocks; b++) {
    r.env.update(2 * SIM_TICK_S, r.field.sims());
    for (let t = 0; t < 2; t++) if (!r.field.playerFrozen) r.player.step(SIM_TICK_S, {});
    r.field.update(2 * SIM_TICK_S);
    each?.(b);
    if (r.view.cars.every((c) => c.finishTimeS !== null || c.retired)) break;
  }
}

const fuelOf = (s: SimulatorCar) => (s as unknown as F12026CarSim).vehicle.fuelMassKg;
const massOf = (s: SimulatorCar) => (s as unknown as F12026CarSim).vehicle.totalMassKg;

// 4a. Off: the race to the last bit as one where nothing can touch the cars' fuel, and no car's fuel moves
{
  const proto = F12026CarSim.prototype as unknown as Record<string, unknown>;
  const digest = (poisoned: boolean): { digest: string; fuelMoved: boolean } => {
    const keep = { set: proto.setRaceFuel, lap: proto.raceFuelLap };
    if (poisoned) {
      proto.setRaceFuel = function (this: unknown, load: unknown) {
        if (load !== null) throw new Error('race fuel set with the rule off');
      };
      proto.raceFuelLap = () => {
        throw new Error('race fuel measured with the rule off');
      };
    }
    try {
      const r = makeField('amg-gt3', { fuel: false, laps: 10 });
      const fuel0 = r.field.sims().map(fuelOf);
      const hash = createHash('sha256');
      const buf = new Float64Array(6);
      run(r, 90, (b) => {
        if (b & 3) return;
        for (const s of r.field.sims()) {
          const p = s.worldPosition;
          buf[0] = s.sMeters;
          buf[1] = s.lateralOffsetM;
          buf[2] = s.vxMs;
          buf[3] = p.x;
          buf[4] = p.z;
          buf[5] = s.telemetry.throttle - s.telemetry.brake;
          hash.update(new Uint8Array(buf.buffer));
        }
      });
      hash.update(JSON.stringify(r.field.report()));
      return { digest: hash.digest('hex').slice(0, 16), fuelMoved: r.field.sims().some((s, i) => fuelOf(s) !== fuel0[i]) };
    } finally {
      proto.setRaceFuel = keep.set;
      proto.raceFuelLap = keep.lap;
    }
  };
  const plain = digest(false);
  let poisoned: { digest: string; fuelMoved: boolean } | null = null;
  let threw = '';
  try {
    poisoned = digest(true);
  } catch (e) {
    threw = (e as Error).message;
  }
  check('off: the field never measures or sets a race fuel', poisoned !== null, threw);
  check('off: the same race to the last bit', poisoned !== null && plain.digest === poisoned.digest, `${plain.digest} / ${poisoned?.digest ?? '-'}`);
  check("off: no car's fuel moves (the fixed loads)", !plain.fuelMoved);
}

// 4b. On: a GT race (a refuelling class, which still starts with the whole distance) and an F1 one
for (const vehicle of ['amg-gt3', 'lc26'] as VehicleModelId[]) {
  const LAPS = 4;
  const r = makeField(vehicle, { fuel: true, laps: LAPS });
  const host = r.player as unknown as F12026CarSim;
  const lap = host.raceFuelLap(measurePlan(host));
  if (!lap) {
    check(`${vehicle}: its lap measured`, false);
    continue;
  }
  const cars = r.view.cars;
  const start = cars.map((c) => fuelOf(c.sim));
  const mass0 = cars.map((c) => massOf(c.sim));
  const needs = cars.map((c) => raceFuelNeedKg(lap, LAPS, leadInLaps(c.sim.sMeters, L)));
  check(
    `${vehicle}: every car leaves its grid with the need for ${LAPS} laps, the run to the line and ${RACE_FUEL_RESERVE_LAPS} in reserve`,
    cars.every((c, i) => Math.abs(start[i] - needs[i]) < 1e-6 && needs[i] >= lap.kgPerLap * (LAPS + RACE_FUEL_RESERVE_LAPS)),
    `${Math.min(...start).toFixed(2)}-${Math.max(...start).toFixed(2)} kg, ${lap.kgPerLap.toFixed(3)} kg a lap measured`
  );
  // Each car's fuel at its flag (a car that has taken it laps on while the rest finish)
  const atFlag: (number | null)[] = cars.map(() => null);
  const tierS = cars.map(() => 0);
  run(r, LAPS * lap.lapS * 1.6 + 60, () => {
    cars.forEach((c, i) => {
      if (atFlag[i] === null && c.finishTimeS !== null) atFlag[i] = fuelOf(c.sim);
      if (c.lodTier === 3) tierS[i] += 2 * SIM_TICK_S;
    });
  });
  const finished = cars.filter((c) => c.finishTimeS !== null && !c.retired);
  check(`${vehicle}: the race is run to the flag`, finished.length >= cars.length - 1, `${finished.length} of ${cars.length} cars took the flag`);
  check(
    `${vehicle}: cars far from the player ran on the Tier 3 rail (its burn covered too)`,
    // (long enough for its burn to count, not a whole lap: since the AI's pace fixes of #530 the LC26 field stays
    // nearer the player and its longest spell on the rail is about a minute)
    tierS.some((s) => s > 20),
    `${tierS.filter((s) => s > 0).length} cars, up to ${Math.max(...tierS).toFixed(0)} s`
  );
  const burnt = cars.map((c, i) => start[i] - fuelOf(c.sim));
  check(
    `${vehicle}: every car burns fuel`,
    burnt.every((b) => b > LAPS * 0.5 * lap.kgPerLap),
    `${Math.min(...burnt).toFixed(2)}-${Math.max(...burnt).toFixed(2)} kg`
  );
  check(
    `${vehicle}: and gets lighter by what it burns`,
    cars.every((c, i) => Math.abs(mass0[i] - massOf(c.sim) - burnt[i]) < 1e-6),
    `${(mass0[0] - massOf(cars[0].sim)).toFixed(2)} kg lighter, the first car`
  );
  const reserveLaps = cars.map((c, i) => (atFlag[i] ?? 0) / lap.kgPerLap);
  check(
    `${vehicle}: no car runs dry, every one takes the flag with most of its reserve lap`,
    reserveLaps.every((x) => x > 0.75 * RACE_FUEL_RESERVE_LAPS),
    `least left ${Math.min(...reserveLaps).toFixed(2)} laps of fuel (the player's ${reserveLaps[cars.findIndex((c) => c.isPlayer)].toFixed(2)})`
  );
  // Leaving the race (the runtime's endRace, the session's setRace): the garage's load back, none burnt
  host.setRaceFuel(null);
  const garage = fuelOf(host);
  host.resetToStartGrid(false);
  host.aiAutopilot = true;
  host.aiPlan = measurePlan(host);
  for (let t = 0; t < 30; t += SIM_TICK_S) host.step(SIM_TICK_S, {});
  check(
    `${vehicle}: after the race the garage's load is back and practice burns none`,
    garage === FUEL_LOAD[host.vehicleId as VehicleModelId].defaultKg && fuelOf(host) === garage,
    `${garage} kg`
  );
}

// 4c. The player's garage: less starting fuel than the need can run dry, the AI's loads stay the need
{
  const probe = vehicleModelSpec('amg-gt3').createSim(track, root) as F12026CarSim;
  const m = probe.raceFuelLap(measurePlan(probe));
  const cut = m ? -Math.round(raceFuelNeedKg(m, 3) * 0.75) : -20;
  const r = makeField('amg-gt3', { fuel: true, laps: 3, opponents: 3, fuelDeltaKg: cut });
  const me = r.view.cars.find((c) => c.isPlayer)!;
  const ai = r.view.cars.filter((c) => !c.isPlayer);
  const start = fuelOf(me.sim);
  const aiStart = ai.map((c) => fuelOf(c.sim));
  check(
    "the player's lowered starting fuel comes off their load, not the AI's",
    m !== null && start < raceFuelNeedKg(m, 3, leadInLaps(me.sim.sMeters, L)) - 1 && aiStart.every((f) => f > start + 5),
    `${start.toFixed(2)} kg against the AI's ${Math.min(...aiStart).toFixed(2)} kg`
  );
  let dryAtS = -1;
  let throttleDry = 0;
  let powerDryW = 0;
  const aiAtFlag: (number | null)[] = ai.map(() => null);
  run(r, 600, () => {
    if (dryAtS < 0 && fuelOf(me.sim) <= 0) dryAtS = r.view.raceTimeS;
    if (dryAtS >= 0 && r.view.raceTimeS > dryAtS + 0.5 && r.view.raceTimeS < dryAtS + 20) {
      // The driver keeps asking for power; the engine gives none
      throttleDry = Math.max(throttleDry, me.sim.telemetry.throttle);
      powerDryW = Math.max(powerDryW, (me.sim as unknown as F12026CarSim).vehicle.iceMechanicalPowerW);
    }
    ai.forEach((c, i) => {
      if (aiAtFlag[i] === null && c.finishTimeS !== null) aiAtFlag[i] = fuelOf(c.sim);
    });
  });
  check("so the player's car runs dry before the flag", dryAtS > 0, dryAtS > 0 ? `empty at ${dryAtS.toFixed(0)} s` : `${fuelOf(me.sim).toFixed(2)} kg left`);
  check(
    'and its engine gives no power on the empty tank',
    dryAtS > 0 && throttleDry > 0.5 && powerDryW < 1000,
    `throttle up to ${(100 * throttleDry).toFixed(0)} %, engine ${(powerDryW / 1000).toFixed(1)} kW`
  );
  check(
    "while the AI's loads see them to the flag",
    aiAtFlag.every((f) => f !== null && f > 0),
    aiAtFlag.map((f) => (f === null ? '-' : f.toFixed(2))).join(' ')
  );
}

// 4d. A race longer than a tank holds: every car on its garage's fixed load, as with the rule off
{
  const r = makeField('amg-gt3', { fuel: true, laps: 200, opponents: 3 });
  const f0 = r.field.sims().map(fuelOf);
  run(r, 30);
  check(
    'a race longer than a full tank keeps the fixed loads (no fuel goes in during a race)',
    r.field.sims().every((s, i) => f0[i] === FUEL_LOAD[s.vehicleId as VehicleModelId].defaultKg && fuelOf(s) === f0[i])
  );
}

// 4e. A timed race: the laps its time holds at the measured pace, and the one under way at the flag
{
  const r = makeField('amg-gt3', { fuel: true, laps: 5, minutes: 10, opponents: 3 });
  const host = r.player as unknown as F12026CarSim;
  const lap = host.raceFuelLap(measurePlan(host));
  const ai = r.view.cars.find((c) => !c.isPlayer)!;
  const laps = lap ? raceFuelLaps(5, 10, lap.lapS) : 0;
  check(
    'a timed race fuels the laps its time holds at race pace and one more',
    lap !== null &&
      Math.abs(fuelOf(ai.sim) - raceFuelNeedKg(lap, laps, leadInLaps(ai.sim.sMeters, L))) < 1e-6 &&
      laps === Math.floor(600 / lap.lapS) + 1,
    lap ? `${laps} laps of ${lap.lapS.toFixed(1)} s, ${fuelOf(ai.sim).toFixed(2)} kg` : ''
  );
}

console.log(failures.length ? `\n${failures.length} FAILED` : '\nALL PASS');
process.exit(failures.length ? 1 : 0);
