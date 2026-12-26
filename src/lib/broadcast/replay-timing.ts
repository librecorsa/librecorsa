/**
 * A race's timing at any moment of its replay, from what the replay recorded (sim/replay-buffer.ts): the running order,
 * the gaps on the road, laps and their times, the pit lane, who is out and who has finished. It reads the same however
 * the moment is reached (played, sought, slowed down or backwards), so the broadcast's graphics and a clip made from
 * the replay always agree. No DOM and no three.js in here.
 */
import { REPLAY_FIELD, REPLAY_FLAG_PIT, type ReplayBuffer } from "@/lib/sim/replay-buffer";

/** The order and the gaps are taken this often (s): a tower that changes every frame can't be read */
export const BOARD_STEP_S = 0.5;
/** The arrows beside a place compare it with this long ago (s) */
const TREND_S = 4;
/** The lap's lines are looked for at this step (s) and then narrowed down between two frames */
const SCAN_STEP_S = 0.25;
/** A car standing still this long (s) outside the pit lane, to the end of the recording, is out of the race */
const OUT_AFTER_S = 8;
/** Under this a car stands still (km/h) */
const STILL_KMH = 3;
/** A lap time read off the frames within this of one the game itself timed is that one (ms) */
const SAME_LAP_MS = 90;

export interface TimingRow {
  id: string;
  /** 1: leading */
  position: number;
  /** Places won (+) or lost (−) in the last few seconds */
  moved: number;
  /** The lap it is on (1: the first); 0 before it has crossed the line */
  lap: number;
  /** Whole laps behind the leader */
  lapsDown: number;
  /** Behind the leader (s); null for the leader, and where the recording can't say */
  gapS: number | null;
  /** Behind the car in front (s) */
  intervalS: number | null;
  /** Whole laps behind the car in front */
  intervalLaps: number;
  pit: boolean;
  out: boolean;
  finished: boolean;
  lastLapMs: number | null;
  bestLapMs: number | null;
}

export interface TimingBoard {
  /** The moment it is for (s) */
  tS: number;
  rows: readonly TimingRow[];
  /** The lap the leader is on */
  lap: number;
  /** Every car's best lap so far: the fastest */
  fastest: { id: string; ms: number } | null;
}

/** Two cars close enough to fight, for as long as they were */
export interface TimingBattle {
  fromS: number;
  toS: number;
  /** The one in front when it began */
  ahead: string;
  behind: string;
  /** The place fought for */
  position: number;
  /** The closest they were (s) */
  closestS: number;
}

export interface FastestLapMoment {
  tS: number;
  id: string;
  ms: number;
}

/** A car's clock at a moment */
export interface LapClock {
  lap: number;
  currentMs: number | null;
  /** The lap that ended last, its time, and when that was (s) */
  lastLap: number;
  lastMs: number | null;
  lastAtS: number | null;
  bestMs: number | null;
}

interface CarLaps {
  id: string;
  col: number;
  /** `lineS[k]`: when it crossed the line to end lap k (0: the start) */
  lineS: number[];
  /** When it stopped for good (s) */
  outS: number;
  finishS: number;
  /** Laps done at its finish */
  finishLaps: number;
  /** Lap times the game itself gave, as they were set */
  bests: { tS: number; ms: number }[];
  /** On a hill climb: each run over the start line, and over the finish (Infinity: it never got there) */
  runs: { fromS: number; toS: number }[];
}

export interface ReplayTimingOptions {
  /** One lap (m) */
  lengthM: number;
  /** The race's length in laps, when it has one */
  totalLaps?: number | null;
  /** Where the finish line is (m from the start line) on a course driven one way, a hill climb: each run is timed to it */
  finishM?: number;
}

/** Further than this between two looks (m) is no driving: the car was put somewhere else */
const RUN_STEP_M = 200;

export class ReplayTiming {
  /** The recording is a race: its cars have a race distance */
  readonly isRace: boolean;
  /** When the race began (s): the first car to move; the recording's start when it began later */
  readonly raceStartS: number;
  /** The winner over the line (s); Infinity while nobody is */
  readonly wonS: number;
  readonly fastestLaps: readonly FastestLapMoment[];
  private readonly cars: CarLaps[] = [];
  private readonly lengthM: number;
  private readonly finishM: number | null;
  private readonly boards = new Map<number, TimingBoard>();
  private battlesFound: TimingBattle[] | null = null;

