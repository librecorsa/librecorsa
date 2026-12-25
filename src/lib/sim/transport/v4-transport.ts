/**
 * One sim transport for the page, whichever backend runs the sim: the native sidecar (SidecarTransport) or the WASM
 * worker (WasmWorkerTransport, threaded or not). Both fill one SimSharedBuffer (`view`) that the HUD, the renderer
 * and the FFB writer read; the control calls are the same.
 *
 * `createV4SimTransport()` picks the backend with `selectSimBackend` (the sidecar on lc-desktop's pinned address or
 * when asked for), then connects. The sidecar's hello is checked once, by the transport's own connect (no separate
 * probe socket). When the sidecar can't be reached, doesn't answer in time, or runs another ABI, the WASM sim starts
 * instead and `fallbackReason` says why (the threaded build that fails to start is followed by the single-threaded one
 * the same way; a worker that stands still, `stalled`, is ended and the same build tried once more in a new one first);
 * except that a sidecar asked for by name (`override: "native-sidecar"`) with
 * another ABI rejects with the `SidecarAbiMismatchError`, and `noFallback` rejects on any sidecar failure.
 *
 * Sidecar control: the track as its LCTG ground and LCTW walls in base64 (`loadTrack({ground, walls})`, as the WASM sim
 * gets them), or by id (`loadTrack({trackId})`: lc-desktop loads its own copy) when there are no buffers or they don't
 * fit in one sidecar message (`SIDECAR_MAX_MESSAGE_BYTES`); the rest as text-frame
 * requests (`applySetup` with the LCS4 bytes in base64, `registerCarConfig` with the config JSON, `spawnCar`, `setWaterMm`, `initTrackEvolution`, the session's inputs
 * (`sessionInput`: `loadCircuit`, `setWeather` and the rest, session-inputs.ts, `{carIdx, ...}`), `v4Coverage`, `step`,
 * `stateHash`, and `set_driver_aids` `{car_idx, json}`).
 * WASM control: the track from its collider buffers (`loadTrack({ground, walls})`), the rest as the worker defines.
 *
 * Worker-safe: no DOM, no three.js.
 */
import { BACKEND_MODE, MAX_GRID_CARS, type FieldCommandView, type InputCommandView, type SimSharedBufferView } from "./abi";
import type { ChassisSetup } from "../car-setup";
import type { TrackColliderBuffers, TrackWallBuffers } from "../f12026-car/TrackColliderQuery";
import { encodeTrackCollider, encodeTrackWalls } from "./track-codec";
import { selectSimBackend, type SimBackend, type SimBackendEnv } from "./select-transport";
import { encodeChassisSetupWire } from "./setup-wire";
import { SidecarAbiMismatchError, SidecarTransport, type FfbStatus, type SidecarOptions, type SidecarState, type SidecarTimers } from "./sidecar-transport";
import type { V4SessionInput } from "./session-inputs";
import { missingForMt, type SimStartNote } from "./wasm-loader";
import { noteV4GridCap } from "../v4-realism";
import { WasmWorkerError, WasmWorkerTransport, type FieldCallResult, type SpawnPose, type WasmWorkerTransportOptions } from "./wasm-worker-transport";

export type { FfbStatus, SimBackend, SpawnPose };

export interface V4TrackLoad {
  /** The track's id (the native sidecar loads its own copy when the buffers aren't sent) */
  trackId?: string;
  /** The ground's collider buffers (the WASM sim needs them; the native sidecar takes them as LCTG in base64) */
  ground?: TrackColliderBuffers;
  walls?: TrackWallBuffers | null;
}

export interface V4TransportOptions {
  /** What `selectSimBackend` reads (location, override, capabilities) */
  env?: Omit<SimBackendEnv, "probeSidecar">;
  /** Reject when the sidecar was chosen and fails, instead of starting the WASM sim */
  noFallback?: boolean;
  /** For the sidecar transport (its WebSocket, timers, reconnects); the buffer is its own */
  sidecar?: Omit<SidecarOptions, "buffer" | "url">;
  /** How long the sidecar has to answer its hello at startup (ms, default 3000) */
  sidecarConnectTimeoutMs?: number;
  /** For the WASM worker transport (its worker factory, autoStep); `shared` and the build follow the backend */
  wasm?: Omit<WasmWorkerTransportOptions, "shared" | "onNote" | "lineBusy">;
  /** Told each step of the WASM sim's start, and `retry` when a new worker takes over from one that stood still */
  onStart?: (note: V4StartNote) => void;
  /** Whoever asked has gone: no further worker is started */
  abandoned?: () => boolean;
  /** The page's other files are coming in: the WASM sim's start is not judged meanwhile (`WasmWorkerTransportOptions`) */
  lineBusy?: () => boolean;
}

