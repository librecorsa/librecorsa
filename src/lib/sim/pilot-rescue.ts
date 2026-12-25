/**
 * The player's car stands while V4's driver has it (the Autopilot key, the cool-down lap): the marshals put it back on
 * the road, as a race's field does for its own cars (`recoverStuckCars`, ai-opponents.ts). V4's own marshals leave a car
 * on the page's racecraft to the page. No DOM, no three.js.
 */

/** Below this it stands (m/s); after this long standing, with the driver's own try to rejoin over, it is put back (s) */
export const PILOT_STANDS_MS = 2;
export const PILOT_STUCK_S = 8;
/** No car may be coming up within this far behind (m), nor stand within this far ahead */
export const PILOT_CLEAR_BEHIND_M = 90;
export const PILOT_CLEAR_AHEAD_M = 15;

export interface PilotRescueFrame {
  /** V4's driver has the car, and nothing holds it (the grid, a pause, the pit lane, a race it is out of) */
  driven: boolean;
  speedMs: number;
  /** Where the others are along the lap from it (m, + ahead), as far as the lap is long either way */
  others: Iterable<number>;
}

export class PilotRescue {
  private standsS = 0;

  /** One frame of `dtS`: true when the car is to be put back on the road now */
  step(dtS: number, f: PilotRescueFrame): boolean {
    if (!f.driven || !(Math.abs(f.speedMs) < PILOT_STANDS_MS)) {
      this.standsS = 0;
      return false;
    }
    if (dtS > 0) this.standsS += dtS;
    if (this.standsS < PILOT_STUCK_S) return false;
    for (const ds of f.others) if (ds > -PILOT_CLEAR_BEHIND_M && ds < PILOT_CLEAR_AHEAD_M) return false;
    this.standsS = 0;
    return true;
  }
}