  constructor(
    private readonly buffer: ReplayBuffer,
    options: ReplayTimingOptions
  ) {
    this.lengthM = Math.max(1, options.lengthM);
    this.finishM = options.finishM ?? null;
    for (const id of buffer.carIds()) {
      const col = buffer.columnOf(id);
      if (col >= 0) this.cars.push({ id, col, lineS: [], outS: Infinity, finishS: Infinity, finishLaps: 0, bests: [], runs: [] });
    }
    const scan = this.scan();
    this.isRace = scan.raced;
    this.raceStartS = scan.startS;
    for (const e of buffer.events()) if (e.kind === "best" && e.value > 0) this.cars.find((c) => c.id === e.a)?.bests.push({ tS: e.tS, ms: e.value });
    this.wonS = this.isRace ? this.finishes(options.totalLaps ?? null) : Infinity;
    this.fastestLaps = this.fastest();
  }

  /** The timing at a moment, a step of `BOARD_STEP_S` at a time. Null outside a race */
  boardAt(tS: number): TimingBoard | null {
    if (!this.isRace || !Number.isFinite(tS)) return null;
    const step = Math.floor(tS / BOARD_STEP_S + 1e-6);
    const known = this.boards.get(step);
    if (known) return known;
    const at = Math.min(this.buffer.endS, Math.max(this.buffer.startS, step * BOARD_STEP_S));
    const board = this.board(at);
    if (this.boards.size > 400) this.boards.clear();
    this.boards.set(step, board);
    return board;
  }

  /** How far apart two cars are on the road (s), to the frame; null when the recording can't say */
  gapBetween(aheadId: string, behindId: string, tS: number): number | null {
    const ahead = this.cars.find((c) => c.id === aheadId);
    const behind = this.cars.find((c) => c.id === behindId);
    if (!ahead || !behind) return null;
    const d = this.distAt(behind.col, tS);
    if (Number.isNaN(d) || d > this.distAt(ahead.col, tS)) return null;
    const passed = this.timeAtDist(ahead.col, d, tS);
    return passed === null ? null : Math.max(0, tS - passed);
  }

  /** The lap time a car is on, and the ones behind it, at a moment: the followed car's clock */
  lapClock(id: string, tS: number): LapClock | null {
    const car = this.cars.find((c) => c.id === id);
    if (!car) return null;
    if (this.finishM !== null) return this.runClock(car, tS);
    let k = car.lineS.length - 1;
    while (k >= 0 && !(car.lineS[k] <= tS)) k--;
    const started = k >= 0 ? car.lineS[k] : null;
    return {
      lap: k + 1,
      currentMs: started !== null ? (tS - started) * 1000 : null,
      lastLap: Math.max(1, k),
      lastMs: this.lapMs(car, k),
      lastAtS: k >= 1 ? car.lineS[k] : null,
      bestMs: this.bestMs(car, k),
    };
  }

  /** The same on a hill climb: the clock stops at the finish line, and starts again with the next run */
  private runClock(car: CarLaps, tS: number): LapClock {
    const { runs } = car;
    const lap = runs.filter((r) => r.fromS <= tS).length;
    const now = runs[lap - 1];
    const done = runs.filter((r) => r.toS <= tS);
    const last = done[done.length - 1];
    return {
      lap,
      currentMs: now ? (now.toS <= tS ? this.runMs(car, now) : (tS - now.fromS) * 1000) : null,
      lastLap: last ? runs.indexOf(last) + 1 : 1,
      lastMs: last ? this.runMs(car, last) : null,
      lastAtS: last ? last.toS : null,
      bestMs: done.length > 0 ? Math.min(...done.map((r) => this.runMs(car, r))) : null,
    };
  }

  /** A finished run's time; the game's own when it gave one there */
  private runMs(car: CarLaps, run: CarLaps["runs"][number]): number {
    return this.asGiven(car, (run.toS - run.fromS) * 1000, run.toS);
  }

  /** The fights of the race, in order, the ones over in a moment left out */
  battles(): readonly TimingBattle[] {
    this.battlesFound ??= this.findBattles();
    return this.battlesFound;
  }

  /** In the pit lane at a moment, and since when (s); null on the track */
  pitSince(id: string, tS: number): number | null {
    const car = this.cars.find((c) => c.id === id);
    if (!car) return null;
    let i = this.buffer.indexAt(tS);
    if (!this.pitAt(car.col, i)) return null;
    while (i > 0 && this.pitAt(car.col, i - 1)) i--;
    return this.buffer.timeAt(i);
  }

