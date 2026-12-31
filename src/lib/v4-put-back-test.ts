/**
 * A tow or a rescue in a race moves the V4 car as it is (`V4PlaySession.putBack`), headlessly: the page's own V4 session on the real st build (public/wasm/st, `bash scripts/build-wasm.sh`), its transport stood in
 * for by calls straight into the world.
 *
 *  1. The race's load goes to the car at its spawn, and driving burns it.
 *  2. Put back somewhere else (a tow, the autopilot's rescue): the car is there at a standstill with the fuel it had
 *     and the wear on its tyres, not a new car given the starting load and a new set; its damage repaired.
 *  3. A respawn (a restart, practice's tow) still gives the starting load on a new set.
 *
 * Run: npx tsx src/lib/v4-put-back-test.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ChassisSetup } from "./sim/car-setup";
import { CarPoseFrame, HudFrame, InputCommand, SAB_CMD_OFFSET, SAB_HUD_OFFSET, SAB_POSES_OFFSET, SAB_TOTAL_BYTES, SimSharedBufferView } from "./sim/transport/abi";
import { applySessionInput, type V4SessionInput, type WasmSessionWorld } from "./sim/transport/session-inputs";
import type { TrackColliderBuffers } from "./sim/f12026-car/TrackColliderQuery";
import type { WasmSimWorldLike } from "./sim/transport/wasm-loader";
import type { V4DriveController } from "./v4-drive-controller";
import { V4PlaySession } from "./v4-session-adapter";
import type { V4SessionState } from "./v4-session-inputs";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `  ${detail}` : ""}`);
}

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const ST_JS = path.join(ROOT, "public/wasm/st/lc-sim-st.js");
const ST_WASM = path.join(ROOT, "public/wasm/st/lc-sim-st_bg.wasm");
/** The race's load for this car (kg) */
const NEED_KG = 30;

type World = WasmSimWorldLike &
  WasmSessionWorld & {
    spawn_car(car: number, vehicle: number, x: number, y: number, z: number, yaw: number, speed: number): void;
    place_car(car: number, x: number, y: number, z: number, yaw: number, speed: number): void;
  };

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

