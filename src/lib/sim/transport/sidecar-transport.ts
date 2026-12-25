/**
 * The native sidecar's transport: one WebSocket to `ws://127.0.0.1:47826/sim` (lc-desktop), carrying the binary
 * frames of abi.ts (a 16-byte header, then struct images exactly as they sit in the shared buffer) into this page's
 * `SimSharedBuffer`. The HUD (SabHudRuntime), the renderer (V4RenderBridge) and the FFB writer then read that buffer
 * as they read the WASM sim's: they can't tell the two apart.
 *
 * Binary frames, sidecar to page (each copied into the section's back slot, then published):
 *   POSES  `n` CarPoseFrames (192 B each): the pose slot, cars past `n` zeroed (no VALID flag)
 *   HUD    one HudFrame (1536 B): the HUD slot, `backend_mode` set to NATIVE_SIDECAR
 *   FLUX   one TrackSectorFluxBuffer (2112 B): the flux slot
 *   FFB    f32 samples, oldest first: pushed into the FFB ring (dropped when it's full)
 *   FIELD  one FieldFrame (1216 B): the field slot, `seq` and `pose_seq` stamped here (the pose publish before it)
 * page to sidecar:
 *   INPUT  one InputCommand (128 B), 144 B on the wire, from a transmit buffer made once
 *   FIELD_CMD  one FieldCommand (192 B), 208 B on the wire: written into the shared buffer, then sent
 *
 * Text frames carry JSON for what isn't per frame:
 *   page    {type:"hello", abiSha256, abiVersion, wsFrameVersion, client}   on every open
 *   sidecar {type:"hello", abiSha256, abiVersion, ...}                      a mismatch closes for good (4400)
 *   page    {type:"loadTrack"|"loadCar", id, ...}  sidecar {type:"ack", id} or {type:"error", id, message}
 *   sidecar {type:"ffbStatus", nativeFfbActive, suppressWebHid, errorCode?}
 *   page    {type:"stop", zeroForce:true}                                   on dispose()
 *
 * Worker-safe: no DOM, no three.js; the WebSocket constructor and the timers can be injected (tests). The hot paths
 * (a binary frame in, `sendInput()` / `flushInput()` out) allocate only the one byte view an incoming message needs.
 */
import {
  ABI_VERSION,
  ABI_MAGIC,
  BACKEND_MODE,
  CarPoseFrame,
  EXPECTED_ABI_SHA256,
  FFB_RING_LEN,
  FieldCommand,
  FieldCommandView,
  FieldFrame,
  HudFrame,
  InputCommand,
  InputCommandView,
  MAX_GRID_CARS,
  SAB_CMD_SLOTS,
  SAB_FIELD_CMD_OFFSET,
  SimSharedBufferView,
  TrackSectorFluxBuffer,
  WS_FRAME_HEADER_BYTES,
  WS_FRAME_KIND,
  WS_FRAME_VERSION,
  type AbiBuffer,
} from "./abi";

/** lc-desktop's pinned address */
export const SIDECAR_PORT = 47826;
export const SIDECAR_URL = `ws://127.0.0.1:${SIDECAR_PORT}/sim`;
/** Close code for a sidecar built against another ABI (no reconnect) */
export const CLOSE_ABI_MISMATCH = 4400;

/** What this transport needs of a WebSocket (the browser's, a worker's, or a test's) */
export interface WebSocketLike {
  binaryType: string;
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: ArrayBuffer | string): void;
  close(code?: number, reason?: string): void;
}
export type WebSocketCtor = new (url: string) => WebSocketLike;
const WS_OPEN = 1;