  /** When a car took the flag; null when it hasn't */
  finishOf(id: string): number | null {
    const at = this.cars.find((c) => c.id === id)?.finishS ?? Infinity;
    return Number.isFinite(at) ? at : null;
  }

  /** A car's times in the pit lane, in order */
  pitStops(id: string): { fromS: number; toS: number }[] {
    const car = this.cars.find((c) => c.id === id);
    const out: { fromS: number; toS: number }[] = [];
    if (!car) return out;
    let fromS: number | null = null;
    for (let i = 0; i < this.buffer.frameCount; i++) {
      const tS = this.buffer.timeAt(i);
      if (this.pitAt(car.col, i)) fromS ??= tS;
      else if (fromS !== null) {
        out.push({ fromS, toS: tS });
        fromS = null;
      }
    }
    if (fromS !== null) out.push({ fromS, toS: this.buffer.endS });
    return out;
  }

  private pitAt(col: number, i: number): boolean {
    const flags = this.buffer.field(i, col, REPLAY_FIELD.flags);
    return !Number.isNaN(flags) && (flags & REPLAY_FLAG_PIT) !== 0;
  }

  /** Every car's crossings of the line, when each stopped for good, and when the race began */
  private scan(): { raced: boolean; startS: number } {
    const { buffer, lengthM } = this;
    const { startS, endS } = buffer;
    if (buffer.frameCount < 2) return { raced: false, startS: 0 };
    let began = Infinity;
    let raced = 0;
    for (const car of this.cars) {
      let prevI = -1;
      let prevD = Number.NaN;
      let prevLap = Number.NaN;
      let firstD = Number.NaN;
      let stillSince = Number.NaN;
      let seenS = Number.NaN;
      let hasDist = false;
      let moved = false;
      let prevAlong = Number.NaN;
      for (let t = startS; ; t += SCAN_STEP_S) {
        const i = buffer.indexAt(Math.min(t, endS));
        if (i !== prevI) {
          const tS = buffer.timeAt(i);
          const speed = buffer.field(i, car.col, REPLAY_FIELD.speedKmh);
          if (!Number.isNaN(speed)) {
            seenS = tS;
            if (speed > STILL_KMH || this.pitAt(car.col, i)) stillSince = Number.NaN;
            else if (Number.isNaN(stillSince)) stillSince = tS;
          }
          const d = buffer.field(i, car.col, REPLAY_FIELD.distM);
          if (!Number.isNaN(d)) {
            hasDist = true;
            if (Number.isNaN(firstD)) firstD = d;
            if (d > firstD + 0.5 && !moved) {
              moved = true;
              // Back to the frame it moved off in
              let k = i;
              while (k > 0 && buffer.field(k - 1, car.col, REPLAY_FIELD.distM) > firstD + 0.02) k--;
              began = Math.min(began, buffer.timeAt(Math.max(0, k - 1)));
            }
            if (!Number.isNaN(prevD) && d > prevD) {
              for (let k = Math.max(0, Math.ceil(prevD / lengthM)); k * lengthM <= d; k++) {
                if (car.lineS[k] === undefined && k * lengthM > prevD) car.lineS[k] = this.crossing(car.col, k * lengthM, prevI, i);
              }
            }
            prevD = Number.isNaN(prevD) ? d : Math.max(prevD, d);
          } else if (!hasDist) {
            // Not a race: the lap count and the place on the lap say when the line was crossed
            const lap = buffer.field(i, car.col, REPLAY_FIELD.lap);
            if (!Number.isNaN(lap) && !Number.isNaN(prevLap) && lap === prevLap + 1) car.lineS[Math.round(lap) - 1] = this.lapCrossing(car.col, prevLap, prevI, i);
            if (!Number.isNaN(lap)) prevLap = lap;
          }
          if (this.finishM !== null) {
            const along = buffer.field(i, car.col, REPLAY_FIELD.s);
            const on = along - prevAlong;
            // Over the start line: from the end of the closed loop the course is stored as, to its beginning
            if (on < 0 && on + lengthM < RUN_STEP_M) car.runs.push({ fromS: this.passing(car.col, 0, prevI, i), toS: Infinity });
            const run = car.runs[car.runs.length - 1];
            if (run && run.toS === Infinity && on > 0 && on < RUN_STEP_M && prevAlong < this.finishM && along >= this.finishM) run.toS = this.passing(car.col, this.finishM, prevI, i);
            if (!Number.isNaN(along)) prevAlong = along;
          }
          prevI = i;
        }
        if (t >= endS) break;
      }
      if (hasDist) raced++;
      // Gone from the recording before its end, or stopped and never moving again
      if (!Number.isNaN(seenS) && seenS < endS - 2) car.outS = seenS;
      else if (!Number.isNaN(stillSince) && endS - stillSince >= OUT_AFTER_S) car.outS = stillSince + OUT_AFTER_S / 2;
    }
    return { raced: raced > 1, startS: Number.isFinite(began) ? Math.max(startS, began) : startS };
  }

