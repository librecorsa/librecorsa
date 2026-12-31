/**
 * The sim time the WASM worker holds under a fixed step after a command (its carry, 0 ≤ carry < one step), measured
 * from what it published rather than predicted on the page.
 *
 * The page carries V4's pose forward to the frame's time by the sim time it has sent and the worker has not yet run
 * (v4-session-adapter.ts `takePoseLag`): the commands sent after the pose's, plus the worker's carry after it. Worked
 * out on the page alone, that carry is the worker's only while both count every command the same. A command the page
 * did not count, or one the worker ran twice or never, shifts the worker's carry for good, by its frame time modulo a
 * step. Then, each time the page's carry is a little under a step, the worker has already run that step, so the pose is
 * one step on from where the page thinks. The drawn car jumps a step forward, then back the next frame (±2 ms of its
 * speed, every few frames).
 *
 * Measured: for the pose's command, `d` = the page's sim time sent up to and with it, minus the sim time V4 published
 * with it (`HudFrame.sim_time_s`). That is the worker's carry plus a constant (where the two clocks started, and what
 * either missed), so the carry is `d` less its smallest value. The carry cycles through the whole step within a few
 * frames, which keeps the floor tight. A `d` a whole step or more over the floor, or one below it, is a new constant (a
 * restore, a lost command): the floor starts again from it.
 *
 * When the HUD read is a later command's than the pose (the worker has published again since the poses were polled),
 * the pose's carry is the page's count of it moved by the difference last measured.
 */
import { FIXED_DT_S } from "./sim/transport/abi";

/** Rounding of the two sums (s): far under a frame's time, far over a double's error after hours of sim time */
const EPS_S = 1e-7;

export class WorkerCarry {
  /** The smallest `d` since the last new constant (s); NaN: none yet */
  private floor = NaN;
  /** The worker's carry less the page's count of it, modulo a step (s): what the two counts differ by; NaN: not measured */
  private shift = NaN;
  /** The carry the last `measure()` or `fromCount()` found (s, 0 ≤ carry < `FIXED_DT_S`) */
  carryS = 0;
  /** What the last `lag()` found (s) */
  lagS = 0;

  /**
   * The worker's carry after the pose's command into `carryS`, given `sentUpToS` (the page's sim time sent up to and
   * with that command), `simTimeS` (V4's sim time published with it) and `countedS` (the carry as the page counted it);
   * false (nothing written) if the times are not finite. (Stored, not returned: a double handed back is a heap number
   * each frame)
   */
  measure(sentUpToS: number, simTimeS: number, countedS: number): boolean {
    const d = sentUpToS - simTimeS;
    if (!Number.isFinite(d)) return false;
    const floor = this.floor;
    // None yet, a step or more over the floor (a new constant: a restore, a lost command), or a new floor
    if (floor !== floor || d - floor >= FIXED_DT_S - EPS_S || d < floor) {
      this.floor = d;
      this.carryS = 0;
    } else this.carryS = d - floor;
    this.shift = wrapStep(this.carryS - countedS);
    return true;
  }

  /**
   * The worker's carry into `carryS` for a command whose sim time V4 has not published alone (its HUD is a later
   * command's), from the page's count of it (`countedS`) and the two counts' last measured difference: both add the same
   * frame times modulo a step, so they differ by the same amount until one misses a command
   */
  fromCount(countedS: number): void {
    const shift = this.shift;
    this.carryS = shift === shift ? wrapStep(countedS + shift) : countedS;
  }

  /**
   * For a pose no command's end made (the worker publishes a long command in pieces): how much of the sim time sent,
   * `sentS`, a pose at V4's `simTimeS` has not run, into `lagS`; false while nothing is measured (nothing written)
   */
  lag(sentS: number, simTimeS: number): boolean {
    const lag = sentS - simTimeS - this.floor;
    if (!Number.isFinite(lag)) return false;
    this.lagS = lag;
    return true;
  }

  /** Forget what was measured (the sim was set up again) */
  reset(): void {
    this.floor = NaN;
    this.shift = NaN;
  }
}

/** `x` modulo a step, in [0, `FIXED_DT_S`) */
function wrapStep(x: number): number {
  const r = x - Math.floor(x / FIXED_DT_S) * FIXED_DT_S;
  // (a whole step by rounding is the next step's start, as the worker's own count takes it)
  return r >= FIXED_DT_S - 1e-12 || r < 0 ? 0 : r;
}
