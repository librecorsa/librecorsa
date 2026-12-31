/**
 * The last door before V4: a place that isn't all numbers is never sent. V4 refuses one ("x: not a finite number"),
 * and the page then says the physics stopped working.
 */
import type { BuiltTrackData } from "@/lib/track-data";
import type { SpawnPose } from "./sim/transport/v4-transport";

export type PlaceRoad = Pick<BuiltTrackData, "projectWorldToTrack" | "getSampleAtDistance" | "spawnGrid">;
/** Where a car last was (not numbers: nowhere yet) */
export type GoodPlace = { x: number; y: number; z: number };

export class V4PlaceDoor {
  private said = false;

  constructor(private readonly log: Pick<Console, "warn">) {}

  /**
   * `at` where it is all numbers. Else, at a standstill, the middle of the road nearest `good`, where the car last was;
   * the first grid spot with none. Said once in the console
   */
  through(at: SpawnPose, good: GoodPlace, road: PlaceRoad | null): SpawnPose {
    if (Number.isFinite(at.x + at.y + at.z + at.yawRad + at.speedMs)) return at;
    if (!this.said) {
      this.said = true;
      this.log.warn(`[sim] V4: a car's place was not a number (${at.x}, ${at.y}, ${at.z}, heading ${at.yawRad}, ${at.speedMs} m/s); it goes to the road instead`);
    }
    const known = Number.isFinite(good.x + good.y + good.z);
    if (!road) return { x: known ? good.x : 0, y: known ? good.y : 0, z: known ? good.z : 0, yawRad: 0, speedMs: 0 };
    if (!known) {
      const grid = road.spawnGrid[0];
      return { x: grid.position[0], y: grid.position[1], z: grid.position[2], yawRad: grid.yawRad, speedMs: 0 };
    }
    const sample = road.getSampleAtDistance(road.projectWorldToTrack(good.x, good.z).s);
    return { x: sample.position.x, y: sample.position.y, z: sample.position.z, yawRad: Math.atan2(sample.tangent.x, sample.tangent.z), speedMs: 0 };
  }
}
