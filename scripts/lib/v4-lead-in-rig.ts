/**
 * A flying lap's lead-in as the page runs it, in node: /play's V4PlaySession and V4FieldLink on the real st build behind
 * the sim worker's core (copy transport), the session's car, the countdown (lead-in.ts) and its driven run-up
 * (lead-in-drive.ts), and `frame`, one driving frame of drive-session.ts's loop as far as the lead-in goes. For
 * verify-lead-in-drive.ts and scripts/physics/v4-lead-in.ts. `drawn: true` is the run-up of before: the car put down at
 * the flying lap's start and held there through the count.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import "three/webgpu";
import * as THREE from "three";
import { LeadIn } from "../../src/lib/sim/lead-in";
import { cornerSpeedMs, headingOf, LeadInDrive, leadInPlace, type LeadInPlace } from "../../src/lib/sim/lead-in-drive";
import { readPlayerLines } from "../../src/lib/sim/player-lines";
import { PLAYER_LINE_CIRCUITS } from "../../src/lib/sim/player-lines-circuits";
import { DEFAULT_PLAYER_SETTINGS } from "../../src/lib/settings/player-settings";
import { CarPoseFrame, HudFrame, MAX_GRID_CARS, SAB_HUD_OFFSET, SAB_POSES_OFFSET, SimSharedHeader } from "../../src/lib/sim/transport/abi";
import { detectWasmCapabilities } from "../../src/lib/sim/transport/wasm-loader";
import { createWasmWorkerCore, type WorkerPortLike } from "../../src/lib/sim/transport/wasm-sim-worker";
import { V4_PAD_STEER_DEFAULT } from "../../src/lib/input/v4-pad-steer";
import { serializeDriverAidsJson, serializeLiveControlsJson } from "../../src/lib/v4-aids-serializer";
import { aiTrackJson, fieldLine, V4FieldLink } from "../../src/lib/v4-field-link";
import { v4EnvironmentState } from "../../src/lib/v4-page-session";
import { V4PlaySession } from "../../src/lib/v4-session-adapter";
import type { ControlInputs, VehicleModelId } from "../../src/types/f1";
import { type Circuit, loadGlueFiles, startOf } from "../physics/lib/v4-headless";

interface World {
  step_500hz(img: Uint8Array, steps: number): number;
  disable_ai_driver(car: number): void;
}

/** The player's car as the sim has it at one step */
export interface CarState {
  t: number;
  s: number;
  x: number;
  y: number;
  z: number;
  speedKmh: number;
  throttle: number;
  brake: number;
  steer: number;
  gear: number;
  rollRad: number;
  pitchRad: number;
  fuelKg: number;
  ersMj: number;
  /** Each tyre's carcass and the mean of its tread (°C), FL FR RL RR */
  carcassC: number[];
  treadC: number[];
  suspM: number[];
  /** The worst wheel's distance past the track limits (m; 0 and under: inside) */
  offM: number;
  /** Seconds against a barrier */
  wallS: number;
}

function readState(img: Uint8Array): CarState {
  const dv = new DataView(img.buffer, img.byteOffset, img.byteLength);
  const p = SAB_POSES_OFFSET + dv.getUint32(SimSharedHeader.f.pose_front_idx.offset, true) * CarPoseFrame.size * MAX_GRID_CARS;
  const h = SAB_HUD_OFFSET + dv.getUint32(SimSharedHeader.f.hud_front_idx.offset, true) * HudFrame.size;
  const P = CarPoseFrame.f;
  const H = HudFrame.f;
  const hf = (off: number, i = 0) => dv.getFloat32(h + off + i * 4, true);
  return {
    t: dv.getFloat64(h + H.sim_time_s.offset, true),
    s: dv.getFloat32(p + P.track_s.offset, true),
    x: dv.getFloat64(p + P.pos.offset, true),
    y: dv.getFloat64(p + P.pos.offset + 8, true),
    z: dv.getFloat64(p + P.pos.offset + 16, true),
    speedKmh: dv.getFloat32(p + P.speed_kmh.offset, true),
    throttle: dv.getFloat32(p + P.throttle.offset, true),
    brake: dv.getFloat32(p + P.brake.offset, true),
    steer: hf(H.steer_norm.offset),
    gear: dv.getInt8(p + P.gear.offset),
    rollRad: hf(H.roll_rad.offset),
    pitchRad: hf(H.pitch_rad.offset),
    fuelKg: hf(H.fuel_kg.offset),
    ersMj: hf(H.ers_energy_j.offset) / 1e6,
    carcassC: [0, 1, 2, 3].map((i) => hf(H.tyre_carcass_temp_c.offset, i)),
    treadC: [0, 1, 2, 3].map((i) => (hf(H.tyre_bulk_temp_c.offset, i * 3) + hf(H.tyre_bulk_temp_c.offset, i * 3 + 1) + hf(H.tyre_bulk_temp_c.offset, i * 3 + 2)) / 3),
    suspM: [0, 1, 2, 3].map((i) => hf(H.susp_travel_m.offset, i)),
    offM: Math.max(...[0, 1, 2, 3].map((i) => hf(H.wheel_off_edge_m.offset, i))),
    wallS: hf(H.wall_contact_s.offset),
  };
}

