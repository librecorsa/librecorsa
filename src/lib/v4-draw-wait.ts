/**
 * How long the page may wait, at the draw, for V4's pose of the frame's own input (v4-session-adapter.ts
 * `drawnPose(pos, quat, waitMs)`). The WASM worker runs a frame's command in about 1.5 ms (p50; p90 2.3-4 ms), which
 * is later than the page draws the car, so without a wait the car shows the frame's input a frame late. The wait is
 * spent only where it is free: when the page's own work in recent frames, the wait taken out, leaves room in the
 * display's interval. Never on a phone or tablet, while the quality governor holds the graphics below the player's
 * own, in a headset, or with `?v4wait=0`: those cases are the caller's (`v4DrawWaitWanted`, drive-session.ts).
 *
 * Nothing allocated per frame. Worker-safe: no DOM, no three.js.
 */

/** Most the page waits at a draw for V4's pose (ms): past it the car is drawn carried forward from the last pose */
export const V4_DRAW_WAIT_CAP_MS = 2.5;
/** Share of the display's interval the page's work and the wait may fill together */
export const V4_DRAW_WAIT_HEADROOM = 0.75;
/** Frames the work is judged over (the most of them counts) */
const WINDOW = 32;

/** `?v4wait=0` (or `off`, `false`): never wait for V4's pose at the draw */
export function v4DrawWaitWanted(search: string | URLSearchParams | null | undefined): boolean {
  if (!search) return true;
  const q = typeof search === "string" ? new URLSearchParams(search) : search;
  const v = q.get("v4wait");
  return v === null || !["0", "off", "false"].includes(v.toLowerCase());
}

export class V4DrawWait {
  /** The page's work in each of the last frames, its wait taken out (ms) */
  private readonly work = new Float64Array(WINDOW);
  private frames = 0;
  private startMs = NaN;
  private waitedMs = 0;
  /** Frames since one came late (over 1.5 display intervals apart) */
  private sinceLate = WINDOW;
  private lastFrameMs = NaN;

  /** The frame's callback starts (`performance.now()`), and the frame's time (the animation frame's) */
  frameStart(nowPerfMs: number, frameMs: number, intervalMs: number): void {
    this.startMs = nowPerfMs;
    this.waitedMs = 0;
    const gap = frameMs - this.lastFrameMs;
    this.sinceLate = Number.isFinite(gap) && gap > 1.5 * intervalMs ? 0 : Math.min(this.sinceLate + 1, WINDOW);
    this.lastFrameMs = frameMs;
  }

  /** What the draw waited this frame (ms) */
  noteWait(ms: number): void {
    if (ms > 0) this.waitedMs += ms;
  }

  /** The frame's work is done (`performance.now()` after the render call) */
  frameEnd(nowPerfMs: number): void {
    if (!Number.isFinite(this.startMs)) return;
    this.work[this.frames++ % WINDOW] = Math.max(0, nowPerfMs - this.startMs - this.waitedMs);
    this.startMs = NaN;
  }

  /**
   * The wait the draw may spend this frame (ms, 0 to `capMs`): the room the busiest of the recent frames left under
   * `V4_DRAW_WAIT_HEADROOM` of the display's interval. 0 until a window of frames is known, and for a window after a
   * frame came late
   */
  budgetMs(intervalMs: number, capMs = V4_DRAW_WAIT_CAP_MS): number {
    if (this.frames < WINDOW || this.sinceLate < WINDOW || !(intervalMs > 0)) return 0;
    let most = 0;
    for (let i = 0; i < WINDOW; i++) if (this.work[i] > most) most = this.work[i];
    const room = V4_DRAW_WAIT_HEADROOM * intervalMs - most;
    return room > 0 ? Math.min(room, capMs) : 0;
  }
}
