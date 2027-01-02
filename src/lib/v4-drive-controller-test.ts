/**
 * V4DriveController (v4-drive-controller.ts), headless:
 *
 *   npx tsx src/lib/v4-drive-controller-test.ts
 *
 *  1. `?sim=` parses to a V4 mode; the TS sim's `worker` / `main`, others and nothing are null
 *  2. On lc-desktop's address: the sidecar, WebHID let go on ERROR_BUSY, setups clamped per car on the wire, 60 frames
 *     through SabHudRuntime and the WebGPU track flux, then dispose: wheel back, flux freed, the sidecar stopped
 *  3. A dead sidecar: the WASM sim on the real worker core over a MessageChannel, wasm-mt (SharedArrayBuffer) and
 *     wasm-st (copy mode); `?sim=wasm-st` on lc-desktop goes there straight
 *  4. A start that fails at any step leaves nothing behind
 *  5. tick() < 2 B a frame (new frames, WebGPU flux, HUD canvas drawn) and sendInput() < 1 B a call, in steady state
 *  6. /play's adapter (v4-session-adapter.ts): the gate in drive-session.ts, the helpers, V4PlaySession on the sidecar
 *     (track, track evolution, config, setup, spawn in order; poses, HUD, WebHID, dispose) and on a stand-in controller (held presses,
 *     every car registered once, flat ground, failures handing back to the TS sim)
 *     and on WebGPU: the renderer and kit passed on (not without a kit), the track flux bound to the road, the HUD
 *     handed back to the TS sim in a replay or while watching (and on flat ground, a failure, the end), and
 *     no pose drawn from a reset or a car change until the sim publishes one after the spawn; the track evolution
 *     started once over the circuit's lap (not without one, not on flat ground; a refusal only warns)
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import v8 from "node:v8";
import vm from "node:vm";
import { MessageChannel } from "node:worker_threads";
import type { Canvas2DLike } from "@/components/hud/hud-canvas-layer";
import type { CarTelemetry } from "@/types/f1";
import { ordinalUsage, WebHidFfb, type FfbDeps, type HidApiLike, type HidCollectionLike, type HidDeviceLike, type HidReportItemLike } from "./input/webhid-ffb";
import { V4_CHASSIS_KEYS, type ChassisSetup } from "./sim/car-setup";
import {
  ABI_MAGIC,
  ABI_VERSION,
  BACKEND_MODE,
  CarPoseFrame,
  EXPECTED_ABI_SHA256,
  FFB_RING_LEN,
  HudFrame,
  INPUT_FLAG,
  InputCommand,
  InputCommandView,
  MAX_GRID_CARS,
  POSE_FLAG,
  SAB_CMD_OFFSET,
  SAB_CMD_SLOTS,
  SAB_FLUX_OFFSET,
  SAB_HUD_OFFSET,
  SAB_POSES_OFFSET,
  SAB_TOTAL_BYTES,
  SimSharedBufferView,
  TrackSectorFluxBuffer,
  WS_FRAME_HEADER_BYTES,
  WS_FRAME_KIND,
  encodeWsFrame,
  type WsFrameKind,
} from "./sim/transport/abi";
import { decodeChassisSetupWire } from "./sim/transport/setup-wire";
import type { WebSocketLike } from "./sim/transport/sidecar-transport";
import { detectWasmCapabilities, type SimWasmModule, type WasmCapabilities, type WasmSimWorldLike } from "./sim/transport/wasm-loader";
import { createWasmWorkerCore, type WorkerPortLike } from "./sim/transport/wasm-sim-worker";
import type { WorkerLike } from "./sim/transport/wasm-worker-transport";
import type { TrackFluxFactory } from "./render/v4-session-hook";
import { v4FieldRequested, v4PhysicsRequested } from "./sim/v4-realism";
import { parseV4SimOverride, V4DriveController, type V4DriveStartOptions } from "./v4-drive-controller";
import { DEFAULT_BASE_TRACK_TEMP_C, PRESS_HOLD_MS, inputFlagsOf, serializeCarConfigJson, steerOf, V4PlaySession, yawOfQuaternion, type V4WebGPUKit } from "./v4-session-adapter";
import { carConfigToJson, modVehicleCodeOf, VEHICLE_CODES } from "./sim/transport/vehicle-codes";
import { VEHICLE_MODELS } from "./cars/vehicle-models";
import { MOD_PHYSICS_FORMAT, modSimProfile } from "./mods/mod-physics";
import type { CarSimProfile } from "./sim/f12026-car/F12026CarSim";
import { garageTables, serializeCarConfigEnvelopeJson } from "./v4-aids-serializer";
import type { TrackColliderBuffers, TrackWallBuffers } from "./sim/f12026-car/TrackColliderQuery";
import { encodeTrackCollider, encodeTrackWalls } from "./sim/transport/track-codec";
import type { CameraRigCar } from "./render/camera-rig";
import type { TrackFluxCoords, TrackFluxLine } from "./render/webgpu";
import type { VehicleModelId } from "@/types/f1";
import { LC25_CAR_CONFIG } from "./sim/f12025-car/Lc25Config";
import { LC_LMDH_CONFIG } from "./sim/proto/LcLmdhConfig";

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
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const settle = async (n = 40): Promise<void> => {
  for (let i = 0; i < n; i++) await flush();
};

const IF = InputCommand.f;
const HF = HudFrame.f;
const PF = CarPoseFrame.f;
const FF = TrackSectorFluxBuffer.f;
const DESKTOP = "http://127.0.0.1:47826/play";
const WEB = "https://librecorsa.org/play";
const MT_CAPS = detectWasmCapabilities({ crossOriginIsolated: true, SharedArrayBuffer, Atomics, validate: () => true, hardwareConcurrency: 8 });
const ST_CAPS = detectWasmCapabilities({ crossOriginIsolated: false, SharedArrayBuffer, Atomics, validate: () => true, hardwareConcurrency: 8 });
const V4_SET: Pick<ChassisSetup, (typeof V4_CHASSIS_KEYS)[number]> = {
  heaveInerterFrontPct: 25,
  heaveInerterRearPct: -40,
  damperKneeFrontPct: -15,
  damperKneeRearPct: 60,
  diffRampPowerDeg: 7,
  diffRampCoastDeg: -12,
};

// ---- a fake lc-desktop sidecar behind a WebSocket

type SidecarMode = "ok" | "dead";

class FakeSocket implements WebSocketLike {
  static mode: SidecarMode = "ok";
  static all: FakeSocket[] = [];
  /** Off for the allocation measurement: a real socket copies what it sends */
  static record = true;
  binaryType = "blob";
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  texts: { type?: string; [k: string]: unknown }[] = [];
  binaries = 0;
  stepTick = 0;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
    const mode = FakeSocket.mode;
    setImmediate(() => {
      if (this.readyState === 3) return;
      if (mode === "dead") {
        this.readyState = 3;
        this.onerror?.({});
        this.onclose?.({ code: 1006 });
        return;
      }
      this.readyState = 1;
      this.onopen?.({});
    });
  }
  send(data: ArrayBuffer | string): void {
    if (this.readyState !== 1) throw new Error("not open");
    if (typeof data !== "string") {
      if (FakeSocket.record) this.binaries++;
      return;
    }
    const msg = JSON.parse(data) as { type?: string; id?: number; [k: string]: unknown };
    this.texts.push(msg);
    if (msg.type === "hello") {
      this.reply({ type: "hello", abiSha256: EXPECTED_ABI_SHA256, abiVersion: ABI_VERSION, sidecar: "lc-desktop test" });
      return;
    }
    if (msg.type === "stop") return;
    const extra: Record<string, unknown> = {};
    if (msg.type === "step") extra.tickSeq = this.stepTick += msg.steps as number;
    if (msg.type === "stateHash") extra.hex = "a".repeat(64);
    setImmediate(() => this.reply({ type: "ack", id: msg.id, ...extra }));
  }
  close(code?: number): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code });
  }
  reply(data: ArrayBuffer | object): void {
    this.onmessage?.({ data: data instanceof ArrayBuffer ? data : JSON.stringify(data) });
  }
}
const lastSocket = () => FakeSocket.all[FakeSocket.all.length - 1];

// The native sim's side: its slot 0, framed with abi.ts
const sim = SimSharedBufferView.create(false);
function simTick(i: number): void {
  const dv = sim.view;
  dv.setUint32(SAB_HUD_OFFSET + HF.abi_magic.offset, ABI_MAGIC, true);
  dv.setUint32(SAB_HUD_OFFSET + HF.abi_version.offset, ABI_VERSION, true);
  dv.setUint32(SAB_HUD_OFFSET + HF.tick_seq.offset, i, true);
  dv.setFloat32(SAB_HUD_OFFSET + HF.rpm.offset, 8000 + i, true);
  dv.setUint32(SAB_POSES_OFFSET + PF.flags.offset, POSE_FLAG.VALID | POSE_FLAG.PLAYER, true);
  dv.setFloat64(SAB_POSES_OFFSET + PF.pos.offset, i, true);
  dv.setUint32(SAB_FLUX_OFFSET + FF.seq.offset, i, true);
  dv.setUint32(SAB_FLUX_OFFSET + FF.sector_count.offset, 64, true);
}
function frame(kind: WsFrameKind, seq: number, at: number, len: number): ArrayBuffer {
  const out = new ArrayBuffer(WS_FRAME_HEADER_BYTES + len);
  encodeWsFrame(out, 0, kind, seq, sim.buffer, at, len);
  return out;
}

// ---- the WASM side: a fake build on the real worker core

class FakeWorld implements WasmSimWorldLike {
  static last: FakeWorld | null = null;
  tick = 0;
  freed = false;
  setups: Uint8Array[] = [];
  constructor() {
    FakeWorld.last = this;
  }
  load_track_lctg(): void {}
  load_walls_lctw(): void {}
  load_setup_lcs4(_carIdx: number, bytes: Uint8Array): void {
    this.setups.push(bytes.slice());
  }
  readonly configs = new Map<number, string>();
  register_car_config_json(code: number, json: string): void {
    this.configs.set(code, json);
  }
  spawn_car(): void {}
  set_water_mm(): void {}
  step_500hz(img: Uint8Array, steps: number): number {
    const dv = new DataView(img.buffer, img.byteOffset, img.byteLength);
    this.tick += steps;
    img.fill(0, SAB_POSES_OFFSET, SAB_POSES_OFFSET + CarPoseFrame.size * MAX_GRID_CARS);
    dv.setUint32(SAB_POSES_OFFSET + PF.flags.offset, POSE_FLAG.VALID, true);
    dv.setFloat64(SAB_POSES_OFFSET + PF.pos.offset, this.tick * 0.1, true);
    dv.setUint32(SAB_HUD_OFFSET + HF.tick_seq.offset, this.tick, true);
    dv.setFloat32(SAB_HUD_OFFSET + HF.throttle.offset, dv.getFloat32(SAB_CMD_OFFSET + IF.throttle.offset, true), true);
    dv.setUint32(SAB_FLUX_OFFSET + FF.seq.offset, this.tick, true);
    dv.setUint32(SAB_FLUX_OFFSET + FF.sector_count.offset, 48, true);
    return this.tick;
  }
  state_sha256_hex(): string {
    return createHash("sha256").update(String(this.tick)).digest("hex");
  }
  free(): void {
    this.freed = true;
  }
}
const fakeModule: SimWasmModule = {
  default: async () => undefined,
  initThreadPool: async () => undefined,
  abi_total_bytes: () => SAB_TOTAL_BYTES,
  abi_layout_fingerprint_hex: () => EXPECTED_ABI_SHA256,
  WasmSimWorld: FakeWorld,
};
function workerFactory(caps: WasmCapabilities): { create: () => WorkerLike; end(): void } {
  const channels: MessageChannel[] = [];
  return {
    create() {
      const ch = new MessageChannel();
      channels.push(ch);
      createWasmWorkerCore(ch.port2 as unknown as WorkerPortLike, { loadOptions: { importModule: async () => fakeModule, capabilities: caps, threads: 2 } });
      const w: WorkerLike = { postMessage: (m, t) => ch.port1.postMessage(m, t as never), onmessage: null, onerror: null, terminate: () => ch.port1.close() };
      ch.port1.onmessage = (ev) => w.onmessage?.({ data: ev.data });
      return w;
    },
    end() {
      for (const ch of channels) {
        ch.port1.close();
        ch.port2.close();
      }
    },
  };
}

// ---- stand-in renderers and a 2D context

function gpuRenderer() {
  const calls = { compute: 0, computeAsync: 0 };
  return {
    calls,
    renderer: {
      backend: { isWebGPUBackend: true },
      compute: () => void calls.compute++,
      computeAsync: () => {
        calls.computeAsync++;
        return Promise.resolve();
      },
      compileComputeAsync: () => Promise.resolve(),
    },
  };
}
function glRenderer() {
  const calls = { compute: 0 };
  return { calls, renderer: { backend: { isWebGPUBackend: false, isWebGLBackend: true }, compute: () => void calls.compute++ } };
}
/** Draws nothing; its methods on the prototype, as a real context's are */
class NullCtx implements Canvas2DLike {
  calls = 0;
  fillStyle: unknown = "";
  strokeStyle: unknown = "";
  lineWidth = 1;
  font = "";
  textAlign = "left";
  textBaseline = "alphabetic";
  globalAlpha = 1;
  direction = "inherit";
  save(): void {
    this.calls++;
  }
  restore(): void {}
  clearRect(): void {}
  fillRect(): void {}
  strokeRect(): void {}
  beginPath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  arc(): void {}
  closePath(): void {}
  fill(): void {}
  stroke(): void {}
  fillText(_text: string, _x: number, _y: number): void {}
}

