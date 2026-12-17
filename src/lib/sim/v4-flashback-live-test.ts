/**
 * Flashback on the real V4 build (npx tsx src/lib/sim/v4-flashback-live-test.ts, public/wasm/st): a 20-car field,
 * V4's AI driving every car but the player's on the page's racecraft (`set_page_racecraft`, a `FieldCommand` of speed
 * caps and line biases written before every step batch, as the page writes it each frame), is saved into a snapshot
 * slot mid-race and stepped on; then put back from that slot twice, each time stepped the same steps on the same
 * commands. Both restores must go on bit for bit as the race did from the save (`state_sha256_hex`, the FieldFrame and
 * the poses N steps on), the slot keeps its snapshot, the restore returns the step saved, and every car's
 * PAGE_RACECRAFT bit and hold are as they were at the save (a car held then, let go after, is held again).
 *
 * The ground is an 80 m strip along the circuit at its height, with no walls (the circuit's own mesh is hosted: here
 * only RISE Motordrome's track data, for the AI's track and line, the strip and the grid); SKIP where the track data
 * is not in this copy.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as THREE from "three";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "../track-data";
import { aiTrackJson, fieldLine } from "../v4-field-link";
import { TrackColliderQuery } from "./f12026-car/TrackColliderQuery";
import { CAR_STATUS_FLAG, CarStatusEntry, FieldCommand, FieldFrame, SimSharedHeader, InputCommand, MAX_GRID_CARS, SAB_CMD_OFFSET, SAB_FIELD_CMD_OFFSET, SAB_FIELD_OFFSET, SAB_POSES_OFFSET, SAB_TOTAL_BYTES, CarPoseFrame } from "./transport/abi";
import { encodeTrackCollider } from "./transport/track-codec";
import { VEHICLE_CODE_AMG_GT3 } from "./transport/vehicle-codes";
import type { WasmSimWorldLike } from "./transport/wasm-loader";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const TRACK_ID = "rwanda_official";
const TRACK_FILE = path.join(ROOT, `public/tracks/${TRACK_ID}/track_data.json`);

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

interface Glue {
  initSync(init: { module: BufferSource }): unknown;
  WasmSimWorld: new () => WasmSimWorldLike & Record<string, (...a: never[]) => unknown>;
}

const CARS = 20;
const LINE_ID = 1;
/** Steps per batch: the page's ~60 Hz frames at 500 Hz */
const BATCH = 8;
/** Batches before the save (8 s), and after it compared (4 s) */
const BEFORE = 500;
const AFTER = 250;
const SLOT = 3;
const GRID = 1;
const FREE = 0;
/** The car held at the save, let go after it */
const HELD_CAR = 19;

