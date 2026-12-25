/**
 * A drive waits behind the loading screen until V4 has started and taken the circuit: nothing else drives the car, so
 * without it the car would stand on the grid. A V4 that can't start, stops, or gives no answer for `capMs` once the rest
 * is ready is told once (`lost`), for the page to say so and offer to load again.
 */

/**
 * Why nothing can drive the car: V4 could not start here or stopped, the circuit has no road for it, or the circuit's
 * file did not come
 */
export type PhysicsLostKind = "failed" | "circuit" | "download";

/** Long: V4's build is some 3 MB, which a slow line may still be downloading when the rest came from the cache */
export const V4_START_CAP_MS = 90_000;

export interface V4StartWaitOptions {
  /** The drive may go: the rest was ready, and now V4 is */
  ready: () => void;
  /** V4 will not drive: why, once (`why` for the log) */
  lost: (kind: PhysicsLostKind, why: string) => void;
  capMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export class V4StartWait {
  private state: "waiting" | "started" | "lost" | "over" = "waiting";
  private asked = false;
  private timer: unknown = null;

  constructor(private readonly opts: V4StartWaitOptions) {}

  /** The rest is ready: true while V4 isn't, and `ready` is called once it is (never after `lost`: the page starts over) */
  hold(): boolean {
    if (this.state === "started" || this.state === "over") return false;
    if (this.state === "waiting" && !this.asked) {
      this.asked = true;
      const set = this.opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
      this.timer = set(() => this.lost("failed", "no answer"), this.opts.capMs ?? V4_START_CAP_MS);
    }
    return true;
  }

  /** V4 runs and has the circuit */
  started(): void {
    if (this.state !== "waiting") return;
    this.state = "started";
    this.stopTimer();
    if (this.asked) this.opts.ready();
  }

  /** V4 can't run, or stopped, before or after it had started */
  lost(kind: PhysicsLostKind, why: string): void {
    if (this.state === "lost" || this.state === "over") return;
    this.state = "lost";
    this.stopTimer();
    this.opts.lost(kind, why);
  }

  /** The session ends: nothing more is told */
  dispose(): void {
    this.state = "over";
    this.stopTimer();
  }

  private stopTimer(): void {
    if (this.timer === null) return;
    (this.opts.clearTimer ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>)))(this.timer);
    this.timer = null;
  }
}
