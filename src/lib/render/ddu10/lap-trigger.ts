/**
 * The DDU 10's lap trigger: lap, best and last times, the running difference to the best lap, and the predicted lap.
 *
 * As in the operation manual (chapter 17): the lap is cut into segments by distance; the predicted lap time is the
 * expected lap plus the segment deviations so far, and changes only when a segment ends. The expected lap here is the
 * best lap of the session, which a race engineer would otherwise type in from an old lap.
 */
export interface LapInput {
  /** Laps completed, counted by the game */
  lapCount: number;
  /** Time since the lap started, ms */
  lapTimeMs: number;
  /** How far round the lap the car is, 0 to 1 */
  lapFraction: number;
  /** The game's official time for the lap just completed, ms; null: the display's own clock is used */
  lastLapMs?: number | null;
  /** False: this lap can't become the best lap (track limits, an in or out lap) */
  lapValid?: boolean;
}

/** The lap trigger's output channels, with the manual's names beside them */
export interface LapChannels {
  /** Laptrigger_lapctr_dls */
  lap: number;
  /** Laptrigger_outcnt_dls */
  outing: number;
  /** Laptrigger_laptime_dls */
  timeMs: number;
  /** Laptrigger_laptimeold_dls */
  lastMs: number | null;
  /** Laptrigger_laptime_best_dls */
  bestMs: number | null;
  /** Laptrigger_lapdiffb: ahead of (-) or behind (+) the best lap at this point of the circuit, ms */
  diffBestMs: number | null;
  /** Laptrigger_lapseg_dbest: the last finished segment against the best lap's, ms */
  segmentDiffMs: number | null;
  /** Laptrigger_Lapcurrpred_dls */
  predictedMs: number | null;
}

/** Stations along the lap where the time is noted, for the running difference */
const STATIONS = 200;

export class LapTrigger {
  readonly out: LapChannels = {
    lap: 0,
    outing: 1,
    timeMs: 0,
    lastMs: null,
    bestMs: null,
    diffBestMs: null,
    segmentDiffMs: null,
    predictedMs: null,
  };
  private counted = -1;
  /** Time at each station: this lap's and the best lap's */
  private current = new Float64Array(STATIONS + 1).fill(NaN);
  private best: Float64Array | null = null;
  /** The last station passed, and the sample before this one: where (in stations) and when */
  private station = 0;
  private seenAt = 0;
  private seenMs = 0;
  /** The lap was seen from its start, and nothing spoilt it */
  private whole = false;
  private segment = 0;

  constructor(readonly segments = 20) {}

  update(input: LapInput): void {
    const out = this.out;
    if (input.lapCount !== this.counted) {
      if (this.counted >= 0 && input.lapCount === this.counted + 1) this.finishLap(input.lastLapMs ?? out.timeMs);
      else if (this.counted >= 0) out.lap = 0;
      this.startLap(this.counted >= 0 || input.lapTimeMs < 1000);
      this.counted = input.lapCount;
    }
    if (input.lapValid === false) this.whole = false;
    out.timeMs = input.lapTimeMs;

    const at = Math.min(1, Math.max(0, input.lapFraction)) * STATIONS;
    // A car just short of the line at the start of the lap is not at its end
    if (at - this.station > STATIONS / 2) return;
    this.note(at, input.lapTimeMs);
    if (!this.best) return;

    const i = Math.min(STATIONS - 1, Math.floor(at));
    out.diffBestMs = input.lapTimeMs - (this.best[i] + (this.best[i + 1] - this.best[i]) * (at - i));
    const segment = Math.floor((at / STATIONS) * this.segments);
    if (segment <= this.segment) return;
    const start = Math.round((this.segment / this.segments) * STATIONS);
    const end = Math.round((segment / this.segments) * STATIONS);
    this.segment = segment;
    out.segmentDiffMs = this.current[end] - this.current[start] - (this.best[end] - this.best[start]);
    if (out.bestMs !== null) out.predictedMs = out.bestMs + this.current[end] - this.best[end];
  }

  resetBest(): void {
    this.best = null;
    this.out.bestMs = this.out.diffBestMs = this.out.predictedMs = null;
    this.resetSegments();
  }

  resetSegments(): void {
    this.out.segmentDiffMs = null;
  }

  /** Lap distance reset: this lap has no whole distance any more, so it can't become the best */
  resetDistance(): void {
    this.startLap(false);
  }

  /** Notes the time at every station passed since the last sample, in proportion to the way between the two */
  private note(at: number, timeMs: number): void {
    if (at <= this.seenAt) return;
    while (this.station + 1 <= at) {
      const k = (this.station + 1 - this.seenAt) / (at - this.seenAt);
      this.current[++this.station] = this.seenMs + (timeMs - this.seenMs) * k;
    }
    this.seenAt = at;
    this.seenMs = timeMs;
  }

  private startLap(whole: boolean): void {
    this.current.fill(NaN);
    this.current[0] = 0;
    this.station = this.seenAt = this.seenMs = 0;
    this.segment = 0;
    this.whole = whole;
    this.out.predictedMs = this.out.bestMs;
  }

  private finishLap(timeMs: number): void {
    const out = this.out;
    out.lap++;
    out.lastMs = timeMs;
    this.note(STATIONS, timeMs);
    if (!this.whole || !(timeMs > 0) || (out.bestMs !== null && timeMs >= out.bestMs)) return;
    out.bestMs = timeMs;
    this.best = this.current.slice();
  }
}
