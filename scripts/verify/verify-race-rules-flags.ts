/**
 * Overtaking under the VSC and yellow flags in an AI race, as the real rules have it (FIA 2026 F1 Sporting Regulations
 * B5.12.2.c; ISC Appendix H: no overtaking from the first yellow flag to the green past the incident). Nobody passes,
 * except a car slowed with an obvious problem (B5.12.2.c iv) and a pass in the pit lane or its entry and exit roads
 * (i-iii). The AI holds station (`RacecraftParams.vscHold`, `yellowHold`), may pass a car slowed with an obvious problem
 * (`problemPass`), and race control judges the player's passes by the same test (`judgeYellowPasses`).
 *
 *   npx tsx scripts/verify/verify-race-rules-flags.ts [trackId] [car]
 *
 * 1. The test for a car slowed with an obvious problem (`updateSlowCars`), the field frozen on a straight: a car under
 *    70 % of its reference pace (80 % with damage that costs it grip) for 3 s, not held up, is one; a car queuing
 *    behind another or slowing for a hazard never is, nor is one at its pace.
 * 2. The AI's hold (`planTraffic`): in a yellow zone an AI car holds station behind the player's car 4 m off its line,
 *    and doesn't for a car slowed with an obvious problem, one in the pit lane, or one owed a place back.
 * 3. The player's passes (`judgeYellowPasses`): passing a healthy car under the VSC or in a yellow draws an order to
 *    give the place back; passing a car slowed with an obvious problem, or a pass in the pit lane, doesn't.
 * 4. A seeded GT3 race at RISE short (12 cars) under the VSC, a car a third of the way down the order limping at 60 %
 *    of its VSC pace (two front punctures and a bent corner, and the power loss the damage model doesn't make: its
 *    speed held to that share). It is passed; no healthy car is. With `problemPass` off it holds the cars behind it
 *    until the green flag.
 * 5. The same race with no VSC and a car stopped just off the road 300 m ahead of the player's car (a local yellow):
 *    through the zone the player's car runs down the middle of the road held to 80 % of its yellow pace, with an AI car
 *    close behind. No AI car passes a healthy car inside the zone; with `yellowHold` off the AI drives by.
 */
import { readFileSync } from 'node:fs';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { AiOpponentField, aiDriversFor, YELLOW_PACE, type RacecraftParams } from '../../src/lib/sim/ai-opponents';
import type { CarDamage } from '../../src/lib/sim/car-damage';
import { SIM_TICK_S } from '../../src/lib/sim/runtime/sim-protocol';
import { aiLineOffsetM } from '../../src/lib/sim/speed-profile';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { TrackEnvironment } from '../../src/lib/sim/track-environment';
import { VSC_PACE_SHARE, vscReferenceSpeedMs } from '../../src/lib/sim/vsc';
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
const pct = (v: number) => `${(100 * v).toFixed(0)} %`;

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
const L = track.totalLengthM;
const wrapHalf = (d: number) => ((((d % L) + 1.5 * L) % L) - L / 2);
const ALL_OFF: Partial<RacecraftParams> = { vscHold: 0, yellowHold: 0, problemPass: 0 };

interface Car {
  code: string;
  isPlayer: boolean;
  sim: SimulatorCar;
  ai: SimulatorCar | null;
  retired: boolean;
  removed: boolean;
  finishTimeS: number | null;
  distM: number;
  startLaneM: number | null;
  launched: boolean;
  slowS: number;
  slowFlag: boolean;
  pitRun: unknown;
  clock: { distM: number; startDistM: number };
  damage: CarDamage;
}
interface Inside {
  cars: Car[];
  phase: string;
  raceTimeS: number;
  rollingFormation: boolean;
  rollingGreenAtS: number;
  vsc: { _phase: string; active: boolean; cooldownUntilS: number; deploy(t: number): unknown };
  yellowPasses: { orders: object[]; owes(code: string): boolean };
  yellowS: number[];
  planTraffic(dt: number): void;
  updateYellows(dt: number): void;
  updateSlowCars(dt: number): void;
  judgeYellowPasses(dt: number): void;
  ownSpeedMs(car: Car, hazard?: boolean): number;
  isHazard(car: Car): boolean;
  hazardNow(car: Car): boolean;
  yellowLevelAt(s: number, except?: Car): 0 | 1 | 2;
  offRoad(car: Car): boolean;
}

