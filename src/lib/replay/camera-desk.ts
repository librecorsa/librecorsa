/**
 * The camera desk: the player's own trackside cameras for a circuit, made over a replay. A set is a CamTool document
 * (camtool/types.ts); nothing of it is touched until the first edit, which takes a copy of what is playing. Every edit
 * can be taken back. No DOM and no three.js in here.
 */
import { REPLAY_FIELD, type ReplayBuffer } from "../sim/replay-buffer";
import { emptySpline, loadDocument, toJson } from "./camtool/data";
import {
  addCamera,
  addKeyframe,
  EditHistory,
  moveKeyframe,
  pinValues,
  removeCamera,
  removeKeyframe,
  renameCamera,
  setField,
  setValue,
  setValues,
  valueOf,
  type EditChange,
  type EditKey,
} from "./camtool/edit";
import { PathRecorder } from "./camtool/recorder";
import { hasPath } from "./camtool/spline";
import type { CamToolCamera, CamToolDocument, CamToolKeyframe, CamToolSpline, CamToolValues, CamToolVec3 } from "./camtool/types";

/** Where the picture is taken from, in CamTool's space and angles */
export interface DeskView extends CamToolVec3 {
  heading: number;
  pitch: number;
  roll: number;
  fovDeg: number;
}

export interface DeskNow {
  /** The replay's own clock (s) */
  timeS: number;
  /** Where the followed car is round the lap (0..1) */
  lap: number;
  view: DeskView;
  /** The trackside camera on air (its id); null while the picture is from elsewhere */
  onAir: number | null;
}

/** What the desk needs of the running replay */
export interface DeskHost {
  /** The cameras playing: the player's own, or the circuit's */
  readonly document: CamToolDocument | null;
  readonly own: boolean;
  /** Plays a set of the player's own and keeps it for this circuit; null: the circuit's again */
  play(doc: CamToolDocument | null): void;
  now(): DeskNow | null;
  /** Goes to where the followed car next is at this place on the lap, or was last */
  seekLap(lap: number): void;
  /** Hands the picture to the free camera, from here */
  flyFrom(view: DeskView): void;
  /** Puts the trackside cameras on air */
  watch(): void;
  /** Takes the circuit's place in the game to its place in Assetto Corsa, where CamTool's files are made */
  readonly offset: Readonly<CamToolVec3>;
  /** The middle of the road round the lap, evenly spaced */
  readonly road: readonly CamToolVec3[];
}

export interface DeskState {
  cameras: readonly CamToolCamera[];
  own: boolean;
  /** The camera being worked on, in its list; -1 for none */
  camera: number;
  /** …and its keyframe */
  keyframe: number;
  canUndo: boolean;
  canRedo: boolean;
  /** Recording a path: its points so far */
  recording: number | null;
}

/** A keyframe this close to the playhead (a fraction of the lap) is the one worked on */
const AT_KEYFRAME = 0.0015;
/** A new camera this close to where another comes on air (a fraction of the lap) shares that one's stretch with it */
const AT_START = 0.006;

/** When a car next passes a place on the lap (m), or did last if it doesn't again; null when it never does */
export function passNearest(buffer: ReplayBuffer, carId: string, atM: number, lengthM: number, fromS: number): number | null {
  const col = buffer.columnOf(carId);
  if (col < 0 || buffer.frameCount < 2) return null;
  const lapAt = (i: number) => {
    const s = buffer.field(i, col, REPLAY_FIELD.s);
    return Number.isNaN(s) ? buffer.field(i, col, REPLAY_FIELD.distM) : s;
  };
  const start = buffer.indexAt(fromS);
  /** The moment within a step the place is passed in */
  const pass = (i: number): number | null => {
    const a = lapAt(i);
    const moved = (((lapAt(i + 1) - a) % lengthM) + lengthM) % lengthM;
    const to = (((atM - a) % lengthM) + lengthM) % lengthM;
    if (!(moved > 0 && moved < 40 && to <= moved)) return null;
    const t = buffer.timeAt(i);
    return t + ((buffer.timeAt(i + 1) - t) * to) / moved;
  };
  for (let i = start; i + 1 < buffer.frameCount; i++) {
    const t = pass(i);
    if (t !== null) return t;
  }
  for (let i = start - 1; i >= 0; i--) {
    const t = pass(i);
    if (t !== null) return t;
  }
  return null;
}

const viewValues = (view: DeskView): CamToolValues => ({
  loc_x: view.x,
  loc_y: view.y,
  loc_z: view.z,
  rot_x: view.pitch,
  rot_y: view.roll,
  rot_z: view.heading,
  camera_fov: view.fovDeg,
});

