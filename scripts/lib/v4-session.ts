/**
 * A V4 session as the page starts one, in node: `V4PlaySession` on the real st build behind the sim worker's core (copy
 * transport), with a car of the caller's as its car 0 (v4-page-race.ts: a race against AI cars; room-race-harness.ts:
 * a private room's host).
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import type * as THREE from "three";
import { carPhysics } from "../../src/lib/cars/f1-mod-physics";
import { carById, carOvertakingRules, type CarId } from "../../src/lib/cars/car-registry";
import { createVehicleSim } from "../../src/lib/cars/vehicle-models";
import { DEFAULT_PLAYER_SETTINGS } from "../../src/lib/settings/player-settings";
import type { DamageLevel } from "../../src/lib/sim/car-damage";
import { DEFAULT_CHASSIS_SETUP, type ChassisSetup } from "../../src/lib/sim/car-setup";
import { clampChassisToCarSheet } from "../../src/lib/sim/setup-sheet";
import type { SimulatorCar } from "../../src/lib/sim/simulator-car";
import { trackColliders } from "../../src/lib/sim/track-colliders";
import type { TrackEnvironment } from "../../src/lib/sim/track-environment";
import { detectWasmCapabilities, ST_GLUE } from "../../src/lib/sim/transport/wasm-loader";
import { createWasmWorkerCore } from "../../src/lib/sim/transport/wasm-sim-worker";
import type { BuiltTrackData } from "../../src/lib/track-data";
import type { CarTelemetry, VehicleModelId } from "../../src/types/f1";
import * as aids from "../../src/lib/v4-aids-serializer";
import { aiTrackJson } from "../../src/lib/v4-field-link";
import { V4PlaySession } from "../../src/lib/v4-session-adapter";

export const V4_WASM_DIR = path.resolve(process.env.LC_WASM_DIR ?? "public/wasm/st");
/** Whether the st build is here (scripts/build-wasm.sh); a check without it skips */
export const hasV4Wasm = (): boolean => existsSync(path.join(V4_WASM_DIR, "lc-sim-st_bg.wasm"));

type CoreArgs = Parameters<typeof createWasmWorkerCore>;

export const quietLog = { info() {}, warn() {} };

export interface V4SessionCar {
  car: SimulatorCar;
  vehicle: VehicleModelId;
  chassis: ChassisSetup;
}

/** The session's car on V4, as drive-session.ts makes it */
export function v4SessionCar(id: CarId, track: BuiltTrackData, root: THREE.Object3D): V4SessionCar {
  const def = carById(id);
  const vehicle = carPhysics(id);
  const car = createVehicleSim(vehicle, track, root, def.bodyPlan, undefined);
  car.useV4Brakes?.(aids.v4BrakeFrontShare(vehicle));
  const rules = carOvertakingRules(def);
  if (rules !== undefined) car.setOvertakingRules?.(rules);
  car.autoGearbox = true;
  car.autoClutch = DEFAULT_PLAYER_SETTINGS.autoClutch;
  car.tireCompound = car.v4StartCompound ?? car.tyreCompounds?.[0] ?? "soft";
  car.resetToStartGrid(false);
  car.setTyreSetup(car.getTyreSetup());
  const chassis = clampChassisToCarSheet(vehicle, DEFAULT_CHASSIS_SETUP);
  car.applyChassisSetup?.(chassis);
  return { car, vehicle, chassis };
}

/** Lets the worker's core answer what the page has posted */
export async function v4Turn(): Promise<void> {
  for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r));
}

export interface V4SessionOptions {
  track: BuiltTrackData;
  root: THREE.Object3D;
  env: TrackEnvironment;
  /** The session's car now: V4's car 0 is spawned where it is, with what the session tells it */
  of: () => V4SessionCar;
  damageLevel?: () => DamageLevel;
  carContact?: () => CarTelemetry["carContact"];
  /** World calls this sim is to lack (an older build) */
  lacks?: readonly string[];
}

