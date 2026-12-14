/**
 * Long frames and the watches that time the driving (playtest, Dec 2026: +5 s after a freeze before a corner and at
 * the start):
 *   npx tsx scripts/verify/verify-frame-gap.ts
 *
 * The page's frame loop is played here as drive-session.ts runs it: each frame's raw time goes to `FrameGapGuard`
 * (frame-gap.ts), the watch gets the time clamped to the page's catch-up limit (0.25 s) and the guard's word on the
 * frame. Each of the four watches (jump start, a rolling start's speed, the pit lane's speeding call, track limits) is
 * run through one sequence twice: with a 0.5 s frame at the critical moment, where nothing may be called, and with
 * the same driving at steady 16 ms frames, where the call still comes. The frame loop itself is not run here.
 */
import { COOLDOWN_S, EPISODE_MAX_S, FrameGapGuard, type FrameGapState, SPEED_GRACE_S, TRACK_LIMITS_GRACE_S } from "../../src/lib/sim/frame-gap";
import { JumpStartWatch, RollingStartSpeedWatch, rollingStartLimitMs } from "../../src/lib/sim/race-start";
import { PitStopManager } from "../../src/lib/sim/pit/pit-stop";
import type { PitLaneModel } from "../../src/lib/sim/pit/pit-lane";
import { TrackLimitsMonitor, type TrackLimitsEvent, type TrackLimitsFrame } from "../../src/lib/sim/track-limits";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

const STEADY = 0.016;
/** The page's catch-up limit (drive-session.ts `MAX_FRAME_CATCH_UP_S`) */
const CLAMP = 0.25;
/** One frame of the page's loop: the guard on the raw time, the clamped time for the car and the watches */
const pageFrame = (guard: FrameGapGuard | null, rawS: number, hidden = false): { dtS: number; gap: FrameGapState | null } => ({
  dtS: Math.min(rawS, CLAMP),
  gap: guard ? guard.update(rawS, hidden) : null,
});
/** Frame times for `seconds` of steady frames */
const steady = (seconds: number): number[] => Array.from({ length: Math.round(seconds / STEADY) }, () => STEADY);

console.log("== The guard itself");
{
  const g = new FrameGapGuard();
  let s = g.update(STEADY);
  check("a steady frame holds nothing", !s.long && !s.speedHeld && !s.freezeGrace);
  s = g.update(0.09);
  check("a 90 ms frame is not a long frame", !s.long && !s.speedHeld);
  s = g.update(0.15);
  check("a 150 ms frame is long: the speed watches are held, no track-limits grace (not a freeze)", s.long && s.speedHeld && !s.freezeGrace);
  let heldS = 0;
  for (let i = 0; i < 200 && g.update(STEADY).speedHeld; i++) heldS += STEADY;
  check(`the speed watches stay held about ${SPEED_GRACE_S} s after it`, Math.abs(heldS - SPEED_GRACE_S) < 0.05, `${heldS.toFixed(2)} s`);

  const f = new FrameGapGuard();
  s = f.update(0.5);
  check("a 0.5 s frame is a freeze: both graces", s.long && s.speedHeld && s.freezeGrace);
  let graceS = 0;
  for (let i = 0; i < 200 && f.update(STEADY).freezeGrace; i++) graceS += STEADY;
  check(`the track-limits grace lasts about ${TRACK_LIMITS_GRACE_S} s`, Math.abs(graceS - TRACK_LIMITS_GRACE_S) < 0.05, `${graceS.toFixed(2)} s`);

  const h = new FrameGapGuard();
  s = h.update(5, true);
  check("a gap with the page hidden holds its own frame", s.long && s.speedHeld);
  s = h.update(STEADY);
  check("... and gives no grace after it", !s.speedHeld && !s.freezeGrace);

  // Freezes one after another cannot be strung into a standing grace
  const c = new FrameGapGuard();
  let graceTotal = 0;
  let t = 0;
  while (t < EPISODE_MAX_S + COOLDOWN_S - 0.5) {
    const st = c.update(0.3);
    t += 0.3;
    for (let i = 0; i < 12; i++) {
      const q = c.update(STEADY);
      t += STEADY;
      if (q.freezeGrace || q.speedHeld) graceTotal += STEADY;
    }
    void st;
  }
  check(`a freeze every half second: the grace ends ${EPISODE_MAX_S} s after the first`, graceTotal <= EPISODE_MAX_S && graceTotal > 1, `${graceTotal.toFixed(2)} s of grace in ${t.toFixed(1)} s`);
  for (let i = 0; i < 40; i++) c.update(STEADY);
  const after = c.update(0.5);
  check(`after the cool-down (${COOLDOWN_S} s) a freeze has its grace again`, after.freezeGrace && after.speedHeld);
  const nan = new FrameGapGuard().update(Number.NaN);
  check("a frame time that is not a number holds nothing", !nan.long && !nan.speedHeld);
}

