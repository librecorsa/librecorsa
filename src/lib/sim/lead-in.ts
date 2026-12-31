/**
 * The lead-in to a flying lap (practice, the time trial, qualifying for an AI race, a corner practised), as in GT7's time
 * trials: the car is seen coming from a few seconds of driving back while the HUD counts 3, 2, 1, GO, and is the driver's
 * from GO. A steering wheel's force feedback stays limp meanwhile, so a wheel user has time to take hold of the rim before
 * it starts pulling, and comes in over `LEAD_IN_FFB_RAMP_S` after GO rather than all at once.
 *
 * On V4 the run-up is driven (lead-in-drive.ts): the car is put down that much further back, V4's AI driver takes it to
 * the flying lap's start through the count, and the driver takes it over moving at GO, the AI's pedals and steering
 * passing into theirs over `LEAD_IN_HANDOVER_S`. Nothing is put right at GO: tyres, battery, fuel and speed are what the
 * AI's driving left.
 *
 * Where the AI cannot have the car (no V4, a car or circuit it cannot drive), the run-up is drawn, not driven: the sim
 * holds the car where the flying lap puts it down, at the speed it puts it down at, and steps it from GO
 * (`leadInRunUp` says where to draw it meanwhile, lib/render/lead-in-pose.ts draws it there).
 *
 * No DOM, no three.js.
 */

/** How long the countdown is (s) */
export const LEAD_IN_S = 3;
/** How long "GO" stays on screen once the car is the driver's (s) */
export const LEAD_IN_GO_S = 0.8;
/** After GO the wheel's force feedback comes in from nothing to full over this long (s) */
export const LEAD_IN_FFB_RAMP_S = 1.2;
/** After GO the pedals and steering pass from the AI's to the driver's over this long (s) */
export const LEAD_IN_HANDOVER_S = 0.3;
/** The spacing of the drawn run-up's table (s) */
export const LEAD_IN_RUN_UP_STEP_S = 1 / 60;
/** The run-up's car gains and loses speed at no more than this (m/s²) */
const RUN_UP_ACCEL_MS2 = 10;
/** ... and goes no slower than this (m/s) through a slow corner, so there is always a run-up */
const MIN_SPEED_MS = 8;

/** What the countdown shows: 3, 2, 1, then 0 for GO; null once it is over */
export type LeadInCount = 3 | 2 | 1 | 0;

/**
 * Where the car is while the countdown runs: how far behind the flying lap's start (`startS`, m along the lap) it
 * is (m) with `k * LEAD_IN_RUN_UP_STEP_S` still to go. It starts at 0 (there, at GO) and rises. The drawn car arrives at
 * the start's own speed (`speedMs`); behind it, it is drawn at the speed the circuit is driven at where that is slower
 * (a corner behind the start), never faster than the start's. A third of the lap back at most
 */
export function leadInRunUp(
  track: {
    totalLengthM: number;
    getSampleAtDistance(s: number): { optimalSpeedKmh: number };
  },
  startS: number,
  speedMs: number,
  seconds = LEAD_IN_S
): Float64Array {
  const step = LEAD_IN_RUN_UP_STEP_S;
  const out = new Float64Array(Math.max(1, Math.ceil(seconds / step - 1e-9) + 1));
  const L = track.totalLengthM;
  if (!(L > 0) || !(speedMs > 0) || !Number.isFinite(speedMs)) return out;
  const maxM = L / 3;
  const slowest = Math.min(MIN_SPEED_MS, speedMs);
  const dv = RUN_UP_ACCEL_MS2 * step;
  let v = speedMs;
  let d = 0;
  for (let k = 1; k < out.length; k++) {
    d = Math.min(maxM, d + v * step);
    out[k] = d;
    const kmh = track.getSampleAtDistance((((startS - d) % L) + L) % L).optimalSpeedKmh;
    const road = Number.isFinite(kmh) ? kmh / 3.6 : speedMs;
    const want = Math.min(speedMs, Math.max(slowest, road));
    v = Math.min(v + dv, Math.max(v - dv, want));
  }
  return out;
}