async function main(): Promise<void> {
  if (!existsSync(TRACK_FILE)) {
    console.log(`SKIP: ${TRACK_ID}'s track data is hosted on librecorsa.org, not in this copy (npm run fetch-dev-content puts it in public/)`);
    return;
  }
  setActiveTrack(TRACK_ID, JSON.parse(readFileSync(TRACK_FILE, "utf8")) as RawTrackJson);
  const track = getActiveTrackData(1200);
  const glue = (await import(pathToFileURL(path.join(ROOT, "public/wasm/st/lc-sim-st.js")).href)) as Glue;
  glue.initSync({ module: readFileSync(path.join(ROOT, "public/wasm/st/lc-sim-st_bg.wasm")) });

  // A road 80 m wide along the circuit at its own height (a car far below the AI's line costs the driver ~40 ms a step)
  const root = new THREE.Group();
  const HALF_M = 40;
  const pos: number[] = [];
  for (const sm of track.samples) {
    const l = sm.position.clone().addScaledVector(sm.binormal, -HALF_M);
    const r = sm.position.clone().addScaledVector(sm.binormal, HALF_M);
    pos.push(l.x, l.y, l.z, r.x, r.y, r.z);
  }
  const n = track.samples.length;
  const idx: number[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const [a0, a1, b0, b1] = [2 * i, 2 * i + 1, 2 * j, 2 * j + 1];
    const va = new THREE.Vector3().fromArray(pos, 3 * a0);
    const e1 = new THREE.Vector3().fromArray(pos, 3 * a1).sub(va);
    const e2 = new THREE.Vector3().fromArray(pos, 3 * b0).sub(va);
    // Faces up whichever way the samples run
    if (new THREE.Vector3().crossVectors(e1, e2).dot(up) > 0) idx.push(a0, a1, b0, a1, b1, b0);
    else idx.push(a0, b0, a1, a1, b0, b1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const road = new THREE.Mesh(g, new THREE.MeshBasicMaterial());
  road.name = "Track_Collider_Road";
  road.userData.surface = "road";
  root.add(road);
  root.updateMatrixWorld(true);
  const ground = encodeTrackCollider(TrackColliderQuery.fromTrackRoot(root).toBuffers());

  const world = new glue.WasmSimWorld() as unknown as WasmSimWorldLike & Record<string, (...a: unknown[]) => unknown>;
  world.load_track_lctg(ground);
  world.load_ai_track_json(aiTrackJson(track));
  world.load_ai_line(LINE_ID, fieldLine(track, "gt3"));
  const grid = track.spawnGrid.slice(0, CARS);
  check("RISE's grid has 20 places", grid.length === CARS, String(grid.length));
  grid.forEach((slot, i) => world.spawn_car(i, VEHICLE_CODE_AMG_GT3, slot.position[0], slot.position[1] + 0.6, slot.position[2], slot.yawRad, 0));
  for (let i = 1; i < CARS; i++) {
    world.enable_ai_driver(i, LINE_ID, JSON.stringify({ skill: 0.9 + (i % 5) * 0.03, aggression: (i % 3) / 2 }));
    world.set_page_racecraft(i, true);
  }
  world.start_race(0x5eed, 1);

  const image = new Uint8Array(SAB_TOTAL_BYTES);
  const dv = new DataView(image.buffer);
  let cmdSeq = 0;
  let fieldSeq = 0;
  /**
   * One batch: the player's pedals and the page's racecraft for batch `k` (a function of k only), then the steps.
   * `fresh` false sends batch k−1's command again under the last latched seq: V4 takes no new command (every new one
   * puts each driven car back on the page's racecraft, apply_field_command)
   */
  const batch = (k: number, fresh = true): void => {
    const c = SAB_CMD_OFFSET;
    image.fill(0, c, c + InputCommand.size);
    dv.setUint32(c + InputCommand.f.seq.offset, ++cmdSeq, true);
    dv.setFloat64(c + InputCommand.f.frame_dt_s.offset, BATCH * 0.002, true);
    dv.setFloat32(c + InputCommand.f.throttle.offset, 0.55, true);
    dv.setFloat32(c + InputCommand.f.steer.offset, 0, true);
    dv.setUint32(c + InputCommand.f.folded_frames.offset, 1, true);
    const f = SAB_FIELD_CMD_OFFSET;
    const seq = fresh ? ++fieldSeq : fieldSeq;
    const kf = fresh ? k : k - 1;
    dv.setUint32(f + FieldCommand.f.seq.offset, seq, true);
    for (let i = 0; i < MAX_GRID_CARS; i++) {
      // Caps that come and go and drop in steps (a car following another), biases that swing across the road
      const capOn = i > 0 && i < CARS && ((kf >> 5) + i) % 3 === 0;
      const cap = capOn ? 22 + ((kf * 7 + i * 13) % 31) : NaN;
      const bias = i > 0 && i < CARS ? Math.sin(kf / 40 + i) * 2.5 : NaN;
      dv.setFloat32(f + FieldCommand.f.cap_ms.offset + 4 * i, cap, true);
      dv.setFloat32(f + FieldCommand.f.line_bias_m.offset + 4 * i, bias, true);
    }
    dv.setUint32(f + FieldCommand.f.seq_end.offset, seq, true);
    world.step_500hz(image, BATCH);
  };
  /** The newest FieldFrame and the poses, as bytes */
  const frameDigest = (): string => {
    const h = createHash("sha256");
    h.update(image.subarray(SAB_FIELD_OFFSET, SAB_FIELD_OFFSET + 3 * FieldFrame.size));
    h.update(image.subarray(SAB_POSES_OFFSET, SAB_POSES_OFFSET + 3 * MAX_GRID_CARS * CarPoseFrame.size));
    return h.digest("hex");
  };
  /** Each car's CarStatusEntry flags in the newest FieldFrame */
  const flags = (): number[] => {
    const front = dv.getUint32(SimSharedHeader.f.field_front_idx.offset, true) % 3;
    const base = SAB_FIELD_OFFSET + front * FieldFrame.size + FieldFrame.f.cars.offset;
    return Array.from({ length: CARS }, (_, i) => dv.getUint32(base + i * CarStatusEntry.size + CarStatusEntry.f.flags.offset, true));
  };

  // The race from a standing grid: every AI car held for the first 2 s, the last one longer (still held at the save)
  for (let i = 1; i < CARS; i++) world.set_car_hold(i, GRID, 0);
  for (let k = 0; k < BEFORE; k++) {
    if (k === 125) for (let i = 1; i < CARS; i++) if (i !== HELD_CAR) world.set_car_hold(i, FREE, 0);
    batch(k);
  }
  check("capacity before any save: 140", world.snapshot_capacity() === 140);
  check("an empty slot says −1", world.snapshot_step(SLOT) === -1);
  const savedStep = world.snapshot_save(SLOT) as number;
  const flagsAtSave = flags();
  const stateAtSave = world.state_sha256_hex();
  check("the save returns its step (8 s at 500 Hz)", savedStep === BEFORE * BATCH, String(savedStep));
  check("the slot says the step it holds", world.snapshot_step(SLOT) === savedStep);
  check("at the save: every AI car on the page's racecraft", flagsAtSave.slice(1).every((f) => (f & CAR_STATUS_FLAG.PAGE_RACECRAFT) !== 0), flagsAtSave.join());
  check("at the save: the last car held, the others free", (flagsAtSave[HELD_CAR] & CAR_STATUS_FLAG.HELD) !== 0 && flagsAtSave.slice(1, HELD_CAR).every((f) => (f & CAR_STATUS_FLAG.HELD) === 0), flagsAtSave.join());
  const cmdAtSave = cmdSeq;
  const fieldAtSave = fieldSeq;

  // On from the save: the held car let go at once and an AI car taken off the page's racecraft (both after the save),
  // the first batch with no new field command (the flags show both), then the page's commands again (car 7 back on)
  const run = (): { state: string; frame: string; at: number[]; on: number[] } => {
    cmdSeq = cmdAtSave;
    fieldSeq = fieldAtSave;
    world.set_car_hold(HELD_CAR, FREE, 0);
    world.set_page_racecraft(7, false);
    batch(BEFORE, false);
    const at = flags();
    let on: number[] = [];
    for (let k = BEFORE + 1; k < BEFORE + AFTER; k++) {
      batch(k);
      if (k === BEFORE + 10) on = flags();
    }
    return { state: world.state_sha256_hex(), frame: frameDigest(), at, on };
  };
  const first = run();
  check("after the save the race went on (the state moved)", first.state !== stateAtSave);
  check("after the save: car 7 off the page's racecraft, the held car free", (first.at[7] & CAR_STATUS_FLAG.PAGE_RACECRAFT) === 0 && (first.at[HELD_CAR] & CAR_STATUS_FLAG.HELD) === 0, first.at.join());
  check("…and car 7 back on it with the next field command", (first.on[7] & CAR_STATUS_FLAG.PAGE_RACECRAFT) !== 0, first.on.join());

  for (const n of [1, 2]) {
    const step = world.snapshot_restore(SLOT) as number;
    check(`restore ${n}: returns the step saved`, step === savedStep, String(step));
    check(`restore ${n}: the world is the saved one (state digest)`, world.state_sha256_hex() === stateAtSave);
    check(`restore ${n}: the slot keeps its snapshot`, world.snapshot_step(SLOT) === savedStep);
    // The flags after the restore, from a batch with no new field command: the hold and the racecraft are the save's
    cmdSeq = cmdAtSave;
    fieldSeq = fieldAtSave;
    batch(BEFORE, false);
    const f = flags();
    check(`restore ${n}: the held car is held again`, (f[HELD_CAR] & CAR_STATUS_FLAG.HELD) !== 0, f[HELD_CAR].toString(2));
    check(`restore ${n}: every AI car on the page's racecraft again (car 7 too, taken off after the save)`, f.slice(1).every((x) => (x & CAR_STATUS_FLAG.PAGE_RACECRAFT) !== 0), f.join());
    // …then on as the race went from the save
    world.snapshot_restore(SLOT);
    const again = run();
    check(`restore ${n}: ${AFTER * BATCH} steps on, the state is the race's, bit for bit`, again.state === first.state, `${again.state.slice(0, 12)} vs ${first.state.slice(0, 12)}`);
    check(`restore ${n}: …and the FieldFrame and poses`, again.frame === first.frame);
    check(`restore ${n}: …and the flags, after the save's changes and 10 batches on, the race's`, again.at.join() === first.at.join() && again.on.join() === first.on.join(), `${again.at.join()} / ${again.on.join()}`);
  }

  // The ring: a smaller capacity frees the slots past it, an empty slot can't be restored, clear empties them all
  world.snapshot_save(1);
  world.snapshot_set_capacity(2);
  check("capacity 2: slot 1 kept, slot 3 freed", world.snapshot_capacity() === 2 && (world.snapshot_step(1) as number) >= 0);
  let refused = false;
  try {
    world.snapshot_restore(SLOT);
  } catch {
    refused = true;
  }
  check("a slot past the capacity is refused", refused);
  world.snapshot_clear();
  check("clear: every slot empty, the capacity kept", world.snapshot_step(1) === -1 && world.snapshot_capacity() === 2);
  world.free();
}

void main().then(() => {
  console.log(failures === 0 ? `All ${checks} V4 live flashback checks passed.` : `${failures} of ${checks} checks failed.`);
  process.exit(failures > 0 ? 1 : 0);
});
