/**
 * Verifies the per-tick traffic buffers the AI field fills once and every car then reads
 * (`precomputeTrafficTick` in ai-opponents.ts), the neighbour window the path check walks, and the
 * pooling in the yellow-pass and blue-flag judges.
 *
 * The point of all three is to cost less, not to race differently, so most of this is equivalence:
 *   1. Every number in the tick's buffers is the one the call it replaces returns, to the last bit.
 *   2. `pathCheck` returns exactly what the whole-field check returned: the same cap, the same bias,
 *      the same rate, compared with `Object.is` against a copy of the old code that walks every car
 *      in the field's own order. The cars are arranged into the awkward cases: a pack through a
 *      corner where the line sweeps, a pack across Start/Finish, a human's car in the middle of one,
 *      cars at an angle to each other, and a field spread out with no traffic at all.
 *   3. Which cars are alongside, and for how long (`overlapNow`'s hysteresis, which carries from tick
 *      to tick), matches the whole-field pass after a tick of `planTraffic` — including a car that
 *      leaves the stretch the rules look over, and one that comes back.
 *   4. The circuit is sampled O(N × K) times for a dense pack, not O(N² × K): a 20-car pack costs per
 *      car what a 12-car pack does, a field with nobody near anybody costs nothing, and the two flag
 *      judges sample nothing at all under a green flag.
 *   5. The judges still call the same orders, hand-backs, drops, warnings and penalties.
 *
 *   npx tsx scripts/verify/verify-ai-traffic-perf.ts
 */
import { readFileSync } from 'node:fs';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { setLc26OnRigidBody } from '../../src/lib/cars/lc26-engine';
import { AI_DRIVERS, AiOpponentField, DEFAULT_RACECRAFT, followCapMs, type AiDriverDef } from '../../src/lib/sim/ai-opponents';
import { overlapNow, travelM } from '../../src/lib/sim/ai-racecraft';
import { aiLineOffsetM } from '../../src/lib/sim/speed-profile';
import { TrackEnvironment } from '../../src/lib/sim/track-environment';
import { DEFAULT_SESSION_CONDITIONS } from '../../src/lib/sim/weather';
import {
  BLUE_FLAG_CLEAR_M,
  BLUE_FLAG_CLEAR_S,
  BLUE_FLAG_PASSED_M,
  BLUE_FLAG_PENALTY_S,
  BLUE_FLAG_PENALTY_SECONDS,
  BLUE_FLAG_REPEAT_PENALTY_S,
  BLUE_FLAG_SHOW_M,
  BLUE_FLAG_SHOW_S,
  BLUE_FLAG_WARN_S,
  BlueFlagJudge,
  type BlueFlagCar,
  type BlueFlagEvent,
} from '../../src/lib/sim/blue-flags';
import {
  DOUBLE_YELLOW_PASS_PENALTY_S,
  GIVE_BACK_S,
  PASS_MONITOR_S,
  RETURNED_GAP_M,
  RETURNED_HOLD_S,
  YELLOW_PASS_PENALTY_S,
  YellowPassJudge,
  type PassCar,
  type YellowPassEvent,
} from '../../src/lib/sim/yellow-passes';
import { createTrackSampleBuffer, DEFAULT_TRACK_ID, getActiveTrackData, setActiveTrack, type BuiltTrackData, type RawTrackJson } from '../../src/lib/track-data';
import { skipSuiteWithout } from '../lib/hosted-files';

skipSuiteWithout(`public/tracks/${DEFAULT_TRACK_ID}/track_data.json`);

