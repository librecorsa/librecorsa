/**
 * Picks and starts the sim's WASM build: `mt` (wasm-bindgen-rayon thread pool over a shared `WebAssembly.Memory`) when
 * the page is cross-origin isolated and the engine has SIMD128 and threads, else `st` (one thread, no shared memory).
 * Either build must report the ABI this side was written for (abi.ts) before it is handed out.
 *
 * Worker-safe: no DOM, no three.js. Reads only `globalThis` capabilities a dedicated worker also has.
 *
 *   /wasm/mt/lc-sim-mt.js   wasm-bindgen `--target web` glue of the threaded build (exports `initThreadPool`)
 *   /wasm/st/lc-sim-st.js   the single-threaded build
 *
 * Both are served with COEP require-corp and CORP same-origin (public/_headers `/wasm/*`; public/sw.js refetches a kept
 * copy that lacks them).
 */
import { EXPECTED_ABI_SHA256, SAB_TOTAL_BYTES } from './abi';
import type { WasmSessionWorld } from './session-inputs';

export type SimWasmMode = 'mt' | 'st';

/**
 * The smallest module using a SIMD128 instruction: `(func (result v128) i32.const 0 i8x16.splat i8x16.popcnt)`
 */
export const SIMD128_PROBE: Uint8Array<ArrayBuffer> = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

/**
 * The smallest module using threads: a shared memory (min 1, max 1 page) and
 * `(func i32.const 0 i32.atomic.load drop)`
 */
export const THREADS_PROBE: Uint8Array<ArrayBuffer> = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 5, 4, 1, 3, 1, 1, 10, 11, 1, 9, 0, 65, 0, 254, 16, 2, 0, 26, 11,
]);

export interface WasmCapabilities {
  crossOriginIsolated: boolean;
  sharedArrayBuffer: boolean;
  atomics: boolean;
  simd128: boolean;
  threads: boolean;
  /** Every one of the above: the `mt` build can run */
  mtCapable: boolean;
  /** Logical cores the engine reports (undefined when it doesn't) */
  hardwareConcurrency: number | undefined;
}

/** What detection reads, from `globalThis` unless given (tests) */
export interface CapabilityEnv {
  crossOriginIsolated?: unknown;
  SharedArrayBuffer?: unknown;
  Atomics?: unknown;
  validate?: (bytes: Uint8Array<ArrayBuffer>) => boolean;
  hardwareConcurrency?: number;
}

const validateSafely = (validate: ((bytes: Uint8Array<ArrayBuffer>) => boolean) | undefined, bytes: Uint8Array<ArrayBuffer>): boolean => {
  try {
    return typeof validate === 'function' && validate(bytes) === true;
  } catch {
    return false;
  }
};

function globalEnv(): CapabilityEnv {
  const g = globalThis as Record<string, unknown> & { navigator?: { hardwareConcurrency?: number } };
  const wasm = typeof WebAssembly === 'object' ? WebAssembly : undefined;
  return {
    crossOriginIsolated: g.crossOriginIsolated,
    SharedArrayBuffer: g.SharedArrayBuffer,
    Atomics: g.Atomics,
    validate: wasm ? (bytes) => wasm.validate(bytes) : undefined,
    hardwareConcurrency: g.navigator?.hardwareConcurrency,
  };
}

export function detectWasmCapabilities(env: CapabilityEnv = globalEnv()): WasmCapabilities {
  const crossOriginIsolated = env.crossOriginIsolated === true;
  const sharedArrayBuffer = typeof env.SharedArrayBuffer === 'function';
  const atomics = typeof env.Atomics === 'object' && env.Atomics !== null;
  const simd128 = validateSafely(env.validate, SIMD128_PROBE);
  const threads = validateSafely(env.validate, THREADS_PROBE);
  const hc = env.hardwareConcurrency;
  return {
    crossOriginIsolated,
    sharedArrayBuffer,
    atomics,
    simd128,
    threads,
    mtCapable: crossOriginIsolated && sharedArrayBuffer && atomics && simd128 && threads,
    hardwareConcurrency: typeof hc === 'number' && Number.isFinite(hc) && hc > 0 ? hc : undefined,
  };
}

