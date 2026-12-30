/**
 * The guided first lap, as a state machine: what the car did in, the lesson's step out. It teaches one corner in the
 * order it is driven (throttle, brake where the line turns red, turn in, back on the power), then the way back when the
 * car is off the road, which is also how the timed lap starts.
 *
 * - A step passes only when the driver did it, on their own pedals and steering and with the car where it should be. The
 *   time spent only brings a second hint. Someone who can drive passes all four on the way through the first corner.
 * - A corner gone wrong (no brakes, too fast, off, round, the wrong way, stopped) puts the car back before it with a run
 *   up (`putBacks` counts them: the caller does it), says what went wrong meanwhile, and asks from the brakes again. After
 *   `EASIER_AFTER` of those less is asked. The brakes are always the driver's own to press, though, unless an assist has them.
 * - What an assist does for the driver is not asked for (`LessonAids`).
 *
 * Pure: no DOM, no three.js, no clock of its own. The course comes from lesson-course.ts, the car from useGuidedLap.ts.
 */

export type LessonStep = "throttle" | "brake" | "turn" | "power" | "reset" | "lap" | "done" | "skipped";
/** The steps the card counts, in order */
export const LESSON_STEPS = ["throttle", "brake", "turn", "power", "reset", "lap"] as const satisfies readonly LessonStep[];

/** Why the car was put back before the corner */
export type LessonNote = "noBrake" | "tooSlow" | "tooFast" | "off" | "power" | "spun" | "wrongWay" | "stopped";

/** The corner the lesson teaches, in metres along the lap */
export interface LessonCorner {
  /** Its number on the circuit, for the run-up (`DriveSession.practiseCorner`) */
  turn: number;
  /** 1: to the right, -1: to the left (as the steering's sign) */
  side: 1 | -1;
  /** Where the line turns red for this car at speed */
  brakeS: number;
  /** Where the braking is over and the car turns in, and the speed it has there (m/s) */
  turnInS: number;
  turnInMs: number;
  apexS: number;
  /** Out of the corner: the road is straight enough for full power */
  exitS: number;
}

export interface LessonCourse {
  lengthM: number;
  corner: LessonCorner;
  /** How far before the braking point the car can come from: the grid's distance or the run-up's (m) */
  approachM: number;
}

/** What an assist does for the driver, so the lesson doesn't ask for it */
export interface LessonAids {
  throttle: boolean;
  brake: boolean;
}

export interface LessonTick {
  type: "tick";
  /** Driving time since the last tick (s): none while paused */
  dtS: number;
  /** Along the lap (m) */
  s: number;
  speedMs: number;
  /** The driver's own pedals (0..1) and steering (-1..1, + right): never an assist's */
  throttle: number;
  brake: number;
  steer: number;
  onRoad: boolean;
  /** The car against the road's direction (rad, 0: straight along it) */
  headingErrorRad: number;
  /** The racing line under the car is red: brake now */
  red: boolean;
  /** The run-up to a flying start or to the corner: the car isn't the driver's yet */
  runUp: boolean;
  aids: LessonAids;
}

export type LessonEvent =
  | LessonTick
  /** The run started over: `lap` the driver's own restart (a flying lap), `corner` the car put back before a corner */
  | { type: "run"; to: "lap" | "corner" }
  /** The car crossed the line and closed a lap */
  | { type: "lap"; timeMs: number; valid: boolean }
  | { type: "skip" };

export interface LessonState {
  step: LessonStep;
  /** 1: the step has gone on a while (its second hint) */
  hint: 0 | 1;
  /** Brake: the line is red, now */
  now: boolean;
  /** What went wrong, from the put-back until the car is the driver's again and a moment longer */
  note: LessonNote | null;
  /** Counts the times the car should be put back before the corner: the caller does it as this rises */
  putBacks: number;
  /** Corners gone wrong, which make the next one easier */
  misses: number;
  /** The timed lap, once driven */
  result: { timeMs: number; valid: boolean } | null;
  // ---- What the step has seen so far
  /** The control asked for, held this long in all (s) */
  heldS: number;
  /** Time in the step (s), and time on end the car was stopped, off the road, round, the wrong way or away (s) */
  stepS: number;
  stillS: number;
  offS: number;
  backwardsS: number;
  awayS: number;
  /** The note has stayed this long since the car was handed over (s) */
  noteS: number;
  /** The line turned red on the way to the corner */
  sawRed: boolean;
  /** A put-back was asked for and the run it starts hasn't come yet */
  waiting: boolean;
}

