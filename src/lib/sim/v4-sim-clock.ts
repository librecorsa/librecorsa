/**
 * The time a page frame stands for while V4 runs the cars (`?sim=v4`): how far V4's own clock (`sim_time_s`, the HUD
 * frame's) has moved since the last frame, never the page's.
 *
 * The page hands V4 each frame's time, but V4 steps in its worker, and a worker starved of CPU falls behind: V4's
 * world then runs in slow motion. Every clock the page keeps for a race (the field's race clock, and with it each car's
 * laps, sectors, gaps and bests; the timed race's length; the flashback's reach; the pit stop, tow and penalty timers;
 * the replay's timeline) has to follow V4's time, or a slow device would show slower laps instead of slow motion.
 * This is what the game's own physics does when it can't keep up: its worker steps in lockstep with the page, a
 * frame's time is simulated in full up to a quarter second (`MAX_FRAME_CATCH_UP_S`) and the rest is dropped, so a
 * starved page runs in slow motion and its race clocks count only simulated time.
 *
 * Pure: no DOM, no three.js.
 */

export class V4SimClock {
  /** V4's clock at the last frame (NaN: none yet) */
  private lastS = NaN;
  /** Simulated time not yet handed out: a frame's share is capped, the rest goes to the frames after it */
  private owedS = 0;
  /** V4 has no pose of the player's car yet: frames stand for no time until it has (V4's own clock is still followed) */
  held = false;

  /** `maxFrameS`: the most time one frame stands for (the page's own catch-up cap) */
  constructor(private readonly maxFrameS: number) {}

  /**
   * This frame's time (s), 0 while `held`. `simTimeS` is V4's clock read this frame, or NaN when V4 isn't running the
   * cars: then the frame stands for `pageDtS`, the page's own time. The first reading, a paused sim and a sim set back (a flashback, a new world) stand for
   * nothing; time V4 simulated beyond `maxFrameS` in one frame is handed out over the next frames, so the frames add
   * up to V4's time exactly.
   */
  frameDt(simTimeS: number, pageDtS: number): number {
    const dt = this.elapsed(simTimeS, pageDtS);
    if (!this.held) return dt;
    // (what a held frame leaves over isn't owed to the drive)
    this.owedS = 0;
    return 0;
  }

  private elapsed(simTimeS: number, pageDtS: number): number {
    if (!Number.isFinite(simTimeS)) {
      this.reset();
      return pageDtS;
    }
    const prev = this.lastS;
    this.lastS = simTimeS;
    if (!Number.isFinite(prev)) return 0;
    const d = simTimeS - prev;
    if (d < 0) {
      this.owedS = 0;
      return 0;
    }
    const due = this.owedS + d;
    const out = Math.min(due, this.maxFrameS);
    this.owedS = due - out;
    return out;
  }

  /** V4's clock as far as the frames have been given it (s): its time at the page's own race clocks. NaN: none read */
  get atS(): number {
    return this.lastS - this.owedS;
  }

  /** Forget the last reading (a new session; V4 gone) */
  reset(): void {
    this.lastS = NaN;
    this.owedS = 0;
  }
}
