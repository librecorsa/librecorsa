/**
 * The unified sim transport (v4-transport.ts) and the native FFB hand-off to WebHID (webhid-ffb.ts), headless:
 *
 *   npx tsx src/lib/sim/transport/v4-transport-test.ts
 *
 *  1. On lc-desktop's address the sidecar is chosen; its POSES / HUD / FLUX / FFB frames reach SabHudRuntime and
 *     V4RenderBridge; control calls go out as text requests
 *  2. An ffbStatus with ERROR_BUSY (0x800700AA) or suppressWebHid, through linkNativeFfbSuppression: WebHidFfb lets go
 *     of its wheel and asks for, lists and opens nothing; it takes the wheel back when the native side lets go
 *  3. A dead or silent sidecar: the WASM sim starts instead (the real worker core over a MessageChannel), threaded
 *     over a SharedArrayBuffer or single-threaded in copy mode, with the reason
 *  4. A sidecar of another ABI asked for by name rejects with SidecarAbiMismatchError; chosen by address, falls back
 *  5. sendInput allocates nothing on the sidecar and the shared WASM backend (measured first, in steady state);
 *     v4-transport.ts has no DOM or three.js
 *  6. vehicle-codes.ts: 0 = lc26 and 1 = amg-gt3 as builtin.rs has them, every VehicleModelId a unique code, only 0
 *     and 1 built in; carConfigToJson writes the two presets byte for byte as crates/lc-sim/data/*.json holds them
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import v8 from "node:v8";
import vm from "node:vm";
import { MessageChannel } from "node:worker_threads";
import { VEHICLE_MODEL_IDS, type CarTelemetry } from "@/types/f1";
import { AMG_GT3_CONFIG } from "../gt3/AmgGt3Config";
import { LC26_TUNED_CONFIG } from "../f12026-car/Lc26Tune";
import { SabHudRuntime } from "@/components/hud/sab-hud-source";
import { V4RenderBridge } from "../../render/v4-sab-bridge";
import {
  ordinalUsage,
  linkNativeFfbSuppression,
  WebHidFfb,
  type FfbDeps,
  type HidApiLike,
  type HidCollectionLike,
  type HidDeviceLike,
  type HidReportItemLike,
} from "../../input/webhid-ffb";
import {
  ABI_MAGIC,
  ABI_VERSION,
  BACKEND_MODE,
  CarPoseFrame,
  EXPECTED_ABI_SHA256,
  FFB_RING_LEN,
  HudFrame,
  InputCommand,
  MAX_GRID_CARS,
  POSE_FLAG,
  SAB_CMD_OFFSET,
  SAB_FLUX_OFFSET,
  SAB_HUD_OFFSET,
  SAB_POSES_OFFSET,
  SAB_TOTAL_BYTES,
  SimSharedBufferView,
  TrackSectorFluxBuffer,
  WS_FRAME_HEADER_BYTES,
  WS_FRAME_KIND,
  encodeWsFrame,
  type InputCommandView,
  type WsFrameKind,
} from "./abi";
import { SidecarAbiMismatchError, type WebSocketLike } from "./sidecar-transport";
import { SIDECAR_MAX_MESSAGE_BYTES, bytesToBase64, createV4SimTransport, sidecarTrackBody, type V4SimTransport, type V4TransportOptions } from "./v4-transport";
import { decodeTrackCollider, decodeTrackWalls, encodeTrackCollider, encodeTrackWalls } from "./track-codec";
import type { TrackColliderBuffers, TrackWallBuffers } from "../f12026-car/TrackColliderQuery";
import { detectWasmCapabilities, type SimWasmModule, type WasmCapabilities, type WasmSimWorldLike } from "./wasm-loader";
import { createWasmWorkerCore, type WorkerPortLike } from "./wasm-sim-worker";
import type { WorkerLike } from "./wasm-worker-transport";
import { VEHICLE_CODE_AMG_GT3, VEHICLE_CODE_LC26, VEHICLE_CODES, carConfigToJson, isBuiltinVehicleCode, vehicleCodeOf, vehicleModelOfCode } from "./vehicle-codes";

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
const THROTTLE_AT = IF.throttle.offset;
const DT_AT = IF.frame_dt_s.offset;
const HF = HudFrame.f;
const PF = CarPoseFrame.f;
const FF = TrackSectorFluxBuffer.f;
const DESKTOP = "http://127.0.0.1:47826/play";
const MT_CAPS = detectWasmCapabilities({ crossOriginIsolated: true, SharedArrayBuffer, Atomics, validate: () => true, hardwareConcurrency: 8 });
const ST_CAPS: WasmCapabilities = detectWasmCapabilities({ crossOriginIsolated: false, SharedArrayBuffer, Atomics, validate: () => true, hardwareConcurrency: 8 });
const baseTelemetry = (): CarTelemetry => ({ speedKmh: 0, rpm: 0, gear: 0, throttle: 0, brake: 0, clutch: 1, steering: 0 }) as unknown as CarTelemetry;

// ---- track collider buffers for the sidecar's loadTrack (a valid one-cell grid of `tris` triangles)

function testGround(tris: number): TrackColliderBuffers {
  let k = 7;
  const f = () => ((k = (k * 1103515245 + 12345) >>> 0) / 4294967296 - 0.5) * 300;
  return {
    tris: Float32Array.from({ length: tris * 9 }, f),
    triLayer: new Uint8Array(tris),
    triUVAt: new Int32Array(tris).fill(-1),
    triUV: new Float32Array(0),
    triNormal: Float32Array.from({ length: tris * 3 }, f),
    triVertNormal: Float32Array.from({ length: tris * 9 }, f),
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
    minX: -150,
    minZ: -150,
    nx: 1,
    nz: 1,
    cellStart: Uint32Array.of(0, tris),
    cellTris: Uint32Array.from({ length: tris }, (_, i) => i),
    cellSplit: Int32Array.of(-1),
    cellSplitK: new Uint8Array(1),
    fitted: true,
  };
}

function testWalls(segs: number): TrackWallBuffers {
  return {
    segments: Float32Array.from({ length: segs * 6 }, (_, i) => (i % 97) - 48.5),
    minX: -50,
    minZ: -50,
    nx: 1,
    nz: 1,
    cellStart: Uint32Array.of(0, segs),
    cellSegs: Uint32Array.from({ length: segs }, (_, i) => i),
  };
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

// ---- a fake lc-desktop sidecar behind a WebSocket

type SidecarMode = "ok" | "mismatch" | "dead" | "silent";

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
      if (mode === "silent" || this.readyState === 3) return;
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
      const sha = FakeSocket.mode === "mismatch" ? "f".repeat(64) : EXPECTED_ABI_SHA256;
      this.reply({ type: "hello", abiSha256: sha, abiVersion: ABI_VERSION, sidecar: "lc-desktop test" });
      return;
    }
    const extra: Record<string, unknown> = {};
    if (msg.type === "step") extra.tickSeq = this.stepTick += msg.steps as number;
    if (msg.type === "stateHash") extra.hex = "a".repeat(64);
    if (msg.type === "fieldCall") {
      if (msg.name === "ai_plan_limits") {
        extra.applied = true;
        extra.result = { __typed: "f32", data: [0.97, 1, 50, 2.5, 3.0, 1.2] };
      } else if (msg.name === "tyre_radii_m") {
        extra.applied = true;
        extra.result = { __typed: "f64", data: [0.33, 0.34] };
      } else if (msg.name === "load_ai_line") {
        extra.applied = true;
        extra.result = null;
      } else if (msg.name === "snapshot_capacity") {
        extra.applied = true;
        extra.result = 140;
      } else {
        extra.applied = false;
        extra.result = null;
      }
    }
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

// The sim's side of the frames: a buffer written as the native sim writes its slot 0, framed with abi.ts
const sim = SimSharedBufferView.create(false);
function simTick(i: number): void {
  const dv = sim.view;
  dv.setUint32(SAB_HUD_OFFSET + HF.abi_magic.offset, ABI_MAGIC, true);
  dv.setUint32(SAB_HUD_OFFSET + HF.abi_version.offset, ABI_VERSION, true);
  dv.setUint32(SAB_HUD_OFFSET + HF.tick_seq.offset, i, true);
  dv.setFloat32(SAB_HUD_OFFSET + HF.throttle.offset, (i % 10) / 10, true);
  dv.setFloat32(SAB_HUD_OFFSET + HF.speed_kmh.offset, 100 + i, true);
  dv.setUint32(SAB_POSES_OFFSET + PF.flags.offset, POSE_FLAG.VALID | POSE_FLAG.PLAYER, true);
  dv.setFloat64(SAB_POSES_OFFSET + PF.pos.offset, i * 0.5, true);
  dv.setUint32(SAB_FLUX_OFFSET + FF.seq.offset, i, true);
  dv.setUint32(SAB_FLUX_OFFSET + FF.sector_count.offset, 64, true);
}
function frame(kind: WsFrameKind, seq: number, at: number, len: number): ArrayBuffer {
  const out = new ArrayBuffer(WS_FRAME_HEADER_BYTES + len);
  encodeWsFrame(out, 0, kind, seq, sim.buffer, at, len);
  return out;
}
function ffbFrame(seq: number, samples: number[]): ArrayBuffer {
  const src = new ArrayBuffer(samples.length * 4);
  new Float32Array(src).set(samples);
  const out = new ArrayBuffer(WS_FRAME_HEADER_BYTES + src.byteLength);
  encodeWsFrame(out, 0, WS_FRAME_KIND.FFB, seq, src, 0, src.byteLength);
  return out;
}

// ---- the WASM side: a fake build on the real worker core

class FakeWorld implements WasmSimWorldLike {
  static last: FakeWorld | null = null;
  tick = 0;
  freed = false;
  spawned = 0;
  constructor() {
    FakeWorld.last = this;
  }
  load_track_lctg(): void {}
  load_walls_lctw(): void {}
  load_setup_lcs4(): void {}
  readonly configs = new Map<number, string>();
  register_car_config_json(code: number, json: string): void {
    this.configs.set(code, json);
  }
  spawn_car(): void {
    this.spawned++;
  }
  set_water_mm(): void {}
  step_500hz(img: Uint8Array, steps: number): number {
    const dv = new DataView(img.buffer, img.byteOffset, img.byteLength);
    this.tick += steps;
    const throttle = dv.getFloat32(SAB_CMD_OFFSET + IF.throttle.offset, true);
    img.fill(0, SAB_POSES_OFFSET, SAB_POSES_OFFSET + CarPoseFrame.size * MAX_GRID_CARS);
    dv.setUint32(SAB_POSES_OFFSET + PF.flags.offset, POSE_FLAG.VALID, true);
    dv.setUint32(SAB_HUD_OFFSET + HF.tick_seq.offset, this.tick, true);
    dv.setFloat32(SAB_HUD_OFFSET + HF.throttle.offset, throttle, true);
    dv.setUint32(SAB_FLUX_OFFSET + FF.seq.offset, this.tick, true);
    dv.setUint32(SAB_FLUX_OFFSET + FF.sector_count.offset, 64, true);
    return this.tick;
  }
  state_sha256_hex(): string {
    return createHash("sha256").update(`${this.tick}`).digest("hex");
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

/** A worker factory: the real worker core on the other end of a MessageChannel */
function workerFactory(caps: WasmCapabilities): { create: () => WorkerLike; end(): void } {
  const ports: MessageChannel[] = [];
  return {
    create() {
      const ch = new MessageChannel();
      ports.push(ch);
      createWasmWorkerCore(ch.port2 as unknown as WorkerPortLike, { loadOptions: { importModule: async () => fakeModule, capabilities: caps, threads: 2 } });
      const worker: WorkerLike = {
        postMessage: (m, t) => ch.port1.postMessage(m, t as never),
        onmessage: null,
        onerror: null,
        terminate: () => ch.port1.close(),
      };
      ch.port1.onmessage = (ev) => worker.onmessage?.({ data: ev.data });
      return worker;
    },
    end() {
      for (const ch of ports) {
        ch.port1.close();
        ch.port2.close();
      }
    },
  };
}

