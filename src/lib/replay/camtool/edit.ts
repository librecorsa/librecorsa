/**
 * The one way a camera ever changes: every edit comes back as a record of what it changed, so undo is `revert` on a stack
 * and redo is `reapply`. Ported from CamTool 3's core/edit.lua (GPL v3, see types.ts), without the steps of its arrow
 * buttons: here the values are on sliders.
 */
import { claimCameraId } from "./data";
import type { CamToolCamera, CamToolDocument, CamToolKeyframe, CamToolParam, CamToolValues } from "./types";

export type EditKey = CamToolParam | "camera_in";

/** Held inside 0..1; the rest go as far as they are taken */
const HELD: ReadonlySet<EditKey> = new Set<EditKey>([
  "transform_loc_strength",
  "transform_rot_strength",
  "tracking_strength_pitch",
  "tracking_strength_heading",
  "tracking_mix",
  "spline_affect_loc_xy",
  "spline_affect_loc_z",
  "spline_affect_pitch",
  "spline_affect_roll",
  "spline_affect_heading",
  "camera_in",
]);

/** How close two cameras may start to one another (a fraction of a lap): every camera keeps some lap of its own */
export const MIN_CAMERA_GAP = 0.0001;

/** Kept only on keyframes: with none there is no value to change */
const KEYFRAME_ONLY: ReadonlySet<EditKey> = new Set<EditKey>(["camera_focus_point", "camera_fov", "loc_x", "loc_y", "loc_z", "rot_x", "rot_y", "rot_z"]);

export const MAX_CAMERA_NAME = 40;

type Holder = Record<string, unknown>;

/** One value changed */
export interface ValueChange {
  holder: Holder;
  key: string;
  before: unknown;
  after: unknown;
}

/** Something added, taken away or put in another order: the list as it was and as it became */
export interface ListChange {
  list: unknown[];
  before: unknown[];
  after: unknown[];
}

/** Several values changed as one */
export interface GroupChange {
  parts: ValueChange[];
}

export type EditChange = ValueChange | ListChange | GroupChange;

const isList = (c: EditChange): c is ListChange => "list" in c;
const isGroup = (c: EditChange): c is GroupChange => "parts" in c;

/** Where a value lives now: on the selected keyframe, on the camera itself, or nowhere yet */
export function holderOf(camera: CamToolCamera, keyframe: number | null, key: EditKey): { holder: Holder; where: "keyframe" | "camera" } | null {
  const interpolation = keyframe === null ? undefined : camera.keyframes[keyframe]?.interpolation;
  if (interpolation && typeof (interpolation as Holder)[key] === "number") return { holder: interpolation as Holder, where: "keyframe" };
  const own = camera as unknown as Holder;
  if (typeof own[key] !== "number" && KEYFRAME_ONLY.has(key)) return null;
  return { holder: own, where: "camera" };
}

export function valueOf(camera: CamToolCamera, keyframe: number | null, key: EditKey): number | null {
  const value = holderOf(camera, keyframe, key)?.holder[key];
  return typeof value === "number" ? value : null;
}

/** A camera's start kept between its neighbours': the list is in order, and a drag never swaps two cameras */
export function betweenNeighbours(cameras: readonly CamToolCamera[], index: number, position: number): number {
  const before = cameras[index - 1];
  const after = cameras[index + 1];
  let at = position;
  if (before) at = Math.max(at, before.camera_in + MIN_CAMERA_GAP);
  if (after) at = Math.min(at, after.camera_in - MIN_CAMERA_GAP);
  return at;
}

function write(holder: Holder, key: string, after: unknown): ValueChange | null {
  const before = holder[key];
  if (after === before) return null;
  if (after === undefined) delete holder[key];
  else holder[key] = after;
  return { holder, key, before, after };
}

/** Where the camera sits in its list, for `camera_in` only */
export interface InList {
  cameras: readonly CamToolCamera[];
  index: number;
}

/** A value set outright, held to its limits. Null when nothing changed, or there is no value to set */
export function setValue(camera: CamToolCamera, keyframe: number | null, key: EditKey, value: number, at?: InList): ValueChange | null {
  const found = holderOf(camera, keyframe, key);
  if (!found || !Number.isFinite(value)) return null;
  return write(found.holder, key, limited(key, value, at));
}

/** Several values set as one change, where each lives now */
export function setValues(camera: CamToolCamera, keyframe: number | null, values: Partial<Record<EditKey, number>>): GroupChange | null {
  const parts: ValueChange[] = [];
  for (const [name, value] of Object.entries(values)) {
    const key = name as EditKey;
    const holder = holderOf(camera, keyframe, key)?.holder;
    if (!holder || !Number.isFinite(value)) continue;
    const before = holder[key];
    parts.push(write(holder, key, limited(key, value)) ?? { holder, key, before, after: before });
  }
  return parts.some((part) => part.before !== part.after) ? { parts } : null;
}

function limited(key: EditKey, value: number, at?: InList): number {
  let v = key === "camera_focus_point" || key === "camera_fov" ? Math.max(0, value) : value;
  if (HELD.has(key)) v = Math.max(0, Math.min(1, v));
  return key === "camera_in" && at ? betweenNeighbours(at.cameras, at.index, v) : v;
}

/** Several values pinned on one keyframe at once (the whole view): one change, so one undo */
export function pinValues(camera: CamToolCamera, keyframe: number, values: CamToolValues): ListChange | null {
  const kf = camera.keyframes[keyframe];
  if (!kf) return null;
  const before = [...camera.keyframes];
  camera.keyframes[keyframe] = { ...kf, interpolation: { ...kf.interpolation, ...values } };
  return { list: camera.keyframes, before, after: [...camera.keyframes] };
}