/** The car's pedals and steering as the page's telemetry names them */
const pedalsOf = (s: CarState | null) => s && { throttle: s.throttle, brake: s.brake, steering: s.steer };

/** The players' lines the page fetches for a circuit (`loadPlayerLines`): V4's AI drives one where it is better on it */
function playerLinesOf(c: Circuit) {
  const file = path.resolve("public/racing-lines", `${c.id}.json`);
  return PLAYER_LINE_CIRCUITS.has(c.id) && existsSync(file) ? readPlayerLines(JSON.parse(readFileSync(file, "utf8")), c.track) : null;
}

const ST_CAPS = detectWasmCapabilities({ crossOriginIsolated: false, SharedArrayBuffer, Atomics, validate: (b) => WebAssembly.validate(b), hardwareConcurrency: 8 });

export interface RigOptions {
  /** The run-up of before: held at the start, not driven */
  drawn?: boolean;
  manualGears?: boolean;
}

export async function startLeadInRig(c: Circuit, vehicle: VehicleModelId, opts: RigOptions = {}) {
  const drawn = opts.drawn === true;
  const { car, start } = startOf(c, vehicle, true);
  const { chassis, env } = start.session!;
  // In practice, as a player mostly has it: the session holds no energy limit (`sessionCar` takes a qualifying one)
  car.setEnergySession?.(false);
  const line = car.racingLineId ?? "f1";
  car.autoGearbox = opts.manualGears !== true;
  env.update(1 / 60, [car]);

  const glue = (await import(pathToFileURL(path.resolve(loadGlueFiles.js)).href)) as Record<string, (...a: never[]) => unknown> & { WasmSimWorld: new () => World };
  glue.initSync?.({ module: readFileSync(path.resolve(loadGlueFiles.wasm)) } as never);
  let image: Uint8Array | null = null;
  /** Told the car's state at the step the run-up's AI comes off it */
  let onHandBack: ((s: CarState) => void) | null = null;
  const channel = new MessageChannel();
  const core = createWasmWorkerCore(channel.port2 as unknown as WorkerPortLike, {
    loadOptions: {
      capabilities: ST_CAPS,
      threads: 1,
      importModule: async () => ({
        WasmSimWorld: function () {
          const world = new glue.WasmSimWorld();
          const step = world.step_500hz.bind(world);
          const disable = world.disable_ai_driver.bind(world);
          world.step_500hz = (img, n) => {
            image = img;
            return step(img, n);
          };
          world.disable_ai_driver = (i) => {
            if (i === 0 && image) onHandBack?.(readState(image));
            disable(i);
          };
          return world;
        } as unknown as new () => never,
        abi_total_bytes: () => glue.abi_total_bytes() as number,
        abi_layout_fingerprint_hex: () => glue.abi_layout_fingerprint_hex() as string,
        hasThreads: () => glue.wasm_has_threads() as boolean,
        default: async () => undefined,
      }),
    },
    close: () => channel.port2.close(),
  });
  const worker = {
    onmessage: null as null | ((ev: { data: unknown }) => void),
    onerror: null,
    postMessage: (m: unknown, transfer?: Transferable[]) => channel.port1.postMessage(m, transfer as never),
    terminate: () => channel.port1.close(),
  };
  channel.port1.on("message", (data) => worker.onmessage?.({ data }));
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise<void>((r) => setImmediate(r));
      await core.idle();
      await new Promise<void>((r) => setTimeout(r, 0));
    }
  };

  const warnings: string[] = [];
  const log = { info() {}, warn: (...a: unknown[]) => void warnings.push(a.map(String).join(" ")) };
  const at = { vehicle, own: null, chassis, position: car.worldPosition, quaternion: car.worldQuaternion, speedMs: 0 };
  const play = await V4PlaySession.start({
    search: "?sim=wasm-st",
    trackId: c.id,
    car: () => {
      at.speedMs = car.telemetry.speedMs;
      return at;
    },
    colliders: () => c.colliders,
    trackLine: () => c.track,
    baseTrackTempC: () => env.trackEvolution.baseTrackTempC,
    lapTrack: () => aiTrackJson(c.track),
    playerLine: () => fieldLine(c.track, line),
    session: {
      state: (out) => {
        car.v4SessionState!(out);
        v4EnvironmentState(out, env, true);
        return true;
      },
      damageLevel: () => "off",
      circuit: () => car.v4CircuitRules?.() ?? null,
      airDensity27: () => car.v4AirDensity27 ?? null,
    },
    log,
    startOptions: {
      env: { location: "https://librecorsa.org/play", capabilities: ST_CAPS },
      transportOptions: { wasm: { createWorker: () => worker as never, autoStep: true } },
    },
  });
  if (!play) throw new Error(`V4 did not start: ${warnings.join("; ")}`);
  const link = new V4FieldLink(() => play, c.track, log, Promise.resolve(playerLinesOf(c)));

  const leadIn = new LeadIn();
  const drive = new LeadInDrive();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  let tel: CarState | null = null;
  let clockMs = 1000;
  let aidsAi: boolean | null = null;
  let autopilot = false;
  let place: LeadInPlace | null = null;
  let fellBack = false;
  const st = car.getLiveTunerState?.();
  const syncAids = () => {
    const ai = drive.driving;
    if (!st || ai === aidsAi) return;
    aidsAi = ai;
    const settings = DEFAULT_PLAYER_SETTINGS;
    play.setLiveControls(serializeLiveControlsJson(st, st.v4Bias?.dialled === true));
    play.setDriverAids(
      serializeDriverAidsJson(vehicle, { keyboardTuning: settings.keyboardTuning, padTuning: settings.padTuning, gamepadAssist: car.gamepadAssistEnabled, assistPreset: car.assistPreset }, st, ai || car.autoGearbox, ai || car.autoGearbox || car.autoClutch, V4_PAD_STEER_DEFAULT, null)
    );
  };

  /** One driving frame `dtS` long with the player's `inputs`; true on the frame the countdown reaches GO */
  const frame = async (dtS: number, inputs: Partial<ControlInputs> = {}, dtSim = dtS): Promise<boolean> => {
    const driven = drive.driving;
    const go = leadIn.update(driven ? drive.elapsedS(play) : play.carPoseLive ? dtS : 0);
    if (go && driven) drive.go(pedalsOf(tel));
    const held = leadIn.active && (drive.phase === "arming" || (drive.phase === "off" && play.carPoseLive));
    const carDtS = held ? 0 : go && !driven ? leadIn.driverDtS : dtSim;
    syncAids();
    const sent = drive.inputs(inputs, pedalsOf(tel), leadIn.driverShare) ?? (leadIn.active ? {} : inputs);
    play.frame(sent, carDtS, (clockMs += 1000 * dtS));
    if (!drive.driving || play.spawnSettled) {
      link.drivePlayer(
        drive.driving ? { vehicle, line, coolDownCapMs: null, capMs: drive.capMs } : autopilot ? { vehicle, line, coolDownCapMs: null } : null,
        play.spawns
      );
    }
    if (drive.frame(play, link, dtS) === "failed") fellBack = true;
    env.update(carDtS, [car]);
    await settle();
    play.controller.sabHud?.poll();
    play.drawnPose(pos, quat);
    tel = play.carPoseLive && image ? readState(image) : tel;
    return go;
  };

  /** The countdown for the car just put down rolling, as drive-session.ts's `startLeadIn` */
  const startLeadIn = (corner = false) => {
    const startS = car.sMeters;
    const speedMs = Math.abs(car.telemetry.speedMs);
    const today = { x: car.worldPosition.x, z: car.worldPosition.z, yawRad: headingOf(car.worldQuaternion), speedMs, s: startS };
    let aiMs = speedMs;
    if (drawn) place = null;
    else {
      const driven = { vehicleId: vehicle, racingLineId: line };
      aiMs = corner ? cornerSpeedMs(c.track, driven, startS, speedMs) : speedMs;
      place = leadInPlace(c.track, driven, startS, aiMs);
      car.restorePose!({ ...place, keepLap: true });
    }
    play.respawn();
    leadIn.start();
    if (!drawn) drive.start(aiMs);
    return { today, place };
  };
  /** A flying lap's put-down (`putDownFlying`) */
  const putDown = () => {
    leadIn.reset();
    drive.stop();
    autopilot = false;
    car.resetToStartGrid(true);
    return startLeadIn();
  };
  /** A corner practised (`practiseCorner`) */
  const putCorner = (turn: number) => {
    leadIn.reset();
    drive.stop();
    autopilot = false;
    car.teleportToTurn(turn);
    return startLeadIn(true);
  };

  return {
    car,
    play,
    link,
    leadIn,
    drive,
    env,
    frame,
    putDown,
    putCorner,
    warnings,
    get tel() {
      return tel;
    },
    get fellBack() {
      return fellBack;
    },
    get place() {
      return place;
    },
    onHandBack(fn: ((s: CarState) => void) | null): void {
      onHandBack = fn;
    },
    /** V4's AI driver on the car (or off it): asked with the car held, so it takes it where it is */
    async setAutopilot(on: boolean): Promise<void> {
      autopilot = on;
      for (let i = 0; i < 400; i++) {
        await frame(1 / 60, {}, 0);
        if (link.drivesPlayer(play.spawns) === on) return;
      }
      throw new Error(`the AI driver was not ${on ? "put on" : "taken off"} the car: ${warnings.join("; ")}`);
    },
    async close(): Promise<void> {
      await play.dispose();
      channel.port1.close();
      channel.port2.close();
    },
  };
}

export type LeadInRig = Awaited<ReturnType<typeof startLeadInRig>>;
