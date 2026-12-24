/**
 * The performance overlay's measuring (Settings > Display > Graphics > Performance overlay). One probe per session
 * while the overlay is on; with it off there is none, and nothing is wrapped, timed or counted.
 *
 * Basic and Medium only note when each drawn frame was drawn. Advanced also times the page's own script per frame: the
 * frame loop and the microtasks it queues (React redraws the HUD in one), with the three.js render calls and the HUD's
 * own per-frame drawing told apart. It counts draw calls and triangles, takes the physics worker's
 * timing reports, and times the graphics card: the frames' own timer where the session runs one already (automatic
 * quality on WebGPU, `?perf=1`), else one frame in ten, as timer queries can cost frames (gpu-layer.ts, on a Mac).
 *
 * Nothing is allocated per frame; `read` (a few times a second) puts the snapshot together.
 */
import type { GraphicsQuality } from "@/lib/render/graphics-preset";
import type * as THREE from "three";
import type { GpuLayer } from "../render/gpu-layer";
import { hudClock } from "./hud-clock";
import type { PerfOverlayLevel } from "./levels";
import { FrameRing, ScreenRate, type FrameStats } from "./stats";

/** One drawn frame in this many is timed on the graphics card */
const GPU_SAMPLE_EVERY = 10;
/** How often Advanced's averages are taken (ms) */
const AVERAGE_MS = 1000;
/**
 * Whether the browser's graphics timer can be used here is judged on stretches this long (ms): readings that average
 * over the frames they belong to (with this much slack) in two stretches running are not the card's time (a tile-based
 * GPU's passes overlap and are summed), and the row stays out for the rest of the session
 */
const JUDGE_MS = 2000;
const JUDGE_SAMPLES = 4;
const GPU_OVER_RATIO = 1.05;
/** The slack for WebGPU's covered time: a full card reads right at the frame time, and a little past it */
const COVERED_OVER_RATIO = 1.25;
/** The row appears after this many stretches running under their frames, so a bad timer's row doesn't come and go */
const GPU_TRUSTED_AFTER = 3;

/** A session's graphics timer, as judged so far (kept by its GPU layer, so it outlasts a change of level) */
export interface GpuVerdict {
  /** Enough stretches read under their frames: the readings can be shown */
  seen: boolean;
  under: number;
  over: number;
  unusable: boolean;
}

/** One stretch's averages into `verdict` */
export function judgeGpuTime(verdict: GpuVerdict, gpuMs: number, frameMs: number, slack = GPU_OVER_RATIO): void {
  if (verdict.unusable) return;
  if (gpuMs > frameMs * slack) {
    verdict.under = 0;
    if (++verdict.over >= 2) verdict.unusable = true;
  } else {
    verdict.over = 0;
    if (++verdict.under >= GPU_TRUSTED_AFTER) verdict.seen = true;
  }
}

const verdicts = new WeakMap<GpuLayer, GpuVerdict>();

/** The graphics card's time of one frame at a time: `begin` and `end` round the frame, the time comes later */
export interface FrameGpuSampler {
  begin(): void;
  end(drawn: boolean): void;
  dispose(): void;
}

interface TimerQueryExt {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

/** WebGL: one query round the whole frame, nothing wrapped. Null where the browser gives no timer queries */
export function createWebGLFrameSampler(renderer: THREE.WebGLRenderer, out: (ms: number) => void): FrameGpuSampler | null {
  const gl = renderer.getContext();
  if (!("createQuery" in gl) || gl.isContextLost()) return null;
  const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2") as TimerQueryExt | null;
  const query = ext ? gl.createQuery() : null;
  if (!ext || !query) return null;
  let open = false;
  let pending = false;
  return {
    begin() {
      if (gl.isContextLost()) return;
      if (pending) {
        if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return;
        pending = false;
        if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) out(Number(gl.getQueryParameter(query, gl.QUERY_RESULT)) / 1e6);
      }
      gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
      open = true;
    },
    end(drawn) {
      if (!open) return;
      open = false;
      if (gl.isContextLost()) return;
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      pending = drawn;
    },
    dispose() {
      if (gl.isContextLost()) return;
      if (open) gl.endQuery(ext.TIME_ELAPSED_EXT);
      open = false;
      gl.deleteQuery(query);
    },
  };
}