export interface SidecarTimers {
  set(cb: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}
const realTimers: SidecarTimers = {
  set: (cb, ms) => setTimeout(cb, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface SidecarOptions {
  url?: string;
  /** The WebSocket constructor; `globalThis.WebSocket` unless given */
  WebSocket?: WebSocketCtor;
  /** The shared buffer to fill; a new one (shared when the page allows it) unless given */
  buffer?: SimSharedBufferView | AbiBuffer;
  timers?: SidecarTimers;
  /** Reconnects after a drop: `baseMs · 2^n`, at most `maxMs`, `maxAttempts` times in a row (unbounded unless given) */
  reconnect?: { baseMs?: number; maxMs?: number; maxAttempts?: number };
  /** The sidecar's hello must come this soon after the socket opens (ms) */
  helloTimeoutMs?: number;
  /** Called on dispose(), after the stop is sent: the place to zero a local force writer */
  onZeroForce?: () => void;
}

export interface SidecarHello {
  abiSha256: string;
  abiVersion: number;
  [k: string]: unknown;
}

export interface FfbStatus {
  nativeFfbActive: boolean;
  suppressWebHid: boolean;
  errorCode?: string;
  /** The rotation the desktop app set on the wheel for the car (deg), while it drives it with one set */
  rangeDeg?: number;
}

export type SidecarState = "idle" | "connecting" | "ready" | "reconnecting" | "closed" | "rejected";

export class SidecarAbiMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SidecarAbiMismatchError";
  }
}

/**
 * Windows reports a wheel the native side already holds as ERROR_BUSY (170, HRESULT 0x800700AA): WebHID on the
 * page must then stay off that device
 */
export function isWebHidBusyCode(code: unknown): boolean {
  if (typeof code !== "string" && typeof code !== "number") return false;
  const c = String(code).trim().toLowerCase();
  return c === "error_busy" || c === "0x800700aa" || c === "800700aa" || c === "170" || c === "0xaa" || c === "-2147024726";
}

/** The sidecar's hello checked against this build's ABI: null when it matches, else why not */
export function helloMismatch(hello: unknown, expectedSha256 = EXPECTED_ABI_SHA256): string | null {
  const h = hello as Partial<SidecarHello> | null;
  if (!h || typeof h !== "object") return "no hello";
  if (h.abiSha256 !== expectedSha256) return `sidecar ABI fingerprint ${String(h.abiSha256)}, this build ${expectedSha256}`;
  if (h.abiVersion !== ABI_VERSION) return `sidecar ABI version ${String(h.abiVersion)}, this build ${ABI_VERSION}`;
  return null;
}

const helloMessage = (): string =>
  JSON.stringify({ type: "hello", abiSha256: EXPECTED_ABI_SHA256, abiVersion: ABI_VERSION, wsFrameVersion: WS_FRAME_VERSION, client: "librecorsa-web" });

const STAGING_BYTES = WS_FRAME_HEADER_BYTES + CarPoseFrame.size * MAX_GRID_CARS;
const INPUT_WIRE_BYTES = WS_FRAME_HEADER_BYTES + InputCommand.size;
const BACKEND_MODE_AT = HudFrame.f.backend_mode.offset;
const CMD_SEQ_AT = InputCommand.f.seq.offset;
const FIELD_WIRE_BYTES = WS_FRAME_HEADER_BYTES + FieldCommand.size;
const FIELD_SEQ_AT = FieldFrame.f.seq.offset;
const FIELD_POSE_SEQ_AT = FieldFrame.f.pose_seq.offset;
const FIELD_CMD_SEQ_AT = FieldCommand.f.seq.offset;
const FIELD_CMD_SEQ_END_AT = FieldCommand.f.seq_end.offset;

export class SidecarTransport {
  readonly sab: SimSharedBufferView;
  readonly url: string;
  readonly stats = { opens: 0, framesIn: 0, poses: 0, hud: 0, flux: 0, ffbSamples: 0, ffbDropped: 0, badFrames: 0, earlyFrames: 0, inputsSent: 0, field: 0, fieldCmdsSent: 0 };

