/**
 * One V4 drive session for the page, start to finish: the sim transport (native sidecar or WASM worker, chosen by
 * `createV4SimTransport`, a `?sim=` override honoured), the HUD runtime over its shared buffer, the per-frame
 * coordinator (poses, track flux, HUD canvas), and the WebHID FFB hand-off to the native side.
 *
 *   const drive = new V4DriveController();
 *   await drive.start({ vehicle, search: location.search, renderer, webgpuKit, webHidFfb });
 *   await drive.loadTrack(...); await drive.applySetup(0, chassis);
 *   if (!isBuiltinVehicleCode(code)) await drive.registerCarConfigJson(code, json); await drive.spawnCar(0, code, pose);
 *   // each display frame: drive.sendInput(write); const t = drive.tick(now, renderer);
 *   await drive.dispose();
 *
 * Setups go through the car's own setup sheet (`clampChassisToCarSheet`) before the wire, so a field the car has no
 * slider for (a V4 inerter on a kart) reaches the sim as 0.
 *
 * `?sim=` is read only from the `search` given: `sidecar`, `wasm-mt` and `wasm-st` name how V4 runs. Anything else
 * (`v4`, the TypeScript sim's `worker` and `main`, or nothing) lets the page choose. Nothing is stored.
 *
 * No DOM and no static three.js import: the track flux comes from the kit or a factory given, or is imported on
 * demand by `V4FrameCoordinator.create`.
 */
import type { CarTelemetry, VehicleModelId } from "@/types/f1";
import { SabHudRuntime, type HudScheduler } from "@/components/hud/sab-hud-source";
import { HudCanvasLayer, type Canvas2DLike } from "@/components/hud/hud-canvas-layer";
import { linkNativeFfbSuppression, type WebHidFfb } from "./input/webhid-ffb";
import type { ChassisSetup } from "./sim/car-setup";
import { clampChassisToCarSheet } from "./sim/setup-sheet";
import type { InputCommandView } from "./sim/transport/abi";
import type { V4SessionInput } from "./sim/transport/session-inputs";
import type { SimBackend, SimBackendEnv } from "./sim/transport/select-transport";
import type { FieldCallResult } from "./sim/transport/wasm-worker-transport";
import { createV4SimTransport, type FfbStatus, type SpawnPose, type V4SimTransport, type V4StartNote, type V4TrackLoad, type V4TransportOptions } from "./sim/transport/v4-transport";
import { V4FrameCoordinator, type TrackFluxFactory, type V4FrameTick } from "./render/v4-session-hook";
import type { TrackFluxOptions } from "./render/webgpu/track-flux";
import { noteSimBackend } from "./desktop/sim-backend";

/** A backend asked for by `?sim=`, or `auto`: the page chooses */
export type V4SimMode = SimBackend | "auto";

const SIM_MODES: Readonly<Record<string, V4SimMode>> = {
  v4: "auto",
  sidecar: "native-sidecar",
  "wasm-mt": "wasm-mt",
  "wasm-st": "wasm-st",
};

/** `?sim=` of a query string (`location.search`, with or without the `?`) as a V4 mode: `auto` unless it names a backend */
export function parseV4SimOverride(search?: string | null): V4SimMode {
  const value = new URLSearchParams(search ?? "").get("sim");
  return value !== null && Object.prototype.hasOwnProperty.call(SIM_MODES, value) ? SIM_MODES[value] : "auto";
}

