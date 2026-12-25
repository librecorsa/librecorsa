/**
 * The camera desk (src/lib/replay/camera-desk.ts) and CamTool 3's editing rules under it (camtool/edit.ts): an edit is
 * made on the player's own copy and can be taken back, a drag costs one step back, the list stays in order, a view
 * pinned is the view the camera then gives, a flown path plays back where it was flown, and a set saved to a file is in
 * CamTool's own place and comes back as it was.
 *
 * Run: npx tsx scripts/verify/verify-camera-desk.ts
 */
import { CameraDesk, movedBy, passNearest, type DeskHost, type DeskNow } from "../../src/lib/replay/camera-desk";
import { claimCameraId, emptySpline, loadDocument, newDocument } from "../../src/lib/replay/camtool/data";
import { addCamera, holderOf, setValue } from "../../src/lib/replay/camtool/edit";
import { CamToolPlayback } from "../../src/lib/replay/camtool/playback";
import type { CamToolDocument } from "../../src/lib/replay/camtool/types";
import { MadeUpRace } from "../lib/replay-race";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    passed++;
    console.log(`  ok  ${name}${detail ? ` (${detail})` : ""}`);
  } else {
    failed++;
    console.error(`FAIL ${name} ${detail}`);
  }
}
const near = (a: number | null | undefined, b: number, by = 1e-9) => typeof a === "number" && Math.abs(a - b) <= by;

/** The circuit's own three cameras, and a session standing in for the game's */
const circuits = newDocument();
for (const [i, at] of [0.1, 0.4, 0.75].entries()) {
  addCamera(circuits, circuits.pos, at, { loc_x: 100 * i, loc_y: 50, loc_z: 4, camera_fov: 20 });
}
const now: DeskNow = { timeS: 10, lap: 0.5, view: { x: 12, y: -7, z: 3, heading: 0.4, pitch: -0.1, roll: 0, fovDeg: 33 }, onAir: null };
let playing: CamToolDocument | null = null;
let sought: number | null = null;
/** The middle of the road at a place on the lap: a bean, 1,000 m across, up and down 20 m */
const roadAt = (lap: number) => {
  const a = lap * 2 * Math.PI;
  const r = 400 + 100 * Math.sin(2 * a) + 45 * Math.cos(3 * a);
  return { x: r * Math.cos(a) * 1.2, y: r * Math.sin(a) * 0.7, z: 20 * Math.sin(a) };
};
const host: DeskHost = {
  road: Array.from({ length: 600 }, (_, i) => roadAt(i / 600)),
  get document() {
    return playing ?? circuits;
  },
  get own() {
    return playing !== null;
  },
  offset: { x: 5, y: -3, z: 100 },
  play: (doc) => {
    playing = doc;
  },
  now: () => ({ ...now, view: { ...now.view } }),
  seekLap: (lap) => {
    sought = lap;
  },
  flyFrom: () => {},
  watch: () => {},
};
const before = JSON.stringify(circuits);
const desk = new CameraDesk(host);
const state = () => desk.snapshot();
const camera = () => state().cameras[state().camera];

console.log("Editing");
check("it opens on the circuit's cameras", state().cameras.length === 3 && !state().own && state().camera === -1);
desk.select(1);
check("a camera chosen is gone to, and nothing is changed by that", state().camera === 1 && sought === 0.4 && !state().own && !state().canUndo);
desk.newCamera();
check("a new one goes on air where the car is, in order", state().own && state().cameras.map((c) => c.camera_in).join() === "0.1,0.4,0.5,0.75" && camera()?.camera_in === 0.5);
check("the circuit's own set is left as it was", JSON.stringify(circuits) === before);
const kf = camera()!.keyframes[0].interpolation;
check("it takes the picture: place, angles and lens", near(kf.loc_x, 12) && near(kf.loc_y, -7) && near(kf.loc_z, 3) && near(kf.rot_z, 0.4) && near(kf.rot_x, -0.1) && near(kf.camera_fov, 33));
check("and follows the car, as CamTool's do", camera()!.tracking_strength_heading === 1 && camera()!.camera_use_tracking_point === 1);
const ids = state().cameras.map((c) => c.id);
check("every camera has an id of its own", new Set(ids).size === 4);
now.lap = 0.4004;
desk.newCamera();
check("made where another comes on air, it shares that one's stretch", state().cameras.map((c) => Number(c.camera_in.toFixed(4))).join() === "0.1,0.4,0.45,0.5,0.75" && state().camera === 1);
desk.undo();
check("and going back gives the stretch back", state().cameras.map((c) => c.camera_in).join() === "0.1,0.4,0.5,0.75");
now.lap = 0.9996;
desk.newCamera();
check("made a step before the line, it starts on it", state().cameras.map((c) => c.camera_in).join() === "0,0.1,0.4,0.5,0.75");
desk.undo();
now.lap = 0.5;
desk.select(2);
desk.moveStart(0.9, 1);
check("its start stops short of the next camera's", near(camera()!.camera_in, 0.75, 2e-4) && camera()!.camera_in < 0.75);
desk.moveStart(0.2, 1);
check("and of the one before", camera()!.camera_in > 0.4 && near(camera()!.camera_in, 0.4, 2e-4));
desk.undo();
check("a drag is one step back, however far it went", camera()?.camera_in === 0.5);
desk.redo();
check("and one forward", near(camera()!.camera_in, 0.4, 2e-4));
desk.undo();
desk.set("camera_fov", 12, 7);
desk.set("camera_fov", 11, 7);
desk.set("camera_fov", 10, 8);
desk.undo();
check("two drags of one value are two steps", desk.value("camera_fov") === 11);
desk.undo();
check("back to where it began", desk.value("camera_fov") === 33);
desk.setFollow(0.8, 9);
desk.setFollow(0.3, 9);
check("following turns both ways at once", camera()!.tracking_strength_heading === 0.3 && camera()!.tracking_strength_pitch === 0.3);
desk.undo();
check("and goes back as one", camera()!.tracking_strength_heading === 1 && camera()!.tracking_strength_pitch === 1);
desk.setFollow(4);
check("a strength stays inside 0 and 1", camera()!.tracking_strength_heading === 1);

