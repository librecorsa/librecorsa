/**
 * The rules of a free-roam map's speed traps and sprints (data.ts), worked out from where the player's car is each
 * frame and what the simulation's clock said at that place:
 *
 * - a line is crossed between two readings, anywhere across its street; the time and the speed there are put between
 *   the two in proportion to the way, so neither the frame rate nor a pause (the clock stands) moves them;
 * - a speed trap reads either way; a sprint starts only in its own direction, and starts afresh each time it is crossed,
 *   its own start or another's, whatever was running;
 * - a sprint follows its route: progress along it gives its split times and the next turn, and its finish line ends it
 *   only near the route's end, so no short cut to the line counts;
 * - it ends untimed when the car is put somewhere else (a flashback, back to the start), is another car, is away from the
 *   route for some seconds, stands still for long, or the player gives it up.
 *
 * The lap of the map is nowhere in this. No DOM, no three.js, nothing kept but what is running.
 */
import { placeOnRoute, type RoutePlace, type Sprint, type SpeedTrap, type StreetEvents, type StreetGate } from "./data";

/** Slower than this over a speed trap's line is parking, not driving (m/s) */
export const TRAP_MIN_MS = 20 / 3.6;
/** How far beyond the kerbs a line still counts: a car with two wheels up on one (m) */
export const GATE_KERB_M = 1.5;
/** Away from the route: this far from the middle of its streets (m, more than any of them is wide), for this long (s) */
export const OFF_ROUTE_M = 16;
export const OFF_ROUTE_S = 4;
/** Standing: slower than this (m/s), for this long (s) */
export const STANDING_MS = 1;
export const STANDING_S = 20;
/** The finish line counts from this far before the route's end (m) */
export const FINISH_NEAR_M = 60;
/** A turn stays the next one until the car is this far into its junction (m) */
export const TURN_BEGUN_M = 8;
/** Readings further apart than this (s) say nothing of the way between them: no line is taken as crossed */
export const READING_GAP_S = 2;
/** A car that moved further than its speed carries it was put there: this much more, and this far (m) on top */
const JUMP_SHARE = 1.5;
const JUMP_M = 3;
/** How far along the route from its last place a car is looked for, back and on (m) */
const BACK_M = 40;
const ON_M = 40;

/** The player's car at one moment */
export interface StreetReading {
  /** The simulation's clock when the car was here (s) */
  timeS: number;
  x: number;
  z: number;
  speedMs: number;
  carId: string;
  /** Another number each time the car has been put somewhere rather than driven there */
  placement: number;
  /** The game drives it (the autopilot) */
  autopilot: boolean;
}

export type SprintEnd = "moved" | "car" | "route" | "standing" | "quit";

export interface SprintRun {
  readonly sprint: Sprint;
  readonly carId: string;
  readonly startedS: number;
  /** How far along the route it is (m) */
  m: number;
  /** The split times taken so far (s) */
  readonly splits: number[];
  /** The next of `sprint.turns`; their count when only the finish is left */
  turn: number;
  /** The autopilot has driven some of it */
  autopilot: boolean;
}

export type StreetEvent =
  | { kind: "trap"; trap: SpeedTrap; speedKmh: number; carId: string; autopilot: boolean }
  | { kind: "started"; run: SprintRun }
  | { kind: "split"; run: SprintRun; index: number; timeS: number }
  | { kind: "finished"; run: SprintRun; timeS: number }
  | { kind: "ended"; run: SprintRun; why: SprintEnd };

export class StreetEventRules {
  /** The sprint under way */
  run: SprintRun | null = null;
  /** The clock at the last reading (s) */
  timeS = NaN;

  private readonly last: StreetReading = { timeS: NaN, x: 0, z: 0, speedMs: 0, carId: "", placement: 0, autopilot: false };
  private offSinceS = NaN;
  private stillSinceS = NaN;
  private readonly place: RoutePlace = { m: 0, offM: 0 };

  constructor(private readonly events: StreetEvents, private readonly emit: (event: StreetEvent) => void) {}

  /** One frame with the player at the wheel. Frames without a reading (a replay being watched) are simply left out */
  update(now: StreetReading): void {
    const { last } = this;
    if (!Number.isFinite(now.timeS + now.x + now.z + now.speedMs)) return;
    const dtS = now.timeS - last.timeS;
    // Two frames of one simulation step: nothing moved
    if (dtS === 0 && now.placement === last.placement && now.carId === last.carId) return;
    this.timeS = now.timeS;
    if (Number.isFinite(last.timeS)) {
      const wayM = Math.hypot(now.x - last.x, now.z - last.z);
      const moved = now.placement !== last.placement || dtS < 0 || wayM > Math.max(now.speedMs, last.speedMs) * dtS * JUMP_SHARE + JUMP_M;
      if (now.carId !== last.carId) this.end("car");
      else if (moved) this.end("moved");
      else this.drive(now, dtS, wayM);
    }
    last.timeS = now.timeS;
    last.x = now.x;
    last.z = now.z;
    last.speedMs = now.speedMs;
    last.carId = now.carId;
    last.placement = now.placement;
    last.autopilot = now.autopilot;
  }

