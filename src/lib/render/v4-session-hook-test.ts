/**
 * The V4 frame coordinator (v4-session-hook.ts), the HUD canvas overlay and the WebGPU kit's track flux, headless:
 *
 *   npx tsx src/lib/render/v4-session-hook-test.ts
 *
 *  1. V4SimTransport (a mock lc-desktop sidecar, and the real WASM worker core over a MessageChannel) into
 *     V4FrameCoordinator.tick(): poses through V4RenderBridge, the track flux on a WebGPU renderer (one compute()
 *     per new flux image, none for a frame without one, never computeAsync) and on WebGL2 (a half-float DataTexture
 *     upload per new image)
 *  2. SabHudRuntime + HudCanvasLayer over 120 ticks, no React; V4HudCanvasOverlay mounts nothing without a runtime or
 *     while hidden, and sets no state
 *  3. tick() allocates < 2 B, with and without new frames, the HUD canvas drawn too; its tyre and g labels still
 *     change the frame their rounded value does
 *  4. dispose() frees the track flux; later ticks do nothing
 *  5. The kit offers createTrackFlux; F1TelemetryHud's sabHud is optional and hands the runtime to the overlay
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import v8 from "node:v8";
import vm from "node:vm";
import { MessageChannel } from "node:worker_threads";
import type { CarTelemetry } from "@/types/f1";
import { SabHudRuntime } from "@/components/hud/sab-hud-source";
import { HudCanvasLayer, type Canvas2DLike } from "@/components/hud/hud-canvas-layer";
import { V4HudCanvasOverlay } from "@/components/hud/V4HudCanvasOverlay";
import {
  ABI_MAGIC,
  ABI_VERSION,
  CarPoseFrame,
  EXPECTED_ABI_SHA256,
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
  TrackSectorEntry,
  TrackSectorFluxBuffer,
  WS_FRAME_HEADER_BYTES,
  WS_FRAME_KIND,
  encodeWsFrame,
  type WsFrameKind,
} from "../sim/transport/abi";
import type { WebSocketLike } from "../sim/transport/sidecar-transport";
import { createV4SimTransport, type V4SimTransport } from "../sim/transport/v4-transport";
import { detectWasmCapabilities, type SimWasmModule, type WasmSimWorldLike } from "../sim/transport/wasm-loader";
import { createWasmWorkerCore, type WorkerPortLike } from "../sim/transport/wasm-sim-worker";
import type { WorkerLike } from "../sim/transport/wasm-worker-transport";
import { V4FrameCoordinator } from "./v4-session-hook";
import type { TrackFluxGpu } from "./webgpu/track-flux";

const here = path.dirname(new URL(import.meta.url).pathname);
const repo = path.resolve(here, "../../..");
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

const HF = HudFrame.f;
const PF = CarPoseFrame.f;
const FF = TrackSectorFluxBuffer.f;
const IF = InputCommand.f;
const MT_CAPS = detectWasmCapabilities({ crossOriginIsolated: true, SharedArrayBuffer, Atomics, validate: () => true, hardwareConcurrency: 8 });
const baseTelemetry = (): CarTelemetry => ({ speedKmh: 0, rpm: 0, gear: 0, throttle: 0, brake: 0, clutch: 1, steering: 0 }) as unknown as CarTelemetry;

// ---- stand-in renderers (the backend decides track-flux.ts' path)

function gpuRenderer() {
  const calls = { compute: 0, computeAsync: 0, compile: 0 };
  return {
    calls,
    renderer: {
      backend: { isWebGPUBackend: true },
      compute: () => void calls.compute++,
      computeAsync: () => {
        calls.computeAsync++;
        return Promise.resolve();
      },
      compileComputeAsync: () => {
        calls.compile++;
        return Promise.resolve();
      },
    },
  };
}
function glRenderer() {
  const calls = { compute: 0 };
  return { calls, renderer: { backend: { isWebGPUBackend: false, isWebGLBackend: true }, compute: () => void calls.compute++ } };
}

/**
 * A 2D context that draws nothing and allocates nothing. Its methods sit on the prototype, shared by every instance,
 * as a real context's are: a fresh closure per instance would make each call site polymorphic, and the doubles passed
 * to a call V8 can't inline are boxed (a cost of the stand-in, not of the layer)
 */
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
const nullCtx = (): NullCtx => new NullCtx();
/** Keeps every label drawn */
class TextCtx extends NullCtx {
  texts: string[] = [];
  override fillText(text: string): void {
    this.texts.push(text);
  }
}

