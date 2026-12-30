/**
 * The WASM sim's dedicated worker: loads `lc-sim-mt` or `lc-sim-st` (wasm-loader.ts), builds one `WasmSimWorld`
 * (`WasmSimWorldLike`) and steps it at 500 Hz, feeding the page's SimSharedBuffer (abi.ts) the way the native sidecar
 * does, so the HUD (SabHudRuntime) and the renderer (V4RenderBridge) read either backend the same way.
 *
 * Shared mode (the page sent a SharedArrayBuffer): the page writes InputCommands straight into the buffer, and this
 * worker publishes poses, HUD and flux into its triple buffers and pushes FFB samples into its ring.
 * Copy mode (no SharedArrayBuffer): the page posts each InputCommand (128 B), and every step answers with a `frame`
 * message (poses, HUD, flux and the new FFB samples) that the page copies into its own buffer and publishes.
 *
 * The world never sees the shared buffer: it steps a 23,808-byte image this worker owns (see `WasmSimWorldLike`),
 * and this worker is the only writer of the shared buffer's header words.
 *
 * Messages, page to worker (each with an `id`, answered by `{type:"ack", id, ...}` or `{type:"error", id, kind, message}`):
 *   init        {sab: SharedArrayBuffer | null, load: {forceMode?, base?, origin?, threads?}, autoStep}
 *               answered by {type:"ready", id, mode, threads, gridCap, abiSha256, goldenSha256, physicsRevision, fallbackReason, useSab}
 *   loadTrack   {lctg: Uint8Array, lctw: Uint8Array | null}   (their buffers transferred)
 *   loadTrackBuffers {ground: TrackColliderBuffers, walls: TrackWallBuffers | null}   the colliders as the page has them
 *               (shared memory where the page has it, else a structured copy): checked here, off the page's thread, and
 *               its arrays handed to the sim as they are (`load_track_parts`), or encoded to LCTG on an older build
 *   loadSetup   {carIdx, lcs4: Uint8Array}
 *   registerCarConfig {vehicleCode, json: string}   a car's config JSON under its vehicle code (before its spawn)
 *   spawnCar    {carIdx, vehicleCode, x, y, z, yawRad, speedMs}
 *   setDriverAids {carIdx, json: string}   a car's driver layer; ack {applied}: false on a build without
 *               `set_driver_aids` (nothing done: the car drives on raw inputs)
 *   setWaterMm  {waterMm}
 *   initTrackEvolution {trackLengthM, baseTrackTempC}   the live track evolution (64 sectors into the flux)
 *   loadCircuit, setAirDensity, setWind, setOvertakingRules, setFuelUse, setWeather, setTyres, setAero,
 *               setRaceSession, setRaceControl, setDamageLevel   the session's inputs (session-inputs.ts, the native sidecar's names and
 *               bodies); ack {applied}: false on a build without the entry point (nothing done)
 *   v4Coverage  {carIdx}            ack {coverage}: which V4 parts the car runs (`v4_coverage_json`), null without it
 *   step        {steps}             N fixed steps with the newest command, in lockstep; ack {tickSeq}
 *   stateHash   {}                  ack {hex}
 *   dispose     {}                  a zero-force FFB sample, `world.free()`, ack {zeroForce: true}, then the worker closes
 *   input       {cmd: ArrayBuffer}  copy mode only, no id: answered by the `frame` its steps make, then `{type:"taken"}`
 *   line-busy   {}                  no id, each second of a start in which the page's other files come in (`LINE_BUSY_MS`)
 * Worker to page, unasked: {type:"frame", tickSeq, bytes: ArrayBuffer} (copy mode, `FRAME_*` layout),
 *   {type:"fatal", kind, message} (the world threw while stepping: it is not stepped again) and {type:"note", note}
 *   (a start's steps, `SimStartNote`: `up` as this script runs, the rest while `init` goes on).
 *
 * `autoStep`: each new command advances the sim by its `frame_dt_s` (whole fixed steps, the rest carried, at most
 * 0.25 s a command). A long command runs in pieces (`PIECE_STEPS`), each published as it is done, so the page never
 * waits for the whole of it for a newer pose; a publish before the command's last carries its `wall_ms` negated.
 * A worker whose steps keep taking longer than the time they stand for takes less a command (`SLOW_COMMAND_DT_S`):
 * the race runs in slow motion instead of in jumps. Off, only `step` moves it (replays, headless checks). In shared mode a new command is noticed
 * through `Atomics.waitAsync` on the wake word, never a blocking wait (that would starve the message queue). A worker
 * that is behind has its next command waiting already and never gets to that wait: it lets the messages in between two
 * commands instead, or the page's calls would go unanswered for as long as it stays behind.
 *
 * Worker-safe: no DOM, no three.js. `createWasmWorkerCore(port, deps)` runs headlessly over any message port; the
 * module binds itself to `self` only inside a real dedicated worker.
 */