function options(caps: WasmCapabilities, w: { create: () => WorkerLike }, extra: Partial<V4TransportOptions> = {}): V4TransportOptions {
  return {
    env: { location: DESKTOP, capabilities: caps },
    sidecar: { WebSocket: FakeSocket, reconnect: { maxAttempts: 0 } },
    sidecarConnectTimeoutMs: 200,
    wasm: { createWorker: w.create, autoStep: false },
    ...extra,
  };
}

/** N lockstep ticks through the facade, read by both readers */
async function drive(v: V4SimTransport, n: number): Promise<{ hud: SabHudRuntime; bridge: V4RenderBridge; echoed: number }> {
  const hud = new SabHudRuntime(v.view, baseTelemetry(), { scheduler: null });
  const bridge = new V4RenderBridge(v.view);
  let echoed = 0;
  for (let i = 0; i < n; i++) {
    v.sendInput((c) => {
      c.set(IF.throttle, (i % 4) / 4);
      c.set(IF.frame_dt_s, 0.002);
    });
    await v.step(1);
    hud.poll();
    bridge.pollPoses();
    bridge.pollFlux();
    if (hud.getSnapshot().throttle === (i % 4) / 4) echoed++;
  }
  return { hud, bridge, echoed };
}

// ---- a WebHID wheel: a HID PID base with fixed effect blocks (no Create New Effect)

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

