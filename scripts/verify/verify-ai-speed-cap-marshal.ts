/**
 * Targeted speed-cap guards and rejoining marshal timeout verification:
 *   npx tsx scripts/verify/verify-ai-speed-cap-marshal.ts
 *
 * Verifies:
 *  1. `planTraffic` overtake-abort never raises `speedCap` above earlier `followCapMs` or sandwich-yield limits.
 *  2. `AiCarControl` closes the `rejoining` stuck dead-zone (1.5..20 m/s) so crawling cars set `needsMarshal = true`
 *     within the bounded timeout window while normal rejoins transition cleanly back to `racing`.
 *  3. `AiOpponentField.recoverStuckCars` executes the marshal teleport for a `rejoining` car when
 *     `ctl.needsMarshal && clearBehind(car)` is true.
 *  4. Hazards: a car behind a stopped one it isn't clear of gets no speed floor over it (it arrived 6 m/s faster than
 *     the hazard), hazards abreast are passed through the gap between them all (`hazardGapLine`), and driven: it stops
 *     short of a stopped car it has no room to steer round and is set down beside it, and threads two stopped abreast.
 *  5. Room alongside: the line the planner asks for beside a human's car, level or overlapped, through a corner.
 */
import { existsSync, readFileSync } from 'node:fs';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { AiCarControl } from '../../src/lib/sim/ai-car-control';
import { AiOpponentField, aiDriversFor } from '../../src/lib/sim/ai-opponents';
import { hazardGapLine, hazardLine } from '../../src/lib/sim/ai-racecraft';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { aiLineOffsetM } from '../../src/lib/sim/speed-profile';
import { TrackEnvironment } from '../../src/lib/sim/track-environment';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};

// ---- 1. AiCarControl rejoining stuck dead-zone tests (pure unit tests, always run)
console.log('== AiCarControl rejoining marshal timeout');
{
  const at = (vxMs: number) => ({
    vxMs,
    vyMs: 0,
    yawRateRadS: 0,
    roadYawRateRadS: 0,
    headingErrRad: 0,
    lateralM: 0,
    steer: 0,
    throttle: 0,
    brake: 0,
  });
  const dt = 1 / 60;

  const enterRejoining = (): AiCarControl => {
    const ctl = new AiCarControl();
    ctl.stall();
    // Wait past MIN_STOP_S (1.2 s) with clear road behind to enter 'rejoining'
    for (let i = 0; i < 80; i++) ctl.update(dt, at(0), true);
    return ctl;
  };

  // 1a. Crawling at 3 m/s (between old 1.5 m/s threshold and 8 m/s crawl threshold) -> needsMarshal within MARSHAL_AFTER_S (9 s)
  {
    const ctl = enterRejoining();
    const entered = ctl.mode === 'rejoining';
    for (let i = 0; i < 60 * 9.5; i++) ctl.update(dt, at(3), false);
    check(
      'rejoining car crawling at 3 m/s sets needsMarshal within MARSHAL_AFTER_S',
      entered && ctl.mode === 'rejoining' && ctl.needsMarshal,
      `mode=${ctl.mode}, needsMarshal=${ctl.needsMarshal}`
    );
  }

  // 1b. Crawling at 12 m/s (above 8 m/s, below 20 m/s racing exit) -> needsMarshal within REJOIN_RAMP_S + MARSHAL_AFTER_S (14 s)
  {
    const ctl = enterRejoining();
    for (let i = 0; i < 60 * 14.5; i++) ctl.update(dt, at(12), false);
    check(
      'rejoining car crawling at 12 m/s sets needsMarshal within bounded timeout',
      ctl.mode === 'rejoining' && ctl.needsMarshal,
      `mode=${ctl.mode}, needsMarshal=${ctl.needsMarshal}`
    );
  }

  // 1c. Crawling at 19 m/s (just below 20 m/s racing exit) -> needsMarshal within 14.5 s
  {
    const ctl = enterRejoining();
    for (let i = 0; i < 60 * 14.5; i++) ctl.update(dt, at(19), false);
    check(
      'rejoining car crawling at 19 m/s sets needsMarshal within bounded timeout',
      ctl.mode === 'rejoining' && ctl.needsMarshal,
      `mode=${ctl.mode}, needsMarshal=${ctl.needsMarshal}`
    );
  }

  // 1d. Normal rejoin accelerating past 20 m/s within 6 s -> returns to racing with needsMarshal = false
  {
    const ctl = enterRejoining();
    for (let i = 0; i < 60 * 6; i++) {
      const v = Math.min(28, 2 + (i / 60) * 5);
      ctl.update(dt, at(v), false);
    }
    check(
      'normal rejoin reaching > 20 m/s returns to racing without marshal call',
      ctl.mode === 'racing' && !ctl.needsMarshal,
      `mode=${ctl.mode}, needsMarshal=${ctl.needsMarshal}`
    );
  }
}