import {
  BACKEND_MODE,
  CarPoseFrame,
  FFB_RING_LEN,
  FieldCommand,
  FieldFrame,
  FIXED_DT_S,
  HudFrame,
  InputCommand,
  MAX_GRID_CARS,
  SAB_CMD_OFFSET,
  SAB_FFB_RING_OFFSET,
  SAB_FIELD_CMD_OFFSET,
  SAB_FIELD_OFFSET,
  SAB_FLUX_OFFSET,
  SAB_HUD_OFFSET,
  SAB_POSES_OFFSET,
  SAB_TOTAL_BYTES,
  SimSharedBufferView,
  SimSharedHeader,
  TrackSectorFluxBuffer,
} from "./abi";
import type { TrackColliderBuffers, TrackWallBuffers } from "../f12026-car/TrackColliderQuery";
import { encodeTrackCollider, encodeTrackColliderHead, encodeTrackWalls } from "./track-codec";
import { applySessionInput, isV4SessionInputType, sessionInputOf } from "./session-inputs";
import { AbiMismatchError, loadSimWasm, type LoadSimWasmOptions, type LoadedSimWasm, type SimStartNote, type SimWasmMode, type WasmSimWorldLike } from "./wasm-loader";

// ---- the copy-mode frame: poses (all 20 cars), HUD, flux, then the new FFB samples as f32

export const FRAME_POSES_AT = 0;
export const FRAME_POSES_BYTES = CarPoseFrame.size * MAX_GRID_CARS;
export const FRAME_HUD_AT = FRAME_POSES_AT + FRAME_POSES_BYTES;
export const FRAME_FLUX_AT = FRAME_HUD_AT + HudFrame.size;
export const FRAME_FFB_COUNT_AT = FRAME_FLUX_AT + TrackSectorFluxBuffer.size;
export const FRAME_FFB_AT = FRAME_FFB_COUNT_AT + 8;
/** The field's race state (`FieldFrame`), as the world wrote it (the transport stamps its sequence numbers) */
export const FRAME_FIELD_AT = FRAME_FFB_AT + FFB_RING_LEN * 4;
export const FRAME_BYTES = FRAME_FIELD_AT + FieldFrame.size;

/** Most fixed steps one command or one `step` may run */
export const MAX_STEPS_PER_CALL = 1000;
/**
 * Most sim time one command advances (s): a stalled page does not make the sim run away. As long as the longest frame the
 * page catches up in full (`F1Physics2026.MAX_CATCH_UP_S`): under it, a frame of 0.1-0.25 s, or the frames folded behind a
 * busy worker, lost time and the game ran in slow motion
 */
export const MAX_COMMAND_DT_S = 0.25;
/** A long command's steps run in pieces of this many (16 ms of sim), each with its own publish */
export const PIECE_STEPS = 8;
/** The most steps one piece takes: a 60 Hz page's frame (8 or 9) stays one publish, with no scrap of a piece after */
export const MAX_PIECE_STEPS = 12;
/**
 * The worker is slower than real time once its commands have taken this much longer than the sim time they stood for
 * (ms; time in hand counts back down). One command counts at most `SLOW_COMMAND_COUNT_MS`, so a single stall never
 * says so and is caught up in full
 */
export const SLOW_AFTER_MS = 250;
export const SLOW_COMMAND_COUNT_MS = 50;
/**
 * Most sim time a slow worker takes from a command that holds several page frames (s; never under one of those
 * frames). It stays slow until its time in hand has made up all it was behind
 */
export const SLOW_COMMAND_DT_S = 0.032;

/** How long a `line-busy` from the page holds the waits for the build's files (ms): it says so each second */
const LINE_BUSY_MS = 2500;

/** (`stalled` is the page's own: a start that said nothing for too long) */
export type WorkerErrorKind = "abi-mismatch" | "no-world" | "not-ready" | "bad-request" | "world" | "crash" | "disposed" | "stalled";

export interface WorkerInitOptions {
  forceMode?: SimWasmMode;
  base?: string;
  origin?: string;
  threads?: number;
  /** A start after one that stood still: its files are asked for past the caches */
  fresh?: boolean;
}

export interface WorkerReady {
  mode: SimWasmMode;
  threads: number;
  gridCap: number;
  /** The build's `abi_layout_fingerprint_hex()` */
  abiSha256: string;
  /** `state_sha256_hex()` of the world as constructed, before anything is loaded */
  goldenSha256: string;
  /** The build's `v4_physics_revision()`; null from a build without it */
  physicsRevision: number | null;
  fallbackReason: string | null;
  useSab: boolean;
}

