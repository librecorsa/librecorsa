/**
 * The page's side of the WASM sim worker (wasm-sim-worker.ts): one `SimSharedBuffer` (abi.ts) the HUD
 * (SabHudRuntime), the renderer (V4RenderBridge) and the FFB writer read, exactly as they read the sidecar's.
 *
 * Shared mode (cross-origin isolated, `SharedArrayBuffer` there): the buffer is a 23,808-byte SharedArrayBuffer the
 * worker writes into; `sendInput()` writes an InputCommand into it and wakes the worker (`Atomics.notify`), and
 * allocates nothing.
 * Copy mode: the buffer is a plain ArrayBuffer; `sendInput()` posts the 128-byte command (one reused transmit buffer,
 * cloned by postMessage) and each `frame` the worker answers with is copied into the back slots and published here.
 * One command is out at a time: until the worker says `taken`, the next ones are folded into one, so a sim slower than
 * real time never builds a queue of them (and the car never answers later and later).
 *
 * Control calls (`loadTrack`, `applySetup`, `registerCarConfigJson`, `spawnCar`, `setWaterMm`, `initTrackEvolution`, `sessionInput`, `v4Coverage`, `step`, `stateHash`) are request / answer
 * messages; the track's collider buffers go to the worker as a structured copy and are encoded to LCTG / LCTW there,
 * off the page's thread. A worker crash, a `fatal`, or a build of
 * another ABI latches `failed`: every waiting and later call rejects with it, and `sendInput()` returns false.
 *
 * No DOM: the worker comes from an injectable factory (`new Worker(...)` by default).
 */
import {
  BACKEND_MODE,
  EXPECTED_ABI_SHA256,
  FieldCommand,
  FieldCommandView,
  FieldFrame,
  HudFrame,
  INPUT_FLAG,
  InputCommand,
  InputCommandView,
  SAB_FIELD_CMD_OFFSET,
  SimSharedBufferView,
  TrackSectorFluxBuffer,
} from "./abi";
import type { ChassisSetup } from "../car-setup";
import type { TrackColliderBuffers, TrackWallBuffers } from "../f12026-car/TrackColliderQuery";
import { encodeChassisSetupWire } from "./setup-wire";
import type { SimStartNote, WasmSimWorldLike } from "./wasm-loader";
import type { V4SessionInput } from "./session-inputs";
import {
  FRAME_BYTES,
  FRAME_FFB_AT,
  FRAME_FFB_COUNT_AT,
  FRAME_FIELD_AT,
  FRAME_FLUX_AT,
  FRAME_HUD_AT,
  FRAME_POSES_AT,
  FRAME_POSES_BYTES,
  MAX_COMMAND_DT_S,
  type WorkerErrorKind,
  type WorkerInitOptions,
  type WorkerReady,
} from "./wasm-sim-worker";
import { noteV4GridCap, noteV4PhysicsRevision } from "../v4-realism";

/** What a V4 field world call returns: a number, text, a run of numbers (`ai_plan_limits`), or nothing */
export type FieldCallResult = number | string | Float32Array | Float64Array | null;

export type { WasmSimWorldLike, WorkerReady };

/** What the transport needs of a Worker (a real one, or a MessagePort in tests) */
export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror?: ((ev: unknown) => void) | null;
  onmessageerror?: ((ev: unknown) => void) | null;
  terminate(): void;
}

export interface WasmWorkerTransportOptions {
  /** Makes the worker (default: a module Worker running wasm-sim-worker.ts) */
  createWorker?: () => WorkerLike;
  /** Use a SharedArrayBuffer (default: `crossOriginIsolated` and `SharedArrayBuffer` both there) */
  shared?: boolean;
  /** Which build and how many threads (passed to the worker's `loadSimWasm`) */
  load?: WorkerInitOptions;
  /** Each command advances the sim by its `frame_dt_s` (default true); false: only `step()` moves it */
  autoStep?: boolean;
  /** Told what the start says of itself (`SimStartNote`) */
  onNote?: (note: SimStartNote) => void;
  /** Seconds of silence after which a start counts as stalled (default `START_SILENCE_S`) */
  startSilenceS?: number;
  /** The same before the worker's first word, while its script loads (default `SCRIPT_SILENCE_S`) */
  scriptSilenceS?: number;
  /**
   * The page's other files are coming in. A start is then not judged at all: on a slow line its script and files wait
   * their turn among megabytes of models, and each new try would throw away what had nearly arrived
   */
  lineBusy?: () => boolean;
}

