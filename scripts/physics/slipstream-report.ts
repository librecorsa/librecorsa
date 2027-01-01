/**
 * Slipstream report: how much a car gains from the tow of another car straight ahead, per vehicle model, on a flat
 * straight through the game's own wiring (`TrackEnvironment.update`, as the page and the worker run it).
 *
 *   npx tsx scripts/physics/slipstream-report.ts [--cars amg-gt3,lc-lmdh] [--v0 150] [--straight 1000]
 *
 * For each car:
 *   - the drag multiplier it feels (`telemetry.aeroWakeDragMult`) at 5…100 m straight behind another car at speed,
 *     and 15 m behind at 0…3 m to the side;
 *   - the speed at the end of a flat-out straight (`--straight` m from `--v0` km/h) in clean air and held 10 / 20 /
 *     40 m behind a car going as fast (a steady tow), and behind a real car of the same model that starts 20 m ahead
 *     at the same speed (the follower closes in, as on track; the cars pass through each other here).
 */
import { createVehicleSim } from '../../src/lib/cars/vehicle-models';
import type { WakeEmitterCar } from '../../src/lib/sim/aero-wake';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { TrackEnvironment } from '../../src/lib/sim/track-environment';
import type { VehicleModelId } from '../../src/types/f1';
import { createFlatTestTrack } from '../lib/flat-track';

const ALL: VehicleModelId[] = [
  'lc26',
  'lc25',
  'f1-2007',
  'amg-gt3',
  'lc-lmdh',
  'mtr-496r',
  'liana',
  'vw-scirocco-gtx',
  'lamborghini-diablo-se30-jota',
  'koenigsegg-agera-rs',
  'nissan-r33-jgtc',
  'nissan-r32-jtcc',
  'bmw-m1-procar',
  'porsche-934-rsr',
  'chaparral-2d',
  'chaparral-2d-67',
];

const argv = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
const cars = opt('cars', ALL.join(',')).split(',') as VehicleModelId[];
const v0Ms = Number(opt('v0', '150')) / 3.6;
const straightM = Number(opt('straight', '1000'));

const DT = 1 / 60;
const START_S = 1000;
const track = createFlatTestTrack(20_000, 600);

const make = (v: VehicleModelId): SimulatorCar => {
  const car = createVehicleSim(v, track, null);
  car.assistPreset = 'pro';
  return car;
};

/**
 * The drag multiplier a car feels at a steady speed with another car `gapM` ahead and `latM` to the side: its drag
 * force over v² against the same car's in clean air (the force, not the telemetry channel), and what the telemetry says
 */
function feltDragMult(v: VehicleModelId, gapM: number, latM: number, speedMs = 70): { felt: number; reported: number } {
  const dragPerV2 = (tow: boolean) => {
    const car = make(v);
    const env = new TrackEnvironment(track);
    car.teleportToDistance(START_S, speedMs, 0);
    const lead: WakeEmitterCar = { sMeters: 0, lateralOffsetM: 0, speedMs };
    for (let i = 0; i < 30; i++) {
      lead.sMeters = car.sMeters + gapM;
      lead.lateralOffsetM = car.lateralOffsetM + latM;
      lead.speedMs = car.vxMs;
      env.update(DT, [car], tow ? [lead] : []);
      car.step(DT, { throttle: 0.6 });
    }
    return { k: car.telemetry.dragN / (car.vxMs * car.vxMs), reported: car.telemetry.aeroWakeDragMult ?? Number.NaN };
  };
  const clean = dragPerV2(false);
  const towed = dragPerV2(true);
  return { felt: towed.k / clean.k, reported: towed.reported };
}

/** Flat out from `v0Ms` for `straightM`: the speed at its end (km/h) and the drag multiplier felt on the way (mean) */
function straightRun(v: VehicleModelId, tow: { gapM: number } | { leaderGapM: number } | null): { endKmh: number; meanMult: number; endGapM: number } {
  const car = make(v);
  const env = new TrackEnvironment(track);
  car.teleportToDistance(START_S, v0Ms, 0);
  let leader: SimulatorCar | null = null;
  if (tow && 'leaderGapM' in tow) {
    leader = make(v);
    leader.teleportToDistance(START_S + tow.leaderGapM, v0Ms, 0);
  }
  const fake: WakeEmitterCar = { sMeters: 0, lateralOffsetM: 0, speedMs: 0 };
  const s0 = car.sMeters;
  let multSum = 0;
  let n = 0;
  for (let t = 0; t < 120 && car.sMeters - s0 < straightM; t += DT) {
    if (leader) env.update(DT, [leader, car]);
    else if (tow && 'gapM' in tow) {
      fake.sMeters = car.sMeters + tow.gapM;
      fake.lateralOffsetM = car.lateralOffsetM;
      fake.speedMs = car.vxMs;
      env.update(DT, [car], [fake]);
    } else env.update(DT, [car]);
    leader?.step(DT, { throttle: 1 });
    car.step(DT, { throttle: 1 });
    multSum += car.telemetry.aeroWakeDragMult ?? 1;
    n++;
  }
  return { endKmh: car.vxMs * 3.6, meanMult: multSum / Math.max(1, n), endGapM: leader ? leader.sMeters - car.sMeters : Number.NaN };
}

