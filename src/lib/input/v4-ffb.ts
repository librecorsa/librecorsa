/**
 * The wheel's force from the car V4 drives: its FFB samples, one a 500 Hz step, drained from the shared buffer's ring
 * each page frame, in the sign the game's own physics gives the wheel.
 *
 * Sign: V4 publishes the vehicle's `ffb_torque_norm` as it is (the ring, and the HUD frame's `ffb_norm`); the game's
 * car gives the wheel that torque negated (`F12026CarSim`: `ffbTorqueNorm = -takeFfbAverage()`, its 500 Hz samples
 * negated likewise). In the same steady corner the two are of opposite sign (src/lib/input/v4-ffb-ab-test.ts), so a
 * V4 sample reaches the wheel times {@link V4_FFB_TO_WHEEL}; as it is, it would pull the rim into the corner.
 *
 * The wheel's effects (kerb, grass, ABS, slide, shift, downforce compensation, collision protection) are shaped from the
 * car the wheel feels too: {@link V4FfbEffects}, V4's own readings as the page's drawn telemetry has them (including
 * front downforce and physical kerb ridge hits / strike rate). What V4 does not publish is left neutral rather than
 * taken from the game's car, which under V4 is a shadow on the same inputs that soon leaves V4's line (in a live lap at
 * RISE it was 9 m off after 20 s and parked by 43 s): no barrier impact event (the protection arms on V4's barrier
 * contact), and when no kerb-hit array is published the kerb effect falls back to the wheel surfaces.
 *
 * No DOM, no three.js: the sim worker's FFB reads {@link V4FfbFrame}s too.
 */
import type { CarTelemetry } from "@/types/f1";

/** A V4 FFB sample (the ring's, the HUD's `ffb_norm`) times this is the torque in the game's wheel convention */
export const V4_FFB_TO_WHEEL = -1;

/** After this long without a new V4 sample (ms) the feed says zero: the wheel goes slack rather than hold a stale force */
export const V4_FFB_STALE_MS = 50;

/**
 * After a reset (a respawn, the hand-over back from the game's car) V4's force fades in over this long (s) instead of
 * stepping from nothing to the full rack force: a car put down at speed yanked the rim. As the game's car's shaper does
 * after its reset (ffb-shaper.ts); the soft lock and the damper are added after the feed, so they stay immediate
 */
export const V4_FFB_FADE_S = 0.3;
/** One V4 sample's time (s): a 500 Hz step. The fade counts samples, so it takes as long at any frame rate */
const V4_SAMPLE_S = 0.002;

/** The share of V4's force `sinceResetS` after a reset (0..1, smoothstep over {@link V4_FFB_FADE_S}) */
export function v4FfbFade(sinceResetS: number): number {
  if (!(sinceResetS > 0)) return 0;
  const u = Math.min(1, sinceResetS / V4_FFB_FADE_S);
  return u * u * (3 - 2 * u);
}

/** The readings the wheel's effects are shaped from (ffb-shaper.ts), V4's: the drawn telemetry's own fields */
export type V4FfbEffects = Pick<
  CarTelemetry,
  | "wheelSurfaces"
  | "wheelLoadsN"
  | "frontDownforceN"
  | "wheelKerbHit"
  | "kerbHitHz"
  | "lateralG"
  | "longitudinalG"
  | "rpm"
  | "gear"
  | "throttle"
  | "tireSlipRatio"
  | "wheelSlipRatios"
  | "wheelSlipAnglesDeg"
> & {
  /** V4's ABS and TC lamps and barrier contact (HUD flags) */
  absActive: boolean;
  tcActive: boolean;
  wallContact: boolean;
};

/** What the sim worker's FFB shapes from in place of its own car's torque, a frame at a time (sim-protocol.ts) */
export interface V4FfbFrame {
  /** The frame's V4 samples, oldest first, in the wheel's sign; none when V4 published none since the last frame */
  samples: number[];
  /** Their mean (the newest torque when there were none), in the wheel's sign */
  torque: number;
  /** The V4 car's speed (km/h): the shaping's speed terms follow the car the wheel feels */
  speedKmh: number;
  /** The V4 car's readings for the effects */
  effects: V4FfbEffects;
}

const copy4 = <T>(a: readonly T[] | undefined): T[] | undefined => (a ? a.slice(0, 4) : undefined);

const copyKerbHit = (a: readonly number[] | undefined): [number, number, number, number] | undefined => {
  if (!a || a.length < 4) return undefined;
  const c = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
  return [c(a[0]), c(a[1]), c(a[2]), c(a[3])];
};

const copyKerbHz = (a: readonly number[] | undefined): [number, number] | undefined => {
  if (!a || a.length < 2) return undefined;
  const c = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);
  return [c(a[0]), c(a[1])];
};