/**
 * A worker that starts says each step it takes, and while it waits for a file, that it waits (wasm-loader.ts): one that
 * says nothing for this long (s) has a script or a glue file that never came, or stands still itself. Counted a second at
 * a time: a page busy for longer finds what the worker said in its queue before it counts on
 */
export const START_SILENCE_S = 15;

/**
 * And before its first word (s), while its own script loads. Longer than the 20 s for which Chrome holds a request back
 * behind an unanswered one for the same file (the script has one address, so a new worker asks for the same file), or
 * no later worker would ever get it; and a slow line may still be bringing it
 */
export const SCRIPT_SILENCE_S = 25;

/** An error the worker reported, or the crash that latched `failed` */
export class WasmWorkerError extends Error {
  constructor(
    readonly kind: WorkerErrorKind,
    message: string
  ) {
    super(message);
    this.name = "WasmWorkerError";
  }
}

export interface SpawnPose {
  x: number;
  y: number;
  z: number;
  yawRad: number;
  speedMs: number;
}

const CMD_SEQ_AT = InputCommand.f.seq.offset;
const CMD_DT_AT = InputCommand.f.frame_dt_s.offset;
const CMD_FOLDED_AT = InputCommand.f.folded_frames.offset;
const CMD_FLAGS_AT = InputCommand.f.flags.offset;
/** The flags that are a press, not a state: one in a command folded into a later one must still reach the sim */
const PRESS_FLAGS =
  INPUT_FLAG.SHIFT_UP | INPUT_FLAG.SHIFT_DOWN | INPUT_FLAG.NEUTRAL | INPUT_FLAG.SELECT_REVERSE | INPUT_FLAG.SELECT_FIRST | INPUT_FLAG.TOGGLE_AERO | INPUT_FLAG.OVERTAKE;
const FIELD_CMD_SEQ_AT = FieldCommand.f.seq.offset;
const FIELD_CMD_SEQ_END_AT = FieldCommand.f.seq_end.offset;
const FIELD_SEQ_AT = FieldFrame.f.seq.offset;
const FIELD_POSE_SEQ_AT = FieldFrame.f.pose_seq.offset;
const BACKEND_MODE_AT = HudFrame.f.backend_mode.offset;

function defaultWorker(): WorkerLike {
  return new Worker(new URL("./wasm-sim-worker.ts", import.meta.url), { type: "module", name: "lc-sim" }) as unknown as WorkerLike;
}

function canShare(): boolean {
  const g = globalThis as { crossOriginIsolated?: unknown };
  return g.crossOriginIsolated === true && typeof SharedArrayBuffer === "function";
}

interface Pending {
  resolve(v: Record<string, unknown>): void;
  reject(e: Error): void;
}

export class WasmWorkerTransport {
  /** The buffer the HUD, renderer and FFB writer read */
  readonly sab: SimSharedBufferView;
  readonly shared: boolean;
  readonly stats = { inputs: 0, frames: 0, ffbSamples: 0, ffbDropped: 0, folded: 0 };

