/**
 * The lap clock of a car the V4 physics drives (`?sim=v4`), on the page: the sim's HUD frame carries no lap times yet,
 * so they are worked out here from what it does carry, the sim's clock (`sim_time_s`) and the car's distance along the
 * lap (`track_s_m`), as the TS car times its own laps (F12026CarSim `updateTiming`):
 *
 * - the first crossing of the line after a (re)start starts the first timed lap (an out lap before it, its time running
 *   from the (re)start, as the TS car's: the lap recorder starts recording where it drops, at the line);
 * - a lap and its sectors end where the line or a sector boundary is crossed, the crossing's time put between the two
 *   readings either side of it in proportion to the distance (the TS car's are to its 2 ms step; a reading here comes
 *   once a frame);
 * - a lap quicker than `minLapMs` is no lap, a sector quicker than `min(8 s, minLapMs / 5)` no sector;
 * - a jump along the lap past `COURSE_HOP_M` that stands (course-limits.ts) cuts the lap under way, as does anything the
 *   page judges out of the limits (`invalidate`); a lap that ends cut is timed, never a best;
 * - backing over the line, or a gap in the readings, ends the lap under way untimed: the next crossing starts one;
 * - a flashback (`rewind`) takes the lap, its sectors and its count back to the moment chosen: its clock goes on from the
 *   time it showed then, and the lap never counts, whatever it ends at.
 *
 * A point-to-point course (a hill climb) is timed as the TS car times one: crossing the start line starts a run (again,
 * when crossed again), its finish line ends it, and the clock runs from the (re)start or the last finish meanwhile. A
 * run counts only from a standing start: at rest between the start spot and the line, without backing up behind the
 * spot, before crossing it (run-start.ts). It has no out lap, and its sectors (if the course has three) end at their
 * boundaries, the last at the finish.
 * No DOM, no three.js.
 */
import { COURSE_HOP_M, CourseCutWatch } from "./course-limits";
import { MAX_LAP_AVERAGE_KMH } from "./lap-plausibility";
import { RUN_START_REST_MS } from "./run-start";

/** The circuit the clock times laps on */
export interface V4LapTrack {
  /** The lap's length (m) */
  lapLengthM: number;
  /** Where sectors 2 and 3 begin along the lap (m); null: no sectors (a point-to-point course only) */
  sectorStartsM: readonly [number, number] | null;
  /**
   * A point-to-point course: where its finish line is (m from the start line), and how far before the start line a car
   * may stand for a standing start (m, `runStartBoxM`)
   */
  pointToPoint?: { readonly finishS: number; readonly startBoxM: number };
  /** false: no lap is timed (a free-roam map): an out lap for good, its clock at 0 */
  timed?: boolean;
}

/** The lap times the HUD shows and the lap recorder reads (`CarTelemetry`'s fields of the same names) */
export interface V4LapTimes {
  readonly lapCount: number;
  readonly currentLapTimeMs: number;
  readonly lastLapTimeMs: number | null;
  readonly bestLapTimeMs: number | null;
  readonly sectorTimesMs: readonly [number, number, number];
  readonly bestSectorTimesMs: readonly [number | null, number | null, number | null];
  readonly lapInvalid: boolean;
  readonly lastLapValid: boolean;
  readonly outLap: boolean;
}

/**
 * Readings further apart than this (s) leave a gap the lap under way cannot be timed across. Loose: a page that
 * stalls while the sim steps on still times the lap (the crossing is put between the readings either side), and a
 * respawn restarts the clock itself
 */
export const V4_LAP_GAP_S = 2;

/**
 * What the clock knew from a moment on (a start, a line or sector crossing), for a flashback to go back to, as a row of
 * doubles: the sim's clock then (s), when the lap and the sector under way began, the sector (1..3), the lap count, an
 * out lap (1), a hill climb's run under way (1), the sector times (ms)
 */
const M = { t: 0, lapStartT: 1, sectorStartT: 2, sector: 3, lapCount: 4, outLap: 5, runActive: 6, sectorMs: 7 } as const;
const MARK = 10;
/** Marks kept: four a lap, far more laps than a replay holds. In one array made once: a mark allocates nothing */
const MAX_MARKS = 512;
/** The moment a flashback goes back to and the place the car is put are read apart by up to this (s): the place decides */
const REWIND_SLACK_S = 0.5;

