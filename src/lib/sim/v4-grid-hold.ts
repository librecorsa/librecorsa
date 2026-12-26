/**
 * The session's hold on the grid for the car V4 drives, as the game's own car has it.
 *
 * Nothing in either car's physics keeps a standing car still on a slope: free, V4's AMG GT3 rolls back about
 * 0.4 km/h a second on RISE's grid, as the game's own car does. The session holds the game's car instead:
 *  - frozen: before an assisted start's lights (or while an AI race's grid stands) the session does not step it;
 *  - held: through a manual start's lights `F12026CarSim.gridHold` pins it, the brake on and the clutch in, the
 *    throttle revving a free engine, until the driver lets the clutch out in gear with the throttle up, after having
 *    had the clutch in or lifted once since the hold armed (race-start.ts: `readyOnGrid`, `keptOnGrid`).
 *
 * V4 steps every car whatever the page does, so both become the pinned pedals: brake 1 and a bound clutch at 1, the
 * pinned car the V4 physics stands still under on a slope (crates/lc-sim/tests/slope_hold.rs), the throttle off while
 * frozen. No DOM, no three.js; nothing allocated a frame but, while pinned, a number copied into the pinned inputs.
 */
import type { ControlInputs } from "@/types/f1";
import { keptOnGrid, readyOnGrid } from "./race-start";

/** How the session holds the player's car this frame */
export type V4GridHoldMode = "free" | "frozen" | "held";

type Inputs = Partial<ControlInputs>;

/**
 * Every input V4's command is written from (v4-session-adapter.ts: `steerOf`, `inputFlagsOf`, `writeCommand`) but the
 * gears: a pinned car stays in the first gear it was put down in, as the game's own does (not stepped while frozen, its
 * shifts off while held). Gear up is the clutch of a manual start with none bound, and drivers reach for it early
 */
const COMMAND_KEYS = [
  "throttle",
  "brake",
  "clutch",
  "handbrake",
  "analogSteer",
  "padSteer",
  "kbSteer",
  "steerLeft",
  "steerRight",
  "steerRim",
  "clutchBound",
  "toggleXMode",
  "overtake",
  "manualOverride",
  "pitLimiter",
] as const satisfies readonly (keyof ControlInputs)[];

export class V4GridHold {
  /** V4's car was pinned by the last call */
  pinned = false;
  /** A manual start's hold: the driver has had the clutch in or lifted since it armed (`readyOnGrid`) */
  private ready = false;
  /** The pinned inputs (reused) */
  private readonly out: Record<(typeof COMMAND_KEYS)[number], unknown> = Object.fromEntries(COMMAND_KEYS.map((k) => [k, undefined])) as Record<(typeof COMMAND_KEYS)[number], unknown>;

  /**
   * The inputs V4 is given this frame: `inputs` itself when the session does not hold the car, else the pinned copy
   * (valid until the next call). `speedMs` and `inGear`: V4's car as last read (0 and false before it is)
   */
  inputsFor(inputs: Inputs, mode: V4GridHoldMode, speedMs: number, inGear: boolean): Inputs {
    if (mode !== "held") this.ready = false;
    if (mode === "free") {
      this.pinned = false;
      return inputs;
    }
    const clutch = inputs.clutch ?? 0;
    const throttle = inputs.throttle ?? 0;
    if (mode === "held") {
      this.ready = readyOnGrid(this.ready, clutch, throttle);
      this.pinned = !this.ready || keptOnGrid(Number.isFinite(speedMs) ? speedMs : 0, inGear, clutch, throttle);
    } else {
      this.pinned = true;
    }
    if (!this.pinned) return inputs;
    const out = this.out;
    // Each frame's own (a press not left over to repeat)
    for (let i = 0; i < COMMAND_KEYS.length; i++) {
      const k = COMMAND_KEYS[i];
      out[k] = inputs[k];
    }
    out.brake = 1;
    out.clutch = 1;
    out.clutchBound = true;
    if (mode === "frozen") out.throttle = 0;
    return out as Inputs;
  }

  /** A new session, car or spawn */
  reset(): void {
    this.ready = false;
    this.pinned = false;
  }
}
