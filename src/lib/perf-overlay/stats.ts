/**
 * The performance overlay's numbers from the drawn frames: their intervals in a fixed ring, summed up on demand.
 * Adding a frame allocates nothing.
 */
import { STUTTER_FLOOR_MS, STUTTER_RATIO } from "../render/frame-stats";

/** The stretch the average, the 1 % low, the slowest frame and the graph cover (ms) */
export const PERF_WINDOW_MS = 10_000;
/** The stretch the current frame rate covers (ms) */
export const PERF_NOW_MS = 1000;
/** The window at 240 Hz */
const CAPACITY = 2400;
/** A longer gap is not a frame (a hidden tab, a debugger stop) */
const MAX_INTERVAL_MS = 2000;

export interface FrameStats {
  /** Frames a second over the last second, and the mean time of those frames (ms) */
  fps: number;
  frameMs: number;
  /** Frames a second over the window */
  avgFps: number;
  /** Frames a second of the slowest 1 % of the window's frames (their mean time, as a rate) */
  lowFps: number;
  /** The window's slowest frame (ms) */
  worstMs: number;
  /** A frame longer than this is a hitch (ms): as the usage counter's stutter, against the window's median */
  hitchMs: number;
}

export class FrameRing {
  private readonly at = new Float64Array(CAPACITY);
  private readonly ms = new Float32Array(CAPACITY);
  private readonly sorted = new Float32Array(CAPACITY);
  private next = 0;
  private count = 0;

  /** A frame drawn at `nowMs`, `intervalMs` after the one before it */
  add(nowMs: number, intervalMs: number): void {
    if (!(intervalMs > 0) || intervalMs > MAX_INTERVAL_MS) return;
    this.at[this.next] = nowMs;
    this.ms[this.next] = intervalMs;
    this.next = (this.next + 1) % CAPACITY;
    if (this.count < CAPACITY) this.count++;
  }

  /** Fills `out` with the frames up to `nowMs`; false with none in the window */
  summary(nowMs: number, out: FrameStats): boolean {
    let n = 0;
    let total = 0;
    let recent = 0;
    let recentMs = 0;
    for (let i = 1; i <= this.count; i++) {
      const k = (this.next - i + CAPACITY) % CAPACITY;
      const age = nowMs - this.at[k];
      if (age > PERF_WINDOW_MS) break;
      const ms = this.ms[k];
      this.sorted[n++] = ms;
      total += ms;
      // At least the newest frame, however long ago (a 1 s hitch is the current rate)
      if (age <= PERF_NOW_MS || recent === 0) {
        recent++;
        recentMs += ms;
      }
    }
    if (n === 0) return false;
    const window = this.sorted.subarray(0, n).sort();
    const slowest = Math.max(1, Math.round(n / 100));
    let slowMs = 0;
    for (let i = n - slowest; i < n; i++) slowMs += window[i];
    out.fps = (recent * 1000) / recentMs;
    out.frameMs = recentMs / recent;
    out.avgFps = (n * 1000) / total;
    out.lowFps = (slowest * 1000) / slowMs;
    out.worstMs = window[n - 1];
    out.hitchMs = Math.max(STUTTER_FLOOR_MS, STUTTER_RATIO * window[(n - 1) >> 1]);
    return true;
  }

  /** The graph: the slowest frame in each of `out.length` equal slices of the window, oldest first; 0 where none */
  columns(nowMs: number, out: Float32Array): void {
    out.fill(0);
    const slice = PERF_WINDOW_MS / out.length;
    for (let i = 1; i <= this.count; i++) {
      const k = (this.next - i + CAPACITY) % CAPACITY;
      const age = nowMs - this.at[k];
      if (age >= PERF_WINDOW_MS) break;
      const x = out.length - 1 - Math.max(0, Math.floor(age / slice));
      if (this.ms[k] > out[x]) out[x] = this.ms[k];
    }
  }
}

/** A window this many animation frames long is looked at for the screen's rate */
const RATE_FRAMES = 120;
/** Screens' usual rates: a reading within 3 % of one is that one (frame times wobble) */
const SCREEN_RATES = [30, 50, 60, 72, 75, 90, 100, 120, 144, 165, 180, 240, 360];

/**
 * The screen's own rate, from the animation frames' intervals: the shortest average of a stretch that dropped no
 * frame. An average, not a percentile: a browser's frame times wobble by a millisecond or two either way (a 120 Hz
 * screen gave 6.7 and 10 ms in turn), and the shortest tenth of them reads a screen faster than it is
 */
export class ScreenRate {
  private sum = 0;
  private max = 0;
  private count = 0;
  private bestMs = Infinity;

  add(intervalMs: number): void {
    if (!(intervalMs > 0) || intervalMs > 250) {
      this.sum = this.max = this.count = 0;
      return;
    }
    this.sum += intervalMs;
    this.max = Math.max(this.max, intervalMs);
    if (++this.count < RATE_FRAMES) return;
    const mean = this.sum / this.count;
    // (a dropped frame is two screen frames long: even with half of them dropped it is 1.33 times the average)
    if (this.max < mean * 1.3) this.bestMs = Math.min(this.bestMs, mean);
    this.sum = this.max = this.count = 0;
  }

  /** Null until a stretch without a dropped frame was seen */
  get hz(): number | null {
    if (!Number.isFinite(this.bestMs)) return null;
    const hz = 1000 / this.bestMs;
    return SCREEN_RATES.find((r) => Math.abs(hz - r) < r * 0.03) ?? hz;
  }
}