  private readonly Ctor: WebSocketCtor | undefined;
  private readonly timers: SidecarTimers;
  private readonly baseMs: number;
  private readonly maxMs: number;
  private readonly maxAttempts: number;
  private readonly helloTimeoutMs: number;
  private readonly onZeroForce: (() => void) | undefined;

  private ws: WebSocketLike | null = null;
  private stateNow: SidecarState = "idle";
  private attempts = 0;
  private retryTimer: unknown = null;
  private helloTimer: unknown = null;
  private disposed = false;
  private hello: SidecarHello | null = null;
  private ffb: FfbStatus = { nativeFfbActive: false, suppressWebHid: false };
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private readonly ffbListeners: ((s: FfbStatus) => void)[] = [];
  private readonly stateListeners: ((s: SidecarState) => void)[] = [];
  private readyWaiters: { resolve: (h: SidecarHello) => void; reject: (e: Error) => void }[] = [];

  // Made once: the hot paths' buffers and views
  private readonly shared: Uint8Array;
  private readonly sharedDv: DataView;
  private readonly staging = new Uint8Array(STAGING_BYTES);
  private readonly stagingDv = new DataView(this.staging.buffer);
  /** The staged payload as views of each length a frame can have: poses by car count, the HUD, the flux */
  private readonly poseViews: Uint8Array[] = [];
  private readonly hudView = this.staging.subarray(WS_FRAME_HEADER_BYTES, WS_FRAME_HEADER_BYTES + HudFrame.size);
  private readonly fluxView = this.staging.subarray(WS_FRAME_HEADER_BYTES, WS_FRAME_HEADER_BYTES + TrackSectorFluxBuffer.size);
  private readonly fieldView = this.staging.subarray(WS_FRAME_HEADER_BYTES, WS_FRAME_HEADER_BYTES + FieldFrame.size);
  private readonly fieldTx = new ArrayBuffer(FIELD_WIRE_BYTES);
  private readonly fieldTxU8 = new Uint8Array(this.fieldTx);
  private readonly fieldTxDv = new DataView(this.fieldTx);
  private fieldCmdView: FieldCommandView | null = null;
  private fieldCmdSeq = 0;
  private readonly tx = new ArrayBuffer(INPUT_WIRE_BYTES);
  private readonly txU8 = new Uint8Array(this.tx);
  private readonly txDv = new DataView(this.tx);
  private readonly cmdSlots: Uint8Array[] = [];
  private readonly cmdView: InputCommandView;
  private lastSentCmd = 0;

  constructor(opts: SidecarOptions = {}) {
    const b = opts.buffer;
    this.sab = b instanceof SimSharedBufferView ? b : b ? new SimSharedBufferView(b) : SimSharedBufferView.create();
    this.url = opts.url ?? SIDECAR_URL;
    this.Ctor = opts.WebSocket ?? (globalThis as { WebSocket?: WebSocketCtor }).WebSocket;
    this.timers = opts.timers ?? realTimers;
    this.baseMs = Math.max(1, opts.reconnect?.baseMs ?? 250);
    this.maxMs = Math.max(this.baseMs, opts.reconnect?.maxMs ?? 8000);
    this.maxAttempts = opts.reconnect?.maxAttempts ?? Infinity;
    this.helloTimeoutMs = opts.helloTimeoutMs ?? 3000;
    this.onZeroForce = opts.onZeroForce;
    this.shared = new Uint8Array(this.sab.buffer);
    this.sharedDv = this.sab.view;
    for (let n = 0; n <= MAX_GRID_CARS; n++) this.poseViews.push(this.staging.subarray(WS_FRAME_HEADER_BYTES, WS_FRAME_HEADER_BYTES + n * CarPoseFrame.size));
    for (let s = 0; s < SAB_CMD_SLOTS; s++) this.cmdSlots.push(this.shared.subarray(this.sab.cmdOffset(s), this.sab.cmdOffset(s) + InputCommand.size));
    this.cmdView = new InputCommandView(this.sab.view, this.sab.cmdOffset(0));
    this.lastSentCmd = this.sab.load("cmd_write_seq");
  }

