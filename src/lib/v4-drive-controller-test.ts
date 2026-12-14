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
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import v8 from "node:v8";
import vm from "node:vm";
import { MessageChannel } from "node:worker_threads";
import type { Canvas2DLike } from "@/components/hud/hud-canvas-layer";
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
} from "./sim/transport/abi";
import { decodeChassisSetupWire } from "./sim/transport/setup-wire";
import type { WebSocketLike } from "./sim/transport/sidecar-transport";
import { detectWasmCapabilities, type SimWasmModule, type WasmCapabilities, type WasmSimWorldLike } from "./sim/transport/wasm-loader";
import { createWasmWorkerCore, type WorkerPortLike } from "./sim/transport/wasm-sim-worker";
import type { WorkerLike } from "./sim/transport/wasm-worker-transport";
import type { TrackFluxFactory } from "./render/v4-session-hook";
import { parseV4SimOverride, V4DriveController, type V4DriveStartOptions } from "./v4-drive-controller";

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

  await run("1. ?sim= parses to a V4 mode; anything else is not a V4 session", async () => {
    const cases: [string | null | undefined, ReturnType<typeof parseV4SimOverride>][] = [
      ["?sim=v4", "auto"],
      ["sim=v4", "auto"],
      ["?sim=sidecar", "native-sidecar"],
      ["?sim=wasm-mt", "wasm-mt"],
      ["?sim=wasm-st", "wasm-st"],
      ["?track=valencia&sim=wasm-st&car=lc26", "wasm-st"],
      ["?sim=worker", null],
      ["?sim=main", null],
      ["?sim=", null],
      ["?sim=V4", null],
      ["?sim=constructor", null],
      ["?sim=toString", null],
      ["?track=valencia", null],
      ["", null],
      [null, null],
      [undefined, null],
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
      check("3. off lc-desktop, no ?sim=: wasm-mt", res.backend === "wasm-mt" && res.requested === null && res.fallbackReason === undefined);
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

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 drive controller checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
