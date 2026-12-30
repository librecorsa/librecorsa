/**
 * The WASM sim worker (wasm-sim-worker.ts) and its page side (wasm-worker-transport.ts), headless:
 *
 *   npx tsx src/lib/sim/transport/wasm-worker-transport-test.ts
 *
 * The worker core runs on one end of a real MessageChannel (structured clone, transfers and SharedArrayBuffer sharing
 * as in a browser), the real `loadSimWasm` loads a fake build whose `WasmSimWorld` decodes what it is sent with the
 * real decoders and writes poses, HUD, flux and FFB the way the contract says.
 *
 *  1. Shared mode (mt build, SharedArrayBuffer + Atomics) and copy mode (st build, ArrayBuffer): track (raw buffers
 *     copied, LCTG / LCTW encoded in the worker), setup (LCS4), two cars, then 600 ticks of sendInput + step read by SabHudRuntime and V4RenderBridge
 *  2. autoStep: commands advance the sim by their frame time (Atomics.waitAsync wake in shared mode)
 *  2c. A worker that is behind (its next command always waiting) still answers the page's calls between two commands
 *  3. stateHash round trip; the two modes end in the same state
 *  4. Another ABI, no WasmSimWorld, a worker crash, a world that throws: `failed` latches, calls reject
 *  5. dispose(): a zero-force sample, `world.free()`, the worker closed
 *  6. sendInput allocates nothing in shared mode; neither file touches the DOM or three.js
 *  7. A long command runs in pieces, each published: the parts' stamps negated, their track limits carrying the command
 *     before's, the last publish the command's own; the field command taken at a command's start
 *  8. A worker slower than real time for a while takes less of a command that holds several frames; one stall doesn't
 *     say so, and it takes the whole again once it has made up what it was behind
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import v8 from "node:v8";
import vm from "node:vm";
import { MessageChannel } from "node:worker_threads";
import type { CarTelemetry } from "@/types/f1";
import { SabHudRuntime } from "@/components/hud/sab-hud-source";
import { V4RenderBridge } from "../../render/v4-sab-bridge";
import type { ChassisSetup } from "../car-setup";
import type { TrackColliderBuffers, TrackWallBuffers } from "../f12026-car/TrackColliderQuery";
import {
  ABI_MAGIC,
  ABI_VERSION,
  BACKEND_MODE,
  CarPoseFrame,
  EXPECTED_ABI_SHA256,
  FFB_RING_LEN,
  FieldCommand,
  FieldFrame,
  FieldFrameView,
  HudFrame,
  INPUT_FLAG,
  InputCommand,
  MAX_GRID_CARS,
  POSE_FLAG,
  SAB_CMD_OFFSET,
  SAB_FFB_RING_OFFSET,
  SAB_FIELD_CMD_OFFSET,
  SAB_FIELD_OFFSET,
  SAB_FLUX_OFFSET,
  SAB_HUD_OFFSET,
  SAB_POSES_OFFSET,
  SAB_TOTAL_BYTES,
  SimSharedHeader,
  TrackSectorEntry,
  TrackSectorFluxBuffer,
} from "./abi";
import { decodeChassisSetupWire } from "./setup-wire";
import { decodeTrackCollider, decodeTrackWalls } from "./track-codec";
import { detectWasmCapabilities, type SimWasmModule, type WasmSimWorldLike } from "./wasm-loader";
import { createWasmWorkerCore, type WorkerPortLike } from "./wasm-sim-worker";
import { WasmWorkerError, WasmWorkerTransport, type WorkerLike } from "./wasm-worker-transport";
import { noteV4GridCap, noteV4PhysicsRevision, v4PhysicsRevision, v4ReportedGridCap, V4_PHYSICS_REVISION } from "../v4-realism";

const here = path.dirname(new URL(import.meta.url).pathname);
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
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
async function until(pred: () => boolean, max = 400): Promise<boolean> {
  for (let i = 0; i < max; i++) {
    if (pred()) return true;
    await tick();
  }
  return pred();
}
async function rejection(p: Promise<unknown>): Promise<WasmWorkerError | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof WasmWorkerError ? err : new WasmWorkerError("world", String(err));
  }
}

// ---- the fake build

const IF = InputCommand.f;
const PF = CarPoseFrame.f;
const HF = HudFrame.f;
const FF = TrackSectorFluxBuffer.f;

interface Car {
  code: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
}

class FakeWorld implements WasmSimWorldLike {
  static instances: FakeWorld[] = [];
  static throwAtTick = -1;
  tick = 0;
  cars: (Car | null)[] = new Array(MAX_GRID_CARS).fill(null);
  track: TrackColliderBuffers | null = null;
  walls: TrackWallBuffers | null = null;
  setups: (ChassisSetup | null)[] = new Array(MAX_GRID_CARS).fill(null);
  configs = new Map<number, string>();
  water = 0;
  evolution: [number, number] | null = null;
  inputSum = 0;
  lastCmdSeq = 0;
  /** Every command's flags stepped, OR-ed */
  seenFlags = 0;
  freed = false;
  stepCalls = 0;
  zeroStepCalls = 0;
  hashInHud = true;
  /** FieldCommands latched as abi.rs latches them (whole: seq = seq_end; new: not 0, not the last), with car 1's cap */
  fieldLatches = 0;
  lastFieldSeq = 0;
  lastCap1 = NaN;
  lastBias2 = NaN;

  constructor() {
    FakeWorld.instances.push(this);
  }
  load_track_lctg(bytes: Uint8Array): void {
    this.track = decodeTrackCollider(bytes);
  }
  load_walls_lctw(bytes: Uint8Array): void {
    this.walls = decodeTrackWalls(bytes);
  }
  load_setup_lcs4(carIdx: number, bytes: Uint8Array): void {
    this.setups[carIdx] = decodeChassisSetupWire(bytes);
  }
  register_car_config_json(code: number, json: string): void {
    JSON.parse(json);
    this.configs.set(code, json);
  }
  readonly aids = new Map<number, string>();
  set_driver_aids(carIdx: number, json: string): void {
    JSON.parse(json);
    this.aids.set(carIdx, json);
  }
  spawn_car(carIdx: number, code: number, x: number, y: number, z: number, yaw: number, speed: number): void {
    if (code >= 2 && !this.configs.has(code)) throw new Error(`unknown vehicle code ${code}`);
    this.cars[carIdx] = { code, x, y, z, yaw, speed };
  }
  set_water_mm(mm: number): void {
    if (mm < 0) throw new Error("negative water");
    this.water = mm;
  }
  init_track_evolution(lengthM: number, baseC: number): void {
    this.evolution = [lengthM, baseC];
  }
  set_hash_in_hud(on: boolean): void {
    this.hashInHud = on;
  }
  step_500hz(img: Uint8Array, steps: number): number {
    if (this.freed) throw new Error("freed");
    if (steps === 0) this.zeroStepCalls++;
    this.stepCalls++;
    const dv = new DataView(img.buffer, img.byteOffset, img.byteLength);
    const throttle = dv.getFloat32(SAB_CMD_OFFSET + IF.throttle.offset, true);
    const steer = dv.getFloat32(SAB_CMD_OFFSET + IF.steer.offset, true);
    this.lastCmdSeq = dv.getUint32(SAB_CMD_OFFSET + IF.seq.offset, true);
    this.seenFlags |= dv.getUint32(SAB_CMD_OFFSET + IF.flags.offset, true);
    const fseq = dv.getUint32(SAB_FIELD_CMD_OFFSET + FieldCommand.f.seq.offset, true);
    if (fseq !== 0 && fseq === dv.getUint32(SAB_FIELD_CMD_OFFSET + FieldCommand.f.seq_end.offset, true) && fseq !== this.lastFieldSeq) {
      this.lastFieldSeq = fseq;
      this.fieldLatches++;
      this.lastCap1 = dv.getFloat32(SAB_FIELD_CMD_OFFSET + FieldCommand.f.cap_ms.offset + 4, true);
      this.lastBias2 = dv.getFloat32(SAB_FIELD_CMD_OFFSET + FieldCommand.f.line_bias_m.offset + 8, true);
    }
    this.tick += steps;
    this.inputSum = Math.fround(this.inputSum + throttle * steps);
    if (FakeWorld.throwAtTick >= 0 && this.tick >= FakeWorld.throwAtTick) throw new Error("tyre model diverged");
    const t = this.tick * 0.002;
    let active = 0;
    for (let i = 0; i < MAX_GRID_CARS; i++) {
      const at = SAB_POSES_OFFSET + i * CarPoseFrame.size;
      const car = this.cars[i];
      img.fill(0, at, at + CarPoseFrame.size);
      if (!car) continue;
      active++;
      dv.setFloat64(at + PF.pos.offset, car.x + car.speed * t, true);
      dv.setFloat64(at + PF.pos.offset + 8, car.y, true);
      dv.setFloat64(at + PF.pos.offset + 16, car.z, true);
      dv.setFloat64(at + PF.quat.offset + 24, 1, true);
      dv.setFloat32(at + PF.speed_kmh.offset, car.speed * 3.6, true);
      dv.setFloat32(at + PF.throttle.offset, throttle, true);
      dv.setUint16(at + PF.car_index.offset, i, true);
      dv.setUint32(at + PF.flags.offset, POSE_FLAG.VALID | (i === 0 ? POSE_FLAG.PLAYER : 0), true);
    }
    const h = SAB_HUD_OFFSET;
    img.fill(0, h, h + HudFrame.size);
    dv.setUint32(h + HF.abi_magic.offset, ABI_MAGIC, true);
    dv.setUint32(h + HF.abi_version.offset, ABI_VERSION, true);
    dv.setUint32(h + HF.tick_seq.offset, this.tick, true);
    dv.setFloat64(h + HF.sim_time_s.offset, t, true);
    dv.setFloat32(h + HF.throttle.offset, throttle, true);
    dv.setFloat32(h + HF.steer_norm.offset, steer, true);
    dv.setFloat32(h + HF.speed_kmh.offset, (this.cars[0]?.speed ?? 0) * 3.6, true);
    dv.setFloat32(h + HF.water_depth_mm.offset, this.water, true);
    dv.setUint32(h + HF.physics_version.offset, 9, true);
    dv.setUint32(h + HF.active_car_count.offset, active, true);
    // Garbage where the worker stamps the backend: it must overwrite it
    dv.setUint32(h + HF.backend_mode.offset, 77, true);
    const f = SAB_FLUX_OFFSET;
    dv.setUint32(f + FF.seq.offset, this.tick, true);
    dv.setUint32(f + FF.sector_count.offset, 64, true);
    dv.setFloat32(f + FF.track_length_m.offset, 5000, true);
    for (let s = 0; s < 64; s++) dv.setFloat32(f + FF.sectors.offset + s * TrackSectorEntry.size + TrackSectorEntry.f.water_depth_mm.offset, this.water, true);
    // The field's frame into slot 0, its sequence words left 0 (the transport stamps them), car 1's laps = the tick
    const fa = SAB_FIELD_OFFSET;
    img.fill(0, fa, fa + FieldFrame.size);
    dv.setUint32(fa + FieldFrame.f.step_lo.offset, this.tick, true);
    dv.setUint32(fa + FieldFrame.f.cars_live.offset, 0b11, true);
    dv.setUint32(fa + FieldFrame.f.incident_total.offset, Math.floor(this.tick / 100), true);
    dv.setUint16(fa + FieldFrame.f.cars.offset + 32 + 14, this.tick % 65536, true);
    // One FFB sample a call, and a header word the world sets
    dv.setFloat32(SAB_FFB_RING_OFFSET, steer * 0.5, true);
    dv.setUint32(SimSharedHeader.f.ffb_write_idx.offset, 1, true);
    return this.tick;
  }
  state_sha256_hex(): string {
    const state = {
      tick: this.tick,
      inputSum: this.inputSum,
      cars: this.cars,
      water: this.water,
      setups: this.setups.map((s) => (s ? [s.springFrontPct, s.heaveInerterFrontPct, s.diffRampPowerDeg] : null)),
      tris: this.track ? Array.from(this.track.tris) : null,
      segs: this.walls ? Array.from(this.walls.segments) : null,
    };
    return createHash("sha256").update(JSON.stringify(state)).digest("hex");
  }
  free(): void {
    this.freed = true;
  }
}

