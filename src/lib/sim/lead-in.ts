/**
 * The lead-in to a flying lap (practice, the time trial, qualifying for an AI race): as in GT7's time trials, the car
 * is put down a few seconds of driving before the flying lap's own start point (`hotLapStartPoint`) and drives itself
 * there while the HUD counts 3, 2, 1, GO. The driver's inputs are ignored and a steering wheel's force feedback stays
 * limp meanwhile, so a wheel user has time to take hold of the rim before it starts pulling; after GO the car is the
 * driver's and the force comes in over `FFB_RAMP_S` rather than all at once.
 *
 * The car is handed over about where the flying lap would have put it down without the lead-in, at about the speed
 * the lap's design gives there, so the lap (timed from the line, further on) is the driver's alone.
 */

/** How long the car drives itself before it is the driver's (s) */
export const LEAD_IN_S = 3;
/** How long "GO" stays on screen once the car is the driver's (s) */
export const LEAD_IN_GO_S = 0.8;
/** After GO the wheel's force feedback comes in from nothing to full over this long (s) */
export const LEAD_IN_FFB_RAMP_S = 1.2;
/** The run-up is never longer than this (m): a long, fast straight is still a few seconds */
const MAX_RUN_UP_M = 600;
/** The speed the run-up is reckoned at, at most (m/s): a flying lap is put down at no more than this */
const MAX_SPEED_MS = 75;
/** ... and at least (m/s), so a tight infield's crawl still gives a run-up */
const MIN_SPEED_MS = 8;
const STEP_M = 5;

/** What the countdown shows: 3, 2, 1, then 0 for GO; null once it is over */
export type LeadInCount = 3 | 2 | 1 | 0;

/**
 * How far before the flying lap's start point (`startS`, m along the lap) to put the car down so that it drives about
 * `seconds` before it gets there: walking back along the circuit's speed profile (the speed its car drives at each
 * point, accelerating out of the corners behind), between `MIN_SPEED_MS` and `MAX_SPEED_MS`. The autopilot is put
 * down at 90 % of that speed and catches up with it, so the car is the driver's within a few metres of the lap's own
 * start, at about its speed there (the Test Pad: 4 m on for the LC25, 244 km/h against 240; verify-lead-in.ts)
 */
export function leadInRunUpM(
  track: {
    totalLengthM: number;
    getSampleAtDistance(s: number): { optimalSpeedKmh: number };
  },
  startS: number,
  seconds = LEAD_IN_S
): number {
  const L = track.totalLengthM;
  if (!(L > 0) || !(seconds > 0)) return 0;
  const maxM = Math.min(MAX_RUN_UP_M, L / 3);
  let t = 0;
  let d = 0;
  while (d < maxM) {
    const at = (((startS - d - STEP_M / 2) % L) + L) % L;
    const kmh = track.getSampleAtDistance(at).optimalSpeedKmh;
    const v = Math.min(MAX_SPEED_MS, Math.max(MIN_SPEED_MS, (Number.isFinite(kmh) ? kmh : 0) / 3.6));
    const dt = STEP_M / v;
    if (t + dt >= seconds) return d + STEP_M * ((seconds - t) / dt);
    t += dt;
    d += STEP_M;
  }
  return maxM;
}

/**
 * The countdown itself: started as the car is put down, stepped with the driving time (it waits through a pause).
 * While `active` the autopilot has the car and the driver's inputs and force feedback are off.
 */
export class LeadIn {
  /** Seconds left before the car is the driver's (0: it is) */
  private leftS = 0;
  /** Seconds since GO (Infinity: no lead-in has run since the last reset) */
  private sinceGoS = Infinity;

  /** The car is put down for a flying lap's lead-in: the countdown starts from the top */
  start(seconds = LEAD_IN_S): void {
    this.leftS = Math.max(0, seconds);
    this.sinceGoS = this.leftS > 0 ? 0 : Infinity;
  }

  /** No lead-in (a run that starts any other way, or the lead-in switched off): the car is the driver's, at full force */
  reset(): void {
    this.leftS = 0;
    this.sinceGoS = Infinity;
  }

  /** The car drives itself and the driver waits */
  get active(): boolean {
    return this.leftS > 0;
  }

  /** Seconds left of the countdown (0 once it is over) */
  get secondsLeft(): number {
    return this.leftS;
  }

  /**
   * Advances the countdown by `dtS` of driving. Returns true on the frame the car becomes the driver's (GO), so the
   * caller hands it back from the autopilot then and only then.
   */
  update(dtS: number): boolean {
    if (!(dtS > 0)) return false;
    if (this.leftS > 0) {
      this.leftS = Math.max(0, this.leftS - dtS);
      if (this.leftS === 0) {
        this.sinceGoS = 0;
        return true;
      }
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
