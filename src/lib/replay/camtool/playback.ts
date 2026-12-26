/**
 * One frame of playback: a camera document plus where the car is, turned into where the camera stands, what it looks at
 * and what it is focused on. Ported from CamTool 3's core/playback.lua (GPL v3, see types.ts); its mouse look is left
 * out, LibreCorsa having its own free camera.
 *
 * Positions in and out are in CamTool space (Z up); the look and up vectors out are in the world's (Y up).
 */
import { aimAt, blendAngles, combineAim, lookVector, type HeadingPitch } from "./angles";
import { isOn } from "./data";
import { activeCameraIndex, evaluateAll, isLastCamera, queryPosition } from "./evaluate";
import { depthOfFieldFactor, distance, shouldRefocus } from "./focus";
import { MOMENTUM_WINDOW, panMomentum, rotationShake, trackingShake } from "./shake";
import { hasPath, mixPath, pathPosition, samplePath } from "./spline";
import { History, trackingTarget } from "./tracking";
import type { CamToolDocument, CamToolListName, CamToolMode, CamToolValues, CamToolVec3 } from "./types";

export interface PlaybackOptions {
  /** Which of the document's two camera lists plays */
  list: CamToolListName;
  /** The camera that spans the start line reads its keyframes a lap back whether or not they are stored so (CamTool 2) */
  legacyLastCamera: boolean;
  /** Start the aim's history from the world's origin (CamTool 2) */
  legacyZeroFill: boolean;
  /**
   * Keep the aim's lead and the pan speed by replay time, not by frame, so a shot looks the same at any frame rate, and
   * holds still while the replay is paused (see tracking.ts). Off: frame by frame, as CamTool does
   */
  byTime: boolean;
}

const DEFAULTS: PlaybackOptions = { list: "pos", legacyLastCamera: true, legacyZeroFill: false, byTime: true };

export interface PlaybackInput {
  /** The car's place on the lap, 0..1 */
  trackPos: number;
  /** The replay's position in frames, and how long one lasts (ms): what the `time` list plays on */
  replayPos?: number;
  frameMs?: number;
  inPitLane?: boolean;
  /** The followed car, in CamTool space */
  car: Readonly<CamToolVec3>;
  /** The car the keyframes' mix swings the aim towards, and which one it is */
  extraCar?: Readonly<CamToolVec3> | null;
  extraCarId?: unknown;
  /** The replay's speed, 1 at normal */
  replayRate: number;
  /** Replay seconds since the last frame (0 while it is paused) */
  dt: number;
  /** The replay's position in seconds: what the shake runs on */
  clock: number;
  /** The view's own angles and focus, for a camera that starts without any */
  seedHeading?: number;
  seedPitch?: number;
  seedFocusM?: number;
}

export interface PlaybackOutput {
  /** A camera is on air and has a place to stand */
  active: boolean;
  /** Index of the camera on air in its list, -1 for none */
  camera: number;
  /** It hands the view to one of the game's own cameras */
  specificCam: number | string | null;
  position: CamToolVec3;
  heading: number;
  pitch: number;
  roll: number;
  look: CamToolVec3;
  up: CamToolVec3;
  /** Vertical field of view (degrees), null when the camera does not set one */
  fovDeg: number | null;
  /** Where it is focused (m) and whether depth of field is on, null when it sets neither */
  focusM: number | null;
  focusFactor: number;
}

const pick = (keyframed: number | null | undefined, cameraLevel: number | null | undefined, fallback: number) => keyframed ?? cameraLevel ?? fallback;

/** Plays one document for one view: it holds what a camera carries from frame to frame */
export class CamToolPlayback {
  readonly options: PlaybackOptions;
  readonly out: PlaybackOutput = {
    active: false,
    camera: -1,
    specificCam: null,
    position: { x: 0, y: 0, z: 0 },
    heading: 0,
    pitch: 0,
    roll: 0,
    look: { x: 0, y: 0, z: 1 },
    up: { x: 0, y: 1, z: 0 },
    fovDeg: null,
    focusM: null,
    focusFactor: 0,
  };
  private car!: History;
  private extra!: History;
  private headings!: History;
  private extraCarId: unknown = null;
  private haveAim = false;
  private heading = 0;
  private pitch = 0;
  private momentum = 0;
  private focusM = 0;
  // Per-frame scratch
  private readonly values: CamToolValues = {};
  private readonly target: CamToolVec3 = { x: 0, y: 0, z: 0 };
  private readonly mean: CamToolVec3 = { x: 0, y: 0, z: 0 };
  private readonly aim: HeadingPitch = { heading: 0, pitch: 0 };
  private readonly extraAim: HeadingPitch = { heading: 0, pitch: 0 };

  constructor(options: Partial<PlaybackOptions> = {}) {
    this.options = { ...DEFAULTS, ...options };
    this.reset();
  }

