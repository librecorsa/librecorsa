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
 *  1. crates/lc-wasm/tests/fixtures/world_scenario.json replayed through WasmWorkerTransport (applySetup as LCS4,
 *     spawnCar, setWaterMm, sendInput, step, stateHash) on st and mt, in copy mode and over a SharedArrayBuffer:
 *     each reaches the state SHA-256 the native Rust test locks, bit for bit; SabHudRuntime reads speed, RPM, fuel,
 *     0.35 mm of standing water and tyre temperatures, V4RenderBridge cars 0..2 valid with car 0 the player
 *  2. The same through V4DriveController (`?sim=wasm-st`, `?sim=wasm-mt`): the same hash, read through its tick()
 *  3. A real track: LCTG / LCTW encoded by track-codec.ts from colliders built by TrackColliderQuery / TrackWallQuery
 *     (ground at y = 5, a wall at x = 40) load into the real WASM; fleet cars with no built-in code (lc25 = 2,
 *     lc-lmdh = 6) are refused until registered with registerCarConfigJson, then drive on that ground and the wall
 *     stops the one driven at it
 *  4. carConfigToJson's AMG GT3 and the committed crates/lc-sim/data/amg_gt3.json, registered under one code in two
 *     worlds, step to the same state
 *  5. src/lib/sim/transport/*.ts (not the tests): no DOM, no three.js, no React
 *  6. Every car in the game (VEHICLE_CODES, 30): the 28 with no built-in code registered from the /play adapter's
 *     serializeCarConfigJson, each spawned as car 0 on the real track and driven: on the ground, finite, moving
 *  7. /play's V4PlaySession (`?sim=wasm-st`, autoStep as on the page): an lc-lmdh registered, set up and spawned at
 *     the TS car's pose on the real track, driven by frame(), drawn by drawnPose() where the sim has it
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import * as THREE from "three";
import type { CarTelemetry, VehicleModelId } from "@/types/f1";
import { SabHudRuntime } from "@/components/hud/sab-hud-source";
import { V4RenderBridge } from "../../render/v4-sab-bridge";
import { V4DriveController } from "../../v4-drive-controller";
import { V4PlaySession, serializeCarConfigJson } from "../../v4-session-adapter";
import type { ChassisSetup } from "../car-setup";
import { TrackColliderQuery, TrackWallQuery, type TrackColliderBuffers, type TrackWallBuffers } from "../f12026-car/TrackColliderQuery";
import { AMG_GT3_CONFIG } from "../gt3/AmgGt3Config";
import { LC25_CAR_CONFIG } from "../f12025-car/Lc25Config";
import { LC_LMDH_CONFIG } from "../proto/LcLmdhConfig";
import { BACKEND_MODE, InputCommand, type InputCommandView, MAX_GRID_CARS, POSE_FLAG, type SimSharedBufferView } from "./abi";
import { decodeChassisSetupWire, encodeChassisSetupWire } from "./setup-wire";
import { VEHICLE_CODES, VEHICLE_CODE_AMG_GT3, carConfigToJson, isBuiltinVehicleCode, vehicleCodeOf } from "./vehicle-codes";
import { MT_GLUE, ST_GLUE, detectWasmCapabilities, type SimWasmMode, type SimWasmModule, type WasmCapabilities } from "./wasm-loader";
import { createWasmWorkerCore, type WorkerPortLike } from "./wasm-sim-worker";
import { WasmWorkerError, WasmWorkerTransport, type SpawnPose, type WorkerLike } from "./wasm-worker-transport";

const here = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(here, "../../../..");

/** The digest crates/lc-wasm/tests/world_determinism.rs locks for the scenario */
const LOCKED_STATE_SHA256 = "9303868627d3d340643a3a6c85e8e9b17528f49cbcc21de626278ab23db0b448";