  get state(): SidecarState {
    return this.stateNow;
  }

  /** The sidecar's hello once it has said it (null before) */
  get sidecarHello(): SidecarHello | null {
    return this.hello;
  }

  get ffbStatus(): Readonly<FfbStatus> {
    return this.ffb;
  }

  /** The native side holds the wheel (or Windows said it's busy): WebHID FFB must keep off it */
  isWebHidSuppressed(): boolean {
    return this.ffb.suppressWebHid || isWebHidBusyCode(this.ffb.errorCode);
  }

  onFfbStatus(listener: (s: FfbStatus) => void): () => void {
    this.ffbListeners.push(listener);
    return () => remove(this.ffbListeners, listener);
  }

  onStateChange(listener: (s: SidecarState) => void): () => void {
    this.stateListeners.push(listener);
    return () => remove(this.stateListeners, listener);
  }

  /**
   * Opens the socket (once; drops reconnect on their own). Resolves with the sidecar's hello once it matches this
   * build's ABI; rejects on a mismatch (`SidecarAbiMismatchError`), when the reconnects run out, or on dispose()
   */
  connect(): Promise<SidecarHello> {
    if (this.stateNow === "ready" && this.hello) return Promise.resolve(this.hello);
    if (this.disposed || this.stateNow === "rejected" || this.stateNow === "closed") return Promise.reject(new Error(`sidecar transport is ${this.stateNow}`));
    const p = new Promise<SidecarHello>((resolve, reject) => this.readyWaiters.push({ resolve, reject }));
    if (this.stateNow === "idle") this.open();
    return p;
  }

  /** Asks the sidecar to load a track (the body is lc-desktop's to define); resolves on its ack */
  loadTrack(body: Record<string, unknown>): Promise<unknown> {
    return this.request("loadTrack", body);
  }

  loadCar(body: Record<string, unknown>): Promise<unknown> {
    return this.request("loadCar", body);
  }

  /**
   * Any other text-frame request (`applySetup`, `registerCarConfig` `{vehicleCode, json}`, `spawnCar`, `setWaterMm`,
   * `initTrackEvolution` `{trackLengthM, baseTrackTempC}`, `step`, `stateHash`: v4-transport.ts sends them): `{...body, type, id}`, resolved with the sidecar's ack, rejected on its error
   */
  control(type: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.request(type, body) as Promise<Record<string, unknown>>;
  }

  /**
   * Writes the next InputCommand into the shared buffer (`write` fills it; `seq` is set here) and sends it. False
   * when the link is down: the command stays in the buffer but is not replayed once the link is back (stale input);
   * the next one written then goes
   */
  sendInput(write: (cmd: InputCommandView) => void): boolean {
    const sab = this.sab;
    const at = sab.cmdOffset(sab.nextCommandSlot());
    this.cmdView.base = at;
    write(this.cmdView);
    this.sharedDv.setUint32(at + CMD_SEQ_AT, (sab.load("cmd_write_seq") + 1) >>> 0, true);
    sab.commitCommand();
    return this.flushInput();
  }

  /**
   * Sends the newest InputCommand in the shared buffer when it hasn't gone yet (whoever wrote it). One 144-byte
   * binary message from the transmit buffer (a WebSocket copies what it sends, so the buffer is reused)
   */
  flushInput(): boolean {
    const ws = this.ws;
    if (this.stateNow !== "ready" || !ws || ws.readyState !== WS_OPEN) return false;
    const sab = this.sab;
    const w = sab.load("cmd_write_seq");
    if (w === this.lastSentCmd || w === 0) return false;
    const slot = sab.takeLatestCommand();
    const tx = this.txDv;
    tx.setUint32(0, ABI_MAGIC, true);
    tx.setUint16(4, ABI_VERSION, true);
    tx.setUint8(6, WS_FRAME_KIND.INPUT);
    tx.setUint8(7, WS_FRAME_VERSION);
    tx.setUint32(8, w, true);
    tx.setUint32(12, InputCommand.size, true);
    this.txU8.set(this.cmdSlots[slot], WS_FRAME_HEADER_BYTES);
    ws.send(this.tx);
    this.lastSentCmd = w;
    this.stats.inputsSent++;
    return true;
  }