function fakeModule(over: Partial<SimWasmModule> = {}): SimWasmModule {
  return {
    default: async () => undefined,
    initThreadPool: async () => undefined,
    abi_total_bytes: () => SAB_TOTAL_BYTES,
    abi_layout_fingerprint_hex: () => EXPECTED_ABI_SHA256,
    WasmSimWorld: FakeWorld,
    ...over,
  };
}

const MT_CAPS = detectWasmCapabilities({ crossOriginIsolated: true, SharedArrayBuffer, Atomics, validate: () => true, hardwareConcurrency: 8 });

// ---- a worker core on a MessageChannel, a transport on the other end

interface Rig {
  transport: WasmWorkerTransport;
  worker: WorkerLike;
  transfers: Transferable[][];
  closed: () => number;
  terminated: () => boolean;
  end(): void;
}

function rig(opts: { shared: boolean; mode: "mt" | "st"; autoStep: boolean; module?: SimWasmModule; now?: () => number; hardwareConcurrency?: number }): Rig {
  const ch = new MessageChannel();
  let closed = 0;
  let terminated = false;
  const mod = opts.module ?? fakeModule();
  const baseCaps = opts.hardwareConcurrency === undefined ? MT_CAPS : { ...MT_CAPS, hardwareConcurrency: opts.hardwareConcurrency };
  createWasmWorkerCore(ch.port2 as unknown as WorkerPortLike, {
    loadOptions: { importModule: async () => mod, capabilities: opts.mode === "mt" ? baseCaps : { ...baseCaps, mtCapable: false, simd128: false }, threads: 4 },
    ...(opts.now ? { now: opts.now } : {}),
    close: () => {
      closed++;
      ch.port2.close();
    },
  });
  const transfers: Transferable[][] = [];
  const worker: WorkerLike = {
    postMessage(m, t) {
      if (t) transfers.push(t);
      ch.port1.postMessage(m, t as never);
    },
    onmessage: null,
    onerror: null,
    terminate() {
      terminated = true;
      ch.port1.close();
    },
  };
  ch.port1.onmessage = (ev) => worker.onmessage?.({ data: ev.data });
  const transport = new WasmWorkerTransport({ createWorker: () => worker, shared: opts.shared, autoStep: opts.autoStep, load: opts.mode === "st" ? { forceMode: "st" } : {} });
  return {
    transport,
    worker,
    transfers,
    closed: () => closed,
    terminated: () => terminated,
    end() {
      ch.port1.close();
      ch.port2.close();
    },
  };
}