/** The effects' readings of `t` (V4's drawn telemetry), copied: the frame is posted */
export function v4FfbEffectsOf(t: CarTelemetry): V4FfbEffects {
  const ch = t.f12026;
  return {
    wheelSurfaces: copy4(t.wheelSurfaces) as CarTelemetry["wheelSurfaces"],
    wheelLoadsN: copy4(t.wheelLoadsN) as CarTelemetry["wheelLoadsN"],
    frontDownforceN: Number.isFinite(t.frontDownforceN) ? t.frontDownforceN : NaN,
    wheelKerbHit: copyKerbHit(t.wheelKerbHit),
    kerbHitHz: copyKerbHz(t.kerbHitHz),
    lateralG: t.lateralG,
    longitudinalG: t.longitudinalG,
    rpm: t.rpm,
    gear: t.gear,
    throttle: t.throttle,
    tireSlipRatio: copy4(t.tireSlipRatio) as CarTelemetry["tireSlipRatio"],
    wheelSlipRatios: copy4(t.wheelSlipRatios) as CarTelemetry["wheelSlipRatios"],
    wheelSlipAnglesDeg: copy4(t.wheelSlipAnglesDeg) as CarTelemetry["wheelSlipAnglesDeg"],
    absActive: ch?.absActive === true,
    tcActive: ch?.tcActive === true,
    wallContact: ch?.wallContact === true,
  };
}

/** `?v4ffb=0` (or `off`, `ts`): the wheel keeps the game's own physics' force while V4 draws the car */
export function v4FfbWanted(search: string | URLSearchParams | null | undefined): boolean {
  if (!search) return true;
  const q = typeof search === "string" ? new URLSearchParams(search) : search;
  const v = q.get("v4ffb");
  return v === null || !["0", "off", "ts", "false"].includes(v.toLowerCase());
}

/** The ring's drain side: `SimSharedBufferView.ffbDrain` */
export interface FfbRing {
  ffbDrain(out: Float32Array): number;
}

const RING_MAX = 256;
/** (no samples: shared, never written) */
const NONE: number[] = [];

/** Drains V4's FFB ring once a page frame into {@link V4FfbFeed.samples}; nothing allocated a frame */
export class V4FfbFeed {
  /** This frame's samples in the wheel's sign, oldest first (reused: read before the next drain) */
  samples: number[] = NONE;
  /** Their mean, the newest torque while none came, 0 once stale (wheel's sign) */
  torque = 0;
  /** No sample for {@link V4_FFB_STALE_MS}, or none yet */
  stale = true;
  private readonly buf = new Float32Array(RING_MAX);
  /** An array of each length met, reused (emptying an array lets go of its storage, so a frame would allocate) */
  private readonly byLength: number[][] = [NONE];
  private lastAtMs = -Infinity;
  /**
   * V4's time since the last reset (s, in samples): its force fades in over the first {@link V4_FFB_FADE_S}. A new feed
   * starts faded in (no force before V4's first sample to fade from)
   */
  private sinceResetS = V4_FFB_FADE_S;

  /** Takes every sample waiting in `ring` (null: no V4 session); returns how many */
  drain(ring: FfbRing | null, nowMs: number): number {
    const n = ring ? ring.ffbDrain(this.buf) : 0;
    let out = this.byLength[n];
    if (out === undefined) out = this.byLength[n] = new Array<number>(n).fill(0);
    this.samples = out;
    if (n > 0) {
      let sum = 0;
      for (let k = 0; k < n; k++) {
        const v = this.buf[k];
        let s = Number.isFinite(v) ? V4_FFB_TO_WHEEL * Math.max(-1, Math.min(1, v)) : 0;
        if (this.sinceResetS < V4_FFB_FADE_S) {
          this.sinceResetS += V4_SAMPLE_S;
          s *= v4FfbFade(this.sinceResetS);
        }
        out[k] = s;
        sum += s;
      }
      this.torque = sum / n;
      this.lastAtMs = nowMs;
      this.stale = false;
    } else if (!(nowMs - this.lastAtMs <= V4_FFB_STALE_MS)) {
      this.torque = 0;
      this.stale = true;
    }
    return n;
  }

  /** Forget the force (a respawn, the hand-over back to the game's car, the end): the next fades in */
  reset(): void {
    this.samples = NONE;
    this.torque = 0;
    this.stale = true;
    this.lastAtMs = -Infinity;
    this.sinceResetS = 0;
  }

  /** The frame for the sim worker from V4's drawn telemetry (a new object: it is posted) */
  frame(tel: CarTelemetry): V4FfbFrame {
    const speedKmh = tel.speedKmh;
    return { samples: this.samples.slice(), torque: this.torque, speedKmh: Number.isFinite(speedKmh) ? speedKmh : 0, effects: v4FfbEffectsOf(tel) };
  }
}