  private readonly worker: WorkerLike;
  private readonly autoStep: boolean;
  private readonly load: WorkerInitOptions;
  private readonly cmdView: InputCommandView;
  /**
   * Shared mode: the last command written (its sequence, frame time and frames), and frame time counted twice to take
   * off the next. The worker takes only the newest command waiting (`takeLatestCommand`), so a command it had not taken
   * when the next is written would lose its frame time: it goes with the next instead (`sendInput`)
   */
  private lastCmdSeq = 0;
  private lastCmdDtS = 0;
  private lastCmdFolded = 1;
  private cmdDtOwedS = 0;
  private readonly u8: Uint8Array;
  private readonly dv: DataView;
  /** Copy mode: the 128-byte command posted each `sendInput()`, and its reused message */
  private readonly tx = new ArrayBuffer(InputCommand.size);
  private readonly txU8 = new Uint8Array(this.tx);
  private readonly inputMsg = { type: "input", cmd: this.tx };
  private readonly txDv = new DataView(this.tx);
  /** Copy mode: a command is with the worker (no `taken` yet); `held`: the transmit buffer has one waiting for it */
  private inFlight = false;
  private held = false;
  /** The page's per-frame targets for the AI cars (`FieldCommand`, in the buffer), and copy mode's reused message */
  private readonly fieldCmdView: FieldCommandView;
  private fieldCmdSeq = 0;
  /** The command's words (its `seq` and `seq_end` stored through `Atomics` when shared: the arrays between them) */
  private readonly fieldCmdWords: Uint32Array;
  private readonly fieldTx = new ArrayBuffer(FieldCommand.size);
  private readonly fieldTxU8 = new Uint8Array(this.fieldTx);
  private readonly fieldMsg = { type: "field", cmd: this.fieldTx };
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private readyInfo: WorkerReady | null = null;
  private initPromise: Promise<WorkerReady> | null = null;
  private failure: WasmWorkerError | null = null;
  private disposed = false;
  private readonly onNote: ((note: SimStartNote) => void) | undefined;
  private readonly startSilenceS: number;
  private readonly scriptSilenceS: number;
  private readonly lineBusy: (() => boolean) | undefined;
  /** Seconds since the starting worker was heard, and the count's timer (`watchStart`) */
  private silentS = 0;
  private spoke = false;
  private watch: ReturnType<typeof setTimeout> | undefined;

  constructor(opts: WasmWorkerTransportOptions = {}) {
    this.shared = opts.shared ?? canShare();
    this.sab = SimSharedBufferView.create(this.shared);
    this.u8 = new Uint8Array(this.sab.buffer);
    this.dv = this.sab.view;
    this.cmdView = new InputCommandView(this.sab.view, this.sab.cmdOffset(0));
    this.fieldCmdView = new FieldCommandView(this.sab.view, SAB_FIELD_CMD_OFFSET);
    this.fieldCmdWords = new Uint32Array(this.sab.buffer, SAB_FIELD_CMD_OFFSET, FieldCommand.size / 4);
    this.autoStep = opts.autoStep ?? true;
    this.load = opts.load ?? {};
    this.onNote = opts.onNote;
    this.startSilenceS = opts.startSilenceS ?? START_SILENCE_S;
    this.scriptSilenceS = opts.scriptSilenceS ?? SCRIPT_SILENCE_S;
    this.lineBusy = opts.lineBusy;
    this.worker = (opts.createWorker ?? defaultWorker)();
    this.worker.onmessage = (ev) => this.onMessage(ev.data);
    this.worker.onerror = (ev) => this.fail(new WasmWorkerError("crash", `worker error: ${describe(ev)}`));
    this.worker.onmessageerror = () => this.fail(new WasmWorkerError("crash", "worker message could not be read"));
  }

  /** Set once the worker crashed, reported a fatal error, or runs another ABI */
  get failed(): WasmWorkerError | null {
    return this.failure;
  }

  /** What the worker reported at `init()` (null before) */
  get ready(): WorkerReady | null {
    return this.readyInfo;
  }

