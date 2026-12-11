/**
 * A circuit's AI laps, driven in this process on a circuit's own track data and model (a package's, which
 * scripts/ai/check-lines.ts can't read: it reads public/tracks/<id>/), as check-lines.ts drives them: a flying lap per
 * car on its plan, on the full physics (scripts/ai/lib/physics-lap.ts), judged clean as the game's circuits' checks
 * are. A car whose plan lap isn't clean is driven again on its own driver, the careful way the game's AI takes where it
 * has no checked plan: whether the AI can lap the circuit at all.
 */
import type * as THREE from "three";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "../../../src/lib/track-data";
import { aiLineOffsetM } from "../../../src/lib/sim/speed-profile";
import { aiTrackFor } from "../../../src/lib/sim/ai/ai-track";
import type { RacingLineId, VehicleModelId } from "../../../src/types/f1";
import { physicsLap, physicsLapLine } from "../../ai/lib/physics-lap";
import { isCleanLap } from "../../ai/lib/line-judging";
import { AI_CHECK_CARS, type AiLineCheck } from "./circuit-build";

/** A car's laps: on its plan, and on its own driver when the plan lap wasn't clean */
export interface AiLaps extends AiLineCheck {
  /** Its own driver's lap, when it was driven: whether it was clean, and its time */
  own?: { ok: boolean; lapS: number; wallHits: number; offTrackFrames: number };
}

/** The plan grip check-lines.ts checks at */
const GRIP = 0.95;

/** Each car's laps of the circuit `raw` (its model `root`), as `trackId` */
export function aiLapsOn(trackId: string, raw: RawTrackJson, root: THREE.Object3D, cars: readonly VehicleModelId[] = AI_CHECK_CARS): AiLaps[] {
  setActiveTrack(trackId, raw);
  const track = getActiveTrackData(1200);
  const t = aiTrackFor(track);
  const lines = new Map<RacingLineId, Float64Array>();
  const offsetsOf = (line: RacingLineId) => {
    let o = lines.get(line);
    if (!o) {
      o = new Float64Array(t.n);
      for (let i = 0; i < t.n; i++) o[i] = aiLineOffsetM(track.getSampleAtDistance(i * t.ds), line);
      lines.set(line, o);
    }
    return o;
  };
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  return cars.map((car) => {
    const line = physicsLapLine(car, track);
    const offsets = offsetsOf(line);
    const lap = physicsLap(track, root, car, offsets, GRIP, undefined, { line });
    const out: AiLaps = {
      car,
      line,
      ok: isCleanLap(lap, 3),
      physicsLapS: r3(lap.lapS),
      planLapS: r3(lap.plan.lapS),
      wallHits: lap.wallHits,
      offTrackFrames: lap.offTrackFrames,
      maxErrM: r3(lap.maxErrM),
    };
    if (!out.ok) {
      const own = physicsLap(track, root, car, offsets, GRIP, undefined, { plan: false, line });
      out.own = { ok: isCleanLap(own, 3), lapS: r3(own.lapS), wallHits: own.wallHits, offTrackFrames: own.offTrackFrames };
    }
    return out;
  });
}
