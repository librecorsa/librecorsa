/**
 * The V4 sim end to end on the REAL WASM builds (`public/wasm/st` and `public/wasm/mt`, made by
 * `bash scripts/build-wasm.sh`; gitignored), headless:
 *
 *   npx tsx src/lib/sim/transport/wasm-live-e2e-test.ts
 *
 * The real worker core (wasm-sim-worker.ts) runs on one end of a MessageChannel and loads each build through the real
 * `loadSimWasm` (ABI check, mt over a shared `WebAssembly.Memory`); the only stand-in is how the glue gets its `.wasm`
 * (`initSync` on the file's bytes, since Node cannot `fetch` a file path) and the thread pool (1 thread: Node has no
 * Web Workers for wasm-bindgen-rayon). The page side is the real WasmWorkerTransport, V4DriveController,
 * SabHudRuntime and V4RenderBridge.
 *
 *  1. crates/lc-wasm/tests/fixtures/world_scenario_v4.json (the default V4 physics) replayed through
 *     WasmWorkerTransport (applySetup as LCS4, spawnCar, initTrackEvolution, setWaterMm, sendInput, step, stateHash)
 *     on st and mt, in copy mode and over a SharedArrayBuffer: each reaches the state SHA-256 the native Rust test
 *     locks, bit for bit; SabHudRuntime reads speed, RPM, fuel, 0.45 mm of standing water, tyre and brake pad
 *     temperatures, the HUD frame its V4 tyre fields (pneumatic trail, hydroplane lift), V4RenderBridge cars 0..3
 *     valid with car 0 the player and each wheel's water flux and the diffuser's flow, and the live track flux:
 *     64 sectors over the 1500 m lap at 30 °C, rubber laid, the asphalt warmed, spray in the wet
 *  1b. Both locked scenarios straight on each build's WasmSimWorld, stepping a 23,808-byte image as
 *     scripts/verify-wasm-determinism.mjs does: V4 (`new()`) reaches all three digests (state, final image, every
 *     call's image), V3 (`new_v3()`) its own; the V4 track flux evolves from call to call
 *  2. The V4 scenario through V4DriveController (`?sim=wasm-st`, `?sim=wasm-mt`): the same hash, read through its tick()
 *  3. A real track: LCTG / LCTW encoded by track-codec.ts from colliders built by TrackColliderQuery / TrackWallQuery
 *     (ground at y = 5, a wall at x = 40) load into the real WASM; fleet cars with no built-in code (lc25 = 2,
 *     lc-lmdh = 6) are refused until registered with registerCarConfigJson, then drive on that ground and the wall
 *     stops the one driven at it
 *  4. carConfigToJson's AMG GT3 and the committed crates/lc-sim/data/amg_gt3.json, registered under one code in two
 *     worlds, step to the same state
 *  5. src/lib/sim/transport/*.ts (not the tests): no DOM, no three.js, no React
 *  6. Every car in the game (VEHICLE_CODES, 30) on the default V4: the 28 with no built-in code registered from the
 *     /play adapter's envelope (serializeCarConfigEnvelopeJson: the config and the garage's tables), each spawned as car 0 on the real track and driven: on the ground,
 *     finite, moving; st and mt end on the same state (the fleet digest is printed)
 *  7. /play's V4PlaySession (`?sim=wasm-st`, autoStep as on the page): an lc-lmdh registered, set up and spawned at
 *     the TS car's pose on the real track, driven by frame(), drawn by drawnPose() where the sim has it; the track
 *     evolution started over the circuit's lap, so the WebGPU track flux (TrackFluxGpu, on a stand-in renderer)
 *     carries 64 sectors and the road (kit.v4Asphalt) is told they are live; and what /play does with the drawn car
 *     each frame (drawnPose, drawnVelocity, drawnVisuals on the track's collider, cameraCar and the camera's reads)
 *     allocates nothing (< 2 B a frame, --expose-gc, with three.js's WebGPU build loaded as on the page)
 *  8. The driver layer on the real WASM (st): lc26, lc25, amg-gt3, lc-lmdh, f1-2007 and porsche-911-rsr, each
 *     registered by its envelope, its semi-pro driver aids (serializeDriverAidsJson) applied (`setDriverAids` true),
 *     spawned at rest on open ground: settled, the pose's model origin sits on the road (not up at the CG) and
 *     V4VisualBridge puts the hubs a wheel radius above it (the first four); then from a standing start at full
 *     throttle each passes 120 km/h straight, and with the right key then held (kbSteer +1) turns right without spinning
 *  9. The amg-gt3 on the real WASM (st) as /play draws it under `?sim=v4`: what the engine and kerb audio are fed
 *     (V4VisualBridge's telemetry, over a TS car stand-in that is stopped in first at idle in the grass, as the shadow
 *     car was in the report) is V4's: in 6th its gear and rpm the pose's and the HUD frame's, the shaft turning with the
 *     rear wheels, the road under every wheel; and on the straight with no steering at a held 100, 180 and 250 km/h
 *     the pose does not rock (roll, roll rate, yaw rate, steer and the hubs left against right, logged), and the roll
 *     a short steer pulse sets off rings down once it is let go
 * 10. /play's V4PlaySession over a SharedArrayBuffer, a 50 ms frame (a command in three pieces): between the pieces the
 *     pose published is drawn carried by the sim time it has not run yet, to where the whole command has it, and
 *     latePose() still waits for the whole command
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
// (three.js's WebGPU build loaded first, as on the page: it changes how number fields of object literals are stored)
import "three/webgpu";
import * as THREE from "three";
import type { CarTelemetry, VehicleModelId } from "@/types/f1";
import { SabHudRuntime } from "@/components/hud/sab-hud-source";
import { V4RenderBridge } from "../../render/v4-sab-bridge";
import { V4DriveController } from "../../v4-drive-controller";
import { V4PlaySession } from "../../v4-session-adapter";
import { serializeCarConfigEnvelopeJson, serializeDriverAidsJson } from "../../v4-aids-serializer";
import { V4VisualBridge } from "../../v4-visual-bridge";
import { VEHICLE_MODELS } from "../../cars/vehicle-models";
import { DEFAULT_PLAYER_SETTINGS } from "../../settings/player-settings";
import type { TyreVisualState } from "../simulator-car";
import type { ChassisSetup } from "../car-setup";
import { TrackColliderQuery, TrackWallQuery, type TrackColliderBuffers, type TrackWallBuffers } from "../f12026-car/TrackColliderQuery";
import { AMG_GT3_CONFIG } from "../gt3/AmgGt3Config";
import { LC25_CAR_CONFIG } from "../f12025-car/Lc25Config";
import { LC_LMDH_CONFIG } from "../proto/LcLmdhConfig";
import {
  BACKEND_MODE,
  CarPoseFrame,
  FieldFrame,
  IncidentEntry,
  SAB_FIELD_OFFSET,
  HudFrame,
  InputCommand,
  type InputCommandView,
  MAX_GRID_CARS,
  POSE_FLAG,
  SAB_FLUX_OFFSET,
  SAB_CMD_OFFSET,
  SAB_HUD_OFFSET,
  SAB_POSES_OFFSET,
  SAB_TOTAL_BYTES,
  type SimSharedBufferView,
  SimSharedHeader,
  TrackSectorEntry,
  TrackSectorFluxBuffer,
} from "./abi";
import { decodeChassisSetupWire, encodeChassisSetupWire } from "./setup-wire";
import { VEHICLE_CODES, VEHICLE_CODE_AMG_GT3, carConfigToJson, isBuiltinVehicleCode, vehicleCodeOf } from "./vehicle-codes";
import { MT_GLUE, ST_GLUE, detectWasmCapabilities, type SimWasmMode, type SimWasmModule, type WasmCapabilities } from "./wasm-loader";
import { createWasmWorkerCore, type WorkerPortLike } from "./wasm-sim-worker";
import type { WasmSimWorldLike } from "./wasm-loader";
import { REMOTE_INCIDENT_BASE, V4RemoteFeed } from "../v4-remote-cars";
import type { InterpolatedPeerState } from "../multiplayer-sync";
import { createTrackFlux } from "../../render/webgpu/track-flux";
import type { TrackFluxCoords, TrackFluxLine } from "../../render/webgpu";
import { WasmWorkerError, WasmWorkerTransport, type SpawnPose, type WorkerLike } from "./wasm-worker-transport";

const here = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(here, "../../../..");

/** The digests crates/lc-wasm/tests/world_determinism.rs locks for the V4 scenario (the default physics) */
const LOCKED_V4 = {
  state_sha256: "2aa9a0befe3ad620f55849a9608ce4569911864ffe13ee003dcc512ee747ae16",
  sab_sha256: "c31b4980aaaf71410a742b6eca137b0774aa25ed8a59e2ea537bee55777e567a",
  sab_chain_sha256: "96d856f61bd51555cabba4b8dfec0f147aacc248a757e11a8f582a2b093649d9",
};
/** A digest as the checks name it: its first 8 and last 4 hex digits */
const short = (h: string): string => `${h.slice(0, 8)}…${h.slice(-4)}`;
/** ... and for the V3 scenario on `WasmSimWorld.new_v3()` */
const LOCKED_V3_STATE_SHA256 = "34869208978d7acae7ae947c9a57a5ec36b056982170cb77e82b74deae02c8e4";
const LOCKED_STATE_SHA256 = LOCKED_V4.state_sha256;

interface ScenarioOp {
  op: "setup" | "spawn" | "water" | "evolution";
  length_m?: number;
  base_c?: number;
  car?: number;
  lcs4?: string;
  vehicle?: number;
  x?: number;
  y?: number;
  z?: number;
  yaw?: number;
  speed?: number;
  mm?: number;
}
interface ScenarioCommand {
  throttle: number;
  brake: number;
  steer: number;
  flags: number;
}
interface Scenario {
  ops: ScenarioOp[];
  steps_per_call: number;
  commands: ScenarioCommand[];
  expect: { state_sha256: string; sab_sha256: string; sab_chain_sha256: string };
}
const fixture = (name: string): Scenario => JSON.parse(readFileSync(path.join(ROOT, "crates/lc-wasm/tests/fixtures", name), "utf8")) as Scenario;
/** The V4 scenario: four cars, both setups, the live track evolution on a 1500 m lap at 30 °C, 0.45 mm of water */
const SCENARIO = fixture("world_scenario_v4.json");
const SCENARIO_V3 = fixture("world_scenario.json");

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}
/**
 * A wall-clock measurement taken over repeats: its fastest, median and slowest (ms). A real slowdown moves the fastest;
 * a busy machine moves single repeats
 */
function timings(ms: readonly number[]): { min: number; median: number; max: number; text: string } {
  const s = [...ms].sort((a, b) => a - b);
  const h = s.length >> 1;
  const median = s.length % 2 === 1 ? s[h] : (s[h - 1] + s[h]) / 2;
  return { min: s[0], median, max: s[s.length - 1], text: `min ${s[0].toFixed(2)} ms, median ${median.toFixed(2)} ms, max ${s[s.length - 1].toFixed(2)} ms over ${s.length}` };
}
async function run(section: string, fn: () => Promise<void>): Promise<void> {
  const before = failures;
  try {
    await fn();
  } catch (err) {
    failures++;
    console.log(`FAIL  ${section}: threw ${err instanceof Error ? err.stack : String(err)}`);
  }
  console.log(`${failures === before ? "PASS" : "FAIL"}  ${section}`);
}
async function rejection(p: Promise<unknown>): Promise<Error | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