/** What the session knows that the probe can't read itself, asked a few times a second */
export interface PerfGauges {
  /** The graphics preset chosen */
  quality: GraphicsQuality;
  /** The picture drawn, in pixels */
  width: number;
  height: number;
  renderer: "WebGL" | "WebGPU" | "WebGPU (WebGL2)";
  /** The screen's own rate, or null before it is measured */
  screenHz: number | null;
  /** The frame limit (0: none) */
  fpsCap: number;
  /** Automatic quality: null when off; `level` steps taken of `floor` possible */
  auto: { level: number; floor: number } | null;
  /** The slowest link and the lossiest one to the other drivers, in an online session with any */
  pingMs: number | null;
  lossPct: number | null;
}

export interface AdvancedReading {
  /** Per drawn frame (ms): all the page's script, of it the three.js renders, the HUD's drawing and the rest */
  scriptMs: number;
  sceneMs: number;
  hudMs: number;
  otherMs: number;
  /** Per drawn frame */
  drawCalls: number;
  triangles: number;
  textures: number;
  geometries: number;
  /** The graphics card's time of a frame, or null without a timer or with one this machine's browser can't use */
  gpuMs: number | null;
  /** The physics worker: its time per step, its share of the time busy, and how old the state drawn is; null without it */
  physics: { stepMs: number; busyPct: number; behindMs: number | null } | null;
  /** The page's JavaScript memory, where the browser says (Chrome, Edge) */
  heapMb: number | null;
}

export interface PerfSnapshot {
  frames: FrameStats;
  gauges: PerfGauges;
  advanced: AdvancedReading | null;
}

export interface PerfProbeDeps {
  renderer: THREE.WebGLRenderer;
  gpuLayer: GpuLayer;
  /** WebGPU's frame sampler (webgpu/gpu-timing.ts); null on the WebGL renderer */
  webgpuSampler: ((out: (ms: number) => void) => FrameGpuSampler | null) | null;
  /** WebGPU: the time a frame's passes cover, where the session's own timer (which sums them) is the one running */
  webgpuBusy: (() => { attach(): void; read(): number | null; dispose(): void } | null) | null;
  worker: {
    post(command: { type: "perf"; on: boolean }): void;
    listen(listener: (event: { type: string }) => void): () => void;
  } | null;
  /** The worker's timing stays on without the overlay too (`?perf=1`) */
  workerKeepsPerf: boolean;
  /** When the last frame was drawn (the frame loop's time) */
  drawnAtMs: () => number;
  /** How old the worker's state the car was drawn from is (ms), or null while the page runs the car */
  stateAgeMs: () => number | null;
  /** (the probe measures the screen's rate itself) */
  gauges: () => Omit<PerfGauges, "screenHz">;
}

interface RenderInfo {
  autoReset: boolean;
  render: { calls?: number; drawCalls?: number; triangles?: number };
  memory: { textures?: number; geometries?: number };
}

export class PerfProbe {
  private readonly ring = new FrameRing();
  private readonly screen = new ScreenRate();
  private prevTurnMs = -1;
  private readonly stats: FrameStats = { fps: 0, frameMs: 0, avgFps: 0, lowFps: 0, worstMs: 0, hitchMs: 0 };
  private readonly advanced: boolean;
  private readonly restore: (() => void)[] = [];
  private gpu: FrameGpuSampler | null = null;
  private gpuSampleIn = 0;
  private prevDrawnMs = -1;
  // Advanced: summed since the last average
  private drawn = 0;
  private loopMs = 0;
  private sceneMs = 0;
  private hudInLoopMs = 0;
  private hudFromMs = 0;
  private draws = 0;
  private triangles = 0;
  private gpuMs = 0;
  private gpuFrames = 0;
  private readonly verdict: GpuVerdict;
  private slack = GPU_OVER_RATIO;
  private judgedAtMs = -1;
  private judgeGpuMs = 0;
  private judgeGpuFrames = 0;
  private judgeFrameMs = 0;
  private judgeFrames = 0;
  private sampledFrame = false;
  private loopStartMs = 0;
  private loopHudFromMs = 0;
  private busyMs = 0;
  private spanMs = 0;
  private steps = 0;
  private ageMs = 0;
  private ages = 0;
  private averagedAtMs = -1;
  private reading: AdvancedReading | null = null;

