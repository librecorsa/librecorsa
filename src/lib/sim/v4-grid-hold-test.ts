/**
 * The grid hold for the car V4 drives (npx tsx src/lib/sim/v4-grid-hold-test.ts):
 *
 *  1. `V4GridHold` on its own: free gives the inputs back as they are; frozen pins with the throttle off; a manual
 *     start's hold pins until the driver has had the clutch in or lifted, then keeps it until the clutch is let out
 *     in gear with the throttle up (race-start.ts); a key the inputs dropped is not left over; at most a boxed number
 *     a frame while pinned
 *  2. On the real st WASM build, the AMG GT3 standing in first gear facing up a 3 % and a 10 % grade, its inputs
 *     written as the page writes them (`inputFlagsOf`, `steerOf`), 10 s:
 *     - free, pedals off: it rolls back (what the session's hold is for)
 *     - frozen (an assisted start before the lights): it stands still
 *     - held, on the throttle with the clutch out from the start: kept (a release is wanted first)
 *     - held, clutch in and revving, then pedals off: kept
 *     - held, then the clutch let out with the throttle up: it goes
 *  3. A manual start with no clutch bound (every keyboard, controller and wheel until one is), the gears by hand and the
 *     clutch automatic: Gear up held is the clutch (drive-session.ts `startClutch`). Held past the lights it keeps the
 *     car on its spot, let go it takes the car away as a bound clutch does; let go before them, it is a jump start
 *  4. The gears stay put on the grid: a press before the lights is no shift, as the game's own car had it
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as THREE from "three";
import type { ControlInputs } from "@/types/f1";
import { TrackColliderQuery, TrackWallQuery } from "./f12026-car/TrackColliderQuery";
import { CarPoseFrame, HudFrame, InputCommand, SAB_CMD_OFFSET, SAB_HUD_OFFSET, SAB_POSES_OFFSET, SAB_TOTAL_BYTES } from "./transport/abi";
import { encodeTrackCollider, encodeTrackWalls } from "./transport/track-codec";
import { VEHICLE_CODE_AMG_GT3 } from "./transport/vehicle-codes";
import type { WasmSimWorldLike } from "./transport/wasm-loader";
import { inputFlagsOf, steerOf } from "../v4-session-adapter";
import { serializeDriverAidsJson } from "../v4-aids-serializer";
import { VEHICLE_MODELS } from "../cars/vehicle-models";
import { DEFAULT_PLAYER_SETTINGS } from "../settings/player-settings";
import { V4GridHold, type V4GridHoldMode } from "./v4-grid-hold";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DT = 0.002;

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

type Inputs = Partial<ControlInputs>;

// 1. On its own
{
  const hold = new V4GridHold();
  const drive: Inputs = { throttle: 0.7, brake: 0, clutch: 0, analogSteer: 0.1 };
  check("1. free: the inputs themselves", hold.inputsFor(drive, "free", 0, true) === drive && !hold.pinned);
  const frozen = hold.inputsFor({ ...drive, burnout: true }, "frozen", 0, true);
  check("1. a frozen grid blocks the burnout control", !frozen.burnout);
  check("1. frozen: pinned, brake 1, a bound clutch at 1, throttle off, the steering kept", hold.pinned && frozen !== drive && frozen.brake === 1 && frozen.clutch === 1 && frozen.clutchBound === true && frozen.throttle === 0 && frozen.analogSteer === 0.1 && drive.brake === 0);
  hold.reset();
  const onIt = hold.inputsFor({ throttle: 1, clutch: 0, burnout: true }, "held", 0, true);
  check("1. a manual grid hold blocks the burnout control", !onIt.burnout);
  check("1. held, on the throttle with the clutch out as it arms: kept, the throttle revving", hold.pinned && onIt.brake === 1 && onIt.clutch === 1 && onIt.throttle === 1);
  hold.inputsFor({ throttle: 1, clutch: 1 }, "held", 0, true);
  check("1. held, the clutch in: kept", hold.pinned);
  hold.inputsFor({ throttle: 0, clutch: 0 }, "held", 0, true);
  check("1. held, pedals off in gear: kept", hold.pinned);
  const go: Inputs = { throttle: 0.8, clutch: 0.2 };
  check("1. held, the clutch let out past the bite with the throttle up, in gear: free", hold.inputsFor(go, "held", 0, true) === go && !hold.pinned);
  hold.inputsFor({ throttle: 0, clutch: 1 }, "held", 0, true);
  check("1. frozen: the pit limiter's bit carried in the pinned copy", hold.inputsFor({ throttle: 1, pitLimiter: true }, "frozen", 0, true).pitLimiter === true && hold.inputsFor({ throttle: 1 }, "frozen", 0, true).pitLimiter === undefined);
  check("1. held, in neutral with the throttle up: kept", (hold.inputsFor({ throttle: 0.8, clutch: 0 }, "held", 0, false), hold.pinned));
  check("1. held, moving (gone early): the driver's, a lift does not stop it", (hold.inputsFor({ throttle: 0, clutch: 0 }, "held", 3, true), !hold.pinned));
  hold.inputsFor({ throttle: 1, clutch: 0, overtake: true }, "frozen", 0, false);
  const after = hold.inputsFor({ throttle: 1, clutch: 0 }, "frozen", 0, false);
  check("1. a key the inputs dropped is not left over (a press does not repeat)", after.overtake === undefined);
  const g = globalThis as { gc?: () => void };
  const steady: Inputs = { throttle: 0.5, brake: 0, clutch: 0, analogSteer: 0 };
  for (let i = 0; i < 50_000; i++) hold.inputsFor(steady, (i & 1) === 0 ? "frozen" : "held", 0, true);
  g.gc?.();
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < 20_000; i++) hold.inputsFor(steady, (i & 1) === 0 ? "frozen" : "held", 0, true);
  const per = (process.memoryUsage().heapUsed - before) / 20_000;
  // (while pinned, a throttle or steering number copied into the pinned inputs is boxed: one 16-byte number a frame)
  check("1. at most one number allocated a frame, and only while pinned", per < 20, `${per.toFixed(2)} B/frame${g.gc ? "" : " (run with --expose-gc for a clean figure)"}`);
}

// 2. On the WASM build

interface Glue {
  initSync(init: { module: BufferSource }): unknown;
  WasmSimWorld: new () => WasmSimWorldLike;
}
let glue: Glue;

const aidsOf = (autoShift: boolean, autoClutch: boolean): string => {
  const dials = VEHICLE_MODELS["amg-gt3"].simProfile!.assistDials.semi_pro;
  return serializeDriverAidsJson(
    "amg-gt3",
    { ...DEFAULT_PLAYER_SETTINGS, assistPreset: "semi_pro" },
    { tcLevel: dials.tcLevel, tc2Level: dials.tc2Level, tcSlipAngleLevel: dials.tcSlipAngleLevel ?? 0, absLevel: dials.absLevel },
    autoShift,
    autoClutch
  );
};
const AIDS = aidsOf(true, true);

/** A plane rising `grade` along +Z through the origin */
function slope(grade: number): THREE.Group {
  const root = new THREE.Group();
  const g = new THREE.PlaneGeometry(400, 400, 4, 4);
  g.rotateX(-Math.PI / 2);
  g.rotateX(-Math.atan(grade));
  const road = new THREE.Mesh(g, new THREE.MeshBasicMaterial());
  road.name = "Track_Collider_Road";
  road.userData.surface = "road";
  root.add(road);
  const wg = new THREE.BoxGeometry(1, 2, 400);
  wg.translate(150, 1, 0);
  const wall = new THREE.Mesh(wg, new THREE.MeshBasicMaterial());
  wall.name = "Track_Collider_Wall_1";
  root.add(wall);
  root.updateMatrixWorld(true);
  return root;
}