/** Rayon workers for the `mt` build: two cores left for the page and the render thread, 2..6 */
export function recommendedWorkerThreads(hc?: number): number {
  return Math.min(Math.max((hc || 4) - 2, 2), 6);
}

/** Cars the grid allows: 20 with threads or a desktop's cores (6+), 12 for a single thread on a low-core device */
export function recommendedGridCap(mode: SimWasmMode, hc?: number): number {
  if (mode === 'mt') return 20;
  return (hc || 4) >= 6 ? 20 : 12;
}

/**
 * The sim world a build exports (`crates/lc-wasm`, wasm-bindgen `WasmSimWorld`): one per worker, constructed with no
 * arguments after the module is initialised. Every method is synchronous and may throw (a JS `Error` from a Rust
 * `Err`); a throw from `step_500hz` leaves the world unusable.
 *
 * `step_500hz(image, steps)` works on a 23,808-byte SimSharedBuffer image (abi.ts layout) that the worker owns, never
 * on the page's shared buffer: wasm-bindgen copies a `&mut [u8]` in and back out, which would overwrite words the
 * page writes concurrently. The worker moves data between the image and the shared buffer and is the only writer of
 * the shared buffer's header words.
 *   in   cmd slot 0 (`SAB_CMD_OFFSET`): the newest InputCommand. Header words: ignored
 *   out  pose slot 0 (cars 0..19, a car off the grid without `POSE_FLAG.VALID`), HUD slot 0, flux slot 0
 *        FFB: `n` new samples, oldest first, in `ffb_ring[0..n)`, with `n` (0..256) in the header's `ffb_write_idx`
 *   ret  the HudFrame's `tick_seq` after the steps
 * `steps` is 1..1000 fixed steps of `FIXED_DT_S`; the worker never calls it with 0. Other image bytes may hold anything.
 */
export interface WasmSimWorldLike extends WasmSessionWorld {
  /** An `LCTG` v1 ground (track-codec.ts) */
  load_track_lctg(bytes: Uint8Array): void;
  /** The ground from a blob's head and its arrays, each copied into the sim's memory once (an older build has none) */
  load_track_parts?(
    head: Uint8Array,
    tris: Float32Array,
    triLayer: Uint8Array,
    triUVAt: Int32Array,
    triUV: Float32Array,
    triNormal: Float32Array,
    triVertNormal: Float32Array,
    cellStart: Uint32Array,
    cellTris: Uint32Array,
    cellSplit: Int32Array,
    cellSplitK: Uint8Array
  ): void;
  /** An `LCTW` v1 wall set */
  load_walls_lctw(bytes: Uint8Array): void;
  /** An `LCS4` v1 chassis setup (setup-wire.ts) for car `carIdx` (0..19) */
  load_setup_lcs4(carIdx: number, bytes: Uint8Array): void;
  /**
   * The car `vehicleCode` names, from its `CarPhysicsConfig` JSON (vehicle-codes.ts `carConfigToJson`): a code with no
   * built-in car (2 and up) must be registered before `spawn_car` names it; registering a built-in code replaces its
   * config and drops its garage tables. Optional only so an older build is refused by the worker, not by a TypeError
   */
  register_car_config_json?(vehicleCode: number, json: string): void;
  spawn_car(carIdx: number, vehicleCode: number, x: number, y: number, z: number, yawRad: number, speedMs: number): void;
  /**
   * Car `carIdx`'s driver layer (v4-aids-serializer.ts `DriverAidsJson`): its assist preset, TC / ABS dials, gearbox and
   * clutch automation and steering assist. Optional: a build without it drives on raw inputs (the worker answers
   * `{applied: false}`)
   */
  set_driver_aids?(carIdx: number, json: string): void;
  set_water_mm(waterMm: number): void;
  /**
   * Starts the live track evolution: a lap of `trackLengthM`, the road at `baseTrackTempC` (°C); its 64 sectors reach
   * the buffer's track flux from the next step. Optional only so an older build is refused by the worker, not by a TypeError
   */
  init_track_evolution?(trackLengthM: number, baseTrackTempC: number): void;
  // (the session's inputs and the V4 coverage readout: `WasmSessionWorld`, session-inputs.ts)
  /**
   * Whether each HUD frame carries the start of the state's digest (`state_hash_lo`; on in a new world). The page reads
   * the digest through `state_sha256_hex` only, so the worker turns it off. Optional: an older build always writes it
   */
  set_hash_in_hud?(on: boolean): void;
  step_500hz(sabBytes: Uint8Array, steps: number): number;
  /** SHA-256 of the canonical sim state, 64 lowercase hex digits */
  state_sha256_hex(): string;
  /** wasm-bindgen's destructor; nothing else is called after it */
  free(): void;
}