function fakeHid(wheel: FakeWheel) {
  type L = (e: { device: HidDeviceLike }) => void;
  const listeners: Record<"connect" | "disconnect", L[]> = { connect: [], disconnect: [] };
  const calls = { requestDevice: 0, getDevices: 0 };
  const api: HidApiLike = {
    requestDevice: async () => {
      calls.requestDevice++;
      return [wheel];
    },
    getDevices: async () => {
      calls.getDevices++;
      return [wheel];
    },
    addEventListener: (t, l) => void listeners[t].push(l),
    removeEventListener: (t, l) => {
      const i = listeners[t].indexOf(l);
      if (i >= 0) listeners[t].splice(i, 1);
    },
  };
  return { api, listeners, calls };
}

const instantDeps: FfbDeps = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, Math.min(ms, 5)),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  sleep: async () => undefined,
};

async function main(): Promise<void> {
  // First, before the other sections leave the JIT polymorphic feedback: what is measured is the steady state
  await run("5. sendInput allocates nothing (sidecar, shared WASM)", async () => {
    v8.setFlagsFromString("--expose-gc");
    const gc = vm.runInNewContext("gc") as () => void;
    const measure = (v: V4SimTransport): number => {
      let k = 0;
      // A hot writer writes through the view's DataView: a double passed to the generic StructView.set is boxed
      const write = (c: InputCommandView) => {
        c.view.setFloat32(c.base + THROTTLE_AT, (k & 7) / 8, true);
        c.view.setFloat64(c.base + DT_AT, 0.002, true);
      };
      const N = 20000;
      const batch = (send: boolean): number => {
        gc();
        const h0 = process.memoryUsage().heapUsed;
        for (let i = 0; i < N; i++) {
          k = i;
          if (send) v.sendInput(write);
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
      return (best - base) / N;
    };
    FakeSocket.mode = "ok";
    FakeSocket.record = false;
    const w = workerFactory(MT_CAPS);
    try {
      const sc = await createV4SimTransport(options(MT_CAPS, w));
      const perSidecar = measure(sc);
      check("sidecar: < 1 B per sendInput", sc.backend === "native-sidecar" && perSidecar < 1, `${perSidecar.toFixed(3)} B/call`);
      sc.dispose();
      const wasm = await createV4SimTransport(options(MT_CAPS, w, { env: { location: "https://librecorsa.org/play", capabilities: MT_CAPS } }));
      const perWasm = measure(wasm);
      check("wasm-mt: < 1 B per sendInput", wasm.backend === "wasm-mt" && perWasm < 1, `${perWasm.toFixed(3)} B/call`);
      await wasm.dispose();
    } finally {
      FakeSocket.record = true;
      w.end();
    }
  });

  await run("1. lc-desktop's address: the sidecar, its frames into SabHudRuntime and V4RenderBridge", async () => {
    FakeSocket.mode = "ok";
    const w = workerFactory(MT_CAPS);
    const socketsBefore = FakeSocket.all.length;
    const v = await createV4SimTransport(options(MT_CAPS, w));
    try {
      check("backend native-sidecar", v.backend === "native-sidecar" && v.backendMode === BACKEND_MODE.NATIVE_SIDECAR && v.fallbackReason === undefined && v.failed === null);
      check("one socket, to the pinned address", FakeSocket.all.length === socketsBefore + 1 && lastSocket().url === "ws://127.0.0.1:47826/sim");
      const hud = new SabHudRuntime(v.view, baseTelemetry(), { scheduler: null });
      const bridge = new V4RenderBridge(v.view);
      const out = new Float32Array(FFB_RING_LEN);
      let ffbOk = 0;
      for (let i = 1; i <= 120; i++) {
        simTick(i);
        const s = lastSocket();
        s.reply(frame(WS_FRAME_KIND.POSES, i, SAB_POSES_OFFSET, CarPoseFrame.size));
        s.reply(frame(WS_FRAME_KIND.HUD, i, SAB_HUD_OFFSET, HudFrame.size));
        s.reply(frame(WS_FRAME_KIND.FLUX, i, SAB_FLUX_OFFSET, TrackSectorFluxBuffer.size));
        s.reply(ffbFrame(i, [i / 1000, -i / 1000]));
        hud.poll();
        bridge.pollPoses();
        bridge.pollFlux();
        const n = v.view.ffbDrain(out);
        if (n === 2 && out[0] === Math.fround(i / 1000) && out[1] === Math.fround(-i / 1000)) ffbOk++;
      }
      check("HUD: 120 frames, the sidecar's backend", hud.stats.updates === 120 && hud.stats.torn === 0 && hud.raw.tickSeq === 120 && hud.raw.backendMode === BACKEND_MODE.NATIVE_SIDECAR && hud.getSnapshot().speedKmh === 220, JSON.stringify(hud.stats));
      check("render bridge: 120 poses and flux", bridge.stats.poseUpdates === 120 && bridge.stats.fluxUpdates === 120 && bridge.poses[0].valid && bridge.poses[0].pos[0] === 60 && !bridge.poses[1].valid && bridge.fluxMeta.sectorCount === 64);
      check("FFB samples into the ring", ffbOk === 120, `${ffbOk}`);

      const sent0 = lastSocket().binaries;
      check("sendInput goes out", v.sendInput((c) => c.set(IF.throttle, 1)) && lastSocket().binaries === sent0 + 1);
      await v.loadTrack({ trackId: "valencia" });
      await v.applySetup(0, { springFrontPct: 6, diffRampPowerDeg: 7 });
      await v.registerCarConfigJson(3, '{"chassis":{}}');
      await v.spawnCar(0, 3, { x: 1, y: 2, z: 3, yawRad: 0.5, speedMs: 0 });
      const aidsTaken = await v.setDriverAids(0, '{"version":1}');
      await v.setWaterMm(0.4);
      await v.initTrackEvolution(4005, 31);
      const tickSeq = await v.step(5);
      const hex = await v.stateHash();
      const texts = lastSocket().texts;
      const of = (t: string) => texts.find((m) => m.type === t);
      const setupBytes = Buffer.from(String(of("applySetup")?.lcs4), "base64");
      check("control requests", of("loadTrack")?.trackId === "valencia" && setupBytes.length === 260 && setupBytes.readUInt32LE(0) === 0x3453434c && of("spawnCar")?.vehicleCode === 3 && of("setWaterMm")?.waterMm === 0.4 && tickSeq === 5 && hex === "a".repeat(64));
      check("initTrackEvolution goes out as a text request", of("initTrackEvolution")?.trackLengthM === 4005 && of("initTrackEvolution")?.baseTrackTempC === 31);
      const reg = of("registerCarConfig");
      check("registerCarConfig goes out as a text request before the spawn", reg?.vehicleCode === 3 && reg?.json === '{"chassis":{}}' && texts.findIndex((m) => m.type === "registerCarConfig") < texts.findIndex((m) => m.type === "spawnCar"));
      const aids = of("set_driver_aids");
      check("set_driver_aids goes out as a text request {car_idx, json}, taken on its ack", aids?.car_idx === 0 && aids?.json === '{"version":1}' && aidsTaken === true, JSON.stringify(aids));
      const fuelUse = await v.sessionInput({ type: "setFuelUse", carIdx: 0, on: true });
      const raceFuel = await v.sessionInput({ type: "setRaceFuel", carIdx: 0, needKg: 40, ownOffset: true });
      const realism = await v.sessionInput({ type: "setSimRealism", json: '"standard"' });
      const feed = new Float32Array(304);
      feed[0] = 1;
      feed[1] = 12.5;
      feed[303] = -3.25;
      const remoteCars = await v.sessionInput({ type: "setRemoteCars", feed });
      const remoteSent = of("setRemoteCars");
      check(
        "session inputs including setRaceFuel, setSimRealism, and setRemoteCars (as a JSON array) go out by name",
        fuelUse &&
          of("setFuelUse")?.on === true &&
          raceFuel &&
          of("setRaceFuel")?.needKg === 40 &&
          of("setRaceFuel")?.ownOffset === true &&
          realism &&
          of("setSimRealism")?.json === '"standard"' &&
          remoteCars &&
          Array.isArray(remoteSent?.feed) &&
          (remoteSent.feed as number[]).length === 304 &&
          (remoteSent.feed as number[])[0] === 1 &&
          (remoteSent.feed as number[])[1] === 12.5 &&
          (remoteSent.feed as number[])[303] === -3.25,
        JSON.stringify({ raceFuel, realism, remoteCars, isArray: Array.isArray(remoteSent?.feed) })
      );
      const lineRes = await v.fieldCall!("load_ai_line", [1, new Float64Array([0, 0.5, 5, -0.25])]);
      const limRes = await v.fieldCall!("ai_plan_limits", [2]);
      const radRes = await v.fieldCall!("tyre_radii_m", [2]);
      const capRes = await v.fieldCall!("snapshot_capacity", []);
      const missRes = await v.fieldCall!("unknown_call", ["x"]);
      const lineSent = texts.find((m) => m.type === "fieldCall" && m.name === "load_ai_line");
      check(
        "SidecarV4.fieldCall encodes Float64Array args, decodes f32/f64/scalar results, and reports applied: false",
        lineRes.applied === true &&
          lineRes.result === null &&
          Array.isArray(lineSent?.args) &&
          (lineSent.args as unknown[])[0] === 1 &&
          JSON.stringify((lineSent.args as unknown[])[1]) === JSON.stringify({ __typed: "f64", data: [0, 0.5, 5, -0.25] }) &&
          limRes.applied === true &&
          limRes.result instanceof Float32Array &&
          limRes.result.length === 6 &&
          Math.abs(limRes.result[0] - 0.97) < 1e-6 &&
          radRes.applied === true &&
          radRes.result instanceof Float64Array &&
          radRes.result[0] === 0.33 &&
          radRes.result[1] === 0.34 &&
          capRes.applied === true &&
          capRes.result === 140 &&
          missRes.applied === false &&
          missRes.result === null,
        JSON.stringify({ lineSent, limRes, radRes, capRes, missRes })
      );
      const later = [
        await v.sessionInput({ type: "setSky", solarWm2: 500, cloud: 0.2, humidity: 0.5, airC: 25 }),
        await v.sessionInput({ type: "setTrackSurface", json: '{"preset":"natural","timeScale":1}' }),
        await v.sessionInput({ type: "holdFullGrip", on: true }),
        await v.sessionInput({ type: "resetTrackEvolution" }),
        await v.sessionInput({ type: "servicePit", carIdx: 0, json: '{"newSet":true,"compound":"soft","repair":false}' }),
      ];
      const laterTypes = ["setSky", "setTrackSurface", "holdFullGrip", "resetTrackEvolution", "servicePit"];
      check(
        "the sky, the road's surface and pit service go out by name with the fields sidecar.rs reads",
        later.every((a) => a === true) &&
          laterTypes.every((t) => texts.some((m) => m.type === t)) &&
          of("setSky")?.solarWm2 === 500 &&
          of("setTrackSurface")?.json === '{"preset":"natural","timeScale":1}' &&
          of("holdFullGrip")?.on === true &&
          of("servicePit")?.carIdx === 0 &&
          of("servicePit")?.json === '{"newSet":true,"compound":"soft","repair":false}',
        JSON.stringify(later)
      );
      check("a track without an id refused", await v.loadTrack({}).then(() => false, () => true));
      check("the id-only load sends no buffers", of("loadTrack")?.lctg === undefined && of("loadTrack")?.lctw === undefined);

      // A ground over 100 KB and walls: both go up as base64, byte for byte what lc-desktop's track_bytes() decodes
      const ground = testGround(1500);
      const walls = testWalls(300);
      const gBytes = encodeTrackCollider(ground);
      const wBytes = encodeTrackWalls(walls);
      const loadsBefore = texts.filter((m) => m.type === "loadTrack").length;
      await v.loadTrack({ trackId: "valencia", ground, walls });
      await v.loadTrack({ ground, walls: null });
      const loads = texts.filter((m) => m.type === "loadTrack").slice(loadsBefore);
      const [withWalls, groundOnly] = loads;
      check("ground + walls: one loadTrack each", loads.length === 2 && gBytes.byteLength > 100_000, `${loads.length} loads, LCTG ${gBytes.byteLength} B`);
      check("ground + walls: lctg and lctw are standard base64 of the encoded buffers", withWalls?.lctg === Buffer.from(gBytes).toString("base64") && withWalls?.lctw === Buffer.from(wBytes).toString("base64") && withWalls?.trackId === "valencia");
      const gBack = decodeTrackCollider(new Uint8Array(Buffer.from(String(withWalls?.lctg), "base64")));
      const wBack = decodeTrackWalls(new Uint8Array(Buffer.from(String(withWalls?.lctw), "base64")));
      check("ground + walls: they decode to the same buffers", sameBytes(new Uint8Array(gBack.tris.buffer, gBack.tris.byteOffset, gBack.tris.byteLength), new Uint8Array(ground.tris.buffer)) && sameBytes(encodeTrackCollider(gBack), gBytes) && sameBytes(encodeTrackWalls(wBack), wBytes) && gBack.cellTris.length === 1500 && wBack.cellSegs.length === 300);
      check("ground without walls or an id: lctg only", groundOnly?.lctg === Buffer.from(gBytes).toString("base64") && !("lctw" in (groundOnly ?? {})) && !("trackId" in (groundOnly ?? {})));
    } finally {
      await v.dispose();
      w.end();
    }
  });

  await run("2. ERROR_BUSY / suppressWebHid from the sidecar: WebHidFfb lets go, then takes the wheel back", async () => {
    FakeSocket.mode = "ok";
    const w = workerFactory(MT_CAPS);
    const v = await createV4SimTransport(options(MT_CAPS, w));
    const wheel = new FakeWheel();
    const { api, listeners, calls } = fakeHid(wheel);
    const hid = new WebHidFfb(api, instantDeps);
    try {
      await hid.reconnect();
      check("WebHID running first", hid.status.state === "ready" && wheel.opened && wheel.opens === 1 && listeners.connect.length === 1, JSON.stringify(hid.status));
      const unlink = linkNativeFfbSuppression(v, hid);
      check("not suppressed while the sidecar says nothing", !hid.isNativeFfbSuppressed() && wheel.opened);

      lastSocket().reply({ type: "ffbStatus", nativeFfbActive: false, suppressWebHid: false, errorCode: "0x800700AA" });
      await settle();
      check("0x800700AA: suppressed", hid.isNativeFfbSuppressed() && v.isWebHidSuppressed());
      check("session released, wheel closed", !wheel.opened);
      check("plain idle status", hid.status.state === "idle" && hid.status.device === null && hid.status.message === null, JSON.stringify(hid.status));
      check("hotplug disarmed", listeners.connect.length === 0);
      const before = { ...calls, opens: wheel.opens };
      const c = await hid.connect();
      const r = await hid.reconnect();
      await hid.resume();
      await settle();
      check("connect / reconnect / resume do nothing", c === null && r === null && calls.requestDevice === before.requestDevice && calls.getDevices === before.getDevices && wheel.opens === before.opens && !wheel.opened);
      check("still idle, no error", hid.status.state === "idle" && hid.status.message === null);

      lastSocket().reply({ type: "ffbStatus", nativeFfbActive: false, suppressWebHid: false });
      await settle();
      check("cleared: WebHID takes the wheel back (no prompt)", !hid.isNativeFfbSuppressed() && wheel.opened && wheel.opens === 2 && hid.status.state === "ready" && calls.requestDevice === before.requestDevice, JSON.stringify(hid.status));
      check("hotplug armed again", listeners.connect.length === 1);

      lastSocket().reply({ type: "ffbStatus", nativeFfbActive: true, suppressWebHid: false, errorCode: "ERROR_BUSY" });
      await settle();
      check("ERROR_BUSY: suppressed", hid.isNativeFfbSuppressed() && !wheel.opened);
      lastSocket().reply({ type: "ffbStatus", nativeFfbActive: true, suppressWebHid: true });
      await settle();
      check("suppressWebHid: still suppressed", hid.isNativeFfbSuppressed() && !wheel.opened && wheel.opens === 2);

      unlink();
      lastSocket().reply({ type: "ffbStatus", nativeFfbActive: false, suppressWebHid: false });
      await settle();
      check("unlinked: no longer follows the sidecar", hid.isNativeFfbSuppressed());
      hid.setNativeFfbSuppressed(false);
      await settle();
      check("cleared by hand: the wheel back", wheel.opened && wheel.opens === 3);

      // A driver never armed stays unarmed when suppression clears
      const wheel2 = new FakeWheel();
      const h2 = fakeHid(wheel2);
      const idle = new WebHidFfb(h2.api, instantDeps);
      idle.setNativeFfbSuppressed(true);
      idle.setNativeFfbSuppressed(false);
      await settle();
      check("an unarmed driver opens nothing", wheel2.opens === 0 && h2.calls.getDevices === 0 && idle.status.state === "idle");
      await idle.dispose();
    } finally {
      await hid.dispose();
      await v.dispose();
      w.end();
    }
  });

  for (const [label, mode] of [["dead", "dead"], ["silent", "silent"]] as const) {
    await run(`3. a ${label} sidecar: the WASM sim (wasm-mt, SharedArrayBuffer)`, async () => {
      FakeSocket.mode = mode;
      const w = workerFactory(MT_CAPS);
      const v = await createV4SimTransport(options(MT_CAPS, w));
      try {
        check("wasm-mt with the reason", v.backend === "wasm-mt" && v.backendMode === BACKEND_MODE.WASM_MT && /native sidecar unavailable/.test(v.fallbackReason ?? ""), String(v.fallbackReason));
        check("shared buffer", v.view.buffer instanceof SharedArrayBuffer && !v.isWebHidSuppressed());
        check("the sidecar socket closed", lastSocket().readyState === 3);
        await v.spawnCar(0, 1, { x: 0, y: 0, z: 0, yawRad: 0, speedMs: 0 });
        await v.registerCarConfigJson(6, '{"chassis":{}}');
        check("registerCarConfigJson reaches the WASM world", FakeWorld.last!.configs.get(6) === '{"chassis":{}}');
        check("a build without set_driver_aids: setDriverAids is a no-op (false), transport not latched", (await v.setDriverAids(0, '{"version":1}')) === false && v.failed === null);
        const { hud, bridge, echoed } = await drive(v, 60);
        check("60 ticks read", echoed === 60 && hud.stats.updates === 60 && bridge.stats.poseUpdates === 60 && bridge.stats.fluxUpdates === 60 && hud.raw.backendMode === BACKEND_MODE.WASM_MT, JSON.stringify(hud.stats));
        check("stateHash", (await v.stateHash()) === FakeWorld.last!.state_sha256_hex());
        check("a track without buffers refused", await v.loadTrack({ trackId: "x" }).then(() => false, () => true));
        await v.dispose();
        check("dispose frees the world", FakeWorld.last!.freed);
      } finally {
        w.end();
      }
    });
  }

  await run("3. a dead sidecar, no threads: the WASM sim (wasm-st, copy mode)", async () => {
    FakeSocket.mode = "dead";
    const w = workerFactory(ST_CAPS);
    const v = await createV4SimTransport(options(ST_CAPS, w));
    try {
      check("wasm-st with both reasons", v.backend === "wasm-st" && v.backendMode === BACKEND_MODE.WASM_ST && /native sidecar unavailable/.test(v.fallbackReason ?? "") && /not cross-origin isolated/.test(v.fallbackReason ?? ""), String(v.fallbackReason));
      check("copy-mode buffer", !(v.view.buffer instanceof SharedArrayBuffer));
      const { hud, bridge, echoed } = await drive(v, 60);
      check("60 ticks read", echoed === 60 && hud.stats.updates === 60 && bridge.stats.poseUpdates === 60 && hud.raw.backendMode === BACKEND_MODE.WASM_ST);
      await v.dispose();
    } finally {
      w.end();
    }
  });

  await run("3. not on lc-desktop: WASM directly, no socket", async () => {
    const sockets = FakeSocket.all.length;
    const w = workerFactory(MT_CAPS);
    const v = await createV4SimTransport(options(MT_CAPS, w, { env: { location: "https://librecorsa.org/play", capabilities: MT_CAPS } }));
    check("wasm-mt, no reason, no socket", v.backend === "wasm-mt" && v.fallbackReason === undefined && FakeSocket.all.length === sockets);
    await v.dispose();
    w.end();
  });

  await run("4. a sidecar of another ABI", async () => {
    FakeSocket.mode = "mismatch";
    const w = workerFactory(MT_CAPS);
    try {
      let err: unknown = null;
      try {
        const v = await createV4SimTransport(options(MT_CAPS, w, { env: { location: "https://librecorsa.org/play", capabilities: MT_CAPS, override: "native-sidecar" } }));
        await v.dispose();
      } catch (e) {
        err = e;
      }
      check("asked for by name: SidecarAbiMismatchError", err instanceof SidecarAbiMismatchError, String(err));
      check("closed with 4400", lastSocket().readyState === 3);
      const v = await createV4SimTransport(options(MT_CAPS, w));
      check("chosen by address: WASM, the mismatch as the reason", v.backend === "wasm-mt" && /sidecar ABI fingerprint/.test(v.fallbackReason ?? ""), String(v.fallbackReason));
      await v.dispose();
      FakeSocket.mode = "dead";
      let dead: unknown = null;
      try {
        await createV4SimTransport(options(MT_CAPS, w, { noFallback: true }));
      } catch (e) {
        dead = e;
      }
      check("noFallback: a dead sidecar rejects", dead instanceof Error && !(dead instanceof SidecarAbiMismatchError));
    } finally {
      w.end();
    }
  });

  await run("1b. sidecar loadTrack body: chunked base64, the message limit, the id fallback", async () => {
    let k = 1;
    const rand = (n: number) => Uint8Array.from({ length: n }, () => (k = (k * 1103515245 + 12345) >>> 0) >>> 24);
    const sizes = [0, 1, 2, 3, 8191, 8192, 8193, 3 * 8192 + 1, 300_001];
    const bad = sizes.filter((n) => {
      const b = rand(n);
      return bytesToBase64(b) !== Buffer.from(b).toString("base64");
    });
    check("bytesToBase64 is standard base64 across the 8 KiB chunk edges (0 B to 300 KB)", bad.length === 0, bad.join(","));
    const big = rand(4 << 20);
    const t0 = performance.now();
    const b64 = bytesToBase64(big);
    const ms = performance.now() - t0;
    check("bytesToBase64: 4 MiB without overflowing the stack, padding only at the end", b64 === Buffer.from(big).toString("base64") && !b64.slice(0, -2).includes("=") && b64.endsWith("==") && b64.length === 4 * Math.ceil(big.length / 3), `${ms.toFixed(0)} ms`);

    const ground = testGround(1500);
    const walls = testWalls(300);
    const full = sidecarTrackBody({ trackId: "valencia", ground, walls });
    check("with a ground: trackId, lctg and lctw", Object.keys(full).sort().join() === "lctg,lctw,trackId");
    check("without a ground: the id only", JSON.stringify(sidecarTrackBody({ trackId: "valencia" })) === '{"trackId":"valencia"}' && JSON.stringify(sidecarTrackBody({ trackId: "valencia", walls })) === '{"trackId":"valencia"}');
    const refused = (t: Parameters<typeof sidecarTrackBody>[0], max?: number) => {
      try {
        sidecarTrackBody(t, max);
        return false;
      } catch {
        return true;
      }
    };
    check("an empty load refused", refused({}) && refused({ walls }) && refused({ trackId: "" }));
    // lc-desktop's /sim takes 32 MiB (Istanbul Park's LCTG is 8.56 MB); a bigger load goes by id rather than close the socket
    check("the limit is lc-desktop's SIM_MAX_MESSAGE_BYTES, 32 MiB", SIDECAR_MAX_MESSAGE_BYTES === 32 << 20);
    check("over the sidecar's message limit: the id only", JSON.stringify(sidecarTrackBody({ trackId: "valencia", ground, walls }, 64 * 1024)) === '{"trackId":"valencia"}');
    check("over the limit with no id: refused", refused({ ground, walls }, 64 * 1024));
    const broken = { ...ground, cellStart: Uint32Array.of(0) };
    const encodeError = (t: Parameters<typeof sidecarTrackBody>[0]) => {
      try {
        sidecarTrackBody(t);
        return "";
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    };
    const gErr = encodeError({ trackId: "valencia", ground: broken, walls });
    const wErr = encodeError({ trackId: "valencia", ground, walls: { ...walls, nx: 2 } });
    check("a ground that doesn't encode throws the encoder's error, even with an id", /cell starts/.test(gErr), gErr);
    check("walls that don't encode throw the encoder's error, even with an id", /cell starts for a 2x1 grid/.test(wErr), wErr);
    check("a corrupt ground with no id: refused", refused({ ground: broken, walls }));
    const atLimit = JSON.stringify({ type: "loadTrack", id: 1, ...full }).length;
    check("a body that is sent fits the limit it was checked against", atLimit <= SIDECAR_MAX_MESSAGE_BYTES, `${atLimit} B`);
  });

  await run("5. v4-transport.ts: no DOM, no three.js", async () => {
    const code = readFileSync(path.join(here, "v4-transport.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    check("no DOM", !/\b(window|document|localStorage|HTMLElement|navigator\.hid)\b/.test(code));
    check("no three.js or React", !/from\s+["'](three|react)/.test(code) && !/@\/components|\/render\//.test(code));
  });

  await run("6. vehicle codes and car config JSON (vehicle-codes.ts)", async () => {
    const builtin = readFileSync(path.join(here, "../../../../crates/lc-sim/src/config/builtin.rs"), "utf8");
    const rustCode = (name: string) => Number(new RegExp(`pub const ${name}: u32 = (\\d+);`).exec(builtin)?.[1]);
    check("0 = lc26, 1 = amg-gt3, as builtin.rs", VEHICLE_CODE_LC26 === rustCode("VEHICLE_CODE_LC26") && VEHICLE_CODE_AMG_GT3 === rustCode("VEHICLE_CODE_AMG_GT3") && vehicleCodeOf("lc26") === 0 && vehicleCodeOf("amg-gt3") === 1);
    check("builtin.rs names the same model ids", /vehicle_code: VEHICLE_CODE_LC26,\s*model_id: "lc26"/.test(builtin) && /vehicle_code: VEHICLE_CODE_AMG_GT3,\s*model_id: "amg-gt3"/.test(builtin));
    const codes = VEHICLE_MODEL_IDS.map((id) => VEHICLE_CODES[id]);
    check("every VehicleModelId has a code", VEHICLE_MODEL_IDS.length === 36 && Object.keys(VEHICLE_CODES).length === 36 && codes.every((c) => Number.isInteger(c) && c >= 0));
    check("codes unique and 0..35", new Set(codes).size === 36 && Math.min(...codes) === 0 && Math.max(...codes) === 35);
    check("code to model and back", VEHICLE_MODEL_IDS.every((id) => vehicleModelOfCode(vehicleCodeOf(id)) === id) && vehicleModelOfCode(36) === null && vehicleModelOfCode(-1) === null);
    check("only 0 and 1 are built in", codes.filter(isBuiltinVehicleCode).sort().join() === "0,1" && !isBuiltinVehicleCode(2) && !isBuiltinVehicleCode(-0.5));
    check("the table is frozen", Object.isFrozen(VEHICLE_CODES));
    for (const [cfg, file] of [[AMG_GT3_CONFIG, "amg_gt3.json"], [LC26_TUNED_CONFIG, "lc26_tuned.json"]] as const) {
      const want = readFileSync(path.join(here, "../../../../crates/lc-sim/data", file), "utf8");
      const got = carConfigToJson(cfg) + "\n";
      check(`carConfigToJson = crates/lc-sim/data/${file}, byte for byte`, got === want, `${got.length} vs ${want.length} bytes`);
    }
    check("-0 as -0.0, a lap-energy cap of Infinity as a string, undefined left out", carConfigToJson({ a: -0, ers: { deployPerLapJ: Infinity }, b: undefined, c: [1, 0.1] }) === '{\n  "a": -0.0,\n  "ers": {\n    "deployPerLapJ": "Infinity"\n  },\n  "c": [1, 0.1]\n}');
    const throws = (v: object) => {
      try {
        carConfigToJson(v);
        return false;
      } catch {
        return true;
      }
    };
    check("NaN, Infinity elsewhere, null and functions refused", throws({ a: NaN }) && throws({ a: Infinity }) && throws({ a: null }) && throws({ a: () => 0 }));
    check("an undefined that hides a base value in a rear override refused", throws({ tyreCompounds: { X: { modelData: { Dy0: 1 }, rearOverride: { modelData: { Dy0: undefined } } } } }));
    const code = readFileSync(path.join(here, "vehicle-codes.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    check("vehicle-codes.ts: no DOM, no three.js, no config imported", !/\b(window|document|localStorage|HTMLElement)\b/.test(code) && !/from\s+["'](three|react)/.test(code) && /^import type \{ VehicleModelId \} from "@\/types\/f1";$/m.test(code) && (code.match(/^import /gm) ?? []).length === 1);
  });

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 transport checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