interface Result {
  /** Up the slope from the spawn (m): negative rolled back */
  movedM: number;
  /** Speed up the slope at the end (km/h) */
  kmh: number;
  gear: number;
}

/** 10 s from rest in first gear; `script(t)` the driver's pedals and the session's hold at t */
function standing(grade: number, script: (t: number) => [Inputs, V4GridHoldMode], aids = AIDS): Result {
  const world = new glue.WasmSimWorld();
  const root = slope(grade);
  world.load_track_lctg(encodeTrackCollider(TrackColliderQuery.fromTrackRoot(root).toBuffers()));
  world.load_walls_lctw(encodeTrackWalls(TrackWallQuery.fromTrackRoot(root).toBuffers()));
  world.set_driver_aids!(0, aids);
  world.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0, 0, 0, 0, 0);
  const image = new Uint8Array(SAB_TOTAL_BYTES);
  const dv = new DataView(image.buffer);
  const C = InputCommand.f;
  const hold = new V4GridHold();
  const z = () => dv.getFloat64(SAB_POSES_OFFSET + CarPoseFrame.f.pos.offset + 16, true);
  const vz = () => dv.getFloat32(SAB_POSES_OFFSET + CarPoseFrame.f.vel.offset + 8, true);
  let z0 = NaN;
  let speedMs = 0;
  let gear = 0;
  for (let i = 0; i < 5000; i++) {
    const t = i * DT;
    // First 0.2 s: first gear selected, brake on, settling; then the script
    const [asked, mode]: [Inputs, V4GridHoldMode] = t < 0.2 ? [{ brake: 1, selectGear: i === 0 ? 1 : undefined }, "free"] : script(t - 0.2);
    const inputs = hold.inputsFor(asked, mode, speedMs, gear !== 0);
    image.fill(0, SAB_CMD_OFFSET, SAB_CMD_OFFSET + InputCommand.size);
    dv.setUint32(SAB_CMD_OFFSET + C.seq.offset, i + 1, true);
    dv.setUint32(SAB_CMD_OFFSET + C.flags.offset, inputFlagsOf(inputs), true);
    dv.setFloat64(SAB_CMD_OFFSET + C.frame_dt_s.offset, DT, true);
    dv.setFloat32(SAB_CMD_OFFSET + C.throttle.offset, inputs.throttle ?? 0, true);
    dv.setFloat32(SAB_CMD_OFFSET + C.brake.offset, inputs.brake ?? 0, true);
    dv.setFloat32(SAB_CMD_OFFSET + C.steer.offset, steerOf(inputs), true);
    dv.setFloat32(SAB_CMD_OFFSET + C.clutch.offset, inputs.clutch ?? 0, true);
    dv.setUint32(SAB_CMD_OFFSET + C.folded_frames.offset, 1, true);
    world.step_500hz(image, 1);
    speedMs = vz();
    gear = dv.getInt8(SAB_HUD_OFFSET + HudFrame.f.gear.offset);
    if (i === 99) z0 = z();
  }
  const out = { movedM: z() - z0, kmh: vz() * 3.6, gear };
  world.free();
  return out;
}