  /**
   * Writes the next FieldCommand into the shared buffer (`write` fills it; `seq` and `seq_end` are set here, around
   * it, so a reader never takes half of one) and sends it as one FIELD_CMD frame. False when the link is down: the
   * command is not replayed later (the page writes the next one each frame)
   */
  sendFieldCommand(write: (cmd: FieldCommandView) => void): boolean {
    const dv = this.sharedDv;
    // (0 is "none yet" to the world: the sequence skips it when it wraps)
    const seq = (this.fieldCmdSeq = (this.fieldCmdSeq + 1) >>> 0 || 1);
    dv.setUint32(SAB_FIELD_CMD_OFFSET + FIELD_CMD_SEQ_AT, seq, true);
    write((this.fieldCmdView ??= new FieldCommandView(dv, SAB_FIELD_CMD_OFFSET)));
    dv.setUint32(SAB_FIELD_CMD_OFFSET + FIELD_CMD_SEQ_END_AT, seq, true);
    const ws = this.ws;
    if (this.stateNow !== "ready" || !ws || ws.readyState !== WS_OPEN) return false;
    const tx = this.fieldTxDv;
    tx.setUint32(0, ABI_MAGIC, true);
    tx.setUint16(4, ABI_VERSION, true);
    tx.setUint8(6, WS_FRAME_KIND.FIELD_CMD);
    tx.setUint8(7, WS_FRAME_VERSION);
    tx.setUint32(8, seq, true);
    tx.setUint32(12, FieldCommand.size, true);
    this.fieldTxU8.set(this.shared.subarray(SAB_FIELD_CMD_OFFSET, SAB_FIELD_CMD_OFFSET + FieldCommand.size), WS_FRAME_HEADER_BYTES);
    ws.send(this.fieldTx);
    this.stats.fieldCmdsSent++;
    return true;
  }