interface ScenarioOp {
  op: "setup" | "spawn" | "water";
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
const SCENARIO = JSON.parse(readFileSync(path.join(ROOT, "crates/lc-wasm/tests/fixtures/world_scenario.json"), "utf8")) as {
  ops: ScenarioOp[];
  steps_per_call: number;
  commands: ScenarioCommand[];
  expect: { state_sha256: string };
};

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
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

const modules = new Map<SimWasmMode, Promise<SimWasmModule & { hasThreads: () => boolean }>>();
/** The build as the loader gets it; its `default()` instantiates from the file's bytes (once a process) */
function realModule(mode: SimWasmMode): Promise<SimWasmModule & { hasThreads: () => boolean }> {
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
const WANT_TICKS = SCENARIO.commands.map((_, k) => (k + 1) * SCENARIO.steps_per_call).join();

/** What the HUD and the renderer read off the buffer after the scenario */
function checkReadSide(label: string, view: SimSharedBufferView, mode: SimWasmMode, hud: SabHudRuntime, bridge: V4RenderBridge): void {
  const s = hud.getSnapshot();
  const r = hud.raw;
  check(`${label}: HUD frame read, ${mode}'s backend`, r.tickSeq === 250 && r.backendMode === (mode === "mt" ? BACKEND_MODE.WASM_MT : BACKEND_MODE.WASM_ST) && hud.stats.torn === 0, JSON.stringify({ tick: r.tickSeq, mode: r.backendMode }));
  check(`${label}: HUD speed and RPM live`, Number.isFinite(s.speedKmh) && s.speedKmh > 100 && Number.isFinite(s.rpm) && s.rpm > 1000, `${s.speedKmh} km/h ${s.rpm} rpm`);
  check(`${label}: HUD fuel`, Number.isFinite(s.fuelKg) && s.fuelKg > 0, `${s.fuelKg} kg`);
  check(`${label}: HUD standing water 0.35 mm`, r.waterDepthMm === Math.fround(0.35), `${r.waterDepthMm}`);
  check(
    `${label}: HUD tyre and brake temperatures`,
    finite(r.tyreSurfaceTempC) && finite(r.tyreBulkTempC) && Array.from(r.tyreSurfaceTempC).every((t) => t > 0 && t < 400) && Array.from(r.brakeDiscTempC).every((t) => t > 0 && t < 1500),
    `${Array.from(r.tyreSurfaceTempC).slice(0, 3).join(" ")} / ${Array.from(r.brakeDiscTempC).join(" ")}`
  );
  const p = bridge.poses;
  check(`${label}: poses of cars 0..2 valid, car 0 the player`, [0, 1, 2].every((i) => p[i].valid && finite(p[i].pos) && finite(p[i].quat)) && (p[0].flags & POSE_FLAG.PLAYER) !== 0 && (p[1].flags & POSE_FLAG.PLAYER) === 0 && (p[2].flags & POSE_FLAG.PLAYER) === 0);
  check(`${label}: no car past index 2`, p.slice(3, MAX_GRID_CARS).every((c) => !c.valid));
  check(`${label}: the player moved forward (+Z) at speed`, p[0].pos[2] > 15 && p[0].speedKmh > 100, `${p[0].pos[2]} m ${p[0].speedKmh} km/h`);
  void view;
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

async function main(): Promise<void> {
  console.log(`node ${process.version} ${process.platform}-${process.arch}`);
  const missing = Object.values(GLUE).flatMap((g) => [g.js, g.wasm]).filter((f) => !existsSync(path.join(ROOT, f)));
  if (missing.length) {
    console.log(`FAIL  the real WASM builds are missing (${missing.join(", ")}): run bash scripts/build-wasm.sh`);
    process.exit(1);
  }
  check("the fixture locks the digest this test expects", SCENARIO.expect.state_sha256 === LOCKED_STATE_SHA256);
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
        check(`${label}: ticks 25..250`, ticks.join() === WANT_TICKS, ticks.join());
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
            sendInput: (wr) => drive.sendInput(wr),
            step: (n) => drive.step(n),
            stateHash: () => drive.stateHash(),
          },
          `2. ${mode}`
        );
        console.log(`      2. ${mode} via V4DriveController: state_sha256 ${hash}`);
        check(`2. ${mode}: ticks 25..250`, ticks.join() === WANT_TICKS);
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
        check(`3. ${mode}: every car on the loaded ground (y = 5), not the flat default (y = 0)`, [0, 1, 2].every((i) => p[i].pos[1] > 5 && p[i].pos[1] < 6), [0, 1, 2].map((i) => p[i].pos[1].toFixed(3)).join());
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

  await run("6. every car in the game on the real WASM (st): its config JSON from the /play adapter registers, spawns and drives", async () => {
    const w = workerRig(ST_CAPS);
    const t = new WasmWorkerTransport({ createWorker: () => w.worker, shared: false, autoStep: false, load: { forceMode: "st" } });
    try {
      await t.init();
      await t.loadTrack(track.ground, track.walls);
      const all = Object.keys(VEHICLE_CODES) as VehicleModelId[];
      const bad: string[] = [];
      let registered = 0;
      for (const id of all) {
        const code = vehicleCodeOf(id);
        if (!isBuiltinVehicleCode(code)) {
          await t.registerCarConfigJson(code, serializeCarConfigJson(id));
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
        if (!(p.valid && finite(p.pos) && finite(p.quat) && p.pos[1] > 5 && p.pos[1] < 6 && p.pos[2] > -100)) bad.push(`${id}(${code}) y ${p.pos[1]} z ${p.pos[2]}`);
      }
      console.log(`      6. ${all.length} cars, ${registered} registered from serializeCarConfigJson, state ${await t.stateHash()}`);
      check("6. 30 cars, 28 registered (all but codes 0 and 1)", all.length === 30 && registered === 28);
      check("6. each one on the ground, moving forward, finite", bad.length === 0, bad.join("; "));
      await t.dispose();
    } finally {
      w.end();
    }
  });

  await run("7. /play's V4PlaySession on the real WASM (?sim=wasm-st): an lc-lmdh (registered) on the real track, drawn where the sim has it", async () => {
    const w = workerRig(ST_CAPS);
    const huds: unknown[] = [];
    const warns: unknown[] = [];
    const yaw = Math.PI / 2;
    const car = { vehicle: "lc-lmdh" as VehicleModelId, chassis: {} as ChassisSetup, position: { x: 0, y: 5.5, z: 0 }, quaternion: { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, speedMs: 20 };
    const v4 = await V4PlaySession.start({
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
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
      const hud = v4.controller.sabHud!.getSnapshot();
      console.log(`      7. lc-lmdh drawn ${drawn} frames, x ${maxX.toFixed(2)}, y ${lastY.toFixed(3)}, ${hud.speedKmh.toFixed(1)} km/h, ${v4.stats.commands} commands`);
      check("7. registered once, set up once, spawned once", v4.stats.registrations === 1 && v4.stats.setups === 1 && v4.stats.spawns === 1 && v4.stats.errors === 0 && v4.failed === null, JSON.stringify(v4.stats));
      check("7. drawn from the sim's poses", drawn > 10 && v4.ready);
      check("7. on the track's ground (y = 5), heading +X as the TS car was, driven toward the wall", lastY > 5 && lastY < 6 && maxX > 10 && fwd.x > 0.95, `${lastY} ${maxX} ${fwd.toArray()}`);
      check("7. the HUD reads it live", hud.rpm > 0 && hud.speedKmh > 20);
      await v4.dispose();
      check("7. dispose: HUD let go, no warning", huds[huds.length - 1] === null && warns.length === 0, JSON.stringify(warns));
    } finally {
      await v4?.dispose();
      w.end();
    }
  });

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} live WASM end-to-end checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
