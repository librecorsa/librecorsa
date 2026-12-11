/**
 * No passing under the Virtual Safety Car in an AI race (#443): a player who keeps a positive delta never loses a place
 * to an AI car, and the AI cars hold their order among themselves (`RacecraftParams.vscHold`).
 *
 *   npx tsx scripts/verify/verify-vsc-no-passing.ts [trackId] [car]
 *
 * A seeded GT3 race at RISE short (12 cars, the player's car on its autopilot), twice: the player leading (the
 * reporter's race) and mid-pack. A car near the back is wrecked: it stops on the road, the VSC is deployed, and the race
 * runs on until its green flag. Under the VSC the player's car runs down the middle of the road, off the AI cars' line,
 * at its VSC reference pace (leading) or a tenth under it (mid-pack): the pace its delta is judged by (`updateVsc`), so
 * the delta stays positive, and mid-pack the cars behind come up on it. Every change of order between two cars running
 * at the deployment is counted; passing the wrecked car, a car in the pits, a spun or crawling car (a hazard) is
 * allowed. The same races with the rule off show the AI cars going by. A race that stays green is the same to the last
 * bit with the rule on or off, the yellow's hold and the pass on a car slowed with an obvious problem with it
 * (`yellowHold`, `problemPass`; verify-race-rules-flags has their own races).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { AiOpponentField, aiDriversFor, type RacecraftParams } from '../../src/lib/sim/ai-opponents';
import { SIM_TICK_S } from '../../src/lib/sim/runtime/sim-protocol';
import { aiLineOffsetM } from '../../src/lib/sim/speed-profile';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { TrackEnvironment } from '../../src/lib/sim/track-environment';
import { VSC_INITIAL_DELTA_S, vscReferenceSpeedMs } from '../../src/lib/sim/vsc';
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
const f1 = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : String(v));

const trackId = process.argv[2] ?? 'rwanda_official_short';
const vehicle = (process.argv[3] ?? 'amg-gt3') as VehicleModelId;
const missing = missingCircuitFile(trackId);
if (missing) {
  console.log(`SKIP  ${trackId}: ${missing} isn't here (a hosted circuit not downloaded, or sealed with no content key)`);
  process.exit(0);
}
setActiveTrack(trackId, JSON.parse(readFileSync(`public/tracks/${trackId}/track_data.json`, 'utf8')) as RawTrackJson);
const track = getActiveTrackData(1200);
const root = loadGlbGeometry(`public${track.meshUrl}`);

const OPPONENTS = 11;
const SEED = 43;
/** The race time the car near the back is wrecked at, the VSC with it */
const WRECK_AT_S = 32;
/** A race that stays green runs this long (s) */
const GREEN_RACE_S = 60;
/** A car this far up the road of another (m, race distance) has passed it: alongside is not a pass */
const PASSED_BY_M = 2.5;
/** Time the cars are given to slow from racing speed to the VSC's (s) before their pace is judged */
const VSC_SLOW_DOWN_S = 6;

interface Car {
  code: string;
  isPlayer: boolean;
  sim: SimulatorCar;
  ai: SimulatorCar | null;
  retired: boolean;
  finishTimeS: number | null;
  distM: number;
  damage: { terminal: boolean; registerImpact: (h: object) => unknown };
}
interface Inside {
  cars: Car[];
  raceTimeS: number;
  vsc: { active: boolean; deploy(t: number): unknown };
  ownSpeedMs(car: Car, hazard?: boolean): number;
  hazardNow(car: Car): boolean;
  offRoad(car: Car): boolean;
}

interface Pass {
  by: string;
  of: string;
  t: number;
  /** Allowed: the car passed was a hazard, retired, in the pits or finished */
  allowed: boolean;
}
interface Run {
  vscS: number;
  passes: Pass[];
  minDeltaS: number;
  /** The car behind the player at the deployment: its gap to the player then and the least gap under the VSC (m) */
  behindCode: string;
  behindGapM: number;
  behindMinGapM: number;
  /** Cars that closed on the car ahead of them by 10 m or more under the VSC */
  closedUp: number;
  /** AI cars on the road from VSC_SLOW_DOWN_S after the deployment: the most over their own VSC reference (share) and the
   * time share they ran over it by more than 3 % */
  aiOverRef: number;
  aiOverRefShare: number;
  digest: string;
}

type Grid = 'front' | 'middle';

/**
 * One seeded race, the player's car on `grid`. `share`: its pace under the VSC, a share of its VSC reference (null:
 * nobody is wrecked, no VSC, the race stays green for GREEN_RACE_S); `hold`: `RacecraftParams.vscHold`, and with it
 * `yellowHold` and `problemPass` (0: the rules before any of them)
 */