export interface V4DriveStartOptions {
  /** The player's car: `applySetup` clamps to its sheet unless told another */
  vehicle: VehicleModelId;
  /** The page's query string: its `?sim=` names the backend */
  search?: string | null;
  /** What `selectSimBackend` reads (location, capabilities); an override from `search` takes the place of its own */
  env?: V4TransportOptions["env"];
  /** For `createV4SimTransport` (sidecar socket and timers, the WASM worker); `env` is set from the two above */
  transportOptions?: Omit<V4TransportOptions, "env" | "onStart" | "abandoned" | "lineBusy">;
  /** Told each step of the sim's start (`V4StartNote`) */
  onStart?: (note: V4StartNote) => void;
  /** Whoever starts it has gone meanwhile: a start that stood still is not tried again */
  abandoned?: () => boolean;
  /** The page's other files are coming in: the start is not judged meanwhile */
  lineBusy?: () => boolean;
  /** The WebGPU kit: its `createTrackFlux` makes the track flux */
  webgpuKit?: { createTrackFlux: TrackFluxFactory } | null;
  /** Makes the track flux when there is no kit */
  createTrackFlux?: TrackFluxFactory | null;
  /** The renderer the track flux is made for (or the first `tick()` that passes one) */
  renderer?: unknown;
  trackFluxOpts?: TrackFluxOptions;
  /** A 2D context for the HUD canvas layer (none: no canvas layer) */
  canvasCtx?: Canvas2DLike | null;
  canvasWidth?: number;
  canvasHeight?: number;
  /** The WebHID FFB driver: kept off the wheel while the native sidecar holds it */
  webHidFfb?: Pick<WebHidFfb, "setNativeFfbSuppressed"> | null;
  /** For the HUD runtime: the telemetry its snapshot starts from, and its own frame loop (none by default: `tick()` polls it) */
  hudOptions?: { base?: CarTelemetry; scheduler?: HudScheduler | null };
}

export interface V4DriveStartResult {
  backend: SimBackend;
  backendMode: number;
  /** The backend's total grid cap (including the player), or null when unreported */
  gridCap: number | null;
  fallbackReason: string | undefined;
  /** The mode `search` asked for */
  requested: V4SimMode;
}

/** The racing line of the player's own car (`load_ai_line`'s id; 0 is the middle of the road, 1 the field's) */
export const PLAYER_LINE_ID = 2;

/** The fields a HUD snapshot starts from when no `hudOptions.base` is given */
const BASE_TELEMETRY = { speedKmh: 0, rpm: 0, gear: 0, throttle: 0, brake: 0, clutch: 0, steering: 0 } as unknown as CarTelemetry;

export class V4DriveController {
  private t: V4SimTransport | null = null;
  /**
   * The world has been asked to take an AI track, noted as it is asked (a field's link and the session's adapter both
   * send one): a second one forgets the field's lines (`load_ai_track_json`)
   */
  aiTrackAsked = false;
  /** The racing line of the player's car (`setPlayerLine`) */
  private playerLine: Float64Array | null = null;
  private coord: V4FrameCoordinator | null = null;
  private hud: SabHudRuntime | null = null;
  private hid: Pick<WebHidFfb, "setNativeFfbSuppressed"> | null = null;
  private unlinkHid: (() => void) | null = null;
  private car: VehicleModelId | null = null;
  private started = false;
  private isDisposed = false;
  /** What `tick()` returns once there is no coordinator: all false, rewritten in place */
  private readonly idleTick: V4FrameTick = { posesUpdated: false, fluxUpdated: false, hudUpdated: false, nowMs: 0 };

  get transport(): V4SimTransport | null {
    return this.t;
  }
  get coordinator(): V4FrameCoordinator | null {
    return this.coord;
  }
  get sabHud(): SabHudRuntime | null {
    return this.hud;
  }
  get backend(): SimBackend | null {
    return this.t?.backend ?? null;
  }
  get backendMode(): number | null {
    return this.t ? this.t.backendMode : null;
  }
  /** The backend's total grid cap (including the player), or null before start / when unreported */
  get gridCap(): number | null {
    return this.t?.gridCap ?? null;
  }
  get fallbackReason(): string | undefined {
    return this.t?.fallbackReason;
  }
  get failed(): string | null {
    return this.t?.failed ?? null;
  }
  get disposed(): boolean {
    return this.isDisposed;
  }
  /** The car `applySetup` clamps to by default */
  get vehicle(): VehicleModelId | null {
    return this.car;
  }