// ---- A straight wide enough to pass on, for the frozen-field checks
let S = 0;
for (let s = 0; s < L; s += 10) {
  let straight = true;
  for (let d = -40; d <= 160 && straight; d += 10) straight = Math.abs(track.getSampleAtDistance((s + d + L) % L).curvature) < 0.0015;
  if (straight && track.getSampleAtDistance(s).width > 11) {
    S = s;
    break;
  }
}
const DT = 1 / 60;
const lineAt = (s: number, sim: SimulatorCar) => aiLineOffsetM(track.getSampleAtDistance(((s % L) + L) % L), sim.racingLineId);

/** A field frozen mid-race (nothing steps): its cars placed by hand, its rules run one at a time */
function frozenField(aiCount: number, racecraft: Partial<RacecraftParams> = {}) {
  const player = vehicleModelSpec(vehicle).createSim(track, root) as SimulatorCar;
  const field = new AiOpponentField(track, player, aiDriversFor(aiCount), undefined, { seed: 5, learning: false, racecraft });
  field.startRace(false);
  const f = field as unknown as Inside;
  f.phase = 'racing';
  f.raceTimeS = 60;
  f.rollingFormation = false;
  f.rollingGreenAtS = 0;
  for (const c of f.cars) {
    c.startLaneM = null;
    c.launched = true;
    c.clock.startDistM = 0;
  }
  const me = f.cars.find((c) => c.isPlayer) as Car;
  const ai = f.cars.filter((c) => !c.isPlayer);
  /** On the road `ds` m from S at `speedMs`, `latM` off its line; its race distance to match */
  const place = (c: Car, ds: number, speedMs: number, latM = 0) => {
    const s = (S + ds + L) % L;
    c.sim.teleportToDistance(s, speedMs, lineAt(s, c.sim) + latM);
    c.clock.distM = 5000 + ds;
  };
  /** A car retired just off the road `ds` m from S (a single yellow: not stopped on the road), out of the way */
  const wreck = (c: Car, ds: number) => {
    const s = (S + ds) % L;
    const sample = track.getSampleAtDistance(s);
    c.sim.teleportToDistance(s, 0, (lineAt(s, c.sim) > 0 ? -1 : 1) * (sample.width / 2 + 1.5));
    c.clock.distM = 5000 + ds;
    c.retired = true;
  };
  /** Far away round the lap, out of every rule */
  const park = (c: Car) => place(c, L / 2, 20);
  return { f, player, me, ai, place, wreck, park };
}