  /** The player gives the sprint under way up */
  giveUp(): void {
    this.end("quit");
  }

  private drive(now: StreetReading, dtS: number, wayM: number): void {
    const { last, events } = this;
    const autopilot = now.autopilot || last.autopilot;
    const judged = dtS <= READING_GAP_S && wayM > 0;
    if (judged) {
      for (const trap of events.traps) {
        const t = this.crossing(trap, now, true);
        if (Number.isNaN(t)) continue;
        const speedMs = last.speedMs + t * (now.speedMs - last.speedMs);
        if (speedMs >= TRAP_MIN_MS) this.emit({ kind: "trap", trap, speedKmh: speedMs * 3.6, carId: now.carId, autopilot });
      }
    }
    if (this.run) this.follow(this.run, now, dtS, wayM, autopilot, judged);
    if (!judged) return;
    for (const sprint of events.sprints) {
      const t = this.crossing(sprint.start, now, false);
      if (Number.isNaN(t)) continue;
      this.run = { sprint, carId: now.carId, startedS: last.timeS + t * dtS, m: (1 - t) * wayM, splits: [], turn: 0, autopilot };
      this.offSinceS = NaN;
      this.stillSinceS = NaN;
      this.emit({ kind: "started", run: this.run });
    }
  }

  private follow(run: SprintRun, now: StreetReading, dtS: number, wayM: number, autopilot: boolean, judged: boolean): void {
    const { last, place } = this;
    const { sprint } = run;
    run.autopilot ||= autopilot;
    const before = run.m;
    placeOnRoute(sprint, now.x, now.z, before - BACK_M - wayM, before + ON_M + wayM, place);
    const off = place.offM > OFF_ROUTE_M;
    // Away from the route its place on it stays where it left: a block driven round is not progress
    if (!off) run.m = place.m;
    while (run.splits.length < sprint.splits.length && run.m >= sprint.splits[run.splits.length]) {
      const at = sprint.splits[run.splits.length];
      const t = run.m > before ? Math.min(Math.max((at - before) / (run.m - before), 0), 1) : 1;
      run.splits.push(last.timeS + t * dtS - run.startedS);
      this.emit({ kind: "split", run, index: run.splits.length - 1, timeS: run.splits[run.splits.length - 1] });
    }
    run.turn = nextTurn(sprint, run.m);
    if (judged && run.m >= sprint.lengthM - FINISH_NEAR_M) {
      const t = this.crossing(sprint.finish, now, false);
      if (!Number.isNaN(t)) {
        this.run = null;
        this.emit({ kind: "finished", run, timeS: last.timeS + t * dtS - run.startedS });
        return;
      }
    }
    this.offSinceS = off ? (Number.isNaN(this.offSinceS) ? now.timeS : this.offSinceS) : NaN;
    this.stillSinceS = now.speedMs < STANDING_MS ? (Number.isNaN(this.stillSinceS) ? now.timeS : this.stillSinceS) : NaN;
    if (now.timeS - this.offSinceS >= OFF_ROUTE_S) this.end("route");
    else if (now.timeS - this.stillSinceS >= STANDING_S) this.end("standing");
  }

  /** How far between the last reading and this one (0..1) the car crossed a gate's line; NaN: it did not */
  private crossing(gate: StreetGate, now: StreetReading, eitherWay: boolean): number {
    const { last } = this;
    const a = (last.x - gate.x) * gate.dirX + (last.z - gate.z) * gate.dirZ;
    const b = (now.x - gate.x) * gate.dirX + (now.z - gate.z) * gate.dirZ;
    // On the line counts as past it, so a car that stops on it crosses it once
    if (!((a < 0 && b >= 0) || (eitherWay && a >= 0 && b < 0))) return NaN;
    const t = a / (a - b);
    const x = last.x + t * (now.x - last.x) - gate.x;
    const z = last.z + t * (now.z - last.z) - gate.z;
    return Math.abs(z * gate.dirX - x * gate.dirZ) <= gate.widthM / 2 + GATE_KERB_M ? t : NaN;
  }

  private end(why: SprintEnd): void {
    const { run } = this;
    this.run = null;
    if (run) this.emit({ kind: "ended", run, why });
  }
}

/** The turn ahead of a place on the route: its place in `sprint.turns`, or their count past the last */
export function nextTurn(sprint: Sprint, m: number): number {
  let i = 0;
  while (i < sprint.turns.length && m > sprint.turns[i].atM + TURN_BEGUN_M) i++;
  return i;
}
