/**
 * The frame-rate cap (Settings > Display > Graphics > Frame rate): which animation frames draw the scene.
 *
 * Time-based, so a 120 Hz screen gets 30 or 60 fps as chosen: a frame draws once a cap interval has passed since the
 * last draw was due. The browser's frame timestamps jitter by a millisecond or two, so a frame that comes up to the
 * early tolerance before it is due still draws (a strict `>= interval` skips a slightly early vsync and halves the
 * rate). The next draw is due one interval after this one was due rather than after it happened, so a screen whose rate
 * is not a multiple of the cap (144 or 165 Hz) still averages the cap; a draw that came late by more than the late
 * tolerance (a missed vsync, a stall) restarts the schedule from itself, so no two frames are drawn back to back to
 * catch up.
 *
 * Those tolerances are for the named limits (30, 60, 90, 120). They miss the limit on some screens (60 on 75 Hz drew
 * 37.5): where they keep starting the schedule again on frames that came on time, the limit is paced as below from then
 * on. A player's own limit (any whole number) can fall between
 * a screen's steps (45 on 60 Hz), where a fixed late tolerance restarts the schedule at every other draw and halves the
 * rate. It draws on the refresh nearest to when it is due instead (the screen's period is read from the animation
 * frames), catches up only with gaps the limit's own pattern has, never a frame straight after a frame, and starts
 * again when a whole frame behind.
 *
 * Only the drawing is skipped: input, the simulation, the network and the lap timing still run on every frame.
 */

/** The limits paced by the fixed tolerances below */
const NAMED_CAPS: readonly number[] = [30, 60, 90, 120];

/** The animation frames the screen's period is read from, and how often it is read again once there are that few */
const PERIOD_FRAMES = 120;
const PERIOD_EVERY = 30;

/**
 * When the fixed tolerances are found not to hold a named limit on this screen: the time lost to starting the schedule
 * again, less this share of the limit's interval a draw, comes to this many intervals
 */
const LOST_ALLOWED = 0.02;
const LOST_INTERVALS = 6;

/** Maximum early-draw tolerance (ms): under half a frame of a 144 Hz screen (6.9 ms), scaled down for higher caps */
export const TOLERANCE_MS = 4;

/** How early a frame may come and still draw (ms) for a given cap interval */
function earlyToleranceMs(intervalMs: number): number {
  return Math.min(TOLERANCE_MS, intervalMs * 0.18);
}

/**
 * How late a frame may come before the schedule restarts from it (ms): wide enough to keep non-multiple screens
 * (144/165 Hz, or 120 Hz under a 90 fps cap) on average with ±1 ms jitter, tight enough to reset on a missed vsync
 */
function lateToleranceMs(intervalMs: number): number {
  return Math.min(7.5, intervalMs * 0.82);
}

export class FramePacer {
  /** When the last drawn frame was due (ms, the frame clock); -Infinity before the first */
  private dueMs = -Infinity;
  private drawnMs = -Infinity;
  private calledMs = -Infinity;
  /** The last animation frames' intervals, for the screen's period */
  private readonly periods: number[] = [];
  private periodNext = 0;
  private periodAge = 0;
  private periodRead = 1000 / 60;
  /** What a named limit has lost to the screen's steps (ms), and whether that has moved it to the other pacing */
  private lostMs = 0;
  private stepped = false;

  /** `capFps`: frames drawn per second at most; 0 = every frame */
  constructor(private capFps = 0) {}

  get cap(): number {
    return this.capFps;
  }

  /** A new cap applies from the next frame (the first frame after it always draws) */
  setCap(capFps: number): void {
    if (capFps === this.capFps) return;
    this.capFps = capFps;
    this.dueMs = -Infinity;
    this.drawnMs = -Infinity;
    this.lostMs = 0;
    this.stepped = false;
  }

  /**
   * The screen's period (ms): the mean of the last animation frames' intervals, missed refreshes (near twice the median
   * and over) left out. 60 Hz before any
   */
  private periodMs(): number {
    const n = this.periods.length;
    if (n > 0 && (n < PERIOD_EVERY || this.periodAge >= PERIOD_EVERY)) {
      this.periodAge = 0;
      const sorted = this.periods.slice().sort((a, b) => a - b);
      const limit = sorted[n >> 1] * 1.8;
      let sum = 0;
      let count = 0;
      while (count < n && sorted[count] <= limit) sum += sorted[count++];
      this.periodRead = sum / count;
    }
    return this.periodRead;
  }

  /** Whether the frame stamped `nowMs` draws */
  shouldDraw(nowMs: number): boolean {
    const sinceCallMs = nowMs - this.calledMs;
    this.calledMs = nowMs;
    // (a hidden tab or a stall is not the screen's rate)
    if (sinceCallMs > 0 && sinceCallMs < 100) {
      this.periods[this.periodNext] = sinceCallMs;
      this.periodNext = (this.periodNext + 1) % PERIOD_FRAMES;
      this.periodAge++;
    }
    if (!(this.capFps > 0)) return true;
    if (this.stepped || !NAMED_CAPS.includes(this.capFps)) return this.shouldDrawOwn(nowMs);
    const intervalMs = 1000 / this.capFps;
    const earlyTol = earlyToleranceMs(intervalMs);
    const sinceDueMs = nowMs - this.dueMs;
    if (sinceDueMs < intervalMs - earlyTol) return false;
    const nextDueMs = this.dueMs + intervalMs;
    const deltaMs = nowMs - nextDueMs;
    // On time (within the early/late window): keep the schedule; stalled or first frame: start it from here
    this.dueMs = deltaMs >= -earlyTol && deltaMs <= lateToleranceMs(intervalMs) ? nextDueMs : nowMs;
    this.drawnMs = nowMs;
    this.lostMs = Math.max(0, this.lostMs - LOST_ALLOWED * intervalMs);
    // Late by part of a screen's step, with no refresh missed: the screen's steps did it, not a stall
    const periodMs = this.periodMs();
    if (deltaMs > lateToleranceMs(intervalMs) && deltaMs < periodMs && sinceCallMs < periodMs * 1.5) {
      this.lostMs += deltaMs;
      this.stepped = this.lostMs > LOST_INTERVALS * intervalMs;
    }
    return true;
  }

  /** A player's own limit */
  private shouldDrawOwn(nowMs: number): boolean {
    const intervalMs = 1000 / this.capFps;
    const periodMs = this.periodMs();
    const nextDueMs = this.dueMs + intervalMs;
    if (nowMs < nextDueMs - periodMs / 2) return false;
    // Never sooner after the last draw than the limit's own pattern puts two frames (where the screen's steps are fine,
    // three quarters of the limit's interval is enough): sooner would be a frame drawn to catch up
    const least = Math.floor(intervalMs / periodMs + 0.03);
    if (nowMs - this.drawnMs < Math.min((least - 0.5) * periodMs, intervalMs * 0.75)) return false;
    this.dueMs = nowMs - nextDueMs < intervalMs ? nextDueMs : nowMs;
    this.drawnMs = nowMs;
    return true;
  }
}