export type V4StartNote = SimStartNote | "retry";

export interface V4SimTransport {
  readonly backend: SimBackend;
  /** `HudFrame.backend_mode` of the backend */
  readonly backendMode: number;
  /** The backend's total grid cap (including the player), when reported */
  readonly gridCap?: number;
  /** Why a backend asked for, or a better one, isn't the one running */
  readonly fallbackReason: string | undefined;
  /** The buffer the HUD, the renderer and the FFB writer read */
  readonly view: SimSharedBufferView;
  /** Why the transport stopped working (null while it works) */
  readonly failed: string | null;
  /** Hot path: the next InputCommand, written by `write` (false when the link is down or failed) */
  sendInput(write: (cmd: InputCommandView) => void): boolean;
  loadTrack(track: V4TrackLoad): Promise<void>;
  applySetup(carIdx: number, setup: Partial<ChassisSetup>): Promise<void>;
  /** A car's config JSON under `vehicleCode` (vehicle-codes.ts): a code with no built-in car needs it before `spawnCar` */
  registerCarConfigJson(vehicleCode: number, json: string): Promise<void>;
  spawnCar(carIdx: number, vehicleCode: number, pose: SpawnPose): Promise<void>;
  /**
   * Car `carIdx`'s driver layer (v4-aids-serializer.ts `DriverAidsJson`): resolves true when the sim took it, false
   * when it has no driver layer (nothing done: the car drives on raw inputs)
   */
  setDriverAids(carIdx: number, json: string): Promise<boolean>;
  setWaterMm(waterMm: number): Promise<void>;
  /**
   * One of the V4 field's world calls by name (wasm-sim-worker.ts `FIELD_CALLS`): `applied` false where the sim lacks
   * it (nothing done)
   */
  fieldCall?(name: string, args: readonly (number | string | Float64Array)[]): Promise<{ applied: boolean; result: FieldCallResult }>;
  /**
   * The AI cars' per-frame targets (`FieldCommand`: speed caps and line biases), written by `write` (false when the link
   * is down). Absent: a transport that has none (the native sidecar, for now)
   */
  writeFieldCommand?(write: (cmd: FieldCommandView) => void): boolean;
  /** The live track evolution: a lap of `trackLengthM`, the road at `baseTrackTempC` (°C); its 64 sectors reach the flux */
  initTrackEvolution(trackLengthM: number, baseTrackTempC: number): Promise<void>;
  /**
   * One of the session's inputs (session-inputs.ts: the circuit, the air, and per car the weather, tyres, aero package,
   * race session, fuel use, overtaking aids and damage level): resolves true when the sim took it, false when it has no
   * entry point for it (nothing done); rejects when the sim refuses it
   */
  sessionInput(input: V4SessionInput): Promise<boolean>;
  /** Which V4 parts car `carIdx` runs, for a debug readout (`v4_coverage_json`'s object); null without the readout */
  v4Coverage(carIdx: number): Promise<Record<string, unknown> | null>;
  /** `steps` fixed steps in lockstep; the HUD's `tick_seq` after them */
  step(steps: number): Promise<number>;
  /** The sim state's SHA-256 (hex) */
  stateHash(): Promise<string>;
  /** The native side holds the wheel: WebHID FFB must keep off it (`linkNativeFfbSuppression`) */
  isWebHidSuppressed(): boolean;
  onFfbStatus(listener: (s: FfbStatus) => void): () => void;
  dispose(): Promise<void> | void;
}