// ---- a WebHID wheel: a HID PID base with fixed effect blocks

const pid = (id: number) => (0x0f << 16) | id;
const X = (0x01 << 16) | 0x30;
const Y = (0x01 << 16) | 0x31;
const variable = (usages: number[], size: number, count: number, min: number, max: number): HidReportItemLike => ({ usages, reportSize: size, reportCount: count, logicalMinimum: min, logicalMaximum: max, isArray: false, isConstant: false });
const selector = (usages: number[]): HidReportItemLike => ({ usages, reportSize: 8, reportCount: 1, logicalMinimum: 1, logicalMaximum: usages.length, isArray: true, isConstant: false });
const padding = (bits: number): HidReportItemLike => ({ reportSize: 1, reportCount: bits, isConstant: true, isArray: false });
function pidCollections(): HidCollectionLike[] {
  const index = variable([pid(0x22)], 8, 1, 1, 40);
  const outputReports = [
    {
      reportId: 1,
      items: [
        index,
        selector([0x26, 0x27, 0x30, 0x31].map(pid)),
        variable([pid(0x50)], 16, 1, 0, 32767),
        variable([pid(0x54)], 16, 1, 0, 32767),
        variable([pid(0x51)], 16, 1, 0, 32767),
        variable([pid(0x52)], 8, 1, 0, 255),
        variable([pid(0x53)], 8, 1, 0, 255),
        variable([X, Y], 1, 2, 0, 1),
        variable([pid(0x56)], 1, 1, 0, 1),
        padding(5),
        variable([ordinalUsage(1), ordinalUsage(2)], 8, 2, 0, 255),
        variable([pid(0xa7)], 16, 1, 0, 32767),
      ],
    },
    { reportId: 5, items: [index, variable([pid(0x70)], 16, 1, -10000, 10000)] },
    { reportId: 10, items: [index, selector([0x79, 0x7a, 0x7b].map(pid)), variable([pid(0x7c)], 8, 1, 0, 255)] },
    { reportId: 11, items: [index] },
    { reportId: 12, items: [selector([0x97, 0x98, 0x99, 0x9a, 0x9b, 0x9c].map(pid))] },
    { reportId: 13, items: [variable([pid(0x7e)], 8, 1, 0, 255)] },
  ];
  return [
    { usagePage: 0x01, usage: 0x04, inputReports: [{ reportId: 2, items: [variable([X], 16, 1, 0, 65535)] }] },
    { usagePage: 0x0f, usage: 0x92, outputReports, featureReports: [] },
  ];
}
class FakeWheel implements HidDeviceLike {
  opened = false;
  opens = 0;
  vendorId = 0x1234;
  productId = 0x5678;
  productName = "Fake DD Base";
  collections = pidCollections();
  async open() {
    this.opens++;
    this.opened = true;
  }
  async close() {
    this.opened = false;
  }
  async sendReport() {}
  async sendFeatureReport() {}
  async receiveFeatureReport(): Promise<DataView> {
    throw new Error("no feature reports");
  }
}
function fakeHid(wheel: FakeWheel): HidApiLike {
  return {
    requestDevice: async () => [wheel],
    getDevices: async () => [wheel],
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
}
const instantDeps: FfbDeps = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, Math.min(ms, 5)),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  sleep: async () => undefined,
};
/** Records what the controller tells a WebHID driver */
const hidSpy = () => {
  const calls: boolean[] = [];
  return { calls, setNativeFfbSuppressed: (on: boolean) => void calls.push(on) };
};

/** Records what V4PlaySession tells the asphalt's flux binding (webgpu/asphalt.ts through the kit) */
const asphaltSpy = () => {
  const spyObj = {
    calls: [] as string[],
    coordsFreed: 0,
    enable(): void {
      spyObj.calls.push("enable");
    },
    bake(line: TrackFluxLine): TrackFluxCoords {
      spyObj.calls.push(`bake ${line.samples.length}`);
      return { texture: { dispose: () => void spyObj.coordsFreed++ }, worldMin: { x: 0, y: 0 }, worldSize: { x: 1, y: 1 } } as unknown as TrackFluxCoords;
    },
    bind(b: { flux: { webgpu: boolean } } | null): boolean {
      spyObj.calls.push(b ? `bind ${b.flux.webgpu}` : "bind null");
      return b !== null;
    },
    setLive(n: number): void {
      spyObj.calls.push(`live ${n}`);
    },
  };
  return spyObj;
};

const startOpts = (w: { create: () => WorkerLike }, extra: Partial<V4DriveStartOptions> = {}): V4DriveStartOptions => ({
  vehicle: "lc26",
  env: { location: DESKTOP, capabilities: MT_CAPS },
  transportOptions: {
    sidecar: { WebSocket: FakeSocket, reconnect: { maxAttempts: 0 } },
    sidecarConnectTimeoutMs: 200,
    wasm: { createWorker: w.create, autoStep: false },
  },
  ...extra,
});
/** A valid one-cell ground of `tris` triangles, as the page's collider builds it (LCTG-encodable) */
function minimalGround(tris: number): TrackColliderBuffers {
  return {
    tris: Float32Array.from({ length: tris * 9 }, (_, i) => (i % 31) - 15.5),
    triLayer: new Uint8Array(tris),
    triUVAt: new Int32Array(tris).fill(-1),
    triUV: new Float32Array(0),
    triNormal: Float32Array.from({ length: tris * 3 }, (_, i) => (i % 3 === 1 ? 1 : 0)),
    triVertNormal: Float32Array.from({ length: tris * 9 }, (_, i) => (i % 3 === 1 ? 1 : 0)),
    layers: [{
      name: "Track_Collider_Road",
      isRoadCollider: true,
      surface: "road",
      grip: 1,
      props: { friction: 1, wetFriction: 0.7, rollingResistance: 0.01, bumpHeightM: 0, bumpLengthM: 1, bumpRise: 0, vibration: 0, validTrack: true, maxRiseM: Infinity },
      tagged: true,
      drivable: true,
      uvScaleM: 0,
    }],
    minX: -20,
    minZ: -20,
    nx: 1,
    nz: 1,
    cellStart: Uint32Array.of(0, tris),
    cellTris: Uint32Array.from({ length: tris }, (_, i) => i),
    cellSplit: Int32Array.of(-1),
    cellSplitK: new Uint8Array(1),
    fitted: true,
  };
}
/** A valid one-cell wall grid of `segs` segments (LCTW-encodable) */
function minimalWalls(segs: number): TrackWallBuffers {
  return {
    segments: Float32Array.from({ length: segs * 6 }, (_, i) => (i % 13) - 6.5),
    minX: -20,
    minZ: -20,
    nx: 1,
    nz: 1,
    cellStart: Uint32Array.of(0, segs),
    cellSegs: Uint32Array.from({ length: segs }, (_, i) => i),
  };
}

const v4Of = (c: ChassisSetup) => V4_CHASSIS_KEYS.map((k) => c[k]);
const lastSetupOnWire = (s: FakeSocket): ChassisSetup => {
  const msgs = s.texts.filter((m) => m.type === "applySetup");
  return decodeChassisSetupWire(new Uint8Array(Buffer.from(String(msgs[msgs.length - 1]?.lcs4), "base64")));
};