/** What the core posts on and listens to: a DedicatedWorkerGlobalScope, a MessagePort */
export interface WorkerPortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export interface WasmWorkerDeps {
  /** `loadSimWasm` unless given */
  loadSimWasm?: (opts: LoadSimWasmOptions) => Promise<LoadedSimWasm>;
  /** Merged into the loader options the page sent (an `importModule` or `capabilities` for tests) */
  loadOptions?: Partial<LoadSimWasmOptions>;
  /**
   * Resolves once the shared buffer's wake word may have moved from `seen` (default: `Atomics.waitAsync` with a
   * 50 ms timeout, else a 4 ms timer)
   */
  waitWake?: (sab: SimSharedBufferView, seen: number) => Promise<unknown>;
  /** Ends the worker after `dispose` (default: nothing; the bound worker calls `self.close`) */
  close?: () => void;
  /** The clock the step batches are timed by (ms; default `performance.now`) */
  now?: () => number;
}

export interface WasmWorkerCore {
  /** Settles once every message received so far is handled (tests) */
  idle(): Promise<void>;
  readonly stats: { steps: number; stepCalls: number; commands: number; frames: number; stepUsSum: number; stepUsMax: number };
}

interface Msg {
  type: string;
  id?: number;
  [k: string]: unknown;
}

class RequestError extends Error {
  constructor(
    readonly kind: WorkerErrorKind,
    message: string
  ) {
    super(message);
  }
}

const H = SimSharedHeader.f;
const CMD_DT_AT = InputCommand.f.frame_dt_s.offset;
const BACKEND_MODE_AT = HudFrame.f.backend_mode.offset;
const CMD_WALL_AT = InputCommand.f.wall_ms.offset;
const CMD_FOLDED_AT = InputCommand.f.folded_frames.offset;
const HUD_WALL_AT = HudFrame.f.wall_ms.offset;
const HUD_LIMITS_AT = HudFrame.f.track_limit_flags.offset;
const HUD_OFF_EDGE_AT = HudFrame.f.wheel_off_edge_m.offset;
const HUD_OFF_EDGE_STRIDE = HudFrame.f.wheel_off_edge_m.stride;
const HUD_STEP_US_AT = HudFrame.f.sim_step_us.offset;
const FIELD_SEQ_AT = FieldFrame.f.seq.offset;
const FIELD_POSE_SEQ_AT = FieldFrame.f.pose_seq.offset;
const IMAGE_FFB_COUNT_AT = H.ffb_write_idx.offset;

function defaultWaitWake(sab: SimSharedBufferView, seen: number): Promise<unknown> {
  const A = Atomics as typeof Atomics & {
    waitAsync?: (a: Int32Array, i: number, v: number, t: number) => { async: boolean; value: unknown };
  };
  if (sab.buffer instanceof SharedArrayBuffer && typeof A.waitAsync === "function") {
    const r = A.waitAsync(sab.words32, H.wake_word.offset >> 2, seen | 0, 50);
    return r.async ? (r.value as Promise<unknown>) : Promise.resolve(r.value);
  }
  return new Promise((resolve) => setTimeout(resolve, 4));
}

/**
 * One turn of the message queue: the messages already waiting are taken before it resolves. (A message to itself: browsers
 * hold a timer back 4 ms and more)
 */
function messageTurn(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(0);
  });
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function asBytes(v: unknown, what: string): Uint8Array {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  throw new RequestError("bad-request", `${what}: not bytes`);
}

function num(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new RequestError("bad-request", `${what}: not a finite number`);
  return v;
}

/** A `vehicle_code`: a whole number the wire's u32 holds */
function vehicleCode(v: unknown): number {
  const c = num(v, "vehicleCode");
  if (!Number.isInteger(c) || c < 0 || c > 0xffffffff) throw new RequestError("bad-request", `vehicleCode ${c}`);
  return c;
}

/** The world calls the V4 field makes by name (`fieldCall`): the field ABI request's, nothing else */
export const FIELD_CALLS: ReadonlySet<string> = new Set([
  "load_ai_track_json",
  "load_ai_line",
  "set_road_line",
  "enable_ai_driver",
  "set_ai_driver_json",
  "disable_ai_driver",
  "set_page_racecraft",
  "start_race",
  "start_race_clock",
  "set_sector_gates",
  "place_car",
  "retire_car",
  "withdraw_car",
  "settle_ahead",
  "set_car_hold",
  "snapshot_capacity",
  "snapshot_save",
  "snapshot_restore",
  "snapshot_set_capacity",
  "snapshot_step",
  "snapshot_clear",
  "load_pit_lane_json",
  "ai_pit_request",
  "ai_pit_cancel",
  "set_car_fuel",
  "set_tyres_json",
  "measure_lap",
  "car_limits_json",
  "ai_plan_limits",
  "tyre_radii_m",
  "battery_shares",
]);

/**
 * The `fieldCall` this worker answers itself (lead-in-drive.ts): `hand_back_after(n)` takes the AI driver off the
 * player's car after exactly `n` more steps, wherever in a command that falls, and answers the step it counts from
 */
export const HAND_BACK_CALL = "hand_back_after";