// ---- 1. The test for a car slowed with an obvious problem
{
  console.log(`${trackId}, ${vehicle}: a straight at ${S} m`);
  type Flag = 'vsc' | 'yellow' | 'green';
  /**
   * One car at `share` of its reference pace (its VSC pace, its yellow pace, its own), frozen, for `seconds`: when it
   * was first counted as slowed with an obvious problem (s; null: never), and whether it still is at the end
   */
  const slowCase = (o: { flag: Flag; share: number; damage?: boolean; ahead?: 'queue' | 'hazard'; recoverAtS?: number; seconds?: number; rc?: Partial<RacecraftParams> }) => {
    const { f, me, ai, place, wreck, park } = frozenField(3, o.rc);
    const [car, other, haz] = ai;
    park(me);
    park(other);
    park(haz);
    if (o.flag === 'yellow') wreck(haz, 300);
    if (o.flag === 'vsc') f.vsc._phase = 'deployed';
    if (o.damage) car.damage.restore({ ...car.damage.snapshot(), punctured: [true, false, false, false] });
    place(car, 0, 30);
    f.updateYellows(DT);
    const own = f.ownSpeedMs(car, true);
    const refShare = o.flag === 'vsc' ? VSC_PACE_SHARE : o.flag === 'yellow' ? [1, YELLOW_PACE, 0.72][f.yellowLevelAt(car.sim.sMeters, car)] : 1;
    const ref = own * refShare;
    place(car, 0, o.share * ref);
    if (o.ahead === 'queue') place(other, 20, o.share * ref);
    if (o.ahead === 'hazard') wreck(other, 100);
    let at: number | null = null;
    const seconds = o.seconds ?? 8;
    for (let t = 0; t < seconds; t += DT) {
      if (o.recoverAtS !== undefined && Math.abs(t - o.recoverAtS) < DT / 2) place(car, 0, ref);
      f.updateYellows(DT);
      f.updateSlowCars(DT);
      if (car.slowFlag && at === null) at = t + DT;
    }
    return { at, end: car.slowFlag, hazard: f.isHazard(car), slowS: car.slowS, level: f.yellowLevelAt(car.sim.sMeters, car) };
  };
  const when = (r: { at: number | null }) => (r.at === null ? 'never' : `at ${r.at.toFixed(2)} s`);
  const alone = slowCase({ flag: 'vsc', share: 0.5 });
  check('VSC: a car at 50 % of its VSC pace, alone, is slowed with an obvious problem after 3 s', alone.at !== null && alone.at > 2.9 && alone.at < 3.2 && !alone.hazard, `${when(alone)} (a hazard: ${alone.hazard})`);
  const queue = slowCase({ flag: 'vsc', share: 0.5, ahead: 'queue', seconds: 12 });
  check('...never while queuing behind a car no faster (holding station)', queue.at === null, when(queue));
  const forHazard = slowCase({ flag: 'vsc', share: 0.5, ahead: 'hazard', seconds: 12 });
  check('...nor while slowing for a hazard up the road', forHazard.at === null, when(forHazard));
  const atPace = slowCase({ flag: 'vsc', share: 0.95, seconds: 12 });
  check('...nor at 95 % of its VSC pace', atPace.at === null, when(atPace));
  const healthy80 = slowCase({ flag: 'vsc', share: 0.75, seconds: 12 });
  const damaged80 = slowCase({ flag: 'vsc', share: 0.75, damage: true });
  check('at 75 % of it: a healthy car is not, a car with a puncture is', healthy80.at === null && damaged80.at !== null, `healthy ${when(healthy80)}, punctured ${when(damaged80)}`);
  const recovered = slowCase({ flag: 'vsc', share: 0.5, recoverAtS: 5, seconds: 12 });
  check('back at its pace it is no longer one, 3 s later', recovered.at !== null && !recovered.end && recovered.slowS === 0, `${when(recovered)}, ${recovered.end ? 'still one' : 'cleared'} at 12 s`);
  const yellow = slowCase({ flag: 'yellow', share: 0.5 });
  const yellow85 = slowCase({ flag: 'yellow', share: 0.85, seconds: 12 });
  check('in a yellow: at 50 % of its yellow pace it is one, at 85 % not', yellow.level === 1 && yellow.at !== null && yellow85.at === null, `${when(yellow)} / ${when(yellow85)} (flag ${yellow.level})`);
  const green = slowCase({ flag: 'green', share: 0.5, seconds: 12 });
  check('under a green flag with no yellow out nothing is judged', green.at === null && green.slowS === 0, when(green));
  const off = slowCase({ flag: 'vsc', share: 0.5, rc: { problemPass: 0 } });
  check('problemPass off: never one', off.at === null, when(off));
}

