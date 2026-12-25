/**
 * Reading camera files, CamTool 2's (no version) and CamTool 3's (1 and 2), and writing them. Ported from CamTool 3's
 * core/data.lua and core/serialise.lua (GPL v3, see types.ts).
 *
 * Two things are kept apart on purpose: `version` is how the values are written down, `interpolation_mode` which curve
 * maths plays them. A CamTool 2 file is brought to the new encoding and stays "legacy", so it plays as it always did.
 */
import { decodeFov } from "./fov";
import type { CamToolCamera, CamToolDocument, CamToolKeyframe, CamToolSpline } from "./types";

export const CURRENT_VERSION = 2;

const LISTS = ["time", "pos"] as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function emptySpline(): CamToolSpline {
  return { the_x: [], loc_x: [], loc_y: [], loc_z: [], rot_x: [], rot_y: [], rot_z: [] };
}

/** A camera file with nothing in it yet */
export function newDocument(): CamToolDocument {
  return {
    version: CURRENT_VERSION,
    interpolation_mode: "fixed",
    pos: [],
    time: [],
    next_camera_id: 1,
    track_spline: emptySpline(),
    pit_spline: emptySpline(),
  };
}

/** The next camera id, from the document's own counter: a deleted camera's id is never handed out again */
export function claimCameraId(doc: CamToolDocument): number {
  const id = doc.next_camera_id >= 1 ? doc.next_camera_id : 1;
  doc.next_camera_id = id + 1;
  return id;
}

/** What to call a camera on screen: its name when it has one, else its place in the list, from 1 */
export function cameraLabel(camera: CamToolCamera | undefined, index: number): string {
  return camera?.name ? camera.name : String(index + 1);
}

/** Whether a flag from a camera file is on: CamTool 2 writes some as 0 and 1 */
export function isOn(value: number | boolean | null | undefined): boolean {
  return value != null && value !== false && value !== 0;
}

/**
 * A parsed camera file, brought to the current version. Never changes the input. Throws on a file from a newer CamTool
 * rather than drop what it cannot read, and on JSON that is no camera file at all
 */
export function loadDocument(raw: unknown): CamToolDocument {
  if (!isRecord(raw)) throw new Error("not a camera file");
  const version = typeof raw.version === "number" ? raw.version : 0;
  if (![0, 1, CURRENT_VERSION].includes(version)) {
    throw new Error(`unsupported camera file version ${version}; this build reads up to ${CURRENT_VERSION}`);
  }
  if (!LISTS.some((name) => Array.isArray(raw[name]))) throw new Error("not a camera file: no cameras in it");

  const doc = structuredClone(raw) as unknown as CamToolDocument;
  for (const name of LISTS) doc[name] = Array.isArray(doc[name]) ? (doc[name] as unknown[]).filter(isRecord).map(readCamera) : [];
  if (version === 0) {
    for (const name of LISTS) {
      for (const camera of doc[name]) {
        for (const { interpolation } of camera.keyframes) {
          if (typeof interpolation.camera_fov === "number") interpolation.camera_fov = decodeFov(interpolation.camera_fov);
        }
      }
    }
    doc.interpolation_mode = "legacy";
  } else {
    // A file with no mode recorded was written by CamTool 3
    doc.interpolation_mode ??= "fixed";
  }

  // Every camera an identity of its own: its place in the list moves whenever a camera is added before it
  let next = 1;
  for (const name of LISTS) for (const { id } of doc[name]) if (typeof id === "number" && id >= next) next = id + 1;
  for (const name of LISTS) for (const camera of doc[name]) if (typeof camera.id !== "number") camera.id = next++;
  doc.next_camera_id = Math.max(next, typeof doc.next_camera_id === "number" ? doc.next_camera_id : 1);
  doc.version = CURRENT_VERSION;
  return doc;
}

/** A camera as the rest of this folder expects it: its keyframes a list, each with a table of values */
function readCamera(raw: Record<string, unknown>): CamToolCamera {
  const camera = raw as unknown as CamToolCamera;
  camera.camera_in = typeof camera.camera_in === "number" ? camera.camera_in : 0;
  camera.keyframes = (Array.isArray(camera.keyframes) ? camera.keyframes : []).filter(isRecord).map((kf) => {
    const keyframe = kf as unknown as CamToolKeyframe;
    if (!isRecord(keyframe.interpolation)) keyframe.interpolation = {};
    return keyframe;
  });
  return camera;
}

/** The document as a camera file: keys in order, so two saves of the same document are the same text */
export function toJson(doc: CamToolDocument): string {
  const write = (_key: string, value: unknown): unknown => {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("a camera file cannot hold a number that is not finite");
    if (!isRecord(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .filter((k) => value[k] != null)
        .sort()
        .map((k) => [k, value[k]])
    );
  };
  return `${JSON.stringify(doc, write, 2)}\n`;
}
