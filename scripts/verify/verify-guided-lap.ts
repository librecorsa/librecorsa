/**
 * The guided first lap (src/lib/tutorial): its state machine driven with made-up traces (a clean run, no brakes, off the
 * road, round, the wrong way, stopped, a skip at every step, a change of device), and the corner and target it picks from
 * the Test Pad's own data for a fast car and a slow one.
 *
 *   npx tsx scripts/verify/verify-guided-lap.ts
 */
import { readFileSync } from 'node:fs';
import { getActiveTrackData, setActiveTrack } from '../../src/lib/track-data';
import { F1Physics2026 } from '../../src/lib/f1-physics-2026';
import { cornerRunUpPoint } from '../../src/lib/sim/simulator-car';
import { DEFAULT_TRACK_ID, LISTED_TRACKS, type TrackInfo } from '../../src/lib/track-registry';
import {
  aheadM,
  EASIER_AFTER,
  LESSON_STEPS,
  lessonNext,
  lessonOver,
  startLesson,
  type LessonAids,
  type LessonCourse,
  type LessonState,
  type LessonStep,
  type LessonTick,
} from '../../src/lib/tutorial/guided-lap';
import { borrowedCircuit, racesOn, teachesOn } from '../../src/lib/tutorial/lesson-circuit';
import { lessonAids, lessonControls, lessonDevice, type LessonControl } from '../../src/lib/tutorial/lesson-controls';
import { DEFAULT_PLAYER_SETTINGS, type PlayerSettings } from '../../src/lib/settings/player-settings';
import { guideLapMs, lessonCourse, lessonTargetMs, LESSON_MAX_LENGTH_M, type CourseGuide, type CourseTrack } from '../../src/lib/tutorial/lesson-course';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(96)} ${detail}`);
  if (!ok) failures.push(name);
};

const COURSE: LessonCourse = {
  lengthM: 5000,
  corner: { turn: 2, side: 1, brakeS: 700, turnInS: 820, turnInMs: 42, apexS: 870, exitS: 950 },
  approachM: 900,
};
const NO_AIDS: LessonAids = { throttle: false, brake: false };
const DT = 0.05;

/** What the driver does at a place and speed; anything left out is the plain thing */
type Doing = Partial<Pick<LessonTick, 'throttle' | 'brake' | 'steer' | 'onRoad' | 'headingErrorRad' | 'aids'>> & { accel?: number; speedMs?: number };
type Driver = (at: { s: number; v: number; step: LessonStep; red: boolean; lap: number }) => Doing;

/** A driver who can: full throttle, brakes at the red, turns, and back on the power past the apex */
const good: Driver = ({ s, v, red }) => {
  if (s < 700) return { throttle: 1, accel: v < 85 ? 12 : 0 };
  if (s < 860) return red || v > 40 ? { brake: 0.9, accel: v > 36 ? -32 : 0, steer: s > 815 ? 0.4 : 0 } : { throttle: 0.2, steer: s > 815 ? 0.4 : 0 };
  return { throttle: 0.7, accel: 8, steer: s < 940 ? 0.3 : 0 };
};

/**
 * Drives the lesson as the game does: a tick every 50 ms, the car put back before the corner (after a run-up of 3 s) as
 * it is asked for. Returns the final state and what was seen on the way
 */
function drive(driver: Driver, opts: { from?: LessonState; s?: number; v?: number; maxS?: number; until?: (st: LessonState) => boolean; events?: (st: LessonState, tS: number) => LessonState } = {}) {
  let st = opts.from ?? startLesson();
  let s = opts.s ?? 0;
  let v = opts.v ?? 0;
  let runUpS = 0;
  let lap = 1;
  const steps: LessonStep[] = [st.step];
  const notes: string[] = [];
  const hints = new Set<string>();
  let t = 0;
  let sawNow = false;
  for (; t < (opts.maxS ?? 120) && !lessonOver(st); t += DT) {
    if (opts.until?.(st)) break;
    const c = COURSE.corner;
    // The line's own rule: red once the speed to lose needs most of the brakes left
    const d = aheadM(s, c.turnInS, COURSE.lengthM);
    const red = d > -20 && d < 400 && v > c.turnInMs && (v * v - c.turnInMs ** 2) / (2 * Math.max(8, d)) > 20;
    const does = driver({ s, v, step: st.step, red, lap });
    const before = st;
    st = lessonNext(
      st,
      {
        type: 'tick', dtS: DT, s, speedMs: v, throttle: does.throttle ?? 0, brake: does.brake ?? 0, steer: does.steer ?? 0,
        onRoad: does.onRoad ?? true, headingErrorRad: does.headingErrorRad ?? 0, red, runUp: runUpS > 0, aids: does.aids ?? NO_AIDS,
      },
      COURSE,
    );
    if (opts.events) st = opts.events(st, t);
    if (st.putBacks > before.putBacks) {
      notes.push(st.note ?? 'none');
      st = lessonNext(st, { type: 'run', to: 'corner' }, COURSE);
      s = 450;
      v = 80;
      runUpS = 3;
      steps.push(st.step);
      continue;
    }
    if (runUpS > 0) {
      runUpS -= DT;
      continue;
    }
    if (st.step !== steps[steps.length - 1]) steps.push(st.step);
    if (st.hint) hints.add(st.step);
    sawNow ||= st.now;
    v = does.speedMs ?? Math.max(0, v + (does.accel ?? 0) * DT);
    s += v * DT;
    if (s >= COURSE.lengthM) {
      s -= COURSE.lengthM;
      lap++;
      st = lessonNext(st, { type: 'lap', timeMs: 95_000, valid: true }, COURSE);
      if (st.step !== steps[steps.length - 1]) steps.push(st.step);
    }
  }
  return { st, steps, notes, hints, t, sawNow };
}

// ---- A clean run
{
  const corner = drive(good, { until: (st) => st.step === 'reset' });
  check('A clean run: throttle, brake, turn, power, then the reset, each once', corner.steps.join() === 'throttle,brake,turn,power,reset', corner.steps.join());
  check('... in the time the corner takes to drive, with nothing put back', corner.st.putBacks === 0 && corner.t < 25, `${corner.t.toFixed(1)} s`);
  check('... and told to brake while the line was red', corner.sawNow);
  const restarted = lessonNext(corner.st, { type: 'run', to: 'lap' }, COURSE);
  check('The restart it teaches starts the timed lap', restarted.step === 'lap');
  const again = lessonNext(restarted, { type: 'run', to: 'lap' }, COURSE);
  check('Restarted in the timed lap: the lap starts again', again.step === 'lap');
  const over = lessonNext(again, { type: 'lap', timeMs: 101_234, valid: false }, COURSE);
  check('The lap over the line ends the lesson with its time, valid or not', over.step === 'done' && over.result?.timeMs === 101_234 && over.result.valid === false);
  check('Nothing after the end moves it', lessonNext(over, { type: 'skip' }, COURSE) === over);
  const whole = drive(good, { maxS: 400 });
  check('Driving on over the line starts the timed lap too, and the next crossing ends it', whole.steps.join() === 'throttle,brake,turn,power,reset,lap,done', whole.steps.join());
}

// ---- Another corner's red on the way to it
{
  const tick = (s: number, more: Partial<LessonTick>): LessonTick => ({ type: 'tick', dtS: 0.1, s, speedMs: 60, throttle: 0, brake: 0, steer: 0, onRoad: true, headingErrorRad: 0, red: false, runUp: false, aids: NO_AIDS, ...more });
  let st: LessonState = { ...startLesson(), step: 'brake' };
  for (let s = 300; s < 360; s += 6) st = lessonNext(st, tick(s, { red: true, brake: 1 }), COURSE);
  check('Braked for a corner before it: told to there, but not counted for this one', st.now && st.heldS === 0 && !st.sawRed && st.step === 'brake');
  for (let s = 360; s < 880 && !st.note; s += 6) st = lessonNext(st, tick(s, { red: s > 700, throttle: 1 }), COURSE);
  check('... whose missed brakes are named', st.note === 'noBrake', String(st.note));
}

// ---- Nothing passes on a timer
{
  const idle = drive(() => ({}), { maxS: 300 });
  check('Hands off for five minutes: still on the throttle, with its second hint', idle.st.step === 'throttle' && idle.st.hint === 1 && idle.st.putBacks === 0);
  const rolling = drive(() => ({ speedMs: 30 }), { maxS: 12 });
  check('Moving with no throttle of the driver\'s own is not the throttle done', rolling.st.step === 'throttle');
}

// ---- No brakes
{
  const flat: Driver = ({ s }) => ({ throttle: 1, accel: s < 700 ? 12 : 0, steer: s > 820 ? 0.4 : 0 });
  const run = drive(flat, { maxS: 60 });
  check('Never on the brakes: put back each time, told so, never past the brakes', run.steps.every((x) => x === 'throttle' || x === 'brake') && run.notes.length >= 3 && run.notes.every((n) => n === 'noBrake'), run.notes.join());
  const late = drive(({ s, v }) => (s < 800 ? { throttle: 1, accel: 12 } : { brake: 1, accel: v > 60 ? -30 : 0, steer: 0.4 }), { maxS: 30, until: (st) => st.putBacks > 0 });
  check('Braking far too late is too fast', late.notes[0] === 'tooFast', late.notes.join());
  const slow = drive(({ v }) => ({ throttle: 0.4, accel: v < 25 ? 6 : 0, steer: 0.3 }), { maxS: 60, until: (st) => st.putBacks > 0 });
  check('Too slow for the line to turn red: said, and put back with a run-up', slow.notes[0] === 'tooSlow', slow.notes.join());
  // Braked, but only on the way down the straight: the corner itself is still to be braked for
  const early = drive(({ s, v }) => (s > 200 && s < 300 ? { brake: 1, accel: -30 } : { throttle: 1, accel: v < 60 ? 10 : 0 }), { maxS: 40, until: (st) => st.putBacks > 0 || st.step === 'turn' });
  check('A dab of brake long before the corner does not count', early.st.step === 'brake' && early.notes.length === 1);
}

// ---- A corner gone wrong
{
  const off: Driver = (at) => (at.s > 860 ? { ...good(at), onRoad: false } : good(at));
  const run = drive(off, { maxS: 60, until: (st) => st.putBacks > 0 });
  check('Off the road in the corner: back before it, from the brakes again', run.st.putBacks === 1 && run.steps[run.steps.length - 1] === 'brake' && run.notes[0] === 'off', `${run.notes} ${run.steps}`);
  check('... and what went wrong is said through the run-up', drive(off, { maxS: 60, until: (st) => st.note === 'off' }).st.note === 'off');
  const spin = drive((at) => (at.s > 900 ? { ...good(at), headingErrorRad: 2.6, accel: -40 } : good(at)), { maxS: 60, until: (st) => st.putBacks > 0 });
  check('Round on the way out: put back', spin.notes[0] === 'spun' || spin.notes[0] === 'wrongWay', spin.notes.join());
  const power = drive((at) => (at.s > 905 ? { ...good(at), onRoad: false } : good(at)), { maxS: 60, until: (st) => st.putBacks > 0 });
  check('Off the road on the power: too much of it', power.notes[0] === 'power', power.notes.join());
  const back = drive((at) => (at.step === 'throttle' ? good(at) : { throttle: 0.5, speedMs: 20, headingErrorRad: Math.PI }), { maxS: 60, until: (st) => st.putBacks > 0 });
  check('The wrong way: put back', back.notes[0] === 'wrongWay', back.notes.join());
  const stop = drive((at) => (at.s < 400 ? good(at) : { brake: 1, accel: -30 }), { maxS: 60, until: (st) => st.putBacks > 0 });
  check('Stopped short of the corner: a hint, then put back', stop.hints.has('brake') && stop.notes[0] === 'stopped', `${[...stop.hints]} ${stop.notes}`);
  const wall = drive(() => ({ throttle: 1, speedMs: 0 }), { maxS: 60, until: (st) => st.putBacks > 0 });
  check('On the power against a wall from the start: put back rather than stuck', wall.notes[0] === 'stopped');
  const away = drive(good, { from: { ...startLesson(), step: 'turn' }, s: 2500, v: 50, maxS: 20, until: (st) => st.putBacks > 0 });
  check('Somewhere else on the circuit: brought to the corner, no miss counted', away.notes[0] === 'none' && away.st.misses === 0);
  const coast = drive((at) => (at.s > 870 ? { speedMs: 30, steer: at.s < 940 ? 0.3 : 0 } : good(at)), { maxS: 40, until: (st) => st.hint === 1 && st.step === 'power' });
  check('No power out of the corner: its second hint', coast.st.step === 'power' && coast.st.hint === 1);
}

// ---- Someone who struggles: less is asked, never nothing
{
  let tries = 0;
  const learner: Driver = (at) => {
    // Lightly on the brakes, early: not enough at first
    if (at.s < 480) tries = Math.max(tries, 1);
    if (at.s < 560) return { throttle: 1, accel: at.v < 85 ? 10 : 0 };
    if (at.s < 870) return { brake: 0.15, accel: at.v > 55 ? -14 : 0, steer: at.s > 815 ? 0.4 : 0 };
    return { throttle: 0.7, accel: 4, steer: at.s < 940 ? 0.3 : 0 };
  };
  const run = drive(learner, { maxS: 200, until: (st) => st.step === 'reset' });
  check(`A timid driver gets through once less is asked (after ${EASIER_AFTER} misses)`, run.st.step === 'reset' && run.st.misses === EASIER_AFTER, `${run.st.misses} misses, ${run.t.toFixed(0)} s`);
  const never = drive(({ s }) => ({ throttle: 1, accel: s < 700 ? 12 : 0, steer: 0.4 }), { maxS: 200 });
  check('... but the brakes are never passed without a press', never.st.step === 'brake' && never.st.misses > EASIER_AFTER + 3);
}

// ---- Skipping, at each step
for (const step of LESSON_STEPS) {
  const st = lessonNext({ ...startLesson(), step }, { type: 'skip' }, COURSE);
  check(`Skipped at "${step}": over at once`, st.step === 'skipped' && lessonOver(st));
}
{
  const waiting = drive(({ s }) => ({ throttle: 1, accel: s < 700 ? 12 : 0 }), { until: (st) => st.waiting, maxS: 60 });
  check('... during a run-up too', lessonNext(waiting.st, { type: 'skip' }, COURSE).step === 'skipped');
}

// ---- The device changes on the way, and what an assist does is not asked for
{
  const auto: LessonAids = { throttle: true, brake: true };
  // From the keyboard to a touch screen's own throttle and brakes half way down the straight: nothing is pressed again
  const swapped = drive((at) => {
    const g = good(at);
    return at.s < 400 ? g : { ...g, throttle: 0, brake: 0, aids: auto };
  }, { until: (st) => st.step === 'reset', maxS: 60 });
  check('To a device whose assists have the pedals: the lesson goes on from the same step', swapped.steps.join() === 'throttle,brake,turn,power,reset' && swapped.st.putBacks === 0, swapped.steps.join());
  const handsOff = drive((at) => ({ ...good(at), throttle: 0, brake: 0, aids: auto }), { until: (st) => st.step === 'reset', maxS: 60 });
  check('With the assists from the start only the steering is asked for', handsOff.steps.join() === 'throttle,brake,turn,power,reset');
  const noSteer = drive((at) => ({ ...good(at), throttle: 0, brake: 0, steer: 0, aids: auto }), { until: (st) => st.step === 'reset', maxS: 60 });
  check('... and it is asked for', noSteer.st.step !== 'reset' && noSteer.st.putBacks > 0);
  const back = drive((at) => (at.s < 600 ? { ...good(at), throttle: 0, aids: auto } : { ...good(at), brake: 0, accel: 0 }), { until: (st) => st.putBacks > 0, maxS: 60 });
  check('Back to the driver\'s own pedals: the brakes are theirs to press again', back.notes[0] === 'noBrake', back.notes.join());
}

// ---- The driver's own restart on the way
{
  const mid = drive(good, { until: (st) => st.step === 'turn' });
  const st = lessonNext(mid.st, { type: 'run', to: 'lap' }, COURSE);
  check('Restarted half way: the corner again from the brakes, no miss counted', st.step === 'brake' && st.misses === 0 && st.note === null);
  check('... and restarted before moving off, still the throttle', lessonNext(startLesson(), { type: 'run', to: 'lap' }, COURSE).step === 'throttle');
}

// ---- The timed lap: help when in trouble
{
  const lap: LessonState = { ...startLesson(), step: 'lap' };
  check('Stopped or off in the timed lap: the way to start again', drive(() => ({ onRoad: false, speedMs: 5 }), { from: lap, maxS: 6 }).st.hint === 1);
  check('... and none while it goes well', drive((at) => ({ ...good(at) }), { from: lap, s: 0, v: 60, maxS: 10 }).st.hint === 0);
}

// ---- The corner and the target, from a circuit's own data
{
  setActiveTrack('test_pad', JSON.parse(readFileSync('test-content/tracks/test_pad/track_data.json', 'utf8')));
  const track = getActiveTrackData(1200);
  const car = new F1Physics2026(track);
  const guide = car.brakingGuide!;
  const gridS = track.spawnGrid[0]?.s ?? 0;
  const runUp = (turn: number) => cornerRunUpPoint(track, turn).s;
  const course = lessonCourse(track, guide, gridS, runUp);
  const c = course?.corner;
  check('The Test Pad has a corner to teach on', Boolean(c && c.turn > 0), c ? `T${c.turn} brakes ${c.brakeS.toFixed(0)} apex ${c.apexS.toFixed(0)} exit ${c.exitS.toFixed(0)}` : 'none');
  if (course && c) {
    const L = track.totalLengthM;
    const order = [aheadM(gridS, c.brakeS, L), aheadM(c.brakeS, c.turnInS, L), aheadM(c.turnInS, c.apexS, L), aheadM(c.apexS, c.exitS, L)];
    check('... its places in the order they are driven', order.every((d) => d > 0), order.map((d) => d.toFixed(0)).join());
    check('... far enough from the grid to get up to speed, with the run-up before the braking', order[0] >= 250 && aheadM(runUp(c.turn), c.brakeS, L) >= 30);
    check('... on the side the road bends', Math.sign(track.getSampleAtDistance(c.apexS).curvature) === c.side);
    check('... and the grid inside its approach', course.approachM > order[0]);
  }
  // A car half as fast everywhere: gentler braking, still a corner
  const capped = Array.from(guide.speedMs, (v) => Math.min(v, 30));
  const slow: CourseGuide = { speedMs: capped, brakingZone: capped.map((v, i) => (capped[(i + 1) % capped.length] < v - 0.01 ? 1 : 0)) };
  const kart = lessonCourse(track, slow, gridS, runUp);
  check('A slow car gets one it brakes for too', kart !== null && kart.corner.turnInMs <= 30, kart ? `T${kart.corner.turn}` : 'none');
  // An oval taken flat out
  const oval: CourseTrack = { totalLengthM: 2000, getSampleAtDistance: () => ({ turnNumber: 1, curvature: 0.004 }) };
  check('Nothing to brake for: no course, so the lesson goes elsewhere', lessonCourse(oval, { speedMs: new Array(400).fill(80), brakingZone: new Array(400).fill(0) }, 0, () => 0) === null);
  check('No braking guide: no course', lessonCourse(track, null, gridS, runUp) === null);
  const lapMs = guideLapMs(track, guide);
  check('A lap at the guide\'s speeds is a lap', lapMs !== null && lapMs > 20_000 && lapMs < 90_000, `${lapMs} ms`);

  const t = lessonTargetMs(90_000, 'semi_pro', 'controller')!;
  check('The target is easier than the AI by a third or more, on a whole second', t >= 120_000 && t <= 140_000 && t % 1000 === 0, `${t}`);
  check('... easier still with less help and coarser controls', lessonTargetMs(90_000, 'pro', 'controller')! > t && lessonTargetMs(90_000, 'semi_pro', 'touch')! > t && lessonTargetMs(90_000, 'assisted', 'controller')! < t);
  check('... and none without a lap of the AI\'s', lessonTargetMs(null, 'pro', 'wheel') === null);
}

// ---- The circuits the game ships
{
  const index = JSON.parse(readFileSync('public/tracks/index.json', 'utf8')) as { id: string; lengthM: number; type?: string }[];
  const home = index.find((x) => x.id === DEFAULT_TRACK_ID);
  check('The circuit the lesson goes to is one it can be taught on', Boolean(home && home.type !== 'hillclimb' && home.type !== 'freeroam' && home.lengthM <= LESSON_MAX_LENGTH_M), home?.id);
}

// ---- Where it is taught
{
  const info = (id: string, lengthM: number, type?: TrackInfo['type']): TrackInfo => ({ ...LISTED_TRACKS[0], id, lengthM, type });
  check('Not on a hill climb, streets without laps, or a very long circuit', !LISTED_TRACKS.some((t) => teachesOn(t.id) && (t.type === 'hillclimb' || t.type === 'freeroam' || t.lengthM > LESSON_MAX_LENGTH_M)));
  check('... which goes to the game\'s first circuit', borrowedCircuit([info('short', 3000), info(DEFAULT_TRACK_ID, 4000)]) === DEFAULT_TRACK_ID);
  check('... or, in a copy without it, one that copy has', LISTED_TRACKS.some((t) => t.id === borrowedCircuit()) && teachesOn(borrowedCircuit()!) && racesOn(borrowedCircuit()!), String(borrowedCircuit()));
  check('... the shortest that will do', borrowedCircuit([info('long', 7000), info('short', 3000), info('hill', 1000, 'hillclimb'), info('city', 2000, 'freeroam')]) === 'short');
  check('... and nowhere without a circuit that will do', borrowedCircuit([info('ring', 20_800), info('hill', 1000, 'hillclimb')]) === null);
}

// ---- The controls it names: the player's own, on the device in their hands
{
  const own: PlayerSettings = DEFAULT_PLAYER_SETTINGS;
  const is = (a: LessonControl | null, b: LessonControl | null) => JSON.stringify(a) === JSON.stringify(b);
  const keys = lessonControls('keyboard', own, 1);
  check('Keyboard: the bound keys, and the corner\'s own side', is(keys.throttle, { key: own.keys.throttle[0] }) && is(keys.brake, { key: own.keys.brake[0] }) && is(keys.steer, { key: own.keys.steerRight[0] }) && is(lessonControls('keyboard', own, -1).steer, { key: own.keys.steerLeft[0] }) && is(keys.restart, { key: own.keys.restart[0] }));
  const rebound = lessonControls('keyboard', { ...own, keys: { ...own.keys, throttle: ['KeyI'], restart: [] } }, 1);
  check('... rebound ones too, and none where nothing is bound', is(rebound.throttle, { key: 'KeyI' }) && rebound.restart === null);
  check('... the button that skips is the MFD\'s page button, else the one that opens it, else the card\'s own',
    is(keys.skip, { key: own.keys.mfdPage[0] }) && !keys.skipOnToggle &&
    lessonControls('keyboard', { ...own, keys: { ...own.keys, mfdPage: [], mfd: ['KeyM'] } }, 1).skipOnToggle &&
    lessonControls('keyboard', { ...own, keys: { ...own.keys, mfdPage: [], mfd: [] } }, 1).skip === null);
  const mouse = { ...own, mouseSteer: true, mousePedals: { ...own.mousePedals, mode: 'height' as const, invert: false } };
  const m = lessonControls('keyboard', mouse, 1);
  check('Mouse: its steering and its pedals', is(m.steer, { name: 'mouse' }) && is(m.throttle, { name: 'mouseForward' }) && is(m.brake, { name: 'mouseBack' }));
  check('... turned over, and on its buttons',
    is(lessonControls('keyboard', { ...mouse, mousePedals: { ...mouse.mousePedals, invert: true } }, 1).throttle, { name: 'mouseBack' }) &&
    is(lessonControls('keyboard', { ...mouse, mousePedals: { ...mouse.mousePedals, mode: 'buttons' } }, 1).brake, { name: 'mouseRight' }));
  const pad = lessonControls('controller', own, 1);
  check('Controller: the triggers, the steering stick, its restart', is(pad.throttle, { pad: 7 }) && is(pad.brake, { pad: 6 }) && is(pad.steer, { stick: 'left', dir: 'right' }) && is(pad.restart, own.padButtons.restart == null ? null : { pad: own.padButtons.restart }));
  const sticks = lessonControls('controller', { ...own, padTuning: { ...own.padTuning, steerStick: 'right', pedalSources: { throttle: { kind: 'axis', axis: 1, sign: -1 }, brake: { kind: 'axis', axis: 1, sign: 1 } } } } as PlayerSettings, -1);
  check('... pedals on a stick, steering on the other', is(sticks.throttle, { stick: 'left', dir: 'up' }) && is(sticks.brake, { stick: 'left', dir: 'down' }) && is(sticks.steer, { stick: 'right', dir: 'left' }));
  const wheel = lessonControls('wheel', own, 1);
  check('Wheel: its pedals and rim by name, a button it lacks from the keyboard', is(wheel.throttle, { name: 'throttle' }) && is(wheel.steer, { name: 'wheel' }) && is(wheel.restart, own.wheel.buttons.restart ? { wheel: own.wheel.buttons.restart } : { key: own.keys.restart[0] }));
  const touch = lessonControls('touch', { ...own, touch: { ...own.touch, tiltSteer: true } }, 1);
  check('Touch: tilt or the steering pad, and nothing to press for the way back or to skip but the card', is(touch.steer, { name: 'tilt' }) && is(lessonControls('touch', { ...own, touch: { ...own.touch, tiltSteer: false } }, 1).steer, { name: 'steering' }) && touch.restart === null && touch.skip === null);
  check('Automatic gears: nothing said about them, on any device', (['keyboard', 'controller', 'wheel', 'touch'] as const).every((d) => lessonControls(d, { ...own, autoGearbox: true }, 1).gearUp === null));
  check('... manual ones: the shift up', lessonControls('keyboard', { ...own, autoGearbox: false }, 1).gearUp !== null && lessonControls('controller', { ...own, autoGearbox: false }, 1).gearUp !== null);
  check('The device in their hands counts over the one set up; touch where it shows and nothing else is', lessonDevice('controller', 'keyboard', true) === 'controller' && lessonDevice(undefined, 'keyboard', true) === 'touch' && lessonDevice(undefined, 'keyboard', false) === 'keyboard' && lessonDevice(undefined, 'wheel', true) === 'wheel');
  const auto = { autoThrottle: true, autoBrake: 'high' as const };
  check('The touch controls\' own throttle and brakes are not asked for, and only on touch', lessonAids('touch', auto).throttle && lessonAids('touch', auto).brake && !lessonAids('controller', auto).throttle && !lessonAids('touch', { ...auto, autoBrake: 'low' }).brake);
}

if (failures.length) {
  console.error(`\n${failures.length} failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll guided lap checks passed.');