export class V4LapClock implements V4LapTimes {
  /**
   * Numbered as the TS car numbers its laps (F12026CarSim `createTelemetry`, `onLapCompleted`): the first lap, out lap
   * and all, is 1, and each lap ended counts one more (an out lap's crossing none): the lap recorder's lap numbers, the
   * boards, results and the wall rule's deleted laps take it
   */
  lapCount = 1;
  currentLapTimeMs = 0;
  lastLapTimeMs: number | null = null;
  bestLapTimeMs: number | null = null;
  readonly sectorTimesMs: [number, number, number] = [0, 0, 0];
  readonly bestSectorTimesMs: [number | null, number | null, number | null] = [null, null, null];
  lapInvalid = false;
  lastLapValid = true;
  outLap = true;

  private readonly lapLengthM: number;
  private readonly sector2M: number;
  private readonly sector3M: number;
  private readonly cut = new CourseCutWatch();
  private hasPrev = false;
  private prevT = 0;
  private prevS = 0;
  private lapStartT = 0;
  private sectorStartT = 0;
  /** When the line or a sector boundary was crossed (s, the sim's clock): a field, as a double passed to a call boxes */
  private crossT = 0;
  /** The sector the car is in (1..3), by the last reading */
  private sector = 1;

  /** The moments the lap's state changed, oldest first (rows of `M`), and how many */
  private readonly marks = new Float64Array(MAX_MARKS * MARK);
  private markCount = 0;
  /** A flashback waits for its first reading: the moment it goes back to (s, the sim's clock); NaN: none */
  private rewindT = NaN;
  /** ... and it brings the sim's own clock back with it (a race's world), so readings from before that are left out */
  private rewindWorld = false;

  /** A point-to-point course's finish (m from the start line); NaN on a circuit */
  private readonly finishS: number;
  /** A point-to-point course's standing starts are made within this of the start line (m) */
  private readonly startBoxM: number;
  readonly hasSectors: boolean;
  /** A point-to-point run is under way (started at the line, not finished) */
  private runActive = false;
  /** A point-to-point car came to rest at the start line since it last moved off it */
  private atRestOnLine = false;

  private readonly timed: boolean;

  constructor(track: V4LapTrack) {
    this.timed = track.timed !== false;
    this.lapLengthM = track.lapLengthM;
    this.hasSectors = track.sectorStartsM !== null;
    this.sector2M = track.sectorStartsM?.[0] ?? Infinity;
    this.sector3M = track.sectorStartsM?.[1] ?? Infinity;
    this.finishS = track.pointToPoint ? track.pointToPoint.finishS : NaN;
    this.startBoxM = track.pointToPoint ? track.pointToPoint.startBoxM : 0;
    this.outLap = !this.pointToPoint;
    this.minLapMsNow = this.minLapMs;
    this.minSectorMs = Math.min(8000, this.minLapMsNow / 5);
  }
  private readonly minLapMsNow: number;
  private readonly minSectorMs: number;

  /** The sector the car is in, by the last reading */
  get currentSector(): 1 | 2 | 3 {
    return this.sector as 1 | 2 | 3;
  }

  /** A point-to-point course (a hill climb) */
  get pointToPoint(): boolean {
    return this.finishS === this.finishS;
  }

  /**
   * A lap quicker than this is no lap (ms): faster on average than the server takes from any car
   * (`MAX_LAP_AVERAGE_KMH`), and never more than 45 s; a hill climb's run is the length to its finish
   */
  get minLapMs(): number {
    return Math.min(45_000, ((this.pointToPoint ? this.finishS : this.lapLengthM) / MAX_LAP_AVERAGE_KMH) * 3600);
  }

  /**
   * A restart, a teleport, the car handed to or from V4: an out lap again (a hill climb: no run under way), the lap
   * count and bests kept; or, given one (the TS car's, as V4 takes the car from it), that count
   */
  restart(lapCount?: number): void {
    if (lapCount !== undefined && Number.isFinite(lapCount)) this.lapCount = Math.max(0, Math.floor(lapCount));
    this.hasPrev = false;
    this.outLap = !this.pointToPoint;
    this.runActive = false;
    this.atRestOnLine = false;
    this.lapInvalid = false;
    this.shortFirstLap = false;
    this.currentLapTimeMs = 0;
    this.rewindT = NaN;
    this.cut.reset();
  }

  /**
   * The car starts something of its own: a race, or it is another car. The last and best laps and the sectors of what
   * came before go, as the TS car's do (simulator-car.ts `clearLapTimes`). `aheadOfLine`: a race from a grid painted
   * ahead of the line (Istanbul Park), whose first crossing ends lap 1: timed, shorter than a lap and never a best
   */
  startAfresh(aheadOfLine = false): void {
    this.restart();
    this.markCount = 0;
    this.lastLapTimeMs = null;
    this.lastLapValid = true;
    this.bestLapTimeMs = null;
    for (let i = 0; i < 3; i++) {
      this.sectorTimesMs[i] = 0;
      this.bestSectorTimesMs[i] = null;
    }
    if (aheadOfLine && !this.pointToPoint) {
      this.outLap = false;
      this.shortFirstLap = true;
    }
  }
  /** The lap under way began on a grid ahead of the line (`startAfresh`) */
  private shortFirstLap = false;