export type WasmSimWorldCtor = new () => WasmSimWorldLike;

/**
 * What a start says of itself as it goes on. `glue`, `answer` (the build's file is coming in), `bytes` (more of it is),
 * `build` (compiled) and `st` (going on with the single-threaded build) are steps forward; `again` is a file that stood
 * still being asked for once more; `wait` says only that the worker runs and watches the wait itself. The page judges a
 * start by its silence (wasm-worker-transport.ts), never by how long it takes: a slow line is not a stall
 */
export type SimStartNote = 'up' | 'glue' | 'answer' | 'bytes' | 'build' | 'st' | 'again' | 'wait';

/** What a wasm-bindgen `--target web` build of lc-sim exports (the parts this loader uses) */
export interface SimWasmModule {
  /** The sim world (wasm-sim-worker.ts constructs one); optional until crates/lc-wasm exports it */
  WasmSimWorld?: WasmSimWorldCtor;
  /**
   * wasm-bindgen's init: instantiates the module given, or fetches the `.wasm` beside the glue; `memory` for the
   * threaded build
   */
  default(init?: { module_or_path?: WebAssembly.Module; memory?: WebAssembly.Memory }): Promise<unknown>;
  /** wasm-bindgen-rayon's pool start (threaded build only) */
  initThreadPool?(threads: number): Promise<unknown>;
  abi_total_bytes(): number;
  abi_layout_fingerprint_hex(): string;
  /** V4's physics revision (`lc_sim::V4_PHYSICS_REVISION`): new whenever how a V4 car drives changes; older builds lack it */
  v4_physics_revision?(): number;
}

export interface LoadSimWasmOptions {
  /** Where the builds are served (default `/wasm/`) */
  base?: string;
  /** Resolves `base` (default: the worker's or page's `location.href`) */
  origin?: string;
  /** `st` skips the threaded build; `mt` (the default) still falls back to `st` when the engine can't run it */
  forceMode?: SimWasmMode;
  /** Rayon workers (default `recommendedWorkerThreads`); 1 runs the threaded build without a pool */
  threads?: number;
  /** Detected capabilities (default `detectWasmCapabilities()`) */
  capabilities?: WasmCapabilities;
  /**
   * Shared memory in 64 KiB pages. Must fit the limits the `mt` build declares for its imported memory (`initial` at
   * least its minimum, `maximum` at most its maximum): a misfit is a LinkError, and the loader falls back to `st`
   */
  memoryPages?: { initial: number; maximum: number };
  /** How long the thread pool may take to start before the `st` build takes over (default `POOL_START_TIMEOUT_MS`) */
  poolTimeoutMs?: number;
  /** Loads a glue module (default: a dynamic `import()` the bundler leaves alone) */
  importModule?: (url: string) => Promise<SimWasmModule>;
  /** Fetches the build's file (default `fetch`; a glue given by `importModule` without this fetches its own) */
  fetchFile?: FetchFile;
  /** A start after one that stood still: its files are asked for past the caches */
  fresh?: boolean;
  /** Told each step (`SimStartNote`) */
  note?: (note: SimStartNote) => void;
  /** The waits of `compileBuild` */
  fileWaits?: Partial<BuildFileWaits>;
  /** The line is busy with the page's other files: the waits stand still, a file of ours behind them is not stuck */
  lineBusy?: () => boolean;
}