  /**
   * Loads the build and builds the world; rejects (and latches `failed`) on another ABI or no world, and as `stalled` when
   * the worker says nothing for `START_SILENCE_S` (`SCRIPT_SILENCE_S` before its first word)
   */
  init(): Promise<WorkerReady> {
    if (!this.initPromise) {
      this.watchStart();
      this.initPromise = this.request("init", { sab: this.shared ? this.sab.buffer : null, load: this.load, autoStep: this.autoStep }).then(
        (r) => {
          const ready = r as unknown as WorkerReady;
          if (ready.abiSha256 !== EXPECTED_ABI_SHA256) {
            const err = new WasmWorkerError("abi-mismatch", `worker runs ABI ${ready.abiSha256}, expected ${EXPECTED_ABI_SHA256}`);
            this.fail(err);
            throw err;
          }
          if (ready.useSab !== this.shared) {
            const err = new WasmWorkerError("bad-request", `worker took ${ready.useSab ? "a shared" : "no shared"} buffer`);
            this.fail(err);
            throw err;
          }
          this.readyInfo = ready;
          clearTimeout(this.watch);
          // The room's physics revision and active grid cap from now on: this build's own (v4-realism.ts)
          noteV4PhysicsRevision(ready.physicsRevision);
          noteV4GridCap(ready.gridCap);
          return ready;
        },
        (err: unknown) => {
          // A worker that can't start is not coming back
          const e = err instanceof WasmWorkerError ? err : new WasmWorkerError("world", String(err));
          this.fail(e);
          throw e;
        }
      );
    }
    return this.initPromise;
  }

  /**
   * Hot path: the next InputCommand, written by `write` into the buffer's next command slot. Shared mode: committed
   * and the worker woken, no allocation. Copy mode: posted (128 bytes). False when the transport has failed, is
   * disposed or isn't ready
   */
  sendInput(write: (cmd: InputCommandView) => void): boolean {
    if (this.failure || this.disposed || !this.readyInfo) return false;
    const sab = this.sab;
    const at = sab.cmdOffset(sab.nextCommandSlot());
    this.cmdView.base = at;
    write(this.cmdView);
    const seq = (sab.load("cmd_write_seq") + 1) >>> 0;
    this.dv.setUint32(at + CMD_SEQ_AT, seq, true);
    let carried = 0;
    if (this.shared) {
      // The last command not taken yet: the worker will take this one in its place, so this one carries its frame time
      // (up to what the worker steps for one command). Anything counted twice before comes off first
      const raw = this.dv.getFloat64(at + CMD_DT_AT, true);
      const own = Number.isFinite(raw) && raw > 0 ? raw : 0;
      const unread = this.lastCmdSeq !== 0 && ((sab.load("cmd_read_seq") - this.lastCmdSeq) | 0) < 0;
      carried = unread ? this.lastCmdDtS : 0;
      let dt = own + carried;
      const owed = Math.min(this.cmdDtOwedS, dt);
      dt -= owed;
      this.cmdDtOwedS -= owed;
      dt = Math.min(dt, MAX_COMMAND_DT_S);
      const folded = unread ? this.lastCmdFolded + 1 : 1;
      this.dv.setFloat64(at + CMD_DT_AT, dt, true);
      this.dv.setUint32(at + CMD_FOLDED_AT, folded, true);
      this.lastCmdSeq = seq;
      this.lastCmdDtS = dt;
      this.lastCmdFolded = folded;
      if (unread) this.stats.folded++;
    }
    sab.commitCommand();
    // The worker took the last command between the look and the commit: its frame time went twice, owed by the next
    if (carried > 0 && (sab.load("cmd_read_seq") >>> 0) === ((seq - 1) >>> 0)) this.cmdDtOwedS += carried;
    if (!this.shared) this.postCommand(at);
    this.stats.inputs++;
    return true;
  }