setLc26OnRigidBody(false);
setActiveTrack(DEFAULT_TRACK_ID, JSON.parse(readFileSync(`public/tracks/${DEFAULT_TRACK_ID}/track_data.json`, 'utf8')) as RawTrackJson);
const track: BuiltTrackData = getActiveTrackData(1200);
const L = track.totalLengthM;

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(74)} ${detail}`);
  if (!ok) failures.push(name);
};

// The car, track and racecraft numbers the field works in, as the file writes them
const CAR_LEN_M = 5.0;
const CAR_WID_M = 1.95;
const PATH_STEP_S = 0.1;
const AVOID_RATE_MS = 4;
const PATH_SPREAD_MS = 1;
const PATH_SPREAD_LAT_MS = 0.25;
const PATH_TRACK_LAG_S = 0.35;
const MAX_PATH_STEPS = 64;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const wrapHalf = (d: number, len: number) => ((((d + len / 2) % len) + len) % len) - len / 2;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Field = any;
type Car = any;

function makeDrivers(n: number): AiDriverDef[] {
  const out = AI_DRIVERS.slice(0, n);
  const palette = ['#52e252', '#ff87bc', '#6692ff', '#ffd700', '#c0c0c0', '#00a19c', '#9b0000'];
  for (let i = out.length; i < n; i++) {
    out.push({ code: `A${String(i + 1).padStart(2, '0')}`, teamColorHex: palette[i % palette.length], pace: 0.947 - 0.002 * (i - 4), aggression: ((i * 37) % 10) / 10 - 0.5 });
  }
  return out;
}

function makeField(cars: number, seed: number): { field: AiOpponentField; f: Field } {
  const player = vehicleModelSpec('lc26').createSim(track, null);
  const env = new TrackEnvironment(track, { ...DEFAULT_SESSION_CONDITIONS });
  const field = new AiOpponentField(track, player, makeDrivers(cars - 1), env, { skill: 75, seed, learning: false, trackId: DEFAULT_TRACK_ID });
  field.startRace(false);
  const f = field as Field;
  f.phase = 'racing';
  f.raceTimeS = 40;
  f.rollingFormation = false;
  f.predictShare = 1;
  f.playerMarginNowM = DEFAULT_RACECRAFT.playerMarginM;
  player.aiAutopilot = false;
  return { field, f };
}

/** Puts the field down as a pack from `baseS`, `gapM` apart, spread across the road */
function placePack(f: Field, baseS: number, gapM: number, speedMs = 40, yaw = false): void {
  for (let i = 0; i < f.cars.length; i++) {
    const c = f.cars[i];
    const s = ((baseS + i * gapM) % L + L) % L;
    const lineHere = aiLineOffsetM(track.getSampleAtDistance(s), c.sim.racingLineId);
    c.sim.teleportToDistance(s, speedMs - i * 0.9, lineHere + ((i % 3) - 1) * 1.9);
    if (yaw && c.sim.worldQuaternion) {
      // A car at an angle to the road: the room beside it grows with |sin Δheading| (`yawRoomM`)
      const a = ((i % 5) - 2) * 0.08;
      const q = c.sim.worldQuaternion;
      const s2 = Math.sin(a / 2);
      const c2 = Math.cos(a / 2);
      const { x, y, z, w } = q;
      q.x = x * c2 + z * s2;
      q.y = y * c2 + w * s2;
      q.z = z * c2 - x * s2;
      q.w = w * c2 - y * s2;
    }
    c.startLaneM = null;
    c.biasM = ((i % 3) - 1) * 0.6;
    c.biasTargetM = (((i + 1) % 3) - 1) * 1.2;
    c.biasRateMs = 2.2;
  }
}

// ---- The path check as it ran before the tick buffers: every car in the field, in the field's order
const refBuf = createTrackSampleBuffer();
function referencePathCheck(f: Field, car: Car, biasTarget: number, biasRate: number, half: number, line: number): { capMs: number; biasM: number | null; rateMs: number | null } {
  const me = car.sim;
  const rc = f.rc;
  const wary = car.ai === null && rc.autopilotRacecraft >= 2;
  const steps = Math.min(MAX_PATH_STEPS, Math.max(1, Math.round(rc.predictS / PATH_STEP_S)));
  const meS = me.sMeters;
  const meN = me.lateralOffsetM;
  const meV = Math.max(0, me.vxMs);
  const meA = (me.telemetry.longitudinalG ?? 0) * 9.81;
  const sampleAt = (s: number) => f.sampleInto(s, refBuf);
  let capMs = Infinity;
  let biasM: number | null = null;
  let rateMs: number | null = null;
  let near = false;
  for (const o of f.cars) {
    if (o === car || f.offRoad(o)) continue;
    const ds = wrapHalf(o.sim.sMeters - meS, L);
    if (ds > -30 && ds < 60 + meV * rc.predictS) near = true;
  }
  if (!near) return { capMs, biasM, rateMs };
  const pathS = new Float64Array(steps);
  const pathLine = new Float64Array(steps);
  for (let k = 1; k <= steps; k++) {
    const t = k * PATH_STEP_S;
    const s = travelM(meV, meA, t);
    pathS[k - 1] = s;
    pathLine[k - 1] = aiLineOffsetM(sampleAt((meS + s) % L), me.racingLineId) - line;
  }
  const meLat = f.lateralSpeedMs(me);
  const myN = (k: number, b0: number, b1: number) => {
    const t = k * PATH_STEP_S;
    const planned = meN + pathLine[k - 1] + clamp(b1 - b0, -biasRate * t, biasRate * t);
    return planned + (meN + meLat * t - planned) * Math.exp(-t / PATH_TRACK_LAG_S);
  };
  for (const o of f.cars) {
    if (o === car || f.offRoad(o) || f.isHazard(o)) continue;
    const os = o.sim;
    const dsNow = wrapHalf(os.sMeters - meS, L);
    if (dsNow < -30 || dsNow > 60 + meV * rc.predictS) continue;
    const human = f.humanDriven(o);
    const lenGap = CAR_LEN_M + 0.6 + (human ? f.playerMarginNowM : 0);
    const besideNow = Math.abs(dsNow) < lenGap;
    const widGap = CAR_WID_M + 0.2 + (human ? 0.5 * f.playerMarginNowM : 0) + (besideNow && rc.yawMargin > 0 ? rc.yawMargin * (CAR_LEN_M - CAR_WID_M) * Math.abs(Math.sin(f.worldHeading(os) - f.worldHeading(me))) : 0);
    const keepsRules = !human && !wary && !(car.isPlayer && !f.pilotRacing(car));
    if (keepsRules && Math.abs(dsNow) < lenGap && Math.abs(os.lateralOffsetM - meN) < widGap) continue;
    const oV = Math.max(0, os.vxMs);
    const oA = (os.telemetry.longitudinalG ?? 0) * 9.81;
    const oLat = human ? f.lateralSpeedMs(os) : 0;
    const oLine0 = human ? 0 : aiLineOffsetM(sampleAt(os.sMeters), os.racingLineId);
    const spreadS = human ? PATH_SPREAD_MS : 0;
    const spreadN = human ? PATH_SPREAD_LAT_MS : 0;
    const away = Math.sign(meN - os.lateralOffsetM) || 1;
    const conflictAt = (b1: number): { k: number; need: number } | null => {
      let first = 0;
      let need = 0;
      for (let k = 1; k <= steps; k++) {
        const t = k * PATH_STEP_S;
        const dsT = dsNow + travelM(oV, oA, t) - pathS[k - 1];
        if (Math.abs(dsT) >= lenGap + spreadS * t) continue;
        const oMove = !human && rc.predictAiLat > 0 ? rc.predictAiLat * f.predictShare * clamp(o.biasTargetM - o.biasM, -o.biasRateMs * t, o.biasRateMs * t) : 0;
        let oN: number;
        if (human) {
          oN = os.lateralOffsetM + oLat * Math.min(t, 0.5);
        } else {
          const oSample = sampleAt((os.sMeters + travelM(oV, oA, t)) % L);
          const oLineT = aiLineOffsetM(oSample, os.racingLineId);
          const oEdge = Math.max(2, oSample.width / 2 - 0.5, Math.abs(oLineT));
          const rawON = os.lateralOffsetM + oLineT - oLine0 + oMove;
          oN = clamp(rawON, Math.min(-oEdge, os.lateralOffsetM), Math.max(oEdge, os.lateralOffsetM));
        }
        const short = widGap + spreadN * t - away * (myN(k, car.biasM, b1) - oN);
        if (short > 0) {
          if (!first) first = k;
          need = Math.max(need, short);
        }
      }
      return first ? { k: first, need } : null;
    };
    const hit = conflictAt(biasM ?? biasTarget);
    if (!hit) continue;
    if (dsNow >= lenGap) {
      capMs = Math.min(capMs, followCapMs(os, dsNow - CAR_LEN_M - (human ? f.playerMarginNowM : 0), rc, f.followStopDecelMs2, f.dryFollowStopDecelMs2));
    } else if (dsNow > -lenGap) {
      if (keepsRules && rc.pathSidePlayerOnly) continue;
      let want: number = (biasM ?? biasTarget) + away * (hit.need + 0.1);
      const hold = meN - line;
      if ((human || wary) && away * (meN - os.lateralOffsetM) < widGap + 1.5 && away * (hold - want) > 0) want = hold;
      const inTime = Math.abs(want - car.biasM) <= AVOID_RATE_MS * hit.k * PATH_STEP_S + 0.3;
      const onRoad = Math.abs(line + want) <= half;
      if (onRoad) {
        biasM = want;
        rateMs = AVOID_RATE_MS;
      }
      if ((!onRoad || !inTime) && dsNow > (human || wary ? -0.5 * CAR_LEN_M : 0)) {
        capMs = Math.min(capMs, oV - clamp(1.5 * Math.max(0, CAR_LEN_M + 0.5 - dsNow), 1.5, 5));
      }
    } else if (!conflictAt(car.biasM)) {
      biasM = car.biasM;
    }
  }
  return { capMs, biasM, rateMs };
}

// ---- 1. The tick's buffers hold the numbers they stand in for ----------------------------------
{
  const { f } = makeField(14, 21);
  placePack(f, 1265, 4.5, 42, true);
  f.precomputeTrafficTick(L);
  const buf = createTrackSampleBuffer();
  const steps = f.tickSteps as number;
  let bad = '';
  for (const c of f.cars) {
    const i = c.tickSlot as number;
    const sim = c.sim;
    const want = (name: string, got: number, expect: number) => {
      if (!bad && !Object.is(got, expect)) bad = `${c.code} ${name}: ${got} vs ${expect}`;
    };
    want('heading', f.tickHeading[i], f.rc.yawMargin > 0 ? f.worldHeading(sim) : 0);
    want('speed', f.tickV[i], Math.max(0, sim.vxMs));
    if (f.tickHasPath[i] === 1) {
      want('lateral speed', f.tickLatSpeed[i], f.lateralSpeedMs(sim));
      want('line here', f.tickLine0[i], aiLineOffsetM(f.sampleInto(sim.sMeters, buf), sim.racingLineId));
      const a = (sim.telemetry.longitudinalG ?? 0) * 9.81;
      const v = Math.max(0, sim.vxMs);
      for (let k = 1; k <= steps; k++) {
        const travel = travelM(v, a, k * PATH_STEP_S);
        const sample = f.sampleInto((sim.sMeters + travel) % L, buf);
        const lineT = aiLineOffsetM(sample, sim.racingLineId);
        want(`travel ${k}`, f.tickStepTravel[i * MAX_PATH_STEPS + k - 1], travel);
        want(`line ${k}`, f.tickStepLine[i * MAX_PATH_STEPS + k - 1], lineT);
        want(`edge ${k}`, f.tickStepEdge[i * MAX_PATH_STEPS + k - 1], Math.max(2, sample.width / 2 - 0.5, Math.abs(lineT)));
      }
    }
  }
  const inOrder = (() => {
    for (let i = 1; i < f.tickOrderBuf.length; i++) if (f.tickS[i] < f.tickS[i - 1]) return false;
    return f.tickOrderBuf.length === f.cars.length && f.cars.every((c: Car) => f.tickOrderBuf[c.tickSlot] === c);
  })();
  check('the tick holds every car once, in lap order', inOrder, `${f.tickOrderBuf.length} cars, ${steps} path steps`);
  check('every number in the tick matches the call it stands in for', bad === '', bad || `14 cars × ${steps} steps, bit for bit`);
}

// ---- 2. The path check returns exactly what the whole-field check returned ----------------------
{
  const scenarios: { name: string; baseS: number; gapM: number; yaw: boolean; human: boolean; speedMs: number }[] = [
    { name: 'a pack through a corner', baseS: 1265, gapM: 4.5, yaw: false, human: false, speedMs: 38 },
    { name: 'a pack across Start/Finish', baseS: L - 18, gapM: 4.5, yaw: false, human: false, speedMs: 44 },
    { name: 'a pack of cars at an angle', baseS: 420, gapM: 3.6, yaw: true, human: false, speedMs: 30 },
    { name: "a human's car in the pack", baseS: 860, gapM: 4.0, yaw: true, human: true, speedMs: 36 },
    { name: 'a field spread right out', baseS: 0, gapM: L / 14, yaw: false, human: false, speedMs: 60 },
  ];
  for (const sc of scenarios) {
    const { f } = makeField(14, 31);
    f.cars.find((c: Car) => c.isPlayer).sim.aiAutopilot = !sc.human;
    placePack(f, sc.baseS, sc.gapM, sc.speedMs, sc.yaw);
    f.precomputeTrafficTick(L);
    let worst = '';
    let checked = 0;
    for (const c of f.cars) {
      const sample = track.getSampleAtDistance(c.sim.sMeters);
      const line = aiLineOffsetM(sample, c.sim.racingLineId);
      const half = sample.width / 2 - 1.2;
      const got = f.pathCheck(c, c.biasTargetM, 2.2, half, line);
      const snap = { capMs: got.capMs, biasM: got.biasM, rateMs: got.rateMs };
      const want = referencePathCheck(f, c, c.biasTargetM, 2.2, half, line);
      checked++;
      if (!worst && !(Object.is(snap.capMs, want.capMs) && Object.is(snap.biasM, want.biasM) && Object.is(snap.rateMs, want.rateMs))) {
        worst = `${c.code}: got ${JSON.stringify(snap)} want ${JSON.stringify(want)}`;
      }
    }
    f.tickFilled = false;
    check(`the path check matches the whole-field check (${sc.name})`, worst === '', worst || `${checked} cars, bit for bit`);
  }
}

// ---- 3. Alongside, and its hysteresis, survive the narrowed window ------------------------------
{
  const { f } = makeField(10, 5);
  /** Which cars each car counts as alongside, worked out over the whole field the way it always was */
  const referenceAlongside = (prev: Map<string, Map<string, boolean>>): Map<string, Map<string, boolean>> => {
    const out = new Map<string, Map<string, boolean>>();
    for (const car of f.cars) {
      const me = car.sim;
      const mine = new Map<string, boolean>(prev.get(car.id) ?? []);
      for (const other of f.cars) {
        if (other === car || f.offRoad(other)) continue;
        const ds = wrapHalf(other.sim.sMeters - me.sMeters, L);
        const dLat = other.sim.lateralOffsetM - me.lateralOffsetM;
        mine.set(other.id, overlapNow(mine.get(other.id) ?? false, ds, dLat, CAR_LEN_M, CAR_WID_M));
      }
      out.set(car.id, mine);
    }
    return out;
  };
  const snapshot = (): Map<string, Map<string, boolean>> => {
    const out = new Map<string, Map<string, boolean>>();
    for (const car of f.cars) out.set(car.id, new Map<string, boolean>(car.craft.alongside));
    return out;
  };
  const sameAs = (ref: Map<string, Map<string, boolean>>): string => {
    for (const car of f.cars) {
      const mine = car.craft.alongside as Map<string, boolean>;
      const want = ref.get(car.id) as Map<string, boolean>;
      for (const [id, v] of want) {
        const got = mine.get(id) ?? false;
        if (got !== v) return `${car.code} vs ${id}: ${got} want ${v}`;
      }
      for (const [id, v] of mine) if (v && !want.get(id)) return `${car.code} vs ${id}: alongside, want not`;
    }
    return '';
  };

  // Side by side, then drawn apart a little at a time: the hysteresis band is where the two answers differ
  let ref = new Map<string, Map<string, boolean>>();
  let bad = '';
  const a = f.cars[1];
  const b = f.cars[2];
  for (let tick = 0; tick < 24 && !bad; tick++) {
    for (let i = 0; i < f.cars.length; i++) f.cars[i].sim.teleportToDistance((300 + i * 160) % L, 45, 0);
    const gap = tick * 0.3;
    a.sim.teleportToDistance(600, 45, -1.2);
    b.sim.teleportToDistance(600 + gap, 45, 1.2);
    ref = referenceAlongside(ref);
    f.planTraffic(1 / 125);
    bad = sameAs(ref);
    ref = snapshot();
  }
  check('alongside, and its hysteresis, match the whole-field pass as two cars draw apart', bad === '', bad || '24 ticks, 10 cars');

  // A car that leaves the stretch the rules look over, and comes back beside us
  a.sim.teleportToDistance(600, 45, -1.2);
  b.sim.teleportToDistance(600.5, 45, 1.2);
  f.planTraffic(1 / 125);
  const wasAlongside = a.craft.alongside.get(b.id) === true;
  b.sim.teleportToDistance((600 + 0.45 * L) % L, 45, 1.2);
  f.planTraffic(1 / 125);
  const goneWhileAway = a.craft.alongside.get(b.id) !== true;
  b.sim.teleportToDistance(602.8, 45, 1.2);
  f.planTraffic(1 / 125);
  // 2.8 m apart is inside the band a car has to be in to *start* being alongside, so it is alongside again;
  // what must not happen is the old answer being remembered while it was away
  const backAgain = a.craft.alongside.get(b.id) === true;
  check('a car that leaves the stretch is no longer alongside, and starts over on its return', wasAlongside && goneWhileAway && backAgain, `${wasAlongside}/${goneWhileAway}/${backAgain}`);
}

// ---- 3b. The stretch the traffic rules skip past can hold nothing they would have acted on -------
{
  const { f } = makeField(16, 77);
  let outside = 0;
  let caught = '';
  for (let round = 0; round < 6 && !caught; round++) {
    for (let i = 0; i < f.cars.length; i++) {
      const c = f.cars[i];
      const s = (i * (L / 16) + round * 37.5) % L;
      c.sim.teleportToDistance(s, 20 + ((i * 13 + round * 7) % 60), ((i % 5) - 2) * 1.4);
    }
    f.precomputeTrafficTick(L);
    for (const car of f.cars) {
      const me = car.sim;
      // The stretch `planTraffic` looks over for this car
      const aheadSpan = Math.max(90, 40 + me.vxMs * 3);
      const behindSpan = Math.max(110, f.rc.defendLookM);
      for (const other of f.cars) {
        if (other === car || f.offRoad(other)) continue;
        const ds = wrapHalf(other.sim.sMeters - me.sMeters, L);
        if (ds <= aheadSpan && ds >= -behindSpan) continue;
        outside++;
        const dLat = other.sim.lateralOffsetM - me.lateralOffsetM;
        // Every rule in the loop, in turn: none of them may be true out here
        const fires =
          (ds > -CAR_LEN_M && ds < 40 + me.vxMs * 3) || // a hazard to go round
          Math.abs(ds) < CAR_LEN_M + 1.5 || // room beside, and being squeezed
          (ds > 0.5 && ds < CAR_LEN_M * 1.1) || // alongside with its nose ahead
          (ds > 0 && ds < 90) || // the car ahead, and a pass under way
          (ds < -CAR_LEN_M && ds > -f.rc.defendLookM) || // a car closing from behind
          (ds < 0 && ds > -26) || // a rival right behind
          (ds < 0 && ds > -110) || // a car a lap up coming by
          (ds > 0 && ds < 80) || // a car in our path
          overlapNow(true, ds, dLat, CAR_LEN_M, CAR_WID_M); // ... or alongside, even having been
        if (fires) caught = `${car.code} vs ${other.code} at ds=${ds.toFixed(1)}`;
      }
    }
  }
  check('nothing the traffic rules look for lies outside the stretch they walk', caught === '', caught || `${outside} pairs skipped over 6 layouts`);
}

// ---- 3c. Whether a car is a hazard is still settled for the whole field, near anybody or not -----
{
  const { f } = makeField(12, 91);
  // Spread right out, inside the first 40 s where `hazardNow` marks a car as having got going
  f.raceTimeS = 12;
  for (let i = 0; i < f.cars.length; i++) f.cars[i].sim.teleportToDistance((i * (L / 12)) % L, 55, 0);
  // (`update` marks the planning pass this way before it calls `planTraffic`)
  f.hazardMemoPass = ++f.hazardPasses;
  f.planTraffic(1 / 125);
  f.hazardMemoPass = 0;
  const pass = f.hazardPasses as number;
  const missed = f.cars.filter((c: Car) => !f.offRoad(c) && c.hazardPass !== pass).map((c: Car) => c.code);
  check('every car on the road is asked whether it is a hazard, near anybody or not', missed.length === 0, missed.length ? `not asked: ${missed.join(', ')}` : `${f.cars.length} cars, pass ${pass}`);
}

// ---- 4. What the circuit is sampled for ---------------------------------------------------------
function samplesFor(cars: number, packed: boolean): { path: number; yellow: number; blue: number } {
  const { f } = makeField(cars, 7);
  placePack(f, L - 25, packed ? 3.5 : L / cars, 50);
  let calls = 0;
  const real = f.sampleInto.bind(f);
  f.sampleInto = (s: number, out: unknown) => {
    calls++;
    return real(s, out);
  };
  calls = 0;
  f.precomputeTrafficTick(L);
  for (const c of f.cars) f.pathCheck(c, c.biasTargetM, 2.2, 5.0, f.tickLine0[c.tickSlot]);
  const path = calls;
  f.tickFilled = false;
  calls = 0;
  f.judgeYellowPasses(1 / 125);
  const yellow = calls;
  calls = 0;
  f.judgeBlueFlags(1 / 125);
  const blue = calls;
  return { path, yellow, blue };
}
{
  const K = Math.round(DEFAULT_RACECRAFT.predictS / PATH_STEP_S);
  const packed12 = samplesFor(12, true);
  const packed20 = samplesFor(20, true);
  const spread20 = samplesFor(20, false);
  check('a 12-car pack samples the circuit O(N × K) times', packed12.path > 0 && packed12.path <= 12 * (K + 1), `${packed12.path} calls (at most ${12 * (K + 1)})`);
  check(
    'a 20-car pack costs the same per car as a 12-car one',
    packed20.path <= 20 * (K + 1) && Math.abs(packed20.path / 20 - packed12.path / 12) < 0.1,
    `${packed20.path} calls, ${(packed20.path / 20).toFixed(1)}/car against ${(packed12.path / 12).toFixed(1)}/car`
  );
  check('a field with nobody near anybody samples nothing', spread20.path === 0, `${spread20.path} calls`);
  check('the yellow-pass judge samples nothing under a green flag', packed12.yellow === 0, `${packed12.yellow} calls`);
  check('the blue-flag judge samples nothing with nobody a lap up', packed12.blue === 0, `${packed12.blue} calls`);
}

// ---- 5. The flag judges still make the same calls -----------------------------------------------
{
  const DT = 1 / 125;
  const yj = new YellowPassJudge();
  const car: PassCar = { code: 'VER', distM: 1005, exempt: false, gone: false };
  const cars = [car];
  let ev = yj.update(DT, 1000, cars, 0, true);
  check('green flag: no calls, and the car ahead remembered', ev.length === 0 && !yj.hasOrders);

  ev = yj.update(DT, 1010, cars, 1, true);
  check('a pass under yellow is ordered back straight away', ev.length === 1 && ev[0].kind === 'order' && ev[0].code === 'VER' && !ev[0].double && yj.hasOrders, JSON.stringify(ev));

  let returned: YellowPassEvent | null = null;
  for (let i = 0; i < Math.ceil((RETURNED_HOLD_S + 0.1) / DT); i++) {
    for (const e of yj.update(DT, 1005 - RETURNED_GAP_M - 0.5, cars, 0, true)) if (e.kind === 'returned') returned = e;
  }
  check('the place handed back clears the order, even once the yellow is gone', returned !== null && !yj.hasOrders);

  yj.reset();
  yj.update(DT, 1000, cars, 0, true);
  yj.update(DT, 1010, cars, 2, true);
  let penalty: YellowPassEvent | null = null;
  for (let i = 0; i < Math.ceil((PASS_MONITOR_S + GIVE_BACK_S + 0.2) / DT); i++) {
    for (const e of yj.update(DT, 1010, cars, 2, true)) if (e.kind === 'penalty') penalty = e;
  }
  check('a double-yellow pass never handed back is a 10 s penalty', penalty !== null && penalty.seconds === DOUBLE_YELLOW_PASS_PENALTY_S, JSON.stringify(penalty));

  yj.reset();
  yj.update(DT, 1000, cars, 0, true);
  yj.update(DT, 1010, cars, 1, true);
  car.gone = true;
  let dropped: YellowPassEvent | null = null;
  for (const e of yj.update(DT, 1010, cars, 1, true)) if (e.kind === 'dropped') dropped = e;
  check('a car out of the race drops the order against it', dropped !== null && !yj.hasOrders, JSON.stringify(dropped));
  car.gone = false;

  const bf = new BlueFlagJudge();
  const lapper: BlueFlagCar = { code: 'HAM', distM: 1000 + 0.6 * L, behindM: 30, speedMs: 60, exempt: false };
  const bfCars = [lapper];
  const bfEvents: BlueFlagEvent[] = [];
  for (let i = 0; i < Math.ceil((BLUE_FLAG_PENALTY_S + 0.1) / DT); i++) {
    for (const e of bf.update(DT, 1000, L, bfCars, true)) bfEvents.push({ ...e });
  }
  check(
    'the blue flag warns, then penalises, at the moments it always did',
    bfEvents.length === 2 && bfEvents[0].kind === 'warning' && bfEvents[1].kind === 'penalty' && bfEvents[1].seconds === BLUE_FLAG_PENALTY_SECONDS && bf.active?.warned === true,
    JSON.stringify(bfEvents)
  );
  lapper.behindM = L - (BLUE_FLAG_PASSED_M + 1);
  bf.update(DT, 1000, L, bfCars, true);
  check('the blue flag clears the moment the lapping car is by', bf.active === null);
  bf.update(DT, 1000, L, [], false);
  check('a car that is no longer racing clears the judge', bf.active === null);

  check(
    'the flag thresholds are unchanged',
    YELLOW_PASS_PENALTY_S === 5 && BLUE_FLAG_SHOW_S === 1.2 && BLUE_FLAG_SHOW_M === 90 && BLUE_FLAG_CLEAR_S === 1.8 && BLUE_FLAG_CLEAR_M === 125 && BLUE_FLAG_WARN_S === 6 && BLUE_FLAG_REPEAT_PENALTY_S === 10
  );
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('\nAll AI traffic checks passed: the tick buffers and the neighbour window race as the whole-field code did.');