export interface LoadedSimWasm {
  mode: SimWasmMode;
  /** Rayon workers started (1 for `st`, or `mt` without a pool) */
  threads: number;
  gridCap: number;
  module: SimWasmModule;
  /** The shared memory the `mt` build runs on */
  memory?: WebAssembly.Memory;
  capabilities: WasmCapabilities;
  /** Why `mt` wasn't used when it was asked for or detected */
  fallbackReason?: string;
}

/** The build's ABI isn't the one abi.ts mirrors: never run it (a deploy mixed builds) */
export class AbiMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AbiMismatchError';
  }
}

export const MT_GLUE = 'mt/lc-sim-mt.js';
export const ST_GLUE = 'st/lc-sim-st.js';
/** The builds' own files, as their glue names them */
export const MT_WASM = 'mt/lc-sim-mt_bg.wasm';
export const ST_WASM = 'st/lc-sim-st_bg.wasm';
/** 20 MiB to start */
const INITIAL_MEMORY_PAGES = 320;
/**
 * The shared memory's maximum, tried in turn (1 GiB, 512 MiB, 256 MiB): a phone may refuse to reserve the larger ones.
 * The biggest circuit with 20 cars takes under 128 MiB
 */
export const SHARED_MAXIMUM_PAGES: readonly number[] = [16384, 8192, 4096];
/** A thread pool whose workers never answer (a nested worker that cannot load) is given up after this (ms) */
export const POOL_START_TIMEOUT_MS = 15_000;

/** A shared memory with the largest of `maxima` this device reserves; the last refusal thrown when none is */
export function createSharedMemory(
  initial: number,
  maxima: readonly number[],
  create: (d: WebAssembly.MemoryDescriptor) => WebAssembly.Memory = (d) => new WebAssembly.Memory(d)
): WebAssembly.Memory {
  let refused: unknown = new Error('no shared memory size to try');
  for (const maximum of maxima) {
    try {
      return create({ initial, maximum, shared: true });
    } catch (err) {
      refused = err;
    }
  }
  throw refused;
}

/** `p`, or a rejection once `ms` have passed */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/** `p`, with a `wait` note each second until it settles: the page is not to take the wait for a worker that stopped */
async function beating<T>(p: Promise<T>, note: (note: SimStartNote) => void): Promise<T> {
  const beat = setInterval(() => note('wait'), 1000);
  try {
    return await p;
  } finally {
    clearInterval(beat);
  }
}

export type FetchFile = (url: string, init: RequestInit) => Promise<Response>;

/** Calls `out` after `ms`, of which only the time counts while the line isn't busy with other files; `wind` starts it over */
function countdown(ms: number, busy: () => boolean, out: () => void): { wind: () => void; stop: () => void } {
  const step = Math.min(250, ms / 4);
  let left = ms;
  const id = setInterval(() => {
    if (busy() || (left -= step) > 0) return;
    clearInterval(id);
    out();
  }, step);
  return { wind: () => (left = ms), stop: () => clearInterval(id) };
}

export interface BuildFileWaits {
  /** No answer, or no more bytes, for this long (ms): the file stands still, and is asked for again */
  stallMs: number;
  /**
   * How long the first request's body may take (ms) before the file is asked for beside it: 1 MB (gzip) at 300 kbit/s,
   * as the second request halves a slow line. Its bytes can't be counted: the engine compiles them as they come in, and
   * keeps the compiled code for the next visit only for such a body
   */
  bodyMs: number;
  /** A first request still coming in when every other one stood still gets this long more (ms) */
  lastMs: number;
}
export const BUILD_FILE_WAITS: Readonly<BuildFileWaits> = { stallMs: 8_000, bodyMs: 30_000, lastMs: 30_000 };
/** Requests for one file, the first included */
export const BUILD_FILE_TRIES = 3;

