/**
 * The GT-Like layout's logic (src/components/hud/gt-like/, src/lib/show/start-camera.ts), without a browser: the
 * running order's gap bars and lap trend, the blind-spot arcs' three steps, the overtake card's passes (none for a pit
 * stop, a retirement or a lapped backmarker), the analog rev counter's scale and the Auto rule, the start camera
 * always handing back before the lights (standing starts only) and its orbit's path (render/start-orbit.ts),
 * the countdown's ticks and beeps, the online connection meter, the pit-lane panel's readings, where the blind-spot
 * arcs fit between the panels, and the layout's saved settings.
 *
 *   npx tsx scripts/verify/verify-gt-like-hud.ts
 */
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { startOrbitPose } from '../../src/lib/render/start-orbit';
import type { RaceStandingEntry, RadarBlip } from '../../src/types/f1';
import { GAP_STEADY_S, GAP_TREND_SLOTS, GapTrendTracker } from '../../src/components/hud/gt-like/gap-trend';
import { ALONGSIDE_MAX_X, ARC_MARGIN, ARC_MIN_SHARE, arcBand, blindSpotSteps, overlapShare, overlapStep } from '../../src/components/hud/gt-like/blind-spot';
import { OVERTAKE_CARD_MS, OVERTAKE_QUEUE_MAX, OvertakeDetector, OvertakeQueue, PASS_NEAR_M, type OvertakeEvent } from '../../src/components/hud/gt-like/overtake';
import { analogScale } from '../../src/components/hud/gt-like/rev-counter';
import { GO_SHOW_MS, LIGHT_TICKS, WAIT_TICKS, countdownCue, countdownView, type CountdownCue, type CountdownInput, type CountdownView } from '../../src/components/hud/gt-like/countdown';
import {
  START_CAMERA_END_MARGIN_S,
  START_CAMERA_MAX_S,
  StartCameraPlan,
  type StartCameraFrame,
} from '../../src/lib/show/start-camera';