const realTimers: SidecarTimers = {
  set: (cb, ms) => setTimeout(cb, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Bytes per `String.fromCharCode` call: well under any engine's argument limit */
const BASE64_CHUNK = 8192;

/**
 * Standard base64 (with padding) of `bytes`, in linear time on multi-MB tracks: the binary string is built in 8 KiB
 * chunks, joined once and encoded by one `btoa` (a `btoa` per chunk would put `=` padding mid-stream)
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + BASE64_CHUNK) as unknown as number[]));
  }
  return btoa(parts.join(""));
}

/**
 * The largest message lc-desktop's /sim socket takes (`SIM_MAX_MESSAGE_BYTES` in crates/lc-desktop/src/server.rs); a
 * bigger one closes the socket, so a track whose buffers don't fit goes by its id instead
 */
export const SIDECAR_MAX_MESSAGE_BYTES = 32 << 20;
/** Room for the rest of the request (`type`, `id`, `trackId`, the JSON around the strings) */
const SIDECAR_MESSAGE_OVERHEAD = 4096;

/**
 * The sidecar's `loadTrack` body, as crates/lc-desktop/src/sidecar.rs `track_bytes()` reads it: `{trackId?, lctg,
 * lctw?}` with the encoded buffers in base64 when there is a ground and it fits in one message, else `{trackId}`
 * (lc-desktop loads its own copy). Throws when neither works, and when the buffers don't encode.
 */
export function sidecarTrackBody(track: V4TrackLoad, maxMessageBytes = SIDECAR_MAX_MESSAGE_BYTES): Record<string, string> {
  const id: Record<string, string> = track.trackId ? { trackId: track.trackId } : {};
  if (track.ground) {
    const ground = encodeTrackCollider(track.ground);
    const walls = track.walls ? encodeTrackWalls(track.walls) : null;
    const b64Len = (n: number) => 4 * Math.ceil(n / 3);
    const size = b64Len(ground.byteLength) + (walls ? b64Len(walls.byteLength) : 0) + SIDECAR_MESSAGE_OVERHEAD;
    if (size <= maxMessageBytes) {
      const lctg = bytesToBase64(ground);
      return walls ? { ...id, lctg, lctw: bytesToBase64(walls) } : { ...id, lctg };
    }
    if (!track.trackId) {
      throw new Error(`the track's colliders (${size} B as base64) are over the native sidecar's ${maxMessageBytes} B message limit, and there is no trackId to load it by`);
    }
    return { trackId: track.trackId };
  }
  if (!track.trackId) throw new Error("the native sidecar needs the track's collider buffers or its id: both missing");
  return { trackId: track.trackId };
}

class SidecarV4 implements V4SimTransport {
  readonly backend: SimBackend = "native-sidecar";
  readonly backendMode = BACKEND_MODE.NATIVE_SIDECAR;
  readonly gridCap = MAX_GRID_CARS;
  private failure: string | null = null;
  private disposed = false;

  constructor(
    private readonly sc: SidecarTransport,
    readonly fallbackReason: string | undefined
  ) {
    sc.onStateChange((s: SidecarState) => {
      if (this.disposed || this.failure) return;
      if (s === "rejected") this.failure = "native sidecar rejected: another ABI";
      else if (s === "closed") this.failure = "native sidecar closed: reconnects ran out";
    });
  }

  get view(): SimSharedBufferView {
    return this.sc.sab;
  }

  get failed(): string | null {
    return this.failure;
  }

  sendInput(write: (cmd: InputCommandView) => void): boolean {
    return this.sc.sendInput(write);
  }

  writeFieldCommand(write: (cmd: FieldCommandView) => void): boolean {
    return this.sc.sendFieldCommand(write);
  }

  async loadTrack(track: V4TrackLoad): Promise<void> {
    await this.sc.loadTrack(sidecarTrackBody(track));
  }

  async applySetup(carIdx: number, setup: Partial<ChassisSetup>): Promise<void> {
    const lcs4 = new Uint8Array(encodeChassisSetupWire(setup));
    await this.sc.control("applySetup", { carIdx, lcs4: bytesToBase64(lcs4) });
  }

  async registerCarConfigJson(vehicleCode: number, json: string): Promise<void> {
    await this.sc.control("registerCarConfig", { vehicleCode, json });
  }

  async spawnCar(carIdx: number, vehicleCode: number, pose: SpawnPose): Promise<void> {
    await this.sc.control("spawnCar", { carIdx, vehicleCode, x: pose.x, y: pose.y, z: pose.z, yawRad: pose.yawRad, speedMs: pose.speedMs });
  }

  async setDriverAids(carIdx: number, json: string): Promise<boolean> {
    const r = await this.sc.control("set_driver_aids", { car_idx: carIdx, json });
    // (an ack that says nothing is a sidecar that took it)
    return r.applied !== false;
  }

  async fieldCall(name: string, args: readonly (number | string | Float64Array)[]): Promise<{ applied: boolean; result: FieldCallResult }> {
    const encoded = args.map((arg) => (arg instanceof Float64Array ? { __typed: "f64", data: Array.from(arg) } : arg));
    const r = await this.sc.control("fieldCall", { name, args: encoded });
    const raw = r.result;
    let result: FieldCallResult = null;
    if (raw && typeof raw === "object" && "__typed" in raw && Array.isArray((raw as { data?: unknown }).data)) {
      const typed = raw as { __typed: unknown; data: number[] };
      if (typed.__typed === "f32") result = new Float32Array(typed.data);
      else if (typed.__typed === "f64") result = new Float64Array(typed.data);
    } else if (typeof raw === "number" || typeof raw === "string") {
      result = raw;
    }
    return { applied: r.applied === true, result };
  }

  async setWaterMm(waterMm: number): Promise<void> {
    await this.sc.control("setWaterMm", { waterMm });
  }

  async initTrackEvolution(trackLengthM: number, baseTrackTempC: number): Promise<void> {
    await this.sc.control("initTrackEvolution", { trackLengthM, baseTrackTempC });
  }

  async sessionInput(input: V4SessionInput): Promise<boolean> {
    if (input.type === "setRemoteCars") {
      await this.sc.control("setRemoteCars", { feed: Array.from(input.feed) });
      return true;
    }
    const { type, ...body } = input;
    await this.sc.control(type, body);
    return true;
  }

  async v4Coverage(carIdx: number): Promise<Record<string, unknown> | null> {
    const r = await this.sc.control("v4Coverage", { carIdx });
    return r.coverage !== null && typeof r.coverage === "object" ? (r.coverage as Record<string, unknown>) : null;
  }

  async step(steps: number): Promise<number> {
    const r = await this.sc.control("step", { steps });
    if (typeof r.tickSeq !== "number") throw new Error("sidecar step ack carries no tickSeq");
    return r.tickSeq;
  }

  async stateHash(): Promise<string> {
    const r = await this.sc.control("stateHash");
    if (typeof r.hex !== "string") throw new Error("sidecar stateHash ack carries no hex");
    return r.hex;
  }

  isWebHidSuppressed(): boolean {
    return this.sc.isWebHidSuppressed();
  }

  onFfbStatus(listener: (s: FfbStatus) => void): () => void {
    return this.sc.onFfbStatus(listener);
  }

  dispose(): void {
    this.disposed = true;
    this.sc.dispose();
  }
}

class WasmV4 implements V4SimTransport {
  constructor(
    private readonly t: WasmWorkerTransport,
    readonly backend: SimBackend,
    readonly fallbackReason: string | undefined
  ) {}

  get backendMode(): number {
    return this.backend === "wasm-mt" ? BACKEND_MODE.WASM_MT : BACKEND_MODE.WASM_ST;
  }

  get gridCap(): number | undefined {
    return this.t.ready?.gridCap;
  }

  get view(): SimSharedBufferView {
    return this.t.sab;
  }

  get failed(): string | null {
    return this.t.failed?.message ?? null;
  }

  sendInput(write: (cmd: InputCommandView) => void): boolean {
    return this.t.sendInput(write);
  }

  writeFieldCommand(write: (cmd: FieldCommandView) => void): boolean {
    return this.t.writeFieldCommand(write);
  }

  async loadTrack(track: V4TrackLoad): Promise<void> {
    if (!track.ground) throw new Error("the WASM sim needs the track's collider buffers: ground missing");
    await this.t.loadTrack(track.ground, track.walls ?? null);
  }

  applySetup(carIdx: number, setup: Partial<ChassisSetup>): Promise<void> {
    return this.t.applySetup(carIdx, setup);
  }

  registerCarConfigJson(vehicleCode: number, json: string): Promise<void> {
    return this.t.registerCarConfigJson(vehicleCode, json);
  }

  spawnCar(carIdx: number, vehicleCode: number, pose: SpawnPose): Promise<void> {
    return this.t.spawnCar(carIdx, vehicleCode, pose);
  }

  setDriverAids(carIdx: number, json: string): Promise<boolean> {
    return this.t.setDriverAids(carIdx, json);
  }

  fieldCall(name: string, args: readonly (number | string | Float64Array)[]): Promise<{ applied: boolean; result: FieldCallResult }> {
    return this.t.fieldCall(name, args);
  }

  setWaterMm(waterMm: number): Promise<void> {
    return this.t.setWaterMm(waterMm);
  }

  initTrackEvolution(trackLengthM: number, baseTrackTempC: number): Promise<void> {
    return this.t.initTrackEvolution(trackLengthM, baseTrackTempC);
  }

  sessionInput(input: V4SessionInput): Promise<boolean> {
    return this.t.sessionInput(input);
  }

  v4Coverage(carIdx: number): Promise<Record<string, unknown> | null> {
    return this.t.v4Coverage(carIdx);
  }

  step(steps: number): Promise<number> {
    return this.t.step(steps);
  }

  stateHash(): Promise<string> {
    return this.t.stateHash();
  }

  /** Nothing native holds the wheel */
  isWebHidSuppressed(): boolean {
    return false;
  }

  onFfbStatus(_listener: (s: FfbStatus) => void): () => void {
    return () => undefined;
  }

  dispose(): Promise<void> {
    return this.t.dispose();
  }
}

/** The sidecar's hello within `ms`, or a rejection */
function connectWithin(sc: SidecarTransport, ms: number, timers: SidecarTimers): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = timers.set(() => reject(new Error(`no hello within ${ms} ms`)), ms);
    sc.connect().then(
      (h) => {
        timers.clear(timer);
        resolve(h);
      },
      (err: unknown) => {
        timers.clear(timer);
        reject(err);
      }
    );
  });
}

