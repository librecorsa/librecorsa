/**
 * How long the page may wait, at the draw, for V4's pose of the frame's own input (v4-session-adapter.ts
 * `latePose(pos, quat, wait)`). The WASM worker runs a frame's command in about 1.5 ms (p50; p90 2.3-4 ms), which
 * is later than the page draws the car, so without a wait the car shows the frame's input a frame late. The wait is
 * spent only where it is free: when the page's own work in recent frames, the wait taken out, leaves room in the
 * display's interval. Never on a phone or tablet, while the quality governor holds the graphics below the player's
 * own, in a headset: those cases are the caller's (drive-session.ts). Off unless asked for (`?v4wait=1`): at 60 Hz in
 * headless Chrome it showed the frame's own input in about three frames in four, but dropped about 0.1 % more frames
 * than without it, which does not meet the bar for it to be on by default. Without it the pose is still read again at
 * the draw, with no wait, which showed the frame's own input in about a third of frames.
 *
 * Nothing allocated per frame. Worker-safe: no DOM, no three.js.
 */

/** Most the page waits at a draw for V4's pose (ms): past it the car is drawn carried forward from the last pose */
export const V4_DRAW_WAIT_CAP_MS = 2.5;
/** Share of the display's interval the page's work and the wait may fill together */
export const V4_DRAW_WAIT_HEADROOM = 0.75;
/** Frames the work is judged over (the most of them counts) */
const WINDOW = 32;

/** `?v4wait=1` (or `on`, `true`): wait at the draw for V4's pose of the frame's own command; otherwise not (the default) */
export function v4DrawWaitWanted(search: string | URLSearchParams | null | undefined): boolean {
  if (!search) return false;
  const q = typeof search === "string" ? new URLSearchParams(search) : search;
  const v = q.get("v4wait");
  return v !== null && ["1", "on", "true"].includes(v.toLowerCase());
}

/**
 * What the draw may wait this frame and what it did wait (ms), handed to the adapter's `latePose()` as one object: a
 * number passed to or returned from a call the compiler does not inline is a new heap number each frame
 */
export interface V4DrawWaitSlot {
  /** The wait the draw may spend this frame (ms; set by `plan()`) */
  budgetMs: number;
  /** What the draw waited this frame (ms; set by the reader) */
  waitedMs: number;
}

export class V4DrawWait implements V4DrawWaitSlot {
  budgetMs = 0;
  waitedMs = 0;
  /** The page's work in each of the last frames, its wait taken out (ms) */
  private readonly work = new Float64Array(WINDOW);
  private frames = 0;
  private startMs = NaN;
  /** Frames since one came late (over 1.5 display intervals apart) */
  private sinceLate = WINDOW;
  private lastFrameMs = NaN;

  /** `now`: the page's clock (ms; `performance.now()`) */
  constructor(private readonly now: () => number = () => performance.now()) {}

  /** The frame's callback starts: `frameMs` the animation frame's time, `rate` the display's (its interval, ms) */
  frameStart(frameMs: number, rate: { readonly intervalMs: number }): void {
    this.startMs = this.now();
    this.budgetMs = 0;
    this.waitedMs = 0;
    const gap = frameMs - this.lastFrameMs;
    this.sinceLate = Number.isFinite(gap) && gap > 1.5 * rate.intervalMs ? 0 : Math.min(this.sinceLate + 1, WINDOW);
    this.lastFrameMs = frameMs;
  }

  /**
   * `budgetMs` for this frame (0 to `capMs`, `allowed` false: 0): the room the busiest of the recent frames left under
   * `V4_DRAW_WAIT_HEADROOM` of the display's interval. 0 until a window of frames is known, and for a window after a
   * frame came late
   */
  plan(rate: { readonly intervalMs: number }, allowed: boolean, capMs = V4_DRAW_WAIT_CAP_MS): void {
    this.budgetMs = 0;
    const intervalMs = rate.intervalMs;
    if (!allowed || this.frames < WINDOW || this.sinceLate < WINDOW || !(intervalMs > 0)) return;
    let most = 0;
    for (let i = 0; i < WINDOW; i++) if (this.work[i] > most) most = this.work[i];
    const room = V4_DRAW_WAIT_HEADROOM * intervalMs - most;
    if (room > 0) this.budgetMs = Math.min(room, capMs);
  }

  /** The frame's work is done (after the render call): its time, the wait taken out, joins the window */
  frameEnd(): void {
    if (!Number.isFinite(this.startMs)) return;
    this.work[this.frames++ % WINDOW] = Math.max(0, this.now() - this.startMs - Math.max(0, this.waitedMs));
    this.startMs = NaN;
  }
}
