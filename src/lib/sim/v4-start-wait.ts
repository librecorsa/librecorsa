/**
 * A drive waits behind the loading screen until V4 has started and taken the circuit: nothing else drives the car, so
 * without it the car would stand on the grid. A V4 that can't start, stops, or once the rest is ready gives no sign of
 * itself for `capMs` is told once (`lost`), for the page to say so and offer to load again. A start that stands still is
 * tried again before that (transport/v4-transport.ts), and one that only takes long, on a slow line, is waited for.
 */
import type { V4StartNote } from "./transport/v4-transport";

/**
 * Why nothing can drive the car: V4 could not start here or stopped, the circuit has no road for it, or the circuit's
 * file did not come
 */
export type PhysicsLostKind = "failed" | "circuit" | "download";

/**
 * From the last sign of V4's start on, not from its beginning. Long: its own script says nothing while it comes in, nor
 * does the sim while it takes a big circuit on a slow phone
 */
export const V4_START_CAP_MS = 90_000;

/** What the loading screen says the drive waits for: V4's start, or its start tried again after it stood still */
export type PhysicsWait = "starting" | "again";

export interface V4StartWaitOptions {
  /** The drive may go: the rest was ready, and now V4 is */
  ready: () => void;
  /** V4 will not drive: why, once (`why` for the log) */
  lost: (kind: PhysicsLostKind, why: string) => void;
  /** The drive waits for V4 alone from now on (null: V4 is in). After `lost` it still does: the page starts over */
  waiting?: (what: PhysicsWait | null) => void;
  capMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export class V4StartWait {
  private state: "waiting" | "started" | "lost" | "over" = "waiting";
  private asked = false;
  private again = false;
  private told: PhysicsWait | null = null;
  private timer: unknown = null;

  constructor(private readonly opts: V4StartWaitOptions) {}

  /** The rest is ready: true while V4 isn't, and `ready` is called once it is (never after `lost`: the page starts over) */
  hold(): boolean {
    if (this.state === "started" || this.state === "over") return false;
    if (this.state === "waiting" && !this.asked) {
      this.asked = true;
      this.startTimer();
      this.tell(this.again ? "again" : "starting");
    }
    return true;
  }

  /**
   * A step of V4's start: the cap counts from here. Its worker saying that it waits (`wait`) is no step: nothing came of
   * it yet
   */
  heard(note: V4StartNote): void {
    if (this.state !== "waiting" || note === "wait") return;
    if (note === "again" || note === "retry") this.again = true;
    if (!this.asked) return;
    this.startTimer();
    if (this.again) this.tell("again");
  }

  /** V4 runs and has the circuit */
  started(): void {
    if (this.state !== "waiting") return;
    this.state = "started";
    this.stopTimer();
    this.tell(null);
    if (this.asked) this.opts.ready();
  }

  /** V4 can't run, or stopped, before or after it had started */
  lost(kind: PhysicsLostKind, why: string): void {
    if (this.state === "lost" || this.state === "over") return;
    this.state = "lost";
    this.stopTimer();
    this.opts.lost(kind, why);
  }

  /** V4 can't run here (`lost`) */
  get isLost(): boolean {
    return this.state === "lost";
  }

  /** The session ends: nothing more is told */
  dispose(): void {
    this.state = "over";
    this.stopTimer();
  }

  private tell(what: PhysicsWait | null): void {
    if (what === this.told) return;
    this.told = what;
    this.opts.waiting?.(what);
  }

  private startTimer(): void {
    this.stopTimer();
    const set = this.opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    this.timer = set(() => this.lost("failed", "no answer"), this.opts.capMs ?? V4_START_CAP_MS);
  }

  private stopTimer(): void {
    if (this.timer === null) return;
    (this.opts.clearTimer ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>)))(this.timer);
    this.timer = null;
  }
}