export async function startV4Session({ track, root, env, of, damageLevel, carContact, lacks = [] }: V4SessionOptions): Promise<{ play: V4PlaySession; close(): Promise<void> }> {
  const glue = (await import(pathToFileURL(path.join(V4_WASM_DIR, "lc-sim-st.js")).href)) as Record<string, (...a: never[]) => unknown> & { WasmSimWorld: unknown };
  const bytes = readFileSync(path.join(V4_WASM_DIR, "lc-sim-st_bg.wasm"));
  const sim = {
    WasmSimWorld: glue.WasmSimWorld,
    initThreadPool: glue.initThreadPool,
    abi_total_bytes: () => glue.abi_total_bytes(),
    abi_layout_fingerprint_hex: () => glue.abi_layout_fingerprint_hex(),
    hasThreads: () => glue.wasm_has_threads(),
    default: async () => (glue.initSync as unknown as (i: { module: BufferSource }) => unknown)({ module: bytes }),
  };
  const capabilities = detectWasmCapabilities({
    crossOriginIsolated: false,
    SharedArrayBuffer,
    Atomics,
    validate: (b: Uint8Array<ArrayBuffer>) => WebAssembly.validate(b),
    hardwareConcurrency: 8,
  });
  const found = trackColliders(root);
  const colliders = { ground: found.ground?.toBuffers() ?? null, walls: found.walls.toBuffers() };

  const channel = new MessageChannel();
  createWasmWorkerCore(channel.port2 as unknown as CoreArgs[0], {
    loadOptions: {
      capabilities,
      threads: 1,
      importModule: async (url: string) => {
        if (url.endsWith(ST_GLUE)) return sim;
        throw new Error(`unexpected glue ${url}`);
      },
    },
    close: () => channel.port2.close(),
  } as unknown as CoreArgs[1]);
  const worker = {
    onmessage: null as null | ((ev: { data: unknown }) => void),
    onerror: null,
    postMessage: (m: unknown, transfer?: Transferable[]) => channel.port1.postMessage(m, transfer as never),
    terminate: () => channel.port1.close(),
  };
  channel.port1.on("message", (data) => worker.onmessage?.({ data }));

  const play = await V4PlaySession.start({
    search: "?sim=wasm-st",
    trackId: track.id,
    car: () => {
      const { car, vehicle, chassis } = of();
      return { vehicle, chassis: aids.effectiveChassisSetup(aids.v4SetupMode(false, false, false), chassis), position: car.worldPosition, quaternion: car.worldQuaternion, speedMs: car.telemetry.speedMs };
    },
    // (what the session tells V4 of the car each frame: its race's fuel is in it)
    session: {
      state: (out) => {
        const { car } = of();
        if (!car.v4SessionState) return false;
        car.v4SessionState(out);
        return true;
      },
      damageLevel: damageLevel ?? (() => "off"),
      circuit: () => of().car.v4CircuitRules?.() ?? null,
      airDensity27: () => of().car.v4AirDensity27 ?? null,
    },
    colliders: () => colliders as never,
    baseTrackTempC: () => env.trackEvolution.baseTrackTempC,
    trackLine: () => track,
    lapTrack: () => (of().car.overtakingRules === undefined ? null : aiTrackJson(track)),
    carContact,
    log: quietLog,
    startOptions: {
      env: { location: "https://librecorsa.org/play", capabilities },
      transportOptions: { wasm: { createWorker: () => worker as never, autoStep: true } },
    },
  });
  if (!play) throw new Error("V4 did not start");
  if (lacks.length > 0) {
    const drive = play.controller;
    const call = drive.fieldCall.bind(drive);
    drive.fieldCall = async (name, args) => (lacks.includes(name) ? { applied: false, result: null } : call(name, args));
  }
  return {
    play,
    async close(): Promise<void> {
      await play.dispose();
      channel.port1.close();
      channel.port2.close();
    },
  };
}