  /**
   * Closes for good: tells the sidecar to stop with zero force, closes the socket, queues a zero force sample (after
   * any still queued: the ring's read index is its consumer's) and calls `onZeroForce`. WebHID is no longer suppressed
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearTimers();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      if (ws.readyState === WS_OPEN) {
        try {
          ws.send(JSON.stringify({ type: "stop", zeroForce: true }));
        } catch {
          // closing anyway
        }
      }
      detach(ws);
      try {
        ws.close(1000, "dispose");
      } catch {
        // already closed
      }
    }
    this.zeroForce();
    this.onZeroForce?.();
    this.failAll(new Error("sidecar transport disposed"));
    this.setState("closed");
    this.resetFfbStatus();
  }

  // ---- the socket

  private open(): void {
    const Ctor = this.Ctor;
    if (!Ctor) {
      this.giveUp(new Error("no WebSocket in this context"));
      return;
    }
    this.setState(this.attempts > 0 ? "reconnecting" : "connecting");
    let ws: WebSocketLike;
    try {
      ws = new Ctor(this.url);
    } catch (err) {
      this.dropped(err instanceof Error ? err.message : String(err));
      return;
    }
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    ws.onopen = () => {
      this.stats.opens++;
      ws.send(helloMessage());
      this.helloTimer = this.timers.set(() => {
        this.helloTimer = null;
        if (this.ws === ws && this.stateNow !== "ready") ws.close(4408, "no hello");
      }, this.helloTimeoutMs);
    };
    ws.onmessage = (ev) => {
      const data = ev.data;
      if (data instanceof ArrayBuffer) this.onBinary(data);
      else if (typeof data === "string") this.onText(ws, data);
      else this.stats.badFrames++;
    };
    ws.onerror = () => {
      // onclose follows
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      detach(ws);
      this.dropped(`closed ${ev?.code ?? ""} ${ev?.reason ?? ""}`.trim());
    };
  }

  private dropped(why: string): void {
    if (this.helloTimer !== null) {
      this.timers.clear(this.helloTimer);
      this.helloTimer = null;
    }
    // No sidecar, no force: a wheel reading the ring must not hold the last one while the link is down. (WebHID stays
    // suppressed while reconnecting: the native side may still hold the wheel)
    if (this.stateNow === "ready") this.zeroForce();
    this.failPending(new Error(`sidecar connection ${why}`));
    if (this.disposed || this.stateNow === "rejected") return;
    if (this.attempts >= this.maxAttempts) {
      this.giveUp(new Error(`sidecar unreachable (${why})`));
      return;
    }
    const delay = Math.min(this.maxMs, this.baseMs * 2 ** Math.min(this.attempts, 30));
    this.attempts++;
    this.setState("reconnecting");
    this.retryTimer = this.timers.set(() => {
      this.retryTimer = null;
      if (!this.disposed) this.open();
    }, delay);
  }

  private giveUp(err: Error): void {
    this.clearTimers();
    for (const w of this.readyWaiters.splice(0)) w.reject(err);
    this.failPending(err);
    this.setState("closed");
    this.resetFfbStatus();
  }

  /** One zero sample after whatever is queued (counted as dropped when the ring is full) */
  private zeroForce(): void {
    if (this.sab.ffbPush(0)) this.stats.ffbSamples++;
    else this.stats.ffbDropped++;
  }

  /** Closed for good: nothing native holds the wheel any more, so WebHID may have it */
  private resetFfbStatus(): void {
    const was = this.ffb;
    if (!was.nativeFfbActive && !was.suppressWebHid && was.errorCode === undefined) return;
    this.ffb = { nativeFfbActive: false, suppressWebHid: false };
    for (const l of this.ffbListeners.slice()) l(this.ffb);
  }

  private onText(ws: WebSocketLike, text: string): void {
    let msg: { type?: unknown; id?: unknown; [k: string]: unknown };
    try {
      msg = JSON.parse(text);
    } catch {
      this.stats.badFrames++;
      return;
    }
    switch (msg.type) {
      case "hello": {
        const why = helloMismatch(msg);
        if (why) {
          this.setState("rejected");
          this.clearTimers();
          detach(ws);
          this.ws = null;
          ws.close(CLOSE_ABI_MISMATCH, "ABI mismatch");
          const err = new SidecarAbiMismatchError(why);
          for (const w of this.readyWaiters.splice(0)) w.reject(err);
          this.failPending(err);
          this.resetFfbStatus();
          return;
        }
        if (this.helloTimer !== null) {
          this.timers.clear(this.helloTimer);
          this.helloTimer = null;
        }
        this.hello = msg as SidecarHello;
        this.attempts = 0;
        // Commands written before the link (or while it was down) are not replayed: the next one goes
        this.lastSentCmd = this.sab.load("cmd_write_seq");
        this.setState("ready");
        for (const w of this.readyWaiters.splice(0)) w.resolve(this.hello);
        return;
      }
      case "ffbStatus": {
        const errorCode = msg.errorCode === undefined || msg.errorCode === null ? undefined : String(msg.errorCode);
        const rangeDeg = typeof msg.rangeDeg === "number" && Number.isFinite(msg.rangeDeg) && msg.rangeDeg > 0 ? msg.rangeDeg : undefined;
        this.ffb = {
          nativeFfbActive: msg.nativeFfbActive === true,
          suppressWebHid: msg.suppressWebHid === true,
          ...(errorCode !== undefined ? { errorCode } : {}),
          ...(rangeDeg !== undefined ? { rangeDeg } : {}),
        };
        for (const l of this.ffbListeners.slice()) l(this.ffb);
        return;
      }
      case "ack":
      case "error": {
        const id = typeof msg.id === "number" ? msg.id : -1;
        const p = this.pending.get(id);
        if (!p) return;
        this.pending.delete(id);
        if (msg.type === "ack") p.resolve(msg);
        else p.reject(new Error(typeof msg.message === "string" ? msg.message : "sidecar error"));
        return;
      }
      default:
        // Unknown lifecycle messages are the sidecar's newer ones: ignored
        return;
    }
  }