// The telemetry the HUD runtime starts from: fields the frame doesn't carry keep these
const baseTelemetry = (): CarTelemetry => ({ speedKmh: 0, rpm: 0, gear: 0, throttle: 0, brake: 0, clutch: 1, steering: 0 }) as unknown as CarTelemetry;

function collider(): TrackColliderBuffers {
  const props = { friction: 1, wetFriction: 0.7, rollingResistance: 0.01, bumpHeightM: 0, bumpLengthM: 1, bumpRise: 0, vibration: 0, validTrack: true, maxRiseM: 0.05 };
  return {
    tris: Float32Array.from([0, 0, 0, 10, 0, 0, 0, 0, 10, 10, 0, 0, 10, 0, 10, 0, 0, 10]),
    triLayer: Uint8Array.from([0, 0]),
    triUVAt: Int32Array.from([-1, -1]),
    triUV: new Float32Array(0),
    triNormal: Float32Array.from([0, 1, 0, 0, 1, 0]),
    triVertNormal: Float32Array.from({ length: 18 }, (_, i) => (i % 3 === 1 ? 1 : 0)),
    layers: [{ name: "Track_Collider_Road", isRoadCollider: true, surface: "road", grip: 1, props, tagged: true, drivable: true, uvScaleM: 0 }],
    minX: 0,
    minZ: 0,
    nx: 1,
    nz: 1,
    cellStart: Uint32Array.from([0, 2]),
    cellTris: Uint32Array.from([0, 1]),
    cellSplit: Int32Array.from([-1]),
    cellSplitK: new Uint8Array(1),
    fitted: true,
  };
}
const walls = (): TrackWallBuffers => ({ segments: Float32Array.from([0, 0, 0, 10, 2, 0]), minX: 0, minZ: 0, nx: 1, nz: 1, cellStart: Uint32Array.from([0, 1]), cellSegs: Uint32Array.from([0]) });

const SETUP: Partial<ChassisSetup> = { springFrontPct: 6, heaveInerterFrontPct: 25, diffRampPowerDeg: 7 };
const throttleAt = (i: number) => (i % 100) / 100;
const steerAt = (i: number) => Math.fround(Math.sin(i / 50) * 0.5);

