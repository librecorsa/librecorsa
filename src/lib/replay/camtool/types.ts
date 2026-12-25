/**
 * CamTool camera documents, as CamTool 2 and CamTool 3 save them.
 *
 * Everything in this folder is ported from CamTool 3 (https://github.com/tmeedend/camtool, apps/lua/CamTool3/core), the
 * maintained successor of CamTool by kasperski95. Copyright (C) kasperski95, tmeedend and the CamTool contributors.
 * Licensed under the GNU General Public License v3.0; modified for LibreCorsa from 25 December 2026 (Lua to
 * TypeScript, 0-based lists). See THIRD_PARTY_NOTICES.md.
 *
 * CamTool space is Z up: its x is the world's x, its y the world's z, its z the world's y. Angles are in radians,
 * track positions 0..1 of the lap, fields of view in degrees (vertical), distances in metres.
 */

export type CamToolParam =
  | "loc_x"
  | "loc_y"
  | "loc_z"
  | "rot_x"
  | "rot_y"
  | "rot_z"
  | "camera_fov"
  | "camera_focus_point"
  | "camera_shake_strength"
  | "camera_offset_shake_strength"
  | "tracking_mix"
  | "tracking_offset"
  | "tracking_offset_heading"
  | "tracking_offset_pitch"
  | "tracking_strength_heading"
  | "tracking_strength_pitch"
  | "transform_loc_strength"
  | "transform_rot_strength"
  | "spline_speed"
  | "spline_affect_loc_xy"
  | "spline_affect_loc_z"
  | "spline_affect_pitch"
  | "spline_affect_roll"
  | "spline_affect_heading"
  | "spline_offset_loc_x"
  | "spline_offset_loc_z"
  | "spline_offset_pitch"
  | "spline_offset_heading"
  | "spline_offset_spline";

export type CamToolValues = Partial<Record<CamToolParam, number | null>>;

export interface CamToolKeyframe {
  /** Where it sits: a track position on the `pos` list, a replay frame on the `time` list */
  keyframe: number;
  interpolation: CamToolValues;
}

/** A recorded path, as parallel lists */
export interface CamToolSpline {
  the_x: number[];
  loc_x: number[];
  loc_y: number[];
  loc_z: number[];
  /** Pitch, roll and heading */
  rot_x: number[];
  rot_y: number[];
  rot_z: number[];
}

/** A camera; its own CamToolValues are what it uses where no keyframe says otherwise */
export interface CamToolCamera extends CamToolValues {
  /** Where the camera goes on air */
  camera_in: number;
  /** On air while the followed car is in the pit lane */
  camera_pit?: boolean;
  /** Autofocus on the followed car: CamTool 2 writes 0 or 1 */
  camera_use_tracking_point?: number | boolean | null;
  /** Hands the view to one of the game's own cameras instead */
  camera_use_specific_cam?: number | string | null;
  keyframes: CamToolKeyframe[];
  spline?: CamToolSpline;
  id?: number;
  name?: string;
}

export type CamToolMode = "legacy" | "fixed";
export type CamToolListName = "pos" | "time";

export interface CamToolDocument {
  version: number;
  /** "legacy" plays a CamTool 2 file with CamTool 2's maths; "fixed" is what CamTool 3 authors */
  interpolation_mode: CamToolMode;
  /** Cameras laid out along the lap */
  pos: CamToolCamera[];
  /** Cameras laid out along the replay */
  time: CamToolCamera[];
  next_camera_id: number;
  track_spline?: CamToolSpline;
  pit_spline?: CamToolSpline;
}

export interface CamToolVec3 {
  x: number;
  y: number;
  z: number;
}