let passed = 0;
const failures: string[] = [];
const check = (name: string, fn: () => void) => {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL ${name}\n       ${(err as Error).message}`);
  }
};

// ---- Gap bars and trend

console.log('Gap trend');

/** Drives the tracker through laps with a gap that changes by `perLap` each lap */
function runLaps(perLap: number, laps = 2.5, start = 1.2) {
  const tr = new GapTrendTracker();
  const steps = Math.round(laps * GAP_TREND_SLOTS * 4);
  let gap = start;
  for (let i = 0; i <= steps; i++) {
    const lapsDone = i / (GAP_TREND_SLOTS * 4);
    gap = start + perLap * lapsDone;
    tr.sample(1, lapsDone, ['MUS'], [gap]);
  }
  return { tr, gap };
}

check('no arrow before a lap has been driven', () => {
  const tr = new GapTrendTracker();
  for (let i = 0; i < GAP_TREND_SLOTS; i++) tr.sample(1, i / GAP_TREND_SLOTS + 0.01, ['MUS'], [1]);
  assert.equal(tr.trend('MUS', 1), null);
});
check('a gap 0.4 s smaller than a lap ago is closing', () => {
  const { tr, gap } = runLaps(-0.4);
  assert.equal(tr.trend('MUS', gap), 'closing');
});
check('a gap 0.4 s larger than a lap ago is opening', () => {
  const { tr, gap } = runLaps(0.4);
  assert.equal(tr.trend('MUS', gap), 'opening');
});
check(`a gap within ${GAP_STEADY_S} s of a lap ago is steady`, () => {
  const { tr, gap } = runLaps(0.02);
  assert.equal(tr.trend('MUS', gap), 'steady');
});
check('a car behind (negative gap) closing in reads as closing', () => {
  const { tr, gap } = runLaps(0.5, 2.5, -2);
  assert.equal(tr.trend('MUS', gap), 'closing');
});
check('a new run forgets the samples', () => {
  const { tr } = runLaps(-0.4);
  tr.sample(2, 0.05, ['MUS'], [1]);
  assert.equal(tr.trend('MUS', 1), null);
});
check('a skipped point does not compare with a lap older than the last', () => {
  const tr = new GapTrendTracker();
  tr.sample(1, 0.01, ['MUS'], [1]);
  // Two laps on at the same point: the sample there is two laps old
  tr.sample(1, 2.01, ['MUS'], [3]);
  assert.equal(tr.trend('MUS', 3), null);
});

// ---- Blind spot

console.log('Blind spot');
const blip = (x: number, z: number): RadarBlip => ({ x, z, yaw: 0, color: '#fff' });
check('nothing about: both sides dark', () => {
  assert.deepEqual(blindSpotSteps([]), { left: 0, right: 0 });
  assert.deepEqual(blindSpotSteps(undefined), { left: 0, right: 0 });
});
check('a car right alongside lights the third step on its side only', () => {
  assert.deepEqual(blindSpotSteps([blip(2.6, 0.3)]), { left: 0, right: 3 });
  assert.deepEqual(blindSpotSteps([blip(-2.6, -0.3)]), { left: 3, right: 0 });
});
check('half a car of overlap is the second step, a nose at the rear wheels the first', () => {
  assert.equal(overlapStep(overlapShare(-2.6)), 2);
  assert.equal(overlapStep(overlapShare(-4.5)), 1);
  assert.equal(overlapStep(overlapShare(-6)), 0);
});
check('the steps go up as a car draws alongside from behind', () => {
  let last = 0;
  for (let z = -7; z <= 0; z += 0.25) {
    const s = blindSpotSteps([blip(2.5, z)]).right;
    assert.ok(s >= last, `step fell from ${last} to ${s} at z ${z}`);
    last = s;
  }
  assert.equal(last, 3);
});
check('a car in the same lane ahead or behind, or two lanes over, is not in the blind spot', () => {
  assert.deepEqual(blindSpotSteps([blip(0.3, -3)]), { left: 0, right: 0 });
  assert.deepEqual(blindSpotSteps([blip(ALONGSIDE_MAX_X + 1, 0)]), { left: 0, right: 0 });
});
check('the arcs keep to the band between the panels over and under them on their side', () => {
  // Nothing in the way: centred, full height
  assert.deepEqual(arcBand([], 0, 80, 1080, 240), { top: 420, height: 240 });
  // A tall column over them pushes them down; a panel on the other side does not count
  const order = { left: 20, right: 330, top: 30, bottom: 470 };
  const far = { left: 1600, right: 1890, top: 30, bottom: 900 };
  const below = arcBand([order, far], 0, 80, 1080, 240);
  assert.ok(below);
  assert.equal(below.top, 470 + ARC_MARGIN);
  assert.equal(below.height, 240);
  // 720p with a list over and the folded MFD under: in the gap
  const list = { left: 1000, right: 1260, top: 20, bottom: 330 };
  const pill = { left: 1000, right: 1270, top: 560, bottom: 700 };
  const fit = arcBand([list, pill], 1200, 1280, 720, 175);
  assert.ok(fit && fit.top >= 330 + ARC_MARGIN && fit.top + fit.height <= 560 - ARC_MARGIN, JSON.stringify(fit));
  // A side full in the middle (4:3, the bottom corner lifted under the order): under the corner instead
  const lifted = { left: 10, right: 225, top: 290, bottom: 578 };
  const under = arcBand([{ left: 17, right: 287, top: 17, bottom: 280 }, lifted], 0, 80, 768, 200);
  assert.ok(under && under.top >= 578 + ARC_MARGIN && under.top + under.height <= 768 - ARC_MARGIN, JSON.stringify(under));
  assert.ok(under.height >= 200 * ARC_MIN_SHARE);
  // A stretch shorter than the arcs but over the least share: shrunk to fill it, inside the margins
  const short = arcBand([{ left: 0, right: 100, top: 0, bottom: 300 }, { left: 0, right: 100, top: 450, bottom: 720 }], 0, 80, 720, 200);
  assert.ok(short, 'hidden with room for a shrunk band');
  assert.equal(short.top, 300 + ARC_MARGIN);
  assert.equal(short.height, 150 - 2 * ARC_MARGIN);
});
check('no clear stretch (720p, the MFD open under the lap list): no arcs, never over a panel', () => {
  // As the kit draws it at 1280x720: the lap list ends at 332, the open MFD starts at 366
  const list = { left: 1006, right: 1259, top: 21, bottom: 332 };
  const mfd = { left: 984, right: 1259, top: 366, bottom: 698 };
  assert.equal(arcBand([list, mfd], 1200, 1280, 720, 175), null);
  // Anywhere a band is given, it clears every panel in its column by the margin
  for (let gap = 0; gap <= 260; gap += 5) {
    const over = { left: 0, right: 100, top: 0, bottom: 300 };
    const under = { left: 0, right: 100, top: 300 + gap, bottom: 720 };
    const band = arcBand([over, under], 0, 80, 720, 200);
    if (!band) {
      assert.ok(gap - 2 * ARC_MARGIN < 200 * ARC_MIN_SHARE, `hidden with ${gap} px free`);
      continue;
    }
    assert.ok(band.top >= over.bottom + ARC_MARGIN - 1e-9 && band.top + band.height <= under.top - ARC_MARGIN + 1e-9, `${gap}: ${JSON.stringify(band)}`);
    assert.ok(band.height >= 200 * ARC_MIN_SHARE - 1e-9);
  }
});
check('each side takes its most overlapping car', () => {
  assert.deepEqual(blindSpotSteps([blip(2.5, -4.6), blip(2.4, -0.5), blip(-2.5, -3)]), { left: 2, right: 3 });
});
check('a reading written into a kept object makes none', () => {
  const out = { left: 0, right: 0 } as ReturnType<typeof blindSpotSteps>;
  const r = blindSpotSteps([blip(2.5, 0)], out);
  assert.equal(r, out);
});

// ---- Overtakes

console.log('Overtakes');
const L = 4000;
type Car = Partial<RaceStandingEntry> & { driverCode: string };
const order = (...cars: Car[]): RaceStandingEntry[] =>
  cars.map((c) => ({ teamColorHex: '#fff', isPlayer: false, lap: 2, gapToLeaderS: 0, ...c }) as RaceStandingEntry);
const me = (trackS: number, over: Partial<RaceStandingEntry> = {}): Car => ({ driverCode: 'YOU', isPlayer: true, trackS, ...over });
const frame = (d: OvertakeDetector, standings: RaceStandingEntry[], racing = true, run = 1) => d.update({ run, racing, standings, lapLengthM: L });

check('passing the car ahead on track shows its card', () => {
  const d = new OvertakeDetector();
  frame(d, order({ driverCode: 'KIG', trackS: 1000 }, { driverCode: 'MUS', trackS: 520, vehicle: 'amg-gt3', name: 'L. Musoni' }, me(500)));
  const ev = frame(d, order({ driverCode: 'KIG', trackS: 1010 }, me(530), { driverCode: 'MUS', trackS: 525 }));
  assert.equal(ev.length, 1);
  assert.equal(ev[0].code, 'MUS');
});
check('the card carries what the order knew of the car', () => {
  const d = new OvertakeDetector();
  frame(d, order({ driverCode: 'MUS', trackS: 520 }, me(500)));
  const ev = frame(d, order(me(530), { driverCode: 'MUS', trackS: 525, vehicle: 'amg-gt3', name: 'L. Musoni', teamColorHex: '#f00' }));
  assert.equal(ev[0].vehicle, 'amg-gt3');
  assert.equal(ev[0].name, 'L. Musoni');
  assert.equal(ev[0].color, '#f00');
});
check('a car ahead going into the pits is no pass', () => {
  const d = new OvertakeDetector();
  frame(d, order({ driverCode: 'MUS', trackS: 520 }, me(500)));
  assert.equal(frame(d, order(me(530), { driverCode: 'MUS', trackS: 525, inPit: true })).length, 0);
});
check('a car that was in the pits last frame and is out now is no pass either', () => {
  const d = new OvertakeDetector();
  frame(d, order({ driverCode: 'MUS', trackS: 520, inPit: true }, me(500)));
  assert.equal(frame(d, order(me(530), { driverCode: 'MUS', trackS: 525 })).length, 0);
});
check('a car ahead retiring is no pass', () => {
  const d = new OvertakeDetector();
  frame(d, order({ driverCode: 'MUS', trackS: 520 }, me(500)));
  assert.equal(frame(d, order(me(530), { driverCode: 'MUS', trackS: 525, retired: true })).length, 0);
});
check("the player's own pit stop moves the order: no card", () => {
  const d = new OvertakeDetector();
  frame(d, order({ driverCode: 'MUS', trackS: 520 }, me(500, { inPit: true })));
  assert.equal(frame(d, order(me(530, { inPit: true }), { driverCode: 'MUS', trackS: 525 })).length, 0);
});
check('a car far away on the lap swapping places is no pass (an order settling, a stop elsewhere)', () => {
  const d = new OvertakeDetector();
  frame(d, order({ driverCode: 'MUS', trackS: 520 + PASS_NEAR_M + 300 }, me(500)));
  assert.equal(frame(d, order(me(530), { driverCode: 'MUS', trackS: 520 + PASS_NEAR_M + 300 })).length, 0);
});
check('passing a lapped backmarker (it was never ahead in the order) shows nothing', () => {
  const d = new OvertakeDetector();
  // The backmarker is a lap down: behind in the order while just ahead on the road
  frame(d, order({ driverCode: 'KIG', trackS: 2000 }, me(500), { driverCode: 'HUY', trackS: 520, lap: 1 }));
  assert.equal(frame(d, order({ driverCode: 'KIG', trackS: 2010 }, me(530), { driverCode: 'HUY', trackS: 525, lap: 1 })).length, 0);
});
check('…but a pass on a car close on the road that gains a place shows, across the start line too', () => {
  const d = new OvertakeDetector();
  frame(d, order({ driverCode: 'MUS', trackS: 5 }, me(L - 20)));
  assert.equal(frame(d, order(me(10), { driverCode: 'MUS', trackS: 8 })).length, 1);
});
check('nothing under the lights, in a formation, or on the frame a new run starts', () => {
  const d = new OvertakeDetector();
  frame(d, order({ driverCode: 'MUS', trackS: 520 }, me(500)), false);
  assert.equal(frame(d, order(me(530), { driverCode: 'MUS', trackS: 525 }), false).length, 0);
  frame(d, order({ driverCode: 'MUS', trackS: 520 }, me(500)), true, 1);
  assert.equal(frame(d, order(me(530), { driverCode: 'MUS', trackS: 525 }), true, 2).length, 0);
});
check('the first racing frame after the lights compares with nothing', () => {
  const d = new OvertakeDetector();
  frame(d, order({ driverCode: 'MUS', trackS: 20 }, me(10)), false);
  assert.equal(frame(d, order(me(30), { driverCode: 'MUS', trackS: 25 })).length, 0);
});
check('two cars passed in one frame give two cards, the nearer one first', () => {
  const d = new OvertakeDetector();
  frame(d, order({ driverCode: 'KIG', trackS: 540 }, { driverCode: 'MUS', trackS: 520 }, me(500)));
  const ev = frame(d, order(me(560), { driverCode: 'MUS', trackS: 525 }, { driverCode: 'KIG', trackS: 545 }));
  assert.deepEqual(ev.map((e) => e.code), ['MUS', 'KIG']);
});
check('a frame without a pass allocates nothing (the shared empty list)', () => {
  const d = new OvertakeDetector();
  const a = frame(d, order({ driverCode: 'MUS', trackS: 520 }, me(500)));
  const b = frame(d, order({ driverCode: 'MUS', trackS: 521 }, me(501)));
  assert.equal(a, b);
});

console.log('Overtake queue');
const ev = (id: number): OvertakeEvent => ({ id, code: `C${id}`, color: '#fff' });
check(`each card stays ${OVERTAKE_CARD_MS / 1000} s, the next after it`, () => {
  const q = new OvertakeQueue();
  q.push([ev(1), ev(2)], 0);
  assert.equal(q.current(100)?.id, 1);
  assert.equal(q.current(OVERTAKE_CARD_MS - 1)?.id, 1);
  assert.equal(q.current(OVERTAKE_CARD_MS + 1)?.id, 2);
  assert.equal(q.current(2 * OVERTAKE_CARD_MS + 1), null);
});
check('a pass while a card is up waits its turn', () => {
  const q = new OvertakeQueue();
  q.push([ev(1)], 0);
  q.push([ev(2)], 3000);
  assert.equal(q.current(3500)?.id, 1);
  assert.equal(q.current(4500)?.id, 2);
});
check(`no more than ${OVERTAKE_QUEUE_MAX} wait: the oldest waiting goes`, () => {
  const q = new OvertakeQueue();
  q.push([1, 2, 3, 4, 5, 6].map(ev), 0);
  assert.equal(q.current(0)?.id, 1);
  assert.equal(q.waiting, OVERTAKE_QUEUE_MAX);
  assert.equal(q.current(OVERTAKE_CARD_MS + 1)?.id, 4);
});
check('after a long pause the next card gets its whole time', () => {
  const q = new OvertakeQueue();
  q.push([ev(1), ev(2)], 0);
  assert.equal(q.current(60_000)?.id, 2);
  assert.equal(q.current(60_000 + OVERTAKE_CARD_MS - 10)?.id, 2);
});

// ---- Rev counter

console.log('Rev counter');
check('the dial tops out at the redline rounded up to a whole step', () => {
  assert.deepEqual(analogScale(7200), { top: 8000, step: 1000, marks: 8 });
  assert.deepEqual(analogScale(6500), { top: 7000, step: 1000, marks: 7 });
  assert.deepEqual(analogScale(4500), { top: 5000, step: 500, marks: 10 });
  assert.deepEqual(analogScale(18_700), { top: 20_000, step: 2000, marks: 10 });
  assert.deepEqual(analogScale(12_050), { top: 14_000, step: 2000, marks: 7 });
});
check('a redline right on a step still leaves the red band short of the top', () => {
  assert.equal(analogScale(8000).top, 9000);
});
check('never more than ten numbers, never a top under the redline', () => {
  for (let r = 3000; r <= 22_000; r += 137) {
    const s = analogScale(r);
    assert.ok(s.marks <= 10, `${r} rpm: ${s.marks} marks`);
    assert.ok(s.top > r, `${r} rpm: top ${s.top}`);
    assert.equal(s.top % s.step, 0);
  }
});

// ---- Start camera

console.log('Start camera');
const camFrame = (over: Partial<StartCameraFrame>): StartCameraFrame => ({
  enabled: true,
  showPlaying: false,
  phase: 'lights',
  lightsOn: 0,
  toLightsS: null,
  dtS: 1 / 60,
  ...over,
});

/** A standing start: `wait` s of grid then the five lights; the camera's active frames and the lights' times */
function standingStart(wait: number, plan = new StartCameraPlan(), extra: (t: number) => Partial<StartCameraFrame> = () => ({})) {
  const dt = 1 / 60;
  const active: number[] = [];
  for (let t = 0; t < wait + 6; t += dt) {
    const toLights = wait - t;
    const lightsOn = toLights > 0 ? 0 : Math.min(5, 1 + Math.floor(-toLights));
    const shot = plan.update(camFrame({ toLightsS: toLights > 0 ? toLights : 0, lightsOn, dtS: dt, ...extra(t) }));
    if (shot.active) {
      active.push(t);
      assert.ok(lightsOn === 0, `the camera ran with ${lightsOn} lights on at ${t.toFixed(2)} s`);
      assert.ok(toLights > START_CAMERA_END_MARGIN_S, `the camera ran ${toLights.toFixed(2)} s before the lights`);
    }
  }
  return active;
}

check('standing start after qualifying (8 s): runs, and hands back before the lights', () => {
  const active = standingStart(8);
  assert.ok(active.length > 0, 'never ran');
  const last = active[active.length - 1];
  assert.ok(8 - last >= START_CAMERA_END_MARGIN_S - 1e-9, `handed back ${(8 - last).toFixed(2)} s before the lights`);
});
check('an online grid (24 s): runs at most its longest, then hands back for good', () => {
  const active = standingStart(24);
  const span = active[active.length - 1] - active[0];
  assert.ok(span <= START_CAMERA_MAX_S + 0.05, `ran ${span.toFixed(1)} s`);
  // One stretch, no second start
  for (let i = 1; i < active.length; i++) assert.ok(active[i] - active[i - 1] < 0.05, 'the camera came back after handing over');
});
check('a wait too short for a shot: no camera', () => {
  assert.equal(standingStart(START_CAMERA_END_MARGIN_S + 1).length, 0);
});
check('an AI race without qualifying (lights at once): no camera', () => {
  const plan = new StartCameraPlan();
  for (let i = 0; i < 300; i++) assert.equal(plan.update(camFrame({ lightsOn: 1 + Math.floor(i / 60) })).active, false);
});
check('the clock to the lights jumping under the margin cuts the camera that frame', () => {
  const plan = new StartCameraPlan();
  assert.equal(plan.update(camFrame({ toLightsS: 12 })).active, true);
  assert.equal(plan.update(camFrame({ toLightsS: 0.4 })).active, false);
  assert.equal(plan.update(camFrame({ toLightsS: 11 })).active, false, 'came back after the cut');
});
check('a light coming on early cuts it at once', () => {
  const plan = new StartCameraPlan();
  plan.update(camFrame({ toLightsS: 12 }));
  assert.equal(plan.update(camFrame({ toLightsS: 6, lightsOn: 1 })).active, false);
});
check('the pre-race show at the same start: the camera never runs', () => {
  const active = standingStart(8, new StartCameraPlan(), (t) => ({ showPlaying: t < 0.5 }));
  assert.equal(active.length, 0);
});
check('the setting off, or not the GT-Like layout: never runs', () => {
  assert.equal(standingStart(8, new StartCameraPlan(), () => ({ enabled: false })).length, 0);
});
check('the next start gets its own camera', () => {
  const plan = new StartCameraPlan();
  standingStart(8, plan);
  plan.update(camFrame({ phase: 'racing' }));
  assert.ok(standingStart(8, plan).length > 0);
});
check('paused frames (dt 0) hold the shot without ending it', () => {
  const plan = new StartCameraPlan();
  plan.update(camFrame({ toLightsS: 8 }));
  for (let i = 0; i < 600; i++) assert.equal(plan.update(camFrame({ toLightsS: 8, dtS: 0 })).active, true);
});

check('a rolling start (racing from the off, the player driving the formation): never runs', () => {
  // Offline, a rolling start has no lights phase (sim/ai-opponents.ts): the race is under way from its first frame
  const plan = new StartCameraPlan();
  for (let t = 0; t < 40; t += 1 / 60) assert.equal(plan.update(camFrame({ phase: 'racing', toLightsS: null })).active, false);
});
check('the orbit goes from the nose over the right side to behind, above the neighbours at the side, always at the car', () => {
  const pos = new THREE.Vector3();
  const look = new THREE.Vector3();
  startOrbitPose(0, false, pos, look);
  assert.ok(pos.z > 3 && pos.y < 1.2, `opens ahead and low: ${pos.toArray()}`);
  startOrbitPose(0.5, false, pos, look);
  assert.ok(pos.x < -4 && pos.y > 2, `passes the right side over the roofs: ${pos.toArray()}`);
  startOrbitPose(1, false, pos, look);
  assert.ok(pos.z < -4 && pos.y < 1.2, `ends behind and low: ${pos.toArray()}`);
  for (let p = 0; p <= 1.0001; p += 0.05) {
    startOrbitPose(p, false, pos, look);
    const r = Math.hypot(pos.x, pos.z);
    assert.ok(r > 4 && r < 6, `stays close: r ${r.toFixed(2)} at ${p.toFixed(2)}`);
    assert.ok(look.length() < 1, 'looks at the car');
  }
  const still = new THREE.Vector3();
  startOrbitPose(0, true, pos, look);
  startOrbitPose(0.9, true, still, look);
  assert.ok(pos.distanceTo(still) < 1e-9, 'reduced motion holds one view');
});

// ---- Countdown

console.log('Countdown');
const cdIn = (over: Partial<CountdownInput>): CountdownInput => ({
  phase: 'lights',
  lightsOn: 0,
  toLightsS: null,
  rollingStage: null,
  rollingCountdown: null,
  sinceGoMs: null,
  ...over,
});

/** A standing start's countdown frame by frame: the views and beeps, wait s of grid, the lights out after `hold` s at five */
function standingTimeline(wait: number | null, hold = 1.4) {
  const dt = 1 / 30;
  const views: (CountdownView | null)[] = [];
  const cues: { t: number; cue: CountdownCue; view: CountdownView | null }[] = [];
  let prev: CountdownView | null = null;
  const lightsAt = wait ?? 0;
  const outAt = lightsAt + 4 + 1 + hold;
  for (let t = 0; t < outAt + 2; t += dt) {
    const sinceLights = t - lightsAt;
    const lights = t < outAt;
    const input = cdIn({
      phase: lights ? 'lights' : 'racing',
      lightsOn: lights && sinceLights >= 0 ? Math.min(5, 1 + Math.floor(sinceLights)) : 0,
      toLightsS: wait !== null && sinceLights < 0 ? -sinceLights : null,
      sinceGoMs: lights ? null : (t - outAt) * 1000,
    });
    const view = countdownView(input);
    const cue = countdownCue(prev, view);
    if (cue) cues.push({ t, cue, view });
    views.push(view);
    prev = view;
  }
  return { views, cues };
}

check(`the wait's last ${WAIT_TICKS} s: ten ticks emptying one a second, the seconds in the middle`, () => {
  const { views } = standingTimeline(14);
  const waits = views.filter((v): v is CountdownView => v?.kind === 'wait');
  assert.ok(waits.length > 0);
  assert.ok(waits.every((v) => v.ticks === WAIT_TICKS && v.full === v.number && v.full <= WAIT_TICKS && v.full >= 1));
  const seen = [...new Set(waits.map((v) => v.full))];
  assert.deepEqual(seen, [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
});
check('the lights: five ticks filling one at a time as each light comes on, all five lit at the end, no number', () => {
  const { views } = standingTimeline(null);
  const lights = views.filter((v): v is CountdownView => v?.kind === 'lights');
  assert.deepEqual([...new Set(lights.map((v) => v.full))], [1, 2, 3, 4, 5]);
  assert.ok(lights.every((v) => v.ticks === LIGHT_TICKS && v.number === null));
  // Never fewer than the frame before, and the frame before the lights go out shows all five
  for (let i = 1; i < lights.length; i++) assert.ok(lights[i].full >= lights[i - 1].full);
  const outAt = views.findIndex((v) => v?.kind === 'go');
  assert.equal(views[outAt - 1]?.kind, 'lights');
  assert.equal(views[outAt - 1]?.full, LIGHT_TICKS);
  // The kit's lights scene (three on): three full, the middle dark
  assert.deepEqual(countdownView(cdIn({ lightsOn: 3 })), { kind: 'lights', ticks: LIGHT_TICKS, full: 3, number: null });
});
check(`"go" for ${GO_SHOW_MS} ms as the lights go out, then nothing`, () => {
  const { views } = standingTimeline(null);
  const goAt = views.findIndex((v) => v?.kind === 'go');
  assert.ok(goAt > 0);
  const after = views.slice(goAt);
  const goFrames = after.findIndex((v) => v?.kind !== 'go');
  assert.ok(Math.abs(goFrames / 30 - GO_SHOW_MS / 1000) < 0.1, `${goFrames} frames`);
  assert.ok(after.slice(goFrames).every((v) => v === null));
});
check("beeps: the wait's last five seconds, each light, one go tone", () => {
  const { cues } = standingTimeline(8);
  const pips = cues.filter((c) => c.cue === 'pip');
  const gos = cues.filter((c) => c.cue === 'go');
  assert.equal(pips.filter((c) => c.view?.kind === 'wait').length, 5);
  assert.equal(pips.filter((c) => c.view?.kind === 'lights').length, 5);
  assert.equal(gos.length, 1);
  // A second apart, never two in one second
  for (let i = 1; i < pips.length; i++) assert.ok(pips[i].t - pips[i - 1].t > 0.9, `pips ${pips[i - 1].t.toFixed(2)} and ${pips[i].t.toFixed(2)}`);
});
check('lights at once (no wait): five pips and the go tone', () => {
  const { cues } = standingTimeline(null);
  assert.equal(cues.filter((c) => c.cue === 'pip').length, 5);
  assert.equal(cues.filter((c) => c.cue === 'go').length, 1);
});
check("a rolling start's 3-2-1: three ticks, no extra beeps (the cars' own cues sound)", () => {
  let prev: CountdownView | null = null;
  const cues: CountdownCue[] = [];
  const seen: number[] = [];
  for (const n of [3, 3, 2, 2, 1, 1] as const) {
    const v = countdownView(cdIn({ phase: 'racing', rollingStage: 'countdown', rollingCountdown: n }));
    assert.ok(v && v.kind === 'rolling' && v.ticks === 3 && v.full === n);
    seen.push(v.full);
    cues.push(countdownCue(prev, v));
    prev = v;
  }
  const go = countdownView(cdIn({ phase: 'racing', sinceGoMs: 100 }));
  cues.push(countdownCue(prev, go));
  assert.ok(cues.every((c) => c === null));
});
check('a long grid wait (over ten seconds) shows nothing yet; the formation shows nothing', () => {
  assert.equal(countdownView(cdIn({ toLightsS: 24 })), null);
  assert.equal(countdownView(cdIn({ phase: 'racing', rollingStage: 'formation' })), null);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