/** Sets the rig up and drives 600 lockstep ticks; returns the final state hash */
async function sixHundred(label: string, shared: boolean, mode: "mt" | "st"): Promise<string> {
  // A clock 0.25 ms on at each reading: a one-step batch is timed at 250 µs a step
  let clockMs = 0;
  const r = rig({ shared, mode, autoStep: false, now: () => (clockMs += 0.25) });
  const t = r.transport;
  try {
    const ready = await t.init();
    check(`${label}: ready mode ${mode}`, ready.mode === mode && ready.useSab === shared && ready.abiSha256 === EXPECTED_ABI_SHA256, JSON.stringify(ready));
    check(`${label}: threads and grid`, mode === "mt" ? ready.threads === 4 && ready.gridCap === 20 : ready.threads === 1 && ready.gridCap === 20 && ready.fallbackReason === null, JSON.stringify(ready));
    const world = FakeWorld.instances.at(-1)!;
    check(`${label}: golden hash = a fresh world's`, ready.goldenSha256 === new FakeWorld().state_sha256_hex() && FakeWorld.instances.pop() !== undefined);
    check(`${label}: the worker's world leaves the state's digest out of the HUD frames`, !world.hashInHud);
    check(`${label}: buffer kind`, (t.sab.buffer instanceof SharedArrayBuffer) === shared && t.sab.buffer.byteLength === SAB_TOTAL_BYTES);

    const before = r.transfers.length;
    await t.loadTrack(collider(), walls());
    const sent = r.transfers.slice(before).flat() as ArrayBuffer[];
    // The raw collider buffers go as a structured copy (nothing transferred, nothing detached here); the worker encodes
    check(`${label}: track sent raw, encoded in the worker (nothing transferred)`, sent.length === 0);
    check(`${label}: track decoded by the world`, world.track?.tris.length === 18 && world.track.layers[0].name === "Track_Collider_Road" && world.walls?.segments[3] === 10);
    await t.applySetup(0, SETUP);
    check(`${label}: LCS4 setup decoded`, world.setups[0]?.springFrontPct === 6 && world.setups[0]?.heaveInerterFrontPct === 25 && world.setups[0]?.diffRampPowerDeg === 7);
    check(`${label}: an unregistered code refused, transport not latched`, (await rejection(t.spawnCar(0, 7, { x: 1, y: 0.5, z: 2, yawRad: 0, speedMs: 50 })))?.kind === "world" && t.failed === null);
    await t.registerCarConfigJson(7, '{"chassis":{"totalMassKg":1250}}');
    await t.registerCarConfigJson(8, '{"chassis":{"totalMassKg":1000}}');
    check(`${label}: car configs registered by code`, world.configs.get(7) === '{"chassis":{"totalMassKg":1250}}' && world.configs.size === 2);
    check(
      `${label}: bad registrations rejected, transport not latched`,
      (await rejection(t.registerCarConfigJson(-1, "{}")))?.kind === "bad-request" &&
        (await rejection(t.registerCarConfigJson(2.5, "{}")))?.kind === "bad-request" &&
        (await rejection(t.registerCarConfigJson(9, "")))?.kind === "bad-request" &&
        (await rejection(t.registerCarConfigJson(9, "not json")))?.kind === "world" &&
        t.failed === null
    );
    await t.spawnCar(0, 7, { x: 1, y: 0.5, z: 2, yawRad: 0, speedMs: 50 });
    await t.spawnCar(1, 8, { x: -10, y: 0.5, z: 2, yawRad: 0, speedMs: 40 });
    const aidsWorld = FakeWorld.instances[FakeWorld.instances.length - 1];
    const taken = await t.setDriverAids(0, '{"version":1}');
    const own = FakeWorld.prototype.set_driver_aids;
    (FakeWorld.prototype as { set_driver_aids?: unknown }).set_driver_aids = undefined;
    const without = await t.setDriverAids(0, '{"version":2}');
    FakeWorld.prototype.set_driver_aids = own;
    check(
      `${label}: setDriverAids reaches the world; a build without it: false, nothing done; bad ones refused, not latched`,
      taken === true &&
        without === false &&
        aidsWorld.aids.get(0) === '{"version":1}' &&
        (await rejection(t.setDriverAids(0, "")))?.kind === "bad-request" &&
        (await rejection(t.setDriverAids(25, "{}")))?.kind === "bad-request" &&
        (await rejection(t.setDriverAids(0, "not json")))?.kind === "world" &&
        t.failed === null
    );
    await t.setWaterMm(0.75);
    await t.initTrackEvolution(4318.5, 34);
    check(
      `${label}: the track evolution reaches the world; a lap of 0 or not a number refused, transport not latched`,
      FakeWorld.instances[FakeWorld.instances.length - 1].evolution?.join() === "4318.5,34" &&
        (await rejection(t.initTrackEvolution(0, 30)))?.kind === "bad-request" &&
        (await rejection(t.initTrackEvolution(Number.NaN, 30)))?.kind === "bad-request" &&
        t.failed === null
    );
    check(`${label}: bad requests rejected, transport not latched`, (await rejection(t.spawnCar(20, 1, { x: 0, y: 0, z: 0, yawRad: 0, speedMs: 0 })))?.kind === "bad-request" && (await rejection(t.setWaterMm(-1)))?.kind === "world" && (await rejection(t.step(0)))?.kind === "bad-request" && t.failed === null);

    const hud = new SabHudRuntime(t.sab, baseTelemetry(), { scheduler: null });
    let notified = 0;
    hud.subscribe(() => notified++);
    const bridge = new V4RenderBridge(t.sab);
    const ffbOut = new Float32Array(FFB_RING_LEN);
    let echo = 0;
    let lockstep = 0;
    let fieldOk = 0;
    const fieldSlot = { slot: 0, seq: 0 };
    const fv = new FieldFrameView(t.sab.view, t.sab.fieldOffset(0));
    let ffbOk = 0;
    for (let i = 0; i < 600; i++) {
      const ok = t.sendInput((c) => {
        c.set(IF.throttle, throttleAt(i));
        c.set(IF.steer, steerAt(i));
        c.set(IF.frame_dt_s, 0.002);
      });
      if (!ok) throw new Error(`sendInput ${i} refused`);
      // The AI cars' targets every 10th tick: car 1's cap = the tick, car 2's bias = −tick/10
      if (i % 10 === 0) {
        const wrote = t.writeFieldCommand((c) => {
          c.set(FieldCommand.f.cap_ms, i, 1);
          c.set(FieldCommand.f.line_bias_m, -i / 10, 2);
        });
        if (!wrote) throw new Error(`writeFieldCommand ${i} refused`);
      }
      const ts = await t.step(1);
      if (ts === i + 1) lockstep++;
      // The field's frame goes with the poses: its sequence, the pose publish, the world's step
      if (t.sab.acquire("field", fieldSlot)) {
        fv.base = t.sab.fieldOffset(fieldSlot.slot);
        if (fv.get(FieldFrame.f.seq) === fieldSlot.seq && fv.get(FieldFrame.f.pose_seq) === t.sab.load("pose_seq") && fv.get(FieldFrame.f.step_lo) === i + 1 && fv.get(FieldFrame.f.cars_live) === 0b11) fieldOk++;
      }
      hud.poll();
      bridge.pollPoses();
      bridge.pollFlux();
      if (hud.raw.tickSeq === i + 1 && hud.getSnapshot().throttle === Math.fround(throttleAt(i)) && hud.getSnapshot().steering === steerAt(i)) echo++;
      const n = t.sab.ffbDrain(ffbOut);
      if (n === 1 && ffbOut[0] === Math.fround(steerAt(i) * 0.5)) ffbOk++;
    }
    check(`${label}: 600 lockstep ticks`, lockstep === 600, `${lockstep}`);
    check(`${label}: a field frame with each pose publish, stamped (its seq, the pose seq) with the world's step`, fieldOk === 600, `${fieldOk}`);
    check(`${label}: each field command latched once, whole, by the next step`, world.fieldLatches === 60 && world.lastCap1 === 590 && world.lastBias2 === Math.fround(-59), `${world.fieldLatches} ${world.lastCap1} ${world.lastBias2}`);
    check(`${label}: HUD saw each tick's command`, echo === 600 && hud.stats.updates === 600 && hud.stats.torn === 0 && notified === 600, `${echo} ${JSON.stringify(hud.stats)} ${notified}`);
    check(`${label}: HUD backend stamped`, hud.raw.backendMode === (mode === "mt" ? BACKEND_MODE.WASM_MT : BACKEND_MODE.WASM_ST) && hud.raw.physicsVersion === 9 && hud.raw.activeCarCount === 2);
    check(`${label}: HUD has the worker's step time (µs a fixed step)`, hud.raw.simStepUs === 250, String(hud.raw.simStepUs));
    check(`${label}: render bridge: 600 pose and flux updates`, bridge.stats.poseUpdates === 600 && bridge.stats.fluxUpdates === 600 && bridge.stats.torn === 0, JSON.stringify(bridge.stats));
    const p0 = bridge.poses[0];
    check(`${label}: poses`, p0.valid && p0.carIndex === 0 && Math.abs(p0.pos[0] - (1 + 50 * 1.2)) < 1e-9 && bridge.poses[1].valid && Math.abs(bridge.poses[1].pos[0] - (-10 + 40 * 1.2)) < 1e-9 && !bridge.poses[2].valid);
    check(`${label}: flux`, bridge.fluxMeta.sectorCount === 64 && bridge.fluxMeta.seq === 600 && bridge.fluxMeta.trackLengthM === 5000);
    check(`${label}: FFB sample per step`, ffbOk === 600, `${ffbOk}`);
    check(`${label}: ${shared ? "no frame messages (shared memory)" : "one frame per step"}`, t.stats.frames === (shared ? 0 : 600), `${t.stats.frames}`);
    check(`${label}: world never stepped 0`, world.zeroStepCalls === 0 && world.stepCalls === 600);

    const hash = await t.stateHash();
    check(`${label}: stateHash round trip`, hash === world.state_sha256_hex() && /^[0-9a-f]{64}$/.test(hash));

    await t.dispose();
    const n = t.sab.ffbDrain(ffbOut);
    check(`${label}: dispose: zero force last`, n >= 1 && ffbOut[n - 1] === 0, `${n}`);
    check(`${label}: dispose: world freed, worker closed`, world.freed && r.terminated() && (await until(() => r.closed() === 1)));
    check(`${label}: after dispose`, !t.sendInput(() => undefined) && (await rejection(t.step(1)))?.kind === "disposed");
    await t.dispose();
    return hash;
  } finally {
    r.end();
  }
}