/** How far behind the start the car is drawn with `leftS` of the countdown left (m), from `leadInRunUp`'s table */
export function leadInBackM(runUp: Float64Array, leftS: number): number {
  const last = runUp.length - 1;
  if (!(leftS > 0) || last <= 0) return 0;
  const x = leftS / LEAD_IN_RUN_UP_STEP_S;
  const i = Math.floor(x);
  if (i >= last) return runUp[last];
  return runUp[i] + (runUp[i + 1] - runUp[i]) * (x - i);
}

/**
 * The countdown itself: started as the car is put down, stepped with the driving time (it waits through a pause).
 * While `active` the car is held and the driver's inputs and force feedback are off.
 */
export class LeadIn {
  /** Seconds left before the car is the driver's (0: it is) */
  private leftS = 0;
  /** Seconds since GO (Infinity: no lead-in has run since the last reset) */
  private sinceGoS = Infinity;
  /**
   * On the frame `update()` returns true: how much of that frame's time comes after GO (s), which is what the car is
   * stepped by then, so the drawn run-up and the drive join without a jump
   */
  driverDtS = 0;

  /** The car is put down for a flying lap's lead-in: the countdown starts from the top */
  start(seconds = LEAD_IN_S): void {
    this.leftS = Math.max(0, seconds);
    this.sinceGoS = this.leftS > 0 ? 0 : Infinity;
    this.driverDtS = 0;
  }

  /** No lead-in (a run that starts any other way): the car is the driver's, at full force */
  reset(): void {
    this.leftS = 0;
    this.sinceGoS = Infinity;
    this.driverDtS = 0;
  }

  /** The countdown runs and the driver waits */
  get active(): boolean {
    return this.leftS > 0;
  }

  /** Seconds left of the countdown (0 once it is over) */
  get secondsLeft(): number {
    return this.leftS;
  }

  /** Advances the countdown by `dtS` of driving. Returns true on the frame the car becomes the driver's (GO) */
  update(dtS: number): boolean {
    if (!(dtS > 0)) return false;
    if (this.leftS > 0) {
      // (a countdown's worth of frames adds up a hair off its seconds: that hair is not a frame more)
      if (dtS >= this.leftS - 1e-9) {
        this.driverDtS = Math.max(0, dtS - this.leftS);
        this.leftS = 0;
        this.sinceGoS = 0;
        return true;
      }
      this.leftS -= dtS;
      return false;
    }
    if (Number.isFinite(this.sinceGoS)) this.sinceGoS += dtS;
    return false;
  }

  /** 3, 2, 1 while it counts, 0 for GO a moment after, null otherwise */
  get count(): LeadInCount | null {
    if (this.leftS > 0) return Math.min(3, Math.ceil(this.leftS)) as 3 | 2 | 1;
    return this.sinceGoS < LEAD_IN_GO_S ? 0 : null;
  }

  /**
   * How much of the pedals and steering is the driver's after a driven run-up (lead-in-drive.ts): none while it counts,
   * then rising smoothly to all of them over `LEAD_IN_HANDOVER_S` after GO; all with no lead-in
   */
  get driverShare(): number {
    if (this.leftS > 0) return 0;
    if (!Number.isFinite(this.sinceGoS)) return 1;
    const x = Math.min(1, this.sinceGoS / LEAD_IN_HANDOVER_S);
    return x * x * (3 - 2 * x);
  }

  /**
   * What the wheel's force feedback is multiplied by: nothing during the countdown, then rising smoothly (an ease-in
   * curve) to full over `LEAD_IN_FFB_RAMP_S` after GO; full with no lead-in
   */
  get ffbScale(): number {
    if (this.leftS > 0) return 0;
    if (!Number.isFinite(this.sinceGoS)) return 1;
    const x = Math.min(1, this.sinceGoS / LEAD_IN_FFB_RAMP_S);
    return x * x * (3 - 2 * x);
  }
}

/**
 * What the HUD's countdown shows, told only as it changes (a few times a lead-in): the drive sets it, the countdown
 * listens. A store of its own, not a telemetry field: V4's HUD takes no new frame while the car is held
 */
export const leadInShown = (() => {
  let shown: LeadInCount | null = null;
  const listeners = new Set<() => void>();
  return {
    set(count: LeadInCount | null): void {
      if (count === shown) return;
      shown = count;
      listeners.forEach((listener) => listener());
    },
    get: (): LeadInCount | null => shown,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
})();