/** The pedal or steering that counts as pressed, and for how long in all (s) */
const PRESSED = 0.25;
const PRESSED_EASY = 0.12;
const HELD_S = 0.3;
const STEERED = 0.08;
/** The throttle step is over at this speed (m/s): under way, whatever the car */
export const UNDER_WAY_MS = 14;
/** The corner's speed at turn-in with this much over still counts as braked for it */
const TURN_IN_MARGIN = 1.2;
const TURN_IN_MARGIN_EASY = 1.5;
/** Braking counts from this far before the line's red at most (m) */
const BRAKE_EARLY_M = 60;
const BRAKE_EARLY_EASY_M = 250;
/** Red this far before the corner's own braking point still belongs to it (a car faster than its guide): earlier is another corner's (m) */
const RED_EARLY_M = 180;
/** Less is asked after this many corners gone wrong */
export const EASIER_AFTER = 3;
/** Second hints: this long into a step without its control (s) */
const HINT_S: Record<"throttle" | "brake" | "turn" | "power" | "reset", number> = { throttle: 6, brake: 25, turn: 8, power: 4, reset: 12 };
/** Off the road, round or the wrong way for this long is a corner gone wrong (s) */
const OFF_S = 1.2;
const BACKWARDS_S = 1;
/** The car stopped: a hint, then put back (s) */
const STILL_HINT_S = 4;
const STILL_S = 10;
const STILL_MS = 1.5;
/** Away from the corner's stretch of road for this long (s): put back, with nothing said */
const AWAY_S = 2;
/** How far past the corner's exit still belongs to it (m) */
const PAST_EXIT_M = 250;
/** A note stays this long once the car is the driver's (s) */
const NOTE_S = 1.2;
/** Facing this far from the road's direction is round (rad) */
const ROUND_RAD = 1.75;

const CLEAR = { heldS: 0, stepS: 0, stillS: 0, offS: 0, backwardsS: 0, awayS: 0, sawRed: false, now: false, hint: 0 } as const;

export function startLesson(): LessonState {
  return { step: "throttle", note: null, putBacks: 0, misses: 0, result: null, noteS: 0, waiting: false, ...CLEAR };
}

export const lessonOver = (s: LessonState): boolean => s.step === "done" || s.step === "skipped";

/** How far `to` is ahead of `from` round the lap (m), negative behind: within half a lap either way */
export function aheadM(from: number, to: number, lengthM: number): number {
  const d = (((to - from) % lengthM) + lengthM) % lengthM;
  return d > lengthM / 2 ? d - lengthM : d;
}

const enter = (s: LessonState, step: LessonStep): LessonState => ({ ...s, ...CLEAR, step });

/** Back before the corner, from the brakes: `note` says why (null: the car was only elsewhere) */
const putBack = (s: LessonState, note: LessonNote | null): LessonState => ({
  ...s,
  ...CLEAR,
  step: s.step === "throttle" ? "throttle" : "brake",
  note,
  noteS: 0,
  putBacks: s.putBacks + 1,
  misses: s.misses + (note ? 1 : 0),
  waiting: true,
});

export function lessonNext(s: LessonState, e: LessonEvent, course: LessonCourse): LessonState {
  if (lessonOver(s)) return s;
  switch (e.type) {
    case "skip":
      return { ...enter(s, "skipped"), note: null };
    case "run":
      return started(s, e.to);
    case "lap":
      // The line crossed after the corner starts the timed lap; crossed again, it ends it
      if (s.step === "reset") return enter(s, "lap");
      return s.step === "lap" ? { ...enter(s, "done"), result: { timeMs: e.timeMs, valid: e.valid } } : s;
    case "tick":
      return tick(s, e, course);
  }
}

/** Off the road in the corner: what did it */
function offNote(s: LessonState): LessonNote {
  if (s.step === "power") return s.heldS > 0 ? "power" : "off";
  if (s.step === "turn") return "off";
  return s.heldS >= HELD_S ? "tooFast" : s.sawRed ? "noBrake" : "off";
}

function started(s: LessonState, to: "lap" | "corner"): LessonState {
  if (s.step === "reset" && to === "lap") return { ...enter(s, "lap"), waiting: false };
  if (s.step === "reset" || s.step === "lap" || s.step === "throttle") return { ...s, ...CLEAR, waiting: false };
  // The driver's own restart is no miss: the corner comes round again
  return { ...enter(s, "brake"), note: s.waiting ? s.note : null, waiting: false };
}