console.log("Keyframes");
now.lap = 0.6;
now.view = { ...now.view, x: 40, fovDeg: 15 };
desk.pinView();
check("a view pinned further on is a keyframe of its own", camera()!.keyframes.length === 2 && state().keyframe === 1 && near(camera()!.keyframes[1].keyframe, 0.6) && desk.value("camera_fov") === 15);
now.view = { ...now.view, x: 44 };
desk.pinView();
check("pinned again there, the same one takes it", camera()!.keyframes.length === 2 && near(camera()!.keyframes[1].interpolation.loc_x, 44));
desk.undo();
check("which goes back too", near(camera()!.keyframes[1].interpolation.loc_x, 40));
desk.moveKeyframe(0.2, 20);
check("a keyframe never passes the one before it", camera()!.keyframes[1].keyframe > camera()!.keyframes[0].keyframe);
desk.undo();
desk.deleteKeyframe();
desk.deleteKeyframe();
check("a camera keeps at least one", camera()!.keyframes.length === 1);
desk.rename("  Turn\t3  ");
check("a name is tidied", camera()!.name === "Turn 3");
desk.rename("   ");
check("and one of nothing but spaces is no name", camera()!.name === undefined);

console.log("What it gives");
const play = new CamToolPlayback();
play.setMode("fixed");
desk.setFollow(0);
const frame = (doc: CamToolDocument, trackPos: number) => play.frame(doc, { trackPos, car: { x: 0, y: 0, z: 0 }, replayRate: 1, dt: 1 / 60, clock: 0 });
const pinned = camera()!.keyframes[0].interpolation;
const got = frame(playing!, 0.5);
check("a pinned view is the picture the camera gives", near(got.position.x, pinned.loc_x!) && near(got.position.y, pinned.loc_y!) && near(got.position.z, pinned.loc_z!) && near(got.fovDeg, pinned.camera_fov!) && near(got.heading, pinned.rot_z!, 1e-9) && near(got.pitch, pinned.rot_x!, 1e-9));

console.log("A flown path");
desk.startRecording();
const flown = (t: number) => ({ x: 10 + t * 4, y: Math.sin(t / 5) * 20, z: 5 + t * 0.2 });
for (let t = 0; t <= 20; t += 1 / 30) {
  now.timeS = 10 + t;
  now.lap = 0.5 + t * 0.01;
  now.view = { ...now.view, ...flown(t) };
  desk.tick();
}
check("a point every second of the replay", (state().recording ?? 0) >= 19 && (state().recording ?? 0) <= 20, `${state().recording}`);
const held = state().recording;
for (let i = 0; i < 200; i++) desk.tick();
check("and none while it is paused", state().recording === held);
desk.stopRecording();
check("the camera then takes that way", desk.hasPath && desk.value("spline_affect_loc_xy") === 1);
let worst = 0;
for (let t = 3; t <= 18; t += 0.5) {
  const at = frame(playing!, 0.5 + t * 0.01).position;
  const was = flown(t);
  worst = Math.max(worst, Math.hypot(at.x - was.x, at.y - was.y, at.z - was.z));
}
check("where it was flown", worst < 0.25, `never more than ${worst.toFixed(3)} m off`);
desk.undo();
check("one step back takes the path away whole", !desk.hasPath && camera()!.spline_affect_loc_xy === undefined);
desk.redo();
check("and one forward brings it back", desk.hasPath && desk.value("spline_affect_loc_xy") === 1);