const unhex = (hex: string): Uint8Array => Uint8Array.from({ length: hex.length / 2 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
const finite = (a: ArrayLike<number>): boolean => Array.from(a).every(Number.isFinite);
/** A pose's model origin (the CG less its height, `CarPoseFrame.pos`) on the road at `groundY`, not up at the CG */
const onRoad = (y: number, groundY: number): boolean => Math.abs(y - groundY) < 0.06;

// ---- the real builds

const GLUE: Record<SimWasmMode, { js: string; wasm: string }> = {
  st: { js: "public/wasm/st/lc-sim-st.js", wasm: "public/wasm/st/lc-sim-st_bg.wasm" },
  mt: { js: "public/wasm/mt/lc-sim-mt.js", wasm: "public/wasm/mt/lc-sim-mt_bg.wasm" },
};

interface RealGlue {
  initSync(init: { module: BufferSource; memory?: WebAssembly.Memory }): unknown;
  WasmSimWorld: SimWasmModule["WasmSimWorld"];
  initThreadPool?: (n: number) => Promise<unknown>;
  abi_total_bytes(): number;
  abi_layout_fingerprint_hex(): string;
  wasm_has_threads(): boolean;
}

type RealModule = SimWasmModule & { hasThreads: () => boolean; newV3: () => WasmSimWorldLike };
const modules = new Map<SimWasmMode, Promise<RealModule>>();
/** The build as the loader gets it; its `default()` instantiates from the file's bytes (once a process) */
function realModule(mode: SimWasmMode): Promise<RealModule> {
  let m = modules.get(mode);
  if (!m) {
    m = (async () => {
      // The mt glue's rayon helper listens on `self` when it loads; Node has none
      const g = globalThis as { self?: unknown };
      if (g.self === undefined) g.self = new EventTarget();
      const glue = (await import(pathToFileURL(path.join(ROOT, GLUE[mode].js)).href)) as RealGlue;
      const bytes = readFileSync(path.join(ROOT, GLUE[mode].wasm));
      return {
        WasmSimWorld: glue.WasmSimWorld,
        initThreadPool: glue.initThreadPool,
        abi_total_bytes: () => glue.abi_total_bytes(),
        abi_layout_fingerprint_hex: () => glue.abi_layout_fingerprint_hex(),
        hasThreads: () => glue.wasm_has_threads(),
        newV3: () => (glue.WasmSimWorld as unknown as { new_v3(): WasmSimWorldLike }).new_v3(),
        default: async (init?: { memory?: WebAssembly.Memory }) => glue.initSync({ module: bytes, memory: init?.memory }),
      };
    })();
    modules.set(mode, m);
  }
  return m;
}

const validate = (b: Uint8Array<ArrayBuffer>): boolean => WebAssembly.validate(b);
/** A cross-origin isolated engine with SIMD128 and threads (Node has both): the mt build loads, nothing falls back */
const MT_CAPS: WasmCapabilities = detectWasmCapabilities({ crossOriginIsolated: true, SharedArrayBuffer, Atomics, validate, hardwareConcurrency: 8 });
/** Not isolated: the st build, and copy mode unless a SharedArrayBuffer is asked for */
const ST_CAPS: WasmCapabilities = detectWasmCapabilities({ crossOriginIsolated: false, SharedArrayBuffer, Atomics, validate, hardwareConcurrency: 8 });

interface WorkerRig {
  worker: WorkerLike;
  /** The glue URLs the loader asked for */
  loaded: string[];
  end(): void;
}

/** The real worker core on a MessageChannel, loading the real builds */
function workerRig(caps: WasmCapabilities): WorkerRig {
  const ch = new MessageChannel();
  const loaded: string[] = [];
  createWasmWorkerCore(ch.port2 as unknown as WorkerPortLike, {
    loadOptions: {
      capabilities: caps,
      threads: 1,
      importModule: async (url: string) => {
        loaded.push(url);
        if (url.endsWith(MT_GLUE)) return realModule("mt");
        if (url.endsWith(ST_GLUE)) return realModule("st");
        throw new Error(`unexpected glue ${url}`);
      },
    },
    close: () => ch.port2.close(),
  });
  const worker: WorkerLike = {
    postMessage: (m, t) => ch.port1.postMessage(m, t as never),
    onmessage: null,
    onerror: null,
    terminate: () => ch.port1.close(),
  };
  ch.port1.onmessage = (ev) => worker.onmessage?.({ data: ev.data });
  return {
    worker,
    loaded,
    end() {
      ch.port1.close();
      ch.port2.close();
    },
  };
}

// ---- the scenario

/** What the scenario drives: a transport, or the controller (whose own transport takes the setups unclamped) */
interface ScenarioTarget {
  applySetup(carIdx: number, setup: ReturnType<typeof decodeChassisSetupWire>): Promise<void>;
  spawnCar(carIdx: number, code: number, pose: SpawnPose): Promise<void>;
  setWaterMm(mm: number): Promise<void>;
  initTrackEvolution(lengthM: number, baseC: number): Promise<void>;
  sendInput(write: (cmd: InputCommandView) => void): boolean;
  step(steps: number): Promise<number>;
  stateHash(): Promise<string>;
}

/** Every byte of a command slot cleared (the slots are reused), then the fields the native test writes */
function writeCommand(c: InputCommandView, cmd: ScenarioCommand, dtS: number): void {
  new Uint8Array(c.view.buffer, c.view.byteOffset + c.base, InputCommand.size).fill(0);
  c.set(InputCommand.f.flags, cmd.flags);
  c.set(InputCommand.f.frame_dt_s, dtS);
  c.set(InputCommand.f.throttle, cmd.throttle);
  c.set(InputCommand.f.brake, cmd.brake);
  c.set(InputCommand.f.steer, cmd.steer);
  c.set(InputCommand.f.folded_frames, 1);
}

async function replayScenario(t: ScenarioTarget, label: string): Promise<{ hash: string; ticks: number[] }> {
  for (const op of SCENARIO.ops) {
    if (op.op === "setup") {
      const wire = unhex(op.lcs4!);
      const setup = decodeChassisSetupWire(wire);
      // The transport re-encodes it: the bytes the world gets are the fixture's
      check(`${label}: car ${op.car}'s LCS4 re-encodes byte for byte`, sameBytes(new Uint8Array(encodeChassisSetupWire(setup)), wire));
      await t.applySetup(op.car!, setup);
    } else if (op.op === "spawn") {
      await t.spawnCar(op.car!, op.vehicle!, { x: op.x!, y: op.y!, z: op.z!, yawRad: op.yaw!, speedMs: op.speed! });
    } else if (op.op === "evolution") {
      await t.initTrackEvolution(op.length_m!, op.base_c!);
    } else {
      await t.setWaterMm(op.mm!);
    }
  }
  const steps = SCENARIO.steps_per_call;
  const ticks: number[] = [];
  for (const cmd of SCENARIO.commands) {
    if (!t.sendInput((c) => writeCommand(c, cmd, steps * 0.002))) throw new Error(`${label}: sendInput refused`);
    ticks.push(await t.step(steps));
  }
  return { hash: await t.stateHash(), ticks };
}

const BASE = { speedKmh: 0, rpm: 0, gear: 0, throttle: 0, brake: 0, clutch: 0, steering: 0 } as unknown as CarTelemetry;
const wantTicks = (sc: Scenario): string => sc.commands.map((_, k) => (k + 1) * sc.steps_per_call).join();
const WANT_TICKS = wantTicks(SCENARIO);
const FINAL_TICK = SCENARIO.commands.length * SCENARIO.steps_per_call;
const N_CARS = SCENARIO.ops.filter((o) => o.op === "spawn").length;
const WATER_MM = SCENARIO.ops.find((o) => o.op === "water")!.mm!;
const EVOLUTION = SCENARIO.ops.find((o) => o.op === "evolution")!;

const HF = HudFrame.f;
const PF = CarPoseFrame.f;
const FF = TrackSectorFluxBuffer.f;
const SF = TrackSectorEntry.f;
const f32s = (dv: DataView, at: number, n: number): number[] => Array.from({ length: n }, (_, i) => dv.getFloat32(at + i * 4, true));

/** The track flux's sectors at `at`: the sums and extremes the checks read */
function fluxSummary(dv: DataView, at: number) {
  const count = dv.getUint32(at + FF.sector_count.offset, true);
  const sector = (i: number, f: { offset: number }) => dv.getFloat32(at + FF.sectors.offset + i * TrackSectorEntry.size + f.offset, true);
  const all = (f: { offset: number }) => Array.from({ length: count }, (_, i) => sector(i, f));
  const fields = [SF.rubber, SF.marbles, SF.water_depth_mm, SF.drying_ribbon, SF.temp_delta_c, SF.spray_flux];
  return {
    seq: dv.getUint32(at + FF.seq.offset, true),
    count,
    lengthM: dv.getFloat32(at + FF.track_length_m.offset, true),
    baseC: dv.getFloat32(at + FF.base_track_temp_c.offset, true),
    finite: fields.every((f) => all(f).every(Number.isFinite)),
    rubberMax: Math.max(0, ...all(SF.rubber)),
    rubberSum: all(SF.rubber).reduce((a, b) => a + b, 0),
    warmest: Math.max(-Infinity, ...all(SF.temp_delta_c)),
    tempSum: all(SF.temp_delta_c).reduce((a, b) => a + b, 0),
    spray: all(SF.spray_flux).reduce((a, b) => a + b, 0),
    water: all(SF.water_depth_mm),
  };
}

/**
 * The V4 fields of the scenario's end (as crates/lc-wasm/tests/world_determinism.rs checks them natively): the HUD's
 * brake pads, pneumatic trail and hydroplane lift, every car's wheel water flux and diffuser flow, and the live
 * 64-sector track flux. `hudAt`, `fluxAt` and `poseAt` say where the frames are in `dv`
 */
function checkV4Fields(label: string, dv: DataView, hudAt: number, fluxAt: number, poseAt: (car: number) => number): void {
  const pads = f32s(dv, hudAt + HF.brake_pad_temp_c.offset, 4);
  const trail = f32s(dv, hudAt + HF.pneumatic_trail_m.offset, 4);
  const lift = f32s(dv, hudAt + HF.hydroplane_lift_frac.offset, 4);
  check(`${label}: HUD brake pad temperatures, finite and warm`, pads.every((t) => Number.isFinite(t) && t > 0), pads.join(" "));
  check(`${label}: HUD pneumatic trail, finite, non-zero`, finite(trail) && trail.some((t) => t > 0), trail.join(" "));
  check(`${label}: HUD hydroplane lift in the wet, finite, non-zero`, finite(lift) && lift.some((t) => t > 0), lift.join(" "));
  const poses = Array.from({ length: N_CARS }, (_, car) => {
    const at = poseAt(car);
    return { flags: dv.getUint32(at + PF.flags.offset, true), water: f32s(dv, at + PF.wheel_water_flux.offset, 4), diffuser: dv.getFloat32(at + PF.diffuser_vel_ms.offset, true) };
  });
  check(
    `${label}: cars 0..${N_CARS - 1}: every wheel's water flux and the diffuser's flow, finite, non-zero`,
    poses.every((p) => (p.flags & POSE_FLAG.VALID) !== 0 && finite(p.water) && p.water.every((x) => x > 0) && Number.isFinite(p.diffuser) && p.diffuser > 10),
    poses.map((p) => `${p.water.map((x) => x.toFixed(3)).join("/")} ${p.diffuser.toFixed(2)}`).join("; ")
  );
  const f = fluxSummary(dv, fluxAt);
  console.log(`      ${label}: flux seq ${f.seq}, ${f.count} sectors, rubber max ${f.rubberMax.toFixed(6)}, warmest ${f.warmest.toFixed(6)} °C, spray ${f.spray.toFixed(4)} L/s`);
  check(
    `${label}: the live track flux: 64 sectors over the ${EVOLUTION.length_m} m lap at ${EVOLUTION.base_c} °C, published each step`,
    f.count === 64 && f.seq === FINAL_TICK && Math.abs(f.lengthM - EVOLUTION.length_m!) < 1e-3 && Math.abs(f.baseC - EVOLUTION.base_c!) < 1e-3,
    JSON.stringify({ seq: f.seq, count: f.count, len: f.lengthM, base: f.baseC })
  );
  check(
    `${label}: the flux evolves: rubber laid, the asphalt warmed, spray in the wet, ${WATER_MM} mm on every sector`,
    f.finite && f.rubberMax > 0.65 && f.warmest > 0 && f.spray > 0 && f.water.every((w) => Math.abs(w - WATER_MM) < 1e-6),
    `${f.rubberMax} ${f.warmest} ${f.spray}`
  );
}

/** The front slot of a triple-buffered section */
function frontSlot(view: SimSharedBufferView, section: "pose" | "hud" | "flux"): number {
  const taken = { slot: 0, seq: 0 };
  view.acquire(section, taken);
  return taken.slot;
}

/** What the HUD and the renderer read off the buffer after the scenario */
function checkReadSide(label: string, view: SimSharedBufferView, mode: SimWasmMode, hud: SabHudRuntime, bridge: V4RenderBridge): void {
  const s = hud.getSnapshot();
  const r = hud.raw;
  check(`${label}: HUD frame read, ${mode}'s backend`, r.tickSeq === FINAL_TICK && r.backendMode === (mode === "mt" ? BACKEND_MODE.WASM_MT : BACKEND_MODE.WASM_ST) && hud.stats.torn === 0, JSON.stringify({ tick: r.tickSeq, mode: r.backendMode }));
  check(`${label}: HUD speed and RPM live`, Number.isFinite(s.speedKmh) && s.speedKmh > 100 && Number.isFinite(s.rpm) && s.rpm > 1000, `${s.speedKmh} km/h ${s.rpm} rpm`);
  check(`${label}: HUD fuel`, Number.isFinite(s.fuelKg) && s.fuelKg > 0, `${s.fuelKg} kg`);
  check(`${label}: HUD standing water ${WATER_MM} mm`, r.waterDepthMm === Math.fround(WATER_MM), `${r.waterDepthMm}`);
  check(
    `${label}: HUD tyre and brake temperatures`,
    finite(r.tyreSurfaceTempC) && finite(r.tyreBulkTempC) && Array.from(r.tyreSurfaceTempC).every((t) => t > 0 && t < 400) && Array.from(r.brakeDiscTempC).every((t) => t > 0 && t < 1500),
    `${Array.from(r.tyreSurfaceTempC).slice(0, 3).join(" ")} / ${Array.from(r.brakeDiscTempC).join(" ")}`
  );
  const p = bridge.poses;
  const cars = Array.from({ length: N_CARS }, (_, i) => i);
  check(`${label}: poses of cars 0..${N_CARS - 1} valid, car 0 the player`, cars.every((i) => p[i].valid && finite(p[i].pos) && finite(p[i].quat)) && (p[0].flags & POSE_FLAG.PLAYER) !== 0 && cars.slice(1).every((i) => (p[i].flags & POSE_FLAG.PLAYER) === 0));
  check(`${label}: no car past index ${N_CARS - 1}`, p.slice(N_CARS, MAX_GRID_CARS).every((c) => !c.valid));
  check(`${label}: the player moved forward (+Z) at speed`, p[0].pos[2] > 15 && p[0].speedKmh > 100, `${p[0].pos[2]} m ${p[0].speedKmh} km/h`);
  check(`${label}: the bridge's wheel water flux and diffuser flow (V4 pose fields)`, cars.every((i) => p[i].wheelWaterFlux.every((x) => Number.isFinite(x) && x > 0) && p[i].diffuserVelMs > 10));
  // (the controller's tick() may have read the newest flux already)
  bridge.pollFlux();
  check(`${label}: the bridge read the track flux: 64 sectors`, bridge.fluxMeta.seq === FINAL_TICK && bridge.fluxMeta.sectorCount === 64 && bridge.fluxMeta.trackLengthM === Math.fround(EVOLUTION.length_m!), JSON.stringify(bridge.fluxMeta));
  const poseSlot = frontSlot(view, "pose");
  checkV4Fields(label, view.view, view.hudOffset(frontSlot(view, "hud")), view.fluxOffset(frontSlot(view, "flux")), (car) => view.poseOffset(poseSlot, car));
}

/** A scenario straight on a world, stepping a 23,808-byte image as scripts/verify-wasm-determinism.mjs does */
function stepImage(world: WasmSimWorldLike, sc: Scenario, afterCall?: (k: number, dv: DataView) => void): { state: string; sab: string; chain: string; ticks: number[]; image: Uint8Array } {
  for (const op of sc.ops) {
    if (op.op === "setup") world.load_setup_lcs4(op.car!, unhex(op.lcs4!));
    else if (op.op === "spawn") world.spawn_car(op.car!, op.vehicle!, op.x!, op.y!, op.z!, op.yaw!, op.speed!);
    else if (op.op === "water") world.set_water_mm(op.mm!);
    else world.init_track_evolution!(op.length_m!, op.base_c!);
  }
  const image = new Uint8Array(SAB_TOTAL_BYTES);
  const dv = new DataView(image.buffer);
  const cmd = SAB_CMD_OFFSET;
  const chain = createHash("sha256");
  const ticks: number[] = [];
  sc.commands.forEach((c, k) => {
    image.fill(0, cmd, cmd + InputCommand.size);
    dv.setUint32(cmd + InputCommand.f.seq.offset, k + 1, true);
    dv.setUint32(cmd + InputCommand.f.flags.offset, c.flags, true);
    dv.setFloat64(cmd + InputCommand.f.frame_dt_s.offset, sc.steps_per_call * 0.002, true);
    dv.setFloat32(cmd + InputCommand.f.throttle.offset, c.throttle, true);
    dv.setFloat32(cmd + InputCommand.f.brake.offset, c.brake, true);
    dv.setFloat32(cmd + InputCommand.f.steer.offset, c.steer, true);
    dv.setUint32(cmd + InputCommand.f.folded_frames.offset, 1, true);
    dv.setUint32(SimSharedHeader.f.ffb_write_idx.offset, 0, true);
    ticks.push(world.step_500hz(image, sc.steps_per_call));
    chain.update(image);
    afterCall?.(k, dv);
  });
  const state = world.state_sha256_hex();
  world.free();
  return { state, sab: createHash("sha256").update(image).digest("hex"), chain: chain.digest("hex"), ticks, image };
}

// ---- a track built by the real collider builders

/** Ground 400 x 400 m at y = 5, one wall along x = 40 (its road-facing side at 39.5) */
function realTrack(): { ground: TrackColliderBuffers; walls: TrackWallBuffers } {
  const root = new THREE.Group();
  const g = new THREE.PlaneGeometry(400, 400, 8, 8);
  g.rotateX(-Math.PI / 2);
  g.translate(0, 5, 0);
  const road = new THREE.Mesh(g, new THREE.MeshBasicMaterial());
  road.name = "Track_Collider_Road";
  road.userData.surface = "road";
  root.add(road);
  const wg = new THREE.BoxGeometry(1, 2, 400);
  wg.translate(40, 6, 0);
  const wall = new THREE.Mesh(wg, new THREE.MeshBasicMaterial());
  wall.name = "Track_Collider_Wall_1";
  root.add(wall);
  return { ground: TrackColliderQuery.fromTrackRoot(root).toBuffers(), walls: TrackWallQuery.fromTrackRoot(root).toBuffers() };
}

/** Open ground at y = 2 (2 km square, a wall far off at x = 900) for the driver-layer runs */
const OPEN_GROUND_Y = 2;
function openTrack(): { ground: TrackColliderBuffers; walls: TrackWallBuffers } {
  const root = new THREE.Group();
  const g = new THREE.PlaneGeometry(2000, 2000, 16, 16);
  g.rotateX(-Math.PI / 2);
  g.translate(0, OPEN_GROUND_Y, 0);
  const road = new THREE.Mesh(g, new THREE.MeshBasicMaterial());
  road.name = "Track_Collider_Road";
  road.userData.surface = "road";
  root.add(road);
  const wg = new THREE.BoxGeometry(1, 2, 2000);
  wg.translate(900, OPEN_GROUND_Y + 1, 0);
  const wall = new THREE.Mesh(wg, new THREE.MeshBasicMaterial());
  wall.name = "Track_Collider_Wall_1";
  root.add(wall);
  return { ground: TrackColliderQuery.fromTrackRoot(root).toBuffers(), walls: TrackWallQuery.fromTrackRoot(root).toBuffers() };
}

async function main(): Promise<void> {
  console.log(`node ${process.version} ${process.platform}-${process.arch}`);
  const missing = Object.values(GLUE).flatMap((g) => [g.js, g.wasm]).filter((f) => !existsSync(path.join(ROOT, f)));
  if (missing.length) {
    console.log(`FAIL  the real WASM builds are missing (${missing.join(", ")}): run bash scripts/build-wasm.sh`);
    process.exit(1);
  }
  check(
    "the V4 fixture locks the three digests this test expects",
    SCENARIO.expect.state_sha256 === LOCKED_V4.state_sha256 && SCENARIO.expect.sab_sha256 === LOCKED_V4.sab_sha256 && SCENARIO.expect.sab_chain_sha256 === LOCKED_V4.sab_chain_sha256
  );
  check("MT_CAPS can run mt (real SIMD128 and threads probes); ST_CAPS cannot", MT_CAPS.mtCapable && MT_CAPS.simd128 && MT_CAPS.threads && !ST_CAPS.mtCapable);
  const hashes: string[] = [];
  const goldens: string[] = [];
  for (const [mode, shared] of [
    ["st", false],
    ["st", true],
    ["mt", true],
    ["mt", false],
  ] as const) {
    const label = `${mode} ${shared ? "SharedArrayBuffer" : "copy mode"}`;
    await run(`1. world scenario through WasmWorkerTransport, ${label}`, async () => {
      const w = workerRig(mode === "mt" ? MT_CAPS : ST_CAPS);
      const t = new WasmWorkerTransport({ createWorker: () => w.worker, shared, autoStep: false, load: mode === "st" ? { forceMode: "st" } : {} });
      try {
        const ready = await t.init();
        check(`${label}: ready as ${mode}, nothing fell back`, ready.mode === mode && ready.fallbackReason === null && ready.useSab === shared && ready.threads === 1, JSON.stringify(ready));
        check(`${label}: the loader asked for the ${mode} glue only`, w.loaded.length === 1 && w.loaded[0].endsWith(mode === "mt" ? MT_GLUE : ST_GLUE), w.loaded.join());
        goldens.push(ready.goldenSha256);
        const { hash, ticks } = await replayScenario(t, label);
        hashes.push(hash);
        console.log(`      ${label}: state_sha256 ${hash}`);
        check(`${label}: ticks ${WANT_TICKS}`, ticks.join() === WANT_TICKS, ticks.join());
        check(`${label}: state_sha256 = Rust's locked digest, bit for bit`, hash === LOCKED_STATE_SHA256, hash);
        const hud = new SabHudRuntime(t.sab, BASE, { scheduler: null });
        const bridge = new V4RenderBridge(t.sab);
        check(`${label}: a new HUD frame and poses to read`, hud.poll() && bridge.pollPoses());
        checkReadSide(label, t.sab, mode, hud, bridge);
        check(`${label}: the transport never failed`, t.failed === null);
        await t.dispose();
      } finally {
        w.end();
      }
    });
  }
  for (const mode of ["st", "mt"] as const) {
    const m = await realModule(mode);
    check(`1. ${mode}: the real build answered (wasm_has_threads ${mode === "mt"})`, m.hasThreads() === (mode === "mt"));
  }
  check("1. all four runs agree, and st and mt start from the same empty world", hashes.length === 4 && new Set(hashes).size === 1 && goldens.length === 4 && new Set(goldens).size === 1, `${hashes.join(" ")} | ${goldens.join(" ")}`);

  for (const mode of ["st", "mt"] as const) {
    await run(`1b. both locked scenarios straight on the ${mode} build's WasmSimWorld: V4 (new()) and V3 (new_v3())`, async () => {
      const m = await realModule(mode);
      const Ctor = m.WasmSimWorld!;
      const early: ReturnType<typeof fluxSummary>[] = [];
      const v4 = stepImage(new Ctor(), SCENARIO, (k, dv) => {
        if (k === 0 || k === 5) early.push(fluxSummary(dv, SAB_FLUX_OFFSET));
      });
      console.log(`      1b. ${mode} V4: state_sha256 ${v4.state} sab_sha256 ${v4.sab} sab_chain_sha256 ${v4.chain}`);
      check(`1b. ${mode} V4: ticks ${wantTicks(SCENARIO)}`, v4.ticks.join() === WANT_TICKS, v4.ticks.join());
      check(`1b. ${mode} V4: state_sha256 = the locked ${short(LOCKED_V4.state_sha256)}`, v4.state === LOCKED_V4.state_sha256, v4.state);
      check(`1b. ${mode} V4: sab_sha256 = the locked ${short(LOCKED_V4.sab_sha256)}`, v4.sab === LOCKED_V4.sab_sha256, v4.sab);
      check(`1b. ${mode} V4: sab_chain_sha256 = the locked ${short(LOCKED_V4.sab_chain_sha256)}`, v4.chain === LOCKED_V4.sab_chain_sha256, v4.chain);
      const dv = new DataView(v4.image.buffer);
      checkV4Fields(`1b. ${mode} V4`, dv, SAB_HUD_OFFSET, SAB_FLUX_OFFSET, (car) => SAB_POSES_OFFSET + car * CarPoseFrame.size);
      const last = fluxSummary(dv, SAB_FLUX_OFFSET);
      check(
        `1b. ${mode} V4: the flux moves from call to call (seq, rubber, asphalt temperature)`,
        early.length === 2 && early[0].count === 64 && early[0].seq === SCENARIO.steps_per_call && early[1].seq === 6 * SCENARIO.steps_per_call && last.seq === FINAL_TICK &&
          early[0].rubberSum !== last.rubberSum && early[0].tempSum !== early[1].tempSum && early[1].tempSum !== last.tempSum,
        early.map((e) => `${e.seq}:${e.rubberSum}:${e.tempSum}`).join(" ") + ` ${last.seq}:${last.rubberSum}:${last.tempSum}`
      );
      const v3 = stepImage(m.newV3(), SCENARIO_V3);
      console.log(`      1b. ${mode} V3: state_sha256 ${v3.state}`);
      check(`1b. ${mode} V3: the fixture locks the digest this test expects`, SCENARIO_V3.expect.state_sha256 === LOCKED_V3_STATE_SHA256);
      check(`1b. ${mode} V3: ticks ${wantTicks(SCENARIO_V3)}`, v3.ticks.join() === wantTicks(SCENARIO_V3), v3.ticks.join());
      check(`1b. ${mode} V3: state_sha256 = the locked 93038686…b448`, v3.state === LOCKED_V3_STATE_SHA256, v3.state);
      check(`1b. ${mode} V3: sab_sha256 and sab_chain_sha256 = the fixture's`, v3.sab === SCENARIO_V3.expect.sab_sha256 && v3.chain === SCENARIO_V3.expect.sab_chain_sha256, `${v3.sab} ${v3.chain}`);
      const v3Flux = fluxSummary(new DataView(v3.image.buffer), SAB_FLUX_OFFSET);
      check(`1b. ${mode} V3: no track evolution, so no sectors`, v3Flux.count === 0, `${v3Flux.count}`);
    });
  }

  for (const mode of ["st", "mt"] as const) {
    await run(`1c. ${mode}: another player's car fed by V4RemoteFeed (set_remote_cars) stops car 0, told as remote car 32`, async () => {
      const m = await realModule(mode);
      const Ctor = m.WasmSimWorld!;
      // Car 0 coasting at 20 m/s along +z; another player's AMG GT3 parked 8 m ahead, fed every call as drawn now
      const parked: InterpolatedPeerState = {
        peerId: "other",
        driverCode: "OTH",
        teamColorHex: "#ffffff",
        vehicle: "amg-gt3",
        position: new THREE.Vector3(0, 0.3, 8),
        quaternion: new THREE.Quaternion(),
        linearVelocity: new THREE.Vector3(0, 0, 0),
        steerAngle: 0,
        wheelRPMs: [0, 0, 0, 0],
        throttle: 0,
        brake: 1,
        trackS: 0,
        speedKmh: 0,
        isAiPeer: false,
        yawRateRadS: 0,
        contactReady: true,
      };
      const go = (fed: boolean) => {
        const w = new Ctor();
        w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0, 0, 0, 0, 20);
        const image = new Uint8Array(SAB_TOTAL_BYTES);
        const dv = new DataView(image.buffer);
        const feed = new V4RemoteFeed();
        for (let k = 0; k < 16; k++) {
          if (fed) {
            feed.begin();
            feed.add(parked, 0);
            w.set_remote_cars!(feed.end());
          }
          image.fill(0, SAB_CMD_OFFSET, SAB_CMD_OFFSET + InputCommand.size);
          dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.seq.offset, k + 1, true);
          dv.setFloat64(SAB_CMD_OFFSET + InputCommand.f.frame_dt_s.offset, 25 * 0.002, true);
          dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.folded_frames.offset, 1, true);
          w.step_500hz(image, 25);
        }
        const z = dv.getFloat64(SAB_POSES_OFFSET + CarPoseFrame.f.pos.offset + 16, true);
        const kmh = dv.getFloat32(SAB_POSES_OFFSET + CarPoseFrame.f.speed_kmh.offset, true);
        // Any field slot's incident ring: one of car 0 with remote car 0 (32)
        let remoteHit = false;
        for (let slot = 0; slot < 3; slot++) {
          const base = SAB_FIELD_OFFSET + slot * FieldFrame.size;
          const total = dv.getUint32(base + FieldFrame.f.incident_total.offset, true);
          for (let i = 0; i < Math.min(total, FieldFrame.f.incidents.count); i++) {
            const at = base + FieldFrame.f.incidents.offset + i * IncidentEntry.size;
            if (dv.getUint8(at + IncidentEntry.f.car_a.offset) === 0 && dv.getUint8(at + IncidentEntry.f.car_b.offset) === REMOTE_INCIDENT_BASE) remoteHit = true;
          }
        }
        w.free();
        return { z, kmh, remoteHit };
      };
      const free = go(false);
      const hit = go(true);
      console.log(`      1c. ${mode}: unfed z ${free.z.toFixed(2)} m ${free.kmh.toFixed(1)} km/h; fed z ${hit.z.toFixed(2)} m ${hit.kmh.toFixed(1)} km/h, remote incident ${hit.remoteHit}`);
      check(`1c. ${mode}: unfed, car 0 coasts through where the other car would be`, free.z > 12 && free.kmh > 50, `${free.z} ${free.kmh}`);
      check(`1c. ${mode}: fed, car 0 is stopped short of it and slowed`, hit.z < 8 && hit.kmh < free.kmh - 20, `${hit.z} ${hit.kmh}`);
      check(`1c. ${mode}: V4 tells the contact as remote car ${REMOTE_INCIDENT_BASE} (V4RemoteFeed slot 0)`, hit.remoteHit && !free.remoteHit);
    });
  }

  for (const mode of ["st", "mt"] as const) {
    await run(`2. world scenario through V4DriveController (?sim=wasm-${mode})`, async () => {
      const caps = mode === "mt" ? MT_CAPS : ST_CAPS;
      const w = workerRig(caps);
      const drive = new V4DriveController();
      try {
        const res = await drive.start({
          vehicle: "lc26",
          search: `?sim=wasm-${mode}`,
          env: { location: "https://librecorsa.org/play", capabilities: caps },
          transportOptions: { wasm: { createWorker: () => w.worker, autoStep: false } },
        });
        check(`2. ${mode}: backend wasm-${mode}, asked for by ?sim=`, res.backend === `wasm-${mode}` && res.requested === `wasm-${mode}` && drive.backendMode === (mode === "mt" ? BACKEND_MODE.WASM_MT : BACKEND_MODE.WASM_ST), JSON.stringify(res));
        const t = drive.transport!;
        check(`2. ${mode}: ${mode === "mt" ? "a SharedArrayBuffer" : "copy mode"}`, (t.view.buffer instanceof SharedArrayBuffer) === (mode === "mt"));
        const { hash, ticks } = await replayScenario(
          {
            // The fixture's setups as they are: drive.applySetup would clamp them to the LC26's sheet
            applySetup: (i, s) => t.applySetup(i, s),
            spawnCar: (i, c, p) => drive.spawnCar(i, c, p),
            setWaterMm: (mm) => drive.setWaterMm(mm),
            initTrackEvolution: (len, base) => drive.initTrackEvolution(len, base),
            sendInput: (wr) => drive.sendInput(wr),
            step: (n) => drive.step(n),
            stateHash: () => drive.stateHash(),
          },
          `2. ${mode}`
        );
        console.log(`      2. ${mode} via V4DriveController: state_sha256 ${hash}`);
        check(`2. ${mode}: ticks ${WANT_TICKS}`, ticks.join() === WANT_TICKS);
        check(`2. ${mode}: state_sha256 = Rust's locked digest, bit for bit`, hash === LOCKED_STATE_SHA256, hash);
        const tick = drive.tick(1000);
        check(`2. ${mode}: tick() saw new poses and a HUD frame`, tick.posesUpdated && tick.hudUpdated);
        checkReadSide(`2. ${mode}`, t.view, mode, drive.sabHud!, drive.coordinator!.bridge);
        await drive.dispose();
        check(`2. ${mode}: disposed`, drive.disposed && drive.transport === null);
      } finally {
        await drive.dispose();
        w.end();
      }
    });
  }

  const track = realTrack();
  for (const mode of ["st", "mt"] as const) {
    await run(`3. a real track (LCTG / LCTW) and registered fleet cars (lc25, lc-lmdh) on ${mode}`, async () => {
      const caps = mode === "mt" ? MT_CAPS : ST_CAPS;
      const w = workerRig(caps);
      const drive = new V4DriveController();
      try {
        await drive.start({ vehicle: "lc25", search: `?sim=wasm-${mode}`, env: { location: "https://librecorsa.org/play", capabilities: caps }, transportOptions: { wasm: { createWorker: () => w.worker, autoStep: false } } });
        check(`3. ${mode}: the collider and walls were built`, track.ground.tris.length >= 9 * 128 && track.walls.segments.length >= 6, `${track.ground.tris.length / 9} tris ${track.walls.segments.length / 6} segments`);
        await drive.loadTrack({ ground: track.ground, walls: track.walls });
        const lc25 = vehicleCodeOf("lc25");
        const lmdh = vehicleCodeOf("lc-lmdh");
        check(`3. ${mode}: lc25 = 2, lc-lmdh = 6, neither built in`, lc25 === 2 && lmdh === 6 && !isBuiltinVehicleCode(lc25) && !isBuiltinVehicleCode(lmdh));
        const refused = await rejection(drive.spawnCar(0, lc25, { x: 0, y: 0, z: 0, yawRad: Math.PI / 2, speedMs: 20 }));
        check(`3. ${mode}: lc25 refused before it is registered, the sim still up`, refused instanceof WasmWorkerError && refused.kind === "world" && drive.failed === null, String(refused?.message));
        await drive.registerCarConfigJson(lc25, carConfigToJson(LC25_CAR_CONFIG));
        await drive.registerCarConfigJson(lmdh, carConfigToJson(LC_LMDH_CONFIG));
        // The player heads +X (yaw pi/2: forward is (sin yaw, cos yaw)) at the wall; the LMDh +Z, the GT3 (built in) +Z
        await drive.spawnCar(0, lc25, { x: 0, y: 0, z: 0, yawRad: Math.PI / 2, speedMs: 20 });
        await drive.spawnCar(1, lmdh, { x: -20, y: 0, z: 0, yawRad: 0, speedMs: 15 });
        await drive.spawnCar(2, VEHICLE_CODE_AMG_GT3, { x: -40, y: 0, z: 0, yawRad: 0, speedMs: 15 });
        const cmd: ScenarioCommand = { throttle: 0.6, brake: 0, steer: 0, flags: 0 };
        let maxX = -Infinity;
        for (let k = 0; k < 100; k++) {
          drive.sendInput((c) => writeCommand(c, cmd, 0.05));
          await drive.step(25);
          drive.tick(k);
          maxX = Math.max(maxX, drive.coordinator!.bridge.poses[0].pos[0]);
        }
        const p = drive.coordinator!.bridge.poses;
        const hud = drive.sabHud!.getSnapshot();
        console.log(`      3. ${mode}: lc25 at (${p[0].pos[0].toFixed(2)}, ${p[0].pos[1].toFixed(2)}, ${p[0].pos[2].toFixed(2)}), lc-lmdh z ${p[1].pos[2].toFixed(1)} m at ${p[1].speedKmh.toFixed(1)} km/h, state ${await drive.stateHash()}`);
        check(`3. ${mode}: three cars, finite poses`, [0, 1, 2].every((i) => p[i].valid && finite(p[i].pos) && finite(p[i].quat) && finite(p[i].vel)));
        check(`3. ${mode}: every car's model origin on the loaded ground (y = 5), not the flat default (y = 0)`, [0, 1, 2].every((i) => onRoad(p[i].pos[1], 5)), [0, 1, 2].map((i) => p[i].pos[1].toFixed(3)).join());
        check(`3. ${mode}: the lc25 drove +X to the wall and the wall held it`, maxX > 30 && maxX < 39.5, `max x ${maxX}`);
        // Cars 1 and 2 are AI slots with no input of their own: they roll on from their spawn speed (54 km/h)
        check(`3. ${mode}: the lc-lmdh rolled +Z on its own config, straight`, p[1].pos[2] > 50 && p[1].speedKmh > 20 && p[1].speedKmh < 54 && Math.abs(p[1].pos[0] + 20) < 2, `${p[1].pos[0]} ${p[1].pos[2]} ${p[1].speedKmh}`);
        check(`3. ${mode}: the HUD reads the lc25 live`, Number.isFinite(hud.rpm) && hud.rpm > 0 && Number.isFinite(hud.speedKmh));
        check(`3. ${mode}: the sim never failed`, drive.failed === null);
        await drive.dispose();
      } finally {
        await drive.dispose();
        w.end();
      }
    });
  }

  await run("4. carConfigToJson's AMG GT3 steps exactly as crates/lc-sim/data/amg_gt3.json does", async () => {
    const committed = readFileSync(path.join(ROOT, "crates/lc-sim/data/amg_gt3.json"), "utf8");
    const states: string[] = [];
    for (const json of [carConfigToJson(AMG_GT3_CONFIG), committed]) {
      const w = workerRig(ST_CAPS);
      const t = new WasmWorkerTransport({ createWorker: () => w.worker, shared: false, autoStep: false, load: { forceMode: "st" } });
      try {
        await t.init();
        await t.registerCarConfigJson(40, json);
        await t.spawnCar(0, 40, { x: 0, y: 0, z: 0, yawRad: 0.1, speedMs: 30 });
        for (const cmd of SCENARIO.commands) {
          t.sendInput((c) => writeCommand(c, cmd, 0.05));
          await t.step(25);
        }
        states.push(await t.stateHash());
        await t.dispose();
      } finally {
        w.end();
      }
    }
    console.log(`      4. both: state_sha256 ${states[0]}`);
    check("4. the same state, bit for bit", states.length === 2 && states[0] === states[1] && /^[0-9a-f]{64}$/.test(states[0]), states.join(" "));
  });

  await run("5. src/lib/sim/transport: no DOM, no three.js, no React", async () => {
    const files = readdirSync(here).filter((f) => f.endsWith(".ts") && !f.endsWith("-test.ts"));
    check("5. the transport modules found", files.length >= 10 && files.includes("vehicle-codes.ts"), files.join());
    for (const f of files) {
      const code = readFileSync(path.join(here, f), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      check(`5. ${f}: no DOM`, !/\b(window|document|localStorage|HTMLElement|requestAnimationFrame)\b/.test(code));
      check(`5. ${f}: no three.js or React`, !/from\s+["'](three|three\/[a-z]+|react|react-dom)["']/.test(code) && !/@\/components|\/render\//.test(code));
    }
  });

  const fleet: string[] = [];
  for (const mode of ["st", "mt"] as const)
  await run(`6. every car in the game on the real WASM (${mode}), on the default V4: its config envelope from the /play adapter registers, spawns and drives`, async () => {
    const w = workerRig(mode === "mt" ? MT_CAPS : ST_CAPS);
    const t = new WasmWorkerTransport({ createWorker: () => w.worker, shared: mode === "mt", autoStep: false, load: mode === "st" ? { forceMode: "st" } : {} });
    try {
      await t.init();
      await t.loadTrack(track.ground, track.walls);
      const all = Object.keys(VEHICLE_CODES) as VehicleModelId[];
      const bad: string[] = [];
      let registered = 0;
      for (const id of all) {
        const code = vehicleCodeOf(id);
        if (!isBuiltinVehicleCode(code)) {
          await t.registerCarConfigJson(code, serializeCarConfigEnvelopeJson(id));
          registered++;
        }
        // Car 0 respawned as each car in turn, 0.5 s at 0.6 throttle on the y = 5 ground
        await t.spawnCar(0, code, { x: 0, y: 0, z: -100, yawRad: 0, speedMs: 10 });
        for (let k = 0; k < 10; k++) {
          t.sendInput((c) => writeCommand(c, { throttle: 0.6, brake: 0, steer: 0, flags: 0 }, 0.05));
          await t.step(25);
        }
        const bridge = new V4RenderBridge(t.sab);
        bridge.pollPoses();
        const p = bridge.poses[0];
        if (!(p.valid && finite(p.pos) && finite(p.quat) && onRoad(p.pos[1], 5) && p.pos[2] > -100)) bad.push(`${id}(${code}) y ${p.pos[1]} z ${p.pos[2]}`);
      }
      const state = await t.stateHash();
      fleet.push(state);
      console.log(`      6. ${mode}: ${all.length} cars, ${registered} registered from serializeCarConfigEnvelopeJson, V4 fleet state ${state}`);
      check(`6. ${mode}: 36 cars, 34 registered (all but codes 0 and 1)`, all.length === 36 && registered === 34);
      check(`6. ${mode}: each one on the ground, moving forward, finite`, bad.length === 0, bad.join("; "));
      await t.dispose();
    } finally {
      w.end();
    }
  });

  check("6. st and mt end the 30-car V4 fleet run on the same state", fleet.length === 2 && fleet[0] === fleet[1] && /^[0-9a-f]{64}$/.test(fleet[0]), fleet.join(" "));

  await run("7. /play's V4PlaySession on the real WASM (?sim=wasm-st): an lc-lmdh (registered) on the real track, drawn where the sim has it", async () => {
    const w = workerRig(ST_CAPS);
    const huds: unknown[] = [];
    const warns: unknown[] = [];
    const yaw = Math.PI / 2;
    const car = { vehicle: "lc-lmdh" as VehicleModelId, chassis: {} as ChassisSetup, position: { x: 0, y: 5.5, z: 0 }, quaternion: { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, speedMs: 20 };
    // WebGPU: a stand-in renderer for the real TrackFluxGpu, and the road's binding recorded
    const gpu = { backend: { isWebGPUBackend: true }, compute: () => undefined, computeAsync: () => Promise.resolve(), compileComputeAsync: () => Promise.resolve() };
    const road: string[] = [];
    const v4Asphalt = {
      enable: () => void road.push("enable"),
      bake: (line: TrackFluxLine) => {
        road.push(`bake ${line.totalLengthM}`);
        return { texture: { dispose: () => undefined }, worldMin: { x: 0, y: 0 }, worldSize: { x: 1, y: 1 } } as unknown as TrackFluxCoords;
      },
      bind: (b: { flux: { webgpu: boolean } } | null) => {
        road.push(b ? `bind ${b.flux.webgpu}` : "bind null");
        return b !== null;
      },
      setLive: (n: number) => void road.push(`live ${n}`),
    };
    const LAP_M = 2400;
    // The session as a race tells the TS car: a race's fuel load (none burnt); the realism is V4's own, full
    const RACE_NEED_KG = 22.5;
    const v4 = await V4PlaySession.start({
      session: {
        state: (out) => {
          out.raceFuelNeedKg = RACE_NEED_KG;
          out.raceFuelOwnOffset = false;
          return true;
        },
        damageLevel: () => "full",
        circuit: () => null,
        airDensity27: () => null,
      },
      renderer: () => gpu,
      webgpuKit: () => ({ createTrackFlux, v4Asphalt }),
      trackLine: () => ({ samples: [], totalLengthM: LAP_M }),
      search: "?sim=wasm-st",
      car: () => car,
      colliders: () => ({ ground: track.ground, walls: track.walls }),
      onSabHud: (h) => void huds.push(h),
      log: { info: () => undefined, warn: (...a: unknown[]) => void warns.push(a) },
      startOptions: { env: { location: "https://librecorsa.org/play", capabilities: ST_CAPS }, transportOptions: { wasm: { createWorker: () => w.worker, autoStep: true } } },
    });
    try {
      check("7. started on wasm-st, the HUD runtime handed over", v4 !== null && v4.backend === "wasm-st" && huds.length === 1 && huds[0] !== null);
      if (!v4) return;
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const wait = () => new Promise<void>((r) => setTimeout(r, 2));
      let drawn = 0;
      let maxX = -Infinity;
      let lastY = NaN;
      for (let i = 0; i < 240 && maxX < 30; i++) {
        v4.frame({ throttle: 0.6 }, 1 / 60, i * 16.7);
        await wait();
        if (v4.drawnPose(pos, quat)) {
          drawn++;
          maxX = Math.max(maxX, pos.x);
          lastY = pos.y;
        }
      }
      // The drive as it ended, before the repeats below run the car on into the wall at x = 40
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
      const driven = v4.controller.sabHud!.getSnapshot();
      const drivenRpm = driven.rpm;
      const drivenKmh = driven.speedKmh;
      // Until the worker has run the last command sent (the pose drawn is that command's own). The worker here answers on
      // the page's own event loop: on a busy machine one 2 ms wait is not always its turn, and a frame sent before it has
      // run the last would be led by two frames, not one
      const settle = async (): Promise<boolean> => {
        for (let k = 0; k < 250; k++) {
          await wait();
          if (v4.drawnPose(pos, quat) && v4.drawnOwnInput) return true;
        }
        return false;
      };
      let at = 241;
      // Drawn before the worker has run this frame's command, the pose is carried forward by about the frame (and what
      // the worker carries under a step) along its own velocity and yaw rate; drawn once it has, by under a step
      {
        const ran = await settle();
        v4.frame({ throttle: 0.6 }, 1 / 60, at++ * 16.7);
        const led = new THREE.Vector3();
        const ledQ = new THREE.Quaternion();
        const drewEarly = v4.drawnPose(led, ledQ);
        const early = v4.drawnLeadS;
        const p = v4.controller.coordinator!.bridge.poses[0];
        const want = [p.pos[0] + p.vel[0] * early, p.pos[1] + p.vel[1] * early, p.pos[2] + p.vel[2] * early];
        // (turned about the car's own up: the pose's rotation, then the yaw rate's over the lead)
        const qWant = new THREE.Quaternion(p.quat[0], p.quat[1], p.quat[2], p.quat[3]).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yawRate * early));
        const yawErr = 1 - Math.abs(qWant.dot(ledQ));
        const ranLate = await settle();
        const drewLate = v4.drawnPose(pos, quat);
        const late = v4.drawnLeadS;
        const gap = led.distanceTo(pos);
        console.log(`      7. drawn before the worker stepped: led ${(early * 1000).toFixed(2)} ms (${led.distanceTo(new THREE.Vector3(p.pos[0], p.pos[1], p.pos[2])).toFixed(3)} m); after: ${(late * 1000).toFixed(2)} ms, ${gap.toFixed(4)} m from the led pose`);
        check(
          "7. a pose drawn before the worker has run the frame is carried by the frame's time along its velocity and yaw rate",
          ran && drewEarly && early > 1 / 60 - 0.0021 && early < 1 / 60 + 0.0021 && Math.hypot(led.x - want[0], led.y - want[1], led.z - want[2]) < 1e-9 && yawErr < 1e-9 && Math.abs(ledQ.length() - 1) < 1e-9,
          `${ran} ${early} ${yawErr}`
        );
        check("7. the newest pose drawn once the worker has run it, carried by under a step, about where the lead had it", ranLate && drewLate && late >= 0 && late < 0.002 + 1e-9 && gap < 0.05, `${ranLate} ${late} ${gap}`);
      }
      // The cockpit dials turned while driving (drive-session.ts `setLiveTuner`): on the car at once as live controls
      {
        const before = v4.stats.sessionInputs;
        v4.setLiveControls(JSON.stringify({ brakeBiasPct: 57.5, engineMap: 2, tcLevel: 4, absLevel: 1 }));
        v4.setLiveControls(JSON.stringify({ brakeBiasPct: 57.5, engineMap: 2, tcLevel: 4, absLevel: 2 }));
        for (let k = 0; k < 20 && !v4.liveControlsTaken; k++) await wait();
        await wait();
        check("7. the cockpit dials reach the car as live controls (the newest after the one in flight)", v4.liveControlsTaken && v4.stats.sessionInputs - before === 2, `${v4.liveControlsTaken} ${v4.stats.sessionInputs - before}`);
      }
      const hud = v4.controller.sabHud!.getSnapshot();
      check(
        `7. the race's fuel load goes in after the spawn and the realism is taken (HUD ${hud.fuelKg.toFixed(2)} kg)`,
        Math.abs(hud.fuelKg - RACE_NEED_KG) < 0.01 && v4.stats.sessionRefused === 0,
        JSON.stringify({ fuelKg: hud.fuelKg, refused: v4.stats.sessionRefused, inputs: v4.stats.sessionInputs })
      );
      console.log(`      7. lc-lmdh drawn ${drawn} frames, x ${maxX.toFixed(2)}, y ${lastY.toFixed(3)}, ${drivenKmh.toFixed(1)} km/h, ${v4.stats.commands} commands`);
      check("7. registered once, set up once, spawned once", v4.stats.registrations === 1 && v4.stats.setups === 1 && v4.stats.spawns === 1 && v4.stats.errors === 0 && v4.failed === null, JSON.stringify(v4.stats));
      check("7. drawn from the sim's poses", drawn > 10 && v4.ready);
      check("7. its model origin on the track's ground (y = 5), heading +X as the TS car was, driven toward the wall", onRoad(lastY, 5) && maxX > 10 && fwd.x > 0.95, `${lastY} ${maxX} ${fwd.toArray()}`);
      check("7. the HUD reads it live", drivenRpm > 0 && drivenKmh > 20);
      const meta = v4.controller.coordinator!.bridge.fluxMeta;
      console.log(`      7. track flux: ${meta.sectorCount} sectors over ${meta.trackLengthM} m at ${meta.baseTrackTempC} °C; the road told ${road.join(", ")}`);
      check("7. the track evolution started once, over the circuit's lap at the default 30 °C", v4.stats.evolutions === 1 && meta.trackLengthM === LAP_M && meta.baseTrackTempC === 30, JSON.stringify(meta));
      check("7. the WebGPU track flux (TrackFluxGpu) carries the sim's 64 sectors", v4.controller.coordinator!.trackFlux?.webgpu === true && meta.sectorCount === 64);
      check("7. the road baked the lap, bound the flux and was told 64 live sectors (its weight 1)", road.join() === `bake ${LAP_M},bind true,live 0,live 64`, road.join());
      // What /play does with V4's drawn car each frame (drive-session.ts: drawnPose, drawnVelocity, drawnVisuals on the
      // ground, cameraCar and the camera's reads of it) allocates nothing a frame, three.js's WebGPU build loaded as on
      // the page (it changes how number fields of object literals are stored)
      const gc = (globalThis as { gc?: () => void }).gc;
      if (gc && v4.drawnPose(pos, quat)) {
        const vel = new THREE.Vector3();
        const ground = TrackColliderQuery.fromBuffers(track.ground);
        // (the lc-lmdh's tyre radii, front and rear)
        const corner = (x: number, z: number, r: number) => ({ loadedRadiusM: r, verticalDeflectionM: 0, camberRad: 0, hubInCar: { x, y: 0, z } }) as unknown as TyreVisualState;
        const vbase = { telemetry: BASE, tyreVisuals: [corner(-0.8, 1.6, 0.3506), corner(0.8, 1.6, 0.3506), corner(-0.8, -1.4, 0.3594), corner(0.8, -1.4, 0.3594)], maxSteerAngleRad: 0.4 };
        const camBase = {
          telemetry: BASE, worldPosition: pos, worldQuaternion: quat, wheelbaseM: 2.9, cgHeightM: 0.3, rideHeightOffsetM: 0,
          pitchRad: 0, rollRad: 0, yawRateRadS: 0, vxMs: 0, vyMs: 0, sMeters: 0, lateralOffsetM: 0,
        } as unknown as Parameters<typeof v4.cameraCar>[0];
        const sink = new Float64Array(1);
        const lateSlot = { budgetMs: 1, waitedMs: 0 };
        const N = 4000;
        let onGround = 0;
        const frame = (): void => {
          if (!v4.drawnPose(pos, quat)) return;
          // (and read again late, as the draw does: a wait asked, the frame's own pose there already)
          if (v4.latePose(pos, quat, lateSlot)) sink[0] += lateSlot.waitedMs + (v4.drawnOwnInput ? 1 : 0);
          v4.drawnVelocity(vel);
          const vis = v4.drawnVisuals(pos, quat, vbase, ground, 1 / 60);
          const cam = v4.cameraCar(camBase, pos, quat, v4.drawnTelemetry());
          sink[0] += cam.yawRateRadS + cam.vxMs + cam.vyMs + cam.sMeters + cam.lateralOffsetM + cam.wheelbaseM + cam.telemetry.speedKmh;
          if (vis) for (const ty of vis.tyres) sink[0] += ty.spinRad ?? 0;
          // (the car the skid marks, smoke and spray read, and their reads of its wheels)
          const fx = v4.fxCar(pos, quat);
          if (fx) {
            sink[0] += fx.vxMs + fx.yawRateRadS + fx.telemetry.brake;
            for (const w of fx.wheels) sink[0] += w.worldPos.x + w.zRoad + w.fzN + w.combinedSlipNorm + w.slideSpeedMs + w.lockShare + w.spinVel;
          }
        };
        const batch = (doFrame: boolean): number => {
          gc();
          const h0 = process.memoryUsage().heapUsed;
          for (let k = 0; k < N; k++) if (doFrame) frame();
          return process.memoryUsage().heapUsed - h0;
        };
        // (warmed well past the optimising compiler's start: about 20,000 frames)
        for (let k = 0; k < 8; k++) batch(true);
        let best = Infinity;
        let none = Infinity;
        for (let k = 0; k < 7; k++) {
          best = Math.min(best, batch(true));
          none = Math.min(none, batch(false));
        }
        const per = (best - none) / N;
        const vis = v4.drawnVisuals(pos, quat, vbase, ground, 1 / 60);
        for (const ty of vis?.tyres ?? []) if (ty.onRoad) onGround++;
        const fxNow = v4.fxCar(pos, quat);
        console.log(`      7. drawnPose + latePose + drawnVelocity + drawnVisuals (on the ground, ${onGround} of 4 tyres on it) + cameraCar + fxCar and their reads: ${per.toFixed(2)} B a frame (--expose-gc)`);
        check("7. drawnPose, latePose, drawnVelocity, drawnVisuals on the ground (four collider queries), cameraCar and fxCar with their reads: < 2 B a frame", per < 2 && onGround === 4, `${per.toFixed(2)} B, ${onGround} tyres on the ground`);
        check(
          "7. fxCar: V4's wheels (loads from its HUD frame, the contacts at the road under them), its speed and telemetry",
          fxNow !== null && fxNow.wheels.every((w) => w.fzN > 0 && Math.abs(w.worldPos.y - w.zRoad) < 0.05) && Math.abs(fxNow.vxMs - fxNow.telemetry.speedMs) < 0.5 && fxNow.telemetry === v4.drawnTelemetry(),
          fxNow ? `${fxNow.wheels.map((w) => `${w.fzN.toFixed(0)}N ${(w.worldPos.y - w.zRoad).toFixed(3)}`).join(" ")} vx ${fxNow.vxMs.toFixed(2)} v ${fxNow.telemetry.speedMs.toFixed(2)}` : "null"
        );
      }
      // (Last, as they run the car on into the wall at x = 40: the checks above read it still driving at it)
      // The wall-clock checks below are taken over repeats: the fastest under the limit (a real slowdown moves it) and
      // the median under twice it (a busy machine moves single repeats)
      const REPEATS = 15;
      // Read late (v4-draw-wait.ts): in copy mode no wait is spent (the pose comes in a message, which a spin on the page
      // would not let in), the pose drawn as drawnPose() draws it; once the worker has run the frame's own command, that
      // pose, not waited for. (The wait itself needs a worker on its own thread: measured in the browser)
      {
        const spentMs: number[] = [];
        let bad = "";
        let leadMs = 0;
        for (let r = 0; r < REPEATS; r++) {
          const ran = await settle();
          v4.frame({ throttle: 0.6 }, 1 / 60, at++ * 16.7);
          const t0 = performance.now();
          const slot = { budgetMs: 50, waitedMs: -1 };
          const drewEarly = v4.latePose(pos, quat, slot);
          spentMs.push(performance.now() - t0);
          const early = { waited: slot.waitedMs, own: v4.drawnOwnInput, lead: v4.drawnLeadS };
          const ranLate = await settle();
          slot.waitedMs = -1;
          const drewLate = v4.latePose(pos, quat, slot);
          const late = { waited: slot.waitedMs, own: v4.drawnOwnInput, lead: v4.drawnLeadS };
          leadMs = early.lead * 1000;
          const ok = ran && drewEarly && early.waited === 0 && !early.own && early.lead > 0.01 && ranLate && drewLate && late.waited === 0 && late.own && late.lead < 0.002 + 1e-9;
          if (!ok && bad === "") bad = JSON.stringify({ r, ran, drewEarly, early, ranLate, drewLate, late });
        }
        const t = timings(spentMs);
        console.log(`      7. late read in copy mode: ${t.text} spent, led ${leadMs.toFixed(2)} ms`);
        check(
          "7. latePose in copy mode spends no wait and draws the led pose; once the worker has run the frame's command, its own pose, carried by under a step",
          bad === "" && t.min < 5 && t.median < 10,
          `${bad} ${t.text}`
        );
      }
      // A pose read between the worker's two publishes (the pose out, its HUD with the stamp not yet): it is the command's
      // after the stamp's, so it is not carried a frame further on. (Stood in for here: the pose section published again
      // by the test, its HUD not; then the HUD too, as the worker would)
      {
        const view = v4.controller.transport!.view;
        const u8 = new Uint8Array(view.buffer);
        const taken = { slot: 0, seq: 0 };
        const republish = (section: "pose" | "hud", bytes: number, offset: (slot: number) => number): void => {
          if (!view.acquire(section, taken)) return;
          const back = view.backSlot(section);
          u8.copyWithin(offset(back), offset(taken.slot), offset(taken.slot) + bytes);
          view.publish(section, back);
        };
        const spentMs: number[] = [];
        let bad = "";
        let leadMs = 0;
        for (let r = 0; r < REPEATS; r++) {
          const ran = await settle();
          v4.frame({ throttle: 0.6 }, 1 / 60, at++ * 16.7);
          republish("pose", CarPoseFrame.size * MAX_GRID_CARS, (k) => view.poseOffset(k, 0));
          const t0 = performance.now();
          const drew = v4.drawnPose(pos, quat);
          spentMs.push(performance.now() - t0);
          const mid = { own: v4.drawnOwnInput, lead: v4.drawnLeadS };
          republish("hud", HudFrame.size, (k) => view.hudOffset(k));
          leadMs = mid.lead * 1000;
          if (!(ran && drew && mid.own && mid.lead >= 0 && mid.lead < 0.002 + 1e-9) && bad === "") bad = JSON.stringify({ r, ran, drew, mid });
        }
        const t = timings(spentMs);
        console.log(`      7. a pose read mid-publish: led ${leadMs.toFixed(2)} ms after ${t.text} waiting for its HUD`);
        check(
          "7. a pose read between the worker's pose and HUD publishes is taken as the newest command's (carried by under a step, not a frame on)",
          bad === "" && t.min < 2 && t.median < 4,
          `${bad} ${t.text}`
        );
        await settle();
      }
      await v4.dispose();
      check("7. dispose: HUD let go, the road let go of the flux, no warning", huds[huds.length - 1] === null && road[road.length - 1] === "bind null" && warns.length === 0, JSON.stringify(warns));
    } finally {
      await v4?.dispose();
      w.end();
    }
  });


  await run("8. the driver layer on the real WASM (st): aids applied, the pose on the road, the hubs a wheel radius up, past 120 km/h, a held-key turn", async () => {
    const w = workerRig(ST_CAPS);
    const t = new WasmWorkerTransport({ createWorker: () => w.worker, shared: false, autoStep: false, load: { forceMode: "st" } });
    try {
      await t.init();
      const open = openTrack();
      await t.loadTrack(open.ground, open.walls);
      const HUB_CARS: readonly VehicleModelId[] = ["lc26", "lc25", "amg-gt3", "lc-lmdh"];
      const DRIVE_CARS: readonly VehicleModelId[] = [...HUB_CARS, "f1-2007", "porsche-911-rsr"];
      const bridge = new V4RenderBridge(t.sab);
      const visual = new V4VisualBridge();
      // The TS car's corners as the rig has them (FR, FL, RR, RL): only their x / z are read
      const corner = (x: number, z: number) => ({ loadedRadiusM: 0.33, verticalDeflectionM: 0, camberRad: 0, hubInCar: { x, y: 0, z } }) as unknown as TyreVisualState;
      const base = { telemetry: BASE, tyreVisuals: [corner(-0.8, 1.6), corner(0.8, 1.6), corner(-0.8, -1.4), corner(0.8, -1.4)], maxSteerAngleRad: 0.4 };
      const fwd = new THREE.Vector3();
      const right = new THREE.Vector3();
      const q = new THREE.Quaternion();
      const step = async (throttle: number, kbSteer: number) => {
        t.sendInput((c) => {
          new Uint8Array(c.view.buffer, c.view.byteOffset + c.base, InputCommand.size).fill(0);
          c.set(InputCommand.f.frame_dt_s, 0.05);
          c.set(InputCommand.f.throttle, throttle);
          c.set(InputCommand.f.steer, kbSteer);
          c.set(InputCommand.f.kb_steer, kbSteer);
          c.set(InputCommand.f.folded_frames, 1);
        });
        await t.step(25);
        bridge.pollPoses();
        return bridge.poses[0];
      };
      const applied: string[] = [];
      const off: string[] = [];
      const hubs: string[] = [];
      const slow: string[] = [];
      for (const id of DRIVE_CARS) {
        const code = vehicleCodeOf(id);
        if (!isBuiltinVehicleCode(code)) await t.registerCarConfigJson(code, serializeCarConfigEnvelopeJson(id));
        const dials = VEHICLE_MODELS[id].simProfile!.assistDials.semi_pro;
        const aids = serializeDriverAidsJson(id, { ...DEFAULT_PLAYER_SETTINGS, assistPreset: "semi_pro" }, { tcLevel: dials.tcLevel, tc2Level: dials.tc2Level, tcSlipAngleLevel: dials.tcSlipAngleLevel ?? 0, absLevel: dials.absLevel }, true, true);
        if (!(await t.setDriverAids(0, aids))) applied.push(id);
        await t.spawnCar(0, code, { x: 0, y: 0, z: -800, yawRad: 0, speedMs: 0 });
        // Settled at rest: the model origin on the road, the hubs a wheel radius above it
        let p = bridge.poses[0];
        for (let k = 0; k < 20; k++) p = await step(0, 0);
        const y = p.pos[1] - OPEN_GROUND_Y;
        visual.reset();
        const drawn = visual.update(p, { x: p.pos[0], y: p.pos[1], z: p.pos[2] }, { x: p.quat[0], y: p.quat[1], z: p.quat[2], w: p.quat[3] }, base, null, 0.05);
        const hubY = visual.tyres.map((tr) => tr.hubInCar!.y);
        console.log(`      8. ${id.padEnd(16)} at rest: model origin ${y >= 0 ? "+" : ""}${y.toFixed(4)} m off the road, hubInCar.y ${hubY.map((v) => v.toFixed(3)).join(" ")}`);
        if (!(p.valid && onRoad(p.pos[1], OPEN_GROUND_Y))) off.push(`${id} ${y.toFixed(4)}`);
        if (HUB_CARS.includes(id) && !(drawn && hubY.every((v) => v > 0.3 && v < 0.38))) hubs.push(`${id} ${hubY.map((v) => v.toFixed(3)).join("/")}`);
        // The body's slip angle (rad, 0 below walking pace)
        const betaOf = (): number => {
          q.set(p.quat[0], p.quat[1], p.quat[2], p.quat[3]);
          fwd.set(0, 0, 1).applyQuaternion(q);
          right.set(1, 0, 0).applyQuaternion(q);
          const vf = p.vel[0] * fwd.x + p.vel[1] * fwd.y + p.vel[2] * fwd.z;
          const vl = p.vel[0] * right.x + p.vel[1] * right.y + p.vel[2] * right.z;
          return vf > 3 ? Math.abs(Math.atan2(vl, Math.max(0.5, Math.abs(vf)))) : 0;
        };
        // From rest, full throttle: past 120 km/h (15 s at most), straight
        let betaLaunch = 0;
        let at = NaN;
        for (let k = 0; k < 300 && Number.isNaN(at); k++) {
          p = await step(1, 0);
          if (!(p.valid && finite(p.pos) && finite(p.vel))) break;
          betaLaunch = Math.max(betaLaunch, betaOf());
          if (p.speedKmh > 120) at = (k + 1) * 0.05;
        }
        const launchKmh = p.speedKmh;
        // Then the right key held 3 s, still flat out: turning right (- yaw about +y), no spin (|β| past 0.35 rad, the
        // fleet test's line). (Held from rest instead, the lc26 and lc25 circle under 120 km/h: the TS car does too.)
        let betaTurn = 0;
        let yawSum = 0;
        let n = 0;
        for (let k = 0; k < 60; k++) {
          p = await step(1, 1);
          if (!(p.valid && finite(p.pos) && finite(p.vel))) break;
          betaTurn = Math.max(betaTurn, betaOf());
          yawSum += p.yawRate;
          n++;
        }
        const yawMean = n === 60 ? yawSum / n : NaN;
        console.log(
          `      8. ${id.padEnd(16)} full throttle: ${Number.isFinite(at) ? `120 km/h at ${at.toFixed(2)} s` : `${launchKmh.toFixed(1)} km/h, never 120`}, |β| ≤ ${betaLaunch.toFixed(3)}; right key 3 s: mean yaw ${yawMean.toFixed(3)} rad/s, |β| ≤ ${betaTurn.toFixed(3)} rad, ${p.speedKmh.toFixed(1)} km/h`
        );
        if (!(Number.isFinite(at) && betaLaunch < 0.15 && yawMean < -0.05 && betaTurn < 0.35)) slow.push(`${id} 120 at ${at} β ${betaLaunch.toFixed(3)} / turn yaw ${yawMean.toFixed(3)} β ${betaTurn.toFixed(3)}`);
      }
      check("8. setDriverAids applied on the live WASM for all six cars", applied.length === 0, applied.join());
      check("8. settled, the pose's model origin is on the road (within 6 cm), not up at the CG", off.length === 0, off.join("; "));
      check("8. V4VisualBridge's hubInCar.y a wheel radius (0.30..0.38 m) on lc26, lc25, amg-gt3, lc-lmdh", hubs.length === 0, hubs.join("; "));
      check("8. a standing start at full throttle past 120 km/h straight (|β| < 0.15), then the right key held 3 s: turning right, no spin (|β| < 0.35)", slow.length === 0, slow.join("; "));
      check("8. the sim never failed", t.failed === null);
      await t.dispose();
    } finally {
      w.end();
    }
  });

  await run("9. amg-gt3 under ?sim=v4: the audio's gear, rpm, shaft and surfaces V4's in 6th; no rocking on a straight", async () => {
    const w = workerRig(ST_CAPS);
    const t = new WasmWorkerTransport({ createWorker: () => w.worker, shared: false, autoStep: false, load: { forceMode: "st" } });
    try {
      await t.init();
      const open = openTrack();
      await t.loadTrack(open.ground, open.walls);
      const id: VehicleModelId = "amg-gt3";
      const code = vehicleCodeOf(id);
      if (!isBuiltinVehicleCode(code)) await t.registerCarConfigJson(code, serializeCarConfigEnvelopeJson(id));
      const dials = VEHICLE_MODELS[id].simProfile!.assistDials.semi_pro;
      const aids = serializeDriverAidsJson(id, { ...DEFAULT_PLAYER_SETTINGS, assistPreset: "semi_pro" }, { tcLevel: dials.tcLevel, tc2Level: dials.tc2Level, tcSlipAngleLevel: dials.tcSlipAngleLevel ?? 0, absLevel: dials.absLevel }, true, true);
      await t.setDriverAids(0, aids);
      await t.spawnCar(0, code, { x: 0, y: 0, z: -950, yawRad: 0, speedMs: 0 });
      const bridge = new V4RenderBridge(t.sab);
      const hud = new SabHudRuntime(t.sab, BASE, { scheduler: null });
      const visual = new V4VisualBridge();
      // The TS car under V4 as the report found it: stopped in first at idle, its wheels in the grass, on a kerb
      const shadowTel = {
        ...BASE,
        rpm: 4154,
        gear: 1,
        speedKmh: 0,
        speedMs: 0,
        wheelSurfaces: ["grass", "grass", "kerb", "kerb"],
        onKerbLeft: true,
        onKerbRight: true,
        surface: "kerb",
        driveshaftRadS: 0,
        lateralG: 0.4,
        guideMassKg: 1300,
        wheelLoadsN: [3000, 3000, 3000, 3000],
      } as unknown as CarTelemetry;
      const corner = (x: number, z: number) => ({ loadedRadiusM: 0.34, verticalDeflectionM: 0, camberRad: 0, hubInCar: { x, y: 0, z } }) as unknown as TyreVisualState;
      const base = { telemetry: shadowTel, tyreVisuals: [corner(-0.8, 1.4), corner(0.8, 1.4), corner(-0.8, -1.3), corner(0.8, -1.3)], maxSteerAngleRad: 0.4, drivenWheels: [2, 3] as const };
      const FRAME_S = 0.008;
      const step = async (throttle: number, brake: number, steer = 0) => {
        t.sendInput((c) => {
          new Uint8Array(c.view.buffer, c.view.byteOffset + c.base, InputCommand.size).fill(0);
          c.set(InputCommand.f.frame_dt_s, FRAME_S);
          c.set(InputCommand.f.throttle, throttle);
          c.set(InputCommand.f.brake, brake);
          c.set(InputCommand.f.steer, steer);
          c.set(InputCommand.f.folded_frames, 1);
        });
        await t.step(4);
        bridge.pollPoses();
        hud.poll();
        const p = bridge.poses[0];
        visual.update(p, { x: p.pos[0], y: p.pos[1], z: p.pos[2] }, { x: p.quat[0], y: p.quat[1], z: p.quat[2], w: p.quat[3] }, base, null, FRAME_S, hud.getSnapshot(), hud.raw);
        return p;
      };
      const rollOf = (q: ArrayLike<number>) => Math.atan2(2 * (q[3] * q[2] + q[0] * q[1]), 1 - 2 * (q[0] * q[0] + q[2] * q[2]));
      let sixth: string | null = null;
      let sixthOk = false;
      const watch6 = (p: (typeof bridge.poses)[0]) => {
        if (sixth !== null || p.gear !== 6) return;
        const a = visual.telemetry!;
        const m = hud.getSnapshot();
        const wheelRadS = p.speedKmh / 3.6 / 0.34;
        sixth = `pose g${p.gear} ${p.rpm.toFixed(0)} rpm ${p.speedKmh.toFixed(1)} km/h | HUD g${m.gear} ${m.rpm.toFixed(0)} | audio g${a.gear} ${a.rpm.toFixed(0)} rpm, shaft ${a.driveshaftRadS!.toFixed(1)} rad/s (v / 0.34 m: ${wheelRadS.toFixed(1)}), surfaces ${a.wheelSurfaces.join("/")}, kerbs ${a.onKerbLeft}/${a.onKerbRight}`;
        sixthOk =
          a.gear === 6 &&
          a.rpm === p.rpm &&
          m.gear === 6 &&
          Math.abs(m.rpm - p.rpm) < 1 &&
          p.rpm > 3000 &&
          p.rpm < 7600 &&
          Math.abs(a.driveshaftRadS! - wheelRadS) < 0.15 * wheelRadS &&
          a.wheelSurfaces.every((x) => x === "asphalt") &&
          !a.onKerbLeft &&
          !a.onKerbRight &&
          a.speedKmh === p.speedKmh;
      };
      const rocking: string[] = [];
      const holds: string[] = [];
      for (const target of [100, 180, 250]) {
        // Up to the speed (no steering), then held 3 s
        let p = bridge.poses[0];
        for (let k = 0; k < 4000 && p.speedKmh < target - 1; k++) {
          p = await step(1, 0);
          watch6(p);
        }
        const roll: number[] = [];
        const rollRate: number[] = [];
        const yaw: number[] = [];
        const steer: number[] = [];
        const hubLR: number[] = [];
        let last = rollOf(p.quat);
        for (let k = 0; k < 375; k++) {
          const e = target - p.speedKmh;
          p = await step(e > 0 ? Math.min(1, 0.4 + e * 0.15) : Math.max(0, 0.4 + e * 0.15), e < -3 ? 0.2 : 0);
          watch6(p);
          const r = rollOf(p.quat);
          roll.push(r);
          rollRate.push((r - last) / FRAME_S);
          last = r;
          yaw.push(p.yawRate);
          steer.push(p.steerAngle);
          const ty = visual.tyres;
          // rig order FR, FL, RR, RL: left minus right
          hubLR.push((ty[1].hubInCar!.y + ty[3].hubInCar!.y - ty[0].hubInCar!.y - ty[2].hubInCar!.y) / 2);
        }
        const pp = (a: number[]) => Math.max(...a) - Math.min(...a);
        const mean = roll.reduce((x, y) => x + y, 0) / roll.length;
        let crossings = 0;
        for (let k = 1; k < roll.length; k++) if ((roll[k - 1] - mean) * (roll[k] - mean) < 0) crossings++;
        const line = `${target} km/h held 3 s (${p.speedKmh.toFixed(1)} at the end): roll p-p ${(pp(roll) * 57.2958).toFixed(3)} deg (~${(crossings / 2 / 3).toFixed(1)} Hz), roll rate p-p ${(pp(rollRate) * 57.2958).toFixed(2)} deg/s, yaw rate p-p ${(pp(yaw) * 57.2958).toFixed(3)} deg/s, steer p-p ${(pp(steer) * 57.2958).toFixed(4)} deg, hubs L−R p-p ${(pp(hubLR) * 1000).toFixed(2)} mm`;
        console.log(`      9. ${line}`);
        holds.push(`${target}:${p.speedKmh.toFixed(0)}`);
        // Then a steer pulse (0.1 of the lock for 0.25 s, the throttle held as it was) and its roll let go: the body's
        // roll mode rings down (a boat-like rock would ring on, cycle after cycle)
        const thr = Math.min(1, Math.max(0, 0.4 + (target - p.speedKmh) * 0.15));
        for (let k = 0; k < 31; k++) p = await step(thr, 0, 0.1);
        const ring: number[] = [];
        for (let k = 0; k < 250; k++) {
          p = await step(thr, 0, 0);
          ring.push(rollOf(p.quat));
        }
        const settle = ring.slice(-50).reduce((x, y) => x + y, 0) / 50;
        const dev = ring.map((r) => r - settle);
        const peak = Math.max(...dev.map(Math.abs));
        let swings = 0;
        for (let k = 1; k < dev.length; k++) if (dev[k - 1] * dev[k] < 0 && Math.max(Math.abs(dev[k - 1]), Math.abs(dev[k])) > 0.1 * peak) swings++;
        const after1s = Math.max(...dev.slice(125).map(Math.abs));
        const ringLine = `${target} km/h steer pulse let go: roll peak ${(peak * 57.2958).toFixed(3)} deg off its settled value, ${swings} swings past 10 % of it, ${((after1s / Math.max(peak, 1e-9)) * 100).toFixed(0)} % of the peak left 1 s on`;
        console.log(`      9. ${ringLine}`);
        if (!(swings <= 3 && after1s < 0.2 * peak)) rocking.push(ringLine);
        // A boat-like rock would be a degree or more at a few tenths of a hertz to a few hertz
        if (!(pp(roll) * 57.2958 < 0.25 && pp(yaw) * 57.2958 < 1 && Math.abs(p.speedKmh - target) < 5)) rocking.push(line);
      }
      // On to 6th if it is not in yet (flat out, still straight)
      for (let k = 0; k < 4000 && sixth === null && bridge.poses[0].pos[2] < 950; k++) watch6(await step(1, 0));
      console.log(`      9. in 6th: ${sixth ?? "never reached"}`);
      check("9. amg-gt3 in 6th: the audio's gear and rpm the pose's and the HUD frame's (not the shadow's 1st at 4154 rpm), the shaft with the rear wheels, the road under every wheel (not the shadow's grass and kerbs)", sixth !== null && sixthOk, sixth ?? "");
      console.log(`      9. end of the run: z ${bridge.poses[0].pos[2].toFixed(0)} m (the ground ends at 1000)`);
      // The bridge fed the real pose slot, HUD mirror and raw (as /play does each frame), without and with the ground
      // under the car. Checked on the first session in a process (7, before this); here, after 7's session ran the
      // bridge hot on a HUD mirror and a TS telemetry of other shapes (as a second session in one page load: a
      // restart, another car), the cost is logged as that, not checked: the bridge's loads and stores then see
      // several shapes and box numbers (about 32 B a frame after one other session; more with each other shape)
      const gc = (globalThis as { gc?: () => void }).gc;
      if (gc) {
        const p = bridge.poses[0];
        const pos = { x: p.pos[0], y: p.pos[1], z: p.pos[2] };
        const quat = { x: p.quat[0], y: p.quat[1], z: p.quat[2], w: p.quat[3] };
        const m = hud.getSnapshot();
        const r = hud.raw as { simTimeS: number };
        const N = 4000;
        const measure = (ground: TrackColliderQuery | null): number => {
          const batch = (doUpdate: boolean): number => {
            gc();
            const h0 = process.memoryUsage().heapUsed;
            for (let k = 0; k < N; k++) {
              r.simTimeS += 0.002;
              if (doUpdate) visual.update(p, pos, quat, base, ground, FRAME_S, m, hud.raw);
            }
            return process.memoryUsage().heapUsed - h0;
          };
          // (warmed well past the optimising compiler's start: about 20,000 frames)
          for (let k = 0; k < 8; k++) batch(true);
          let best = Infinity;
          let none = Infinity;
          for (let k = 0; k < 7; k++) {
            best = Math.min(best, batch(true));
            none = Math.min(none, batch(false));
          }
          return (best - none) / N;
        };
        const perFrame = measure(null);
        console.log(`      9. second session in this process: V4VisualBridge.update() on the live pose, HUD mirror and raw: ${perFrame.toFixed(2)} B a frame (--expose-gc, not checked)`);
        const withGround = measure(TrackColliderQuery.fromBuffers(open.ground));
        let onRoad = 0;
        for (const ty of visual.tyres) if (ty.onRoad) onRoad++;
        console.log(`      9. second session in this process: ...and with the ground under it (${onRoad} of 4 tyres on it): ${withGround.toFixed(2)} B a frame (not checked)`);
      }
      check("9. amg-gt3 held at 100, 180 and 250 km/h with no steering: no rocking in the pose (roll p-p < 0.25 deg, yaw rate p-p < 1 deg/s); a steer pulse's roll rings down (≤ 3 swings, < 20 % of its peak 1 s on)", rocking.length === 0, rocking.join("; ") || holds.join());
      check("9. the sim never failed", t.failed === null);
      await t.dispose();
    } finally {
      w.end();
    }
  });

  await run("10. a long command in pieces on the real WASM (st), a part publish drawn by /play's session at the frame's time", async () => {
    const w = workerRig(MT_CAPS);
    const glue = await realModule("st");
    const proto = (glue.WasmSimWorld as unknown as { prototype: WasmSimWorldLike }).prototype;
    const step = proto.step_500hz;
    const yaw = Math.PI / 2;
    const car = { vehicle: "amg-gt3" as VehicleModelId, chassis: {} as ChassisSetup, position: { x: 0, y: 5.5, z: 0 }, quaternion: { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, speedMs: 20 };
    const v4 = await V4PlaySession.start({
      session: { state: () => false, damageLevel: () => "off", circuit: () => null, airDensity27: () => null },
      renderer: () => ({ backend: {} }) as never,
      webgpuKit: () => null,
      search: "?sim=wasm-st",
      car: () => car,
      colliders: () => ({ ground: track.ground, walls: track.walls }),
      onSabHud: () => undefined,
      log: { info: () => undefined, warn: () => undefined },
      startOptions: { env: { location: "https://librecorsa.org/play", capabilities: MT_CAPS }, transportOptions: { wasm: { createWorker: () => w.worker, autoStep: true } } },
    });
    try {
      check("10. started on wasm-st over a SharedArrayBuffer", v4 !== null && v4.backend === "wasm-st" && v4.controller.transport!.view.buffer instanceof SharedArrayBuffer);
      if (!v4) return;
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const wait = () => new Promise<void>((r) => setTimeout(r, 2));
      const settle = async (): Promise<boolean> => {
        for (let k = 0; k < 250; k++) {
          await wait();
          if (v4.drawnPose(pos, quat) && v4.drawnOwnInput) return true;
        }
        return false;
      };
      for (let i = 0; i < 30; i++) {
        v4.frame({ throttle: 0.3 }, 1 / 60, i * 16.7 + 1);
        await wait();
        v4.drawnPose(pos, quat);
      }
      const ran = await settle();
      /** What the page draws as each piece is about to be stepped: the publish before it */
      const mid: { steps: number; drew: boolean; x: number; lead: number; own: boolean; waited: number; lateOwn: boolean }[] = [];
      proto.step_500hz = function (this: WasmSimWorldLike, image: Uint8Array, steps: number): number {
        const drew = v4.drawnPose(pos, quat);
        const at = { steps, drew, x: pos.x, lead: v4.drawnLeadS, own: v4.drawnOwnInput, waited: 0, lateOwn: false };
        // (this thread is the worker's too: the wait can only run out)
        const slot = { budgetMs: 1, waitedMs: 0 };
        v4.latePose(pos, quat, slot);
        at.waited = slot.waitedMs;
        at.lateOwn = v4.drawnOwnInput;
        mid.push(at);
        return step.call(this, image, steps);
      };
      v4.frame({ throttle: 0.3 }, 0.05, 1000);
      const ranLong = await settle();
      proto.step_500hz = step;
      const end = { x: pos.x, lead: v4.drawnLeadS };
      console.log(`      10. ${mid.map((m) => `${m.steps} steps after a pose led ${(m.lead * 1000).toFixed(2)} ms at x ${m.x.toFixed(3)}`).join("; ")}; done: led ${(end.lead * 1000).toFixed(2)} ms at x ${end.x.toFixed(3)}`);
      check("10. a 50 ms command in pieces of 8, 8 and 9 steps", ran && ranLong && mid.map((m) => m.steps).join() === "8,8,9", mid.map((m) => m.steps).join());
      const parts = mid.slice(1);
      check(
        "10. between the pieces the pose is drawn carried by the time the sim has not run: 34 ms, then 18 (and what the worker carries under a step)",
        parts.length === 2 && parts.every((m, i) => m.drew && !m.own && m.lead > 0.034 - 0.016 * i - 1e-9 && m.lead < 0.036 - 0.016 * i),
        parts.map((m) => `${m.lead} ${m.own}`).join(" ")
      );
      check("10. ...and where the whole command has it (the car accelerating at about 25 m/s)", parts.every((m) => Math.abs(m.x - end.x) < 0.05), `${parts.map((m) => m.x.toFixed(4)).join()} ${end.x.toFixed(4)}`);
      check("10. latePose between the pieces waits for the whole command, and says the pose is not it", parts.every((m) => m.waited >= 1 && !m.lateOwn), parts.map((m) => `${m.waited} ${m.lateOwn}`).join(" "));
      check("10. the whole command's pose the frame's own, led by under a step", end.lead >= 0 && end.lead < 0.002 + 1e-9, String(end.lead));
      await v4.dispose();
    } finally {
      proto.step_500hz = step;
      await v4?.dispose();
      w.end();
    }
  });

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} live WASM end-to-end checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
