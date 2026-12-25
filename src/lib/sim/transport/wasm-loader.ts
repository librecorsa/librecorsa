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

/** What a wasm-bindgen `--target web` build of lc-sim exports (the parts this loader uses) */
export interface SimWasmModule {
  /** The sim world (wasm-sim-worker.ts constructs one); optional until crates/lc-wasm exports it */
  WasmSimWorld?: WasmSimWorldCtor;
  /** wasm-bindgen's init: fetches and instantiates the `.wasm` beside the glue; `memory` for the threaded build */
  default(init?: { memory?: WebAssembly.Memory }): Promise<unknown>;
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
  let fallbackReason: string | undefined;

  const wantMt = opts.forceMode !== 'st';
  if (wantMt && !capabilities.mtCapable) fallbackReason = `mt unavailable: ${missingForMt(capabilities).join(', ')}`;

  if (wantMt && capabilities.mtCapable) {
    try {
      const mod = await load(glueUrl(base, MT_GLUE, opts.origin));
      const pages = opts.memoryPages;
      const memory = createSharedMemory(pages?.initial ?? INITIAL_MEMORY_PAGES, pages ? [pages.maximum] : SHARED_MAXIMUM_PAGES);
      await mod.default({ memory });
      // Before the pool: a build of another ABI never spawns workers
      verifyAbi(mod, 'mt');
      const threads = Math.max(1, Math.floor(opts.threads ?? recommendedWorkerThreads(hc)));
      if (threads > 1) {
        if (typeof mod.initThreadPool !== 'function') throw new Error('mt build exports no initThreadPool');
        await within(mod.initThreadPool(threads), opts.poolTimeoutMs ?? POOL_START_TIMEOUT_MS, 'the thread pool');
      }
      return { mode: 'mt', threads, gridCap: recommendedGridCap('mt', hc), module: mod, memory, capabilities };
    } catch (err) {
      if (err instanceof AbiMismatchError) throw err;
      fallbackReason = `mt failed to start: ${reason(err)}`;
    }
  }

  const mod = await load(glueUrl(base, ST_GLUE, opts.origin));
  await mod.default();
  verifyAbi(mod, 'st');
  return { mode: 'st', threads: 1, gridCap: recommendedGridCap('st', hc), module: mod, capabilities, fallbackReason };
}
