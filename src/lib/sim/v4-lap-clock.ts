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
 * - backing over the line, or a gap in the readings, ends the lap under way untimed: the next crossing starts one.
 *
 * Circuits only: a point-to-point course's runs (a standing start at its start line, its own finish) are not timed.
 * No DOM, no three.js.
 */
import { COURSE_HOP_M, CourseCutWatch } from "./course-limits";

/** The circuit the clock times laps on */
export interface V4LapTrack {
  /** The lap's length (m) */
  lapLengthM: number;
  /** Where sectors 2 and 3 begin along the lap (m) */
  sectorStartsM: readonly [number, number];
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

export class V4LapClock implements V4LapTimes {
  lapCount = 0;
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

  constructor(track: V4LapTrack) {
    this.lapLengthM = track.lapLengthM;
    this.sector2M = track.sectorStartsM[0];
    this.sector3M = track.sectorStartsM[1];
    this.minLapMsNow = this.minLapMs;
    this.minSectorMs = Math.min(8000, this.minLapMsNow / 5);
  }
  private readonly minLapMsNow: number;
  private readonly minSectorMs: number;

  /** A lap (no faster than 90 m/s on average, never more than 45 s) quicker than this is no lap (ms) */
  get minLapMs(): number {
    return Math.min(45_000, (this.lapLengthM / 90) * 1000);
  }

  /** A restart, a teleport, the car handed to or from V4: an out lap again, the lap count and bests kept */
  restart(): void {
    this.hasPrev = false;
    this.outLap = true;
    this.lapInvalid = false;
    this.currentLapTimeMs = 0;
    this.cut.reset();
  }

  /** The lap under way is out of the limits: it still ends, timed, never as a best */
  invalidate(): void {
    if (!this.outLap) this.lapInvalid = true;
  }

  /**
   * The next reading, for `step()`: [0] the sim's clock (s), [1] the car's distance along the lap (m). Written here and
   * not passed, since a double passed to a call that is not inlined is boxed: a frame's garbage
   */
  readonly reading = new Float64Array(2);

  /** A reading of the sim: its clock (s) and the car's distance along the lap (m) */
  update(simTimeS: number, trackS: number): void {
    this.reading[0] = simTimeS;
    this.reading[1] = trackS;
    this.step();
  }

  /** Takes `reading` */
  step(): void {
    const simTimeS = this.reading[0];
    const trackS = this.reading[1];
    if (!Number.isFinite(simTimeS) || !Number.isFinite(trackS)) return;
    const L = this.lapLengthM;
    const dt = simTimeS - this.prevT;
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
      if (this.outLap) this.lapStartT = simTimeS;
      return;
    }
    if (dt === 0) return;
    const s0 = this.prevS;
    let ds = trackS - s0;
    if (ds > L / 2) ds -= L;
    else if (ds < -L / 2) ds += L;
    if (this.cut.update(ds, dt) && !this.outLap) this.lapInvalid = true;
    const hop = Math.abs(ds) > COURSE_HOP_M;
    if (!hop && s0 > L * 0.85 && trackS < L * 0.15) {
      // Over the line, forward: when, between the two readings
      this.crossT = this.prevT + dt * ((L - s0) / (L - s0 + trackS));
      if (this.outLap) this.beginLap();
      else this.endLap();
      this.sector = this.sectorAt(trackS);
    } else if (!hop && s0 < L * 0.15 && trackS > L * 0.85) {
      // Backwards over the line: the lap under way is over, untimed
      this.restart();
      this.hasPrev = true;
      this.lapStartT = simTimeS;
      this.sector = this.sectorAt(trackS);
    } else if (!hop && ds > 0) {
      // Sector boundaries passed forward (sectors 1 and 2 end at theirs; sector 3 at the line)
      const b2 = this.sector2M;
      if (this.sector === 1 && s0 < b2 && trackS >= b2) {
        this.crossT = this.prevT + dt * ((b2 - s0) / (trackS - s0));
        this.endSector(1);
        this.sector = 2;
      }
      const b3 = this.sector3M;
      if (this.sector === 2 && s0 < b3 && trackS >= b3) {
        this.crossT = this.prevT + dt * ((b3 - s0) / (trackS - s0));
        this.endSector(2);
        this.sector = 3;
      }
    } else if (hop) {
      // A hop to another part of the lap: no sector driven to there
      this.sector = this.sectorAt(trackS);
    }
    this.prevT = simTimeS;
    this.prevS = trackS;
    this.currentLapTimeMs = Math.max(0, (simTimeS - this.lapStartT) * 1000);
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
    if (!this.lapInvalid && (best === null || ms < best)) this.bestSectorTimesMs[sector - 1] = ms;
  }

  private endLap(): void {
    const t = this.crossT;
    // A cut still being watched at the line is the lap's
    if (this.cut.settle()) this.lapInvalid = true;
    this.endSector(3);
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