/** A document with everything in it moved */
export function movedBy(doc: CamToolDocument, by: Readonly<CamToolVec3>, sign: 1 | -1): CamToolDocument {
  const out = structuredClone(doc);
  if (by.x === 0 && by.y === 0 && by.z === 0) return out;
  const dx = by.x * sign;
  const dy = by.y * sign;
  const dz = by.z * sign;
  const path = (spline: CamToolSpline | undefined) => {
    if (!spline) return;
    spline.loc_x = (spline.loc_x ?? []).map((v) => v + dx);
    spline.loc_y = (spline.loc_y ?? []).map((v) => v + dy);
    spline.loc_z = (spline.loc_z ?? []).map((v) => v + dz);
  };
  const values = (v: CamToolValues) => {
    if (typeof v.loc_x === "number") v.loc_x += dx;
    if (typeof v.loc_y === "number") v.loc_y += dy;
    if (typeof v.loc_z === "number") v.loc_z += dz;
  };
  for (const camera of [...out.pos, ...out.time]) {
    values(camera);
    for (const kf of camera.keyframes) values(kf.interpolation);
    path(camera.spline);
  }
  path(out.track_spline);
  path(out.pit_spline);
  return out;
}

/** A line driven round the lap is this close to the middle of the road over half of it, and nearly all of it (m) */
const ON_ROAD_M = 8;
const NEARLY_ALL_M = 20;
/** Fewer points than this don't say which road it is */
const ROAD_MIN_POINTS = 24;
const FIT_ROUNDS = 40;

/**
 * How far a file's places are from the game's. That is the circuit's own offset, unless the file was made on another
 * version of the circuit, which may lie elsewhere: the line round the lap that CamTool records in it then tells where
 */
export function offsetOf(file: CamToolDocument, { offset, road }: Pick<DeskHost, "offset" | "road">): Readonly<CamToolVec3> {
  const { loc_x: xs = [], loc_y: ys = [], loc_z: zs = [] } = file.track_spline ?? {};
  const n = Math.min(xs.length, ys.length, zs.length);
  if (n < ROAD_MIN_POINTS || road.length === 0) return offset;
  /** From the road to the line under an offset: how far each point is off it, and the mean of the way there */
  const against = (by: Readonly<CamToolVec3>) => {
    const off: number[] = [];
    const mean = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < n; i++) {
      const x = xs[i] - by.x;
      const y = ys[i] - by.y;
      let near = road[0];
      let least = Infinity;
      for (const p of road) {
        const d = (p.x - x) ** 2 + (p.y - y) ** 2;
        if (d < least) {
          least = d;
          near = p;
        }
      }
      off.push(Math.sqrt(least));
      mean.x += (x - near.x) / n;
      mean.y += (y - near.y) / n;
      mean.z += (zs[i] - by.z - near.z) / n;
    }
    off.sort((a, b) => a - b);
    return { mean, on: off[n >> 1] <= ON_ROAD_M && off[Math.floor(n * 0.9)] <= NEARLY_ALL_M };
  };
  if (against(offset).on) return offset;
  const middle = (v: readonly number[]) => (Math.min(...v) + Math.max(...v)) / 2;
  let by: CamToolVec3 = { x: middle(xs) - middle(road.map((p) => p.x)), y: middle(ys) - middle(road.map((p) => p.y)), z: offset.z };
  for (let round = 0; round < FIT_ROUNDS; round++) {
    const { mean } = against(by);
    by = { x: by.x + mean.x, y: by.y + mean.y, z: by.z + mean.z };
    if (Math.hypot(mean.x, mean.y, mean.z) < 0.01) break;
  }
  return against(by).on ? by : offset;
}

export class CameraDesk {
  private doc: CamToolDocument | null = null;
  private history = new EditHistory();
  private cameraId: number | null = null;
  private keyframe = 0;
  private recorder: { path: PathRecorder; camera: CamToolCamera; lastS: number } | null = null;
  private readonly listeners = new Set<() => void>();
  private state: DeskState;

  constructor(private readonly host: DeskHost) {
    this.state = this.look();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): DeskState => this.state;

  private get playing(): CamToolDocument | null {
    return this.doc ?? this.host.document;
  }

  private look(): DeskState {
    const cameras = this.playing?.pos ?? [];
    const at = cameras.findIndex((c) => c.id === this.cameraId);
    return {
      cameras: [...cameras],
      own: this.host.own,
      camera: at,
      keyframe: at < 0 ? -1 : Math.min(this.keyframe, cameras[at].keyframes.length - 1),
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
      recording: this.recorder?.path.points ?? null,
    };
  }

  private publish(): void {
    this.state = this.look();
    for (const listener of this.listeners) listener();
  }

  /** The player's own copy, made on the first edit */
  private own(): CamToolDocument | null {
    if (!this.doc) {
      const { document } = this.host;
      if (!document) return null;
      this.doc = structuredClone(document);
    }
    return this.doc;
  }