// ---- 2. The AI's hold in a yellow
{
  /**
   * An AI car at 30 m/s on its line 30 m behind the player's car at 20 m/s 4 m off it, both in the yellow zone of a car
   * retired just off the road 300 m up the road: the speed the AI car is held to (`planTraffic`)
   */
  const capBehind = (o: { flag: 'yellow' | 'vsc' | 'green'; rc?: Partial<RacecraftParams>; zoneAt?: number; slow?: boolean; owed?: boolean; pitLane?: boolean }) => {
    const { f, player, me, ai, place, wreck, park } = frozenField(2, o.rc);
    const [car, haz] = ai;
    park(haz);
    const half = track.getSampleAtDistance(S + 30).width / 2;
    const line = lineAt(S + 30, player);
    place(me, 30, 20, Math.abs(line + 4) < half - 1.5 ? 4 : -4);
    place(car, 0, 30);
    if (o.flag === 'yellow') wreck(haz, o.zoneAt ?? 300);
    if (o.flag === 'vsc') f.vsc._phase = 'deployed';
    if (o.pitLane) player.telemetry.pitLane = { laneM: 0, offsetM: 0, inLimitZone: false };
    if (o.owed) f.yellowPasses.orders.push({ code: car.code, double: false, ageS: 0, behindS: 0 });
    if (o.slow) me.slowFlag = true;
    f.updateYellows(DT);
    f.planTraffic(DT);
    return { cap: car.sim.aiSpeedCapMs ?? Infinity, inZone: f.yellowLevelAt(car.sim.sMeters, car) > 0 };
  };
  const held = capBehind({ flag: 'yellow' });
  const off = capBehind({ flag: 'yellow', rc: { yellowHold: 0 } });
  const green = capBehind({ flag: 'green' });
  const far = capBehind({ flag: 'yellow', zoneAt: 800 });
  check('a yellow zone: the AI car holds station behind the player\'s car off its line', held.inZone && held.cap < 26, `cap ${f1(held.cap)} m/s (yellowHold off ${f1(off.cap)})`);
  check('...and drives past it with yellowHold off, or under a green flag', off.cap > 30 && green.cap > 30, `cap ${f1(off.cap)} / ${f1(green.cap)} m/s`);
  check('...or with the zone still ahead of both cars', !far.inZone && far.cap > 30, `cap ${f1(far.cap)} m/s`);
  const slow = capBehind({ flag: 'yellow', slow: true });
  const slowVsc = capBehind({ flag: 'vsc', slow: true });
  check('...but not behind a car slowed with an obvious problem (yellow, VSC)', slow.cap > 30 && slowVsc.cap > 30, `cap ${f1(slow.cap)} / ${f1(slowVsc.cap)} m/s`);
  const owed = capBehind({ flag: 'yellow', owed: true });
  const pit = capBehind({ flag: 'yellow', pitLane: true });
  check('...nor behind the player owing it a place, nor one in the pit lane', owed.cap > 30 && pit.cap > 30, `cap ${f1(owed.cap)} / ${f1(pit.cap)} m/s`);
}

// ---- 3. The player's passes
{
  /**
   * The player's car (driven, not on its autopilot) 30 m behind an AI car 4 m off its line, then 10 m ahead of it on
   * race distance: whether race control orders the place given back
   */
  const ordered = (o: { flag: 'vsc' | 'yellow'; slow?: boolean; mePits?: boolean; otherPits?: boolean; rc?: Partial<RacecraftParams> }) => {
    const { f, player, me, ai, place, wreck, park } = frozenField(2, o.rc);
    player.aiAutopilot = false;
    const [car, haz] = ai;
    park(haz);
    // (the zone reaching back past both cars, its car beyond the reach a car slows for a hazard at)
    if (o.flag === 'yellow') wreck(haz, 340);
    if (o.flag === 'vsc') f.vsc._phase = 'deployed';
    f.updateYellows(DT);
    const share = o.flag === 'vsc' ? VSC_PACE_SHARE : YELLOW_PACE;
    place(me, 0, 30);
    place(car, 30, 30, 4);
    if (o.slow) {
      place(car, 30, 0.5 * share * f.ownSpeedMs(car, true), 4);
      for (let t = 0; t < 3.5; t += DT) {
        f.updateYellows(DT);
        f.updateSlowCars(DT);
      }
    }
    if (o.mePits) player.telemetry.pitLane = { laneM: 0, offsetM: 0, inLimitZone: false };
    if (o.otherPits) car.sim.telemetry.pitLane = { laneM: 0, offsetM: 0, inLimitZone: false };
    const flagged = car.slowFlag;
    const hazard = f.isHazard(car);
    f.judgeYellowPasses(DT);
    me.clock.distM = car.clock.distM + 10;
    f.judgeYellowPasses(DT);
    return { order: f.yellowPasses.owes(car.code), flagged, hazard };
  };
  const vsc = ordered({ flag: 'vsc' });
  const vscSlow = ordered({ flag: 'vsc', slow: true });
  check('VSC: the player passing a healthy car off its line is told to give the place back', vsc.order);
  check('...passing a car slowed with an obvious problem (not a hazard) is not', vscSlow.flagged && !vscSlow.hazard && !vscSlow.order, `slowed ${vscSlow.flagged}, hazard ${vscSlow.hazard}, order ${vscSlow.order}`);
  const mePits = ordered({ flag: 'vsc', mePits: true });
  const otherPits = ordered({ flag: 'vsc', otherPits: true });
  check('...nor is a pass in the pit lane (the player\'s car there, or the other)', !mePits.order && !otherPits.order, `orders ${mePits.order} / ${otherPits.order}`);
  const yellow = ordered({ flag: 'yellow' });
  const yellowSlow = ordered({ flag: 'yellow', slow: true });
  check('yellow: passing a healthy car draws an order, a car slowed with an obvious problem none', yellow.order && yellowSlow.flagged && !yellowSlow.order, `orders ${yellow.order} / ${yellowSlow.order}`);
  const off = ordered({ flag: 'vsc', slow: true, rc: { problemPass: 0 } });
  check('problemPass off: passing the slowed car draws an order (the car is no hazard)', off.order && !off.hazard, `order ${off.order}`);
}