// ---- Hazards abreast (`hazardGapLine`, pure)
console.log('\n== hazardGapLine');
{
  const one = hazardGapLine([{ latM: -2, halfM: 2.5 }], 6, 1.95);
  const single = hazardLine(-2, 2.5, 6, 1.95);
  check('one hazard alone is hazardLine\'s answer', !!one && !!single && one.latM === single.latM && one.roomM === single.roomM);
  // Two stopped cars at ±2.6 m on a road of ±5.7 m (half-widths 1.375): 2.45 m between them, 1.7 m outside each
  const between = hazardGapLine([{ latM: -2.6, halfM: 1.375 }, { latM: 2.6, halfM: 1.375 }], 5.7, 1.95, 3);
  check('two cars with a car\'s width between them are passed between, clear of both', !!between && Math.abs(between.latM) < 0.1 && Math.abs(between.roomM - 2.45) < 1e-9, between ? `line ${between.latM.toFixed(2)} m, ${between.roomM.toFixed(2)} m of room` : 'blocked');
  // The nearest alone (at −2.6 m) has 6.9 m on its right: its line runs into the other car
  const alone = hazardLine(-2.6, 1.375, 5.7, 1.95, 3);
  check('(the nearest alone would be passed into the other)', !!alone && alone.latM + 0.975 > 2.6 - 1.375, alone ? `its line ${alone.latM.toFixed(2)} m` : '');
  check('two that leave no car\'s width anywhere block the road', hazardGapLine([{ latM: -2, halfM: 2.6 }, { latM: 3, halfM: 2.6 }], 5.7, 1.95) === null);
  const side = hazardGapLine([{ latM: -3.5, halfM: 1.375 }, { latM: -0.9, halfM: 1.375 }], 5.7, 1.95, -4);
  check('two on one side are passed on the other, clear of the nearer', !!side && side.latM >= 0.475 + 0.975 + 0.8 - 1e-9 && Math.abs(side.roomM - 5.225) < 1e-9, side ? `line ${side.latM.toFixed(2)} m, ${side.roomM.toFixed(2)} m of room` : 'blocked');
}