  /** Starts the session once; when a step fails, what was made is taken down before the error is passed on */
  async start(opts: V4DriveStartOptions): Promise<V4DriveStartResult> {
    if (this.isDisposed) throw new Error("V4DriveController: disposed");
    if (this.started) throw new Error("V4DriveController: already started");
    this.started = true;
    this.car = opts.vehicle;
    const requested = parseV4SimOverride(opts.search);
    const env: SimBackendEnv = { ...opts.env };
    if (requested !== "auto") env.override = requested;
    try {
      this.t = await createV4SimTransport({ ...opts.transportOptions, env, onStart: opts.onStart, lineBusy: opts.lineBusy, abandoned: () => this.isDisposed || opts.abandoned?.() === true });
      noteSimBackend(this.t.backend);
      if (this.isDisposed) throw new Error("V4DriveController: disposed while starting");
      const view = this.t.view;
      const hudOpts = opts.hudOptions ?? {};
      this.hud = new SabHudRuntime(view, hudOpts.base ?? BASE_TELEMETRY, { scheduler: hudOpts.scheduler ?? null });
      const hudCanvas = opts.canvasCtx ? new HudCanvasLayer(opts.canvasCtx, this.hud, opts.canvasWidth ?? 1280, opts.canvasHeight ?? 720) : null;
      this.coord = await V4FrameCoordinator.create({
        view,
        renderer: opts.renderer,
        webgpuKit: opts.webgpuKit ?? null,
        createTrackFlux: opts.createTrackFlux ?? null,
        trackFluxOptions: opts.trackFluxOpts,
        hud: this.hud,
        hudCanvas,
      });
      if (this.isDisposed) throw new Error("V4DriveController: disposed while starting");
      if (opts.webHidFfb) {
        this.hid = opts.webHidFfb;
        this.unlinkHid = linkNativeFfbSuppression(this.t, opts.webHidFfb);
      }
      if (this.hud && hudOpts.scheduler) this.hud.start();
      return { backend: this.t.backend, backendMode: this.t.backendMode, gridCap: this.t.gridCap ?? null, fallbackReason: this.t.fallbackReason, requested };
    } catch (err) {
      await this.teardown();
      throw err;
    }
  }

  /** Clamped to the car's setup sheet (`vehicle`, else the session's car) before the sim gets it */
  async applySetup(carIdx: number, setup: Partial<ChassisSetup>, vehicle?: VehicleModelId): Promise<void> {
    const t = this.live();
    const car = vehicle ?? this.car;
    if (!car) throw new Error("V4DriveController: no vehicle to clamp the setup to");
    await t.applySetup(carIdx, clampChassisToCarSheet(car, setup));
  }

  /** The control calls reject (never throw) before `start()` and after `dispose()` */
  async loadTrack(track: V4TrackLoad): Promise<void> {
    return this.live().loadTrack(track);
  }

  /** A car's config JSON under `vehicleCode` (vehicle-codes.ts): a code with no built-in car needs it before `spawnCar` */
  async registerCarConfigJson(vehicleCode: number, json: string): Promise<void> {
    return this.live().registerCarConfigJson(vehicleCode, json);
  }

  async spawnCar(carIdx: number, vehicleCode: number, pose: SpawnPose): Promise<void> {
    return this.live().spawnCar(carIdx, vehicleCode, pose);
  }

  /** Car `carIdx`'s driver layer (v4-aids-serializer.ts): false when the sim has none (nothing done) */
  async setDriverAids(carIdx: number, json: string): Promise<boolean> {
    return this.live().setDriverAids(carIdx, json);
  }

  async setWaterMm(waterMm: number): Promise<void> {
    return this.live().setWaterMm(waterMm);
  }