// 1. The pit lane's speeding call: over the limit by more than 3 km/h for 0.4 s in the zone
console.log("\n== Pit lane speeding");
{
  const lane = { limitKmh: 80, boxes: [], besideLap: () => false, toEntryM: () => 0, entrySide: 1 } as unknown as PitLaneModel;
  // The driving: into the zone at 100 km/h (the freeze took the braking point), then braked down to the limit in 0.7 s
  const speedAt = (tS: number) => (tS < 0.5 ? 100 : Math.max(79, 100 - (tS - 0.5) * 30)) / 3.6;
  const run = (frames: number[], guarded: boolean) => {
    const pit = new PitStopManager(lane, "soft");
    const guard = guarded ? new FrameGapGuard() : null;
    let t = 0;
    let calls = 0;
    for (const raw of frames) {
      const { dtS, gap } = pageFrame(guard, raw);
      t += dtS;
      const step = pit.update({ dtS, lane: { laneM: 50 + t * 20, offsetM: 0, inLimitZone: true }, trackS: 0, speedMs: speedAt(t), damage: 0, punctures: 0, canService: false, guarded: gap?.speedHeld });
      if (step.speeding) calls++;
    }
    return calls;
  };
  const freeze = [...steady(0.2), 0.5, 0.5, ...steady(1.2)];
  check("two 0.5 s frames at the zone's entry, then braked down: no call", run(freeze, true) === 0);
  check("(what it was) the same frames with no guard: a call", run(freeze, false) === 1);
  check("the same speeds at steady 16 ms frames: the call still comes", run(steady(2), true) === 1);
  // Past the grace the speeding is the driver's
  const slowBrake = [...steady(0.2), 0.5, ...steady(3)];
  const pit = new PitStopManager(lane, "soft");
  const guard = new FrameGapGuard();
  let calls = 0;
  for (const raw of slowBrake) {
    const { dtS, gap } = pageFrame(guard, raw);
    if (pit.update({ dtS, lane: { laneM: 50, offsetM: 0, inLimitZone: true }, trackS: 0, speedMs: 100 / 3.6, damage: 0, punctures: 0, canService: false, guarded: gap?.speedHeld }).speeding) calls++;
  }
  check("still 20 km/h over the limit long after the freeze: a call", calls === 1);
}

// 2. A rolling start's speed: +15 km/h for 0.4 s is +10 s, +3 km/h for 1 s is +5 s, over the pace at the green +5 s
console.log("\n== Rolling start speed");
{
  const pace = rollingStartLimitMs(80);
  const run = (frames: number[], guarded: boolean, speedKmhAt: (tS: number) => number, greenAtS = Infinity) => {
    const watch = new RollingStartSpeedWatch();
    const guard = guarded ? new FrameGapGuard() : null;
    let t = 0;
    for (const raw of frames) {
      const { dtS, gap } = pageFrame(guard, raw);
      t += dtS;
      watch.update(dtS, t < greenAtS, speedKmhAt(t), pace, true, gap?.speedHeld ?? false);
    }
    return watch.penaltyS;
  };
  // A freeze with the foot down: the car comes back 20 km/h over, and is slowed to the pace within 0.6 s
  const lunge = (tS: number) => (tS < 0.2 ? 80 : Math.max(80, 100 - Math.max(0, tS - 0.7) * 40));
  const freeze = [...steady(0.2), 0.5, 0.5, ...steady(2)];
  check("two 0.5 s frames 20 km/h over the pace, then slowed: no penalty", run(freeze, true, lunge) === 0);
  check("(what it was) the same frames with no guard: +10 s", run(freeze, false, lunge) === 10);
  check("the same speeds at steady 16 ms frames: +10 s still", run(steady(3), true, lunge) === 10);
  // The green flag falling in a freeze, the car 5 km/h over the pace as it does
  const overAtGreen = () => 85;
  const greenFreeze = [...steady(0.5).map(() => STEADY), 0.5, ...steady(1)];
  const steadyGreen = steady(2);
  const greenAt = 0.5 + 0.1;
  check("the green in a 0.5 s frame, 5 km/h over: not checked", run(greenFreeze, true, (t) => (t < 0.5 ? 80 : 85), greenAt) === 0);
  check("the green at steady frames, 5 km/h over: +5 s still", run(steadyGreen, true, overAtGreen, greenAt) === 5);
}