console.log("Files");
const mine = JSON.stringify(playing);
const text = desk.file()!;
const there = loadDocument(JSON.parse(text));
check("a file is where the circuit is in Assetto Corsa", near(there.pos[0].keyframes[0].interpolation.loc_x, 5) && near(there.pos[0].keyframes[0].interpolation.loc_y, 47) && near(there.pos[0].keyframes[0].interpolation.loc_z, 104));
check("its paths too", near(there.pos.find((c) => c.spline)!.spline!.loc_z[0], playing!.pos.find((c) => c.spline)!.spline!.loc_z[0] + 100, 1e-9));
desk.reset();
check("the circuit's cameras come back", !state().own && state().cameras.length === 3 && !state().canUndo);
desk.open(text);
const back = loadDocument(JSON.parse(mine));
const same = (a: unknown, b: unknown): boolean =>
  typeof a === "number" && typeof b === "number"
    ? near(a, b)
    : a !== null && b !== null && typeof a === "object" && typeof b === "object"
      ? [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
      : a === b;
check("a file opened again is the set it was saved from", state().own && same(playing, back));
{
  /** A file with a line round the lap in it, driven to one side of the road and then the other, and a camera by the start */
  const made = (by: { x: number; y: number; z: number }, line = roadAt, points = 96) => {
    const doc = newDocument();
    const start = roadAt(0);
    addCamera(doc, doc.pos, 0, { loc_x: start.x + 15 + by.x, loc_y: start.y + by.y, loc_z: start.z + 4 + by.z, camera_fov: 20 });
    const path = emptySpline();
    for (let i = 0; i < points; i++) {
      const p = line((i + 0.3) / points);
      const wide = 1 + 0.008 * Math.sin(i / 5);
      path.the_x.push(i / points);
      path.loc_x.push(p.x * wide + by.x);
      path.loc_y.push(p.y * wide + by.y);
      path.loc_z.push(p.z + by.z);
    }
    doc.track_spline = path;
    return JSON.stringify(doc);
  };
  const opened = (file: string) => {
    desk.open(file);
    const at = playing!.pos[0].keyframes[0].interpolation;
    const start = roadAt(0);
    return Math.hypot(at.loc_x! - start.x - 15, at.loc_y! - start.y, at.loc_z! - start.z - 4);
  };
  const kept = JSON.stringify(playing);
  check("a file made on this circuit goes by the circuit's own place", opened(made(host.offset)) < 1e-9);
  const off = opened(made({ x: 131, y: -88, z: -31 }));
  check("one made on another version of it, by the line round the lap in it", off < 3, `${off.toFixed(1)} m off`);
  const elsewhere = (lap: number) => ({ x: 900 * Math.cos(lap * 2 * Math.PI), y: 250 * Math.sin(lap * 2 * Math.PI), z: 0 });
  const by = { x: 131 - host.offset.x, y: -88 - host.offset.y, z: -31 - host.offset.z };
  check("a line that is no lap of this road moves nothing", near(opened(made({ x: 131, y: -88, z: -31 }, elsewhere)), Math.hypot(by.x, by.y, by.z), 1e-6));
  check("nor do a few points", near(opened(made({ x: 131, y: -88, z: -31 }, roadAt, 10)), Math.hypot(by.x, by.y, by.z), 1e-6));
  desk.open(text);
  check("and the set is back as it was", JSON.stringify(playing) === kept);
}
const throws = (bad: string) => {
  try {
    desk.open(bad);
    return false;
  } catch {
    return true;
  }
};
check("anything else is refused, and what was playing stays", throws("hello") && throws("{}") && throws('{"pos":[]}') && state().own && state().cameras.length === 4);
const still = movedBy(circuits, { x: 0, y: 0, z: 0 }, 1);
check("a circuit with no other place is written as it stands", JSON.stringify(still) === JSON.stringify(circuits));
check("a counter gives each new camera the next number", claimCameraId(still) === 4 && claimCameraId(still) === 5);
check("a value with nowhere to live is not made up", holderOf({ camera_in: 0, keyframes: [{ keyframe: 0, interpolation: {} }] }, 0, "loc_x") === null && setValue({ camera_in: 0, keyframes: [] }, 0, "camera_fov", 20) === null);

console.log("Going there");
const race = new MadeUpRace([{ id: "player", grid: 10, speed: () => 50 }], 2000, 2, 200);
const buffer = race.record();
const passAt = passNearest(buffer, "player", 500, 2000, 30)!;
check("the car's next pass of a place", near(race.distOf("player", passAt) % 2000, 500, 2) && passAt > 30 && passAt < 30 + 2000 / 50 + 1, `${passAt?.toFixed(2)} s`);
const last = passNearest(buffer, "player", 500, 2000, 199)!;
check("or its last, when there is no next", last < 199 && near(race.distOf("player", last) % 2000, 500, 2), `${last?.toFixed(2)} s`);
check("and none for a car that isn't there", passNearest(buffer, "nobody", 500, 2000, 30) === null);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
