/**
 * The V4 AI cars' drawn places, eased (v4-ai-field.ts): where the newest pose puts a car elsewhere than it was being
 * drawn, the difference is let out over some frames instead of at once, as the worker field's peers were
 * (runtime/field-frame.ts). Drawing only: the sim and the racecraft never see it.
 *
 * "Was being drawn" is carried on to this frame by the time the player's drawn car moved on, not by the page's frame.
 * All of V4's cars are drawn from one publish at one lead, so when that time itself jumps (a batch past the lead's cap)
 * the player's car jumps too, and an AI car held back alone would be drawn metres from where it is beside it. What is
 * eased is a car's own difference.
 *
 * Slots are grid places (0..19). Nothing is allocated after construction.
 */
import type * as THREE from "three";

/** Time constant the difference is let out with (s), field-frame.ts `SMOOTH_ERR_TAU_S` */
const TAU_S = 0.055;
/** The most a car is drawn ahead of or behind its pose (m): a fifth of a car's length */
const ALONG_MAX_M = 1;
/** ... and beside, above or below it (m): cars side by side stay as far apart as V4 has them */
const SIDE_MAX_M = 0.05;
/** A difference past this is a placement (a teleport, a tow) and is taken at once (m) */
const SNAP_M = 6;
/** A velocity change past this, over what tyres do in the time between (m/s, m/s²), is an impact: taken at once */
const IMPACT_DV_MS = 3;
const TYRE_DECEL_MS2 = 60;
/** No drawn frame for this long (a pause, a replay, a hidden tab): the cars are drawn where they are (ms) */
const GAP_MS = 250;
/** A player's car slower than this says too little about time (m/s): the page's frame stands for it */
const CLOCK_MIN_MS = 10;
/** ... and so does one that moved more than this much time's worth between two frames (s) */
const CLOCK_MAX_S = 0.25;

const SLOTS = 20;
/** Per slot: place x y z, velocity x y z */
const STRIDE = 6;

export class V4DrawnEase {
  /** The previous drawn frame's cars, and this one's */
  private readonly last = new Float64Array(SLOTS * STRIDE);
  private readonly now = new Float64Array(SLOTS * STRIDE);
  /** The drawn frame each of those was written in, and the car's placement count then */
  private readonly lastFrame = new Int32Array(SLOTS).fill(-1);
  private readonly nowFrame = new Int32Array(SLOTS).fill(-1);
  private readonly lastPlaced = new Int32Array(SLOTS);
  private readonly nowPlaced = new Int32Array(SLOTS);
  private frame = 0;
  private atMs = NaN;
  /** The page's time since the previous drawn frame (s; NaN: no easing) */
  private frameS = NaN;
  /** How far the time the cars are drawn at moved on since the previous drawn frame (s) */
  private advanceS = 0;

  /**
   * A new drawn frame at page time `nowMs` (NaN: nothing is eased). The same frame placed again (the late pose) is not
   * a new one: it is eased from the same previous frame
   */
  begin(nowMs: number): void {
    const gapMs = nowMs - this.atMs;
    this.atMs = nowMs;
    this.frameS = gapMs >= 0 && gapMs <= GAP_MS ? gapMs / 1000 : NaN;
    this.frame++;
    this.last.set(this.now);
    this.lastFrame.set(this.nowFrame);
    this.lastPlaced.set(this.nowPlaced);
  }

  /** The player's car as drawn from these poses (grid place 0; null: no pose): how much time the frame moved on */
  clock(pos: THREE.Vector3 | null, vel: THREE.Vector3): void {
    this.advanceS = this.frameS;
    if (pos === null) return;
    const l = this.last;
    if (this.lastFrame[0] === this.frame - 1) {
      const vx = 0.5 * (l[3] + vel.x);
      const vy = 0.5 * (l[4] + vel.y);
      const vz = 0.5 * (l[5] + vel.z);
      const sq = vx * vx + vy * vy + vz * vz;
      if (sq > CLOCK_MIN_MS * CLOCK_MIN_MS) {
        const s = ((pos.x - l[0]) * vx + (pos.y - l[1]) * vy + (pos.z - l[2]) * vz) / sq;
        if (Math.abs(s) <= CLOCK_MAX_S) this.advanceS = s;
      }
    }
    this.keep(0, pos, vel, 0);
  }

  /**
   * Grid place `slot`'s car: `pos` is where its newest pose puts it, `vel` its velocity there, `placed` counts the times
   * the field has placed it. `pos` is moved to where it is drawn
   */
  ease(slot: number, pos: THREE.Vector3, vel: THREE.Vector3, placed: number): void {
    const i = slot * STRIDE;
    const l = this.last;
    const s = this.advanceS;
    if (this.frameS === this.frameS && this.lastFrame[slot] === this.frame - 1 && this.lastPlaced[slot] === placed) {
      let x = l[i] + 0.5 * (l[i + 3] + vel.x) * s - pos.x;
      let y = l[i + 1] + 0.5 * (l[i + 4] + vel.y) * s - pos.y;
      let z = l[i + 2] + 0.5 * (l[i + 5] + vel.z) * s - pos.z;
      const dx = vel.x - l[i + 3];
      const dy = vel.y - l[i + 4];
      const dz = vel.z - l[i + 5];
      const impact = IMPACT_DV_MS + TYRE_DECEL_MS2 * Math.abs(s);
      if (x * x + y * y + z * z < SNAP_M * SNAP_M && dx * dx + dy * dy + dz * dz <= impact * impact) {
        const decay = Math.exp(-this.frameS / TAU_S);
        x *= decay;
        y *= decay;
        z *= decay;
        // Held close: along the way the car goes, and much closer across it
        const speed = Math.sqrt(vel.x * vel.x + vel.y * vel.y + vel.z * vel.z);
        const ux = speed > 1 ? vel.x / speed : 0;
        const uy = speed > 1 ? vel.y / speed : 0;
        const uz = speed > 1 ? vel.z / speed : 0;
        const along = x * ux + y * uy + z * uz;
        const sx = x - along * ux;
        const sy = y - along * uy;
        const sz = z - along * uz;
        const side = Math.sqrt(sx * sx + sy * sy + sz * sz);
        const k = side > SIDE_MAX_M ? SIDE_MAX_M / side : 1;
        const a = Math.max(-ALONG_MAX_M, Math.min(ALONG_MAX_M, along));
        pos.x += a * ux + k * sx;
        pos.y += a * uy + k * sy;
        pos.z += a * uz + k * sz;
      }
    }
    this.keep(slot, pos, vel, placed);
  }

  private keep(slot: number, pos: THREE.Vector3, vel: THREE.Vector3, placed: number): void {
    const i = slot * STRIDE;
    const n = this.now;
    n[i] = pos.x;
    n[i + 1] = pos.y;
    n[i + 2] = pos.z;
    n[i + 3] = vel.x;
    n[i + 4] = vel.y;
    n[i + 5] = vel.z;
    this.nowFrame[slot] = this.frame;
    this.nowPlaced[slot] = placed;
  }
}