async function main(): Promise<void> {
  const { createTrackFlux } = await import("./render/webgpu/track-flux");

  // First, before the other sections leave the JIT polymorphic feedback: what is measured is the steady state
  await run("5. tick() < 2 B a frame, sendInput() < 1 B a call (sidecar, WebGPU flux, HUD canvas)", async () => {
    v8.setFlagsFromString("--expose-gc");
    const gc = vm.runInNewContext("gc") as () => void;
    FakeSocket.mode = "ok";
    FakeSocket.record = false;
    const w = workerFactory(MT_CAPS);
    const gpu = gpuRenderer();
    const drive = new V4DriveController();
    try {
      await drive.start(startOpts(w, { search: "?sim=v4", renderer: gpu.renderer, webgpuKit: { createTrackFlux }, trackFluxOpts: { resolution: 64 }, canvasCtx: new NullCtx() }));
      check("5. on the sidecar, with the WebGPU flux", drive.backend === "native-sidecar" && drive.coordinator?.trackFlux?.webgpu === true);
      // New frames as the sidecar's receive writes them: into the back slots, published
      const view = drive.transport!.view;
      const u8 = new Uint8Array(view.buffer);
      const poseSrc = new Uint8Array(sim.buffer, SAB_POSES_OFFSET, CarPoseFrame.size * MAX_GRID_CARS);
      const fluxSrc = new Uint8Array(sim.buffer, SAB_FLUX_OFFSET, TrackSectorFluxBuffer.size);
      const hudSrc = new Uint8Array(sim.buffer, SAB_HUD_OFFSET, HudFrame.size);
      simTick(1);
      let seq = 1;
      const publish = (): void => {
        seq++;
        sim.view.setUint32(SAB_HUD_OFFSET + HF.tick_seq.offset, seq, true);
        sim.view.setUint32(SAB_FLUX_OFFSET + FF.seq.offset, seq, true);
        let slot = view.backSlot("pose");
        u8.set(poseSrc, view.poseOffset(slot, 0));
        view.publish("pose", slot);
        slot = view.backSlot("flux");
        u8.set(fluxSrc, view.fluxOffset(slot));
        view.publish("flux", slot);
        slot = view.backSlot("hud");
        u8.set(hudSrc, view.hudOffset(slot));
        view.publish("hud", slot);
      };
      const r = gpu.renderer;
      const N = 4000;
      const batch = (doTick: boolean): number => {
        gc();
        const h0 = process.memoryUsage().heapUsed;
        for (let i = 0; i < N; i++) {
          publish();
          if (doTick) drive.tick(i, r);
        }
        return process.memoryUsage().heapUsed - h0;
      };
      for (let i = 0; i < 3; i++) batch(true);
      let best = Infinity;
      let base = Infinity;
      for (let i = 0; i < 7; i++) {
        best = Math.min(best, batch(true));
        base = Math.min(base, batch(false));
      }
      const perTick = (best - base) / N;
      console.log(`      tick() with new poses, flux (WebGPU compute) and HUD (canvas drawn): ${perTick.toFixed(2)} B a frame`);
      check("5. tick(): < 2 B a frame", perTick < 2, `${perTick.toFixed(2)} B`);
      const c = drive.coordinator!;
      check("5. every frame drawn and uploaded", c.stats.hudDraws === c.stats.ticks && c.stats.fluxUploads === c.stats.ticks && gpu.calls.compute === c.stats.ticks && gpu.calls.computeAsync === 0);

      let k = 0;
      const write = (cmd: InputCommandView) => {
        cmd.view.setFloat32(cmd.base + IF.throttle.offset, (k & 7) / 8, true);
        cmd.view.setFloat64(cmd.base + IF.frame_dt_s.offset, 0.002, true);
      };
      const M = 20000;
      const sends = (send: boolean): number => {
        gc();
        const h0 = process.memoryUsage().heapUsed;
        for (let i = 0; i < M; i++) {
          k = i;
          if (send) drive.sendInput(write);
        }
        return process.memoryUsage().heapUsed - h0;
      };
      for (let i = 0; i < 3; i++) sends(true);
      let sBest = Infinity;
      let sBase = Infinity;
      for (let i = 0; i < 7; i++) {
        sBest = Math.min(sBest, sends(true));
        sBase = Math.min(sBase, sends(false));
      }
      const perSend = (sBest - sBase) / M;
      console.log(`      sendInput() on the sidecar: ${perSend.toFixed(3)} B a call`);
      check("5. sendInput(): < 1 B a call", perSend < 1 && drive.sendInput(write), `${perSend.toFixed(3)} B`);
    } finally {
      FakeSocket.record = true;
      await drive.dispose();
      w.end();
    }
  });

  await run("1. ?sim= parses to a V4 mode; anything else lets the page choose", async () => {
    const cases: [string | null | undefined, ReturnType<typeof parseV4SimOverride>][] = [
      ["?sim=v4", "auto"],
      ["sim=v4", "auto"],
      ["?sim=sidecar", "native-sidecar"],
      ["?sim=wasm-mt", "wasm-mt"],
      ["?sim=wasm-st", "wasm-st"],
      ["?track=valencia&sim=wasm-st&car=lc26", "wasm-st"],
      ["?sim=worker", "auto"],
      ["?sim=main", "auto"],
      ["?sim=", "auto"],
      ["?sim=V4", "auto"],
      ["?sim=constructor", "auto"],
      ["?sim=toString", "auto"],
      ["?track=valencia", "auto"],
      ["", "auto"],
      [null, "auto"],
      [undefined, "auto"],
    ];
    const wrong = cases.filter(([q, want]) => parseV4SimOverride(q) !== want);
    check(`1. ${cases.length} query strings`, wrong.length === 0, wrong.map(([q]) => `${q} -> ${parseV4SimOverride(q)}`).join("; "));
    const src = readFileSync(path.join(here, "v4-drive-controller.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    check("1. no storage, no DOM, no static three.js", !/\b(localStorage|sessionStorage|window|document|HTMLElement|navigator)\b/.test(src) && !/from\s+["'](three|react)/.test(src) && !/import\s*\(\s*["']three/.test(src));
    const carSetup = readFileSync(path.join(here, "sim/car-setup.ts"), "utf8");
    check("1. car-setup.ts: the V4 keys' note says the sheets have them", !/No car's setup sheet has them yet/.test(carSetup) && /setup-sheet\.ts/.test(carSetup.slice(carSetup.indexOf("export const V4_CHASSIS_KEYS") - 600, carSetup.indexOf("export const V4_CHASSIS_KEYS"))));
  });

  await run("2. the sidecar: ERROR_BUSY hand-off, clamped setups, 60 frames, dispose", async () => {
    FakeSocket.mode = "ok";
    const w = workerFactory(MT_CAPS);
    const gpu = gpuRenderer();
    const wheel = new FakeWheel();
    const hid = new WebHidFfb(fakeHid(wheel), instantDeps);
    const drive = new V4DriveController();
    try {
      await hid.reconnect();
      check("2. WebHID holds the wheel first", hid.status.state === "ready" && wheel.opened && wheel.opens === 1);
      const sockets = FakeSocket.all.length;
      const res = await drive.start(startOpts(w, { search: "?sim=v4", renderer: gpu.renderer, webgpuKit: { createTrackFlux }, trackFluxOpts: { resolution: 64 }, canvasCtx: new NullCtx(), webHidFfb: hid }));
      const sock = lastSocket();
      check("2. the sidecar, one socket on the pinned address", res.backend === "native-sidecar" && res.requested === "auto" && res.fallbackReason === undefined && drive.backendMode === BACKEND_MODE.NATIVE_SIDECAR && FakeSocket.all.length === sockets + 1 && sock.url === "ws://127.0.0.1:47826/sim");
      check("2. getters", drive.transport !== null && drive.coordinator !== null && drive.sabHud !== null && drive.failed === null && !drive.disposed && drive.vehicle === "lc26");

      sock.reply({ type: "ffbStatus", nativeFfbActive: true, suppressWebHid: false, errorCode: "0x800700AA" });
      await settle();
      check("2. ERROR_BUSY: WebHID lets go of the wheel", hid.isNativeFfbSuppressed() && !wheel.opened);

      await drive.applySetup(0, { springFrontPct: 6, ...V4_SET });
      const lc26 = lastSetupOnWire(sock);
      check("2. lc26: inerters and knees on the wire, the diff ramps 0 (MFD dials)", lc26.heaveInerterFrontPct === 25 && lc26.heaveInerterRearPct === -40 && lc26.damperKneeFrontPct === -15 && lc26.damperKneeRearPct === 60 && lc26.diffRampPowerDeg === 0 && lc26.diffRampCoastDeg === 0 && lc26.springFrontPct === 6, JSON.stringify(v4Of(lc26)));
      await drive.applySetup(1, V4_SET, "ka100");
      const kart = lastSetupOnWire(sock);
      check("2. ka100: every V4 field 0", v4Of(kart).every((v) => v === 0), JSON.stringify(v4Of(kart)));
      await drive.applySetup(2, { ...V4_SET, heaveInerterFrontPct: 400, diffRampPowerDeg: 2.6 }, "lc-lmdh");
      const lmdh = lastSetupOnWire(sock);
      check("2. lc-lmdh: all six, to the slider limits and steps", lmdh.heaveInerterFrontPct === 100 && lmdh.diffRampPowerDeg === 3 && lmdh.diffRampCoastDeg === -12 && lmdh.damperKneeRearPct === 60, JSON.stringify(v4Of(lmdh)));
      check("2. applySetup went to car indexes 0, 1, 2", sock.texts.filter((m) => m.type === "applySetup").map((m) => m.carIdx).join() === "0,1,2");

      await drive.loadTrack({ trackId: "valencia" });
      await drive.registerCarConfigJson(3, '{"chassis":{}}');
      await drive.spawnCar(0, 3, { x: 1, y: 2, z: 3, yawRad: 0.5, speedMs: 0 });
      await drive.setWaterMm(0.4);
      const tickSeq = await drive.step(5);
      const hex = await drive.stateHash();
      const of = (t: string) => sock.texts.find((m) => m.type === t);
      check("2. forwarded control calls", of("loadTrack")?.trackId === "valencia" && of("registerCarConfig")?.vehicleCode === 3 && of("registerCarConfig")?.json === '{"chassis":{}}' && of("spawnCar")?.vehicleCode === 3 && of("setWaterMm")?.waterMm === 0.4 && tickSeq === 5 && hex === "a".repeat(64));

      let poses = 0;
      let fluxes = 0;
      let huds = 0;
      let quiet = 0;
      for (let i = 1; i <= 60; i++) {
        simTick(i);
        sock.reply(frame(WS_FRAME_KIND.POSES, i, SAB_POSES_OFFSET, CarPoseFrame.size));
        sock.reply(frame(WS_FRAME_KIND.HUD, i, SAB_HUD_OFFSET, HudFrame.size));
        sock.reply(frame(WS_FRAME_KIND.FLUX, i, SAB_FLUX_OFFSET, TrackSectorFluxBuffer.size));
        const t = drive.tick(i * 16.7, gpu.renderer);
        if (t.posesUpdated) poses++;
        if (t.fluxUpdated) fluxes++;
        if (t.hudUpdated) huds++;
        const again = drive.tick(i * 16.7 + 8, gpu.renderer);
        if (!again.posesUpdated && !again.fluxUpdated && !again.hudUpdated) quiet++;
      }
      const hud = drive.sabHud!;
      const coord = drive.coordinator!;
      check("2. 60 frames: poses, HUD, WebGPU flux", poses === 60 && huds === 60 && fluxes === 60 && quiet === 60 && coord.trackFlux?.webgpu === true && gpu.calls.compute === 60 && gpu.calls.computeAsync === 0, `${poses} ${huds} ${fluxes} ${quiet} ${JSON.stringify(gpu.calls)}`);
      check("2. the HUD runtime read them", hud.raw.tickSeq === 60 && hud.getSnapshot().rpm === 8060 && hud.raw.backendMode === BACKEND_MODE.NATIVE_SIDECAR && coord.stats.hudDraws === 60);
      check("2. sendInput goes out", drive.sendInput((c) => c.set(IF.throttle, 1)));

      const view = drive.transport!.view;
      let freed = 0;
      const flux = coord.trackFlux!;
      flux.texture.addEventListener("dispose", () => freed++);
      flux.dataTexture.addEventListener("dispose", () => freed++);
      await drive.dispose();
      await settle();
      check("2. dispose: the sidecar told to stop with zero force, the socket closed", sock.texts.some((m) => m.type === "stop" && m.zeroForce === true) && sock.readyState === 3);
      const out = new Float32Array(FFB_RING_LEN);
      const n = view.ffbDrain(out);
      check("2. dispose: a zero force sample queued", n >= 1 && out[n - 1] === 0, `${n}`);
      check("2. dispose: the flux's storage and data textures freed", freed === 2);
      check("2. dispose: WebHID no longer suppressed, it takes the wheel back", !hid.isNativeFfbSuppressed() && wheel.opened && wheel.opens === 2, JSON.stringify(hid.status));
      check("2. after dispose: refs cleared", drive.disposed && drive.transport === null && drive.coordinator === null && drive.sabHud === null && drive.backend === null && drive.backendMode === null);
      const after = drive.tick(1000, gpu.renderer);
      check("2. after dispose: sendInput false, tick all false", !drive.sendInput(() => undefined) && !after.posesUpdated && !after.fluxUpdated && !after.hudUpdated && after.nowMs === 1000 && gpu.calls.compute === 60);
      check("2. after dispose: control calls refuse", await drive.step(1).then(() => false, () => true));
      await drive.dispose();
      check("2. dispose again: nothing", drive.disposed);
      check("2. start after dispose refuses", await drive.start(startOpts(w)).then(() => false, () => true));
    } finally {
      await drive.dispose();
      await hid.dispose();
      w.end();
    }
  });

  for (const [label, caps] of [["wasm-mt", MT_CAPS], ["wasm-st", ST_CAPS]] as const) {
    await run(`3. a dead sidecar: the WASM sim (${label}) on the worker core`, async () => {
      FakeSocket.mode = "dead";
      const w = workerFactory(caps);
      const gl = glRenderer();
      const spy = hidSpy();
      const drive = new V4DriveController();
      try {
        // No kit and no factory: create() imports track-flux.ts on demand
        const res = await drive.start(startOpts(w, { vehicle: "lc-lmdh", env: { location: DESKTOP, capabilities: caps }, renderer: gl.renderer, webHidFfb: spy }));
        const shared = drive.transport!.view.buffer instanceof SharedArrayBuffer;
        check(`3. ${label}, with the reason`, res.backend === label && drive.backendMode === (label === "wasm-mt" ? BACKEND_MODE.WASM_MT : BACKEND_MODE.WASM_ST) && /native sidecar unavailable/.test(res.fallbackReason ?? ""), String(res.fallbackReason));
        check(`3. ${label}: ${label === "wasm-mt" ? "a SharedArrayBuffer" : "copy mode"}`, shared === (label === "wasm-mt"));
        check("3. WebHID left alone (nothing native)", spy.calls.join() === "false");
        await drive.applySetup(0, V4_SET);
        await drive.applySetup(1, V4_SET, "liana");
        const world = FakeWorld.last!;
        const [lmdh, liana] = world.setups.map((b) => decodeChassisSetupWire(b));
        check("3. the worker got lc-lmdh's six, liana's at 0", world.setups.length === 2 && V4_CHASSIS_KEYS.every((k) => lmdh[k] === V4_SET[k]) && v4Of(liana).every((v) => v === 0));
        await drive.registerCarConfigJson(4, '{"chassis":{}}');
        check("3. registerCarConfigJson reaches the worker's world", world.configs.get(4) === '{"chassis":{}}');
        await drive.spawnCar(0, 1, { x: 0, y: 0, z: 0, yawRad: 0, speedMs: 0 });
        let echoed = 0;
        let poses = 0;
        let fluxes = 0;
        for (let i = 0; i < 60; i++) {
          drive.sendInput((c) => c.view.setFloat32(c.base + IF.throttle.offset, (i % 4) / 4, true));
          await drive.step(1);
          const t = drive.tick(i, gl.renderer);
          if (t.posesUpdated) poses++;
          if (t.fluxUpdated) fluxes++;
          if (t.hudUpdated && drive.sabHud!.getSnapshot().throttle === (i % 4) / 4) echoed++;
        }
        const flux = drive.coordinator!.trackFlux!;
        check("3. 60 ticks: input echoed in the HUD, poses, WebGL2 flux", echoed === 60 && poses === 60 && fluxes === 60 && flux.webgpu === false && flux.sectorCount.value === 48 && gl.calls.compute === 0, `${echoed} ${poses} ${fluxes}`);
        check("3. stateHash", (await drive.stateHash()) === world.state_sha256_hex());
        let freed = 0;
        flux.dataTexture.addEventListener("dispose", () => freed++);
        await drive.dispose();
        check("3. dispose: the world freed, the flux freed, WebHID released again", world.freed && freed === 1 && spy.calls.join() === "false,false");
      } finally {
        await drive.dispose();
        w.end();
      }
    });
  }

  await run("3. ?sim=wasm-st on lc-desktop: no socket, single-threaded", async () => {
    FakeSocket.mode = "ok";
    const w = workerFactory(MT_CAPS);
    const sockets = FakeSocket.all.length;
    const drive = new V4DriveController();
    try {
      const res = await drive.start(startOpts(w, { search: "?sim=wasm-st" }));
      check("3. wasm-st, no socket, asked for", res.backend === "wasm-st" && res.requested === "wasm-st" && FakeSocket.all.length === sockets);
      check("3. no renderer yet: no flux; tick still polls", drive.coordinator!.trackFlux === null && !drive.tick(0).fluxUpdated);
    } finally {
      await drive.dispose();
      w.end();
    }
    const w2 = workerFactory(MT_CAPS);
    const plain = new V4DriveController();
    try {
      const res = await plain.start(startOpts(w2, { env: { location: WEB, capabilities: MT_CAPS } }));
      check("3. off lc-desktop, no ?sim=: wasm-mt", res.backend === "wasm-mt" && res.requested === "auto" && res.fallbackReason === undefined);
    } finally {
      await plain.dispose();
      w2.end();
    }
  });

  await run("4. a start that fails leaves nothing behind", async () => {
    // a) the transport itself: a dead sidecar with noFallback
    FakeSocket.mode = "dead";
    const w = workerFactory(MT_CAPS);
    try {
      const spy = hidSpy();
      const a = new V4DriveController();
      const base = startOpts(w, { webHidFfb: spy });
      const errA = await a.start({ ...base, transportOptions: { ...base.transportOptions, noFallback: true } }).then(() => null, (e: unknown) => e);
      check("4a. the transport fails: rejects, nothing made, WebHID untouched", errA instanceof Error && a.transport === null && a.coordinator === null && a.sabHud === null && spy.calls.length === 0 && !a.sendInput(() => undefined) && !a.tick(0).hudUpdated);

      // b) the track flux factory throws: the WASM sim started is taken down
      const b = new V4DriveController();
      const boom: TrackFluxFactory = () => {
        throw new Error("no GPU device");
      };
      const errB = await b.start(startOpts(w, { renderer: gpuRenderer().renderer, createTrackFlux: boom, webHidFfb: spy })).then(() => null, (e: unknown) => e);
      const worldB = FakeWorld.last!;
      await settle();
      check("4b. the track flux fails: the error passed on, the WASM world freed, nothing linked", errB instanceof Error && /no GPU device/.test(errB.message) && worldB.freed && b.transport === null && b.coordinator === null && b.sabHud === null && spy.calls.length === 0, String(errB));

      // c) after everything else, the HUD's frame loop fails to start: the WebGPU flux freed, WebHID released, the sidecar stopped
      FakeSocket.mode = "ok";
      const c = new V4DriveController();
      const spyC = hidSpy();
      let freed = 0;
      const watched: TrackFluxFactory = (r, texels, o) => {
        const f = createTrackFlux(r, texels, o);
        f.texture.addEventListener("dispose", () => freed++);
        return f;
      };
      const errC = await c
        .start(startOpts(w, { renderer: gpuRenderer().renderer, webgpuKit: { createTrackFlux: watched }, trackFluxOpts: { resolution: 64 }, webHidFfb: spyC, hudOptions: { scheduler: { request: () => { throw new Error("no frame loop"); }, cancel: () => undefined } } }))
        .then(() => null, (e: unknown) => e);
      const sock = lastSocket();
      await settle();
      check("4c. the last step fails: flux freed, WebHID linked then released, the sidecar stopped", errC instanceof Error && /no frame loop/.test(errC.message) && freed === 1 && spyC.calls.join() === "false,false" && sock.readyState === 3 && sock.texts.some((m) => m.type === "stop") && c.transport === null && c.coordinator === null, `${String(errC)} ${freed} ${spyC.calls.join()}`);

      // d) disposed while the transport is still connecting
      const d = new V4DriveController();
      const pending = d.start(startOpts(w, { renderer: gpuRenderer().renderer, webgpuKit: { createTrackFlux } }));
      await d.dispose();
      const errD = await pending.then(() => null, (e: unknown) => e);
      await settle();
      check("4d. disposed mid-start: rejects, the socket it opened closed, nothing kept", errD instanceof Error && lastSocket().readyState === 3 && d.transport === null && d.coordinator === null, String(errD));
    } finally {
      w.end();
    }
  });

  await run("6a. /play's gate: the list drive-session.ts checks is the ?sim= values the controller takes", async () => {
    const session = readFileSync(path.join(here, "drive-session.ts"), "utf8");
    // (the gate's list is sim/v4-realism.ts's, which also holds the realism at Full under V4)
    const gated = /const v4Requested = v4PhysicsRequested\(window\.location\.search\)/.test(session);
    const gate = /export const V4_SIM_MODES[^=]*= \[([^\]]*)\]/.exec(readFileSync(path.join(here, "sim/v4-realism.ts"), "utf8"));
    const listed = gated && gate ? [...gate[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort() : [];
    const ctl = readFileSync(path.join(here, "v4-drive-controller.ts"), "utf8");
    const modes = /const SIM_MODES[^{]*\{([^}]*)\}/.exec(ctl);
    const keys = modes ? [...modes[1].matchAll(/^\s*"?([\w-]+)"?\s*:/gm)].map((m) => m[1]).sort() : [];
    check("6a. drive-session's list = SIM_MODES' keys", listed.length === 4 && listed.join() === keys.join(), `${listed.join()} | ${keys.join()}`);
    const addresses = [null, undefined, "", "?", "?sim=", "?sim=worker", "?sim=main", "?sim=ts", "?v4field=0", ...listed.map((k) => `?sim=${k}`)];
    check("6a. V4 is the physics and drives the AI field whatever the address says", addresses.every((s) => v4PhysicsRequested(s) && v4FieldRequested(s)));
    check("6a. the module is imported on demand only (no static import of it or of the controller)", !/^import\s(?!type\b)[^;]*v4-session-adapter/m.test(session) && !/^import\s(?!type\b)[^;]*v4-drive-controller/m.test(session) && /await import\("@\/lib\/v4-session-adapter"\)|import\("@\/lib\/v4-session-adapter"\)/.test(session));
    check("6a. the default /play starts nothing and stores nothing: the adapter is behind the gate, no storage in the adapter", /if \(v4Requested\)/.test(session) && !/localStorage|sessionStorage|STORAGE_KEYS/.test(readFileSync(path.join(here, "v4-session-adapter.ts"), "utf8")));
    // Where the page puts the TS car somewhere else off line, V4's car goes there too: a run starting over (a reset, the
    // turn picked from the menu), the tow, the flashback. (Online placements stay the TS car's: V4 is off online)
    const body = (start: RegExp, end: RegExp): string => {
      const a = session.search(start);
      if (a < 0) return "";
      const b = session.slice(a).search(end);
      return b < 0 ? "" : session.slice(a, a + b);
    };
    const respawns = (code: string): boolean => /v4Play\?\.respawn\(\)/.test(code);
    check("6a. a run starting over respawns V4 (resetRun)", respawns(body(/this\.resetRun = \(reason\) =>/, /\n {4}\};\n/)));
    check("6a. the tow respawns V4 (moveTowedCar)", respawns(body(/const moveTowedCar = /, /\n {4}\};\n/)));
    check("6a. the flashback respawns V4 (flashbackReplay)", respawns(body(/const flashbackReplay = /, /\n {4}\};\n/)));
    const damageAt = session.indexOf("v4DamageLevel = aiField ? aiField.damageLevel");
    check(
      "6a. the session's damage is worked out before V4's command of the frame (a spawn it brings takes this frame's)",
      damageAt > 0 && damageAt < session.indexOf("v4Play.frame(v4Inputs"),
    );
    check("6a. the pit limiter holds V4's car by V4's speed while V4 draws it", /pitStop\.filterInputs\(inputs, v4Reads\(\) \? Math\.abs\(v4CarTel!\.speedMs\) : /.test(session));
    check(
      "6a. a rolling start's formation pace holds V4's car by V4's speed (the assisted launch's limiter, the pit limiter off)",
      /if \(!coolDown\.active && !pitStop\.limiterOn && rollingAutoMs !== undefined && v4Reads\(\)\) \{\s*const lim = applySpeedLimiter\(Math\.abs\(v4CarTel!\.speedMs\), rollingAutoMs, inputs\.throttle, inputs\.brake\);/.test(session) &&
        session.indexOf("rollingAutoMs, inputs.throttle") < session.indexOf("v4Play.frame(v4Inputs")
    );
    const limiterAt = session.indexOf("inputs.pitLimiter = !coolDown.active && pitStop.limiterOn;");
    check("6a. the frame's inputs say whether the pit limiter holds the car, before V4's command", limiterAt > 0 && limiterAt < session.indexOf("v4Play.frame(v4Inputs"));
    check("6a. a pit stop's work goes to V4 too (servicePitStop)", /v4Play\?\.servicePit\(\{ newSet: true, compound, repair \}\)/.test(body(/const servicePitStop = /, /\n {4}\};\n/)));
    const stateBody = body(/state: \(out\) => \{/, /\n {14}\},\n/);
    // What they are told as is v4-page-session.ts's, which the headless lap tools take too
    const envBody = /export function v4EnvironmentState\(out: V4SessionState, env: TrackEnvironment, practice: boolean\): void \{[\s\S]*?\n\}/.exec(readFileSync(path.join(here, "v4-page-session.ts"), "utf8"))?.[0] ?? "";
    check(
      "6a. V4 is told the sky and the road's surface as the TS track evolution has them",
      /v4EnvironmentState\(out, getTrackEnv\(\), raceNow\(\)\.kind === "practice" && !quali\);/.test(stateBody) && /const w = env\.weather;/.test(envBody) && /out\.hasSky = true/.test(envBody) && /solarIrradianceWm2\(sunElevationDeg\(w\.clockH\), w\.cloudCover\)/.test(envBody) && /out\.humidity = w\.humidityPct \/ 100/.test(envBody) && /out\.surfacePreset = /.test(envBody) && /out\.rain = w\.rainIntensity/.test(envBody) && /out\.fullGripHeld = env\.trackEvolution\.fullGrip/.test(envBody) && /out\.roadRestarts = env\.weatherRestarts/.test(envBody) && /out\.roadEven = evenRoad\(practice, out\.surfacePreset\)/.test(envBody),
      stateBody.slice(0, 120)
    );
    check("6a. practice damage is not judged on the TS shadow while V4 draws the car (V4 judges its own)", /const soloDamage = soloDamageOn\(\) && !v4Reads\(\) \? practiceDamage : null;/.test(session) && /v4DamageLevel = aiField \? aiField\.damageLevel : mpRace \? \(mpRace\.start\.rules\?\.damage \?\? "off"\) : soloDamageOn\(\) \? soloDamageLevel\(\) : "off";/.test(session) && /const soloDamageLevel = \(\): DamageLevel => \(freeRoam \? freeRoamDamage\(\) : settings\.practiceDamage\);/.test(session));
    check("6a. the road (its water per wheel, rubber, wake) is read at V4's car while V4 draws it, the weather V4 is told with it", /trackEnv\.placeAt\(physics, v4Reads\(\) && v4EnvPlaced \? v4EnvPlace : null\);\n\s*trackEnv\.update\(/.test(session) && /v4EnvPlace\.wheels = v4Fx \? v4Fx\.wheels : NO_PLACE_WHEELS;/.test(session) && /v4EnvPlace\.sMeters = v4OnLap\.s;/.test(session));
  });

  await run("6b. V4PlaySession: helpers (yaw from the car's rotation, buttons, steer)", async () => {
    const yawQ = (yaw: number) => ({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-12;
    check("6b. yaw 0 / π/2 / −π/2 / π round trip", [0, Math.PI / 2, -Math.PI / 2, 2.5, -2.5].every((y) => near(yawOfQuaternion(yawQ(y)), y)) && near(Math.abs(yawOfQuaternion(yawQ(Math.PI))), Math.PI));
    // The sim's forward is (sin yaw, cos yaw): a rotation of +Z by the quaternion must land there
    const q = { x: 0.1, y: 0.7, z: -0.05, w: 0.7 };
    const n = Math.hypot(q.x, q.y, q.z, q.w);
    const [x, y, z, w] = [q.x / n, q.y / n, q.z / n, q.w / n];
    const fx = 2 * (x * z + w * y);
    const fz = 1 - 2 * (x * x + y * y);
    const yaw = yawOfQuaternion({ x, y, z, w });
    check("6b. yaw = the heading of the car's +Z on XZ, also pitched and rolled", near(Math.sin(yaw) * Math.hypot(fx, fz), fx) && near(Math.cos(yaw) * Math.hypot(fx, fz), fz));
    check("6b. buttons", inputFlagsOf({}) === 0 && inputFlagsOf({ shiftUp: true, shiftDown: true, neutral: true, toggleXMode: true, overtake: true, manualOverride: true, steerRim: true }) === (INPUT_FLAG.SHIFT_UP | INPUT_FLAG.SHIFT_DOWN | INPUT_FLAG.NEUTRAL | INPUT_FLAG.TOGGLE_AERO | INPUT_FLAG.OVERTAKE | INPUT_FLAG.MANUAL_OVERRIDE | INPUT_FLAG.STEER_RIM));
    check("6b. gear select, the clutch whatever works it (Gear up at a manual start, none bound), the handbrake only when bound", inputFlagsOf({ selectGear: -1 }) === INPUT_FLAG.SELECT_REVERSE && inputFlagsOf({ selectGear: 1 }) === INPUT_FLAG.SELECT_FIRST && inputFlagsOf({ selectGear: 3 as never }) === 0 && inputFlagsOf({ clutchBound: true }) === 0 && inputFlagsOf({ clutchBound: true, clutch: 0 }) === INPUT_FLAG.CLUTCH_BOUND && inputFlagsOf({ clutchBound: false, clutch: 1 }) === INPUT_FLAG.CLUTCH_BOUND && inputFlagsOf({ clutchBound: false }) === 0 && inputFlagsOf({ handbrake: 0 }) === INPUT_FLAG.HANDBRAKE_BOUND);
    check("6b. burnout only while held", inputFlagsOf({ burnout: true }) === INPUT_FLAG.BURNOUT && inputFlagsOf({ burnout: false }) === 0);
    check("6b. the pit limiter: its bit while it holds the car, none otherwise", inputFlagsOf({ pitLimiter: true }) === INPUT_FLAG.PIT_LIMITER && inputFlagsOf({ pitLimiter: false }) === 0);
    check("6b. steer: rim, then stick, then the keys' ramp, then the keys; clamped, NaN 0", steerOf({ analogSteer: 0.3, padSteer: -0.9, kbSteer: 1 }) === 0.3 && steerOf({ padSteer: -0.9, kbSteer: 1 }) === -0.9 && steerOf({ kbSteer: 0.4, steerLeft: 1 }) === 0.4 && steerOf({ kbSteer: 0, steerLeft: 1 }) === -1 && steerOf({ steerRight: 1 }) === 1 && steerOf({ analogSteer: 7 }) === 1 && steerOf({ analogSteer: NaN }) === 0 && steerOf({}) === 0);
    check("6b. PRESS_HOLD_MS is a tap", PRESS_HOLD_MS > 16 && PRESS_HOLD_MS <= 100);
  });

  await run("6c. V4PlaySession on the sidecar: track, the car's config, setup, spawn at the TS car's pose; poses, HUD, WebHID, dispose", async () => {
    FakeSocket.mode = "ok";
    const w = workerFactory(MT_CAPS);
    const sockets = FakeSocket.all.length;
    const spy = hidSpy();
    const huds: (unknown | null)[] = [];
    const warns: unknown[] = [];
    const log = { info: () => undefined, warn: (...a: unknown[]) => void warns.push(a) };
    const chassis = { springFrontPct: 3, ...V4_SET } as unknown as ChassisSetup;
    const yaw = Math.PI / 2;
    const car = { vehicle: "lc25" as const, chassis, position: { x: 10, y: 5, z: -3 }, quaternion: { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, speedMs: 12 };
    let cols: { ground: TrackColliderBuffers | null; walls: TrackWallBuffers | null } | null = null;
    // WebGPU: the page's renderer and kit (the real track flux; the asphalt's binding recorded)
    const gpu = gpuRenderer();
    const asph = asphaltSpy();
    const kit = { createTrackFlux, v4Asphalt: asph };
    const base = {
      search: "?sim=sidecar",
      trackId: "valencia",
      car: () => car,
      colliders: () => cols,
      webHidFfb: spy,
      onSabHud: (h: unknown) => void huds.push(h),
      log,
      renderer: () => gpu.renderer,
      webgpuKit: () => kit,
      trackLine: () => ({ samples: [], totalLengthM: 4000 }),
    };

    // (V4 is the physics on every page: its address picks no other)
    const plain = await V4PlaySession.start({ ...base, search: "?lap=1", startOptions: startOpts(w) });
    check("6c. no ?sim=: V4 starts, with its HUD", plain !== null && plain.backend === "native-sidecar" && FakeSocket.all.length === sockets + 1 && huds.length === 1 && huds[0] !== null, String(plain?.backend));
    await plain?.dispose();
    huds.length = 0;
    spy.calls.length = 0;
    const before = FakeSocket.all.length;

    const v4 = await V4PlaySession.start({ ...base, startOptions: startOpts(w) });
    try {
      const sock = lastSocket();
      check("6c. started on the sidecar, the HUD runtime handed over", v4 !== null && v4.backend === "native-sidecar" && FakeSocket.all.length === before + 1 && huds.length === 1 && huds[0] !== null && huds[0] === v4?.controller.sabHud);
      check("6c. the renderer and the kit went on: the track flux made on the WebGPU path", v4?.controller.coordinator?.trackFlux?.webgpu === true);
      if (!v4) return;
      const pos = { x: 0, y: 0, z: 0, set(a: number, b: number, c: number) { this.x = a; this.y = b; this.z = c; } };
      const quat = { x: 0, y: 0, z: 0, w: 1, set(a: number, b: number, c: number, d: number) { this.x = a; this.y = b; this.z = c; this.w = d; } };

      for (let i = 0; i < 5; i++) v4.frame({ throttle: 1 }, 1 / 60, i * 16.7);
      await settle();
      check("6c. no circuit yet: nothing sent, not drawn", !sock.texts.some((m) => m.type === "loadTrack" || m.type === "spawnCar") && sock.binaries === 0 && !v4.ready && !v4.drawnPose(pos, quat) && v4.stats.frames === 5);

      const ground = minimalGround(64);
      const walls = minimalWalls(16);
      cols = { ground, walls };
      v4.frame({ throttle: 1 }, 1 / 60, 100);
      await settle();
      const kinds = sock.texts.map((m) => m.type).filter((t) => t !== "hello");
      const of = (t: string) => sock.texts.find((m) => m.type === t);
      check("6c. in order: track, the track evolution, lc25's config (code 2), its setup on car 0, its spawn, then tyre_radii_m fieldCall", kinds.join() === "loadTrack,initTrackEvolution,registerCarConfig,applySetup,spawnCar,fieldCall" && of("fieldCall")?.name === "tyre_radii_m", kinds.join());
      check("6c. the track by its id, with its colliders as LCTG / LCTW in base64", of("loadTrack")?.trackId === "valencia" && of("loadTrack")?.lctg === Buffer.from(encodeTrackCollider(ground)).toString("base64") && of("loadTrack")?.lctw === Buffer.from(encodeTrackWalls(walls)).toString("base64"));
      check("6c. the track evolution over the circuit's lap, the road at the default 30 °C", of("initTrackEvolution")?.trackLengthM === 4000 && of("initTrackEvolution")?.baseTrackTempC === DEFAULT_BASE_TRACK_TEMP_C && DEFAULT_BASE_TRACK_TEMP_C === 30 && v4.stats.evolutions === 1);
      check(
      "6c. lc25 registered under code 2 with the envelope: the config the TS sim runs and its garage tables",
      of("registerCarConfig")?.vehicleCode === 2 &&
        of("registerCarConfig")?.json === serializeCarConfigEnvelopeJson("lc25") &&
        serializeCarConfigJson("lc25") === carConfigToJson(LC25_CAR_CONFIG) &&
        JSON.stringify((JSON.parse(String(of("registerCarConfig")?.json ?? "{}")) as { garage?: unknown }).garage) === JSON.stringify(garageTables("lc25"))
    );
      const wire = lastSetupOnWire(sock);
      check("6c. the garage setup on car 0, clamped to lc25's sheet (inerters and knees kept, the diff ramps 0: MFD dials)", of("applySetup")?.carIdx === 0 && wire.springFrontPct === 3 && v4Of(wire).join() === "25,-40,-15,60,0,0", JSON.stringify(v4Of(wire)));
      const sp = of("spawnCar")!;
      check("6c. spawned at the TS car's pose, heading and speed", sp.carIdx === 0 && sp.vehicleCode === 2 && sp.x === 10 && sp.y === 5 && sp.z === -3 && Math.abs((sp.yawRad as number) - yaw) < 1e-12 && sp.speedMs === 12, JSON.stringify(sp));
      check("6c. stats", v4.stats.registrations === 1 && v4.stats.setups === 1 && v4.stats.spawns === 1 && v4.stats.errors === 0 && v4.ready && v4.failed === null);
      check("6c. spawned on the circuit: nothing new told the HUD", huds.length === 1);
      check("6c. nothing published since the spawn: car 0 not drawn yet", !v4.drawnPose(pos, quat));

      // Driving: each frame one command out, the poses in
      const sentBefore = sock.binaries;
      let drawn = 0;
      for (let i = 1; i <= 30; i++) {
        simTick(i);
        sock.reply(frame(WS_FRAME_KIND.POSES, i, SAB_POSES_OFFSET, CarPoseFrame.size));
        sock.reply(frame(WS_FRAME_KIND.HUD, i, SAB_HUD_OFFSET, HudFrame.size));
        sock.reply(frame(WS_FRAME_KIND.FLUX, i, SAB_FLUX_OFFSET, TrackSectorFluxBuffer.size));
        v4.frame({ throttle: 0.5, steerRight: 1 }, 1 / 60, 200 + i * 16.7);
        if (v4.drawnPose(pos, quat) && pos.x === i) drawn++;
      }
      check("6c. 30 frames: 30 commands out, car 0 drawn where the sim has it each frame", sock.binaries - sentBefore === 30 && v4.stats.commands === 30 && drawn === 30, `${sock.binaries - sentBefore} ${v4.stats.commands} ${drawn}`);
      const hud = v4.controller.sabHud!;
      check("6c. the HUD runtime read the sim's frames; 30 driving frames told the page nothing new", hud.raw.tickSeq === 30 && hud.getSnapshot().rpm === 8030 && huds.length === 1);
      check("6c. the road reads the flux: baked once, bound once (WebGPU), live once the sim has sectors", asph.calls.join() === "bake 0,bind true,live 0,live 64" && gpu.calls.compute >= 30, `${asph.calls.join()} ${gpu.calls.compute}`);
      // A replay or watching another car: the HUD back to the TS sim's telemetry, and V4's again after; only changes told
      v4.setHudDriving(false);
      v4.setHudDriving(false);
      const inReplay = huds.slice(1);
      v4.setHudDriving(true);
      v4.setHudDriving(true);
      check("6c. replay / watching: null once, then V4's HUD once", inReplay.length === 1 && inReplay[0] === null && huds.length === 3 && huds[2] === hud);
      const view = v4.controller.transport!.view;
      const cmd = new InputCommandView(view.view, view.cmdOffset((view.load("cmd_write_seq") - 1) % SAB_CMD_SLOTS));
      check("6c. the last command: throttle, steer right, folded 1, frame time", Math.abs(cmd.get(IF.throttle) - 0.5) < 1e-7 && cmd.get(IF.steer) === 1 && cmd.get(IF.steer_right) === 1 && cmd.get(IF.folded_frames) === 1 && Math.abs(cmd.get(IF.frame_dt_s) - 1 / 60) < 1e-7 && cmd.get(IF.flags) === 0);
      const cam = v4.cameraCar({ telemetry: { speedMs: 1 }, wheelbaseM: 3.6, yawRateRadS: 0.1, vxMs: 7 } as unknown as CameraRigCar, pos, quat);
      const p0 = v4.controller.coordinator!.bridge.poses[0];
      check(
        "6c. the camera follows V4's car (pose, yaw rate + right, body speeds; no pitch, roll or ride height added), the rest from the TS car",
        cam.worldPosition === (pos as unknown) && cam.worldQuaternion === (quat as unknown) && cam.wheelbaseM === 3.6 && cam.vxMs === p0.vel[2] && cam.yawRateRadS === -p0.yawRate && cam.pitchRad === 0 && cam.rollRad === 0 && cam.rideHeightOffsetM === 0 && cam.telemetry.speedMs === 1,
        `${cam.vxMs} ${cam.yawRateRadS}`
      );

      // The same car and setup: nothing again; a new setup object: setup only; respawn: setup and spawn
      const n0 = sock.texts.length;
      v4.frame({}, 1 / 60, 800);
      await settle();
      check("6c. nothing changed: no control call", sock.texts.length === n0);
      car.chassis = { ...chassis, springFrontPct: 6 } as ChassisSetup;
      v4.frame({}, 1 / 60, 817);
      await settle();
      check("6c. a new setup: applySetup only, no respawn, no second register", sock.texts.slice(n0).map((m) => m.type).join() === "applySetup" && lastSetupOnWire(sock).springFrontPct === 6, `${sock.texts.slice(n0).map((m) => m.type).join()} ${lastSetupOnWire(sock).springFrontPct}`);
      car.position = { x: -40, y: 6, z: 2 };
      check("6c. drawn before the reset", v4.drawnPose(pos, quat));
      v4.respawn();
      check("6c. respawn: the pre-reset car not drawn from that moment", !v4.drawnPose(pos, quat));
      const n1 = sock.texts.length;
      v4.frame({}, 1 / 60, 834);
      await settle();
      const re = sock.texts.slice(n1);
      check("6c. respawn: setup and spawn at the new pose, then tyre_radii_m fieldCall (no track, no register)", re.map((m) => m.type).join() === "applySetup,spawnCar,fieldCall" && re[1].x === -40 && re[1].y === 6 && re[1].z === 2 && re[2].name === "tyre_radii_m", re.map((m) => `${m.type}:${m.name ?? ""}`).join());
      v4.frame({}, 1 / 60, 851);
      check("6c. spawned, but no pose published since: still not drawn", !v4.drawnPose(pos, quat));
      simTick(31);
      sock.reply(frame(WS_FRAME_KIND.POSES, 31, SAB_POSES_OFFSET, CarPoseFrame.size));
      v4.frame({}, 1 / 60, 868);
      check("6c. the first pose after the spawn: drawn again", v4.drawnPose(pos, quat) && pos.x === 31);
      {
        // Moved as it is (a car fallen through the ground): `place_car` alone, no new car, and drawn all the while
        const drive = v4.controller;
        const asked: unknown[] = [];
        const n2 = sock.texts.length;
        drive.fieldCall = async (name, args) => (asked.push([name, ...args]), { applied: true, result: null });
        v4.moveCar({ x: 12, y: 3, z: -7, yawRad: 0.5, speedMs: 0 });
        await settle();
        v4.frame({}, 1 / 60, 885);
        await settle();
        check("6c. moveCar: place_car alone, at the pose given; no new car, drawn on", JSON.stringify(asked) === '[["place_car",0,12,3,-7,0.5,0]]' && sock.texts.length === n2 && v4.drawnPose(pos, quat), `${JSON.stringify(asked)} ${sock.texts.length - n2}`);
        // A sim without the call, or one that refuses it (told in the log): the respawn, at the TS car's pose
        for (const answer of ["lacks", "refuses"]) {
          const n3 = sock.texts.length;
          drive.fieldCall = async () => {
            if (answer === "refuses") throw new Error("no");
            return { applied: false, result: null };
          };
          v4.moveCar({ x: 12, y: 3, z: -7, yawRad: 0.5, speedMs: 0 });
          await settle();
          v4.frame({}, 1 / 60, 902);
          await settle();
          check(`6c. moveCar on a sim that ${answer} it: a respawn`, sock.texts.slice(n3).map((m) => m.type).join() === "applySetup,spawnCar", sock.texts.slice(n3).map((m) => m.type).join());
        }
        check("6c. ... the refusal told once", warns.splice(0).length === 1);
      }

      sock.reply({ type: "ffbStatus", nativeFfbActive: true, suppressWebHid: false, errorCode: "0x800700AA" });
      await settle();
      check("6c. WebHID kept off the wheel while the sidecar holds it", spy.calls.includes(true), spy.calls.join());

      await v4.dispose();
      await settle();
      check("6c. dispose: HUD let go, the sidecar stopped, WebHID back", huds[huds.length - 1] === null && sock.readyState === 3 && sock.texts.some((m) => m.type === "stop") && spy.calls[spy.calls.length - 1] === false && v4.controller.disposed);
      check("6c. dispose: the road lets go of the flux, the coordinates freed", asph.calls[asph.calls.length - 1] === "bind null" && asph.coordsFreed === 1, `${asph.calls.join()} ${asph.coordsFreed}`);
      const k = sock.binaries;
      v4.frame({ throttle: 1 }, 1 / 60, 900);
      check("6c. after dispose: frame() does nothing, drawnPose false", sock.binaries === k && !v4.drawnPose(pos, quat));
      await v4.dispose();
      check("6c. no warning on the way", warns.length === 0, JSON.stringify(warns));
    } finally {
      await v4?.dispose();
      w.end();
    }
  });

  await run("6d. V4PlaySession: presses held until read, every car registered once, flat ground not drawn, failures hand back to the TS sim", async () => {
    /** The controller's surface the session uses: records calls; the sim's read of commands is the test's to make */
    class StubDrive {
      static shared = false;
      calls: string[] = [];
      jsons = new Map<number, string>();
      spawnsAt: { x: number; yawRad: number }[] = [];
      view = SimSharedBufferView.create(StubDrive.shared);
      failed: string | null = null;
      backend = "wasm-st";
      lapLengths: number[] = [];
      sabHud = { stub: true, setLapLength: (m: number) => void this.lapLengths.push(m), setSessionSource: () => undefined, setTyreGrip: () => undefined };
      disposed = false;
      failOn: string | null = null;
      startFails = false;
      ticks = 0;
      tickRenderers: unknown[] = [];
      started: V4DriveStartOptions | null = null;
      pose = { valid: true, flags: POSE_FLAG.VALID | POSE_FLAG.PLAYER, pos: [1, 2, 3], quat: [0, 0, 0, 1], yawRate: 0.25 };
      fluxMeta = { sectorCount: 0 };
      coordinator = { bridge: { poses: [this.pose], fluxMeta: this.fluxMeta, pollPoses: () => false, poseSeq: 0 }, trackFlux: null as unknown };
      /** The sim publishes a pose frame */
      publishPose(): void {
        this.view.publish("pose", this.view.backSlot("pose"));
      }
      private cmd = new InputCommandView(this.view.view, this.view.cmdOffset(0));
      get transport() {
        return { view: this.view };
      }
      async start(o: V4DriveStartOptions) {
        this.started = o;
        this.calls.push(`start:${o.vehicle}:${o.search}`);
        if (this.startFails) throw new Error("no backend");
        return { backend: "wasm-st", requested: "wasm-st" };
      }
      private async call(name: string) {
        this.calls.push(name);
        await flush();
        if (this.failOn !== null && name.startsWith(this.failOn)) throw new Error(`${name} refused`);
      }
      async loadTrack(t: { trackId?: string; ground?: unknown; walls?: unknown }) {
        await this.call(`track:${t.trackId}:${t.ground ? "g" : "-"}:${t.walls ? "w" : "-"}`);
      }
      async initTrackEvolution(lengthM: number, baseC: number) {
        await this.call(`evolution:${lengthM}:${baseC}`);
      }
      async registerCarConfigJson(code: number, json: string) {
        this.jsons.set(code, json);
        await this.call(`register:${code}`);
      }
      async applySetup(idx: number, _s: unknown, vehicle: string) {
        await this.call(`setup:${idx}:${vehicle}`);
      }
      async spawnCar(idx: number, code: number, pose: { x: number; yawRad: number }) {
        this.spawnsAt.push(pose);
        await this.call(`spawn:${idx}:${code}`);
      }
      /** Session inputs this stub's sim has no entry point for (answered false) */
      lacks = new Set<string>();
      async sessionInput(m: { type: string; carIdx?: number; json?: string }) {
        await this.call(`session:${m.type}:${m.carIdx ?? "-"}:${m.json ?? ""}`);
        return !this.lacks.has(m.type);
      }
      aidsApplied = true;
      async setDriverAids(idx: number, json: string) {
        await this.call(`aids:${idx}:${json}`);
        return this.aidsApplied;
      }
      sendInput(write: (c: InputCommandView) => void): boolean {
        write(this.cmd.at(this.view.cmdOffset(this.view.nextCommandSlot())));
        this.view.view.setUint32(this.cmd.base, (this.view.load("cmd_write_seq") + 1) >>> 0, true);
        this.view.commitCommand();
        return true;
      }
      /** The sim reads the newest command: its flags */
      read(): number {
        return this.cmd.at(this.view.cmdOffset(this.view.takeLatestCommand())).get(IF.flags);
      }
      private polled = 0;
      /** As the coordinator's: whether the bridge read poses published since the last tick */
      tick(nowMs: number, renderer?: unknown) {
        this.ticks++;
        this.tickRenderers.push(renderer);
        const seq = this.view.load("pose_seq");
        const posesUpdated = seq !== this.polled;
        this.polled = seq;
        return { posesUpdated, fluxUpdated: false, hudUpdated: false, nowMs };
      }
      async dispose() {
        this.disposed = true;
      }
    }
    const quiet = { info: () => undefined, warn: () => undefined };
    const ground = {} as TrackColliderBuffers;
    type PlayOpts = Parameters<typeof V4PlaySession.start>[0];
    const mk = async (stub: StubDrive, car: { vehicle: VehicleModelId; chassis: ChassisSetup }, cols: { ground: TrackColliderBuffers | null; walls: TrackWallBuffers | null } | null, huds: unknown[] = [], extra: Partial<PlayOpts> = {}) =>
      V4PlaySession.start({
        ...extra,
        search: "?sim=wasm-st",
        trackId: "t",
        car: () => ({ ...car, position: { x: 3, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, speedMs: 0 }),
        colliders: () => cols,
        onSabHud: (h) => void huds.push(h),
        log: extra.log ?? quiet,
        controller: stub as unknown as V4DriveController,
      });
    const chassis = {} as ChassisSetup;

    // Presses
    const s = new StubDrive();
    const v4 = (await mk(s, { vehicle: "amg-gt3", chassis }, { ground, walls: {} as TrackWallBuffers }))!;
    v4.frame({}, 1 / 60, 0);
    await settle();
    check("6d. a built-in car (amg-gt3, code 1): no register; track with walls", s.calls.join() === "start:amg-gt3:?sim=wasm-st,track:t:g:w,setup:0:amg-gt3,spawn:0:1" && v4.ready, s.calls.join());
    {
      // The stub's pose turns left at 0.25 rad/s (about world up) heading +X (yaw 90°) at 20 m/s forward, 1 m/s to its left
      const sp = s.pose as typeof s.pose & { vel?: Float32Array };
      const h = Math.SQRT1_2;
      sp.vel = new Float32Array([20, 0, -1]);
      const camQ = { x: 0, y: h, z: 0, w: h, set: () => undefined };
      const camP = { x: 0, y: 0, z: 0, set: () => undefined };
      const ts = { telemetry: { speedMs: 1 }, yawRateRadS: 9, vxMs: 9, vyMs: 9 } as unknown as CameraRigCar;
      const own = { speedMs: 20 } as unknown as CameraRigCar["telemetry"];
      const cam = v4.cameraCar(ts, camP, camQ, own);
      check("6d. the camera's yaw rate is + right (the sim's is + left), V4's body speeds, V4's drawn telemetry", cam.yawRateRadS === -0.25 && Math.abs(cam.vxMs - 20) < 1e-6 && Math.abs(cam.vyMs - 1) < 1e-6 && cam.telemetry === own, `${cam.yawRateRadS} ${cam.vxMs} ${cam.vyMs}`);
      delete sp.vel;
      const back = v4.cameraCar(ts, camP, camQ);
      check("6d. a pose without a velocity: the TS car's yaw rate, body speeds and telemetry", back.yawRateRadS === 9 && back.vxMs === 9 && back.vyMs === 9 && back.telemetry === ts.telemetry);
    }
    v4.frame({ shiftUp: true, throttle: 1 }, 1 / 60, 1000);
    v4.frame({ throttle: 1 }, 1 / 60, 1010);
    v4.frame({ throttle: 1 }, 1 / 60, 1020);
    check("6d. a one-frame press is in every command until the sim reads one", (s.read() & INPUT_FLAG.SHIFT_UP) !== 0);
    {
      // A pit stop's work to V4's car: sent as given; a sim without the entry point is asked once, told once, never again
      const work = { newSet: true, compound: "medium" as const, repair: true };
      const json = JSON.stringify(work);
      const has = new StubDrive();
      const vh = (await mk(has, { vehicle: "amg-gt3", chassis }, { ground, walls: {} as TrackWallBuffers }))!;
      vh.frame({}, 1 / 60, 0);
      await settle();
      const in0 = vh.stats.sessionInputs;
      vh.servicePit(work);
      vh.servicePit({ ...work, repair: false });
      await settle();
      const sentHas = has.calls.filter((c) => c.startsWith("session:servicePit"));
      check("6d. a pit stop's work goes to car 0 as given, each stop", sentHas.join("|") === `session:servicePit:0:${json}|session:servicePit:0:${JSON.stringify({ ...work, repair: false })}` && vh.stats.sessionInputs - in0 === 2, sentHas.join("|"));
      await vh.dispose();
      const lacks = new StubDrive();
      lacks.lacks.add("servicePit");
      const infos: string[] = [];
      const vl = (await mk(lacks, { vehicle: "amg-gt3", chassis }, { ground, walls: {} as TrackWallBuffers }, [], { log: { info: (...a: unknown[]) => void infos.push(a.join(" ")), warn: () => undefined } }))!;
      vl.frame({}, 1 / 60, 0);
      await settle();
      vl.servicePit(work);
      await settle();
      vl.servicePit(work);
      await settle();
      const sentLacks = lacks.calls.filter((c) => c.startsWith("session:servicePit"));
      check("6d. a sim without pit service: asked once, told once, not asked again", sentLacks.length === 1 && infos.filter((i) => /has no servicePit/.test(i)).length === 1 && vl.stats.sessionRefused === 0, `${sentLacks.length} ${infos.join("|")}`);
      await vl.dispose();
    }
    v4.frame({ throttle: 1 }, 1 / 60, 1030);
    check("6d. once read it is let go", (s.read() & INPUT_FLAG.SHIFT_UP) === 0);
    v4.frame({ shiftDown: true }, 1 / 60, 1040);
    v4.frame({ overtake: true }, 1 / 60, 1050);
    const both = s.read();
    check("6d. presses while one is held join it", (both & INPUT_FLAG.SHIFT_DOWN) !== 0 && (both & INPUT_FLAG.OVERTAKE) !== 0);
    v4.frame({ toggleXMode: true, manualOverride: true }, 1 / 60, 2000);
    v4.frame({ manualOverride: true }, 1 / 60, 2000 + PRESS_HOLD_MS - 1);
    check("6d. unread: still held just under PRESS_HOLD_MS; held levels are not", (s.view.load("cmd_write_seq") - s.view.load("cmd_read_seq")) === 2 && (s.read() & (INPUT_FLAG.TOGGLE_AERO | INPUT_FLAG.MANUAL_OVERRIDE)) === (INPUT_FLAG.TOGGLE_AERO | INPUT_FLAG.MANUAL_OVERRIDE));
    v4.frame({ toggleXMode: true }, 1 / 60, 3000);
    v4.frame({}, 1 / 60, 3000 + PRESS_HOLD_MS);
    check("6d. never read (copy mode): let go after PRESS_HOLD_MS", (s.read() & INPUT_FLAG.TOGGLE_AERO) === 0);
    // Over a shared buffer a slow sim keeps the press however long it takes to read one
    StubDrive.shared = true;
    const sh = new StubDrive();
    StubDrive.shared = false;
    const v4sh = (await mk(sh, { vehicle: "amg-gt3", chassis }, { ground, walls: null }))!;
    v4sh.frame({}, 1 / 60, 0);
    await settle();
    v4sh.frame({ shiftUp: true }, 1 / 60, 1000);
    v4sh.frame({}, 1 / 60, 1500);
    const stalled = sh.read();
    v4sh.frame({}, 1 / 60, 1517);
    check("6d. shared buffer: a press unread for 500 ms is still held, let go once read", sh.view.buffer instanceof SharedArrayBuffer && (stalled & INPUT_FLAG.SHIFT_UP) !== 0 && (sh.read() & INPUT_FLAG.SHIFT_UP) === 0);
    await v4sh.dispose();
    check("6d. drawnPose: car 0 as published", (() => {
      const p = { x: 0, y: 0, z: 0, set(a: number, b: number, c: number) { this.x = a; this.y = b; this.z = c; } };
      const q = { x: 9, y: 9, z: 9, w: 9, set(a: number, b: number, c: number, d: number) { this.x = a; this.y = b; this.z = c; this.w = d; } };
      const before = !v4.drawnPose(p, q);
      s.publishPose();
      // Published, but the bridge has not read it (no tick since): still the car before the spawn
      const unread = !v4.drawnPose(p, q);
      v4.frame({}, 1 / 60, 4000);
      const ok = before && unread && v4.drawnPose(p, q) && p.x === 1 && p.y === 2 && p.z === 3 && q.w === 1;
      s.pose.flags = POSE_FLAG.VALID;
      const notPlayer = !v4.drawnPose(p, q);
      s.pose.flags = POSE_FLAG.VALID | POSE_FLAG.PLAYER;
      s.pose.pos[0] = NaN;
      const nan = !v4.drawnPose(p, q) && p.x === 1;
      s.pose.pos[0] = 1;
      s.failed = "worker died";
      const dead = !v4.drawnPose(p, q) && !v4.ready;
      s.failed = null;
      return ok && notPlayer && nan && dead;
    })());

    // A change of car: its config once, a respawn; back to a car already registered: no second register
    const car = { vehicle: "lc-lmdh" as VehicleModelId, chassis };
    const s2 = new StubDrive();
    const v42 = (await mk(s2, car, { ground, walls: null }))!;
    v42.frame({}, 1 / 60, 0);
    await settle();
    car.vehicle = "ka100";
    v42.frame({}, 1 / 60, 17);
    await settle();
    car.vehicle = "lc-lmdh";
    v42.frame({}, 1 / 60, 34);
    await settle();
    check("6d. lc-lmdh (6), ka100 (29), lc-lmdh again: each registered once, respawned on each change", s2.calls.join() === "start:lc-lmdh:?sim=wasm-st,track:t:g:-,register:6,setup:0:lc-lmdh,spawn:0:6,register:29,setup:0:ka100,spawn:0:29,setup:0:lc-lmdh,spawn:0:6", s2.calls.join());
    check(
      "6d. the JSON registered is the car's envelope: its config and garage tables",
      s2.jsons.get(6) === serializeCarConfigEnvelopeJson("lc-lmdh") &&
        (s2.jsons.get(6) ?? "").includes(carConfigToJson(LC_LMDH_CONFIG)) &&
        s2.jsons.get(29) === serializeCarConfigEnvelopeJson("ka100")
    );

    // Every car the game has: a config JSON, and each one under its own code
    const all = Object.keys(VEHICLE_CODES) as VehicleModelId[];
    const bad = all.filter((id) => {
      try {
        const j = serializeCarConfigJson(id);
        return !(j.startsWith("{\n") && JSON.parse(j) !== null);
      } catch {
        return true;
      }
    });
    check("6d. all 36 cars serialize", all.length === 36 && bad.length === 0, bad.join());

    // A circuit with no road collider: V4 on flat ground, never drawn
    const s3 = new StubDrive();
    const huds3: unknown[] = [];
    const v43 = (await mk(s3, { vehicle: "lc26", chassis }, { ground: null, walls: null }, huds3))!;
    v43.frame({}, 1 / 60, 0);
    await settle();
    s3.publishPose();
    check("6d. no road collider: no track sent, the car spawned, but not drawn and the HUD handed back", s3.calls.join() === "start:lc26:?sim=wasm-st,setup:0:lc26,spawn:0:0" && !v43.ready && !v43.drawnPose({ x: 0, y: 0, z: 0, set() {} }, { x: 0, y: 0, z: 0, w: 1, set() {} }) && huds3.length === 2 && huds3[1] === null, `${s3.calls.join()} ${huds3.length}`);

    // A refused config: failed, HUD let go, the TS sim drives; frame() quiet after
    const s4 = new StubDrive();
    s4.failOn = "register";
    const huds4: unknown[] = [];
    const v44 = (await mk(s4, { vehicle: "cat04", chassis }, { ground, walls: null }, huds4))!;
    v44.frame({}, 1 / 60, 0);
    await settle();
    const after = s4.calls.length;
    v44.frame({ throttle: 1 }, 1 / 60, 17);
    await settle();
    check("6d. a refused register: failed, HUD let go, no spawn, nothing more sent", v44.failed === "configure failed" && huds4.length === 2 && huds4[1] === null && !s4.calls.some((c) => c.startsWith("spawn")) && s4.calls.length === after && s4.view.load("cmd_write_seq") === 0 && v44.stats.errors === 1, `${s4.calls.join()} ${huds4.length}`);

    // A start that throws: null, the controller disposed, no HUD
    const s5 = new StubDrive();
    s5.startFails = true;
    const huds5: unknown[] = [];
    const v45 = await mk(s5, { vehicle: "lc26", chassis }, null, huds5);
    check("6d. start fails: null, controller disposed, no HUD", v45 === null && s5.disposed && huds5.length === 0);

    // Disposed mid-configure: no phase change after, no warning hand-off
    const s6 = new StubDrive();
    const huds6: unknown[] = [];
    const v46 = (await mk(s6, { vehicle: "mx5-gt4", chassis }, { ground, walls: null }, huds6))!;
    v46.frame({}, 1 / 60, 0);
    await v46.dispose();
    await settle();
    check("6d. disposed mid-configure: not ready, HUD let go once", !v46.ready && huds6.length === 2 && huds6[1] === null && s6.disposed);

    // A converted car: its own physics under the code kept for it, V4's measure of its limits before it is spawned
    {
      const base = VEHICLE_MODELS["vw-scirocco-gtx"].simProfile!;
      const make = (id: string, massKg: number): CarSimProfile => {
        const r = modSimProfile(base, { format: MOD_PHYSICS_FORMAT, profile: { config: { chassis: { totalMassKg: massKg } } } }, id);
        if (!r.ok) throw new Error(r.errors.join("; "));
        return r.profile;
      };
      const [a, b] = [make("mod:a", 1100), make("mod:b", 1300)];
      const limits = '{"speedsMs":[10,60]}';
      const [codeA, codeB] = [modVehicleCodeOf(a), modVehicleCodeOf(b)];
      type Answer = { applied: boolean; result: unknown };
      const withCalls = (stub: StubDrive, answer: () => Answer = () => ({ applied: true, result: limits })): StubDrive =>
        Object.assign(stub, {
          fieldCall: async (name: string, args: unknown[]): Promise<Answer> => {
            if (name !== "car_limits_json") return { applied: false, result: null };
            stub.calls.push(`limits:${args.join(":")}`);
            return answer();
          },
        });
      const car: { vehicle: VehicleModelId; chassis: ChassisSetup; own?: CarSimProfile | null } = { vehicle: "vw-scirocco-gtx", chassis, own: a };
      const s8 = withCalls(new StubDrive());
      const v48 = (await mk(s8, car, { ground, walls: null }))!;
      let t = 0;
      const go = async () => {
        v48.frame({}, 1 / 60, (t += 17));
        await settle();
        return s8.calls.splice(0).filter((c) => !c.startsWith("track") && !c.startsWith("start")).join();
      };
      const first = await go();
      check("6d. a converted car: its own physics registered, measured, set up on its base's sheet and spawned", first === `register:${codeA},limits:${codeA}:{},setup:0:vw-scirocco-gtx,spawn:0:${codeA}`, first);
      check("6d. ... with the envelope of its own physics, for V4's driver to plan on what was measured", s8.jsons.get(codeA) === serializeCarConfigEnvelopeJson("vw-scirocco-gtx", a) && v48.carPlan === "measured" && v48.ready);
      check("6d. the same car: nothing sent again", (await go()) === "");
      car.own = b;
      const second = await go();
      check("6d. another converted car on the same base is a new car, under a code of its own", codeB !== codeA && second === `register:${codeB},limits:${codeB}:{},setup:0:vw-scirocco-gtx,spawn:0:${codeB}`, second);
      car.own = null;
      const model = await go();
      const code = VEHICLE_CODES["vw-scirocco-gtx"];
      check("6d. ... and the base itself is another, under its own code", model === `register:${code},setup:0:vw-scirocco-gtx,spawn:0:${code}` && v48.carPlan === "model", model);
      car.own = a;
      const back = await go();
      check("6d. back in the first: V4 has it, and spawns it", back === `setup:0:vw-scirocco-gtx,spawn:0:${codeA}` && v48.carPlan === "measured", back);
      await v48.dispose();

      // On a circuit whose lap it opens its DRS by: after its limits and its setup, before its spawn, and once
      const s11 = new StubDrive();
      Object.assign(s11, {
        aiTrackAsked: false,
        fieldCall: async (name: string): Promise<Answer> => {
          if (name === "load_ai_track_json") Object.assign(s11, { aiTrackAsked: true });
          else if (name !== "car_limits_json") return { applied: false, result: null };
          s11.calls.push(name);
          return { applied: true, result: name === "car_limits_json" ? limits : null };
        },
      });
      const lapCar: typeof car = { vehicle: "vw-scirocco-gtx", chassis, own: a };
      const v411 = (await mk(s11, lapCar, { ground, walls: null }, [], { lapTrack: () => "{}" }))!;
      const turn = async (at: number) => {
        v411.frame({}, 1 / 60, at);
        await settle();
        return s11.calls.splice(0).filter((c) => !c.startsWith("track") && !c.startsWith("start")).join();
      };
      const placed = await turn(0);
      check("6d. a converted car's limits, its setup, the lap's track, then its spawn", placed === `register:${codeA},car_limits_json,setup:0:vw-scirocco-gtx,load_ai_track_json,spawn:0:${codeA}`, placed);
      lapCar.own = b;
      const next = await turn(17);
      check("6d. ... and the next one's, the lap's track there already", next === `register:${codeB},car_limits_json,setup:0:vw-scirocco-gtx,spawn:0:${codeB}`, next);
      await v411.dispose();

      // A sim without the call: the car drives, with no driver of V4's for it
      const s9 = withCalls(new StubDrive(), () => ({ applied: false, result: null }));
      const v49 = (await mk(s9, { vehicle: "vw-scirocco-gtx", chassis, own: b } as typeof car, { ground, walls: null }))!;
      v49.frame({}, 1 / 60, 0);
      await settle();
      check("6d. another sim is given what V4 measured of it, and one that can't take that spawns it all the same, with no plan for a driver", v49.ready && v49.carPlan === "none" && s9.calls.includes(`limits:${codeB}:${limits}`) && s9.calls.includes(`spawn:0:${codeB}`), s9.calls.join());
      await v49.dispose();

      // Physics V4 refuses: the car on its base's, as said in the log, and not asked again
      const s10 = withCalls(new StubDrive());
      const c = make("mod:c", 900);
      s10.failOn = `register:${modVehicleCodeOf(c)}`;
      const refused: string[] = [];
      const said: unknown[] = [];
      const v410 = (await mk(s10, { vehicle: "vw-scirocco-gtx", chassis, own: c } as typeof car, { ground, walls: null }, [], { onOwnRefused: (o: CarSimProfile) => void refused.push(o.id), log: { info: () => undefined, warn: (...m: unknown[]) => void said.push(m[0]) } }))!;
      for (let k = 0; k < 3; k++) {
        v410.frame({}, 1 / 60, 17 * k);
        await settle();
      }
      check(
        "6d. physics V4 refuses: it drives on its base's, and the page is told, once",
        v410.ready && v410.failed === null && v410.carPlan === "model" && s10.calls.filter((c) => c.startsWith("spawn")).join() === `spawn:0:${code}` && said.filter((m) => /own physics/.test(String(m))).length === 1 && refused.join() === "mod:c" && v410.refused(c) && !v410.refused(a),
        `${s10.calls.join()} ${said.join()}`
      );
      await v410.dispose();
    }

    // preload(): the track to the sim before driving, once; the first configure does not send it again
    const s7 = new StubDrive();
    let cols7: { ground: TrackColliderBuffers | null; walls: TrackWallBuffers | null } | null = null;
    const hudBase = { speedKmh: 0, trackProgress: 0.5 } as unknown as CarTelemetry;
    const v47 = (await V4PlaySession.start({
      search: "?sim=wasm-st",
      trackId: "t",
      car: () => ({ vehicle: "amg-gt3", chassis, position: { x: 3, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, speedMs: 0 }),
      colliders: () => cols7,
      hudBase: () => hudBase,
      log: quiet,
      controller: s7 as unknown as V4DriveController,
    }))!;
    check("6d. hudBase: the V4 HUD's snapshot starts from the page's telemetry", s7.started?.hudOptions?.base === hudBase);
    v47.preload();
    await settle();
    const noCircuit = s7.calls.join();
    cols7 = { ground, walls: null };
    v47.preload();
    v47.preload();
    await settle();
    const preloaded = s7.calls.join();
    v47.frame({}, 1 / 60, 0);
    await settle();
    check(
      "6d. preload: nothing without the circuit, then the track once; configure sends it no second time",
      noCircuit === "start:amg-gt3:?sim=wasm-st" && preloaded === "start:amg-gt3:?sim=wasm-st,track:t:g:-" && s7.calls.join() === "start:amg-gt3:?sim=wasm-st,track:t:g:-,setup:0:amg-gt3,spawn:0:1" && v47.ready,
      `${noCircuit} | ${preloaded} | ${s7.calls.join()}`
    );

    // A preload that failed: the first configure sends the track again
    const s8 = new StubDrive();
    s8.failOn = "track";
    const v48 = (await mk(s8, { vehicle: "amg-gt3", chassis }, { ground, walls: null }))!;
    v48.preload();
    await settle();
    s8.failOn = null;
    v48.frame({}, 1 / 60, 0);
    await settle();
    check("6d. a failed preload: configure sends the track again and drives", s8.calls.join() === "start:amg-gt3:?sim=wasm-st,track:t:g:-,track:t:g:-,setup:0:amg-gt3,spawn:0:1" && v48.ready && v48.failed === null, s8.calls.join());
    await v47.dispose();
    await v48.dispose();

    // The driver aids: sent once the car is spawned, again on a change and after a respawn, never the same twice
    const s9 = new StubDrive();
    const v49 = (await mk(s9, { vehicle: "amg-gt3", chassis }, { ground, walls: null }))!;
    v49.setDriverAids("A");
    await settle();
    const beforeSpawn = s9.calls.some((c) => c.startsWith("aids"));
    v49.frame({}, 1 / 60, 0);
    await settle();
    v49.setDriverAids("A");
    await settle();
    const once = s9.calls.filter((c) => c.startsWith("aids")).join();
    v49.setDriverAids("B");
    v49.setDriverAids("C");
    await settle();
    const changed = s9.calls.filter((c) => c.startsWith("aids")).join();
    v49.respawn();
    v49.frame({}, 1 / 60, 17);
    await settle();
    check(
      "6d. driver aids: none before the spawn, then once; on a change the newest; again after a respawn",
      !beforeSpawn && once === "aids:0:A" && /^aids:0:A,aids:0:(B,aids:0:)?C$/.test(changed) && s9.calls.slice(-1)[0] === "aids:0:C" && s9.calls.filter((c) => c === "aids:0:C").length === 2 && v49.stats.driverAids >= 3,
      s9.calls.join()
    );
    // A sim without a driver layer: told once, the car still driven; one that refuses it: warned once, still ready
    const told: unknown[] = [];
    const s10 = new StubDrive();
    s10.aidsApplied = false;
    const v410 = (await mk(s10, { vehicle: "amg-gt3", chassis }, { ground, walls: null }, [], { log: { info: (...a: unknown[]) => void told.push(a), warn: (...a: unknown[]) => void told.push(a) } }))!;
    v410.frame({}, 1 / 60, 0);
    v410.setDriverAids("A");
    await settle();
    v410.setDriverAids("B");
    await settle();
    const s11 = new StubDrive();
    const warned11: unknown[] = [];
    const v411 = (await mk(s11, { vehicle: "amg-gt3", chassis }, { ground, walls: null }, [], { log: { info: () => undefined, warn: (...a: unknown[]) => void warned11.push(a) } }))!;
    s11.failOn = "aids";
    v411.frame({}, 1 / 60, 0);
    v411.setDriverAids("A");
    await settle();
    v411.setDriverAids("A");
    await settle();
    check(
      "6d. no driver layer: told once (info), the car driven; refused: one warning, not sent again, still ready",
      told.filter((t) => String((t as unknown[])[0]).includes("no driver layer")).length === 1 &&
        v410.ready &&
        v410.stats.driverAids === 0 &&
        warned11.length === 1 &&
        s11.calls.filter((c) => c.startsWith("aids")).length === 1 &&
        v411.ready &&
        v411.failed === null,
      `${told.length} ${warned11.length} ${s11.calls.join()}`
    );
    await v49.dispose();
    await v410.dispose();
    await v411.dispose();
    await v4.dispose();
    await v42.dispose();
    await v43.dispose();
    await v44.dispose();

    // 6e. The renderer and the WebGPU kit: passed on only with a kit; the flux bound once there is one and the line
    const sNo = new StubDrive();
    const vNo = (await mk(sNo, { vehicle: "amg-gt3", chassis }, { ground, walls: null }, [], { renderer: () => ({ gl: true }), webgpuKit: () => null }))!;
    vNo.frame({}, 1 / 60, 0);
    check("6e. no kit (WebGL): neither the renderer nor a kit goes to the controller; tick() gets none", sNo.started !== null && !("renderer" in sNo.started) && !("webgpuKit" in sNo.started) && sNo.tickRenderers.every((r) => r === undefined));
    const R = { backend: { isWebGPUBackend: true } };
    const asph = asphaltSpy();
    const kit = { createTrackFlux: (() => null) as unknown as V4WebGPUKit["createTrackFlux"], v4Asphalt: asph };
    let line: TrackFluxLine | null = null;
    const sK = new StubDrive();
    const hudsK: unknown[] = [];
    const vK = (await mk(sK, { vehicle: "amg-gt3", chassis }, { ground, walls: null }, hudsK, { renderer: () => R, webgpuKit: () => kit, trackLine: () => line }))!;
    check("6e. a kit: the renderer and its createTrackFlux go to the controller's start", sK.started?.renderer === R && sK.started?.webgpuKit?.createTrackFlux === kit.createTrackFlux);
    vK.frame({}, 1 / 60, 0);
    await settle();
    check("6e. each tick() gets the renderer; no flux yet: nothing bound", sK.tickRenderers.length === 1 && sK.tickRenderers[0] === R && asph.calls.length === 0);
    sK.coordinator.trackFlux = { webgpu: true, texture: {} };
    vK.frame({}, 1 / 60, 17);
    check("6e. a flux but no circuit line yet: not bound (tried again each frame)", asph.calls.length === 0);
    line = { samples: [], totalLengthM: 1000 };
    vK.frame({}, 1 / 60, 34);
    vK.frame({}, 1 / 60, 51);
    sK.fluxMeta.sectorCount = 64;
    vK.frame({}, 1 / 60, 68);
    vK.frame({}, 1 / 60, 85);
    check("6e. then baked and bound once, live told on a change only", asph.calls.join() === "bake 0,bind true,live 0,live 64", asph.calls.join());
    // preload(): baked and bound before driving; the first driving frame bakes nothing again
    const asphP = asphaltSpy();
    const sP = new StubDrive();
    sP.coordinator.trackFlux = { webgpu: true, texture: {} };
    const vP = (await mk(sP, { vehicle: "amg-gt3", chassis }, { ground, walls: null }, [], { renderer: () => R, webgpuKit: () => ({ ...kit, v4Asphalt: asphP }), trackLine: () => ({ samples: [], totalLengthM: 1000 }) }))!;
    vP.preload();
    const preBaked = asphP.calls.join();
    vP.frame({}, 1 / 60, 0);
    vP.frame({}, 1 / 60, 17);
    await settle();
    check("6e. preload: baked and bound (flux weight 0) before the first frame, not baked again by driving", preBaked === "bake 0,bind true,live 0" && asphP.calls.filter((c) => c.startsWith("bake")).length === 1, `${preBaked} | ${asphP.calls.join()}`);
    await vP.dispose();

    // A change of car: the old car not drawn from that frame, nor until the new one's first pose
    const pp = { x: 0, y: 0, z: 0, set(a: number, b: number, c: number) { this.x = a; this.y = b; this.z = c; } };
    const qq = { x: 0, y: 0, z: 0, w: 1, set() {} };
    sK.publishPose();
    vK.frame({}, 1 / 60, 90);
    const drawnBefore = vK.drawnPose(pp, qq);
    const carK = { vehicle: "amg-gt3" as VehicleModelId, chassis };
    const sC = new StubDrive();
    const vC = (await mk(sC, carK, { ground, walls: null }))!;
    vC.frame({}, 1 / 60, 0);
    await settle();
    sC.publishPose();
    vC.frame({}, 1 / 60, 5);
    const before = vC.drawnPose(pp, qq);
    carK.vehicle = "lc26";
    vC.frame({}, 1 / 60, 17);
    const during = vC.drawnPose(pp, qq);
    await settle();
    const afterSpawn = vC.drawnPose(pp, qq);
    sC.publishPose();
    const publishedUnread = vC.drawnPose(pp, qq);
    vC.frame({}, 1 / 60, 34);
    const afterPose = vC.drawnPose(pp, qq);
    check("6e. a new car: drawn, hidden from the change, after its spawn, and with its first pose published but unread; drawn once read", drawnBefore && before && !during && !afterSpawn && !publishedUnread && afterPose && sC.calls.slice(-2).join() === "setup:0:lc26,spawn:0:0", `${before} ${during} ${afterSpawn} ${afterPose}`);

    // The worker dies: the HUD goes back to the TS sim
    check("6e. the HUD handed over once (at start)", hudsK.length === 1 && hudsK[0] === sK.sabHud);
    sK.failed = "worker died";
    vK.frame({}, 1 / 60, 102);
    vK.frame({}, 1 / 60, 119);
    check("6e. the sim failed: the HUD handed back once", hudsK.length === 2 && hudsK[1] === null);
    await vK.dispose();
    check("6e. dispose: the road lets go, the coordinates freed, nothing more told the HUD", asph.calls[asph.calls.length - 1] === "bind null" && asph.coordsFreed === 1 && hudsK.length === 2);
    await vNo.dispose();

    // 6f. The track evolution: after the track, over the circuit's lap, once; a backend that refuses it keeps driving
    const evo = async (extra: Partial<PlayOpts>, cols: { ground: TrackColliderBuffers | null; walls: TrackWallBuffers | null } = { ground, walls: null }, failOn: string | null = null) => {
      const st = new StubDrive();
      st.failOn = failOn;
      const warned: unknown[] = [];
      const v = (await mk(st, { vehicle: "amg-gt3", chassis }, cols, [], { ...extra, log: { info: () => undefined, warn: (...a: unknown[]) => void warned.push(a) } }))!;
      v.frame({}, 1 / 60, 0);
      await settle();
      return { st, v, warned };
    };
    const e1 = await evo({ trackLine: () => ({ samples: [], totalLengthM: 2500 }), baseTrackTempC: () => 37 });
    check("6f. after the track, before the car: the circuit's lap, the page's road temperature", e1.st.calls.slice(1).join() === "track:t:g:-,evolution:2500:37,setup:0:amg-gt3,spawn:0:1" && e1.v.stats.evolutions === 1 && e1.v.ready, e1.st.calls.join());
    check("6f. the HUD's map gets the circuit's lap (its lap fraction from the frame's track_s_m)", e1.st.lapLengths.length > 0 && e1.st.lapLengths.every((m) => m === 2500), e1.st.lapLengths.join());
    e1.v.respawn();
    e1.v.frame({}, 1 / 60, 17);
    await settle();
    check("6f. a respawn does not start it again", e1.st.calls.filter((c) => c.startsWith("evolution")).length === 1 && e1.st.calls.slice(-2).join() === "setup:0:amg-gt3,spawn:0:1");
    const e2 = await evo({ trackLine: () => ({ samples: [], totalLengthM: 1800 }), baseTrackTempC: () => Number.NaN });
    check("6f. no usable road temperature: the sim's default 30 °C", e2.st.calls.includes("evolution:1800:30"), e2.st.calls.join());
    const e3 = await evo({});
    const e4 = await evo({ trackLine: () => ({ samples: [], totalLengthM: 0 }) });
    const e5 = await evo({ trackLine: () => ({ samples: [], totalLengthM: 3000 }) }, { ground: null, walls: null });
    check("6f. no circuit line, a lap of 0, or flat ground: not started", [e3, e4, e5].every((e) => !e.st.calls.some((c) => c.startsWith("evolution")) && e.v.stats.evolutions === 0));
    const e6 = await evo({ trackLine: () => ({ samples: [], totalLengthM: 3000 }) }, { ground, walls: null }, "evolution");
    check("6f. a backend that refuses it: one warning, the car still set up and driven", e6.v.ready && e6.v.failed === null && e6.v.stats.evolutions === 0 && e6.v.stats.errors === 0 && e6.warned.length === 1 && e6.st.calls.slice(-2).join() === "setup:0:amg-gt3,spawn:0:1", `${e6.st.calls.join()} ${e6.warned.length}`);
    const sH = new StubDrive();
    sH.initTrackEvolution = async (len: number, base: number) => {
      sH.calls.push(`evolution:${len}:${base}`);
      await new Promise<void>(() => undefined);
    };
    const vH = (await mk(sH, { vehicle: "amg-gt3", chassis }, { ground, walls: null }, [], { trackLine: () => ({ samples: [], totalLengthM: 3000 }) }))!;
    vH.frame({}, 1 / 60, 0);
    await settle();
    check("6f. a backend that never answers it: the car is still set up and spawned", vH.ready && sH.calls.slice(1).join() === "track:t:g:-,evolution:3000:30,setup:0:amg-gt3,spawn:0:1" && vH.stats.evolutions === 0, sH.calls.join());
    for (const e of [e1, e2, e3, e4, e5, e6]) await e.v.dispose();
    await vH.dispose();
    await vC.dispose();
  });

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 drive controller checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