  /**
   * A flashback by `agoS` (s): from the next reading on, the lap count, the lap's time and its sectors go on from what
   * they were then, and the lap under way never counts. `world`: the sim's whole world goes back with its clock (a
   * race's snapshot); else the car alone is put back and the sim's clock runs on
   */
  rewind(agoS: number, world: boolean): void {
    if (this.markCount === 0 || !Number.isFinite(agoS)) return this.restart();
    this.rewindT = this.prevT - Math.max(0, agoS);
    this.rewindWorld = world;
    this.lapInvalid = !this.outLap && (!this.pointToPoint || this.runActive);
  }

  /** The first reading after a flashback: the lap as it was at sim time `t`, the car now at `trackS` at `nowT` */
  private takeBack(t: number, nowT: number, trackS: number): void {
    const m = this.marks;
    let i = this.markCount - 1;
    while (i >= 0 && m[i * MARK + M.t] > t) i--;
    const at = this.sectorAt(trackS);
    const sectorOf = (k: number) => (k >= 0 && k < this.markCount ? m[k * MARK + M.sector] : 0);
    const from = (k: number) => Math.abs(m[k * MARK + M.t] - t);
    if (sectorOf(i) !== at) {
      if (sectorOf(i + 1) === at && from(i + 1) < REWIND_SLACK_S) i++;
      else if (sectorOf(i - 1) === at && from(i) < REWIND_SLACK_S) i--;
    }
    // (from before the clock's first reading: nothing is known of that lap)
    if (i < 0) {
      this.markCount = 0;
      return this.restart();
    }
    this.markCount = i + 1;
    const shift = nowT - t;
    if (shift !== 0) {
      for (let k = 0; k <= i; k++) {
        m[k * MARK + M.t] += shift;
        m[k * MARK + M.lapStartT] += shift;
        m[k * MARK + M.sectorStartT] += shift;
      }
    }
    const o = i * MARK;
    this.restart(m[o + M.lapCount]);
    this.lapStartT = m[o + M.lapStartT];
    this.sectorStartT = m[o + M.sectorStartT];
    this.sector = m[o + M.sector];
    this.outLap = m[o + M.outLap] === 1;
    this.runActive = m[o + M.runActive] === 1;
    for (let k = 0; k < 3; k++) this.sectorTimesMs[k] = m[o + M.sectorMs + k];
    this.lapInvalid = !this.outLap && (!this.pointToPoint || this.runActive);
    this.hasPrev = true;
    this.prevT = nowT;
    this.prevS = trackS;
    this.currentLapTimeMs = Math.max(0, (nowT - this.lapStartT) * 1000);
  }

  /** Keeps the lap's state from now on, or from the crossing just worked out (`crossT`), for a flashback */
  private mark(crossed: boolean): void {
    const m = this.marks;
    if (this.markCount >= MAX_MARKS) {
      m.copyWithin(0, MARK * (MAX_MARKS / 2));
      this.markCount = MAX_MARKS / 2;
    }
    const o = this.markCount++ * MARK;
    m[o + M.t] = crossed ? this.crossT : this.reading[0];
    m[o + M.lapStartT] = this.lapStartT;
    m[o + M.sectorStartT] = this.sectorStartT;
    m[o + M.sector] = this.sector;
    m[o + M.lapCount] = this.lapCount;
    m[o + M.outLap] = this.outLap ? 1 : 0;
    m[o + M.runActive] = this.runActive ? 1 : 0;
    for (let k = 0; k < 3; k++) m[o + M.sectorMs + k] = this.sectorTimesMs[k];
  }

  /** The lap under way is out of the limits: it still ends, timed, never as a best */
  invalidate(): void {
    if (!this.outLap) this.lapInvalid = true;
  }

  /**
   * The next reading, for `step()`: [0] the sim's clock (s), [1] the car's distance along the lap (m), [2] its speed
   * (m/s; NaN: unknown, never at rest), for a hill climb's standing start. Written here and not passed, since a double
   * passed to a call that is not inlined is boxed: a frame's garbage
   */
  readonly reading = new Float64Array([0, 0, NaN]);

