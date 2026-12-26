/**
 * A practice run or time trial recorded as the game records one, for the suites of what is built on a replay: a car
 * driven at set speeds, its laps from the game's own clock (v4-lap-clock.ts), read once a frame, and the replay at
 * 20 Hz with the moments drive-session.ts writes beside it (replay-record.ts). What the clock showed at each recorded
 * frame, and the laps it ended, are kept to hold a replay's timing to.
 */
import { ReplayBuffer } from "../../src/lib/sim/replay-buffer";
import { ReplayMomentWatch } from "../../src/lib/sim/replay-record";
import type { V4LapClock } from "../../src/lib/sim/v4-lap-clock";

const FRAME_S = 1 / 60;
/** One frame in this many is recorded: 20 Hz */
const RECORD_EVERY = 3;

export class MadeUpRun {
  readonly buffer = new ReplayBuffer();
  /** The game's clock at each recorded frame: the lap (0 on an out lap) and its time (ms), null on an out lap */
  shown: { tS: number; lap: number; ms: number | null }[] = [];
  /** The laps ended: when they were recorded, and their times */
  ended: { tS: number; ms: number }[] = [];
  private readonly moments = new ReplayMomentWatch();
  /** Frames since the recording began, and the sim's clock (it runs on over a restart and a flashback) */
  private frame = 0;
  private simS = 7.0013;
  private s = 0;
  /** Where the car was at each frame, for a flashback */
  private places: number[] = [];

  constructor(
    private readonly clock: V4LapClock,
    readonly lengthM = 2000,
    readonly finishM?: number
  ) {}

  /** The car put at `s` (m along the lap) and the recording begun again, as at the start of a run and at a restart */
  start(s: number): void {
    this.buffer.clear();
    this.moments.reset();
    this.clock.restart();
    this.shown = [];
    this.ended = [];
    this.places = [];
    this.frame = 0;
    this.s = s;
  }

  /** On for `seconds` at `v` (m/s, negative: in reverse) */
  drive(v: number, seconds: number): void {
    for (let n = Math.round(seconds / FRAME_S); n > 0; n--) {
      const laps = this.clock.lapCount;
      this.clock.update(this.simS, this.s, v);
      this.places[this.frame] = this.s;
      if (this.frame % RECORD_EVERY === 0) this.record(v, this.clock.lapCount, this.clock.outLap);
      if (this.clock.lapCount > laps) this.ended.push({ tS: this.frame * FRAME_S, ms: this.clock.lastLapTimeMs! });
      this.frame++;
      this.simS += FRAME_S;
      this.s = (this.s + v * FRAME_S + this.lengthM) % this.lengthM;
    }
  }

  /**
   * A flashback to `toS` of the recording (drive-session.ts `flashbackReplay`). `standIn`: the laps recorded in the
   * frames after it, before V4 has the car again
   */
  flashback(toS: number, standIn: readonly { lap: number; outLap?: boolean }[]): void {
    const to = Math.round(toS / FRAME_S / RECORD_EVERY) * RECORD_EVERY;
    this.clock.rewind((this.frame - 1 - to) * FRAME_S, false);
    this.buffer.truncateAfter(to * FRAME_S);
    this.moments.reset();
    this.shown = this.shown.filter((f) => f.tS <= to * FRAME_S + 1e-6);
    this.ended = this.ended.filter((e) => e.tS <= to * FRAME_S + 1e-6);
    this.s = this.places[to];
    this.frame = to + RECORD_EVERY;
    for (const { lap, outLap } of standIn) {
      this.record(0, lap, outLap === true, false);
      this.frame += RECORD_EVERY;
    }
  }

  /** The recording's older end gone: it begins now */
  forget(): void {
    this.buffer.clear();
    this.shown = [];
    this.ended = [];
  }

  private record(v: number, lap: number, outLap: boolean, driven = true): void {
    const tS = this.frame * FRAME_S;
    const { clock } = this;
    this.buffer.push(tS, [{ id: "player", x: this.s, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, speedKmh: Math.abs(v) * 3.6, steer: 0, throttle: 1, brake: 0, gear: 3, rpm: 9000, s: this.s, lap, ...(outLap ? { outLap } : {}) }]);
    if (this.moments.bestLap("player", clock.bestLapTimeMs)) this.buffer.pushEvent(tS, "best", "player", undefined, clock.bestLapTimeMs ?? 0);
    if (this.moments.lapDone(lap, clock.lastLapTimeMs)) this.buffer.pushEvent(tS, "lap", "player", undefined, clock.lastLapTimeMs ?? 0);
    if (driven) this.shown.push({ tS, lap: outLap ? 0 : clock.lapCount, ms: outLap ? null : clock.currentLapTimeMs });
  }
}