// 3. The jump start: 0.5 m off the spot while the lights stand
console.log("\n== Jump start");
{
  const L = 4000;
  // The driving: the clutch comes out as the lights go out. The car's speed from then (m/s)
  const speedFrom = (sinceS: number) => Math.max(0, sinceS) * 9;
  /** `frames`: raw times; the lights go out `lightsOutS` into the real time; the car goes `clutchOutS` into it */
  const run = (frames: number[], guarded: boolean, lightsOutS: number, clutchOutS: number, withDist = true) => {
    const watch = new JumpStartWatch();
    const guard = guarded ? new FrameGapGuard() : null;
    let realS = 0;
    let simS = 0;
    let distM = L - 20;
    let goSimS: number | null = null;
    let calls = 0;
    for (const raw of frames) {
      const { dtS, gap } = pageFrame(guard, raw);
      // The lights are judged at the frame's start (the frame's status), the controls read then too
      const held = realS < lightsOutS;
      if (goSimS === null && realS >= clutchOutS) goSimS = simS;
      realS += raw;
      simS += dtS;
      const v = goSimS === null ? 0 : speedFrom(simS - goSimS);
      distM = (distM + v * dtS) % L;
      const call = watch.update(dtS, held, v, 1, withDist ? distM : undefined, L, gap?.speedHeld ?? false);
      if (call === "jump") calls++;
    }
    return { jumped: watch.jumped, penaltyS: watch.penaltyS, calls };
  };
  // The clutch let out 30 ms before the lights go out, the page freezing as it is: the catch-up step drives the car
  // a quarter second on the controls read before the lights went out
  const freeze = [...steady(1), 0.5, ...steady(1)];
  const at = 1.0;
  const a = run(freeze, true, at + 0.03, at);
  check("the clutch out 30 ms early into a 0.5 s frame: no jump start", !a.jumped && a.penaltyS === 0);
  const b = run(freeze, false, at + 0.03, at);
  check("(what it was) the same frames with no guard: a jump start", b.jumped && b.penaltyS >= 5, `+${b.penaltyS} s`);
  const c = run(steady(2.5), true, at + 0.03, at);
  check("the clutch out 30 ms early at steady frames: no jump start either (2 cm of roll)", !c.jumped);
  const d = run(steady(2.5), true, at + 0.5, at);
  check("the clutch out half a second early at steady frames: a jump start still", d.jumped && d.penaltyS >= 5, `+${d.penaltyS} s`);
  const e = run(freeze, true, at + 0.03, at, false);
  const f = run(steady(2.5), true, at + 0.5, at, false);
  check("the same two by the car's speed alone (no lap distance): no call, and the call", !e.jumped && f.jumped);
  // A real jump start is not forgiven by a freeze long after it
  const late = run([...steady(2), 0.5, ...steady(1)], true, 2.6, 1.0);
  check("a jump start made before a freeze stands through it", late.jumped && late.calls === 1);
}

