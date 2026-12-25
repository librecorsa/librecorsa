/**
 * What a lap V4 drives is timed and recorded by: the pose V4 published, at that pose's own sim time.
 *
 * The drawn car is that pose carried ahead to the frame's time (v4-session-adapter.ts `drawnPose`, up to 50 ms and
 * different every frame), and the HUD frame's clock is another moment's again. A place and a time of different moments
 * put tens of ms into the lap time, and leaps into the recorded positions that the board refuses ("Positions imply a
 * speed above 420 km/h").
 */
import * as THREE from "three";
import { createTrackSampleBuffer, type TrackProjectionResult } from "./track-data";

/** The V4 session as a lap is read from it (`V4PlaySession`) */
export interface V4LapSource {
  readonly pose: { readonly valid: boolean; readonly pos: ArrayLike<number>; readonly quat: ArrayLike<number> } | null;
  /** The sim's clock at `pose` (s); NaN when the frame has none */
  readonly poseTimeS: number;
  timeOnLap(reading: Float64Array): void;
}

/** The circuit's line, to find the pose's distance along the lap on */
export interface V4LapLine {
  projectWorldToTrackInto?(x: number, z: number, out: TrackProjectionResult, hintS?: number): unknown;
}

export class V4LapReading {
  /** The published pose of the last reading */
  readonly position = new THREE.Vector3();
  readonly quaternion = new THREE.Quaternion();
  /** Its distance along the lap (m) */
  distanceM = 0;
  /** A reading has been taken */
  has = false;
  /** [0] the sim's clock (s; NaN: none this frame), [1] the distance along the lap (m) */
  private readonly reading = new Float64Array(2);
  private readonly at: TrackProjectionResult = { sample: createTrackSampleBuffer(), s: 0, lateralOffset: 0, distSq: 0 };

  /**
   * Each drawn frame, after `drawnPose()` gave true and before `placeOnLap`: reads the published pose and hands its
   * time and place to the lap clock. False when the frame has no pose of a known time (the clock takes nothing, and the
   * last reading stays). `hintS`: about where on the lap it is
   */
  take(v4: V4LapSource, line: V4LapLine, hintS: number): boolean {
    const pose = v4.pose;
    const timeS = v4.poseTimeS;
    const ok = pose !== null && pose.valid && Number.isFinite(timeS) && line.projectWorldToTrackInto !== undefined;
    this.reading[0] = ok ? timeS : NaN;
    if (ok) {
      const p = pose.pos;
      const q = pose.quat;
      this.position.set(p[0], p[1], p[2]);
      this.quaternion.set(q[0], q[1], q[2], q[3]);
      line.projectWorldToTrackInto!(p[0], p[2], this.at, hintS);
      this.distanceM = this.at.s;
      this.reading[1] = this.at.s;
      this.has = true;
    }
    v4.timeOnLap(this.reading);
    return ok;
  }
}