  /**
   * Copy mode: the command at `at` goes to the worker, or, while one is out, into the one waiting: the newest inputs,
   * every frame's time (up to what the worker steps for one command) and any press among them
   */
  private postCommand(at: number): void {
    const dv = this.txDv;
    const keptDt = this.held ? dv.getFloat64(CMD_DT_AT, true) : 0;
    const keptPresses = this.held ? dv.getUint32(CMD_FLAGS_AT, true) & PRESS_FLAGS : 0;
    const keptFrames = this.held ? Math.max(1, dv.getUint32(CMD_FOLDED_AT, true)) : 0;
    this.txU8.set(this.u8.subarray(at, at + InputCommand.size));
    if (this.held) {
      const raw = dv.getFloat64(CMD_DT_AT, true);
      dv.setFloat64(CMD_DT_AT, Math.min(keptDt + (Number.isFinite(raw) && raw > 0 ? raw : 0), MAX_COMMAND_DT_S), true);
      dv.setUint32(CMD_FLAGS_AT, (dv.getUint32(CMD_FLAGS_AT, true) | keptPresses) >>> 0, true);
      dv.setUint32(CMD_FOLDED_AT, keptFrames + 1, true);
      this.stats.folded++;
    }
    this.held = this.inFlight;
    if (!this.held) this.flushCommand();
  }

  private flushCommand(): void {
    this.held = false;
    this.inFlight = true;
    this.worker.postMessage(this.inputMsg);
  }

  /**
   * The track's ground and walls: their buffers posted to the worker as they are (the ground's are shared memory where
   * the page has it, so nothing is copied; else a structured copy), and handed to the sim there, so the page's thread
   * never builds a blob (over 200 MB on a big circuit)
   */
  async loadTrack(ground: TrackColliderBuffers, walls?: TrackWallBuffers | null): Promise<void> {
    await this.request("loadTrackBuffers", { ground, walls: walls ?? null });
  }

  /** A car's chassis setup, as LCS4 (setup-wire.ts) */
  async applySetup(carIdx: number, setup: Partial<ChassisSetup>): Promise<void> {
    const lcs4 = encodeChassisSetupWire(setup) as ArrayBuffer;
    await this.request("loadSetup", { carIdx, lcs4 }, [lcs4]);
  }

  /** A car's config JSON under `vehicleCode` (vehicle-codes.ts): a code with no built-in car needs it before `spawnCar` */
  async registerCarConfigJson(vehicleCode: number, json: string): Promise<void> {
    await this.request("registerCarConfig", { vehicleCode, json });
  }

  /** Car `carIdx`'s driver layer (v4-aids-serializer.ts); false when the build has none (nothing done) */
  async setDriverAids(carIdx: number, json: string): Promise<boolean> {
    const r = (await this.request("setDriverAids", { carIdx, json })) as { applied?: unknown };
    return r.applied === true;
  }

  async spawnCar(carIdx: number, vehicleCode: number, pose: SpawnPose): Promise<void> {
    await this.request("spawnCar", { carIdx, vehicleCode, x: pose.x, y: pose.y, z: pose.z, yawRad: pose.yawRad, speedMs: pose.speedMs });
  }

  /**
   * One of the V4 field's world calls by name (wasm-sim-worker.ts `FIELD_CALLS`): false when this build lacks it, the
   * call's number, text or numbers (`Float32Array`) result otherwise (null when it gives none)
   */
  async fieldCall(name: string, args: readonly (number | string | Float64Array)[]): Promise<{ applied: boolean; result: FieldCallResult }> {
    const out = (await this.request("fieldCall", { name, args: [...args] })) as { applied?: boolean; result?: FieldCallResult };
    return { applied: out.applied === true, result: out.result ?? null };
  }

  async setWaterMm(waterMm: number): Promise<void> {
    await this.request("setWaterMm", { waterMm });
  }

  /** One of the session's inputs (session-inputs.ts); false when this build has no entry point for it (nothing done) */
  async sessionInput(input: V4SessionInput): Promise<boolean> {
    const { type, ...body } = input;
    const r = (await this.request(type, body)) as { applied?: unknown };
    return r.applied === true;
  }

  /** Which V4 parts car `carIdx` runs (`v4_coverage_json`'s object); null on a build without the readout */
  async v4Coverage(carIdx: number): Promise<Record<string, unknown> | null> {
    const r = (await this.request("v4Coverage", { carIdx })) as { coverage?: unknown };
    return r.coverage !== null && typeof r.coverage === "object" ? (r.coverage as Record<string, unknown>) : null;
  }