function race(grid: Grid, share: number | null, hold: number): Run {
  const player = vehicleModelSpec(vehicle).createSim(track, root) as SimulatorCar;
  player.aiAutopilot = false;
  player.assistPreset = 'semi_pro';
  player.autoGearbox = true;
  player.tireCompound = 'medium';
  player.resetToStartGrid(false);
  const env = new TrackEnvironment(track, DEFAULT_SESSION_CONDITIONS);
  const racecraft = { vscHold: hold, yellowHold: hold, problemPass: hold } as Partial<RacecraftParams>;
  const field = new AiOpponentField(track, player, aiDriversFor(OPPONENTS), env, { skill: 80, seed: SEED, damage: 'full', racecraft });
  const f = field as unknown as Record<string, unknown>;
  f.raceLaps = 10;
  f.gridOrder = 'qualifying';
  f.playerGrid = grid;
  field.startRace(true);
  player.aiAutopilot = true;
  const inside = field as unknown as Inside;
  const me = inside.cars.find((c) => c.isPlayer) as Car;
  const hash = createHash('sha256');
  const buf = new Float64Array(8);
  const dt = 2 * SIM_TICK_S;

  let wrecked: Car | null = null;
  let playerBiasM = 0;
  let vscS = 0;
  let seenVsc = false;
  let deltaS = VSC_INITIAL_DELTA_S;
  let minDeltaS = Infinity;
  /** The order at the deployment (leader first), the pairs already counted, the cars that have been in the pits since */
  let order: Car[] = [];
  const counted = new Set<string>();
  const pitted = new Set<Car>();
  const passes: Pass[] = [];
  const gapAtDeploy = new Map<Car, number>();
  const minGap = new Map<Car, number>();
  let behind: Car | null = null;
  let aiOverRef = 0;
  let overS = 0;
  let judgedS = 0;
  let deployedAtS = 0;
  const inPits = (c: Car) => inside.offRoad(c) || !!c.sim.telemetry.pitLane;

  for (let b = 0; b < 200000; b++) {
    env.update(dt, field.sims());
    for (let t = 0; t < 2; t++) if (!field.playerFrozen) player.step(SIM_TICK_S, {});
    field.update(dt);
    const racing = field.phase === 'racing';
    if (share === null) {
      if (racing && inside.raceTimeS >= GREEN_RACE_S) break;
    } else if (!wrecked && racing && inside.raceTimeS >= WRECK_AT_S) {
      // The car third from the back hits the wall hard: retired where it stops, the VSC deployed for it
      const byDist = inside.cars.filter((c) => c.ai && !c.retired).sort((a, c) => c.distM - a.distM);
      wrecked = byDist[byDist.length - 3];
      for (let k = 0; k < 4 && !wrecked.damage.terminal; k++) wrecked.damage.registerImpact({ localX: 0, localZ: 2, speedMs: 90, source: 'wall' });
      wrecked.damage.terminal = true;
    } else if (wrecked && !inside.vsc.active && !seenVsc && inside.raceTimeS > WRECK_AT_S + 1) {
      // (off the road, far out in a run-off area, a wreck needs no VSC: deployed by hand then)
      inside.vsc.deploy(inside.raceTimeS);
    }
    if (inside.vsc.active) {
      if (!seenVsc) {
        seenVsc = true;
        deployedAtS = inside.raceTimeS;
        playerBiasM = player.aiLineBiasM ?? 0;
        // (the wrecked car too, stopped on the road: passing it is allowed)
        order = inside.cars.filter((c) => c.finishTimeS === null && !inPits(c)).sort((a, c) => c.distM - a.distM);
        const mine = order.indexOf(me);
        behind = mine >= 0 && mine + 1 < order.length ? order[mine + 1] : null;
        for (let i = 1; i < order.length; i++) gapAtDeploy.set(order[i], order[i - 1].distM - order[i].distM);
      }
      vscS += dt;
      // The player's pace: a share of its VSC reference, its delta judged as race control judges it (`updateVsc`). And
      // its place on the road: a driver lifting for the VSC runs down the middle of the road, off the AI cars' line
      const vRef = vscReferenceSpeedMs(inside.ownSpeedMs(me) * 3.6);
      player.aiSpeedCapMs = Math.min(player.aiSpeedCapMs ?? Infinity, (share ?? 1) * vRef);
      const toMiddle = -aiLineOffsetM(track.getSampleAtDistance(player.sMeters), player.racingLineId);
      playerBiasM += Math.max(-4 * dt, Math.min(4 * dt, toMiddle - playerBiasM));
      player.aiLineBiasM = playerBiasM;
      deltaS = Math.max(-10, Math.min(15, deltaS + (1 - Math.max(0, player.vxMs) / vRef) * dt));
      minDeltaS = Math.min(minDeltaS, deltaS);
      for (const c of order) if (inPits(c)) pitted.add(c);
      if (inside.raceTimeS - deployedAtS >= VSC_SLOW_DOWN_S) {
        for (const c of order) {
          if (!c.ai || pitted.has(c) || c.retired || inside.hazardNow(c)) continue;
          const over = Math.max(0, c.sim.vxMs) / vscReferenceSpeedMs(inside.ownSpeedMs(c) * 3.6);
          aiOverRef = Math.max(aiOverRef, over);
          judgedS += dt;
          if (over > 1.03) overS += dt;
        }
      }
      for (let i = 0; i < order.length; i++) {
        const a = order[i];
        if (pitted.has(a)) continue;
        for (let j = i + 1; j < order.length; j++) {
          const c = order[j];
          if (pitted.has(c) || c.distM < a.distM + PASSED_BY_M) continue;
          const key = `${c.code}>${a.code}`;
          if (counted.has(key)) continue;
          counted.add(key);
          const allowed = a.retired || a.finishTimeS !== null || inPits(a) || inside.hazardNow(a);
          passes.push({ by: c.code, of: a.code, t: inside.raceTimeS, allowed });
        }
        if (i > 0) {
          const gap = order[i - 1].distM - a.distM;
          minGap.set(a, Math.min(minGap.get(a) ?? Infinity, gap));
        }
      }
    } else if (seenVsc) {
      break;
    }
    if (share === null && (b & 3) === 0) {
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
    if (inside.raceTimeS > WRECK_AT_S + 120) break;
  }
  if (share === null) hash.update(JSON.stringify(field.report()));
  let closedUp = 0;
  for (const [c, g0] of gapAtDeploy) {
    const g = minGap.get(c) ?? Infinity;
    if (!pitted.has(c) && !c.retired && g < g0 - 10) closedUp++;
  }
  return {
    vscS: seenVsc ? vscS : 0,
    passes,
    minDeltaS,
    behindCode: behind?.code ?? '-',
    behindGapM: behind ? (gapAtDeploy.get(behind) ?? NaN) : NaN,
    behindMinGapM: behind ? (minGap.get(behind) ?? NaN) : NaN,
    closedUp,
    aiOverRef,
    aiOverRefShare: judgedS > 0 ? overS / judgedS : 0,
    digest: hash.digest('hex').slice(0, 16),
  };
}

const describe = (p: Pass) => `${p.by} past ${p.of} at ${f1(p.t)} s${p.allowed ? ' (allowed)' : ''}`;
const report = (label: string, r: Run) => {
  console.log(
    `  ${label}: VSC ${f1(r.vscS)} s, player's least delta ${r.minDeltaS.toFixed(2)} s, ${r.behindCode} behind it ${f1(r.behindGapM)} -> ${f1(r.behindMinGapM)} m, ` +
      `${r.closedUp} cars closed up, AI at most ${(100 * r.aiOverRef).toFixed(0)} % of its VSC reference (${(100 * r.aiOverRefShare).toFixed(1)} % of the time over 103 %); ` +
      `passes ${r.passes.length ? r.passes.map(describe).join(', ') : 'none'}`
  );
  return r.passes.filter((p) => !p.allowed);
};

// ---- One AI car behind the player's car on a straight, the player's car 4 m off the AI's line (out of its path) and
// slower: the speed the AI car is held to (`planTraffic`)
{
  const L = track.totalLengthM;
  let S = 0;
  for (let s = 0; s < L; s += 10) {
    let straight = true;
    for (let d = -40; d <= 160 && straight; d += 10) straight = Math.abs(track.getSampleAtDistance((s + d + L) % L).curvature) < 0.0015;
    if (straight && track.getSampleAtDistance(s).width > 11) {
      S = s;
      break;
    }
  }
  type Static = { cars: (Car & { startLaneM: number | null })[]; phase: string; raceTimeS: number; rollingFormation: boolean; planTraffic(dt: number): void; vsc: { _phase: string }; yellowPasses: { orders: object[] } };
  const capBehind = (opts: { vsc: boolean; hold?: number; owed?: boolean; pitLane?: boolean }): number => {
    const player = vehicleModelSpec(vehicle).createSim(track, root) as SimulatorCar;
    const field = new AiOpponentField(track, player, aiDriversFor(1), undefined, { seed: 5, learning: false, racecraft: { vscHold: opts.hold ?? 1 } as Partial<RacecraftParams> });
    field.startRace(false);
    const f = field as unknown as Static;
    f.phase = 'racing';
    f.raceTimeS = 60;
    f.rollingFormation = false;
    for (const c of f.cars) c.startLaneM = null;
    const ai = f.cars.find((c) => !c.isPlayer) as Car;
    const line = aiLineOffsetM(track.getSampleAtDistance(S + 30), ai.sim.racingLineId);
    const half = track.getSampleAtDistance(S + 30).width / 2;
    player.teleportToDistance(S + 30, 20, Math.abs(line + 4) < half - 1.5 ? line + 4 : line - 4);
    ai.sim.teleportToDistance(S, 30, aiLineOffsetM(track.getSampleAtDistance(S), ai.sim.racingLineId));
    if (opts.pitLane) player.telemetry.pitLane = { laneM: 0, offsetM: 0, inLimitZone: false };
    if (opts.vsc) f.vsc._phase = 'deployed';
    if (opts.owed) f.yellowPasses.orders.push({ code: ai.code, double: true, ageS: 0, behindS: 0 });
    f.planTraffic(1 / 60);
    return ai.sim.aiSpeedCapMs ?? Infinity;
  };
  const green = capBehind({ vsc: false });
  const held = capBehind({ vsc: true });
  const off = capBehind({ vsc: true, hold: 0 });
  const owed = capBehind({ vsc: true, owed: true });
  const pit = capBehind({ vsc: true, pitLane: true });
  console.log(`  a straight at ${S} m: AI car at 30 m/s, 30 m behind the player's car at 20 m/s, 4 m off its line`);
  check('green flag: the player\'s car out of its path does not hold it up', green > 30, `cap ${f1(green)} m/s`);
  check('under the VSC: it holds station behind the player\'s car', held < 26, `cap ${f1(held)} m/s (rule off ${f1(off)})`);
  check('...unless the player owes it a place back', owed > 30, `cap ${f1(owed)} m/s`);
  check('...or the player\'s car is in the pit lane', pit > 30, `cap ${f1(pit)} m/s`);
}

console.log(`${trackId}, ${vehicle}: ${OPPONENTS + 1} cars, seed ${SEED}`);
const scenarios: { grid: Grid; share: number; label: string }[] = [
  { grid: 'front', share: 1, label: 'leading, at 100 % of its VSC reference' },
  { grid: 'middle', share: 0.9, label: 'mid-pack, at 90 % of its VSC reference' },
];
for (const { grid, share, label } of scenarios) {
  const tag = `[${grid}]`;
  // The rule off: the AI cars go by under the VSC (the reporter's race)
  const off = race(grid, share, 0);
  const offBad = report(`rule off, player ${label}`, off);
  check(`${tag} rule off: an AI car passes the player (the check sees the bug)`, off.vscS > 20 && offBad.some((p) => p.of === 'YOU'), offBad.map(describe).join(', '));

  const r = race(grid, share, 1);
  const bad = report(`rule on,  player ${label}`, r);
  check(`${tag} the VSC runs to its green flag`, r.vscS > 20, `${f1(r.vscS)} s`);
  check(`${tag} the player's delta stays positive throughout`, r.minDeltaS > 0, `least ${r.minDeltaS.toFixed(2)} s`);
  check(`${tag} no AI car passes the player`, !bad.some((p) => p.of === 'YOU'), bad.filter((p) => p.of === 'YOU').map(describe).join(', '));
  check(`${tag} no AI car passes another one`, !bad.some((p) => p.of !== 'YOU'), bad.filter((p) => p.of !== 'YOU').map(describe).join(', '));
  check(`${tag} the wrecked car is still passed`, r.passes.some((p) => p.allowed), `${r.passes.filter((p) => p.allowed).length} passes of it`);
  check(`${tag} the AI cars keep to their own VSC reference pace`, r.aiOverRefShare < 0.02 && off.aiOverRefShare > 0.1, `over 103 % of it ${(100 * r.aiOverRefShare).toFixed(1)} % of the time (rule off ${(100 * off.aiOverRefShare).toFixed(1)} %)`);
  if (share < 1) {
    check(`${tag} the cars behind come up on the player under its reference`, r.behindMinGapM < r.behindGapM - 5, `${r.behindCode} ${f1(r.behindGapM)} -> ${f1(r.behindMinGapM)} m behind it`);
  }
}

// A race that stays green: the rule changes nothing
const greenOn = race('middle', null, 1);
const greenOff = race('middle', null, 0);
check('a green race: no VSC', greenOn.vscS === 0 && greenOff.vscS === 0);
check('a green race is the same to the last bit with the rule on or off', greenOn.digest === greenOff.digest, `${greenOn.digest} / ${greenOff.digest}`);

console.log(failures.length ? `\n${failures.length} FAILED` : '\nALL PASS');
process.exit(failures.length ? 1 : 0);