  /** One of the V4 field's world calls (v4-field-link.ts): `applied` false where the sim lacks it */
  async fieldCall(name: string, args: readonly (number | string | Float64Array)[]): Promise<{ applied: boolean; result: FieldCallResult }> {
    const t = this.live();
    if (name === "load_ai_track_json") this.aiTrackAsked = true;
    const done = t.fieldCall ? t.fieldCall(name, args) : { applied: false, result: null };
    // (it forgets the lines: the player's again, before a car is stepped on it)
    if (name === "load_ai_track_json" && this.playerLine) this.sendPlayerLine();
    return done;
  }

  /**
   * The racing line of the player's car (`fieldLine`, v4-field-link.ts): the road's rubber lies along it and its marbles
   * beside it, for a car no driver of the sim's has. Kept for every AI track the world is given; a sim without the call
   * has the rubber along the middle of the road
   */
  setPlayerLine(line: Float64Array): void {
    this.playerLine = line;
    if (this.aiTrackAsked) this.sendPlayerLine();
  }

  private sendPlayerLine(): void {
    const t = this.live();
    if (!t.fieldCall || !this.playerLine) return;
    void Promise.all([t.fieldCall("load_ai_line", [PLAYER_LINE_ID, this.playerLine]), t.fieldCall("set_road_line", [0, PLAYER_LINE_ID])]).catch(() => undefined);
  }

  /** The live track evolution after the track: its 64 sectors reach the flux the road reads */
  async initTrackEvolution(trackLengthM: number, baseTrackTempC: number): Promise<void> {
    return this.live().initTrackEvolution(trackLengthM, baseTrackTempC);
  }

  /** One of the session's inputs (session-inputs.ts); false when the sim has no entry point for it */
  async sessionInput(input: V4SessionInput): Promise<boolean> {
    return this.live().sessionInput(input);
  }

  /** Which V4 parts car `carIdx` runs (null without the readout) */
  async v4Coverage(carIdx: number): Promise<Record<string, unknown> | null> {
    return this.live().v4Coverage(carIdx);
  }

  async step(steps: number): Promise<number> {
    return this.live().step(steps);
  }

  async stateHash(): Promise<string> {
    return this.live().stateHash();
  }

  onFfbStatus(listener: (s: FfbStatus) => void): () => void {
    return this.t ? this.t.onFfbStatus(listener) : () => undefined;
  }

  /** Hot path: the next InputCommand (false before `start()`, after `dispose()`, or while the link is down) */
  sendInput(write: (cmd: InputCommandView) => void): boolean {
    const t = this.t;
    return t !== null && t.sendInput(write);
  }

  /** One display frame (the coordinator's `lastTick`, in place); all false before `start()` and after `dispose()` */
  tick(nowMs: number, renderer?: unknown): V4FrameTick {
    const c = this.coord;
    if (c !== null) return c.tick(nowMs, renderer);
    const idle = this.idleTick;
    idle.nowMs = nowMs;
    return idle;
  }

  /** Lets go of the wheel hand-off, the GPU resources and the sim (which zeroes its force); again: nothing */
  async dispose(): Promise<void> {
    if (this.isDisposed) return;
    this.isDisposed = true;
    await this.teardown();
  }

  private live(): V4SimTransport {
    if (!this.t) throw new Error(this.isDisposed ? "V4DriveController: disposed" : "V4DriveController: not started");
    return this.t;
  }

  private async teardown(): Promise<void> {
    const unlink = this.unlinkHid;
    const hid = this.hid;
    const coord = this.coord;
    const hud = this.hud;
    const t = this.t;
    this.unlinkHid = null;
    this.hid = null;
    this.coord = null;
    this.hud = null;
    this.t = null;
    if (unlink) {
      unlink();
      hid?.setNativeFfbSuppressed(false);
    }
    coord?.dispose();
    hud?.stop();
    if (t) await t.dispose();
  }
}
