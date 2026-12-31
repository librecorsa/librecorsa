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
 * V4 itself only knows the pit lane by the ground: two wheels on its surface, and nothing is off the track. Between the
 * lap's edge and the lane, the pit roads' ground is run-off (track-colliders.ts, the margin), so a car coming out of the
 * pits, or turning in, was off the track for 5 to 40 m of nearly every circuit's pit roads: its lap deleted with a
 * message, and in a race every stop judged. `judgeOff` puts the TS car's rules on V4's flag (F12026CarSim
 * `updateTelemetry`): in the lane, and on its road out after a visit, the car is not off the track; on the entry road
 * the verdict waits until the car is in the lane (nothing) or back on the lap (deleted, as any excursion).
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
export type V4PitLaneModel = Pick<PitLaneModel, "nearEntry" | "locate" | "turnsIn" | "trackSAt" | "limitStartM" | "limitEndM" | "onEntryRoad" | "nearestLaneM" | "corridorM">;

/** A held pit-entry excursion judged on the way back to the lap: the off-track flag stays up this long (s), so race control sees it */
const ENTRY_VERDICT_S = 0.25;
/** V4's surface codes of the lap's own ground (abi.ts): road and kerb */
const onLapGround = (code: number): boolean => code === 0 || code === 1;

/** V4's car this frame, for `judgeOff`: where `follow` was given it, and what V4 says of its wheels */
export interface V4PitRoadFrame {
  /** V4's own flag: all four wheels past the edge, with fewer than two on the pit lane's surface */
  offTrack: boolean;
  /** V4's surface code under each wheel (`CarPoseFrame.surface_codes`) */
  surfaceCodes: ArrayLike<number> | null | undefined;
  lapCount: number;
  /** Strict limits (any off is a deleted lap); else race control judges, and it holds its own verdicts */
  strict: boolean;
  dtS: number;
}

export class V4PitLane {
  private lane: V4PitLaneModel | null = null;
  private tracker: PitLaneTracker | null = null;
  /** The next followed frame takes the TS car's in-or-out of the lane (the first, and the first after a respawn) */
  private seed = true;
  /** The car was just put down in the lane: it is in it wherever it is along it (the tracker's `anywhere`) */
  private rejoin = false;
  private state: V4PitLaneState | null = null;
  private s = 0;
  private x = 0;
  private z = 0;
  private roadS = 0;
  private lateralM = 0;
  private offRoadM = 0;
  /** The car has been in the lane and is not back on the lap yet */
  private visit = false;
  /** Off the track on the entry road, before the lane: the verdict waits */
  private entryHeld = false;
  private entryVerdictS = 0;
  /** A held excursion was judged this lap: the next one on it is judged at once, as any other */
  private entryJudged = false;
  private lapCount = NaN;

  /** V4's car in the lane (its place along it), or null: on the road, or no lane here */
  get pitLane(): V4PitLaneState | null {
    return this.state;
  }

  /** V4's car's place on the lap: in the lane, the lane's (`PitLaneSpot.trackS`); else the road's, as given */
  get lapS(): number {
    return this.s;
  }

  /** In the lane, or on its road out after a visit: race control judges nothing there (`limitsJudged`) */
  get onPitRoad(): boolean {
    return this.state !== null || (this.visit && this.besideLane());
  }

  /** V4's car starts over where the TS car was put: its next followed frame takes the TS car's in-or-out of the lane */
  respawned(): void {
    this.tracker?.reset();
    this.state = null;
    this.seed = true;
    this.rejoin = false;
    this.visit = false;
    this.entryHeld = this.entryJudged = false;
    this.entryVerdictS = 0;
  }

  /**
   * V4's car as drawn this frame: at `x`, `z` in the world, `lapS` along the lap on the road's projection, `lateralM`
   * off the road's centre on a road `roadWidthM` wide. `tsInLane`: the TS car is in the lane, read only on the frame
   * after a respawn, where the two cars are at one place
   */
  follow(lane: V4PitLaneModel | null | undefined, x: number, z: number, lapS: number, lateralM: number, roadWidthM: number, tsInLane: boolean): void {
    this.s = lapS;
    this.x = x;
    this.z = z;
    this.roadS = lapS;
    this.lateralM = lateralM;
    this.offRoadM = Math.abs(lateralM) - roadWidthM / 2;
    if (!lane) {
      this.lane = null;
      this.tracker = null;
      this.state = null;
      this.visit = this.entryHeld = false;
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
    const offRoadM = this.offRoadM;
    const rejoin = this.rejoin;
    this.rejoin = false;
    if (tr.spot || (offRoadM > 0.5 && (rejoin || lane.nearEntry(lapS)))) tr.update(x, z, offRoadM, lapS, rejoin);
    const spot = tr.spot;
    if (spot) {
      this.s = spot.trackS;
      // (a new object each frame, as the TS car's telemetry has: nothing that kept last frame's sees it change)
      this.state = { laneM: spot.laneM, offsetM: spot.offsetM, inLimitZone: spot.inLimitZone };
      this.visit = true;
    } else this.state = null;
  }

  /** Within the lane's corridor, anywhere along the stored lane (which runs on to where it is on the lap's road) */
  private besideLane(): boolean {
    const lane = this.lane;
    return lane !== null && Math.abs(lane.nearestLaneM(this.x, this.z).offsetM) <= lane.corridorM;
  }

  /** Whether the car `follow` was given is off the track, with the pit roads' rules on V4's flag. Once a frame, after `follow` */
  judgeOff(f: V4PitRoadFrame): boolean {
    const lane = this.lane;
    if (!lane) return f.offTrack;
    if (f.lapCount !== this.lapCount) {
      this.lapCount = f.lapCount;
      this.entryJudged = false;
    }
    const inLane = this.state !== null;
    let onLap = false;
    if (!inLane && !f.offTrack && f.surfaceCodes) for (let i = 0; i < 4 && !onLap; i++) onLap = onLapGround(f.surfaceCodes[i]);
    // Back on the lap once its middle is: with a wheel over the pit road's line it is still coming out, or turning in
    onLap = onLap && this.offRoadM <= 0;
    if (onLap) this.visit = false;
    let off = f.offTrack && !inLane && !(this.visit && this.besideLane());
    if (this.entryVerdictS > 0) {
      this.entryVerdictS = Math.max(0, this.entryVerdictS - Math.max(0, f.dtS));
      off = true;
    }
    if (!f.strict) {
      this.entryHeld = false;
      return off;
    }
    if (off && !this.entryJudged && lane.onEntryRoad(this.x, this.z, this.roadS, this.lateralM)) {
      this.entryHeld = true;
      return false;
    }
    if (this.entryHeld) {
      // (V4's flag is down on the lane's surface too: neither in the lane nor on the lap yet, the verdict goes on waiting)
      if (!inLane && !f.offTrack && !onLap) return off;
      this.entryHeld = false;
      if (!inLane && onLap) {
        this.entryVerdictS = ENTRY_VERDICT_S;
        this.entryJudged = true;
        return true;
      }
    }
    return off;
  }
}