  private commit(change: EditChange | null, gesture: number | null = null): boolean {
    if (!this.history.add(change, gesture)) return false;
    this.host.play(this.doc);
    this.publish();
    return true;
  }

  private get selected(): CamToolCamera | null {
    return this.playing?.pos.find((c) => c.id === this.cameraId) ?? null;
  }

  /** The selected camera in the player's own copy, to be written to */
  private working(): CamToolCamera | null {
    const id = this.cameraId;
    return this.own()?.pos.find((c) => c.id === id) ?? null;
  }

  /** Works on a camera, and goes to where it comes on air */
  select(index: number, go = true): void {
    const camera = this.playing?.pos[index];
    if (!camera) return;
    this.stopRecording();
    this.cameraId = camera.id ?? null;
    this.keyframe = 0;
    this.publish();
    if (go) {
      this.host.watch();
      this.host.seekLap(camera.camera_in);
    }
  }

  selectKeyframe(index: number, go = true): void {
    const kf = this.selected?.keyframes[index];
    if (!kf) return;
    this.keyframe = index;
    this.publish();
    if (go) this.host.seekLap(((kf.keyframe % 1) + 1) % 1);
  }

  /**
   * A new camera from the picture as it is, on air from where the car is now; it turns with the car. Made where another
   * comes on air it takes the first half of that one's stretch: one of the two would be on for no time at all
   */
  newCamera(): void {
    const now = this.host.now();
    const doc = now ? this.own() : null;
    if (!now || !doc) return;
    // (just before the line is as good as on it)
    const lap = now.lap > 1 - AT_START ? 0 : now.lap;
    const at = doc.pos.findIndex((c) => Math.abs(c.camera_in - lap) < AT_START);
    const other = doc.pos[at];
    const until = doc.pos[at + 1]?.camera_in ?? 1;
    const { change, camera } = addCamera(doc, doc.pos, other ? Math.min(other.camera_in, lap) : lap, viewValues(now.view));
    if (other) {
      doc.pos[doc.pos.indexOf(other)] = { ...other, camera_in: (other.camera_in + until) / 2 };
      doc.pos.sort((a, b) => a.camera_in - b.camera_in);
      change.after = [...doc.pos];
    }
    this.cameraId = camera.id ?? null;
    this.keyframe = 0;
    this.commit(change);
  }

  deleteCamera(): void {
    const camera = this.working();
    if (!camera || !this.doc) return;
    const at = this.doc.pos.indexOf(camera);
    const change = removeCamera(this.doc.pos, at);
    if (!change) return;
    this.cameraId = this.doc.pos[Math.min(at, this.doc.pos.length - 1)]?.id ?? null;
    this.keyframe = 0;
    this.commit(change);
  }

  rename(name: string): void {
    const camera = this.working();
    if (camera) this.commit(renameCamera(camera, name));
  }

  /** Where the camera comes on air, kept between its neighbours */
  moveStart(lap: number, gesture: number | null = null): void {
    const camera = this.working();
    if (!camera || !this.doc) return;
    this.commit(setValue(camera, null, "camera_in", lap, { cameras: this.doc.pos, index: this.doc.pos.indexOf(camera) }), gesture);
  }

  /** Pins the picture as it is where the car is now: on the keyframe already there, or a new one */
  pinView(): void {
    const now = this.host.now();
    const camera = now ? this.working() : null;
    if (!now || !camera) return;
    const at = this.lapFor(camera, now.lap);
    const there = camera.keyframes.findIndex((kf) => Math.abs(kf.keyframe - at) < AT_KEYFRAME);
    const change = there >= 0 ? pinValues(camera, there, viewValues(now.view)) : addKeyframe(camera, at, viewValues(now.view));
    this.keyframe = there >= 0 ? there : camera.keyframes.findIndex((kf) => kf.keyframe === at);
    this.commit(change);
  }

  /** A place on the lap as this camera's keyframes write it: one that films across the start line counts back from it */
  private lapFor(camera: CamToolCamera, lap: number): number {
    const wrapped = camera.keyframes.some((kf: CamToolKeyframe) => kf.keyframe < 0);
    return wrapped && lap > 0.5 ? lap - 1 : lap;
  }

  moveKeyframe(lap: number, gesture: number | null = null): void {
    const camera = this.working();
    const { keyframe } = this;
    if (!camera?.keyframes[keyframe]) return;
    const before = camera.keyframes[keyframe - 1]?.keyframe ?? -1;
    const after = camera.keyframes[keyframe + 1]?.keyframe ?? 1;
    this.commit(moveKeyframe(camera, keyframe, Math.min(after - 1e-4, Math.max(before + 1e-4, lap))), gesture);
  }

