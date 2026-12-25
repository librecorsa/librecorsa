/**
 * The V4 car against the pit lane, while V4 draws the player's car (`?sim=` only). The TS car keeps stepping under V4
 * on the same inputs, a shadow that soon leaves V4's line, and it follows the pit lane for itself
 * (F12026CarSim `followPitLane`). The pit stop must judge the car that is driven: with the shadow's lane, a shadow that
 * rolled into the pit lane held V4's car to the pit limit on the open track, and a V4 car in the lane went unlimited.
 * So V4's drawn pose is followed here the same way, with the same tracker (pit-lane.ts `PitLaneTracker`): a car joins
 * the lane only off the road near its entry (or anywhere along it just after being put down in it), stays in it while
 * it is inside the lane's corridor, and in it its place on the lap is the lane's.
 *
 * Where V4's car starts over (a respawn: a reset, a tow, a flashback) it is put where the TS car was put, so its first
 * drawn frame after that takes the TS car's in-or-out of the lane there, as the TS car takes its own from the place it
 * was put (`afterPlacement`'s `pitRejoin`).
 *
 * Worker-safe: no DOM, no three.js.
 */

import { PitLaneTracker, type PitLaneModel } from "./sim/pit/pit-lane";

/** What the pit stop reads of a car in the lane (pit-stop.ts `PitFrame.lane`, the TS car's `telemetry.pitLane`) */
export interface V4PitLaneState {
  laneM: number;
  offsetM: number;
  inLimitZone: boolean;
}

/** The lane's part of the tracker's model this needs (all of `PitLaneModel` in the game) */
export type V4PitLaneModel = Pick<PitLaneModel, "nearEntry" | "locate" | "turnsIn" | "trackSAt" | "limitStartM" | "limitEndM">;

export class V4PitLane {
  private lane: V4PitLaneModel | null = null;
  private tracker: PitLaneTracker | null = null;
  /** The next followed frame takes the TS car's in-or-out of the lane (the first, and the first after a respawn) */
  private seed = true;
  /** The car was just put down in the lane: it is in it wherever it is along it (the tracker's `anywhere`) */
  private rejoin = false;
  private state: V4PitLaneState | null = null;
  private s = 0;

  /** V4's car in the lane (its place along it), or null: on the road, or no lane here */
  get pitLane(): V4PitLaneState | null {
    return this.state;
  }

  /** V4's car's place on the lap: in the lane, the lane's (`PitLaneSpot.trackS`); else the road's, as given */
  get lapS(): number {
    return this.s;
  }

  /** V4's car starts over where the TS car was put: its next followed frame takes the TS car's in-or-out of the lane */
  respawned(): void {
    this.tracker?.reset();
    this.state = null;
    this.seed = true;
    this.rejoin = false;
  }

  /**
   * V4's car as drawn this frame: at `x`, `z` in the world, `lapS` along the lap on the road's projection, `lateralM`
   * off the road's centre on a road `roadWidthM` wide. `tsInLane`: the TS car is in the lane, read only on the frame
   * after a respawn, where the two cars are at one place
   */
  follow(lane: V4PitLaneModel | null | undefined, x: number, z: number, lapS: number, lateralM: number, roadWidthM: number, tsInLane: boolean): void {
    this.s = lapS;
    if (!lane) {
      this.lane = null;
      this.tracker = null;
      this.state = null;
      return;
    }
    if (lane !== this.lane || !this.tracker) {
      this.lane = lane;
      this.tracker = new PitLaneTracker(lane as PitLaneModel);
    }
    if (this.seed) {
      this.seed = false;
      this.rejoin = tsInLane;
    }
    const tr = this.tracker;
    const offRoadM = Math.abs(lateralM) - roadWidthM / 2;
    const rejoin = this.rejoin;
    this.rejoin = false;
    if (tr.spot || (offRoadM > 0.5 && (rejoin || lane.nearEntry(lapS)))) tr.update(x, z, offRoadM, lapS, rejoin);
    const spot = tr.spot;
    if (spot) {
      this.s = spot.trackS;
      // (a new object each frame, as the TS car's telemetry has: nothing that kept last frame's sees it change)
      this.state = { laneM: spot.laneM, offsetM: spot.offsetM, inLimitZone: spot.inLimitZone };
    } else this.state = null;
  }
}
