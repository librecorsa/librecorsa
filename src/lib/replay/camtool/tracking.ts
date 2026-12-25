/**
 * What the camera aims at: not the car, but a blend of where it is and where it is about to be (or has just been), worked
 * out from the mean of its last 50 positions. Ported from CamTool 3's core/tracking.lua (GPL v3, see types.ts).
 *
 * CamTool counts those positions in frames, so its lead is 2.4 times as long at 60 fps as at 144. A history can be kept
 * in seconds instead (`seconds: true`): the mean is then over the same 50 moments 1/60 s apart at any frame rate, read
 * between the frames that were drawn. At a steady 60 fps the two are the same.
 */
import type { CamToolVec3 } from "./types";

/** How many positions the mean is over */
export const SMOOTHNESS = 50;
const TICK_S = 1 / 60;

export interface HistoryOptions {
  size?: number;
  /** Start from the world's origin, as CamTool 2 does: the aim then swings in over the first 50 frames */
  zeroFill?: boolean;
  /** Keep the history by time rather than by frame */
  seconds?: boolean;
  /** The mean leaves the latest sample out, and covers only what there is (the pan speed's measure) */
  skipLatest?: boolean;
}

/** The recent past of up to three numbers, and their mean */
export class History {
  private readonly size: number;
  private readonly seconds: boolean;
  private readonly skipLatest: boolean;
  /** Ring of samples, `head` the newest: a slot per frame by count, or enough frames to reach back `size` ticks by time */
  private readonly capacity: number;
  private readonly x: Float64Array;
  private readonly y: Float64Array;
  private readonly z: Float64Array;
  private readonly t: Float64Array;
  private head = 0;
  private count = 0;
  private now = 0;

  constructor(options: HistoryOptions = {}) {
    this.size = Math.max(1, options.size ?? SMOOTHNESS);
    this.seconds = options.seconds ?? false;
    this.skipLatest = options.skipLatest ?? false;
    // By time: the window at up to 500 frames per second (more than that and the oldest frames go first)
    this.capacity = this.seconds ? Math.ceil(this.size * TICK_S * 500) + 2 : this.size;
    this.x = new Float64Array(this.capacity);
    this.y = new Float64Array(this.capacity);
    this.z = new Float64Array(this.capacity);
    this.t = new Float64Array(this.capacity);
    if (options.zeroFill) {
      this.head = this.capacity - 1;
      this.count = this.capacity;
    }
  }

  get primed(): boolean {
    return this.count > 0;
  }

  clear(): void {
    this.count = 0;
    this.head = 0;
    this.now = 0;
  }

  /** Add where it is now, `dt` seconds after the last. By time, no time passed only corrects the latest */
  push(x: number, y: number, z: number, dt = TICK_S): void {
    if (this.count > 0) {
      if (this.seconds && !(dt > 0)) {
        this.set(this.head, x, y, z);
        return;
      }
      this.now += dt;
      this.head = (this.head + 1) % this.capacity;
    }
    this.count = Math.min(this.capacity, this.count + 1);
    this.set(this.head, x, y, z);
    this.t[this.head] = this.now;
  }

  private set(i: number, x: number, y: number, z: number): void {
    this.x[i] = x;
    this.y[i] = y;
    this.z[i] = z;
  }

  latest(out: CamToolVec3): CamToolVec3 {
    out.x = this.x[this.head];
    out.y = this.y[this.head];
    out.z = this.z[this.head];
    return out;
  }

  /**
   * The mean of the window. Until it has filled, the first sample stands in for what came before it; with `skipLatest`
   * the mean is over what there is instead. False (and nothing written) when there is nothing to take the mean of
   */
  average(out: CamToolVec3): boolean {
    if (this.count === 0) return false;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let n = 0;
    // `i` walks back through the samples; by time, it and `newer` bracket each moment
    let i = this.head;
    let newer = i;
    let left = this.count;
    for (let k = 0; k < this.size; k++) {
      const at = this.now - k * TICK_S;
      if (k > 0 && !this.seconds) {
        if (left > 1) {
          i = this.before(i);
          left--;
        } else if (this.skipLatest) break;
      }
      while (this.seconds && left > 1 && this.t[i] > at) {
        newer = i;
        i = this.before(i);
        left--;
      }
      if (this.skipLatest && (k === 0 || (this.seconds && at < this.t[i] - 1e-6))) continue;
      const span = this.seconds ? this.t[newer] - this.t[i] : 0;
      const w = span > 0 && at > this.t[i] ? Math.min(1, (at - this.t[i]) / span) : 0;
      sx += this.x[i] + (this.x[newer] - this.x[i]) * w;
      sy += this.y[i] + (this.y[newer] - this.y[i]) * w;
      sz += this.z[i] + (this.z[newer] - this.z[i]) * w;
      n++;
    }
    if (n === 0) return false;
    out.x = sx / n;
    out.y = sy / n;
    out.z = sz / n;
    return true;
  }

  private before(i: number): number {
    return (i - 1 + this.capacity) % this.capacity;
  }
}

const latest: CamToolVec3 = { x: 0, y: 0, z: 0 };
const mean: CamToolVec3 = { x: 0, y: 0, z: 0 };

/**
 * The point to aim at. A negative `offset` leads the car (its recent lag mirrored ahead of it), a positive one trails it,
 * and its size says how much. Divided by the replay's speed, which keeps the lead the same length in slow motion for a
 * history counted in frames (one kept in replay time needs no such correction: pass 1). `shakeOffset` adds to the size
 */
export function trackingTarget(history: History, offset: number, replayRate: number, shakeOffset: number, out: CamToolVec3): CamToolVec3 {
  const rate = replayRate === 0 ? 1 : replayRate;
  // Not held to 0..1: an offset past 1 is a real setting, which overshoots on purpose
  const weight = (Math.abs(offset) + shakeOffset) / rate;
  history.latest(latest);
  history.average(mean);
  const mirror = offset < 0;
  const bx = mirror ? latest.x + (latest.x - mean.x) : mean.x;
  const by = mirror ? latest.y + (latest.y - mean.y) : mean.y;
  const bz = mirror ? latest.z + (latest.z - mean.z) : mean.z;
  out.x = bx * weight + latest.x * (1 - weight);
  out.y = by * weight + latest.y * (1 - weight);
  out.z = bz * weight + latest.z * (1 - weight);
  return out;
}