// ---- Races
const OPPONENTS = 11;
const SEED = 43;
const WRECK_AT_S = 32;
const PASSED_BY_M = 2.5;

interface Pass {
  by: string;
  of: string;
  t: number;
  allowed: boolean;
}
const describe = (p: Pass) => `${p.by} past ${p.of} at ${f1(p.t)} s${p.allowed ? ' (allowed)' : ''}`;

function startRace(racecraft: Partial<RacecraftParams>) {
  const player = vehicleModelSpec(vehicle).createSim(track, root) as SimulatorCar;
  player.aiAutopilot = false;
  player.assistPreset = 'semi_pro';
  player.autoGearbox = true;
  player.tireCompound = 'medium';
  player.resetToStartGrid(false);
  const env = new TrackEnvironment(track, DEFAULT_SESSION_CONDITIONS);
  const field = new AiOpponentField(track, player, aiDriversFor(OPPONENTS), env, { skill: 80, seed: SEED, damage: 'full', racecraft });
  const f = field as unknown as Record<string, unknown>;
  f.raceLaps = 10;
  f.gridOrder = 'qualifying';
  f.playerGrid = 'middle';
  field.startRace(true);
  player.aiAutopilot = true;
  const inside = field as unknown as Inside;
  const me = inside.cars.find((c) => c.isPlayer) as Car;
  const step = (dt: number) => {
    env.update(dt, field.sims());
    for (let t = 0; t < 2; t++) if (!field.playerFrozen) player.step(SIM_TICK_S, {});
    field.update(dt);
  };
  return { player, field, inside, me, step };
}

/** Counts every change of order among `order` (cars running when it began), each pair once */
function passCounter(inside: Inside, order: Car[], allowed: (passed: Car, by: Car) => boolean, judged: (by: Car) => boolean = () => true) {
  const counted = new Set<string>();
  const passes: Pass[] = [];
  const inPits = (c: Car) => inside.offRoad(c) || !!c.sim.telemetry.pitLane;
  return {
    passes,
    update() {
      for (let i = 0; i < order.length; i++) {
        const a = order[i];
        if (inPits(a)) continue;
        for (let j = i + 1; j < order.length; j++) {
          const c = order[j];
          if (inPits(c) || c.distM < a.distM + PASSED_BY_M) continue;
          const key = `${c.code}>${a.code}`;
          if (counted.has(key)) continue;
          if (!judged(c)) continue;
          counted.add(key);
          const ok = a.retired || a.finishTimeS !== null || inside.hazardNow(a) || allowed(a, c);
          passes.push({ by: c.code, of: a.code, t: inside.raceTimeS, allowed: ok });
        }
      }
    },
  };
}

