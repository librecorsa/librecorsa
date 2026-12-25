/**
 * The V4 sim's per-frame read side, in one place: the shared buffer (a `V4SimTransport.view`, or any
 * SimSharedBufferView) into the renderer's poses (V4RenderBridge), the track's surface on the GPU (TrackFluxGpu), the
 * HUD's telemetry (SabHudRuntime) and its canvas layer (HudCanvasLayer).
 *
 *   const frames = await V4FrameCoordinator.create({ view: transport.view, renderer, webgpuKit, hud: runtime });
 *   // each display frame, before the render:
 *   const t = frames.tick(now, renderer);
 *   if (t.posesUpdated) placeCars(frames.bridge.poses);
 *
 * `tick()` returns the coordinator's own `lastTick` object, rewritten in place each call (no allocation): read it
 * before the next `tick()`, and copy what must outlive it. The flux image goes to the GPU only when the sim published
 * a new one (`TrackFluxGpu.update`: one synchronous `renderer.compute()` on WebGPU, a DataTexture upload on WebGL2;
 * nothing ever waits on `computeAsync()`).
 *
 * No DOM and no three.js here: the track flux comes from the WebGPU kit's `createTrackFlux`, a factory given, or
 * (`create()` with a renderer and neither) track-flux.ts imported on demand. The canvas layer draws only on a 2D
 * context it is given.
 */
import type { SimSharedBufferView } from "../sim/transport/abi";
import type { SabHudRuntime } from "@/components/hud/sab-hud-source";
import type { HudCanvasLayer } from "@/components/hud/hud-canvas-layer";
import { V4RenderBridge } from "./v4-sab-bridge";
import type { TrackFluxGpu, TrackFluxOptions } from "./webgpu/track-flux";

export type TrackFluxFactory = (renderer: unknown, texels: Float32Array, opts?: TrackFluxOptions) => TrackFluxGpu;

export interface V4FrameCoordinatorOptions {
  /** The sim's shared buffer (`V4SimTransport.view`) */
  view: SimSharedBufferView;
  /** The renderer the track flux is made for (or the first `tick()` that passes one) */
  renderer?: unknown;
  /** The WebGPU kit (webgpu/index.ts `loadWebGPUKit()`): its `createTrackFlux` makes the track flux */
  webgpuKit?: { createTrackFlux: TrackFluxFactory } | null;
  /** Makes the track flux when there is no kit (tests, or the WebGL2 path) */
  createTrackFlux?: TrackFluxFactory | null;
  /** A track flux made already (takes the place of the factories) */
  trackFlux?: TrackFluxGpu | null;
  trackFluxOptions?: TrackFluxOptions;
  /** The HUD runtime over the same buffer: polled each tick */
  hud?: SabHudRuntime | null;
  /** Its canvas layer: drawn on the ticks the runtime had a new frame */
  hudCanvas?: HudCanvasLayer | null;
}

/** What one `tick()` saw: the coordinator's `lastTick`, rewritten in place */
export interface V4FrameTick {
  /** New car poses in `bridge.poses` */
  posesUpdated: boolean;
  /** A new flux image (uploaded to the track flux when there is one) */
  fluxUpdated: boolean;
  /** The HUD runtime had a new frame */
  hudUpdated: boolean;
  /** The `nowMs` passed */
  nowMs: number;
}

export class V4FrameCoordinator {
  readonly bridge: V4RenderBridge;
  /** Rewritten by every `tick()` (the object it returns) */
  readonly lastTick: V4FrameTick = { posesUpdated: false, fluxUpdated: false, hudUpdated: false, nowMs: 0 };
  readonly stats = { ticks: 0, fluxUploads: 0, hudDraws: 0 };

  private flux: TrackFluxGpu | null;
  private factory: TrackFluxFactory | null;
  private readonly fluxOpts: TrackFluxOptions | undefined;
  private hud: SabHudRuntime | null;
  private canvas: HudCanvasLayer | null;
  private disposed = false;

  constructor(opts: V4FrameCoordinatorOptions) {
    this.bridge = new V4RenderBridge(opts.view);
    this.factory = opts.webgpuKit?.createTrackFlux ?? opts.createTrackFlux ?? null;
    this.fluxOpts = opts.trackFluxOptions;
    this.flux = opts.trackFlux ?? null;
    this.hud = opts.hud ?? null;
    this.canvas = opts.hudCanvas ?? null;
    if (!this.flux && opts.renderer !== undefined) this.makeFlux(opts.renderer);
  }

  /**
   * As the constructor; with a renderer and no factory nor track flux, track-flux.ts (three/webgpu) is imported here,
   * on demand, so a page that never runs the V4 sim never loads it
   */
  static async create(opts: V4FrameCoordinatorOptions): Promise<V4FrameCoordinator> {
    if (opts.renderer !== undefined && !opts.trackFlux && !opts.webgpuKit && !opts.createTrackFlux) {
      const { createTrackFlux } = await import("./webgpu/track-flux");
      return new V4FrameCoordinator({ ...opts, createTrackFlux });
    }
    return new V4FrameCoordinator(opts);
  }

  /** The track flux (null until a renderer and a way to make it were given) */
  get trackFlux(): TrackFluxGpu | null {
    return this.flux;
  }

  /**
   * One display frame: poses and flux from the bridge (the flux uploaded only when it changed), the HUD runtime
   * polled and its canvas drawn when it moved. After `dispose()`: nothing, all false
   */
  tick(nowMs: number, renderer?: unknown): V4FrameTick {
    const out = this.lastTick;
    out.nowMs = nowMs;
    if (this.disposed) {
      out.posesUpdated = false;
      out.fluxUpdated = false;
      out.hudUpdated = false;
      return out;
    }
    this.stats.ticks++;
    if (!this.flux && renderer !== undefined && this.factory) this.makeFlux(renderer);
    const bridge = this.bridge;
    out.posesUpdated = bridge.pollPoses();
    out.fluxUpdated = bridge.pollFlux();
    if (out.fluxUpdated && this.flux) {
      this.flux.update(bridge.fluxTexels);
      this.stats.fluxUploads++;
    }
    const hud = this.hud;
    out.hudUpdated = hud ? hud.poll() : false;
    if (out.hudUpdated && this.canvas) {
      this.canvas.draw();
      this.stats.hudDraws++;
    }
    return out;
  }

  /** Frees the track flux's textures and lets go of everything; later ticks do nothing */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.flux?.dispose();
    this.flux = null;
    this.factory = null;
    this.hud = null;
    this.canvas = null;
  }

  private makeFlux(renderer: unknown): void {
    if (!this.factory) return;
    this.flux = this.factory(renderer, this.bridge.fluxTexels, this.fluxOpts);
  }
}