/** A build's file whose requests all stood still */
export class StalledFileError extends Error {
  constructor(url: string) {
    super(`${url} stands still`);
    this.name = 'StalledFileError';
  }
}

/** The server said no to a build's file: another request would hear the same */
export class RefusedFileError extends Error {
  constructor(url: string, status: number) {
    super(`${url}: HTTP ${status}`);
    this.name = 'RefusedFileError';
  }
}

/** A file's bytes, `told` of the answer and of each part that comes in; rejects once nothing has come for `stallMs` */
async function countedBytes(url: string, get: FetchFile, abort: AbortController, stallMs: number, busy: () => boolean, told: () => void): Promise<ArrayBuffer> {
  let giveUp: () => void = () => {};
  const stalled = new Promise<never>((_, reject) => {
    giveUp = () => {
      reject(new StalledFileError(url));
      abort.abort();
    };
  });
  const timer = countdown(stallMs, busy, giveUp);
  const read = async (): Promise<ArrayBuffer> => {
    const res = await get(url, { credentials: 'same-origin', cache: 'reload', signal: abort.signal });
    if (!res.ok) throw new RefusedFileError(url, res.status);
    if (!res.body) return res.arrayBuffer();
    const parts: Uint8Array[] = [];
    let size = 0;
    const reader = res.body.getReader();
    for (;;) {
      timer.wind();
      told();
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      size += value.byteLength;
    }
    const whole = new Uint8Array(size);
    let at = 0;
    for (const part of parts) {
      whole.set(part, at);
      at += part.byteLength;
    }
    return whole.buffer;
  };
  try {
    return await Promise.race([read(), stalled]);
  } finally {
    timer.stop();
  }
}

/** An answer compiled as it comes in, or whole where the engine or the answer's type doesn't allow that */
async function compileAnswer(res: Response): Promise<WebAssembly.Module> {
  const streams = typeof WebAssembly.compileStreaming === 'function' && res.headers.get('content-type')?.toLowerCase() === 'application/wasm';
  return streams ? WebAssembly.compileStreaming(res) : WebAssembly.compile(await res.arrayBuffer());
}

export interface CompileBuildOptions {
  fetchFile?: FetchFile;
  fresh?: boolean;
  note?: (note: SimStartNote) => void;
  waits?: Partial<BuildFileWaits>;
  lineBusy?: () => boolean;
}

/**
 * A build's file, compiled. A request that stands still (no answer, no more bytes: a dead connection, a cache that never
 * gives its copy up) is asked for again past the caches, beside the first, which goes on: whichever is whole first is
 * taken, so a slow line that still brings the file in is never cut off or started over. None of the waits count while
 * the line is busy with the page's other files (`lineBusy`). Rejects when every request
 * stood still, when the server says no, and on a file that is no build
 */