// ---- 4. Under the VSC, a car limping at 60 % of its VSC pace
const LIMP_SHARE = 0.6;
interface LimpRun {
  limp: string;
  vscS: number;
  flaggedAfterS: number;
  limpShare: number;
  passes: Pass[];
  /** The car behind the limping one at the deployment: how far it fell behind the car ahead of the limping one (m) */
  behindCode: string;
  behindLostM: number;
}
function limpRace(racecraft: Partial<RacecraftParams>): LimpRun {
  const { player, inside, me, step } = startRace(racecraft);
  const dt = 2 * SIM_TICK_S;
  let wrecked: Car | null = null;
  let limp: Car | null = null;
  let seenVsc = false;
  let vscS = 0;
  let deployedAtS = 0;
  let flaggedAtS = -1;
  let shareSum = 0;
  let shareN = 0;
  let playerBiasM = 0;
  let counter: ReturnType<typeof passCounter> | null = null;
  let ahead: Car | null = null;
  let behind: Car | null = null;
  let gap0 = 0;
  let gapMax = 0;
  for (let b = 0; b < 200000; b++) {
    step(dt);
    const T = inside.raceTimeS;
    if (!wrecked && inside.phase === 'racing' && T >= WRECK_AT_S) {
      const byDist = inside.cars.filter((c) => c.ai && !c.retired).sort((a, c) => c.distM - a.distM);
      wrecked = byDist[byDist.length - 3];
      for (let k = 0; k < 4 && !wrecked.damage.terminal; k++) wrecked.damage.registerImpact({ localX: 0, localZ: 2, speedMs: 90, source: 'wall' });
      wrecked.damage.terminal = true;
    } else if (wrecked && !inside.vsc.active && !seenVsc && T > WRECK_AT_S + 1) {
      inside.vsc.deploy(T);
    }
    if (inside.vsc.active) {
      if (!seenVsc) {
        seenVsc = true;
        deployedAtS = T;
        playerBiasM = player.aiLineBiasM ?? 0;
        const order = inside.cars.filter((c) => c.finishTimeS === null && !inside.offRoad(c) && !c.sim.telemetry.pitLane).sort((a, c) => c.distM - a.distM);
        const ais = order.filter((c) => c.ai && c !== wrecked);
        limp = ais[Math.floor(ais.length / 3)];
        const at = order.indexOf(limp);
        ahead = order[at - 1] ?? null;
        behind = order[at + 1] ?? null;
        gap0 = ahead && behind ? ahead.distM - behind.distM : 0;
        // Two front punctures and a bent front-right corner, and its speed held to LIMP_SHARE of its VSC pace
        limp.damage.restore({ ...limp.damage.snapshot(), punctured: [true, true, false, false], suspension: [0.5, 0, 0, 0], toeSign: [1, 0, 0, 0] });
        const sim = limp.sim as unknown as { aiSpeedCapMs: number };
        const car = limp;
        let cap = sim.aiSpeedCapMs;
        Object.defineProperty(sim, 'aiSpeedCapMs', {
          configurable: true,
          get: () => cap,
          set: (v: number) => {
            cap = inside.vsc.active ? Math.min(v, LIMP_SHARE * VSC_PACE_SHARE * inside.ownSpeedMs(car, true)) : v;
          },
        });
        counter = passCounter(inside, order, (a) => a.slowFlag);
      }
      vscS += dt;
      // The player's car mid-pack at 90 % of its VSC reference, down the middle of the road (off the AI cars' line)
      const vRef = vscReferenceSpeedMs(inside.ownSpeedMs(me) * 3.6);
      player.aiSpeedCapMs = Math.min(player.aiSpeedCapMs ?? Infinity, 0.9 * vRef);
      const toMiddle = -aiLineOffsetM(track.getSampleAtDistance(player.sMeters), player.racingLineId);
      playerBiasM += Math.max(-4 * dt, Math.min(4 * dt, toMiddle - playerBiasM));
      player.aiLineBiasM = playerBiasM;
      if (limp) {
        if (limp.slowFlag && flaggedAtS < 0) flaggedAtS = T;
        if (T - deployedAtS > 8 && !inside.hazardNow(limp)) {
          shareSum += Math.max(0, limp.sim.vxMs) / (VSC_PACE_SHARE * inside.ownSpeedMs(limp, true));
          shareN++;
        }
      }
      if (ahead && behind) gapMax = Math.max(gapMax, ahead.distM - behind.distM);
      counter?.update();
    } else if (seenVsc) {
      break;
    }
    if (T > WRECK_AT_S + 120) break;
  }
  return {
    limp: limp?.code ?? '-',
    vscS,
    flaggedAfterS: flaggedAtS < 0 ? -1 : flaggedAtS - deployedAtS,
    limpShare: shareN > 0 ? shareSum / shareN : NaN,
    passes: counter?.passes ?? [],
    behindCode: behind?.code ?? '-',
    behindLostM: gapMax - gap0,
  };
}
{
  console.log(`race: ${OPPONENTS + 1} cars, seed ${SEED}; a car wrecked at ${WRECK_AT_S} s, the VSC deployed, a car a third of the way down limping`);
  const on = limpRace({});
  const off = limpRace({ problemPass: 0 });
  const report = (label: string, r: LimpRun) =>
    console.log(
      `  ${label}: VSC ${f1(r.vscS)} s, ${r.limp} limping at ${pct(r.limpShare)} of its VSC pace, slowed with an obvious problem ${r.flaggedAfterS < 0 ? 'never' : `${f1(r.flaggedAfterS)} s after`}; ` +
        `${r.behindCode} behind it lost ${f1(r.behindLostM)} m; passes ${r.passes.length ? r.passes.map(describe).join(', ') : 'none'}`
    );
  report('rule on ', on);
  report('rule off', off);
  const ofLimp = (r: LimpRun) => r.passes.filter((p) => p.of === r.limp);
  check('VSC: the limping car runs well under its VSC pace', on.limpShare < 0.7, pct(on.limpShare));
  check('...is slowed with an obvious problem within 6 s of the problem', on.flaggedAfterS >= 0 && on.flaggedAfterS < 6, `${f1(on.flaggedAfterS)} s`);
  check('...and is passed', ofLimp(on).length > 0, ofLimp(on).map(describe).join(', '));
  check('no healthy car is passed', !on.passes.some((p) => !p.allowed), on.passes.filter((p) => !p.allowed).map(describe).join(', '));
  check('problemPass off: nobody passes it, the car behind it held up until the green', ofLimp(off).filter((p) => !p.allowed).length === 0 && off.behindLostM > 100 && on.vscS > 20, `${f1(off.behindLostM)} m lost (rule on: ${f1(on.behindLostM)} m)`);
}

