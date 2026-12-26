/**
 * A camera and a track position turned into parameter values, and which camera is on air there. Ported from CamTool 3's
 * core/evaluate.lua (GPL v3, see types.ts).
 */
import { decodeFov, encodeFov } from "./fov";
import { interpolateBezier, interpolateSin } from "./interpolation";
import type { CamToolCamera, CamToolParam, CamToolValues } from "./types";

type Interpolator = "sin" | "bezier" | "cameraLevel";

/** How each parameter moves between its keyframes; "cameraLevel" ones are only ever read off the camera */
export const INTERPOLATOR: Readonly<Record<CamToolParam, Interpolator>> = {
  loc_x: "bezier",
  loc_y: "bezier",
  loc_z: "bezier",
  rot_x: "bezier",
  rot_y: "bezier",
  rot_z: "bezier",
  camera_fov: "sin",
  camera_focus_point: "bezier",
  camera_shake_strength: "sin",
  // The plain offset eases differently from the heading and pitch offsets: CamTool 2's own split
  tracking_mix: "bezier",
  tracking_offset: "bezier",
  tracking_offset_heading: "sin",
  tracking_offset_pitch: "sin",
  tracking_strength_heading: "sin",
  tracking_strength_pitch: "sin",
  transform_loc_strength: "bezier",
  transform_rot_strength: "bezier",
  spline_speed: "bezier",
  spline_affect_loc_xy: "bezier",
  spline_affect_loc_z: "bezier",
  spline_offset_loc_x: "bezier",
  spline_offset_loc_z: "bezier",
  spline_offset_pitch: "bezier",
  spline_offset_heading: "bezier",
  spline_offset_spline: "bezier",
  // These have a slot in every keyframe and are saved into files, but CamTool 2 never interpolates them
  camera_offset_shake_strength: "cameraLevel",
  spline_affect_pitch: "cameraLevel",
  spline_affect_roll: "cameraLevel",
  spline_affect_heading: "cameraLevel",
};

const EVALUATED = (Object.keys(INTERPOLATOR) as CamToolParam[]).filter((p) => INTERPOLATOR[p] !== "cameraLevel");

/** The (positions, values) pair of one parameter: only the keyframes that carry it count */
export function seriesFor(camera: CamToolCamera, param: CamToolParam): { positions: number[]; values: number[] } {
  const positions: number[] = [];
  const values: number[] = [];
  for (const kf of camera.keyframes ?? []) {
    const value = kf?.interpolation?.[param];
    if (typeof value === "number" && typeof kf.keyframe === "number") {
      positions.push(kf.keyframe);
      values.push(value);
    }
  }
  return { positions, values };
}

/** How close a keyframe has to be to count as sitting at a position: half a metre on a 5 km lap */
export const KEYFRAME_TOLERANCE = 1e-4;

/** The index of the keyframe that sets this parameter at this position, or -1 */
export function keyframeAt(camera: CamToolCamera, param: CamToolParam, position: number): number {
  let best = -1;
  let bestGap = KEYFRAME_TOLERANCE;
  (camera.keyframes ?? []).forEach((kf, i) => {
    if (typeof kf?.keyframe !== "number" || typeof kf.interpolation?.[param] !== "number") return;
    const gap = Math.abs(kf.keyframe - position);
    if (gap <= bestGap) {
      best = i;
      bestGap = gap;
    }
  });
  return best;
}

/** One parameter at a track position; null when the camera does not keyframe it (the camera's own value then counts) */
export function evaluateParameter(camera: CamToolCamera, param: CamToolParam, position: number): number | null {
  const kind = INTERPOLATOR[param];
  if (kind === undefined || kind === "cameraLevel") return null;
  if (!camera.keyframes?.some((kf) => typeof kf?.interpolation?.[param] === "number")) return null;
  const { positions, values } = seriesFor(camera, param);
  if (values.length === 0) return null;

  // Zooms run in the space CamTool 2 stores the lens in: equal at the keyframes, a different curve between them
  if (param === "camera_fov") {
    const stored = interpolateSin(position, positions, values.map(encodeFov));
    return stored === null ? null : decodeFov(stored);
  }
  return kind === "sin" ? interpolateSin(position, positions, values) : interpolateBezier(position, positions, values);
}

/** Every keyframed parameter of a camera at a track position; the rest are null */
export function evaluateAll(camera: CamToolCamera, position: number, out: CamToolValues = {}): CamToolValues {
  for (const param of EVALUATED) out[param] = evaluateParameter(camera, param, position);
  return out;
}

/** Whether this camera is the last of its kind (track or pit): the one that runs on across the start line */
export function isLastCamera(cameras: readonly CamToolCamera[], index: number, wantPit: boolean): boolean {
  let last = -1;
  for (let i = 0; i < cameras.length; i++) if (Boolean(cameras[i].camera_pit) === wantPit) last = i;
  return last === index;
}

/** Whether the camera stores its keyframes wrapped past the start line, as negative positions */
export function hasWrappedKeyframes(camera: CamToolCamera): boolean {
  return (camera.keyframes ?? []).some((kf) => typeof kf.keyframe === "number" && kf.keyframe < 0);
}

/**
 * Where to read the keyframes of the camera that spans the start line: a lap back, so positions near 1 become small
 * negatives and line up with keyframes stored that way. `legacy` shifts whether or not the keyframes are stored wrapped,
 * as CamTool 2 does, which holds such a camera on its first keyframe
 */
export function queryPosition(position: number, camera: CamToolCamera, isLast: boolean, cameraCount: number, legacy: boolean): number {
  if (!isLast || cameraCount <= 1 || position <= 0.5) return position;
  return legacy || hasWrappedKeyframes(camera) ? position - 1 : position;
}

/** Index of the camera on air at a position, among the track cameras or the pit ones; -1 when the list has none */
export function activeCameraIndex(cameras: readonly CamToolCamera[] | undefined, position: number, wantPit = false): number {
  if (!cameras || cameras.length === 0) return -1;
  const matches = (camera: CamToolCamera) => Boolean(camera.camera_pit) === wantPit;
  let lastMatching = -1;
  for (let i = 0; i < cameras.length; i++) if (matches(cameras[i])) lastMatching = i;
  if (lastMatching < 0) return -1;

  for (let i = 0; i < cameras.length; i++) {
    if (matches(cameras[i]) && position < (cameras[i].camera_in ?? 0)) {
      // Before this camera starts, so the one before it still runs: walking back wraps, which keeps the camera from the
      // end of the lap live across the start line
      for (let step = 1; step <= cameras.length; step++) {
        const j = (((i - step) % cameras.length) + cameras.length) % cameras.length;
        if (matches(cameras[j])) return j;
      }
      return lastMatching;
    }
  }
  return lastMatching;
}