// ---- 2. AiOpponentField planTraffic & recoverStuckCars tests
const trackId = 'rwanda_official_short';
const trackFile = `public/tracks/${trackId}/track_data.json`;
if (!existsSync(trackFile)) {
  console.log(`SKIP  ${trackFile} is not here (hosted asset)`);
} else {
  setActiveTrack(trackId, JSON.parse(readFileSync(trackFile, 'utf8')) as RawTrackJson);
  const track = getActiveTrackData(1200);

  type FieldCar = {
    id: number;
    isPlayer: boolean;
    sim: SimulatorCar;
    ai: SimulatorCar | null;
    control: AiCarControl | null;
    launched: boolean;
    retired: boolean;
    removed: boolean;
    pitRun: unknown;
    startLaneM: number | null;
    biasM: number;
    biasVelMs: number;
    biasTargetM: number;
    retiredAtS: number;
    contact: boolean;
    clock: { distM: number; startDistM: number; lapsDone: number };
    craft: { passTargetId: number | null; passSide: number; passRetryId: number | null; passRetryAtS: number };
    stats: { stuckRecoveries: number; marshalRecoveries: number };
  };
  type FieldInner = {
    cars: FieldCar[];
    phase: string;
    raceTimeS: number;
    vsc: { _phase: string };
    rc: { predictS: number; sandwichMiddle: number; passCooldownS: number };
    planTraffic(dt: number): void;
    recoverStuckCars(dt: number): void;
    update(dt: number): void;
    incidents: { kind: string; impactMs?: number }[];
  };
  const CAR_LEN_M = 5.0;
  const CAR_WID_M = 1.95;
  const L = track.totalLengthM;
  const lineAt = (s: number) => aiLineOffsetM(track.getSampleAtDistance(((s % L) + L) % L), 'f1');
  const wrap = (d: number) => ((d + L * 1.5) % L) - L / 2;

  /** The player's car, then the AI cars */
  const byRole = (f: FieldInner): FieldCar[] => [f.cars.find((c) => c.isPlayer)!, ...f.cars.filter((c) => c.ai)];
  /** The field's own `predictS`, for the driven cases */
  let PREDICT_S = 0;
  const makeField = (nAi: number) => {
    const player = vehicleModelSpec('lc26').createSim(track, null);
    const field = new AiOpponentField(track, player, aiDriversFor(nAi), new TrackEnvironment(track), {
      skill: 80,
      seed: 7,
      learning: false,
      trackId,
    });
    field.startRace(true);
    const inner = field as unknown as FieldInner;
    inner.phase = 'racing';
    inner.raceTimeS = 60;
    // Disable predictive pathCheck so we isolate planTraffic's own caps cleanly
    PREDICT_S = inner.rc.predictS || PREDICT_S;
    inner.rc.predictS = 0;
    for (const c of inner.cars) {
      c.launched = true;
      c.startLaneM = null;
      c.clock.lapsDone = 1;
    }
    return inner;
  };

  const place = (car: FieldCar, s: number, v: number, lat: number) => {
    car.sim.teleportToDistance(s, v, lat);
    car.sim.lateralOffsetM = lat;
    car.clock.distM = s + track.totalLengthM;
    car.clock.startDistM = 0;
  };

  // Straight section around s = 400 m on rwanda_official_short
  const S_BASE = 400;

  console.log('\n== planTraffic overtake-abort monotonic speedCap');
  {
    // 2a. Follow cap preserved on overtake abort (under yellow/VSC noPass, close behind slower car)
    const f = makeField(2);
    const [player, ai0, ai1] = f.cars;
    // Move player far away
    place(player, S_BASE + 900, 50, 0);
    // ai1 ahead at 30 m/s, braking hard (-3.5 g) 8 m ahead (> CAR_LEN_M + 1.5 so targetLat stays null and
    // ai0 enters the overtake-abort branch). followCapMs is strictly tighter than the bare abort formula (>= 26 m/s).
    place(ai1, S_BASE + 8, 30, 0);
    ai1.sim.telemetry.longitudinalG = -3.5;
    place(ai0, S_BASE, 55, 0);
    // Force overtake-abort else branch via passCooldown on ai1
    f.rc.passCooldownS = 10;
    ai0.craft.passRetryId = ai1.id;
    ai0.craft.passRetryAtS = f.raceTimeS + 10;

    f.planTraffic(1 / 120);
    const cap = ai0.sim.aiSpeedCapMs ?? Infinity;
    // The bare abort formula would have been: 30 + Math.max(-4, (8 - followGap) * 0.5) >= 26 m/s.
    // With ai1 braking at -3.5 g (~34.3 m/s²) and 2.5 m nose-to-tail gap, followCapMs is strictly tighter (< 24 m/s).
    const abortFloor = 30 - 4;
    check(
      'overtake abort never raises speedCap above tighter followCapMs',
      cap < abortFloor - 1 && cap >= 0,
      `cap=${cap.toFixed(2)} m/s vs bare abort floor=${abortFloor.toFixed(2)} m/s`
    );
  }

  {
    // 2b. Sandwich-yield cap preserved on overtake abort
    const f = makeField(4);
    const [player, ai0, leftCar, rightCar, aheadCar] = f.cars;
    place(player, S_BASE + 900, 50, 0);
    // Flanking cars squeezing ai0 (lo > hi) moving at 22 m/s, with overlapM ~ 4 m -> sandwich cap <= 22 - 5 = 17 m/s
    place(leftCar, S_BASE + 1.5, 22, -2.0);
    place(rightCar, S_BASE + 1.5, 22, 2.0);
    // Car ahead at 35 m/s, 20 m ahead -> abort formula would give ~35 m/s, which is MUCH higher than 17 m/s!
    place(aheadCar, S_BASE + 20, 35, 0);
    place(ai0, S_BASE, 35, 0);
    // Ensure sandwich yield is active and ahead triggers abort branch (cooling down)
    f.rc.sandwichMiddle = 1;
    ai0.craft.passRetryId = aheadCar.id;
    ai0.craft.passRetryAtS = f.raceTimeS + 10;

    f.planTraffic(1 / 120);
    const cap = ai0.sim.aiSpeedCapMs ?? Infinity;
    // Sandwich-yield cap is at most 22 - 1.5 = 20.5 m/s (and ~17 m/s for full overlap)
    check(
      'overtake abort never raises speedCap above sandwich-yield cap',
      cap <= 20.5 && cap >= 0,
      `cap=${cap.toFixed(2)} m/s (sandwich cars at 22 m/s, ahead at 35 m/s)`
    );
  }

  console.log('\n== hazards: no speed floor behind one, a gap between two abreast');
  {
    // 4a. A stopped car on our line, 3 m bumper to bumper, ours behind it at 10 m/s on the same line: the cap was the
    // hazard's speed + 6 m/s whatever the gap ("not on the clear line yet: slow enough to stop short", then a floor)
    const behind = (dLat: number) => {
      const f = makeField(1);
      const [player, ai0] = byRole(f);
      place(player, S_BASE + CAR_LEN_M + 3, 0, 0);
      place(ai0, S_BASE, 10, dLat);
      f.planTraffic(1 / 120);
      return ai0.sim.aiSpeedCapMs ?? Infinity;
    };
    const onIt = behind(0);
    const half = behind(1.2);
    const clear = behind(3.2);
    check('3 m behind a stopped car, in line with it: capped to 2 m/s (a floor of 6 m/s over the hazard before)', onIt <= 2.05, `cap=${onIt.toFixed(2)} m/s`);
    check('half overlapped with it across the road: the same', half <= 2.05, `cap=${half.toFixed(2)} m/s`);
    check('clear of it across the road: it may creep past at 6 m/s or more', clear >= 6, `cap=${clear.toFixed(2)} m/s`);
  }
  {
    // 4b. Driven. The hazard is the player's car, stopped; a second one is a retired car beside it
    const drive = (opts: { hazS: number; hazLat: number | 'line'; secondLat?: number; startGapM: number; v0: number; seconds: number }) => {
      const f = makeField(opts.secondLat !== undefined ? 2 : 1);
      f.rc.predictS = PREDICT_S;
      const [player, ai0, ai1] = byRole(f);
      const placeAi = (car: FieldCar, s: number, v: number, lat: number) => {
        place(car, s, v, lat);
        car.biasM = lat - lineAt(s);
        car.biasVelMs = 0;
        car.sim.aiLineBiasM = car.biasM;
      };
      const hazLat = opts.hazLat === 'line' ? lineAt(opts.hazS) : opts.hazLat;
      place(player, opts.hazS, 0, hazLat);
      if (ai1 && opts.secondLat !== undefined) {
        placeAi(ai1, opts.hazS + 0.3, 0, opts.secondLat);
        ai1.retired = true;
        ai1.retiredAtS = f.raceTimeS + 1000;
        (ai1.control as AiCarControl).retire();
      }
      const s0 = opts.hazS - CAR_LEN_M - opts.startGapM;
      placeAi(ai0, s0, opts.v0, lineAt(s0));
      const out = { passedAtS: NaN, contacts: 0, impactMs: 0, minGapInLineM: Infinity, besideM: Infinity, marshalled: 0 };
      for (let t = 0; t < opts.seconds && Number.isNaN(out.passedAtS); t += 1 / 120) {
        f.update(1 / 120);
        for (const i of f.incidents) {
          if (i.kind !== 'contact') continue;
          out.contacts++;
          out.impactMs = Math.max(out.impactMs, i.impactMs ?? 0);
        }
        if (ai0.contact) out.contacts = Math.max(out.contacts, 1);
        const ds = wrap(player.sim.sMeters - ai0.sim.sMeters);
        const dLat = Math.abs(player.sim.lateralOffsetM - ai0.sim.lateralOffsetM);
        if (dLat < CAR_WID_M && ds > 0) out.minGapInLineM = Math.min(out.minGapInLineM, ds - CAR_LEN_M);
        if (Math.abs(ds) < CAR_LEN_M) out.besideM = Math.min(out.besideM, dLat);
        if (ds < -15) out.passedAtS = t;
      }
      out.marshalled = ai0.stats.marshalRecoveries;
      return out;
    };
    // 8 m behind a car stopped on the line, at 10 m/s: no room left to steer round it. It got by 0.25 m from its
    // corner at 5.9 m/s on the old floor; now it stops short, and the marshals set it down beside the hazard
    const close = drive({ hazS: 1900, hazLat: 'line', startGapM: 8, v0: 10, seconds: 40 });
    check('8 m behind a stopped car at 10 m/s: stops a metre short of it, no contact, set down beside it and past within 40 s',
      close.contacts === 0 && close.minGapInLineM > 0.8 && close.marshalled === 1 && close.passedAtS < 40 && close.besideM > CAR_WID_M + 0.4,
      `nearest in line ${close.minGapInLineM.toFixed(2)} m, ${close.besideM.toFixed(2)} m beside it, past after ${close.passedAtS.toFixed(1)} s, ${close.contacts} contact(s)`);
    // From 300 m at 70 m/s it is round a single stopped car with room, as before
    const far = drive({ hazS: 1900, hazLat: 'line', startGapM: 300, v0: 70, seconds: 25 });
    check('a stopped car on the line from 300 m at 70 m/s: passed with a car\'s width and a metre, no contact', far.contacts === 0 && far.besideM > CAR_WID_M + 1 && far.passedAtS < 10,
      `${far.besideM.toFixed(2)} m beside it, past after ${far.passedAtS.toFixed(1)} s`);
    // Two stopped abreast at ∓2.6 m on a 12 m road: 2.45 m between them. It passed the nearer on its roomier side, into
    // the other at 54 m/s
    for (const [a, b] of [[-2.6, 2.6], [2.6, -2.6]] as const) {
      const two = drive({ hazS: 3060, hazLat: a, secondLat: b, startGapM: 300, v0: 70, seconds: 30 });
      check(`two cars stopped abreast (${a} and ${b} m) from 300 m at 70 m/s: threaded or stopped for, never hit`, two.contacts === 0 && (Number.isNaN(two.passedAtS) || two.besideM > CAR_WID_M + 0.3),
        `${two.contacts} contact(s)${two.contacts ? ` at up to ${two.impactMs.toFixed(1)} m/s` : ''}, ${Number.isNaN(two.passedAtS) ? 'not past' : `past after ${two.passedAtS.toFixed(1)} s, ${two.besideM.toFixed(2)} m from the player's car`}`);
    }
  }

  console.log('\n== room alongside a human\'s car');
  {
    // 5. The line the planner asks for with the player's car alongside, 2.4 m off ours across the road (0.45 m between
    // the two), level or overlapped by 3 m either way, into the right-hander at 840 m and through it (where its line
    // leaves road on both sides: against the edge it has no room to give and backs out instead): a car's width and a
    // metre from it (centres 2.9 m + half the player's margin apart)
    let worst = Infinity;
    let worstAt = '';
    for (const s of [760, 800, 850]) {
      for (const side of [-1, 1]) {
        for (const ds of [-3, 0, 3]) {
          const f = makeField(1);
          const [player, ai0] = byRole(f);
          const lat = lineAt(s);
          place(ai0, s, 50, lat);
          ai0.biasM = 0;
          place(player, s + ds, 50, lat + side * 2.4);
          f.planTraffic(1 / 120);
          const sep = side * (player.sim.lateralOffsetM - (lat + ai0.biasTargetM));
          if (sep < worst) {
            worst = sep;
            worstAt = `${s} m, the player ${side > 0 ? 'right' : 'left'}, ${ds} m ahead`;
          }
        }
      }
    }
    check('beside the player\'s car (level, or 3 m ahead or behind) the planner asks for a car\'s width and a metre between centres at least', worst >= CAR_WID_M + 1, `least ${worst.toFixed(2)} m (${worstAt})`);
  }

  console.log('\n== recoverStuckCars marshal dispatch in rejoining mode');
  {
    const f = makeField(2);
    const [player, ai0, approaching] = f.cars;
    place(player, S_BASE + 900, 50, 0);
    place(ai0, S_BASE, 4, 5.0);
    const ctl = ai0.control as AiCarControl;
    ctl.stall();
    for (let i = 0; i < 80; i++) ctl.update(1 / 60, { vxMs: 0, vyMs: 0, yawRateRadS: 0, roadYawRateRadS: 0, headingErrRad: 0, lateralM: 5, steer: 0, throttle: 0, brake: 0 }, true);
    for (let i = 0; i < 60 * 10; i++) ctl.update(1 / 60, { vxMs: 4, vyMs: 0, yawRateRadS: 0, roadYawRateRadS: 0, headingErrRad: 0, lateralM: 5, steer: 0, throttle: 0, brake: 0 }, false);
    const readyForMarshal = ctl.mode === 'rejoining' && ctl.needsMarshal;

    // Approaching car 30 m behind at 50 m/s -> clearBehind is false, must wait
    place(approaching, S_BASE - 30, 50, 0);
    f.recoverStuckCars(1 / 60);
    const waited = ctl.needsMarshal && ai0.stats.marshalRecoveries === 0;

    // Clear the road behind -> must execute marshal teleport even though ctl.mode === 'rejoining'
    place(approaching, S_BASE + 500, 50, 0);
    f.recoverStuckCars(1 / 60);
    const dispatched = !ctl.needsMarshal && ai0.stats.marshalRecoveries === 1 && ctl.mode === 'rejoining';
    check(
      'recoverStuckCars dispatches marshal teleport for rejoining car when clear behind',
      readyForMarshal && waited && dispatched,
      `ready=${readyForMarshal}, waited=${waited}, dispatched=${dispatched}, recoveries=${ai0.stats.marshalRecoveries}`
    );
  }
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll AI speed-cap and marshal checks passed.');
if (failures.length) process.exit(1);