async function main(): Promise<void> {
  let mtHash = "";
  let stHash = "";
  await run("1. shared mode (mt, SharedArrayBuffer + Atomics): 600 ticks into SabHudRuntime and V4RenderBridge", async () => {
    mtHash = await sixHundred("mt", true, "mt");
  });
  await run("1. copy mode (st, ArrayBuffer): 600 ticks into SabHudRuntime and V4RenderBridge", async () => {
    stHash = await sixHundred("st", false, "st");
  });
  await run("1. an st build over a SharedArrayBuffer (isolated, no SIMD)", async () => {
    const r = rig({ shared: true, mode: "st", autoStep: false });
    try {
      const ready = await r.transport.init();
      await r.transport.spawnCar(0, 1, { x: 0, y: 0, z: 0, yawRad: 0, speedMs: 10 });
      await r.transport.step(3);
      const hud = new SabHudRuntime(r.transport.sab, baseTelemetry(), { scheduler: null });
      hud.poll();
      check("st + shared: backend WASM_ST, published in place", ready.mode === "st" && ready.useSab && hud.raw.backendMode === BACKEND_MODE.WASM_ST && hud.raw.tickSeq === 3 && r.transport.stats.frames === 0);
      await r.transport.dispose();
    } finally {
      r.end();
    }
  });

  await run("3. both modes end in the same state", async () => {
    check("mt hash = st hash", mtHash !== "" && mtHash === stHash, `${mtHash} ${stHash}`);
  });

  for (const shared of [true, false]) {
    await run(`2. autoStep (${shared ? "shared: Atomics.waitAsync wake" : "copy: input messages"})`, async () => {
      const r = rig({ shared, mode: shared ? "mt" : "st", autoStep: true });
      const t = r.transport;
      try {
        await t.init();
        await t.spawnCar(0, 1, { x: 0, y: 0, z: 0, yawRad: 0, speedMs: 10 });
        const hud = new SabHudRuntime(t.sab, baseTelemetry(), { scheduler: null });
        const at = async (want: number) => until(() => (hud.poll(), hud.raw.tickSeq === want));
        const send = (dt: number, thr: number) =>
          t.sendInput((c) => {
            c.set(IF.frame_dt_s, dt);
            c.set(IF.throttle, thr);
          });
        send(0.004, 0.25);
        check("4 ms: two steps", await at(2), `${hud.raw.tickSeq}`);
        check("the command reached the world", hud.getSnapshot().throttle === 0.25);
        send(0.003, 0.5);
        check("3 ms: one step, 1 ms carried", await at(3), `${hud.raw.tickSeq}`);
        send(0.001, 0.75);
        check("1 ms + the carry: one step", await at(4), `${hud.raw.tickSeq}`);
        send(5, 1);
        check("a stalled page: at most 0.25 s (125 steps)", await at(129), `${hud.raw.tickSeq}`);
        // An explicit step still works alongside
        check("explicit step too", (await t.step(2)) === 131);
        await t.dispose();
        check("freed", FakeWorld.instances.at(-1)!.freed);
      } finally {
        r.end();
      }
    });
  }

  await run("2c. shared autoStep, the worker behind: calls answered between two commands, every step the same", async () => {
    const FRAMES = 300;
    /**
     * A worker that is always behind: each step writes the page's next frame before it returns, FRAMES of them.
     * `call(k)`: what the page asks meanwhile, `k` frames written
     */
    const behind = async (call: (t: WasmWorkerTransport, k: number, world: FakeWorld) => void) => {
      const r = rig({ shared: true, mode: "mt", autoStep: true });
      const t = r.transport;
      const step = FakeWorld.prototype.step_500hz;
      let k = 0;
      const next = () => {
        const i = k++;
        t.sendInput((c) => {
          c.set(IF.frame_dt_s, 0.002 * (1 + (i % 3)));
          c.set(IF.throttle, throttleAt(i));
          c.set(IF.steer, steerAt(i));
        });
      };
      try {
        await t.init();
        await t.spawnCar(0, 1, { x: 0, y: 0, z: 0, yawRad: 0, speedMs: 10 });
        const world = FakeWorld.instances.at(-1)!;
        FakeWorld.prototype.step_500hz = function (this: FakeWorld, img: Uint8Array, steps: number): number {
          const out = step.call(this, img, steps);
          if (this === world && k < FRAMES) {
            next();
            call(t, k, world);
          }
          return out;
        };
        next();
        await until(() => k >= FRAMES, 20_000);
        for (let i = 0; i < 20; i++) await tick();
        return { t, world, calls: world.stepCalls, hash: world.freed ? "" : world.state_sha256_hex() };
      } finally {
        FakeWorld.prototype.step_500hz = step;
        r.end();
      }
    };
    const steps = Array.from({ length: FRAMES }, (_, i) => 1 + (i % 3)).reduce((a, b) => a + b, 0);

    const quiet = await behind(() => undefined);
    check("no call: every frame its own step batch", quiet.calls === FRAMES && quiet.world.tick === steps, `${quiet.calls} ${quiet.world.tick}`);
    // The same frames sent one at a time to a worker that waits for each
    const alone = rig({ shared: true, mode: "mt", autoStep: true });
    await alone.transport.init();
    await alone.transport.spawnCar(0, 1, { x: 0, y: 0, z: 0, yawRad: 0, speedMs: 10 });
    const waited = FakeWorld.instances.at(-1)!;
    for (let i = 0; i < FRAMES; i++) {
      alone.transport.sendInput((c) => {
        c.set(IF.frame_dt_s, 0.002 * (1 + (i % 3)));
        c.set(IF.throttle, throttleAt(i));
        c.set(IF.steer, steerAt(i));
      });
      await until(() => waited.stepCalls === i + 1);
    }
    check("...and the state of a worker that keeps up", quiet.hash === waited.state_sha256_hex(), `${quiet.hash} ${waited.state_sha256_hex()}`);
    await alone.transport.dispose();
    alone.end();

    // A call every tenth frame: V4 has it before the second frame after, however far behind it is
    const asked: number[] = [];
    const took: number[] = [];
    await behind((t, k, world) => {
      if (k % 10 !== 0) return;
      const n = asked.push(world.stepCalls) - 1;
      const set = world.set_water_mm;
      world.set_water_mm = (mm) => {
        took[mm] = world.stepCalls - asked[mm];
        set.call(world, mm);
      };
      void t.setWaterMm(n).catch(() => undefined);
    });
    check("a call asked in a frame's steps: done within one command", asked.length >= 29 && took.length === asked.length && took.every((d) => d <= 1), took.join());

    // Many calls at once: all answered, and the steps go on between
    let answered = 0;
    let atLast = 0;
    const flood = await behind((t, k, world) => {
      if (k % 5 !== 0) return;
      for (let i = 0; i < 200; i++)
        void t.setWaterMm(1).then(
          () => (answered++, (atLast = world.stepCalls)),
          () => undefined
        );
    });
    check("200 calls every fifth frame: every one answered, no step lost", answered === 59 * 200 + 200 * (FRAMES % 5 === 0 ? 1 : 0) && flood.calls === FRAMES && flood.world.tick === steps && atLast > 0, `${answered} ${flood.calls} ${flood.world.tick}`);

    // Closed while behind: no step after the one that was running
    let atDispose = 0;
    let disposed: Promise<void> | null = null;
    const left = await behind((t, k, world) => {
      if (k !== 50) return;
      atDispose = world.stepCalls;
      disposed = t.dispose();
    }).catch((err: unknown) => (check("closed while behind", false, String(err)), null));
    await disposed;
    check("closed while behind: the world freed, at most one more command run", left !== null && left.world.freed && left.world.stepCalls - atDispose <= 1, `${left?.world.stepCalls} ${atDispose}`);
  });

  await run("2b. shared autoStep: a command the worker has not taken yet passes its frame time to the next (none lost)", async () => {
    const r = rig({ shared: true, mode: "mt", autoStep: true });
    const t = r.transport;
    try {
      await t.init();
      await t.spawnCar(0, 1, { x: 0, y: 0, z: 0, yawRad: 0, speedMs: 10 });
      const hud = new SabHudRuntime(t.sab, baseTelemetry(), { scheduler: null });
      const at = async (want: number) => until(() => (hud.poll(), hud.raw.tickSeq === want));
      const send = (dt: number) => t.sendInput((c) => c.set(IF.frame_dt_s, dt));
      // Three frames written before the worker wakes: it takes only the newest, which carries all three (12 ms)
      send(0.004);
      send(0.004);
      send(0.004);
      check("three 4 ms frames written together: six steps, not two", await at(6), `${hud.raw.tickSeq}`);
      check("two commands folded into the third", t.stats.folded === 2, `${t.stats.folded}`);
      // Taken one at a time: nothing carried
      send(0.004);
      check("a frame taken alone: two more steps", await at(8), `${hud.raw.tickSeq}`);
      check("nothing more folded", t.stats.folded === 2, `${t.stats.folded}`);
      // A short stall's frames together: all of it stepped
      send(0.05);
      send(0.05);
      send(0.05);
      check("150 ms written together: stepped in full (75 steps)", await at(83), `${hud.raw.tickSeq}`);
      // A long one's: at most 0.25 s for one command (125 steps)
      for (let i = 0; i < 8; i++) send(0.05);
      check("400 ms written together: at most 0.25 s stepped (125 steps)", await at(208), `${hud.raw.tickSeq}`);
      await t.dispose();
    } finally {
      r.end();
    }
  });

  await run("2c. copy autoStep: one command out at a time, the frames meanwhile folded into one (no queue, no press lost)", async () => {
    const r = rig({ shared: false, mode: "st", autoStep: true });
    const t = r.transport;
    try {
      await t.init();
      await t.spawnCar(0, 1, { x: 0, y: 0, z: 0, yawRad: 0, speedMs: 10 });
      const hud = new SabHudRuntime(t.sab, baseTelemetry(), { scheduler: null });
      const at = async (want: number) => until(() => (hud.poll(), hud.raw.tickSeq === want));
      const send = (dt: number, thr: number, flags = 0) =>
        t.sendInput((c) => {
          c.set(IF.frame_dt_s, dt);
          c.set(IF.throttle, thr);
          c.set(IF.flags, flags);
        });
      // The first goes at once; the next three wait for the worker and become one, its press kept
      send(0.004, 0.25);
      send(0.004, 0.5, INPUT_FLAG.SHIFT_UP);
      send(0.004, 0.5);
      send(0.004, 0.75);
      check("every frame's time stepped: eight steps", await at(8), `${hud.raw.tickSeq}`);
      check("in two commands", t.stats.folded === 2 && FakeWorld.instances.at(-1)!.stepCalls === 2, `${t.stats.folded} ${FakeWorld.instances.at(-1)!.stepCalls}`);
      check("the newest inputs, and the press from the folded one", hud.getSnapshot().throttle === 0.75 && (FakeWorld.instances.at(-1)!.seenFlags & INPUT_FLAG.SHIFT_UP) !== 0);
      // A run of frames on a busy worker: one command, all of it stepped
      send(0.004, 1);
      for (let i = 0; i < 60; i++) send(0.004, 1);
      check("240 ms held back: stepped in full", await at(8 + 2 + 120), `${hud.raw.tickSeq}`);
      // A longer one: at most 0.25 s of it
      send(0.004, 1);
      for (let i = 0; i < 100; i++) send(0.004, 1);
      check("400 ms held back: 0.25 s of it stepped", await at(130 + 2 + 125), `${hud.raw.tickSeq}`);
      await t.dispose();
    } finally {
      r.end();
    }
  });

  await run("4. the build's physics revision: in its ready, and the page's room revision from then on", async () => {
    const plain = rig({ shared: false, mode: "st", autoStep: false });
    try {
      const ready = await plain.transport.init();
      check("a build without v4_physics_revision: null, the constant kept", ready.physicsRevision === null && v4PhysicsRevision() === V4_PHYSICS_REVISION, JSON.stringify(ready.physicsRevision));
    } finally {
      plain.end();
    }
    const r = rig({ shared: false, mode: "st", autoStep: false, module: fakeModule({ v4_physics_revision: () => 7 }) });
    try {
      const ready = await r.transport.init();
      check("a build at revision 7: ready says 7, the page's V4 revision is 7", ready.physicsRevision === 7 && v4PhysicsRevision() === 7, `${ready.physicsRevision} ${v4PhysicsRevision()}`);
    } finally {
      r.end();
      noteV4PhysicsRevision(V4_PHYSICS_REVISION);
    }
  });

  await run("4. a build of another ABI: init rejects, failed latches", async () => {
    const r = rig({ shared: true, mode: "mt", autoStep: false, module: fakeModule({ abi_layout_fingerprint_hex: () => "0".repeat(64) }) });
    try {
      const err = await rejection(r.transport.init());
      check("abi-mismatch", err?.kind === "abi-mismatch" && r.transport.failed === err, String(err));
      check("sendInput refused", !r.transport.sendInput(() => undefined));
      check("later calls reject with it", (await rejection(r.transport.step(1))) === err && (await rejection(r.transport.stateHash())) === err);
      await r.transport.dispose();
      check("dispose after it: no throw, worker ended", r.terminated());
    } finally {
      r.end();
    }
  });

  await run("4. a build whose world cannot register car configs: refused, transport not latched", async () => {
    class OldWorld extends FakeWorld {}
    (OldWorld.prototype as { register_car_config_json?: unknown }).register_car_config_json = undefined;
    const r = rig({ shared: false, mode: "st", autoStep: false, module: fakeModule({ WasmSimWorld: OldWorld }) });
    try {
      await r.transport.init();
      const err = await rejection(r.transport.registerCarConfigJson(4, "{}"));
      check("no-world, not latched", err?.kind === "no-world" && /cannot register/.test(err.message) && r.transport.failed === null, String(err?.message));
      await r.transport.dispose();
    } finally {
      r.end();
    }
  });

  await run("4. a build with no WasmSimWorld", async () => {
    const r = rig({ shared: false, mode: "st", autoStep: false, module: fakeModule({ WasmSimWorld: undefined }) });
    try {
      const err = await rejection(r.transport.init());
      check("no-world", err?.kind === "no-world" && r.transport.failed !== null, String(err));
      await r.transport.dispose();
    } finally {
      r.end();
    }
  });

  await run("4. the worker crashes with a request waiting", async () => {
    const r = rig({ shared: true, mode: "mt", autoStep: false });
    try {
      await r.transport.init();
      const waiting = r.transport.stateHash();
      r.worker.onerror?.({ message: "RuntimeError: unreachable" });
      const err = await rejection(waiting);
      check("waiting call rejects with the crash", err?.kind === "crash" && /unreachable/.test(err.message), String(err));
      check("latched", r.transport.failed === err && !r.transport.sendInput(() => undefined) && (await rejection(r.transport.spawnCar(0, 1, { x: 0, y: 0, z: 0, yawRad: 0, speedMs: 0 }))) === err);
      // No world.free() from a crashed worker; the page still lets go of the wheel
      await r.transport.dispose();
      const out = new Float32Array(FFB_RING_LEN);
      const n = r.transport.sab.ffbDrain(out);
      check("dispose after a crash: zero force, terminated", n >= 1 && out[n - 1] === 0 && r.terminated());
    } finally {
      r.end();
    }
  });

  for (const shared of [true, false]) {
    await run(`4. the world throws while stepping (${shared ? "shared" : "copy"})`, async () => {
      const r = rig({ shared, mode: shared ? "mt" : "st", autoStep: false });
      try {
        await r.transport.init();
        FakeWorld.throwAtTick = 3;
        await r.transport.step(2);
        const err = await rejection(r.transport.step(1));
        check("step rejects as a crash", err?.kind === "crash" && /diverged/.test(err.message), String(err));
        check("fatal latched", await until(() => r.transport.failed !== null));
        check("later calls reject", (await rejection(r.transport.stateHash()))?.kind === "crash" && !r.transport.sendInput(() => undefined));
        await r.transport.dispose();
      } finally {
        FakeWorld.throwAtTick = -1;
        r.end();
      }
    });
  }

  await run("6. sendInput allocates nothing in shared mode", async () => {
    const r = rig({ shared: true, mode: "mt", autoStep: false });
    try {
      await r.transport.init();
      v8.setFlagsFromString("--expose-gc");
      const gc = vm.runInNewContext("gc") as () => void;
      let k = 0;
      const write = (c: { set(f: typeof IF.throttle, v: number): void }) => {
        c.set(IF.throttle, (k & 7) / 8);
        c.set(IF.frame_dt_s, 0.002);
      };
      const N = 20000;
      const batch = (): number => {
        gc();
        const h0 = process.memoryUsage().heapUsed;
        for (let i = 0; i < N; i++) {
          k = i;
          r.transport.sendInput(write);
        }
        return process.memoryUsage().heapUsed - h0;
      };
      const empty = (): number => {
        gc();
        const h0 = process.memoryUsage().heapUsed;
        for (let i = 0; i < N; i++) k = i;
        return process.memoryUsage().heapUsed - h0;
      };
      for (let w = 0; w < 3; w++) batch();
      let best = Infinity;
      let base = Infinity;
      for (let b = 0; b < 7; b++) {
        best = Math.min(best, batch());
        base = Math.min(base, empty());
      }
      const perCall = (best - base) / N;
      check("< 1 byte per sendInput", perCall < 1, `${perCall.toFixed(3)} B/call`);
      await r.transport.dispose();
    } finally {
      r.end();
    }
  });

  await run("6. worker gridCap propagates on wasm-st (4 cores -> 12) and wasm-mt (8 cores -> 20)", async () => {
    noteV4GridCap(null);
    const stLow = rig({ shared: false, mode: "st", autoStep: false, hardwareConcurrency: 4 });
    try {
      const ready = await stLow.transport.init();
      check("wasm-st 4 cores reports gridCap 12", ready.mode === "st" && ready.gridCap === 12 && stLow.transport.ready?.gridCap === 12, JSON.stringify(ready));
      check("v4ReportedGridCap updated to 12", v4ReportedGridCap() === 12, String(v4ReportedGridCap()));
      await stLow.transport.dispose();
    } finally {
      stLow.end();
    }
    const mtHigh = rig({ shared: true, mode: "mt", autoStep: false, hardwareConcurrency: 8 });
    try {
      const ready = await mtHigh.transport.init();
      check("wasm-mt 8 cores reports gridCap 20", ready.mode === "mt" && ready.gridCap === 20 && mtHigh.transport.ready?.gridCap === 20, JSON.stringify(ready));
      check("v4ReportedGridCap updated to 20", v4ReportedGridCap() === 20, String(v4ReportedGridCap()));
      await mtHigh.transport.dispose();
    } finally {
      mtHigh.end();
      noteV4GridCap(null);
    }
  });

  await run("7. a long command runs in pieces of about 8 steps, each published, the field command taken at its start", async () => {
    const r = rig({ shared: true, mode: "mt", autoStep: true });
    const t = r.transport;
    const step = FakeWorld.prototype.step_500hz;
    /** What each of the world's calls found published (the call before's), and the steps it was asked for */
    const seen: { steps: number; wall: number; flags: number; edge0: number; poseSeq: number; latches: number }[] = [];
    /** The track limits each coming call latches: [flags, front left wheel past the edge (m)] */
    let latch: [number, number][] = [];
    const published = (steps: number, latches: number) => {
      const view = t.sab;
      const taken = { slot: 0, seq: 0 };
      view.acquire("hud", taken);
      const at = view.hudOffset(taken.slot);
      return {
        steps,
        wall: view.view.getFloat64(at + HF.wall_ms.offset, true),
        flags: view.view.getUint32(at + HF.track_limit_flags.offset, true),
        edge0: view.view.getFloat32(at + HF.wheel_off_edge_m.offset, true),
        poseSeq: view.load("pose_seq"),
        latches,
      };
    };
    try {
      await t.init();
      await t.spawnCar(0, 1, { x: 0, y: 0, z: 0, yawRad: 0, speedMs: 10 });
      const world = FakeWorld.instances.at(-1)!;
      FakeWorld.prototype.step_500hz = function (this: FakeWorld, img: Uint8Array, steps: number): number {
        if (this !== world) return step.call(this, img, steps);
        seen.push(published(steps, this.fieldLatches));
        // (a new field command while the command runs: the world is to see it from the next command on)
        if (seen.length === 3) t.writeFieldCommand((c) => c.view.setFloat32(c.base + FieldCommand.f.cap_ms.offset + 4, 33, true));
        const out = step.call(this, img, steps);
        const [flags, edge] = latch.shift() ?? [0, 0];
        const dv = new DataView(img.buffer, img.byteOffset);
        dv.setUint32(SAB_HUD_OFFSET + HF.track_limit_flags.offset, flags, true);
        dv.setFloat32(SAB_HUD_OFFSET + HF.wheel_off_edge_m.offset, edge, true);
        return out;
      };
      const command = async (dtS: number, wallMs: number) => {
        const tick0 = world.tick;
        t.sendInput((c) => {
          c.set(IF.frame_dt_s, dtS);
          c.set(IF.wall_ms, wallMs);
        });
        await until(() => world.tick > tick0);
        return world.tick - tick0;
      };
      latch = [[0x1, 0.1]];
      await command(0.01, 1000);
      const seqA = t.sab.load("pose_seq");
      seen.length = 0;
      latch = [[0, 0], [0x2, 0.3], [0, 0], [0x4, 0.2], [0, 0], [0, 0]];
      const steps = await command(0.1, 2000);
      const last = published(0, world.fieldLatches);
      check("7. a 100 ms command: 50 steps in pieces of 8 and a last of 10", steps === 50 && seen.map((x) => x.steps).join() === "8,8,8,8,8,10", `${steps}: ${seen.map((x) => x.steps).join()}`);
      check("7. each piece published before the next is stepped", last.poseSeq - seqA === 6 && seen.every((x, i) => x.poseSeq === seqA + i), `${seqA} ${seen.map((x) => x.poseSeq).join()} ${last.poseSeq}`);
      check("7. a part's stamp is the command's negated, the last one's the command's", seen.map((x) => x.wall).join() === "1000,-2000,-2000,-2000,-2000,-2000" && last.wall === 2000, `${seen.map((x) => x.wall).join()} ${last.wall}`);
      check("7. parts carry the limits latched so far and the command before's", seen.slice(1).map((x) => x.flags).join() === "1,3,3,7,7", seen.map((x) => x.flags).join());
      check("7. the last publish carries the command's own limits, all of them", last.flags === 0x6 && Math.abs(last.edge0 - 0.3) < 1e-6, `${last.flags} ${last.edge0}`);
      check("7. a field command written mid-command waits for the next", last.latches === seen[0].latches && seen.every((x) => x.latches === seen[0].latches), `${seen.map((x) => x.latches).join()} ${last.latches}`);
      seen.length = 0;
      latch = [[0, 0]];
      const nine = await command(0.018, 3000);
      check("7. a 60 Hz frame is one piece, and takes the field command", nine === 9 && seen.length === 1 && seen[0].wall === 2000 && world.fieldLatches === seen[0].latches + 1 && world.lastCap1 === 33, `${nine} ${seen.length} ${world.fieldLatches} ${world.lastCap1}`);
      check("7. ...its limits its own", published(0, 0).flags === 0, String(published(0, 0).flags));
      await t.dispose();
    } finally {
      FakeWorld.prototype.step_500hz = step;
      r.end();
    }
  });

  await run("8. a worker slower than real time for a while takes less a command; one stall doesn't say so", async () => {
    let clockMs = 0;
    let stepMs = 1;
    const r = rig({ shared: false, mode: "st", autoStep: true, now: () => clockMs });
    const t = r.transport;
    const step = FakeWorld.prototype.step_500hz;
    try {
      await t.init();
      await t.spawnCar(0, 1, { x: 0, y: 0, z: 0, yawRad: 0, speedMs: 10 });
      const world = FakeWorld.instances.at(-1)!;
      FakeWorld.prototype.step_500hz = function (this: FakeWorld, img: Uint8Array, steps: number): number {
        if (this === world) clockMs += steps * stepMs;
        return step.call(this, img, steps);
      };
      /** The steps one 50 ms command of `frames` page frames runs */
      const command = async (frames: number) => {
        const tick0 = world.tick;
        t.sendInput((c) => {
          c.set(IF.frame_dt_s, 0.05);
          c.set(IF.folded_frames, frames);
        });
        await until(() => world.tick > tick0);
        return world.tick - tick0;
      };
      const run50 = async (n: number, frames = 6) => {
        const out: number[] = [];
        for (let i = 0; i < n; i++) out.push(await command(frames));
        return out;
      };
      check("8. keeping up: the whole command", (await run50(5)).every((n) => n === 25));
      stepMs = 40;
      const hitch = await command(6);
      stepMs = 1;
      check("8. one stall of a second is not slowness: the next commands are whole", hitch === 25 && (await run50(6)).every((n) => n === 25), String(hitch));
      stepMs = 3;
      const slow = await run50(14);
      check("8. a worker at 2/3 of real time: whole for 10 commands (250 ms behind), then 32 ms of each", slow.join() === "25,25,25,25,25,25,25,25,25,25,16,16,16,16", slow.join());
      check("8. a command of one frame is taken whole even then", (await command(1)) === 25);
      stepMs = 0.5;
      const back = await run50(16);
      check("8. keeping up again, it takes less until the time behind is made up, then the whole", back[0] === 16 && back.at(-1) === 25 && back.join().indexOf("25,16") < 0, back.join());
      await t.dispose();
    } finally {
      FakeWorld.prototype.step_500hz = step;
      r.end();
    }
  });

  await run("6. no DOM, no three.js; the worker module binds only inside a worker", async () => {
    for (const f of ["wasm-sim-worker.ts", "wasm-worker-transport.ts"]) {
      const code = readFileSync(path.join(here, f), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      check(`${f}: no DOM`, !/\b(window|document|localStorage|HTMLElement|requestAnimationFrame)\b/.test(code));
      check(`${f}: no three.js or React`, !/from\s+["'](three|react)/.test(code) && !/@\/components|\/render\//.test(code));
    }
    check("not bound in Node", (globalThis as { onmessage?: unknown }).onmessage === undefined);
  });

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} WASM worker transport checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