// ---- a mock lc-desktop sidecar

class FakeSocket implements WebSocketLike {
  static last: FakeSocket | null = null;
  binaryType = "blob";
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.last = this;
    setImmediate(() => {
      this.readyState = 1;
      this.onopen?.({});
    });
  }
  send(data: ArrayBuffer | string): void {
    if (typeof data !== "string") return;
    const msg = JSON.parse(data) as { type?: string; id?: number };
    if (msg.type === "hello") this.reply({ type: "hello", abiSha256: EXPECTED_ABI_SHA256, abiVersion: ABI_VERSION });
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

const sim = SimSharedBufferView.create(false);
function simWrite(i: number): void {
  const dv = sim.view;
  dv.setUint32(SAB_HUD_OFFSET + HF.abi_magic.offset, ABI_MAGIC, true);
  dv.setUint32(SAB_HUD_OFFSET + HF.abi_version.offset, ABI_VERSION, true);
  dv.setUint32(SAB_HUD_OFFSET + HF.tick_seq.offset, i, true);
  dv.setFloat32(SAB_HUD_OFFSET + HF.rpm.offset, 8000 + i, true);
  dv.setUint32(SAB_POSES_OFFSET + PF.flags.offset, POSE_FLAG.VALID | POSE_FLAG.PLAYER, true);
  dv.setFloat64(SAB_POSES_OFFSET + PF.pos.offset, i, true);
  dv.setUint32(SAB_FLUX_OFFSET + FF.seq.offset, i, true);
  dv.setUint32(SAB_FLUX_OFFSET + FF.sector_count.offset, 64, true);
  for (let s = 0; s < 64; s++) dv.setFloat32(SAB_FLUX_OFFSET + FF.sectors.offset + s * TrackSectorEntry.size + TrackSectorEntry.f.rubber.offset, (i % 10) / 10, true);
}
function frame(kind: WsFrameKind, seq: number, at: number, len: number): ArrayBuffer {
  const out = new ArrayBuffer(WS_FRAME_HEADER_BYTES + len);
  encodeWsFrame(out, 0, kind, seq, sim.buffer, at, len);
  return out;
}

// ---- the WASM worker core with a fake build

class FakeWorld implements WasmSimWorldLike {
  static last: FakeWorld | null = null;
  tick = 0;
  constructor() {
    FakeWorld.last = this;
  }
  load_track_lctg(): void {}
  load_walls_lctw(): void {}
  load_setup_lcs4(): void {}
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
  free(): void {}
}
const fakeModule: SimWasmModule = {
  default: async () => undefined,
  initThreadPool: async () => undefined,
  abi_total_bytes: () => SAB_TOTAL_BYTES,
  abi_layout_fingerprint_hex: () => EXPECTED_ABI_SHA256,
  WasmSimWorld: FakeWorld,
};
function workerFactory() {
  const channels: MessageChannel[] = [];
  return {
    create(): WorkerLike {
      const ch = new MessageChannel();
      channels.push(ch);
      createWasmWorkerCore(ch.port2 as unknown as WorkerPortLike, { loadOptions: { importModule: async () => fakeModule, capabilities: MT_CAPS, threads: 2 } });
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

async function main(): Promise<void> {
  const { createTrackFlux } = await import("./webgpu/track-flux");
  const THREE = await import("three/webgpu");

  await run("1. mock sidecar -> V4FrameCoordinator: poses, and the flux on WebGPU only when it changes", async () => {
    const w = workerFactory();
    const v: V4SimTransport = await createV4SimTransport({
      env: { location: "http://127.0.0.1:47826/", capabilities: MT_CAPS },
      sidecar: { WebSocket: FakeSocket },
      wasm: { createWorker: w.create, autoStep: false },
    });
    try {
      check("the sidecar backend", v.backend === "native-sidecar");
      const gpu = gpuRenderer();
      // The kit's way: webgpuKit.createTrackFlux (the factory), made at the first tick that passes the renderer
      const coord = new V4FrameCoordinator({ view: v.view, webgpuKit: { createTrackFlux }, trackFluxOptions: { resolution: 64 } });
      check("no flux before a renderer", coord.trackFlux === null);
      let poses = 0;
      let fluxes = 0;
      let quiet = 0;
      for (let i = 1; i <= 120; i++) {
        simWrite(i);
        const s = FakeSocket.last!;
        s.reply(frame(WS_FRAME_KIND.POSES, i, SAB_POSES_OFFSET, CarPoseFrame.size));
        // A new flux image every 4th frame
        if (i % 4 === 0) s.reply(frame(WS_FRAME_KIND.FLUX, i, SAB_FLUX_OFFSET, TrackSectorFluxBuffer.size));
        const t = coord.tick(i * 16.7, gpu.renderer);
        if (t.posesUpdated) poses++;
        if (t.fluxUpdated) fluxes++;
        // A second frame with nothing new
        const again = coord.tick(i * 16.7 + 8, gpu.renderer);
        if (!again.posesUpdated && !again.fluxUpdated && !again.hudUpdated) quiet++;
      }
      check("the track flux made on the WebGPU path", coord.trackFlux?.webgpu === true);
      check("120 pose updates, position read", poses === 120 && coord.bridge.poses[0].valid && coord.bridge.poses[0].pos[0] === 120);
      check("30 flux updates", fluxes === 30 && coord.stats.fluxUploads === 30, `${fluxes}`);
      check("compute() once per new flux image, never on unchanged frames, never computeAsync", gpu.calls.compute === 30 && gpu.calls.computeAsync === 0, JSON.stringify(gpu.calls));
      check("frames with nothing new: all false", quiet === 120);
      check("tick returns lastTick, in place", coord.tick(0) === coord.lastTick);
      coord.dispose();
    } finally {
      await v.dispose();
      w.end();
    }
  });

  await run("1. WASM worker core -> V4FrameCoordinator: WebGL2 half-float DataTexture upload per new image", async () => {
    const w = workerFactory();
    const v = await createV4SimTransport({ env: { location: "https://librecorsa.org/play", capabilities: MT_CAPS }, wasm: { createWorker: w.create, autoStep: false } });
    try {
      check("the wasm-mt backend", v.backend === "wasm-mt" && v.view.buffer instanceof SharedArrayBuffer);
      const gl = glRenderer();
      // No factory: create() imports track-flux.ts on demand
      const coord = await V4FrameCoordinator.create({ view: v.view, renderer: gl.renderer });
      const flux = coord.trackFlux!;
      check("WebGL2 path: the 64 x 4 half-float DataTexture is the texture", flux.webgpu === false && flux.texture === flux.dataTexture && flux.dataTexture.type === THREE.HalfFloatType);
      const v0 = flux.dataTexture.version;
      let fluxes = 0;
      let poses = 0;
      for (let i = 0; i < 60; i++) {
        v.sendInput((c) => c.view.setFloat32(c.base + IF.throttle.offset, 0.5, true));
        await v.step(1);
        const t = coord.tick(i);
        if (t.fluxUpdated) fluxes++;
        if (t.posesUpdated) poses++;
        coord.tick(i + 0.5);
      }
      check("60 poses and 60 flux images", poses === 60 && fluxes === 60 && Math.abs(coord.bridge.poses[0].pos[0] - 6) < 1e-9);
      check("one upload per new image (DataTexture version)", flux.dataTexture.version - v0 === 60 && gl.calls.compute === 0, `${flux.dataTexture.version - v0}`);
      check("the image's sector count reached the shader", flux.sectorCount.value === 48, String(flux.sectorCount.value));
      let disposed = 0;
      flux.dataTexture.addEventListener("dispose", () => disposed++);
      coord.dispose();
      check("4. dispose frees the flux textures", disposed === 1 && coord.trackFlux === null);
      await v.step(1);
      const after = coord.tick(99, gl.renderer);
      check("4. after dispose: tick does nothing, makes nothing", !after.posesUpdated && !after.fluxUpdated && !after.hudUpdated && coord.trackFlux === null && coord.stats.ticks === 120);
      coord.dispose();
    } finally {
      await v.dispose();
      w.end();
    }
  });

  // A local buffer, frames written straight into back slots and published as a sim would
  const view = SimSharedBufferView.create(true);
  const u8 = new Uint8Array(view.buffer);
  const simU8 = new Uint8Array(sim.buffer);
  const publishAll = (i: number): void => {
    sim.view.setUint32(SAB_HUD_OFFSET + HF.tick_seq.offset, i, true);
    sim.view.setUint32(SAB_FLUX_OFFSET + FF.seq.offset, i, true);
    let slot = view.backSlot("pose");
    u8.set(simU8.subarray(SAB_POSES_OFFSET, SAB_POSES_OFFSET + CarPoseFrame.size * MAX_GRID_CARS), view.poseOffset(slot, 0));
    view.publish("pose", slot);
    slot = view.backSlot("flux");
    u8.set(simU8.subarray(SAB_FLUX_OFFSET, SAB_FLUX_OFFSET + TrackSectorFluxBuffer.size), view.fluxOffset(slot));
    view.publish("flux", slot);
    slot = view.backSlot("hud");
    u8.set(simU8.subarray(SAB_HUD_OFFSET, SAB_HUD_OFFSET + HudFrame.size), view.hudOffset(slot));
    view.publish("hud", slot);
  };
  simWrite(1);

  await run("2. SabHudRuntime + HudCanvasLayer: 120 ticks, no React", async () => {
    const hud = new SabHudRuntime(view, baseTelemetry(), { scheduler: null });
    const ctx = nullCtx();
    const layer = new HudCanvasLayer(ctx, hud, 1280, 720);
    let notified = 0;
    hud.subscribe(() => notified++);
    const coord = new V4FrameCoordinator({ view, hud, hudCanvas: layer });
    let hudTicks = 0;
    for (let i = 1; i <= 120; i++) {
      publishAll(i);
      if (coord.tick(i).hudUpdated) hudTicks++;
      coord.tick(i + 0.5);
    }
    check("120 HUD frames, 120 canvas draws", hudTicks === 120 && coord.stats.hudDraws === 120 && layer.stats.drawn === 120 && ctx.calls === 120 && notified === 120, `${hudTicks} ${coord.stats.hudDraws} ${layer.stats.drawn}`);
    check("the runtime read the frames", hud.raw.tickSeq === 120 && hud.getSnapshot().rpm === 8001);
    coord.dispose();

    // The overlay: nothing mounted without a runtime or while hidden; the active part sets no state
    check("overlay: null runtime -> null", V4HudCanvasOverlay({ runtime: null }) === null && V4HudCanvasOverlay({ runtime: undefined }) === null);
    check("overlay: hidden -> null", V4HudCanvasOverlay({ runtime: hud, visible: false }) === null);
    const el = V4HudCanvasOverlay({ runtime: hud }) as { props?: { runtime?: unknown } } | null;
    check("overlay: a runtime -> the active canvas", el !== null && el.props?.runtime === hud);
    const src = readFileSync(path.join(repo, "src/components/hud/V4HudCanvasOverlay.tsx"), "utf8");
    check("overlay: no state hooks (0 renders while driving), one rAF loop, pointer-events-none canvas", !/\buse(State|Reducer|SyncExternalStore)\b/.test(src) && (src.match(/requestAnimationFrame\(/g) ?? []).length === 2 && /pointer-events-none/.test(src) && src.startsWith('"use client"'));
  });

  await run("3. tick() allocates < 2 B, with and without new frames", async () => {
    v8.setFlagsFromString("--expose-gc");
    const gc = vm.runInNewContext("gc") as () => void;
    const gl = glRenderer();
    const gpu = gpuRenderer();
    const flux: TrackFluxGpu = createTrackFlux(gpu.renderer, new Float32Array(64 * 4 * 4), { resolution: 32 });
    const hud = new SabHudRuntime(view, baseTelemetry(), { scheduler: null });
    const withGl = new V4FrameCoordinator({ view, renderer: gl.renderer, createTrackFlux, hud });
    const withGpu = new V4FrameCoordinator({ view, trackFlux: flux, hud: new SabHudRuntime(view, baseTelemetry(), { scheduler: null }) });
    const canvasHud = new SabHudRuntime(view, baseTelemetry(), { scheduler: null });
    const withCanvas = new V4FrameCoordinator({ view, renderer: gl.renderer, createTrackFlux, hud: canvasHud, hudCanvas: new HudCanvasLayer(nullCtx(), canvasHud, 1280, 720) });
    const N = 3000;
    let seq = 1000;
    const least = (fn: () => void): number => {
      let best = Infinity;
      for (let r = 0; r < 9; r++) {
        gc();
        const b = process.memoryUsage().heapUsed;
        for (let k = 0; k < N; k++) fn();
        const g = (process.memoryUsage().heapUsed - b) / N;
        if (g >= 0) best = Math.min(best, g);
      }
      return best;
    };
    const fresh = (c: V4FrameCoordinator) => () => {
      publishAll(++seq);
      c.tick(seq);
    };
    const quiet = (c: V4FrameCoordinator) => () => void c.tick(seq);
    const publishOnly = () => void publishAll(++seq);
    for (let w = 0; w < 3; w++) {
      least(fresh(withGl));
      least(fresh(withGpu));
      least(quiet(withGl));
      least(publishOnly);
      least(fresh(withCanvas));
    }
    const base = least(publishOnly);
    const glNew = least(fresh(withGl)) - base;
    const gpuNew = least(fresh(withGpu)) - base;
    const still = least(quiet(withGl));
    const canvasNew = least(fresh(withCanvas)) - base;
    console.log(`      tick() per call: new frames, WebGL2 flux ${glNew.toFixed(2)} B; new frames, WebGPU flux ${gpuNew.toFixed(2)} B; nothing new ${still.toFixed(2)} B; new frames with the HUD canvas drawn ${canvasNew.toFixed(2)} B`);
    check("new frames (poses, flux upload, HUD) on WebGL2: < 2 B", glNew < 2, `${glNew.toFixed(2)} B`);
    check("new frames on WebGPU (compute dispatch): < 2 B", gpuNew < 2, `${gpuNew.toFixed(2)} B`);
    check("nothing new: < 2 B", still < 2, `${still.toFixed(2)} B`);
    check("new frames with the HUD canvas drawn too (labels unchanged): < 2 B", canvasNew < 2, `${canvasNew.toFixed(2)} B`);
    check("the HUD canvas drew every new frame", withCanvas.stats.hudDraws > N * 10 && withCanvas.stats.hudDraws === withCanvas.stats.fluxUploads);
    check("they did the work", withGl.stats.fluxUploads > N * 10 && withGpu.stats.fluxUploads > N * 10 && gpu.calls.compute === withGpu.stats.fluxUploads);
    withGl.dispose();
    withGpu.dispose();
    withCanvas.dispose();
  });

  await run("3. the canvas labels follow the rounded values", async () => {
    const hud = new SabHudRuntime(view, baseTelemetry(), { scheduler: null });
    const ctx = new TextCtx();
    const coord = new V4FrameCoordinator({ view, hud, hudCanvas: new HudCanvasLayer(ctx, hud, 1280, 720) });
    let seq = 50_000;
    const dv = sim.view;
    /** One frame: every strip of corner 0 at `tempC`, the other corners at 70 °C, lateral g `g`; the labels drawn */
    const drawn = (tempC: number, g: number): string[] => {
      for (let c = 0; c < 4; c++)
        for (let k = 0; k < 3; k++) {
          const v = c === 0 ? tempC : 70;
          dv.setFloat32(SAB_HUD_OFFSET + HF.tyre_surface_temp_c.offset + (c * 3 + k) * 4, v, true);
          dv.setFloat32(SAB_HUD_OFFSET + HF.tyre_bulk_temp_c.offset + (c * 3 + k) * 4, v, true);
          // (a tyre at one temperature through: its tread bulk too)
          dv.setFloat32(SAB_HUD_OFFSET + HF.tyre_grip_carcass_temp_c.offset + (c * 3 + k) * 4, v, true);
        }
      dv.setFloat32(SAB_HUD_OFFSET + HF.lat_g.offset, g, true);
      dv.setFloat32(SAB_HUD_OFFSET + HF.lon_g.offset, 0, true);
      ctx.texts.length = 0;
      publishAll(++seq);
      coord.tick(seq);
      return ctx.texts.slice();
    };
    const a = drawn(89.4, 1.24);
    check("tyre 89.4 -> 89, g 1.24 -> 1.2", a[0] === "89" && a[1] === "70" && a[4] === "1.2", a.join(","));
    const b = drawn(89.6, 1.26);
    check("crossing: tyre 89.6 -> 90, g 1.26 -> 1.3, the very next frame", b[0] === "90" && b[4] === "1.3", b.join(","));
    const c1 = drawn(90.2, 1.27);
    check("same rounded values: same labels", c1[0] === "90" && c1[4] === "1.3", c1.join(","));
    const d = drawn(-0.4, 0.04);
    check("down through zero: 0 and 0.0", d[0] === "0" && d[4] === "0.0", d.join(","));
    const e = drawn(105.5, 2.96);
    check("up again: 106 and 3.0", e[0] === "106" && e[4] === "3.0", e.join(","));
    check("four tyre labels and the g readout each frame", [a, b, c1, d, e].every((x) => x.length === 5));
    coord.dispose();
  });

  await run("5. the kit, F1TelemetryHud's sabHud, no DOM or three.js in the coordinator", async () => {
    const kit = readFileSync(path.join(here, "webgpu/index.ts"), "utf8");
    check("kit: createTrackFlux on WebGPUKit and in loadWebGPUKit, types re-exported", /createTrackFlux\(renderer: unknown, texels: Float32Array, opts\?: TrackFluxOptions\): TrackFluxGpu;/.test(kit) && /createTrackFlux: \(renderer, texels, opts\) => createTrackFlux\(renderer, texels, opts\)/.test(kit) && /export type \{ TrackFluxGpu, TrackFluxOptions \} from "\.\/track-flux";/.test(kit));
    const hudSrc = readFileSync(path.join(repo, "src/components/F1TelemetryHud.tsx"), "utf8");
    check("F1TelemetryHud: sabHud optional, preferred as the store, handed to the layout; no overlay over a driving layout", /sabHud\?: SabHudRuntime \| null;/.test(hudSrc) && /props\.sabHud \?\? telemetrySourceProp/.test(hudSrc) && /sabHud=\{props\.sabHud \?\? null\}/.test(hudSrc) && !/<V4HudCanvasOverlay\b/.test(hudSrc));
    const code = readFileSync(path.join(here, "v4-session-hook.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    check("coordinator: no DOM", !/\b(window|document|HTMLCanvasElement|requestAnimationFrame)\b/.test(code));
    check("coordinator: three.js only through the on-demand track-flux import and types", !/from\s+["']three/.test(code) && !/import\s*\(\s*["']three/.test(code));
  });

  await flush();
  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 session checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
