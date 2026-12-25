/**
 * How far V4 fell behind the real clock while the car was driven. V4 steps in its worker, and a device that can't keep
 * up runs it in slow motion (v4-sim-clock.ts). A lap driven slowly is easier than one driven in real time, so it goes
 * on no board (`LapRecording.slowSim`), and a race that stays behind is told so once.
 *
 * Each driven frame gives its real time and the simulation's. The differences are added up with their sign: V4's frames
 * land a little early or late, and over a lap that cancels. Pauses and a hidden page are never given to it.
 *
 * Pure: no DOM, no three.js.
 */

/** A lap is slow when the sim lost more than this share of it, and at least `SLOW_LAP_MIN_S` */
export const SLOW_LAP_SHARE = 0.02;
export const SLOW_LAP_MIN_S = 1;
/** A drive is told slow after this many seconds in a row, each more than `SLOW_RACE_SHARE` behind */
export const SLOW_RACE_SECONDS = 10;
export const SLOW_RACE_SHARE = 0.05;

export class SimPaceWatch {
  private lapKey = NaN;
  private lapWallS = 0;
  private lapLostS = 0;
  private secWallS = 0;
  private secLostS = 0;
  private slowSeconds = 0;
  private told = false;

  /** A driven frame: its real time and the simulation's (s), and the number of the lap it belongs to */
  frame(wallS: number, simS: number, lapKey: number): void {
    if (lapKey !== this.lapKey) {
      this.lapKey = lapKey;
      this.lapWallS = this.lapLostS = 0;
    }
    if (!(wallS > 0) || !Number.isFinite(wallS) || !Number.isFinite(simS)) return;
    const lost = wallS - simS;
    this.lapWallS += wallS;
    this.lapLostS += lost;
    this.secWallS += wallS;
    this.secLostS += lost;
    if (this.secWallS >= 1) {
      this.slowSeconds = this.secLostS > SLOW_RACE_SHARE * this.secWallS ? this.slowSeconds + 1 : 0;
      this.secWallS = this.secLostS = 0;
    }
  }

  /** The lap in progress ran slower than real time */
  get lapSlow(): boolean {
    return this.lapLostS >= SLOW_LAP_MIN_S && this.lapLostS > SLOW_LAP_SHARE * this.lapWallS;
  }

  /** True once: the first time the drive has stayed behind for `SLOW_RACE_SECONDS` */
  takeSlowWarning(): boolean {
    if (this.told || this.slowSeconds < SLOW_RACE_SECONDS) return false;
    this.told = true;
    return true;
  }
}
