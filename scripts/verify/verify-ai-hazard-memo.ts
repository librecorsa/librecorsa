/**
 * The AI field's planning pass works each car's hazard state out once (`AiOpponentField.isHazard`, `hazardMemoPass`)
 * instead of every time another car asks: the same race to the last bit as a field that asks afresh every time, with a
 * car wrecked mid-race so the hazard path runs, and far fewer hazard workings.
 *
 *   npx tsx scripts/verify/verify-ai-hazard-memo.ts [trackId] [car]
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { AiOpponentField, aiDriversFor } from '../../src/lib/sim/ai-opponents';
import { SIM_TICK_S } from '../../src/lib/sim/runtime/sim-protocol';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { TrackEnvironment } from '../../src/lib/sim/track-environment';
import { DEFAULT_SESSION_CONDITIONS } from '../../src/lib/sim/weather';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import type { VehicleModelId } from '../../src/types/f1';
import { loadCircuitOrProcedural } from '../lib/flat-track';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

const requestedTrackId = process.argv[2] ?? 'rwanda_official_short';
const vehicle = (process.argv[3] ?? 'amg-gt3') as VehicleModelId;
const { id: trackId, track, root } = loadCircuitOrProcedural(requestedTrackId, 1200);

const OPPONENTS = 9;
const RACE_S = 75;
/** The race time a car is wrecked at, mid-pack */
const WRECK_AT_S = 30;

interface FieldInternals {
  cars: { ai: unknown; retired: boolean; distM: number; damage: { terminal: boolean; registerImpact: (h: object) => unknown } }[];
  raceTimeS: number;
}
const proto = AiOpponentField.prototype as unknown as Record<string, (this: unknown, ...a: unknown[]) => unknown>;
const memoIsHazard = proto.isHazard;
const hazardNow = proto.hazardNow;
let workings = 0;
let hazards = 0;
proto.hazardNow = function (this: unknown, ...a: unknown[]) {
  workings++;
  const h = hazardNow.apply(this, a) as boolean;
  if (h) hazards++;
  return h;
};

/** One seeded race; `fresh`: every isHazard asks afresh (the field before the memo) */
function race(fresh: boolean): { digest: string; workings: number; hazards: number; wrecked: boolean } {
  proto.isHazard = fresh ? function (this: unknown, car: unknown) { return proto.hazardNow.call(this, car); } : memoIsHazard;
  workings = hazards = 0;
  const player = vehicleModelSpec(vehicle).createSim(track, root) as SimulatorCar;
  player.aiAutopilot = false;
  player.assistPreset = 'semi_pro';
  player.autoGearbox = true;
  player.tireCompound = 'medium';
  player.resetToStartGrid(false);
  const env = new TrackEnvironment(track, DEFAULT_SESSION_CONDITIONS);
  const field = new AiOpponentField(track, player, aiDriversFor(OPPONENTS), env, { skill: 80, seed: 31, damage: 'full' });
  const f = field as unknown as Record<string, unknown>;
  f.raceLaps = 10;
  f.gridOrder = 'qualifying';
  f.playerGrid = 'middle';
  f.aggressionAdd = 0.1;
  field.startRace(true);
  player.aiAutopilot = true;
  const inside = field as unknown as FieldInternals;
  const hash = createHash('sha256');
  const buf = new Float64Array(8);
  let wrecked = false;
  const blocks = Math.round(RACE_S / (2 * SIM_TICK_S));
  for (let b = 0; b < blocks; b++) {
    env.update(2 * SIM_TICK_S, field.sims());
    for (let t = 0; t < 2; t++) if (!field.playerFrozen) player.step(SIM_TICK_S, {});
    field.update(2 * SIM_TICK_S);
    if (!wrecked && field.phase === 'racing' && inside.raceTimeS >= WRECK_AT_S) {
      // The AI car in the middle of the order hits the wall hard: retired where it stops, a hazard to the cars behind
      const order = inside.cars.filter((c) => c.ai && !c.retired).sort((a, b) => b.distM - a.distM);
      const car = order[Math.floor(order.length / 2)];
      for (let k = 0; k < 4 && !car.damage.terminal; k++) car.damage.registerImpact({ localX: 0, localZ: 2, speedMs: 90, source: 'wall' });
      car.damage.terminal = true;
      wrecked = true;
    }
    if ((b & 3) === 0) {
      for (const s of field.sims()) {
        const p = s.worldPosition;
        buf[0] = s.sMeters;
        buf[1] = s.lateralOffsetM;
        buf[2] = s.vxMs;
        buf[3] = p.x;
        buf[4] = p.z;
        buf[5] = s.aiSpeedCapMs ?? -1;
        buf[6] = s.aiLineBiasM ?? -1;
        buf[7] = s.telemetry.throttle - s.telemetry.brake;
        hash.update(new Uint8Array(buf.buffer));
      }
    }
  }
  hash.update(JSON.stringify(field.report()));
  return { digest: hash.digest('hex').slice(0, 16), workings, hazards, wrecked: wrecked && inside.cars.some((c) => c.retired) };
}

const memo = race(false);
const fresh = race(true);
check('a car is wrecked mid-race and retires', memo.wrecked && fresh.wrecked);
check('the field sees hazards (the hazard path runs)', memo.hazards > 0, `${memo.hazards} hazard answers worked out`);
check('the same race with the hazard state worked out once a pass', memo.digest === fresh.digest, `${memo.digest} / ${fresh.digest}`);
check(
  'far fewer hazard workings with it',
  memo.workings * 3 < fresh.workings,
  `${memo.workings} against ${fresh.workings} (${((100 * memo.workings) / Math.max(1, fresh.workings)).toFixed(0)} %)`
);

console.log(failures.length ? `\n${failures.length} FAILED` : '\nALL PASS');
process.exit(failures.length ? 1 : 0);