export async function compileBuild(url: string, opts: CompileBuildOptions = {}): Promise<WebAssembly.Module> {
  const get: FetchFile = opts.fetchFile ?? ((u, init) => fetch(u, init));
  const note = opts.note ?? (() => {});
  const waits = { ...BUILD_FILE_WAITS, ...opts.waits };
  const aborts: AbortController[] = [];
  const busy = opts.lineBusy ?? (() => false);
  const timers: { stop: () => void }[] = [];
  const newAbort = () => {
    const abort = new AbortController();
    aborts.push(abort);
    return abort;
  };
  const after = (ms: number) => new Promise<null>((resolve) => timers.push(countdown(ms, busy, () => resolve(null))));
  /** Another request would end the same way */
  const final = (err: unknown) => err instanceof RefusedFileError || err instanceof WebAssembly.CompileError;

  let answered = false;
  let onAnswer: () => void = () => {};
  const answer = new Promise<true>((resolve) => (onAnswer = () => resolve(true)));
  let firstErr: unknown = null;
  /** The first request's build; null once it has failed */
  const first = (async (): Promise<WebAssembly.Module | null> => {
    try {
      const res = await get(url, { credentials: 'same-origin', signal: newAbort().signal, ...(opts.fresh ? { cache: 'reload' as const } : {}) });
      if (!res.ok) throw new RefusedFileError(url, res.status);
      answered = true;
      note('answer');
      onAnswer();
      return await compileAnswer(res);
    } catch (err) {
      firstErr = err;
      return null;
    }
  })();
  /** ... which never settles once it has failed */
  const firstBuild = first.then((mod) => mod ?? new Promise<never>(() => {}));

  try {
    // The first alone, as long as it isn't at a stand
    const moving = await Promise.race([first.then(() => true), answer, after(waits.stallMs)]);
    const alone = moving ? await Promise.race([first, after(waits.bodyMs)]) : null;
    if (alone) return alone;
    let lastErr: unknown = null;
    for (let n = 2; n <= BUILD_FILE_TRIES; n++) {
      if (final(firstErr)) throw firstErr;
      note('again');
      const again = countedBytes(url, get, newAbort(), waits.stallMs, busy, () => note('bytes'))
        .then((bytes) => WebAssembly.compile(bytes))
        .catch((err: unknown) => {
          if (final(err)) throw err;
          lastErr = err;
          return null;
        });
      const got = await Promise.race([firstBuild, again]);
      if (got) return got;
    }
    // The others stood still: the first gets longer if it is still coming in
    const late = answered && firstErr === null ? await Promise.race([first, after(waits.lastMs)]) : null;
    if (late) return late;
    throw firstErr ?? lastErr ?? new StalledFileError(url);
  } finally {
    for (const timer of timers) timer.stop();
    for (const abort of aborts) abort.abort();
  }
}

/**
 * A glue and the scripts it imports, asked for past the caches. A request that stands still keeps its file from the next
 * one (Chrome's cache makes it wait 20 s), and an `import` can't be told to go past the cache itself
 */