/**
 * Two cars of the model flat out from `v0Ms`, the follower `startGapM` behind (between centres): where it reaches the
 * leader's gearbox (8 m between centres), the distance it took and how much faster it is going there (km/h), as a
 * driver pulling out to pass feels it; or, never reaching it within `straightM`, the gap left and the speed difference
 */
function pullOut(v: VehicleModelId, startGapM: number): { atM: number; overKmh: number; gapM: number } {
  const env = new TrackEnvironment(track);
  const leader = make(v);
  const car = make(v);
  car.teleportToDistance(START_S, v0Ms, 0);
  leader.teleportToDistance(START_S + startGapM, v0Ms, 0);
  const s0 = car.sMeters;
  for (let t = 0; t < 120 && car.sMeters - s0 < straightM; t += DT) {
    env.update(DT, [leader, car]);
    leader.step(DT, { throttle: 1 });
    car.step(DT, { throttle: 1 });
    if (leader.sMeters - car.sMeters <= 8) return { atM: car.sMeters - s0, overKmh: (car.vxMs - leader.vxMs) * 3.6, gapM: leader.sMeters - car.sMeters };
  }
  return { atM: Number.NaN, overKmh: (car.vxMs - leader.vxMs) * 3.6, gapM: leader.sMeters - car.sMeters };
}

const f = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : '  -  ');
const GAPS = [5, 10, 15, 20, 30, 40, 60, 80, 100];
const LATS = [0, 1, 2, 3];

console.log(`Slipstream report: flat straight, ${f(v0Ms * 3.6, 0)} km/h start, ${straightM} m flat out\n`);
console.log(`drag multiplier felt (drag force / v² vs clean air; telemetry's in brackets), straight behind at 70 m/s, gap (m): ${GAPS.join(' / ')}`);
const cell = (m: { felt: number; reported: number }) => `${f(m.felt)} (${f(m.reported, 2)})`;
for (const v of cars) console.log(`  ${v.padEnd(17)} ${GAPS.map((g) => cell(feltDragMult(v, g, 0))).join('  ')}`);
console.log(`\ndrag multiplier felt 15 m behind, lateral offset (m): ${LATS.join(' / ')}`);
for (const v of cars) console.log(`  ${v.padEnd(17)} ${LATS.map((l) => cell(feltDragMult(v, 15, l))).join('  ')}`);

console.log(`\nspeed at the end of the straight (km/h): clean | steady tow 10 m / 20 m / 40 m (gain) | real leader 20 m ahead (gain, mean mult, gap at the end)`);
for (const v of cars) {
  const clean = straightRun(v, null);
  const tows = [10, 20, 40].map((g) => straightRun(v, { gapM: g }));
  const real = straightRun(v, { leaderGapM: 20 });
  console.log(
    `  ${v.padEnd(17)} ${f(clean.endKmh, 1)} | ${tows.map((r) => `${f(r.endKmh, 1)} (+${f(r.endKmh - clean.endKmh, 1)})`).join(' ')} | ` +
      `${f(real.endKmh, 1)} (+${f(real.endKmh - clean.endKmh, 1)}, ×${f(real.meanMult)}, ${f(real.endGapM, 1)} m)`
  );
}

console.log(`\npull-out: a follower 40 m behind (centres), both flat out: where it reaches the leader's gearbox (8 m) and how much faster it is there`);
for (const v of cars) {
  const p = pullOut(v, 40);
  console.log(
    `  ${v.padEnd(17)} ${Number.isFinite(p.atM) ? `at ${f(p.atM, 0)} m, +${f(p.overKmh, 1)} km/h` : `not within ${straightM} m: ${f(p.gapM, 1)} m left, +${f(p.overKmh, 1)} km/h`}`
  );
}