async function main(): Promise<void> {
  const g = (await import(pathToFileURL(ST_JS).href)) as { initSync(i: { module: BufferSource }): unknown; WasmSimWorld: new () => World };
  g.initSync({ module: readFileSync(ST_WASM) });
  const world = new g.WasmSimWorld();

  // The world's frame: the commands in, the HUD and the poses out
  const image = new Uint8Array(SAB_TOTAL_BYTES);
  const dv = new DataView(image.buffer);
  let seq = 0;
  /** `frames` of the sim at 60 Hz (8 steps of 500 Hz each, near enough), at this throttle and brake */
  const drive = (frames: number, throttle: number, brake = 0): void => {
    for (let k = 0; k < frames; k++) {
      image.fill(0, SAB_CMD_OFFSET, SAB_CMD_OFFSET + InputCommand.size);
      dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.seq.offset, ++seq, true);
      dv.setFloat64(SAB_CMD_OFFSET + InputCommand.f.frame_dt_s.offset, 0.016, true);
      dv.setFloat32(SAB_CMD_OFFSET + InputCommand.f.throttle.offset, throttle, true);
      dv.setFloat32(SAB_CMD_OFFSET + InputCommand.f.brake.offset, brake, true);
      dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.folded_frames.offset, 1, true);
      world.step_500hz(image, 8);
    }
  };
  const fuelKg = (): number => dv.getFloat32(SAB_HUD_OFFSET + HudFrame.f.fuel_kg.offset, true);
  /** The four tyres' tread gone, added up */
  const wear = (): number => [0, 1, 2, 3].reduce((sum, i) => sum + dv.getFloat32(SAB_HUD_OFFSET + HudFrame.f.tyre_wear.offset + 4 * i, true), 0);
  const at = (): [number, number] => [
    dv.getFloat64(SAB_POSES_OFFSET + CarPoseFrame.f.pos.offset, true),
    dv.getFloat64(SAB_POSES_OFFSET + CarPoseFrame.f.pos.offset + 16, true),
  ];

  // The page's transport, straight into the world
  const view = SimSharedBufferView.create(false);
  const calls: string[] = [];
  const service: string[] = [];
  const stub = {
    failed: null,
    backend: "wasm-st",
    transport: { view },
    sabHud: { setLapLength: () => undefined, setSessionSource: () => undefined, setTyreGrip: () => undefined },
    coordinator: { bridge: { poses: [], fluxMeta: { sectorCount: 0 }, pollPoses: () => false, poseSeq: 0 }, trackFlux: null },
    start: async () => ({ backend: "wasm-st", requested: "wasm-st" }),
    loadTrack: async () => undefined,
    applySetup: async () => undefined,
    spawnCar: async (idx: number, code: number, p: { x: number; y: number; z: number; yawRad: number; speedMs: number }) => {
      calls.push("spawn");
      world.spawn_car(idx, code, p.x, p.y, p.z, p.yawRad, p.speedMs);
    },
    fieldCall: async (name: string, args: number[]) => {
      if (name !== "place_car") return { applied: false };
      calls.push("place_car");
      const [car, x, y, z, yaw, speed] = args;
      world.place_car(car, x, y, z, yaw, speed);
      return { applied: true };
    },
    sessionInput: async (m: V4SessionInput) => {
      if (m.type === "setRaceFuel") calls.push(`raceFuel:${m.needKg}`);
      if (m.type === "servicePit") service.push(m.json);
      return applySessionInput(world, m);
    },
    setDriverAids: async () => true,
    sendInput: () => true,
    tick: () => ({ posesUpdated: false, fluxUpdated: false, hudUpdated: false }),
    dispose: async () => undefined,
  };

  const car = { vehicle: "amg-gt3" as const, chassis: {} as ChassisSetup, position: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, speedMs: 0 };
  const v4 = (await V4PlaySession.start({
    search: "?sim=wasm-st",
    trackId: "t",
    car: () => car,
    colliders: () => ({ ground: {} as TrackColliderBuffers, walls: null }),
    session: {
      state: (s: V4SessionState) => {
        Object.assign(s, { burnsFuel: true, raceFuelNeedKg: NEED_KG, raceFuelOwnOffset: false, compound: "medium", inRace: true });
        return true;
      },
      damageLevel: () => "reduced",
      circuit: () => null,
      airDensity27: () => null,
    },
    log: { info: () => undefined, warn: () => undefined },
    controller: stub as unknown as V4DriveController,
  }))!;
  let nowMs = 0;
  /** The page's frames until what it has to send has gone */
  const frames = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      v4.frame({}, 1 / 60, (nowMs += 16));
      await settle();
    }
  };

  await frames();
  drive(1, 0, 1);
  check("1. the race's load is in the car at its spawn", v4.ready && Math.abs(fuelKg() - NEED_KG) < 0.01, `${v4.ready} ${fuelKg()} ${calls}`);
  drive(900, 1);
  const burnt = fuelKg();
  check("1. driving burns it", burnt < NEED_KG - 0.05, `${burnt}`);
  const worn = wear();
  check("1. ... and wears the tyres", worn > 0, `${worn}`);

  // A tow: the page's car is put somewhere else, and V4's is told to follow
  car.position = { x: 40, y: 0, z: -25 };
  calls.length = 0;
  v4.putBack();
  await frames();
  drive(1, 0, 1);
  const [x, z] = at();
  check("2. put back: the car is at the new place", Math.hypot(x - 40, z + 25) < 1, `${x.toFixed(1)} ${z.toFixed(1)}`);
  check("2. ... with the fuel it had, not the starting load", Math.abs(fuelKg() - burnt) < 0.01, `had ${burnt.toFixed(3)} kg, has ${fuelKg().toFixed(3)} kg`);
  check("2. ... the same car, moved: no new spawn, no race load sent again", calls.join() === "place_car", calls.join());
  check("2. ... on the tyres it had, their wear with them", Math.abs(wear() - worn) < worn * 0.02, `had ${worn}, has ${wear()}`);
  check("2. ... repaired, and no new set asked for", service.join() === JSON.stringify({ newSet: false, repair: true }), service.join());

  // A restart: a new car, on the starting load
  calls.length = 0;
  v4.respawn();
  await frames();
  drive(1, 0, 1);
  check("3. a respawn (a restart) still gives the starting load", Math.abs(fuelKg() - NEED_KG) < 0.01 && calls.join() === `spawn,raceFuel:${NEED_KG}`, `${fuelKg()} ${calls.join()}`);
  check("3. ... on a new set", wear() < worn * 0.5, `${wear()}`);

  await v4.dispose();
  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} put-back checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