  constructor(
    readonly level: Exclude<PerfOverlayLevel, "off">,
    private readonly deps: PerfProbeDeps
  ) {
    this.advanced = level === "advanced";
    this.verdict = verdicts.get(deps.gpuLayer) ?? { seen: false, under: 0, over: 0, unusable: false };
    verdicts.set(deps.gpuLayer, this.verdict);
    if (!this.advanced) return;
    // The graphics card's timer first: the render clock wraps on top of it and comes off before it
    const onGpu = (ms: number) => {
      this.gpuMs += ms;
      this.gpuFrames++;
      this.judgeGpuMs += ms;
      this.judgeGpuFrames++;
    };
    // (null on WebGL, whose timer's own number is all there is)
    const busy = deps.webgpuBusy?.() ?? null;
    if (busy) {
      this.slack = COVERED_OVER_RATIO;
      this.restore.push(() => busy.dispose());
    }
    if (deps.gpuLayer.timer) {
      this.restore.push(
        deps.gpuLayer.onGpuFrame((frame) => {
          busy?.attach();
          const ms = busy ? busy.read() : frame.totalMs;
          if (ms !== null) onGpu(ms);
        })
      );
    } else {
      this.gpu = deps.webgpuSampler ? deps.webgpuSampler(onGpu) : createWebGLFrameSampler(deps.renderer, onGpu);
      const gpu = this.gpu;
      if (gpu) this.restore.push(() => gpu.dispose());
    }
    this.watchRenders();
    hudClock.on = true;
    hudClock.ms = 0;
    this.restore.push(() => {
      hudClock.on = false;
    });
    const worker = deps.worker;
    if (worker) {
      const unlisten = worker.listen((event) => {
        if (event.type !== "perf") return;
        const e = event as unknown as { spanMs: number; busyMs: number; ticks: number; frameTicks: number };
        this.spanMs += e.spanMs;
        this.busyMs += e.busyMs;
        this.steps += e.ticks + e.frameTicks;
      });
      if (!deps.workerKeepsPerf) worker.post({ type: "perf", on: true });
      this.restore.push(() => {
        unlisten();
        if (!deps.workerKeepsPerf) worker.post({ type: "perf", on: false });
      });
    }
  }

  /** Times the renders, and counts what they drew, over a whole frame (not only its last render) */
  private watchRenders(): void {
    const renderer = this.deps.renderer;
    const info = renderer.info as unknown as RenderInfo;
    const autoReset = info.autoReset;
    info.autoReset = false;
    const webgpu = this.deps.webgpuSampler !== null;
    const render = renderer.render;
    let depth = 0;
    let live = true;
    const wrapped = (scene: THREE.Object3D, camera: THREE.Camera) => {
      if (!live || depth > 0) return render.call(renderer, scene, camera);
      const d0 = (webgpu ? info.render.drawCalls : info.render.calls) ?? 0;
      const t0 = info.render.triangles ?? 0;
      const startMs = performance.now();
      depth++;
      try {
        return render.call(renderer, scene, camera);
      } finally {
        depth--;
        this.sceneMs += performance.now() - startMs;
        const d1 = (webgpu ? info.render.drawCalls : info.render.calls) ?? 0;
        const t1 = info.render.triangles ?? 0;
        // (three zeroed its counters in between: what it drew since)
        this.draws += d1 >= d0 ? d1 - d0 : d1;
        this.triangles += t1 >= t0 ? t1 - t0 : t1;
      }
    };
    renderer.render = wrapped as typeof renderer.render;
    this.restore.push(() => {
      live = false;
      info.autoReset = autoReset;
      if (renderer.render === (wrapped as unknown)) renderer.render = render;
    });
  }

  /** One turn of the frame loop, with the probe round it */
  run(loop: (nowMs: number) => void, nowMs: number): void {
    // (every animation frame, drawn or not: a frame limit doesn't slow the screen)
    if (this.prevTurnMs >= 0) this.screen.add(nowMs - this.prevTurnMs);
    this.prevTurnMs = nowMs;
    // How old the state is as the frame starts on it, before the frame's own work
    const age = this.advanced ? this.deps.stateAgeMs() : null;
    const sample = this.gpu !== null && this.gpuSampleIn === 0;
    if (this.advanced) {
      if (sample) this.gpu!.begin();
      this.loopHudFromMs = hudClock.ms;
      this.loopStartMs = performance.now();
    }
    loop(nowMs);
    const drawn = this.deps.drawnAtMs() === nowMs;
    const intervalMs = drawn && this.prevDrawnMs >= 0 ? nowMs - this.prevDrawnMs : 0;
    if (this.advanced) {
      if (sample) this.gpu!.end(drawn);
      if (drawn) {
        this.drawn++;
        this.gpuSampleIn = (this.gpuSampleIn + 1) % GPU_SAMPLE_EVERY;
        if (intervalMs > 0 && intervalMs < 2000) {
          this.judgeFrameMs += intervalMs;
          this.judgeFrames++;
        }
        if (age !== null) {
          this.ageMs += Math.max(0, age);
          this.ages++;
        }
      }
      // After the microtasks the loop queued (React redraws the HUD in one): they are the frame's script too
      queueMicrotask(this.endScript);
    }
    if (!drawn) return;
    if (intervalMs > 0) this.ring.add(nowMs, intervalMs);
    this.prevDrawnMs = nowMs;
  }