  /** When a car's race distance passed `d`, between two frames known to be either side of it */
  private crossing(col: number, d: number, from: number, to: number): number {
    const { buffer } = this;
    let lo = Math.max(0, from);
    let hi = to;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      const v = buffer.field(mid, col, REPLAY_FIELD.distM);
      if (Number.isNaN(v) || v < d) lo = mid;
      else hi = mid;
    }
    const a = buffer.field(lo, col, REPLAY_FIELD.distM);
    const b = buffer.field(hi, col, REPLAY_FIELD.distM);
    const f = b > a ? Math.min(1, Math.max(0, (d - a) / (b - a))) : 1;
    return buffer.timeAt(lo) + (buffer.timeAt(hi) - buffer.timeAt(lo)) * (Number.isNaN(f) ? 1 : f);
  }

  /** When a car passed a place on a hill climb (m from the start line), between two frames either side of it */
  private passing(col: number, atM: number, from: number, to: number): number {
    const { buffer, lengthM } = this;
    // Along from the place, short of it below 0: the wait for the start is at the far end of the loop
    const past = (i: number) => {
      const d = buffer.field(i, col, REPLAY_FIELD.s) - atM;
      return d > lengthM / 2 ? d - lengthM : d;
    };
    let lo = Math.max(0, from);
    let hi = to;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (past(mid) >= 0) hi = mid;
      else lo = mid;
    }
    const a = past(lo);
    const b = past(hi);
    return buffer.timeAt(lo) + (buffer.timeAt(hi) - buffer.timeAt(lo)) * (b > a ? Math.min(1, Math.max(0, -a / (b - a))) : 1);
  }

  /** When a car's lap count went past `lap`, by how far short of the line and past it the two frames are */
  private lapCrossing(col: number, lap: number, from: number, to: number): number {
    const { buffer } = this;
    let lo = from;
    let hi = to;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (buffer.field(mid, col, REPLAY_FIELD.lap) > lap) hi = mid;
      else lo = mid;
    }
    const before = this.lengthM - buffer.field(lo, col, REPLAY_FIELD.s);
    const after = buffer.field(hi, col, REPLAY_FIELD.s);
    const f = before + after > 0 && before >= 0 && before < 60 && after < 60 ? before / (before + after) : 1;
    return buffer.timeAt(lo) + (buffer.timeAt(hi) - buffer.timeAt(lo)) * f;
  }

  /** The race's end: the winner over the line on the last lap, and everyone else on their next crossing */
  private finishes(totalLaps: number | null): number {
    if (!totalLaps || totalLaps < 1) return Infinity;
    let won = Infinity;
    for (const car of this.cars) won = Math.min(won, car.lineS[totalLaps] ?? Infinity);
    if (!Number.isFinite(won)) return Infinity;
    for (const car of this.cars) {
      for (let k = 1; k < car.lineS.length && k <= totalLaps; k++) {
        if (car.lineS[k] !== undefined && car.lineS[k] >= won) {
          car.finishS = car.lineS[k];
          car.finishLaps = k;
          break;
        }
      }
    }
    return won;
  }

  /** The time of the lap that ended at crossing `k`; the game's own when it gave one there */
  private lapMs(car: CarLaps, k: number): number | null {
    if (k < 1) return null;
    const end = car.lineS[k];
    // A race's first lap runs from the lights, not from the line
    const start = k === 1 && this.isRace ? this.raceStartS : car.lineS[k - 1];
    if (end === undefined || start === undefined) return null;
    return this.asGiven(car, (end - start) * 1000, end);
  }

  private asGiven(car: CarLaps, ms: number, endS: number): number {
    return car.bests.find((b) => Math.abs(b.ms - ms) < SAME_LAP_MS && Math.abs(b.tS - endS) < 2)?.ms ?? ms;
  }

  private bestMs(car: CarLaps, upTo: number): number | null {
    let best: number | null = null;
    for (let k = 1; k <= upTo; k++) {
      const ms = this.lapMs(car, k);
      if (ms !== null && (best === null || ms < best)) best = ms;
    }
    return best;
  }

  /** Each lap that was the race's fastest when it was set, from the second lap on */
  private fastest(): FastestLapMoment[] {
    const laps: FastestLapMoment[] = [];
    for (const car of this.cars) {
      for (const run of car.runs) if (run.toS < Infinity) laps.push({ tS: run.toS, id: car.id, ms: this.runMs(car, run) });
      if (this.finishM !== null) continue;
      for (let k = this.isRace ? 2 : 1; k < car.lineS.length; k++) {
        const ms = this.lapMs(car, k);
        if (ms !== null && car.lineS[k] <= car.finishS + 1e-6) laps.push({ tS: car.lineS[k], id: car.id, ms });
      }
    }
    laps.sort((a, b) => a.tS - b.tS);
    const out: FastestLapMoment[] = [];
    let best = Infinity;
    for (const lap of laps) {
      if (lap.ms >= best) continue;
      best = lap.ms;
      out.push(lap);
    }
    return out;
  }

  private distAt(col: number, tS: number): number {
    const { buffer } = this;
    const i = buffer.indexAt(tS);
    const a = buffer.field(i, col, REPLAY_FIELD.distM);
    if (i + 1 >= buffer.frameCount) return a;
    const b = buffer.field(i + 1, col, REPLAY_FIELD.distM);
    const t0 = buffer.timeAt(i);
    const t1 = buffer.timeAt(i + 1);
    if (Number.isNaN(b) || t1 <= t0 || tS <= t0) return a;
    return a + (b - a) * Math.min(1, (tS - t0) / (t1 - t0));
  }

  /** When a car was at a race distance, before `beforeS`; null when that is before the recording */
  private timeAtDist(col: number, d: number, beforeS: number): number | null {
    const { buffer } = this;
    let hi = buffer.indexAt(beforeS);
    if (hi + 1 < buffer.frameCount) hi++;
    let lo = 0;
    const first = buffer.field(0, col, REPLAY_FIELD.distM);
    if (Number.isNaN(first) || first > d) {
      // (a car that joined the recording later, or a recording that began after it was there)
      let step = hi;
      while (step > 0 && !(buffer.field(lo, col, REPLAY_FIELD.distM) <= d)) {
        step = (hi - lo) >> 1;
        lo += Math.max(1, step);
        if (lo >= hi) return null;
      }
    }
    return Math.min(beforeS, this.crossing(col, d, lo, hi));
  }

  private board(tS: number): TimingBoard {
    interface Placed {
      car: CarLaps;
      d: number;
      out: boolean;
      finished: boolean;
    }
    const placed: Placed[] = [];
    for (const car of this.cars) {
      const finished = car.finishS <= tS;
      const out = !finished && car.outS <= tS;
      let d = this.distAt(car.col, tS);
      if (Number.isNaN(d) && out) d = this.distAt(car.col, car.outS);
      if (Number.isNaN(d)) continue;
      placed.push({ car, d, out, finished });
    }
    placed.sort((a, b) => {
      if (a.out !== b.out) return a.out ? 1 : -1;
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      if (a.finished && b.finished) return b.car.finishLaps - a.car.finishLaps || a.car.finishS - b.car.finishS;
      return b.d - a.d;
    });
    const before = tS - TREND_S > this.raceStartS + 1 ? this.orderAt(tS - TREND_S) : null;
    const leader = placed[0];
    const rows = placed.map((p, i): TimingRow => {
      const { car } = p;
      const ahead = i > 0 ? placed[i - 1] : null;
      const lap = Math.max(0, p.finished ? car.finishLaps : Math.floor(p.d / this.lengthM) + 1);
      const behind = (other: Placed | null): { s: number | null; laps: number } => {
        if (!other || p.out || other.out) return { s: null, laps: 0 };
        if (p.finished && other.finished) {
          const laps = other.car.finishLaps - car.finishLaps;
          return laps > 0 ? { s: null, laps } : { s: car.finishS - other.car.finishS, laps: 0 };
        }
        // A car over the line is measured at the line
        const theirs = other.finished ? other.car.finishLaps * this.lengthM : other.d;
        const laps = Math.max(0, Math.floor((theirs - p.d) / this.lengthM));
        const at = this.timeAtDist(other.car.col, p.d, tS);
        if (at !== null) return { s: Math.max(0, tS - at), laps };
        const speedMs = Math.max(20, this.buffer.field(this.buffer.indexAt(tS), car.col, REPLAY_FIELD.speedKmh) / 3.6);
        return { s: (theirs - p.d) / speedMs, laps };
      };
      const toLeader = i > 0 ? behind(leader) : { s: null, laps: 0 };
      const toAhead = behind(ahead);
      let k = car.lineS.length - 1;
      while (k >= 0 && !(car.lineS[k] <= tS)) k--;
      const was = before ? before.indexOf(car.id) : -1;
      return {
        id: car.id,
        position: i + 1,
        moved: was >= 0 && !p.out ? was - i : 0,
        lap,
        lapsDown: toLeader.laps,
        gapS: toLeader.s,
        intervalS: toAhead.s,
        intervalLaps: toAhead.laps,
        pit: this.pitAt(car.col, this.buffer.indexAt(tS)),
        out: p.out,
        finished: p.finished,
        lastLapMs: this.lapMs(car, k),
        bestLapMs: this.bestMs(car, k),
      };
    });
    let fastest: TimingBoard["fastest"] = null;
    for (const f of this.fastestLaps) if (f.tS <= tS) fastest = { id: f.id, ms: f.ms };
    return { tS, rows, lap: rows[0]?.lap ?? 0, fastest };
  }

  /** The running order's ids at a moment, for the arrows */
  private orderAt(tS: number): string[] {
    const cars = this.cars
      .map((car) => ({ car, d: this.distAt(car.col, tS), out: car.outS <= tS && !(car.finishS <= tS) }))
      .filter((c) => !Number.isNaN(c.d));
    cars.sort((a, b) => {
      if (a.out !== b.out) return a.out ? 1 : -1;
      const af = a.car.finishS <= tS;
      const bf = b.car.finishS <= tS;
      if (af !== bf) return af ? -1 : 1;
      if (af && bf) return b.car.finishLaps - a.car.finishLaps || a.car.finishS - b.car.finishS;
      return b.d - a.d;
    });
    return cars.map((c) => c.car.id);
  }

  private findBattles(): TimingBattle[] {
    if (!this.isRace) return [];
    const out: TimingBattle[] = [];
    const open = new Map<string, TimingBattle & { lastS: number }>();
    // The first corners are everyone's fight
    const from = this.raceStartS + 12;
    const close = (b: TimingBattle & { lastS: number }) => {
      if (b.lastS - b.fromS >= BATTLE_MIN_S) out.push({ fromS: b.fromS, toS: b.lastS, ahead: b.ahead, behind: b.behind, position: b.position, closestS: b.closestS });
    };
    for (let t = from; t <= Math.min(this.buffer.endS, this.wonS); t += 1) {
      const board = this.boardAt(t);
      if (!board) break;
      for (let i = 1; i < board.rows.length; i++) {
        const row = board.rows[i];
        const ahead = board.rows[i - 1];
        if (row.intervalS === null || row.intervalLaps > 0 || row.pit || ahead.pit || row.out || row.finished) continue;
        // The same two cars whichever is in front: a pass doesn't end the fight, it is the point of it
        const key = row.id < ahead.id ? `${row.id}|${ahead.id}` : `${ahead.id}|${row.id}`;
        const now = open.get(key);
        if (row.intervalS <= (now ? BATTLE_LEAVE_S : BATTLE_ENTER_S)) {
          if (now) {
            now.lastS = t;
            now.closestS = Math.min(now.closestS, row.intervalS);
          } else open.set(key, { fromS: t, toS: t, lastS: t, ahead: ahead.id, behind: row.id, position: ahead.position, closestS: row.intervalS });
        }
      }
      for (const [key, b] of open) {
        if (t - b.lastS < 4) continue;
        close(b);
        open.delete(key);
      }
    }
    for (const b of open.values()) close(b);
    return out.sort((a, b) => a.fromS - b.fromS);
  }
}

/** A fight begins when two cars are this close (s), ends when they are further than this, and counts once it has lasted (s) */
const BATTLE_ENTER_S = 0.9;
const BATTLE_LEAVE_S = 1.4;
const BATTLE_MIN_S = 5;