  deleteKeyframe(): void {
    const camera = this.working();
    if (!camera) return;
    const change = removeKeyframe(camera, this.keyframe);
    if (change) this.keyframe = Math.max(0, this.keyframe - 1);
    this.commit(change);
  }

  /** Hands the picture as it is to the free camera, to find a better place from */
  fly(): void {
    const now = this.host.now();
    if (now) this.host.flyFrom(now.view);
  }

  /** A value as the selected camera has it: on its keyframe, or its own */
  value(key: EditKey): number | null {
    return this.selected ? valueOf(this.selected, this.keyframe, key) : null;
  }

  set(key: EditKey, value: number, gesture: number | null = null): void {
    const camera = this.working();
    if (camera) this.commit(setValue(camera, this.keyframe, key, value), gesture);
  }

  /** How much the camera turns with the car: both ways at once */
  setFollow(value: number, gesture: number | null = null): void {
    const camera = this.working();
    if (!camera) return;
    this.commit(setValues(camera, this.keyframe, { tracking_strength_heading: value, tracking_strength_pitch: value }), gesture);
  }

  setPit(pit: boolean): void {
    const camera = this.working();
    if (camera) this.commit(setField(camera, "camera_pit", pit));
  }

  get hasPath(): boolean {
    return this.selected !== null && hasPath(this.selected);
  }

  /** Records the picture's own way as the selected camera's path, for as long as the replay plays */
  startRecording(): void {
    const camera = this.working();
    const now = this.host.now();
    if (!camera || !now || this.recorder) return;
    this.recorder = { path: new PathRecorder(emptySpline()), camera, lastS: now.timeS };
    this.publish();
  }

  /** A frame of the recording */
  tick(): void {
    const { recorder } = this;
    if (!recorder) return;
    const now = this.host.now();
    if (!now) return this.stopRecording();
    const passed = now.timeS - recorder.lastS;
    recorder.lastS = now.timeS;
    const { view } = now;
    if (recorder.path.feed({ trackPos: now.lap, x: view.x, y: view.y, z: view.z, pitch: view.pitch, roll: view.roll, heading: view.heading }, passed)) this.publish();
  }

  /** Ends the recording: the camera follows what was flown, unless that was too short to be a path */
  stopRecording(): void {
    const { recorder } = this;
    if (!recorder) return;
    this.recorder = null;
    if (recorder.path.points < 2) return this.publish();
    const { camera } = recorder;
    const holder = camera as unknown as Record<string, unknown>;
    // The path alone places the camera; it still turns with the car as much as it did
    const values: Record<string, unknown> = camera.spline ? { spline: recorder.path.spline } : { spline: recorder.path.spline, spline_affect_loc_xy: 1, spline_affect_loc_z: 1 };
    const parts = Object.entries(values).map(([key, after]) => ({ holder, key, before: holder[key], after }));
    Object.assign(camera, values);
    this.commit({ parts });
  }

  removePath(): void {
    const camera = this.working();
    if (!camera?.spline) return;
    const before = camera.spline;
    delete camera.spline;
    this.commit({ holder: camera as unknown as Record<string, unknown>, key: "spline", before, after: undefined });
  }

  /** How much of the camera's place is the path's */
  setPathStrength(value: number, gesture: number | null = null): void {
    const camera = this.working();
    if (!camera) return;
    this.commit(setValues(camera, null, { spline_affect_loc_xy: value, spline_affect_loc_z: value }), gesture);
  }

  undo(): void {
    this.stopRecording();
    if (!this.history.undo()) return;
    this.host.play(this.doc);
    this.publish();
  }

  redo(): void {
    if (!this.history.redo()) return;
    this.host.play(this.doc);
    this.publish();
  }

  /** The circuit's own cameras again; the player's are gone */
  reset(): void {
    this.recorder = null;
    this.doc = null;
    this.history = new EditHistory();
    this.cameraId = null;
    this.keyframe = 0;
    this.host.play(null);
    this.publish();
  }

  /** The set as a camera file, where the circuit is in Assetto Corsa: CamTool 3 opens it there */
  file(): string | null {
    const doc = this.playing;
    return doc ? toJson(movedBy(doc, this.host.offset, 1)) : null;
  }

  /** Opens a camera file, CamTool 2's, CamTool 3's or one saved here. Throws on one that isn't, or with no cameras along the lap */
  open(text: string): void {
    const file = loadDocument(JSON.parse(text));
    const doc = movedBy(file, offsetOf(file, this.host), -1);
    if (doc.pos.length === 0) throw new Error("no cameras along the lap in this file");
    doc.pos.sort((a, b) => a.camera_in - b.camera_in);
    this.recorder = null;
    this.doc = doc;
    this.history = new EditHistory();
    this.cameraId = doc.pos[0].id ?? null;
    this.keyframe = 0;
    this.host.play(doc);
    this.publish();
  }
}