  private request(type: string, body: Record<string, unknown>): Promise<unknown> {
    const ws = this.ws;
    if (this.stateNow !== "ready" || !ws || ws.readyState !== WS_OPEN) return Promise.reject(new Error(`sidecar not ready (${this.stateNow})`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ ...body, type, id }));
    });
  }

  // ---- binary frames (the hot path: one byte view of the message, nothing else)

  private onBinary(msg: ArrayBuffer): void {
    if (this.stateNow !== "ready") {
      this.stats.earlyFrames++;
      return;
    }
    const total = msg.byteLength;
    if (total < WS_FRAME_HEADER_BYTES || total > STAGING_BYTES) {
      this.stats.badFrames++;
      return;
    }
    // ArrayBuffer has no copy into a typed array without a view of it: this is the one allocation
    this.staging.set(new Uint8Array(msg), 0);
    const h = this.stagingDv;
    if (h.getUint32(0, true) !== ABI_MAGIC || h.getUint16(4, true) !== ABI_VERSION || h.getUint8(7) !== WS_FRAME_VERSION) {
      this.stats.badFrames++;
      return;
    }
    const kind = h.getUint8(6);
    const len = h.getUint32(12, true);
    if (WS_FRAME_HEADER_BYTES + len !== total) {
      this.stats.badFrames++;
      return;
    }
    const sab = this.sab;
    switch (kind) {
      case WS_FRAME_KIND.POSES: {
        const n = len / CarPoseFrame.size;
        if (n !== (n | 0) || n < 1 || n > MAX_GRID_CARS) break;
        const slot = sab.backSlot("pose");
        const at = sab.poseOffset(slot, 0);
        this.shared.set(this.poseViews[n], at);
        // The slot held a frame two publishes old: the cars this one doesn't carry are not on the grid
        if (n < MAX_GRID_CARS) this.shared.fill(0, at + len, at + MAX_GRID_CARS * CarPoseFrame.size);
        sab.publish("pose", slot);
        this.stats.poses++;
        this.stats.framesIn++;
        return;
      }
      case WS_FRAME_KIND.HUD: {
        if (len !== HudFrame.size) break;
        const slot = sab.backSlot("hud");
        const at = sab.hudOffset(slot);
        this.shared.set(this.hudView, at);
        this.sharedDv.setUint32(at + BACKEND_MODE_AT, BACKEND_MODE.NATIVE_SIDECAR, true);
        sab.publish("hud", slot);
        this.stats.hud++;
        this.stats.framesIn++;
        return;
      }
      case WS_FRAME_KIND.FLUX: {
        if (len !== TrackSectorFluxBuffer.size) break;
        const slot = sab.backSlot("flux");
        this.shared.set(this.fluxView, sab.fluxOffset(slot));
        sab.publish("flux", slot);
        this.stats.flux++;
        this.stats.framesIn++;
        return;
      }
      case WS_FRAME_KIND.FIELD: {
        if (len !== FieldFrame.size) break;
        const slot = sab.backSlot("field");
        const at = sab.fieldOffset(slot);
        this.shared.set(this.fieldView, at);
        this.sharedDv.setUint32(at + FIELD_SEQ_AT, (sab.load("field_seq") + 1) >>> 0, true);
        this.sharedDv.setUint32(at + FIELD_POSE_SEQ_AT, sab.load("pose_seq") >>> 0, true);
        sab.publish("field", slot);
        this.stats.field++;
        this.stats.framesIn++;
        return;
      }
      case WS_FRAME_KIND.FFB: {
        const n = len / 4;
        if (n !== (n | 0) || n > FFB_RING_LEN) break;
        for (let k = 0; k < n; k++) {
          if (sab.ffbPush(h.getFloat32(WS_FRAME_HEADER_BYTES + k * 4, true))) this.stats.ffbSamples++;
          else this.stats.ffbDropped++;
        }
        this.stats.framesIn++;
        return;
      }
      default:
        // INPUT goes the other way; anything else is not a frame this ABI knows
        break;
    }
    this.stats.badFrames++;
  }

  // ---- bookkeeping

  private setState(s: SidecarState): void {
    if (this.stateNow === s) return;
    this.stateNow = s;
    for (const l of this.stateListeners.slice()) l(s);
  }

  private clearTimers(): void {
    if (this.retryTimer !== null) this.timers.clear(this.retryTimer);
    if (this.helloTimer !== null) this.timers.clear(this.helloTimer);
    this.retryTimer = null;
    this.helloTimer = null;
  }

  private failPending(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private failAll(err: Error): void {
    for (const w of this.readyWaiters.splice(0)) w.reject(err);
    this.failPending(err);
  }
}