async function main(): Promise<void> {
  glue = (await import(pathToFileURL(path.join(ROOT, "public/wasm/st/lc-sim-st.js")).href)) as Glue;
  glue.initSync({ module: readFileSync(path.join(ROOT, "public/wasm/st/lc-sim-st_bg.wasm")) });
const fmt = (r: Result) => `moved ${r.movedM.toFixed(4)} m, ${r.kmh.toFixed(3)} km/h, gear ${r.gear}`;
const off: Inputs = { throttle: 0, brake: 0, clutch: 0 };
for (const grade of [0.03, 0.1]) {
  const pct = `${grade * 100} %`;
  const free = standing(grade, () => [off, "free"]);
  check(`2. ${pct}, free, pedals off in first: rolls back (the session's hold is wanted)`, free.movedM < -0.5 && free.kmh < -0.5 && free.gear === 1, fmt(free));
  const frozen = standing(grade, () => [{ throttle: 0.6, brake: 0, clutch: 0 }, "frozen"]);
  check(`2. ${pct}, frozen (an assisted start before the lights): stands still`, Math.abs(frozen.movedM) < 0.01 && Math.abs(frozen.kmh) < 0.05, fmt(frozen));
  const early = standing(grade, () => [{ throttle: 1, brake: 0, clutch: 0 }, "held"]);
  check(`2. ${pct}, held, on the throttle with the clutch out from the start: kept`, Math.abs(early.movedM) < 0.01 && Math.abs(early.kmh) < 0.05, fmt(early));
  const revving = standing(grade, (t) => [t < 5 ? { throttle: 0.7, brake: 0, clutch: 1 } : off, "held"]);
  check(`2. ${pct}, held, clutch in and revving, then pedals off: kept`, Math.abs(revving.movedM) < 0.01 && Math.abs(revving.kmh) < 0.05, fmt(revving));
  const away = standing(grade, (t) => [t < 3 ? { throttle: 0.5, brake: 0, clutch: 1 } : { throttle: 0.8, brake: 0, clutch: 0 }, "held"]);
  check(`2. ${pct}, held, then the clutch let out with the throttle up: it goes`, away.movedM > 5 && away.kmh > 10, fmt(away));
}

  // 3. Gear up as the clutch: the lights go out at 3 s
  const LIGHTS_S = 3;
  const RELEASE_S = 0.4;
  /** The frame's inputs with the start's clutch let go at `releaseS`, worked by a bound control or by Gear up */
  const start = (releaseS: number, clutchBound: boolean) => (t: number): [Inputs, V4GridHoldMode] => {
    const clutch = t < releaseS ? 1 : Math.max(0, 1 - (t - releaseS) / RELEASE_S);
    return [{ throttle: 0.7, brake: 0, clutchBound, ...(clutch > 0 ? { clutch } : {}) }, t < LIGHTS_S ? "held" : "free"];
  };
  const byHand = aidsOf(false, true);
  for (const bound of [false, true]) {
    const who = bound ? "a bound clutch, Auto clutch on" : "Gear up as the clutch";
    const kept = standing(0.0005, start(Infinity, bound), byHand);
    check(`3. ${who}, held 6.8 s past the lights: the car waits for the driver`, Math.abs(kept.movedM) < 0.01 && Math.abs(kept.kmh) < 0.05 && kept.gear === 1, fmt(kept));
  }
  const byGearUp = standing(0.0005, start(4, false), byHand);
  const byClutch = standing(0.0005, start(4, true), byHand);
  check("3. let go 1 s after the lights: it goes, as a bound clutch does to the bit", byGearUp.movedM > 20 && byGearUp.kmh > 40 && byGearUp.movedM === byClutch.movedM && byGearUp.kmh === byClutch.kmh, `${fmt(byGearUp)} / ${fmt(byClutch)}`);
  const jump = standing(0.0005, start(1, false), byHand);
  check("3. let go 2 s before the lights: it goes (race control's jump start)", jump.movedM > byGearUp.movedM, fmt(jump));

  // 4. The gears before the lights
  for (const mode of ["frozen", "held"] as const)
    for (const key of ["shiftUp", "shiftDown", "neutral", "selectGear"] as const) {
      const press: Inputs = { throttle: 0, brake: 0, clutchBound: false, clutch: 1, [key]: key === "selectGear" ? -1 : true };
      const r = standing(0.0005, (t) => [t % 1 < 0.05 && t < 4 ? press : { ...off, clutch: 1 }, mode], byHand);
      check(`4. ${mode}, ${key} pressed four times: still in first, on its spot`, r.gear === 1 && Math.abs(r.movedM) < 0.01, fmt(r));
    }

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 grid hold checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