  /** A reading of the sim: its clock (s), the car's distance along the lap (m) and its speed (m/s) */
  update(simTimeS: number, trackS: number, speedMs = NaN): void {
    this.reading[0] = simTimeS;
    this.reading[1] = trackS;
    this.reading[2] = speedMs;
    this.step();
  }

  /** Takes `reading` */
  step(): void {
    if (!this.timed) return;
    const simTimeS = this.reading[0];
    const trackS = this.reading[1];
    if (!Number.isFinite(simTimeS) || !Number.isFinite(trackS)) return;
    const L = this.lapLengthM;
    const dt = simTimeS - this.prevT;
    if (this.rewindT === this.rewindT) {
      const back = this.rewindWorld;
      // (a race's world not back yet: a reading of the race that no longer happened)
      if (back && dt >= 0 && dt <= V4_LAP_GAP_S) return;
      if (!back || dt < 0) return this.takeBack(back ? simTimeS : this.rewindT, simTimeS, trackS);
      // (it never went back: nothing is known)
      this.restart();
    }
    if (dt < 0) this.markCount = 0;
    if (this.hasPrev && dt !== 0 && (dt < 0 || dt > V4_LAP_GAP_S)) {
      // The sim's clock went back (a reset) or skipped: nothing between the readings is known
      this.restart();
    }
    if (!this.hasPrev) {
      this.hasPrev = true;
      this.prevT = simTimeS;
      this.prevS = trackS;
      this.sector = this.sectorAt(trackS);
      // (the out lap's time runs from here, as the TS car's from its start: it drops at the line, where the lap
      // recorder starts the lap's recording)
      if (this.outLap || this.shortFirstLap || (this.pointToPoint && !this.runActive)) this.lapStartT = simTimeS;
      if (this.shortFirstLap) this.sectorStartT = simTimeS;
      this.mark(false);
      return;
    }
    if (dt === 0) return;
    const s0 = this.prevS;
    let ds = trackS - s0;
    if (ds > L / 2) ds -= L;
    else if (ds < -L / 2) ds += L;
    if (this.cut.update(ds, dt) && !this.outLap) this.lapInvalid = true;
    const hop = Math.abs(ds) > COURSE_HOP_M;
    if (this.pointToPoint) {
      this.stepPointToPoint(s0, trackS, ds, dt, hop);
    } else if (!hop && s0 > L * 0.85 && trackS < L * 0.15) {
      // Over the line, forward: when, between the two readings
      this.crossT = this.prevT + dt * ((L - s0) / (L - s0 + trackS));
      if (this.outLap) this.beginLap();
      else this.endLap();
      this.sector = this.sectorAt(trackS);
      this.mark(true);
    } else if (!hop && s0 < L * 0.15 && trackS > L * 0.85) {
      // Backwards over the line: the lap under way is over, untimed
      this.restart();
      this.hasPrev = true;
      this.lapStartT = simTimeS;
      this.sector = this.sectorAt(trackS);
      this.mark(false);
    } else if (!hop && ds > 0) {
      // Sector boundaries passed forward (sectors 1 and 2 end at theirs; sector 3 at the line)
      const b2 = this.sector2M;
      if (this.sector === 1 && s0 < b2 && trackS >= b2) {
        this.crossT = this.prevT + dt * ((b2 - s0) / (trackS - s0));
        this.endSector(1);
        this.sector = 2;
        this.mark(true);
      }
      const b3 = this.sector3M;
      if (this.sector === 2 && s0 < b3 && trackS >= b3) {
        this.crossT = this.prevT + dt * ((b3 - s0) / (trackS - s0));
        this.endSector(2);
        this.sector = 3;
        this.mark(true);
      }
    } else if (hop) {
      // A hop to another part of the lap: no sector driven to there
      this.sector = this.sectorAt(trackS);
      this.mark(false);
    }
    this.prevT = simTimeS;
    this.prevS = trackS;
    this.currentLapTimeMs = Math.max(0, (simTimeS - this.lapStartT) * 1000);
  }