  /** Play by the document's own maths, and start over */
  setMode(mode: CamToolMode): void {
    this.options.legacyLastCamera = mode !== "fixed";
    this.reset();
  }

  /** Start over: the aim, the car's recent past and the pan speed */
  reset(): void {
    const seconds = this.options.byTime;
    this.car = new History({ seconds, zeroFill: this.options.legacyZeroFill });
    this.extra = new History({ seconds });
    this.headings = new History({ seconds, size: MOMENTUM_WINDOW, skipLatest: true });
    this.haveAim = false;
    this.momentum = 0;
  }

  /** The car jumped: forget where it was, which is about a stretch of track it has left. The camera keeps its aim */
  jumped(): void {
    if (this.options.legacyZeroFill) this.car = new History({ seconds: this.options.byTime });
    else this.car.clear();
    this.extra.clear();
    this.headings.clear();
    this.momentum = 0;
  }

  /** Work out one frame; the result is reused between frames */
  frame(doc: CamToolDocument, input: PlaybackInput): PlaybackOutput {
    const { out, options } = this;
    out.active = false;
    out.camera = -1;
    out.specificCam = null;
    out.fovDeg = null;
    out.focusM = null;
    out.focusFactor = 0;

    const pos = options.list === "time" ? input.replayPos : input.trackPos;
    if (pos === undefined) return out;
    const cameras = doc[options.list];
    let index = activeCameraIndex(cameras, pos);
    if (input.inPitLane) {
      const pit = activeCameraIndex(cameras, pos, true);
      if (pit >= 0) index = pit;
    }
    out.camera = index;
    if (index < 0) return out;
    const camera = cameras[index];
    out.specificCam = camera.camera_use_specific_cam ?? null;

    // Last of its own kind, a pit camera among the pit cameras: CamTool 3's reading, where CamTool 2 asks if the car pits
    const last = isLastCamera(cameras, index, Boolean(camera.camera_pit));
    const v = evaluateAll(camera, queryPosition(pos, camera, last, cameras.length, options.legacyLastCamera), this.values);

    // The camera's angles as the last frame left them
    if (!this.haveAim) {
      this.heading = input.seedHeading ?? 0;
      this.pitch = input.seedPitch ?? 0;
      if (input.seedFocusM !== undefined) this.focusM = input.seedFocusM;
      this.haveAim = true;
    }
    const currentHeading = this.heading;
    const currentPitch = this.pitch;

    // The recorded path, read at its own position
    let path: ReturnType<typeof samplePath> = null;
    let affectHeading = 0;
    let affectPitch = 0;
    let px = v.loc_x ?? null;
    let py = v.loc_y ?? null;
    let pz = v.loc_z ?? null;
    if (hasPath(camera)) {
      let along = pick(v.spline_offset_spline, camera.spline_offset_spline, 0);
      // Stored in seconds for the `time` list, where the path runs in frames
      if (options.list === "time") along = input.frameMs ? (along * 1000) / input.frameMs : 0;
      const query = pathPosition(pos, camera.spline.the_x, pick(v.spline_speed, camera.spline_speed, 1), along, options.list);
      path = samplePath(camera, query, pick(v.spline_offset_loc_x, camera.spline_offset_loc_x, 0), pick(v.spline_offset_loc_z, camera.spline_offset_loc_z, 0));
      if (path) {
        const affectXY = pick(v.spline_affect_loc_xy, camera.spline_affect_loc_xy, 0);
        px = mixPath(px, path.x, affectXY);
        py = mixPath(py, path.y, affectXY);
        pz = mixPath(pz, path.z, pick(v.spline_affect_loc_z, camera.spline_affect_loc_z, 0));
        affectHeading = camera.spline_affect_heading ?? 0;
        affectPitch = camera.spline_affect_pitch ?? 0;
        const headingOffset = pick(v.spline_offset_heading, camera.spline_offset_heading, 0);
        if (path.heading !== null) path.heading += headingOffset;
        // Turning the path away from its recorded heading flattens its pitch, as in CamTool 2
        if (path.pitch !== null) path.pitch = path.pitch * Math.sin(headingOffset + Math.PI / 2) + pick(v.spline_offset_pitch, camera.spline_offset_pitch, 0);
      }
    }

    // Another extra car is another past
    if (input.extraCarId !== this.extraCarId) {
      this.extraCarId = input.extraCarId;
      this.extra.clear();
    }
    const extraCar = input.extraCar ?? null;
    const mix = pick(v.tracking_mix, camera.tracking_mix, 0);

    // rot_x is the pitch, rot_y the roll, rot_z the heading
    const rotStrength = pick(v.transform_rot_strength, camera.transform_rot_strength, 1);
    const transformHeading = v.rot_z != null ? blendAngles(currentHeading, v.rot_z, rotStrength) : null;
    const transformPitch = v.rot_x != null ? blendAngles(currentPitch, v.rot_x, rotStrength) : null;

    let aimHeading: number | null = null;
    let aimPitch: number | null = null;
    // The aim at the car before the camera's own offsets, which is the one the focus goes by
    let carHeading: number | null = null;
    let headingStrength = 0;
    let pitchStrength = 0;
    // A history kept in replay time leads by the same distance at any replay speed already
    const leadRate = options.byTime ? 1 : input.replayRate;
    if (px !== null && py !== null && pz !== null) {
      const { car } = input;
      this.car.push(car.x, car.y, car.z, input.dt);
      if (extraCar) this.extra.push(extraCar.x, extraCar.y, extraCar.z, input.dt);

      const offset = pick(v.tracking_offset, camera.tracking_offset, 0);
      const wobble = trackingShake(camera.camera_offset_shake_strength ?? 0, input.clock, this.momentum);
      const { target } = this;
      trackingTarget(this.car, offset, leadRate, wobble, target);
      aimAt(px, py, pz, target.x, target.y, target.z, this.aim);
      aimHeading = this.aim.heading;
      aimPitch = this.aim.pitch;
      if (mix > 0 && extraCar) {
        trackingTarget(this.extra, offset, leadRate, wobble, target);
        aimAt(px, py, pz, target.x, target.y, target.z, this.extraAim);
        aimHeading = blendAngles(aimHeading, this.extraAim.heading, mix);
        aimPitch = aimPitch * (1 - mix) + this.extraAim.pitch * mix;
      }
      carHeading = aimHeading;
      aimHeading += pick(v.tracking_offset_heading, camera.tracking_offset_heading, 0);
      aimPitch += pick(v.tracking_offset_pitch, camera.tracking_offset_pitch, 0);
      headingStrength = pick(v.tracking_strength_heading, camera.tracking_strength_heading, 0);
      pitchStrength = pick(v.tracking_strength_pitch, camera.tracking_strength_pitch, 0);
    }

    let heading = combineAim(currentHeading, transformHeading, aimHeading, headingStrength, path?.heading, affectHeading);
    let pitch = combineAim(currentPitch, transformPitch, aimPitch, pitchStrength, path?.pitch, affectPitch);

    // The shake rides on top, stronger the faster the camera has been panning
    const { mean } = this;
    this.momentum = this.headings.average(mean) ? panMomentum(this.heading, mean.x) : 0;
    const shake = rotationShake(pick(v.camera_shake_strength, camera.camera_shake_strength, 0), input.clock, this.momentum, input.replayRate);
    heading += shake.heading;
    pitch += shake.pitch;
    this.heading = heading;
    this.pitch = pitch;
    this.headings.push(heading, 0, 0, input.dt);

    out.heading = heading;
    out.pitch = pitch;
    const look = lookVector(heading, pitch, out.look);
    out.roll = v.rot_y ?? 0;
    upVector(look, out.roll, out.up);

    if (v.camera_fov != null && v.camera_fov > 0 && v.camera_fov < 180) out.fovDeg = v.camera_fov;

    if (px !== null && py !== null && pz !== null) {
      out.active = true;
      out.position.x = px;
      out.position.y = py;
      out.position.z = pz;

      if (isOn(camera.camera_use_tracking_point)) {
        if (carHeading === null || shouldRefocus(currentHeading, carHeading)) {
          const { car } = input;
          this.focusM = distance(px, py, pz, car.x, car.y, car.z);
          // Two cars in the shot: the nearer one, so that one of them is sharp
          if (mix !== 0 && extraCar) this.focusM = Math.min(this.focusM, distance(px, py, pz, extraCar.x, extraCar.y, extraCar.z));
        }
        out.focusM = this.focusM;
      } else if (v.camera_focus_point != null) {
        this.focusM = v.camera_focus_point;
        out.focusM = this.focusM;
      }
      if (out.focusM !== null) out.focusFactor = depthOfFieldFactor(out.focusM);
    }
    return out;
  }
}

/** The up vector of a camera with this look and roll (world space, Y up) */
function upVector(look: Readonly<CamToolVec3>, roll: number, out: CamToolVec3): void {
  out.x = 0;
  out.y = 1;
  out.z = 0;
  if (roll === 0) return;
  // side = look × world up
  let sx = -look.z;
  let sz = look.x;
  const sl = Math.sqrt(sx * sx + sz * sz);
  if (sl <= 1e-6) return;
  sx /= sl;
  sz /= sl;
  const c = Math.cos(roll);
  const s = Math.sin(roll);
  out.x = -sz * look.y * c + sx * s;
  out.y = (sz * look.x - sx * look.z) * c;
  out.z = sx * look.y * c + sz * s;
}