function carIndex(v: unknown): number {
  const i = num(v, "carIdx");
  if (i !== (i | 0) || i < 0 || i >= MAX_GRID_CARS) throw new RequestError("bad-request", `carIdx ${i}`);
  return i;
}

export function createWasmWorkerCore(port: WorkerPortLike, deps: WasmWorkerDeps = {}): WasmWorkerCore {
  const load = deps.loadSimWasm ?? loadSimWasm;
  const waitWake = deps.waitWake ?? defaultWaitWake;
  const stats = { steps: 0, stepCalls: 0, commands: 0, frames: 0, stepUsSum: 0, stepUsMax: 0 };
  const now = deps.now ?? (() => performance.now());

  // The world's image, and the page's buffer (shared) or none (copy mode)
  const image = new Uint8Array(SAB_TOTAL_BYTES);
  const imageDv = new DataView(image.buffer);
  const frameBuf = new ArrayBuffer(FRAME_BYTES);
  const frameU8 = new Uint8Array(frameBuf);
  const frameDv = new DataView(frameBuf);
  const frameMsg = { type: "frame", tickSeq: 0, bytes: frameBuf };

  let world: WasmSimWorldLike | null = null;
  let sab: SimSharedBufferView | null = null;
  let sabU8: Uint8Array | null = null;
  let backendMode: number = BACKEND_MODE.WASM_ST;
  let autoStep = false;
  let carryS = 0;
  let lastCmdSeq = 0;
  /** The steps left until the player's car's AI driver comes off (`HAND_BACK_CALL`); 0: none is to */
  let handBackIn = 0;
  let dead: RequestError | null = null;
  let disposed = false;
  let queue: Promise<void> = Promise.resolve();
  /** How far the commands' steps have run over the sim time they stood for (ms, 0..`SLOW_AFTER_MS`), and the verdict */
  let lagMs = 0;
  let slow = false;
  /** The track limits latched over this command's pieces so far, and over the whole of the command before */
  let limits = 0;
  let limitsBefore = 0;
  const offEdge = new Float32Array(4);
  const offEdgeBefore = new Float32Array(4);

  const post = (m: unknown, transfer?: Transferable[]): void => port.postMessage(m, transfer);

  function fatal(err: unknown): never {
    dead = new RequestError("crash", `sim world failed: ${message(err)}`);
    post({ type: "fatal", kind: "crash", message: dead.message });
    throw dead;
  }

  /**
   * The world latches the track limits (V4) over one `step_500hz` call, so a command in pieces would lose all but its
   * last piece's: a part publish carries this command's so far and the whole of the command before (which the page may
   * not have read), and the last carries the command's own, as one call would
   */
  function latchLimits(first: boolean, part: boolean): void {
    if (first) {
      limitsBefore = limits;
      offEdgeBefore.set(offEdge);
      limits = 0;
      offEdge.fill(0);
    }
    limits = (limits | imageDv.getUint32(SAB_HUD_OFFSET + HUD_LIMITS_AT, true)) >>> 0;
    imageDv.setUint32(SAB_HUD_OFFSET + HUD_LIMITS_AT, part ? (limits | limitsBefore) >>> 0 : limits, true);
    for (let i = 0; i < 4; i++) {
      const at = SAB_HUD_OFFSET + HUD_OFF_EDGE_AT + i * HUD_OFF_EDGE_STRIDE;
      const m = imageDv.getFloat32(at, true);
      if (m > offEdge[i]) offEdge[i] = m;
      imageDv.setFloat32(at, part && offEdgeBefore[i] > offEdge[i] ? offEdgeBefore[i] : offEdge[i], true);
    }
  }

  /**
   * Runs `steps` fixed steps with the command in the image, then hands the results out. A command's pieces: `first` its
   * first, `part` one with more to follow
   */
  function run(steps: number, first = true, part = false): number {
    if (!world || dead) throw dead ?? new RequestError("not-ready", "no world");
    imageDv.setUint32(IMAGE_FFB_COUNT_AT, 0, true);
    // The page's newest per-frame targets for the AI cars (copy mode: put in the image by its `field` message); the
    // world latches them only when whole (`seq` = `seq_end`) and new. Taken at a command's start, for all its pieces
    if (first && sabU8) image.set(sabU8.subarray(SAB_FIELD_CMD_OFFSET, SAB_FIELD_CMD_OFFSET + FieldCommand.size), SAB_FIELD_CMD_OFFSET);
    let tick: number;
    const t0 = now();
    try {
      tick = world.step_500hz(image, steps) >>> 0;
    } catch (err) {
      fatal(err);
    }
    // The batch's wall time a fixed step (µs): the world leaves the field 0, the page's perf readout and gate read it
    const stepUs = ((now() - t0) * 1000) / steps;
    stats.steps += steps;
    stats.stepCalls++;
    stats.stepUsSum += stepUs * steps;
    if (stepUs > stats.stepUsMax) stats.stepUsMax = stepUs;
    imageDv.setFloat32(SAB_HUD_OFFSET + HUD_STEP_US_AT, stepUs, true);
    imageDv.setUint32(SAB_HUD_OFFSET + BACKEND_MODE_AT, backendMode, true);
    // The page's frame time of the command these steps ran (V4 leaves the field 0): the page finds the frame a pose
    // belongs to by it, to draw the pose at its own frame's time (v4-session-adapter.ts `drawnPose`). Negated while the
    // command has steps left: the frame's command is not done
    const wall = imageDv.getFloat64(SAB_CMD_OFFSET + CMD_WALL_AT, true);
    imageDv.setFloat64(SAB_HUD_OFFSET + HUD_WALL_AT, part ? -wall : wall, true);
    latchLimits(first, part);
    const ffbN = Math.min(imageDv.getUint32(IMAGE_FFB_COUNT_AT, true), FFB_RING_LEN);

    if (sab && sabU8) {
      // Back slots, then publish: readers holding the front keep it through this publish
      let slot = sab.backSlot("pose");
      sabU8.set(image.subarray(SAB_POSES_OFFSET, SAB_POSES_OFFSET + FRAME_POSES_BYTES), sab.poseOffset(slot, 0));
      const poseSeq = sab.publish("pose", slot);
      // The field's state goes with these poses: stamped with its own sequence and the pose publish it belongs to
      slot = sab.backSlot("field");
      const fieldAt = sab.fieldOffset(slot);
      sabU8.set(image.subarray(SAB_FIELD_OFFSET, SAB_FIELD_OFFSET + FieldFrame.size), fieldAt);
      sab.view.setUint32(fieldAt + FIELD_SEQ_AT, (sab.load("field_seq") + 1) >>> 0, true);
      sab.view.setUint32(fieldAt + FIELD_POSE_SEQ_AT, poseSeq >>> 0, true);
      sab.publish("field", slot);
      slot = sab.backSlot("flux");
      sabU8.set(image.subarray(SAB_FLUX_OFFSET, SAB_FLUX_OFFSET + TrackSectorFluxBuffer.size), sab.fluxOffset(slot));
      sab.publish("flux", slot);
      slot = sab.backSlot("hud");
      sabU8.set(image.subarray(SAB_HUD_OFFSET, SAB_HUD_OFFSET + HudFrame.size), sab.hudOffset(slot));
      sab.publish("hud", slot);
      for (let k = 0; k < ffbN; k++) sab.ffbPush(imageDv.getFloat32(SAB_FFB_RING_OFFSET + k * 4, true));
    } else {
      frameU8.set(image.subarray(SAB_POSES_OFFSET, SAB_POSES_OFFSET + FRAME_POSES_BYTES), FRAME_POSES_AT);
      frameU8.set(image.subarray(SAB_HUD_OFFSET, SAB_HUD_OFFSET + HudFrame.size), FRAME_HUD_AT);
      frameU8.set(image.subarray(SAB_FLUX_OFFSET, SAB_FLUX_OFFSET + TrackSectorFluxBuffer.size), FRAME_FLUX_AT);
      frameDv.setUint32(FRAME_FFB_COUNT_AT, ffbN, true);
      frameU8.set(image.subarray(SAB_FFB_RING_OFFSET, SAB_FFB_RING_OFFSET + ffbN * 4), FRAME_FFB_AT);
      frameU8.set(image.subarray(SAB_FIELD_OFFSET, SAB_FIELD_OFFSET + FieldFrame.size), FRAME_FIELD_AT);
      frameMsg.tickSeq = tick;
      // Cloned, not transferred: the one frame buffer is reused
      post(frameMsg);
      stats.frames++;
    }
    return tick;
  }

  /** `ran` steps have run: with the last of those asked for, the player's car is the player's again */
  function handBack(ran: number): void {
    if (handBackIn <= 0) return;
    handBackIn -= ran;
    if (handBackIn > 0) return;
    handBackIn = 0;
    const w = world as unknown as { disable_ai_driver?: (car: number) => void };
    try {
      w.disable_ai_driver?.(0);
    } catch {
      // No car there any more: nothing to hand back
    }
  }

  /** Shared mode: the newest command into the image (all waiting ones are folded into it) */
  function takeCommand(): boolean {
    if (!sab || !sabU8 || sab.pendingCommands() === 0) return false;
    const slot = sab.takeLatestCommand();
    lastCmdSeq = sab.load("cmd_read_seq");
    const at = sab.cmdOffset(slot);
    image.set(sabU8.subarray(at, at + InputCommand.size), SAB_CMD_OFFSET);
    stats.commands++;
    return true;
  }

  /** autoStep: the command now in the image advances the sim by its frame time */
  function advance(): void {
    const dt = imageDv.getFloat64(SAB_CMD_OFFSET + CMD_DT_AT, true);
    let take = Number.isFinite(dt) && dt > 0 ? Math.min(dt, MAX_COMMAND_DT_S) : 0;
    if (slow) take = Math.min(take, Math.max(SLOW_COMMAND_DT_S, take / Math.max(1, imageDv.getUint32(SAB_CMD_OFFSET + CMD_FOLDED_AT, true))));
    carryS += take;
    const steps = Math.min(Math.floor(carryS / FIXED_DT_S + 1e-9), MAX_STEPS_PER_CALL);
    if (steps <= 0) return;
    carryS = Math.max(0, carryS - steps * FIXED_DT_S);
    const t0 = now();
    for (let left = steps; left > 0; ) {
      let n = left > MAX_PIECE_STEPS ? PIECE_STEPS : left;
      // (a piece ends where the AI driver comes off)
      if (handBackIn > 0 && handBackIn < n) n = handBackIn;
      run(n, left === steps, left > n);
      left -= n;
      handBack(n);
    }
    const over = Math.min(now() - t0 - steps * FIXED_DT_S * 1000, SLOW_COMMAND_COUNT_MS);
    lagMs = Math.min(Math.max(lagMs + over, 0), SLOW_AFTER_MS);
    if (lagMs >= SLOW_AFTER_MS) slow = true;
    else if (lagMs === 0) slow = false;
  }

  /** Shared mode with autoStep: wakes on the wake word, steps when a new command is there */
  async function pump(): Promise<void> {
    // The last command's steps are done and nothing has been waited for since: no message can have come in
    let straightOn = false;
    while (!disposed && !dead && sab) {
      if (sab.load("cmd_write_seq") !== lastCmdSeq) {
        if (straightOn) {
          straightOn = false;
          await messageTurn();
          continue;
        }
        // Through the queue, so a step / dispose message and a command never interleave
        queue = queue.then(() => {
          if (!disposed && !dead && takeCommand()) advance();
        });
        await queue.catch(() => undefined);
        straightOn = true;
        continue;
      }
      straightOn = false;
      await waitWake(sab, sab.load("wake_word"));
    }
  }

  let lineBusyUntilMs = 0;

  async function init(m: Msg): Promise<unknown> {
    if (world) throw new RequestError("bad-request", "already initialised");
    const opts = (m.load ?? {}) as WorkerInitOptions;
    let loaded: LoadedSimWasm;
    try {
      loaded = await load({
        ...opts,
        ...deps.loadOptions,
        note: (note: SimStartNote) => post({ type: "note", note }),
        lineBusy: () => performance.now() < lineBusyUntilMs,
      });
    } catch (err) {
      throw new RequestError(err instanceof AbiMismatchError ? "abi-mismatch" : "world", message(err));
    }
    const Ctor = loaded.module.WasmSimWorld;
    if (typeof Ctor !== "function") throw new RequestError("no-world", `${loaded.mode} build exports no WasmSimWorld`);
    const shared = m.sab;
    if (shared !== null && shared !== undefined) {
      if (!(typeof SharedArrayBuffer === "function" && shared instanceof SharedArrayBuffer)) throw new RequestError("bad-request", "sab is not a SharedArrayBuffer");
      const view = new SimSharedBufferView(shared);
      if (!view.compatible()) throw new RequestError("abi-mismatch", "the shared buffer carries another ABI magic or version");
      sab = view;
      sabU8 = new Uint8Array(shared);
      lastCmdSeq = view.load("cmd_read_seq");
    }
    try {
      world = new Ctor();
      // Nothing on the page reads the digest in the HUD frame, and it hashes every car once per frame
      world.set_hash_in_hud?.(false);
    } catch (err) {
      throw new RequestError("world", message(err));
    }
    backendMode = loaded.mode === "mt" ? BACKEND_MODE.WASM_MT : BACKEND_MODE.WASM_ST;
    autoStep = m.autoStep === true;
    const ready: WorkerReady = {
      mode: loaded.mode,
      threads: loaded.threads,
      gridCap: loaded.gridCap,
      abiSha256: loaded.module.abi_layout_fingerprint_hex(),
      goldenSha256: world.state_sha256_hex(),
      physicsRevision: typeof loaded.module.v4_physics_revision === "function" ? loaded.module.v4_physics_revision() : null,
      fallbackReason: loaded.fallbackReason ?? null,
      useSab: sab !== null,
    };
    if (sab && autoStep) void pump();
    return ready;
  }

  function need(): WasmSimWorldLike {
    if (dead) throw dead;
    if (disposed) throw new RequestError("disposed", "disposed");
    if (!world) throw new RequestError("not-ready", "init first");
    return world;
  }

  /** A world call that throws fails the request, not the worker */
  function call(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      throw new RequestError("world", message(err));
    }
  }

  async function handle(m: Msg): Promise<unknown> {
    switch (m.type) {
      case "init":
        return init(m);
      case "loadTrack": {
        const w = need();
        const lctg = asBytes(m.lctg, "lctg");
        const lctw = m.lctw === null || m.lctw === undefined ? null : asBytes(m.lctw, "lctw");
        call(() => w.load_track_lctg(lctg));
        if (lctw) call(() => w.load_walls_lctw(lctw));
        return {};
      }
      case "loadTrackBuffers": {
        const w = need();
        if (typeof m.ground !== "object" || m.ground === null) throw new RequestError("bad-request", "loadTrackBuffers: no ground");
        // (the encoders check the buffers and throw on any that don't hold together)
        const g = m.ground as TrackColliderBuffers;
        const lctw = m.walls === null || m.walls === undefined ? null : encodeTrackWalls(m.walls as TrackWallBuffers);
        if (typeof w.load_track_parts === "function") {
          const head = encodeTrackColliderHead(g);
          call(() => w.load_track_parts!(head, g.tris, g.triLayer, g.triUVAt, g.triUV, g.triNormal, g.triVertNormal, g.cellStart, g.cellTris, g.cellSplit, g.cellSplitK));
        } else {
          const lctg = encodeTrackCollider(g);
          call(() => w.load_track_lctg(lctg));
        }
        if (lctw) call(() => w.load_walls_lctw(lctw));
        return {};
      }
      case "loadSetup": {
        const w = need();
        const car = carIndex(m.carIdx);
        const bytes = asBytes(m.lcs4, "lcs4");
        call(() => w.load_setup_lcs4(car, bytes));
        return {};
      }
      case "registerCarConfig": {
        const w = need();
        const code = vehicleCode(m.vehicleCode);
        if (typeof m.json !== "string" || m.json.length === 0) throw new RequestError("bad-request", "json: not a string");
        const json = m.json;
        const register = w.register_car_config_json;
        if (typeof register !== "function") throw new RequestError("no-world", "this build cannot register car configs");
        call(() => register.call(w, code, json));
        return {};
      }
      case "setDriverAids": {
        const w = need();
        const car = carIndex(m.carIdx);
        if (typeof m.json !== "string" || m.json.length === 0) throw new RequestError("bad-request", "json: not a string");
        const json = m.json;
        const set = w.set_driver_aids;
        if (typeof set !== "function") return { applied: false };
        call(() => set.call(w, car, json));
        return { applied: true };
      }
      case "spawnCar": {
        const w = need();
        const car = carIndex(m.carIdx);
        const code = vehicleCode(m.vehicleCode);
        const [x, y, z, yaw, speed] = [num(m.x, "x"), num(m.y, "y"), num(m.z, "z"), num(m.yawRad, "yawRad"), num(m.speedMs, "speedMs")];
        call(() => w.spawn_car(car, code, x, y, z, yaw, speed));
        // (a new car has no driver to take off)
        if (car === 0) handBackIn = 0;
        return {};
      }
      case "fieldCall": {
        // The V4 field's world calls (v4-field-link.ts; the field ABI request): by name, only those, and only where this
        // build has them (an older build answers `applied: false`, and the field runs without what it lacks)
        const w = need() as unknown as Record<string, unknown>;
        const name = typeof m.name === "string" ? m.name : "";
        if (name === HAND_BACK_CALL) {
          const n = Array.isArray(m.args) ? (m.args as unknown[])[0] : undefined;
          if (typeof n !== "number" || !Number.isInteger(n) || n < 1) throw new RequestError("bad-request", `${name}: steps ${String(n)}`);
          if (typeof w.disable_ai_driver !== "function") return { applied: false };
          handBackIn = n;
          return { applied: true, result: Math.round(imageDv.getFloat64(SAB_HUD_OFFSET + HudFrame.f.sim_time_s.offset, true) / FIXED_DT_S) };
        }
        if (!FIELD_CALLS.has(name)) throw new RequestError("bad-request", `no field call ${name}`);
        const args = Array.isArray(m.args) ? (m.args as unknown[]) : [];
        for (const a of args) {
          if (typeof a !== "number" && typeof a !== "string" && !(a instanceof Float64Array)) throw new RequestError("bad-request", `${name}: an argument of type ${typeof a}`);
        }
        const fn = w[name];
        if (typeof fn !== "function") return { applied: false };
        let result: unknown;
        call(() => {
          result = (fn as (...a: unknown[]) => unknown).apply(w, args);
        });
        // (the page took the driver off itself, or the world went back in time)
        if ((name === "disable_ai_driver" && args[0] === 0) || name === "snapshot_restore") handBackIn = 0;
        // (a run of numbers, `ai_plan_limits` or `tyre_radii_m`, goes as one: copied out of the wasm memory it may sit in)
        return { applied: true, result: typeof result === "number" || typeof result === "string" ? result : result instanceof Float32Array || result instanceof Float64Array ? result.slice() : null };
      }
      case "setWaterMm": {
        const w = need();
        const mm = num(m.waterMm, "waterMm");
        call(() => w.set_water_mm(mm));
        return {};
      }
      case "initTrackEvolution": {
        const w = need();
        const lengthM = num(m.trackLengthM, "trackLengthM");
        const baseC = num(m.baseTrackTempC, "baseTrackTempC");
        if (!(lengthM > 0)) throw new RequestError("bad-request", `trackLengthM ${lengthM}`);
        const init = w.init_track_evolution;
        if (typeof init !== "function") throw new RequestError("no-world", "this build has no track evolution");
        call(() => init.call(w, lengthM, baseC));
        return {};
      }
      case "step": {
        need();
        const steps = num(m.steps, "steps");
        if (steps !== (steps | 0) || steps < 1 || steps > MAX_STEPS_PER_CALL) throw new RequestError("bad-request", `steps ${steps}`);
        takeCommand();
        // (in two parts where the AI driver comes off part way)
        const first = handBackIn > 0 && handBackIn < steps ? handBackIn : steps;
        let tickSeq = run(first, true, first < steps);
        handBack(first);
        if (first < steps) {
          tickSeq = run(steps - first, false, false);
          handBack(steps - first);
        }
        return { tickSeq };
      }
      case "v4Coverage": {
        const w = need();
        const car = carIndex(m.carIdx);
        const read = w.v4_coverage_json;
        if (typeof read !== "function") return { coverage: null };
        let json = "";
        call(() => {
          json = read.call(w, car);
        });
        return { coverage: JSON.parse(json) as unknown };
      }
      case "stateHash": {
        const w = need();
        let hex = "";
        call(() => {
          hex = w.state_sha256_hex();
        });
        return { hex };
      }
      case "dispose": {
        if (disposed) return { zeroForce: true };
        disposed = true;
        // The wheel goes slack before anything else
        if (sab) sab.ffbPush(0);
        const w = world;
        world = null;
        try {
          w?.free();
        } catch {
          // A world that crashed may refuse; nothing else holds it
        }
        return { zeroForce: true };
      }
      default: {
        if (isV4SessionInputType(m.type)) {
          const w = need();
          const input = sessionInputOf(m as Record<string, unknown>);
          if (input === null) throw new RequestError("bad-request", `${m.type}: a field is missing or of the wrong shape`);
          let applied = false;
          call(() => {
            applied = applySessionInput(w, input);
          });
          return { applied };
        }
        throw new RequestError("bad-request", `unknown message ${m.type}`);
      }
    }
  }

  function onInput(m: Msg): void {
    // Copy mode only: the command into the image, then (autoStep) the steps it asks for
    if (sab || disposed || dead || !world) return;
    const cmd = m.cmd;
    if (!(cmd instanceof ArrayBuffer) || cmd.byteLength < InputCommand.size) return;
    image.set(new Uint8Array(cmd, 0, InputCommand.size), SAB_CMD_OFFSET);
    stats.commands++;
    if (autoStep) advance();
  }

  function onFieldCommand(m: Msg): void {
    // Copy mode only: the page's per-frame targets into the image, for the next steps to latch
    if (sab || disposed || dead) return;
    const cmd = m.cmd;
    if (!(cmd instanceof ArrayBuffer) || cmd.byteLength < FieldCommand.size) return;
    image.set(new Uint8Array(cmd, 0, FieldCommand.size), SAB_FIELD_CMD_OFFSET);
  }

  port.onmessage = (ev) => {
    const m = ev.data as Msg;
    if (!m || typeof m !== "object" || typeof m.type !== "string") return;
    // Not through the queue, where it would wait for the start it is meant for
    if (m.type === "line-busy") {
      lineBusyUntilMs = performance.now() + LINE_BUSY_MS;
      return;
    }
    queue = queue.then(async () => {
      if (m.type === "input") {
        try {
          onInput(m);
        } catch {
          // fatal() has told the page
        }
        // Copy mode: the page sends the next command only now (after this one's frame)
        if (!sab) post({ type: "taken" });
        return;
      }
      if (m.type === "field") {
        onFieldCommand(m);
        return;
      }
      const id = m.id;
      try {
        const out = await handle(m);
        post(m.type === "init" ? { type: "ready", id, ...(out as object) } : { type: "ack", id, ...(out as object) });
        if (m.type === "dispose") deps.close?.();
      } catch (err) {
        const kind: WorkerErrorKind = err instanceof RequestError ? err.kind : "world";
        post({ type: "error", id, kind, message: message(err) });
      }
    });
  };

  return {
    idle: () => queue.then(() => undefined),
    stats,
  };
}

// ---- inside a real dedicated worker: bind to `self`

{
  const g = globalThis as unknown as {
    WorkerGlobalScope?: abstract new () => unknown;
    close?: () => void;
  } & WorkerPortLike;
  if (typeof g.WorkerGlobalScope === "function" && globalThis instanceof g.WorkerGlobalScope) {
    createWasmWorkerCore(g, { close: () => g.close?.() });
    g.postMessage({ type: "note", note: "up" satisfies SimStartNote });
  }
}
