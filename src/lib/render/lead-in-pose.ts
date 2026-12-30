/**
 * Where a flying lap's lead-in draws the car (lib/sim/lead-in.ts): the sim holds it at the lap's start, and it is drawn
 * that much of the road further back, riding and pointing as it does at the start. At 0 m back the pose is the sim's own,
 * unchanged, so the drive joins it without a jump.
 */
import * as THREE from "three";
import { createGroundHit, type GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";
import { aiLineOffsetM } from "@/lib/sim/speed-profile";
import type { RacingLineId, TrackSamplePoint } from "@/types/f1";

/** What the car is offset from the racing line at the start (a start pose off it) is let go of over this far back (m) */
const OFFSET_FADE_M = 60;
/** The road's heading is read across this much of the line, each way (m) */
const HEADING_HALF_M = 3;
/** The car stays this far inside the road's edges (m) */
const EDGE_MARGIN_M = 1.2;

export interface LineTrack {
  totalLengthM: number;
  getSampleAtDistance(s: number): TrackSamplePoint;
}

/** A place on the racing line: where it is and how a car driving it there is turned */
class LineFrame {
  readonly position = new THREE.Vector3();
  readonly rotation = new THREE.Quaternion();
}

/** Where a car on a line across the road is and how it is turned there: for cars drawn on the road that nothing drives */
export class LinePlacer {
  private readonly ahead = new THREE.Vector3();
  private readonly behind = new THREE.Vector3();
  private readonly x = new THREE.Vector3();
  private readonly y = new THREE.Vector3();
  private readonly z = new THREE.Vector3();
  private readonly basis = new THREE.Matrix4();

  constructor(private readonly track: LineTrack, private readonly offsetM: (sample: TrackSamplePoint, s: number) => number) {}

  /** The point of the line `s` metres along, kept inside the road's edges; hands back the road there */
  pointAt(s: number, out: THREE.Vector3): TrackSamplePoint {
    const L = this.track.totalLengthM;
    const at = ((s % L) + L) % L;
    const sample = this.track.getSampleAtDistance(at);
    const edge = Math.max(0, sample.width / 2 - EDGE_MARGIN_M);
    const off = Math.min(edge, Math.max(-edge, this.offsetM(sample, at)));
    out.copy(sample.position).addScaledVector(sample.binormal, off);
    return sample;
  }

  frameAt(s: number, position: THREE.Vector3, rotation: THREE.Quaternion): void {
    const sample = this.pointAt(s, position);
    this.pointAt(s + HEADING_HALF_M, this.ahead);
    this.pointAt(s - HEADING_HALF_M, this.behind);
    this.z.copy(this.ahead).sub(this.behind).normalize();
    this.x.copy(sample.normal).cross(this.z).normalize();
    this.y.copy(this.z).cross(this.x);
    rotation.setFromRotationMatrix(this.basis.makeBasis(this.x, this.y, this.z));
  }
}

export class LeadInPose {
  private placer: LinePlacer | null = null;
  private startS = 0;
  private readonly at = new LineFrame();
  private readonly start = new LineFrame();
  private readonly local = new THREE.Vector3();
  private readonly startInverse = new THREE.Quaternion();
  private readonly relative = new THREE.Quaternion();
  private readonly square = new THREE.Quaternion();
  private readonly hit = createGroundHit();
  /** How the last `apply` turned the sim's pose: its velocity turns the same way */
  readonly turn = new THREE.Quaternion();

  /** The car is held `startS` m along the lap, on `line` */
  begin(track: LineTrack, startS: number, line: RacingLineId): void {
    this.placer = new LinePlacer(track, (sample) => aiLineOffsetM(sample, line));
    this.startS = startS;
    this.placer.frameAt(startS, this.start.position, this.start.rotation);
    this.startInverse.copy(this.start.rotation).invert();
  }

  /** Moves the sim's pose (`position`, `rotation`, both written) `backM` back along the line */
  apply(position: THREE.Vector3, rotation: THREE.Quaternion, backM: number, ground: GroundQuery | null): void {
    this.turn.identity();
    if (this.placer === null || !(backM > 0)) return;
    this.placer.frameAt(this.startS - backM, this.at.position, this.at.rotation);
    // The sim's pose as the line at the start sees it: across, up and along, and how it is turned
    this.local.copy(position).sub(this.start.position).applyQuaternion(this.startInverse);
    this.relative.copy(this.startInverse).multiply(rotation);
    const near = Math.max(0, 1 - backM / OFFSET_FADE_M);
    const keep = near * near * (3 - 2 * near);
    this.local.x *= keep;
    this.local.z *= keep;
    // (turned off the road's heading by less and less further back; square to the road from there)
    this.relative.slerp(this.square.identity(), 1 - keep);
    this.turn.copy(rotation).invert();
    // The height above the road where the sim has the car, kept over the road as it lies further back
    let above = NaN;
    if (ground !== null && ground.query(position.x, position.z, position.y + 1, this.hit)) above = position.y - this.hit.height;
    position.copy(this.local).applyQuaternion(this.at.rotation).add(this.at.position);
    if (ground !== null && Number.isFinite(above) && ground.query(position.x, position.z, position.y + 2, this.hit)) position.y = this.hit.height + above;
    rotation.copy(this.at.rotation).multiply(this.relative);
    this.turn.premultiply(rotation);
  }
}