async function refreshGlue(url: string, get: FetchFile, stallMs: number, busy: () => boolean, note: (note: SimStartNote) => void): Promise<void> {
  const text = async (u: string) => new TextDecoder().decode(await countedBytes(u, get, new AbortController(), stallMs, busy, () => note('bytes')));
  const imports = [...(await text(url)).matchAll(/^import\b[^'"]*['"](\.[^'"]+)['"]/gm)];
  await Promise.all(imports.map((m) => text(new URL(m[1], url).href)));
}

const defaultImport = (url: string): Promise<SimWasmModule> => import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url);

function glueUrl(base: string, file: string, origin: string | undefined): string {
  const href = origin ?? (globalThis as { location?: { href?: string } }).location?.href;
  const path = base.endsWith('/') ? base + file : `${base}/${file}`;
  return href ? new URL(path, href).href : path;
}

function verifyAbi(mod: SimWasmModule, mode: SimWasmMode): void {
  const total = mod.abi_total_bytes();
  if (total !== SAB_TOTAL_BYTES) throw new AbiMismatchError(`${mode} build: abi_total_bytes ${total}, expected ${SAB_TOTAL_BYTES}`);
  const fingerprint = mod.abi_layout_fingerprint_hex();
  if (fingerprint !== EXPECTED_ABI_SHA256) {
    throw new AbiMismatchError(`${mode} build: ABI fingerprint ${fingerprint}, expected ${EXPECTED_ABI_SHA256}`);
  }
}

/** The checks that kept the `mt` build out */
export function missingForMt(c: WasmCapabilities): string[] {
  const missing: string[] = [];
  if (!c.crossOriginIsolated) missing.push('not cross-origin isolated');
  if (!c.sharedArrayBuffer) missing.push('no SharedArrayBuffer');
  if (!c.atomics) missing.push('no Atomics');
  if (!c.simd128) missing.push('no SIMD128');
  if (!c.threads) missing.push('no WASM threads');
  return missing;
}

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Loads the threaded build when it can run, else the single-threaded one. Rejects with `AbiMismatchError` when the
 * build loaded reports another ABI (no fallback: the other build of the same deploy would not match either)
 */
export async function loadSimWasm(opts: LoadSimWasmOptions = {}): Promise<LoadedSimWasm> {
  const capabilities = opts.capabilities ?? detectWasmCapabilities();
  const base = opts.base ?? '/wasm/';
  const load = opts.importModule ?? defaultImport;
  const hc = capabilities.hardwareConcurrency;
  const note = opts.note ?? (() => {});
  /** The build's files are fetched here; a glue given by a test fetches its own */
  const own = !opts.importModule || opts.fetchFile !== undefined;
  const glue = async (file: string): Promise<SimWasmModule> => {
    const url = glueUrl(base, file, opts.origin);
    // (what is wrong with it, if anything, the import finds too)
    if (opts.fresh && own) await refreshGlue(url, opts.fetchFile ?? ((u, init) => fetch(u, init)), opts.fileWaits?.stallMs ?? BUILD_FILE_WAITS.stallMs, opts.lineBusy ?? (() => false), note).catch(() => undefined);
    const mod = await load(url);
    note('glue');
    return mod;
  };
  /** The build instantiated, its file fetched and compiled here (`compileBuild`) */
  const start = async (mod: SimWasmModule, file: string, memory?: WebAssembly.Memory): Promise<void> => {
    const module_or_path = own
      ? await beating(compileBuild(glueUrl(base, file, opts.origin), { fetchFile: opts.fetchFile, fresh: opts.fresh, note, waits: opts.fileWaits, lineBusy: opts.lineBusy }), note)
      : undefined;
    await mod.default(module_or_path || memory ? { ...(module_or_path ? { module_or_path } : {}), ...(memory ? { memory } : {}) } : undefined);
    note('build');
  };
  let fallbackReason: string | undefined;

  const wantMt = opts.forceMode !== 'st';
  if (wantMt && !capabilities.mtCapable) fallbackReason = `mt unavailable: ${missingForMt(capabilities).join(', ')}`;

  if (wantMt && capabilities.mtCapable) {
    try {
      const mod = await glue(MT_GLUE);
      const pages = opts.memoryPages;
      const memory = createSharedMemory(pages?.initial ?? INITIAL_MEMORY_PAGES, pages ? [pages.maximum] : SHARED_MAXIMUM_PAGES);
      await start(mod, MT_WASM, memory);
      // Before the pool: a build of another ABI never spawns workers
      verifyAbi(mod, 'mt');
      const threads = Math.max(1, Math.floor(opts.threads ?? recommendedWorkerThreads(hc)));
      if (threads > 1) {
        if (typeof mod.initThreadPool !== 'function') throw new Error('mt build exports no initThreadPool');
        await beating(within(mod.initThreadPool(threads), opts.poolTimeoutMs ?? POOL_START_TIMEOUT_MS, 'the thread pool'), note);
      }
      return { mode: 'mt', threads, gridCap: recommendedGridCap('mt', hc), module: mod, memory, capabilities };
    } catch (err) {
      if (err instanceof AbiMismatchError) throw err;
      fallbackReason = `mt failed to start: ${reason(err)}`;
    }
  }

  if (fallbackReason) note('st');
  const mod = await glue(ST_GLUE);
  await start(mod, ST_WASM);
  verifyAbi(mod, 'st');
  return { mode: 'st', threads: 1, gridCap: recommendedGridCap('st', hc), module: mod, capabilities, fallbackReason };
}