/** One of a camera's switches */
export function setField(camera: CamToolCamera, key: "camera_pit", value: boolean): ValueChange | null {
  return write(camera as unknown as Holder, key, value);
}

/** Names a camera; a name of nothing but spaces takes the name away */
export function renameCamera(camera: CamToolCamera, name: string): ValueChange | null {
  const tidy = name.trim().replace(/\s/g, " ").slice(0, MAX_CAMERA_NAME);
  return write(camera as unknown as Holder, "name", tidy === "" ? undefined : tidy);
}

function structural<T>(list: T[], change: () => void): ListChange {
  const before = [...list];
  change();
  return { list, before, after: [...list] };
}

const byPosition = (a: CamToolKeyframe, b: CamToolKeyframe): number => (a.keyframe ?? 1) - (b.keyframe ?? 1);

/** A new keyframe where the playhead is */
export function addKeyframe(camera: CamToolCamera, position: number, values: CamToolValues = {}): ListChange {
  return structural(camera.keyframes, () => {
    camera.keyframes.push({ keyframe: position, interpolation: { ...values } });
    camera.keyframes.sort(byPosition);
  });
}

/** Takes a keyframe away, but never a camera's last */
export function removeKeyframe(camera: CamToolCamera, index: number): ListChange | null {
  if (!camera.keyframes[index] || camera.keyframes.length <= 1) return null;
  return structural(camera.keyframes, () => camera.keyframes.splice(index, 1));
}

/** Moves a keyframe along the lap, and back into order */
export function moveKeyframe(camera: CamToolCamera, index: number, position: number): ListChange | null {
  const kf = camera.keyframes[index];
  if (!kf || kf.keyframe === position) return null;
  return structural(camera.keyframes, () => {
    camera.keyframes[index] = { ...kf, keyframe: position };
    camera.keyframes.sort(byPosition);
  });
}

/** A new camera as CamTool makes one: it follows the car, and its values come from the view as it stands */
export function addCamera(doc: CamToolDocument, cameras: CamToolCamera[], position: number, values: CamToolValues = {}, pit = false): { change: ListChange; camera: CamToolCamera } {
  const camera: CamToolCamera = {
    id: claimCameraId(doc),
    camera_in: position,
    camera_pit: pit,
    camera_use_tracking_point: 1,
    tracking_strength_heading: 1,
    tracking_strength_pitch: 1,
    tracking_offset: -0.1,
    tracking_mix: 0,
    transform_loc_strength: 1,
    transform_rot_strength: 1,
    camera_shake_strength: 0,
    camera_offset_shake_strength: 0,
    keyframes: [{ keyframe: position, interpolation: { ...values } }],
  };
  const change = structural(cameras, () => {
    cameras.push(camera);
    cameras.sort((a, b) => a.camera_in - b.camera_in);
  });
  return { change, camera };
}

/** Takes a camera away, but never a file's last */
export function removeCamera(cameras: CamToolCamera[], index: number): ListChange | null {
  if (!cameras[index] || cameras.length <= 1) return null;
  return structural(cameras, () => cameras.splice(index, 1));
}

const put = ({ holder, key }: ValueChange, value: unknown): void => {
  if (value === undefined) delete holder[key];
  else holder[key] = value;
};

/** Puts back what a change changed */
export function revert(change: EditChange): void {
  if (isGroup(change)) for (const part of [...change.parts].reverse()) put(part, part.before);
  else if (isList(change)) change.list.splice(0, change.list.length, ...change.before);
  else put(change, change.before);
}

/** Does it again after a revert */
export function reapply(change: EditChange): void {
  if (isGroup(change)) for (const part of change.parts) put(part, part.after);
  else if (isList(change)) change.list.splice(0, change.list.length, ...change.after);
  else put(change, change.after);
}

const same = (a: ValueChange, b: ValueChange): boolean => a.holder === b.holder && a.key === b.key;

/** Grows an entry a drag has open by its next change; false when that is about something else */
function grow(open: EditChange, change: EditChange): boolean {
  if (isGroup(open) || isGroup(change)) {
    if (!isGroup(open) || !isGroup(change) || open.parts.length !== change.parts.length || !open.parts.every((part, i) => same(part, change.parts[i]))) return false;
    open.parts.forEach((part, i) => (part.after = change.parts[i].after));
  } else if (isList(open) || isList(change)) {
    if (!isList(open) || !isList(change) || open.list !== change.list) return false;
    open.after = change.after;
  } else {
    if (!same(open, change)) return false;
    open.after = change.after;
  }
  return true;
}

/**
 * The edits made to a document, to take back and do again. A drag is one entry however many frames it takes: it keeps
 * the value from before the gesture and grows a new end. The gesture is a counter, so two drags of one value are two
 */
export class EditHistory {
  private readonly done: { change: EditChange; gesture: number | null }[] = [];
  private undone: { change: EditChange; gesture: number | null }[] = [];

  get canUndo(): boolean {
    return this.done.length > 0;
  }

  get canRedo(): boolean {
    return this.undone.length > 0;
  }

  /** Keeps a change; false when there was none */
  add(change: EditChange | null, gesture: number | null = null): boolean {
    if (!change) return false;
    this.undone = [];
    const open = this.done.at(-1);
    if (!(open && gesture !== null && open.gesture === gesture && grow(open.change, change))) this.done.push({ change, gesture });
    return true;
  }

  undo(): boolean {
    const last = this.done.pop();
    if (!last) return false;
    revert(last.change);
    this.undone.push(last);
    return true;
  }

  redo(): boolean {
    const last = this.undone.pop();
    if (!last) return false;
    reapply(last.change);
    this.done.push(last);
    return true;
  }
}