function tick(prev: LessonState, t: LessonTick, course: LessonCourse): LessonState {
  // The run the caller was asked for hasn't started, or is still coming up to its start: nothing is the driver's yet
  if (prev.waiting || t.runUp) return prev;
  const { corner } = course;
  const s: LessonState = { ...prev };
  const dt = t.dtS;
  s.stepS += dt;
  if (s.note !== null) {
    s.noteS += dt;
    if (s.noteS >= NOTE_S) s.note = null;
  }
  const speed = Math.abs(t.speedMs);
  const round = Math.abs(t.headingErrorRad) > ROUND_RAD;
  s.stillS = speed < STILL_MS ? s.stillS + dt : 0;
  s.offS = t.onRoad ? 0 : s.offS + dt;
  s.backwardsS = round ? s.backwardsS + dt : 0;

  if (s.step === "reset" || s.step === "lap") {
    // Nothing is judged here: in trouble, the restart just shown is what helps
    const trouble = s.stillS >= STILL_HINT_S || s.backwardsS >= BACKWARDS_S || s.offS >= STILL_HINT_S;
    s.hint = trouble || (s.step === "reset" && s.stepS >= HINT_S.reset) ? 1 : 0;
    return s;
  }

  if (s.step === "throttle") {
    if (t.throttle >= PRESSED) s.heldS += dt;
    if ((t.aids.throttle || s.heldS >= HELD_S) && speed >= UNDER_WAY_MS && !round) return enter(s, "brake");
    s.hint = s.stepS - s.heldS >= HINT_S.throttle ? 1 : 0;
    // On the power and still going nowhere (a wall, the grass): from a run-up instead
    if (s.heldS >= HELD_S && s.stillS >= STILL_S) return putBack(s, "stopped");
    if (s.offS >= STILL_S) return putBack(s, "off");
    return s;
  }

  // The corner
  const toApex = aheadM(t.s, corner.apexS, course.lengthM);
  const toTurnIn = aheadM(t.s, corner.turnInS, course.lengthM);
  const toBrake = aheadM(t.s, corner.brakeS, course.lengthM);
  const toExit = aheadM(t.s, corner.exitS, course.lengthM);
  if (s.backwardsS >= BACKWARDS_S) return putBack(s, speed > UNDER_WAY_MS / 2 ? "wrongWay" : "spun");
  if (s.offS >= OFF_S) return putBack(s, offNote(s));
  if (s.stillS >= STILL_S) return putBack(s, "stopped");
  // Nowhere near the corner (another one picked in the pause menu, a long way round): nothing to judge, back to it
  if (toBrake > course.approachM || toExit < -PAST_EXIT_M) {
    s.awayS += dt;
    return s.awayS >= AWAY_S ? putBack(s, null) : s;
  }
  s.awayS = 0;

  const easy = s.misses >= EASIER_AFTER;
  switch (s.step) {
    case "brake": {
      const red = t.red && toBrake <= RED_EARLY_M;
      s.sawRed ||= red;
      // (told at every corner on the way there)
      s.now = t.red && toApex > 0;
      if (t.brake >= (easy ? PRESSED_EASY : PRESSED) && (red || toBrake <= (easy ? BRAKE_EARLY_EASY_M : BRAKE_EARLY_M))) s.heldS += dt;
      const braked = t.aids.brake || s.heldS >= HELD_S;
      const slowed = speed <= corner.turnInMs * (easy ? TURN_IN_MARGIN_EASY : TURN_IN_MARGIN);
      // Slowed for it, and near it: the turn is next (a car braked early still has road to cover first)
      if (braked && slowed && toTurnIn <= BRAKE_EARLY_M) return enter(s, "turn");
      if (toApex <= 0) return putBack(s, braked || t.brake >= PRESSED ? "tooFast" : s.sawRed ? "noBrake" : "tooSlow");
      s.hint = s.stillS >= STILL_HINT_S || s.stepS >= HINT_S.brake ? 1 : 0;
      return s;
    }
    case "turn": {
      if (t.steer * corner.side >= STEERED) s.heldS += dt;
      if (toApex <= 0 && s.heldS >= HELD_S && t.onRoad) return enter(s, "power");
      // Out of the corner without a turn of the wheel: not on this road
      if (toExit <= 0) return putBack(s, "off");
      s.hint = s.stillS >= STILL_HINT_S || s.stepS >= HINT_S.turn ? 1 : 0;
      return s;
    }
    default: {
      if (t.throttle >= PRESSED) s.heldS += dt;
      if (toExit <= 0 && t.onRoad && (t.aids.throttle || s.heldS >= HELD_S * 2)) return enter(s, "reset");
      s.hint = s.stillS >= STILL_HINT_S || s.stepS - s.heldS >= HINT_S.power ? 1 : 0;
      return s;
    }
  }
}
