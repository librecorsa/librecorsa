/** The AI's lap time in a car on the circuit loaded: what the hot lap's and the guided lap's targets go by. No DOM */
import { ACTIVE_TRACK_ID, getTrackData, planCheckFor, racingLineFor } from "@/lib/track-data";
import type { VehicleModelId } from "@/types/f1";
import { ownPaceFor, PROFILE_RACING_LINE } from "./own-pace";

/** An AI lap worked out from its own pace (no checked one here) is this much slower than the pace's plain sum */
const PACE_TO_LAP = 1.02;

/** The AI's lap in this car here (ms): the checked lap of its plan, else its own pace round the line. Null: neither */
export function aiLapMs(trackId: string, vehicle: VehicleModelId): number | null {
  if (trackId !== ACTIVE_TRACK_ID) return null;
  try {
    const line = racingLineFor(PROFILE_RACING_LINE[vehicle], vehicle);
    const plan = planCheckFor(vehicle, line);
    if (plan?.ok) return Math.round(plan.physicsLapS * 1000);
    const pace = ownPaceFor(getTrackData(), vehicle, line);
    if (!pace) return null;
    let s = 0;
    for (const v of pace.expected) s += pace.ds / Math.max(5, v);
    return Math.round(s * PACE_TO_LAP * 1000);
  } catch {
    // A circuit whose plan can't be worked out has no AI lap to offer
    return null;
  }
}