export async function createV4SimTransport(opts: V4TransportOptions = {}): Promise<V4SimTransport> {
  const env = opts.env ?? {};
  // The sidecar's hello is checked by its transport's connect below, not by a probe socket first
  const choice = await selectSimBackend({ ...env, probeSidecar: async () => ({ ok: true, hello: { abiSha256: "", abiVersion: 0 } }) });
  const reasons: string[] = [];

  if (choice.backend === "native-sidecar") {
    const sc = new SidecarTransport({ ...opts.sidecar, url: choice.sidecarUrl });
    try {
      await connectWithin(sc, opts.sidecarConnectTimeoutMs ?? 3000, opts.sidecar?.timers ?? realTimers);
      noteV4GridCap(MAX_GRID_CARS);
      return new SidecarV4(sc, undefined);
    } catch (err) {
      sc.dispose();
      if (opts.noFallback) throw err;
      if (err instanceof SidecarAbiMismatchError && env.override === "native-sidecar") throw err;
      reasons.push(`native sidecar unavailable: ${errText(err)}`);
    }
  } else if (choice.fallbackReason) {
    reasons.push(choice.fallbackReason);
  }

  const caps = choice.capabilities;
  const mt = choice.backend === "wasm-mt" || (choice.backend === "native-sidecar" && caps.mtCapable && env.override !== "wasm-st");
  if (!mt && choice.backend === "native-sidecar" && env.override !== "wasm-st") reasons.push(`threaded WASM unavailable: ${missingForMt(caps).join(", ")}`);
  const backend: SimBackend = mt ? "wasm-mt" : "wasm-st";
  // An st build still shares the buffer when the page can (isolated, SharedArrayBuffer): only SIMD or threads lacking
  const shared = mt || (caps.crossOriginIsolated && caps.sharedArrayBuffer && caps.atomics);
  const start = async (build: SimBackend, fresh: boolean): Promise<WasmV4> => {
    const load = { ...opts.wasm?.load, ...(build === "wasm-mt" ? {} : { forceMode: "st" as const }), ...(fresh ? { fresh } : {}) };
    const t = new WasmWorkerTransport({ ...opts.wasm, shared, load, onNote: opts.onStart, lineBusy: opts.lineBusy });
    try {
      await t.init();
    } catch (err) {
      // (its worker is ended before another one starts)
      await t.dispose();
      throw err;
    }
    return new WasmV4(t, build, reasons.length ? reasons.join("; ") : undefined);
  };
  let build = backend;
  let fresh = false;
  for (;;) {
    try {
      return await start(build, fresh);
    } catch (err) {
      if (opts.noFallback || opts.abandoned?.()) throw err;
      if (!fresh && err instanceof WasmWorkerError && err.kind === "stalled") {
        // A script that never came, a worker that stands still: what a reload would cure. Once more, past the caches
        fresh = true;
        console.warn(`[sim] the ${build} start stood still; again in a new worker:`, err.message);
      } else if (build === "wasm-mt") {
        // The threaded build can fail where it should run (no memory for its threads' stacks, a worker the browser
        // refuses): the single-threaded one drives then
        build = "wasm-st";
        reasons.push(`threaded WASM failed: ${errText(err)}`);
      } else throw err;
      opts.onStart?.("retry");
    }
  }
}
