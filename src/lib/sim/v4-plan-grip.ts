/**
 * The share of a car's measured limits V4's driver plans its lap on (`enable_ai_driver`'s `gripScale`).
 *
 * The circuits' own figures (`AiPlanCheck.maxGrip`) were measured on the physics before V4, and a car without one gets
 * V4's default (0.97). Some cars can't be driven at either on V4: the rear lets go as they turn in at the end of braking,
 * mostly on the first cold lap, and they spin off the road. `V4_PLAN_GRIP_CAPS` holds those below it. Each cap was driven by
 * V4's driver at skill 1 for three laps from a flying start (physics revision 7) and is clean where the default isn't.
 *
 * All of this is for the circuit's own line. On the players' line (player-lines.ts) a car has a share of its own for each
 * circuit, in the line's file.
 */
import type { AiPlanCheck } from "@/lib/track-data";
import type { VehicleModelId } from "@/types/f1";

/** V4's own default (`AiDriverConfig`) */
export const DEFAULT_PLAN_GRIP = 0.97;

/** By car: on every circuit (`all`), or on the named one alone (its own figure before `all`) */
export const V4_PLAN_GRIP_CAPS: Readonly<Partial<Record<VehicleModelId, Readonly<Record<string, number>>>>> = {
  // Off at Oschersleben and Road America at 0.97, clean at 0.95; off at Okayama on the 1.08 of its plan check. About 1 s
  // a lap where 0.97 was clean
  "bmw-m1-procar": { all: 0.94 },
  // Clean at 0.95 on both, and quicker there than at 0.97
  "nissan-r33-jgtc": { oschersleben: 0.94, hokkaido: 0.94 },
  euronascar: { korea_national: 0.94 },
  // Both slide off out of the chicane at Oschersleben at the default; clean at 0.95, and no slower than there
  liana: { oschersleben: 0.94 },
  "vw-scirocco-gtx": { oschersleben: 0.94 },
  // Its line runs a metre from the road's edge in the first bend: off at 0.94, clean at 0.92
  lc26: { grobnik: 0.9 },
};

export interface V4GripStretch {
  /** Lap distance it begins and ends at (m) */
  from: number;
  to: number;
  /** The share of the grip a car plans its lap on that it plans on here */
  grip: number;
}

/**
 * By circuit: stretches where V4's driver plans on less of its grip than round the rest of the lap, any car (sent with its
 * road, `fieldTrackJson`). Its plan takes every metre of its line for steady cornering. Where one bend flicks into the
 * next that is more than a car can turn in the time it has: the grip it is counting on is there half a second late.
 */
export const V4_PLAN_GRIP_STRETCHES: Readonly<Record<string, readonly V4GripStretch[]>> = {
  // The right-left flick at 1290 m, on 5 m of road between hay bales and the flint wall. The LC-GT3 came to it at 158 km/h,
  // was still turning in as the left began, ran wide into the bales and was thrown into the wall: on the Autopilot key 30
  // of the 33 cars touched there. Three still did at 0.8; at 0.7 none does, nor at skill 1. The three that got through
  // before are up to 1 s slower for it
  goodwood: [{ from: 1200, to: 1320, grip: 0.7 }],
};

/** The share V4's driver plans on at lap distance `s` of a circuit, of what it plans the lap on; 1 off every stretch */
export function v4PlanGripAt(trackId: string | undefined, s: number): number {
  if (trackId === undefined || !Object.hasOwn(V4_PLAN_GRIP_STRETCHES, trackId)) return 1;
  return V4_PLAN_GRIP_STRETCHES[trackId].find(({ from, to }) => s >= from && s <= to)?.grip ?? 1;
}

/**
 * The share for a car with physics of its own (a mod's), planned on what V4 measured of it: nobody has driven its laps,
 * so it is careful. Nine converted and hand-made cars at skill 1: at the default the prototypes and an old F1 car go off
 * at Oschersleben, the road cars and the F1 car at 0.94 too, the F1 car still at 0.91; at 0.88 all nine are clean there
 * and on five more circuits, but for the F1 car wide once, for 0.8 s, at Watkins Glen. It costs about 3 s in 100, and
 * nothing on the cars that slide at more
 */
export const OWN_PHYSICS_PLAN_GRIP = 0.88;

/** The share for `vehicle` on a circuit, `check` its plan check there; undefined: V4's default */
export function v4PlanGrip(vehicle: VehicleModelId, trackId: string | undefined, check: AiPlanCheck | undefined): number | undefined {
  const own = check?.ok && typeof check.maxGrip === "number" && check.maxGrip > 0 ? Math.max(0.85, Math.min(1.1, check.maxGrip)) : undefined;
  const caps = V4_PLAN_GRIP_CAPS[vehicle];
  const cap = (trackId !== undefined && caps && Object.hasOwn(caps, trackId) ? caps[trackId] : undefined) ?? caps?.all;
  return cap === undefined ? own : Math.min(own ?? DEFAULT_PLAN_GRIP, cap);
}