  /** A point-to-point course's reading (`step`'s, after the cut watch): its start line, finish and sectors */
  private stepPointToPoint(s0: number, trackS: number, ds: number, dt: number, hop: boolean): void {
    const L = this.lapLengthM;
    const finish = this.finishS;
    if (!hop && s0 > L * 0.85 && trackS < L * 0.15) {
      // Over the start line, forward: a run starts (a jump before the line is not the run's), valid from a standing start
      this.crossT = this.prevT + dt * ((L - s0) / (L - s0 + trackS));
      this.cut.reset();
      this.runActive = true;
      this.lapStartT = this.crossT;
      this.sectorStartT = this.crossT;
      this.lapInvalid = !this.atRestOnLine;
      this.atRestOnLine = false;
      this.sector = this.sectorAt(trackS);
      this.mark(true);
      return;
    }
    if (this.runActive && s0 < finish && trackS >= finish && trackS - s0 < 50) {
      // Over the finish: the run ends (a jump ahead still pending there is the run's)
      this.crossT = this.prevT + dt * ((finish - s0) / (trackS - s0));
      if (this.cut.settle()) this.lapInvalid = true;
      this.runActive = false;
      this.endRun();
      this.mark(true);
      return;
    }
    if (trackS >= L - this.startBoxM) {
      if (Math.abs(this.reading[2]) < RUN_START_REST_MS) this.atRestOnLine = true;
      // (short of the line no run's time goes by: the clock reads zero until the car crosses it)
      this.lapStartT = this.prevT + dt;
    } else {
      this.atRestOnLine = false;
    }
    if (!this.runActive) return;
    if (hop) {
      this.sector = this.sectorAt(trackS);
      this.mark(false);
    } else if (ds > 0) {
      const b2 = this.sector2M;
      if (this.sector === 1 && s0 < b2 && trackS >= b2) {
        this.crossT = this.prevT + dt * ((b2 - s0) / (trackS - s0));
        this.endSector(1);
        this.sector = 2;
        this.mark(true);
      }
      const b3 = this.sector3M;
      if (this.sector === 2 && s0 < b3 && trackS >= b3) {
        this.crossT = this.prevT + dt * ((b3 - s0) / (trackS - s0));
        this.endSector(2);
        this.sector = 3;
        this.mark(true);
      }
    }
  }

  /** A hill climb's run ends at the finish: timed, a best if it counts; the clock runs on from the finish */
  private endRun(): void {
    const t = this.crossT;
    if (this.hasSectors) this.endSector(3);
    const ms = (t - this.lapStartT) * 1000;
    const valid = !this.lapInvalid;
    if (ms > this.minLapMsNow) {
      this.lastLapTimeMs = ms;
      if (valid && (this.bestLapTimeMs === null || ms < this.bestLapTimeMs)) this.bestLapTimeMs = ms;
    }
    this.lastLapValid = valid;
    this.lapCount++;
    this.lapStartT = t;
    this.sectorStartT = t;
    this.lapInvalid = false;
  }

  private sectorAt(s: number): number {
    return s >= this.sector3M ? 3 : s >= this.sector2M ? 2 : 1;
  }

  private beginLap(): void {
    const t = this.crossT;
    this.outLap = false;
    this.lapInvalid = false;
    this.cut.reset();
    this.lapStartT = t;
    this.sectorStartT = t;
  }

  private endSector(sector: 1 | 2 | 3): void {
    const t = this.crossT;
    const ms = (t - this.sectorStartT) * 1000;
    this.sectorStartT = t;
    if (this.outLap || !(ms > this.minSectorMs)) return;
    this.sectorTimesMs[sector - 1] = ms;
    const best = this.bestSectorTimesMs[sector - 1];
    // (the first sector from a grid ahead of the line is a short one: no best)
    if (sector === 1 && this.shortFirstLap) return;
    if (!this.lapInvalid && (best === null || ms < best)) this.bestSectorTimesMs[sector - 1] = ms;
  }

  private endLap(): void {
    const t = this.crossT;
    // A cut still being watched at the line is the lap's
    if (this.cut.settle()) this.lapInvalid = true;
    this.endSector(3);
    const ms = (t - this.lapStartT) * 1000;
    const valid = !this.lapInvalid && !this.shortFirstLap;
    this.shortFirstLap = false;
    if (ms > this.minLapMsNow) {
      this.lastLapTimeMs = ms;
      if (valid && (this.bestLapTimeMs === null || ms < this.bestLapTimeMs)) this.bestLapTimeMs = ms;
    }
    this.lastLapValid = valid;
    this.lapCount++;
    this.lapStartT = t;
    this.sectorStartT = t;
    this.lapInvalid = false;
  }
}

/** Where sectors 2 and 3 begin (m), from the circuit's samples' sector numbers; null when it has no three sectors */
export function sectorStartsOf(samples: ArrayLike<{ s: number; sector: number }>): [number, number] | null {
  let s2 = NaN;
  let s3 = NaN;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    if (Number.isNaN(s2) && x.sector === 2) s2 = x.s;
    if (Number.isNaN(s3) && x.sector === 3) s3 = x.s;
  }
  return Number.isFinite(s2) && Number.isFinite(s3) && s2 < s3 ? [s2, s3] : null;
}