  /** The live track evolution: a lap of `trackLengthM`, the road at `baseTrackTempC` (°C); 64 sectors into the flux */
  async initTrackEvolution(trackLengthM: number, baseTrackTempC: number): Promise<void> {
    await this.request("initTrackEvolution", { trackLengthM, baseTrackTempC });
  }

  /** `steps` fixed steps with the newest command, in lockstep (resolves after the results are in the buffer); the HUD's `tick_seq` */
  async step(steps: number): Promise<number> {
    const r = await this.request("step", { steps });
    return r.tickSeq as number;
  }

  /** The world's state SHA-256 (hex) */
  async stateHash(): Promise<string> {
    const r = await this.request("stateHash", {});
    return r.hex as string;
  }

  /**
   * Stops the sim: a zero-force FFB sample, the world freed, the worker ended. Never throws, also after a crash
   */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    try {
      if (!this.failure && this.initPromise) await this.request("dispose", {}, undefined, true);
    } catch {
      // Ending anyway
    }
    // Copy mode keeps its own ring; shared mode the worker pushed into the shared one (pushed here too when it can't)
    if (!this.shared || this.failure || !this.initPromise) this.pushFfb(0);
    clearTimeout(this.watch);
    this.rejectAll(new WasmWorkerError("disposed", "disposed"));
    try {
      this.worker.terminate();
    } catch {
      // Already gone
    }
    this.worker.onmessage = null;
  }

  // ---- internals

  private request(type: string, body: Record<string, unknown>, transfer?: Transferable[], duringDispose = false): Promise<Record<string, unknown>> {
    if (this.failure) return Promise.reject(this.failure);
    if (this.disposed && !duringDispose) return Promise.reject(new WasmWorkerError("disposed", "disposed"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.worker.postMessage({ type, id, ...body }, transfer);
      } catch (err) {
        this.pending.delete(id);
        reject(new WasmWorkerError("bad-request", err instanceof Error ? err.message : String(err)));
      }
    });
  }

  private onMessage(data: unknown): void {
    const m = data as { type?: string; id?: number; kind?: WorkerErrorKind; message?: string; tickSeq?: number; bytes?: unknown };
    if (!m || typeof m !== "object") return;
    this.silentS = 0;
    this.spoke = true;
    switch (m.type) {
      case "note":
        this.onNote?.((m as { note: SimStartNote }).note);
        return;
      case "frame":
        if (m.bytes instanceof ArrayBuffer) this.applyFrame(m.bytes);
        return;
      case "taken":
        this.inFlight = false;
        if (this.held && !this.failure && !this.disposed) this.flushCommand();
        return;
      case "fatal":
        this.fail(new WasmWorkerError(m.kind ?? "crash", m.message ?? "sim world failed"));
        return;
      case "ready":
      case "ack":
      case "error": {
        const p = typeof m.id === "number" ? this.pending.get(m.id) : undefined;
        if (!p) return;
        this.pending.delete(m.id!);
        if (m.type === "error") p.reject(new WasmWorkerError(m.kind ?? "world", m.message ?? "worker error"));
        else p.resolve(m as Record<string, unknown>);
        return;
      }
    }
  }

  /**
   * The AI cars' per-frame targets (`FieldCommand`): `write` fills the arrays, then `seq_end` is written equal to the
   * new `seq` (the world latches only a whole, new one at its next step batch). Shared mode: in the buffer, no
   * allocation. Copy mode: posted (192 bytes). False when the transport has failed, is disposed or isn't ready
   */
  writeFieldCommand(write: (cmd: FieldCommandView) => void): boolean {
    if (this.failure || this.disposed || !this.readyInfo) return false;
    // (0 is "none yet" to the world: the sequence skips it when it wraps)
    const seq = (this.fieldCmdSeq = (this.fieldCmdSeq + 1) >>> 0 || 1);
    const words = this.fieldCmdWords;
    if (this.shared) Atomics.store(words, FIELD_CMD_SEQ_AT >> 2, seq);
    else words[FIELD_CMD_SEQ_AT >> 2] = seq;
    write(this.fieldCmdView);
    if (this.shared) Atomics.store(words, FIELD_CMD_SEQ_END_AT >> 2, seq);
    else words[FIELD_CMD_SEQ_END_AT >> 2] = seq;
    if (!this.shared) {
      this.fieldTxU8.set(this.u8.subarray(SAB_FIELD_CMD_OFFSET, SAB_FIELD_CMD_OFFSET + FieldCommand.size));
      this.worker.postMessage(this.fieldMsg);
    }
    return true;
  }

  /** Copy mode: a `frame` into the back slots, then published (as the sidecar's frames are) */
  private applyFrame(buf: ArrayBuffer): void {
    if (this.shared || this.disposed || buf.byteLength !== FRAME_BYTES) return;
    const src = new Uint8Array(buf);
    const sab = this.sab;
    let slot = sab.backSlot("pose");
    this.u8.set(src.subarray(FRAME_POSES_AT, FRAME_POSES_AT + FRAME_POSES_BYTES), sab.poseOffset(slot, 0));
    const poseSeq = sab.publish("pose", slot);
    slot = sab.backSlot("field");
    const fieldAt = sab.fieldOffset(slot);
    this.u8.set(src.subarray(FRAME_FIELD_AT, FRAME_FIELD_AT + FieldFrame.size), fieldAt);
    this.dv.setUint32(fieldAt + FIELD_SEQ_AT, (sab.load("field_seq") + 1) >>> 0, true);
    this.dv.setUint32(fieldAt + FIELD_POSE_SEQ_AT, poseSeq >>> 0, true);
    sab.publish("field", slot);
    slot = sab.backSlot("flux");
    this.u8.set(src.subarray(FRAME_FLUX_AT, FRAME_FLUX_AT + TrackSectorFluxBuffer.size), sab.fluxOffset(slot));
    sab.publish("flux", slot);
    slot = sab.backSlot("hud");
    const at = sab.hudOffset(slot);
    this.u8.set(src.subarray(FRAME_HUD_AT, FRAME_HUD_AT + HudFrame.size), at);
    // The worker stamps it; a frame from elsewhere still says which backend
    const mode = this.dv.getUint32(at + BACKEND_MODE_AT, true);
    if (mode !== BACKEND_MODE.WASM_MT && mode !== BACKEND_MODE.WASM_ST) this.dv.setUint32(at + BACKEND_MODE_AT, BACKEND_MODE.WASM_ST, true);
    sab.publish("hud", slot);
    const fdv = new DataView(buf);
    const n = Math.min(fdv.getUint32(FRAME_FFB_COUNT_AT, true), (FRAME_BYTES - FRAME_FFB_AT) / 4);
    for (let k = 0; k < n; k++) this.pushFfb(fdv.getFloat32(FRAME_FFB_AT + k * 4, true));
    this.stats.frames++;
  }

  private pushFfb(sample: number): void {
    if (this.sab.ffbPush(sample)) this.stats.ffbSamples++;
    else this.stats.ffbDropped++;
  }

  /** Counts the starting worker's silence until `init` has its answer, but for the seconds in which the line is busy */
  private watchStart(): void {
    this.watch = setTimeout(() => {
      this.watch = undefined;
      if (this.failure || this.readyInfo) return;
      if (this.lineBusy?.()) {
        this.worker.postMessage({ type: "line-busy" });
        this.watchStart();
      } else if (++this.silentS >= (this.spoke ? this.startSilenceS : this.scriptSilenceS)) this.fail(new WasmWorkerError("stalled", `nothing from the sim's worker for ${this.silentS} s`));
      else this.watchStart();
    }, 1000);
  }

  private fail(err: WasmWorkerError): void {
    clearTimeout(this.watch);
    if (this.failure) return;
    this.failure = err;
    this.rejectAll(err);
  }

  private rejectAll(err: Error): void {
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const p of waiting) p.reject(err);
  }
}

function describe(ev: unknown): string {
  if (ev && typeof ev === "object" && "message" in ev) return String((ev as { message: unknown }).message);
  return String(ev);
}