// 4. Track limits in a race: an excursion right after a freeze
console.log("\n== Track limits");
{
  let clock = 0;
  const frame = (dtS: number, f: Partial<TrackLimitsFrame>, gap: FrameGapState | null): TrackLimitsFrame => ({
    nowMs: (clock += dtS) * 1000,
    dtS,
    lapCount: 1,
    distM: 1000 + clock * 60,
    lapLengthM: 4000,
    offTrack: false,
    throttle: 1,
    brake: 0,
    lateralM: 0,
    curvature: 0,
    deltaS: null,
    active: true,
    speedMs: 60,
    longFrame: gap?.long,
    freezeGrace: gap?.freezeGrace,
    ...f,
  });
  /**
   * The driving: on the road, then (the freeze before the braking zone) straight on over the inside of the corner for
   * 0.6 s without a lift, then back on the road flat out: a corner cut with nothing given back
   */
  const run = (frames: number[], guarded: boolean, offFromS: number) => {
    const m = new TrackLimitsMonitor();
    m.reset("race");
    const guard = guarded ? new FrameGapGuard() : null;
    const events: TrackLimitsEvent[] = [];
    let t = 0;
    for (const raw of frames) {
      const { dtS, gap } = pageFrame(guard, raw);
      t += dtS;
      const off = t > offFromS && t <= offFromS + 0.6;
      const ev = m.update(frame(dtS, off ? { offTrack: true, lateralM: 6, curvature: 1 / 80 } : {}, gap));
      if (ev) events.push(ev);
    }
    return { events, strikes: m.strikes, penaltyS: m.penaltyTotalS };
  };
  const freeze = [...steady(1), 0.5, ...steady(10)];
  // (the clamped freeze frame is 0.25 s of the car's time: it leaves the road 0.3 s after it)
  const a = run(freeze, true, 1.25 + 0.3);
  check(
    "a corner cut that begins 0.3 s after a 0.5 s freeze: no strike, the lap deleted",
    a.strikes === 0 && a.penaltyS === 0 && a.events.length === 1 && a.events[0].kind === "lap_invalid",
    `events=${a.events.map((e) => e.kind).join(",")}`,
  );
  const b = run(freeze, false, 1.25 + 0.3);
  check("(what it was) the same frames with no guard: a strike", b.strikes === 1, `events=${b.events.map((e) => e.kind).join(",")}`);
  const c = run(steady(12), true, 1.25 + 0.3);
  check("the same cut at steady 16 ms frames: the strike still comes", c.strikes === 1, `events=${c.events.map((e) => e.kind).join(",")}`);
  const d = run(freeze, true, 1.25 + TRACK_LIMITS_GRACE_S + 0.5);
  check("a cut that begins after the grace is the driver's: a strike", d.strikes === 1, `events=${d.events.map((e) => e.kind).join(",")}`);

  // A touch of the grass in the freeze frame alone: 0.25 s of clamped time was a whole excursion (over 0.12 s)
  const touch = (guarded: boolean) => {
    const m = new TrackLimitsMonitor();
    m.reset("race");
    const guard = guarded ? new FrameGapGuard() : null;
    const events: TrackLimitsEvent[] = [];
    let i = 0;
    for (const raw of [...steady(1), 0.5, 0.5, ...steady(10)]) {
      const { dtS, gap } = pageFrame(guard, raw);
      // Off as the first long frame ends, through the second, back on the road after it
      const off = i === steady(1).length || i === steady(1).length + 1;
      const ev = m.update(frame(dtS, off ? { offTrack: true, lateralM: 6, curvature: 1 / 80 } : {}, gap));
      if (ev) events.push(ev);
      i++;
    }
    return { events, strikes: m.strikes };
  };
  const t1 = touch(true);
  check("off the road in the long frames alone: their time is not time off the track, nothing judged", t1.strikes === 0 && t1.events.length === 0, `events=${t1.events.map((e) => e.kind).join(",")}`);
  const t0 = touch(false);
  check("(what it was) with no guard the frozen half second was an excursion with a strike", t0.strikes === 1, `events=${t0.events.map((e) => e.kind).join(",")}`);

  // A lift after a small run wide right after a freeze: no advantage, the lap stays
  const m = new TrackLimitsMonitor();
  m.reset("race");
  const guard = new FrameGapGuard();
  const events: TrackLimitsEvent[] = [];
  let t = 0;
  for (const raw of [...steady(1), 0.5, ...steady(6)]) {
    const { dtS, gap } = pageFrame(guard, raw);
    t += dtS;
    const off = t > 1.5 && t <= 1.9;
    const ev = m.update(frame(dtS, off ? { offTrack: true, lateralM: 6, throttle: 0.2 } : {}, gap));
    if (ev) events.push(ev);
  }
  check("wide on the outside with a lift after a freeze: no advantage, as without one", events.length === 1 && events[0].kind === "no_advantage" && m.strikes === 0);

  // Strict limits (practice): a lap deleted is no penalty, and stays deleted
  const p = new TrackLimitsMonitor();
  p.reset("practice");
  const pg = new FrameGapGuard();
  const pe: TrackLimitsEvent[] = [];
  t = 0;
  for (const raw of [...steady(1), 0.5, ...steady(2)]) {
    const { dtS, gap } = pageFrame(pg, raw);
    t += dtS;
    const ev = p.update(frame(dtS, t > 1.5 && t <= 1.9 ? { offTrack: true, lateralM: 6 } : {}, gap));
    if (ev) pe.push(ev);
  }
  check("practice: off the road after a freeze still deletes the lap", pe.some((e) => e.kind === "lap_invalid"));
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nAll frame gap checks passed");
