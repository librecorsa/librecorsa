/**
 * Recording a camera's path: the free camera is flown while the replay plays, and the camera follows the same path later
 * (spline.ts). A point every second of the replay's time, so its density doesn't depend on the replay's speed, and
 * nothing while it is paused. Ported from CamTool 3's core/recorder.lua (GPL v3, see types.ts).
 */
import { normalizeAngle } from "./angles";
import type { CamToolSpline } from "./types";

/** Seconds of the replay between points */
export const RECORD_PERIOD_S = 1;

export interface PathSample {
  /** Where the followed car is round the lap (0..1) */
  trackPos: number;
  x: number;
  y: number;
  z: number;
  pitch: number;
  roll: number;
  heading: number;
}

export class PathRecorder {
  private clock = 0;

  constructor(
    readonly spline: CamToolSpline,
    /** On the replay's own list a position is a moment, which never wraps */
    private readonly alongReplay = false
  ) {}

  get points(): number {
    return this.spline.the_x.length;
  }

  /** One frame; `replayDt`: the replay's time that went by (s). True when it wrote a point */
  feed(sample: PathSample, replayDt: number): boolean {
    if (!(replayDt > 0)) return false;
    this.clock += replayDt;
    if (this.clock <= RECORD_PERIOD_S) return false;
    this.clock = 0;
    const { spline } = this;
    const n = spline.the_x.length;
    let x = sample.trackPos;
    // Past the start line the path runs on beyond 1, never back to 0
    if (n > 0 && !this.alongReplay && Math.abs(x - spline.the_x[n - 1]) > Math.abs(x + 1 - spline.the_x[n - 1])) x += 1;
    spline.the_x.push(x);
    spline.loc_x.push(sample.x);
    spline.loc_y.push(sample.y);
    spline.loc_z.push(sample.z);
    spline.rot_x.push(sample.pitch);
    spline.rot_y.push(sample.roll);
    // The heading carries on from the last one, so the path turns through ±π without a jump
    spline.rot_z.push(n > 0 ? normalizeAngle(spline.rot_z[n - 1], sample.heading) : sample.heading);
    return true;
  }
}