// ---- 5. A local yellow, no VSC
interface YellowRun {
  hazardCode: string;
  inZoneS: number;
  behindCode: string;
  behindMinGapM: number;
  passes: Pass[];
  playerShare: number;
  playerFlagged: boolean;
}
/**
 * The yellow comes no sooner than here (m from the line). At RISE short it is before the West Hill hairpin, the stopped
 * car past it: out of that bend an AI car does get by the player's car when nothing holds it back, and without that the
 * check below proves nothing. (Up to RISE 0.5 it was the link's hairpin, where nobody gets by on the new road)
 */
const YELLOW_FROM_M = trackId === 'rwanda_official_short' ? 2250 : 0;
function yellowRace(racecraft: Partial<RacecraftParams>): YellowRun {
  const { player, inside, me, step } = startRace(racecraft);
  const dt = 2 * SIM_TICK_S;
  let hazard: Car | null = null;
  let behind: Car | null = null;
  let counter: ReturnType<typeof passCounter> | null = null;
  let playerBiasM = 0;
  let inZoneS = 0;
  let minGap = Infinity;
  let shareSum = 0;
  let shareN = 0;
  let placedAtS = 0;
  let playerFlagged = false;
  for (let b = 0; b < 200000; b++) {
    // No VSC: the yellow stays local
    inside.vsc.cooldownUntilS = Infinity;
    step(dt);
    const T = inside.raceTimeS;
    if (!hazard && inside.phase === 'racing' && T >= WRECK_AT_S) {
      // Past YELLOW_FROM_M, once an AI car runs close behind the player's car: the car furthest from it round the lap
      // stopped just off the road 300 m up the road from the player's car, on the side away from the line
      const order = inside.cars.filter((c) => c.finishTimeS === null && !inside.offRoad(c)).sort((a, c) => c.distM - a.distM);
      const at = order.indexOf(me);
      const next = order[at + 1];
      if (next && me.distM - next.distM < 30 && me.distM >= YELLOW_FROM_M) {
        const away = (c: Car) => Math.abs(wrapHalf(c.sim.sMeters - me.sim.sMeters));
        hazard = order.filter((c) => c.ai && c !== next).reduce((a, c) => (away(c) > away(a) ? c : a));
        const s = (me.sim.sMeters + 300) % L;
        const sample = track.getSampleAtDistance(s);
        hazard.sim.teleportToDistance(s, 0, (aiLineOffsetM(sample, hazard.sim.racingLineId) > 0 ? -1 : 1) * (sample.width / 2 + 1.5));
        for (let k = 0; k < 4 && !hazard.damage.terminal; k++) hazard.damage.registerImpact({ localX: 0, localZ: 2, speedMs: 90, source: 'wall' });
        hazard.damage.terminal = true;
        behind = next;
        placedAtS = T;
        playerBiasM = player.aiLineBiasM ?? 0;
        const running = order.filter((c) => c !== hazard);
        // (a pass is judged where the passing car is: inside someone else's yellow zone)
        counter = passCounter(inside, running, (a) => a.slowFlag, (by) => inside.yellowLevelAt(by.sim.sMeters, by) > 0);
      }
    }
    if (hazard) {
      const level = inside.yellowLevelAt(me.sim.sMeters, me);
      if (level > 0) {
        // Through the zone: down the middle of the road (off the AI cars' line) held to 80 % of its yellow pace, a healthy
        // car slower than the cars behind. (Further off the line the autopilot crawls through the corners, under the 70 %
        // that makes a car slowed with an obvious problem)
        inZoneS += dt;
        const pace = (level === 2 ? 0.72 : YELLOW_PACE) * inside.ownSpeedMs(me);
        player.aiSpeedCapMs = Math.min(player.aiSpeedCapMs ?? Infinity, 0.8 * pace);
        const toMiddle = -aiLineOffsetM(track.getSampleAtDistance(player.sMeters), player.racingLineId);
        playerBiasM += Math.max(-4 * dt, Math.min(4 * dt, toMiddle - playerBiasM));
        player.aiLineBiasM = playerBiasM;
        shareSum += Math.max(0, me.sim.vxMs) / ((level === 2 ? 0.72 : YELLOW_PACE) * inside.ownSpeedMs(me, true));
        shareN++;
        if (behind) minGap = Math.min(minGap, me.distM - behind.distM);
        if (me.slowFlag) playerFlagged = true;
      } else {
        playerBiasM = player.aiLineBiasM ?? 0;
      }
      counter?.update();
      if (hazard.removed || T > placedAtS + 40) break;
    }
    if (T > WRECK_AT_S + 150) break;
  }
  return {
    hazardCode: hazard?.code ?? '-',
    inZoneS,
    behindCode: behind?.code ?? '-',
    behindMinGapM: minGap,
    passes: counter?.passes ?? [],
    playerShare: shareN > 0 ? shareSum / shareN : NaN,
    playerFlagged,
  };
}
{
  console.log('race: no VSC, a car stopped just off the road 300 m ahead of the player\'s car (a local yellow)');
  const on = yellowRace({});
  const off = yellowRace({ ...ALL_OFF, vscHold: 1 });
  const report = (label: string, r: YellowRun) =>
    console.log(
      `  ${label}: the player's car ${f1(r.inZoneS)} s in the zone of ${r.hazardCode} at ${pct(r.playerShare)} of its yellow pace, ${r.behindCode} as close as ${f1(r.behindMinGapM)} m behind it; ` +
        `passes in the zone ${r.passes.length ? r.passes.map(describe).join(', ') : 'none'}`
    );
  report('rule on ', on);
  report('rule off', off);
  const bad = (r: YellowRun) => r.passes.filter((p) => !p.allowed);
  check('yellow: the player\'s car runs through the zone with an AI car close behind', on.inZoneS > 5 && on.behindMinGapM < 25, `${f1(on.inZoneS)} s, ${on.behindCode} ${f1(on.behindMinGapM)} m behind`);
  check('...a healthy car (off its line, under its pace), never slowed with an obvious problem', !on.playerFlagged && !off.playerFlagged, `${pct(on.playerShare)} of its yellow pace (rule off ${pct(off.playerShare)})`);
  check('yellowHold off: an AI car passes the player\'s car in the zone (the check sees the bug)', bad(off).some((p) => p.of === 'YOU'), bad(off).map(describe).join(', '));
  check('no AI car passes a healthy car inside a yellow zone', bad(on).length === 0, bad(on).map(describe).join(', '));
}

console.log(failures.length ? `\n${failures.length} FAILED` : '\nALL PASS');
process.exit(failures.length ? 1 : 0);
