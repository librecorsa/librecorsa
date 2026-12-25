/**
 * Other brake triggers to drive against the game's own on V4, by address only, beside `?sim=v4` (or another V4 start):
 *
 *   ?v4brake=even|wide   another shape for the car's own brake curve; "old", or none, is the game's (v4-brake-map.ts)
 *   ?v4warn=0..0.5       how strong the warning before a lock-up is where it starts (gamepad-haptics.ts `brakeWarning`):
 *                        0.15 is the game's, 0 turns the warning off
 *
 * Both shapes are a straight line up to a knee just under where full braking starts, and from there every step of the
 * trigger adds the same share of the brake, so 10 % less brake is the same lift of the finger at any speed. "even" has
 * its knee at 42 % of the trigger and runs to the end of it; "wide" has it at 30 % and the top speed's lock at 95 %. Both
 * give finer steps near the lock than the game's own, and ask for it with a longer way back once a wheel has locked and
 * coarser steps on a very wet road (scripts/verify/verify-v4-brake-map.ts has the limits on both).
 *
 * Worker-safe: no DOM.
 */
import type { PedalCurve } from "./pad-brake";
import { carBrakeCurve, DEFAULT_BRAKE_SETUP, LOCK_MAX, OVER_LOCK, setupPedalScale, UNDER_FROM, type BrakeSetup } from "./v4-brake-map";
import { V4_BRAKE_WINDOWS } from "./v4-brake-map-table";
import { BRAKE_WARNING_MAX, BRAKE_WARNING_START } from "../sim/gamepad-haptics";
import { v4PhysicsRequested } from "../sim/v4-realism";

/** Where the knee is on the trigger, and the steepest the line up to it gets (pedal per trigger), which moves it further on */
const EVEN = { knee: 0.42, slope: 1.2 };
const WIDE = { knee: 0.3, slope: 1.4, lock: 0.95 };
/** The knee leaves this much of the pedal over it, whatever the setup */
const KNEE_MAX = 0.9;

/**
 * A straight line to the pedal `knee` at `at`, then the same share of the brake for every step of the trigger, up to the
 * pedal `top` at `topAt`, and a straight line to the whole pedal over what is left
 */
function kneeCurve(at: number, knee: number, topAt = 1, top = 1): PedalCurve {
  const rate = Math.log(top / knee) / (topAt - at);
  return (x) => {
    if (!(x > 0)) return 0;
    if (x >= 1) return 1;
    if (x <= at) return (knee * x) / at;
    if (x <= topAt) return knee * Math.exp(rate * (x - at));
    return top + ((1 - top) * (x - topAt)) / (1 - topAt);
  };
}

/** The shape asked for, fitted to the car and its setup; the game's own for a car with no lock measured */
const shaped =
  (shape: "even" | "wide") =>
  (vehicle: string, setup: BrakeSetup = DEFAULT_BRAKE_SETUP): PedalCurve => {
    const w = V4_BRAKE_WINDOWS[vehicle];
    if (!w || w.lock === null) return carBrakeCurve(vehicle, setup);
    const scale = setupPedalScale(w, setup);
    const knee = Math.min(UNDER_FROM * w.from * scale, KNEE_MAX);
    if (shape === "even") return kneeCurve(Math.max(EVEN.knee, knee / EVEN.slope), knee);
    const lock = Math.min(LOCK_MAX, OVER_LOCK * w.lock * scale);
    return kneeCurve(Math.max(WIDE.knee, knee / WIDE.slope), Math.min(knee, lock - 0.05), WIDE.lock, lock);
  };

export interface V4BrakeTrial {
  /** What the page says of it (the console) */
  name: string;
  /** For `CarBrakeCurve` */
  curve: (vehicle: string, setup?: BrakeSetup) => PedalCurve;
  /** `TriggerCueOptions.brakeWarnFrom` */
  warnFrom: number;
}

/** The game's own */
export const V4_BRAKE_DEFAULTS: V4BrakeTrial = { name: "old", curve: carBrakeCurve, warnFrom: BRAKE_WARNING_START };

/** From the page's address (`location.search`); the game's own without the two, and on a page that isn't V4's */
export function v4BrakeTrial(search: string | null | undefined): V4BrakeTrial {
  if (!search || !v4PhysicsRequested(search)) return V4_BRAKE_DEFAULTS;
  const q = new URLSearchParams(search);
  if (!q.has("v4brake") && !q.has("v4warn")) return V4_BRAKE_DEFAULTS;
  const name = q.get("v4brake")?.toLowerCase();
  const warn = q.get("v4warn")?.trim();
  const from = warn ? Number(warn) : NaN;
  return {
    ...(name === "even" || name === "wide" ? { name, curve: shaped(name) } : { name: V4_BRAKE_DEFAULTS.name, curve: V4_BRAKE_DEFAULTS.curve }),
    warnFrom: from >= 0 ? Math.min(from, BRAKE_WARNING_MAX) : V4_BRAKE_DEFAULTS.warnFrom,
  };
}