  private readonly endScript = (): void => {
    this.loopMs += performance.now() - this.loopStartMs;
    this.hudInLoopMs += hudClock.ms - this.loopHudFromMs;
  };

  private average(): AdvancedReading | null {
    const n = this.drawn;
    if (n === 0) return null;
    const hudMs = (hudClock.ms - this.hudFromMs) / n;
    // The HUD draws partly inside the frame loop and partly in loops of its own
    const scriptMs = (this.loopMs + hudClock.ms - this.hudFromMs - this.hudInLoopMs) / n;
    const sceneMs = this.sceneMs / n;
    const memory = (this.deps.renderer.info as unknown as RenderInfo).memory;
    const heap = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
    const reading: AdvancedReading = {
      scriptMs,
      sceneMs,
      hudMs,
      otherMs: Math.max(0, scriptMs - sceneMs - hudMs),
      drawCalls: Math.round(this.draws / n),
      triangles: Math.round(this.triangles / n),
      textures: memory.textures ?? 0,
      geometries: memory.geometries ?? 0,
      gpuMs: this.gpuFrames > 0 ? this.gpuMs / this.gpuFrames : null,
      physics:
        this.steps > 0 && this.spanMs > 0
          ? { stepMs: this.busyMs / this.steps, busyPct: (100 * this.busyMs) / this.spanMs, behindMs: this.ages > 0 ? this.ageMs / this.ages : null }
          : null,
      heapMb: heap ? heap / 1048576 : null,
    };
    this.drawn = this.loopMs = this.sceneMs = this.hudInLoopMs = this.draws = this.triangles = 0;
    this.gpuMs = this.gpuFrames = this.busyMs = this.spanMs = this.steps = this.ageMs = this.ages = 0;
    this.hudFromMs = hudClock.ms;
    return reading;
  }

  /** Everything the overlay writes, or null before the first frames */
  read(nowMs: number): PerfSnapshot | null {
    if (!this.ring.summary(nowMs, this.stats)) return null;
    if (this.advanced && this.judgedAtMs < 0) this.judgedAtMs = nowMs;
    if (this.advanced && nowMs - this.judgedAtMs >= JUDGE_MS && this.judgeGpuFrames >= JUDGE_SAMPLES && this.judgeFrames > 0) {
      judgeGpuTime(this.verdict, this.judgeGpuMs / this.judgeGpuFrames, this.judgeFrameMs / this.judgeFrames, this.slack);
      this.judgeGpuMs = this.judgeGpuFrames = this.judgeFrameMs = this.judgeFrames = 0;
      this.judgedAtMs = nowMs;
    }
    if (this.advanced && (this.averagedAtMs < 0 || nowMs - this.averagedAtMs >= AVERAGE_MS)) {
      // The first average after a whole stretch, not the first few frames
      if (this.averagedAtMs >= 0) this.reading = this.average() ?? this.reading;
      this.averagedAtMs = nowMs;
    }
    let advanced = this.reading;
    if (advanced && (this.verdict.unusable || !this.verdict.seen)) advanced = { ...advanced, gpuMs: null };
    return { frames: this.stats, gauges: { ...this.deps.gauges(), screenHz: this.screen.hz }, advanced };
  }

  columns(nowMs: number, out: Float32Array): void {
    this.ring.columns(nowMs, out);
  }

  dispose(): void {
    // In the reverse order: each puts back what it found
    for (const undo of this.restore.splice(0).reverse()) undo();
    this.gpu = null;
  }
}

/** The session's probe, for the overlay on screen (components/hud/PerfOverlay.tsx) */
let current: PerfProbe | null = null;
export const perfProbe = (): PerfProbe | null => current;
export function setPerfProbe(probe: PerfProbe | null): void {
  current = probe;
}