function remove<T>(list: T[], item: T): void {
  const i = list.indexOf(item);
  if (i >= 0) list.splice(i, 1);
}

function detach(ws: WebSocketLike): void {
  ws.onopen = null;
  ws.onmessage = null;
  ws.onclose = null;
  ws.onerror = null;
}

export type SidecarProbe = { ok: true; hello: SidecarHello } | { ok: false; reason: string };

/**
 * Whether a sidecar answers at `url` with this build's ABI: opens a socket, trades hellos, closes. Never rejects
 */
export function probeSidecar(url = SIDECAR_URL, opts: { WebSocket?: WebSocketCtor; timeoutMs?: number; timers?: SidecarTimers } = {}): Promise<SidecarProbe> {
  const Ctor = opts.WebSocket ?? (globalThis as { WebSocket?: WebSocketCtor }).WebSocket;
  const timers = opts.timers ?? realTimers;
  if (!Ctor) return Promise.resolve({ ok: false, reason: "no WebSocket in this context" });
  return new Promise((resolve) => {
    let done = false;
    let ws: WebSocketLike | null = null;
    const finish = (r: SidecarProbe, code = 1000) => {
      if (done) return;
      done = true;
      timers.clear(timer);
      if (ws) {
        detach(ws);
        try {
          ws.close(code, r.ok ? "probe" : "probe failed");
        } catch {
          // closed
        }
      }
      resolve(r);
    };
    const timer = timers.set(() => finish({ ok: false, reason: "sidecar did not answer in time" }), opts.timeoutMs ?? 1500);
    try {
      ws = new Ctor(url);
    } catch (err) {
      finish({ ok: false, reason: err instanceof Error ? err.message : String(err) });
      return;
    }
    ws.binaryType = "arraybuffer";
    ws.onopen = () => ws?.send(helloMessage());
    ws.onerror = () => finish({ ok: false, reason: "sidecar unreachable" });
    ws.onclose = (ev) => finish({ ok: false, reason: `sidecar closed ${ev?.code ?? ""}`.trim() });
    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      let msg: unknown;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if ((msg as { type?: unknown }).type !== "hello") return;
      const why = helloMismatch(msg);
      if (why) finish({ ok: false, reason: why }, CLOSE_ABI_MISMATCH);
      else finish({ ok: true, hello: msg as SidecarHello });
    };
  });
}
