/**
 * A V4 race as the page runs one, in node: the session, the field link and the field on the real st build behind the sim
 * worker's core (copy transport), on the circuit the check loaded (`needs-rise`), with the LC26 and its colliders.
 *
 * `frame` is one game frame of drive-session.ts's loop, as far as the race goes. The circuit's track data is read by
 * `getActiveTrackData`, so import `needs-rise` (or set the active track) before this.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import "three/webgpu";
import * as THREE from "three";
import { carPhysics } from "../../src/lib/cars/f1-mod-physics";
import { carById, carOvertakingRules } from "../../src/lib/cars/car-registry";
import { createVehicleSim } from "../../src/lib/cars/vehicle-models";
import { DEFAULT_PLAYER_SETTINGS } from "../../src/lib/settings/player-settings";
import { aiDriversFor } from "../../src/lib/sim/ai-opponents";
import { DEFAULT_CHASSIS_SETUP } from "../../src/lib/sim/car-setup";
import { clampChassisToCarSheet } from "../../src/lib/sim/setup-sheet";
import { trackColliders } from "../../src/lib/sim/track-colliders";
import { TrackEnvironment } from "../../src/lib/sim/track-environment";
import { detectWasmCapabilities, ST_GLUE } from "../../src/lib/sim/transport/wasm-loader";
import { createWasmWorkerCore } from "../../src/lib/sim/transport/wasm-sim-worker";
import { V4AiField } from "../../src/lib/sim/v4-ai-field";
import { V4FieldCar, V4FieldPlayerCar } from "../../src/lib/sim/v4-field-car";
import { V4GridHold } from "../../src/lib/sim/v4-grid-hold";
import { V4SimClock } from "../../src/lib/sim/v4-sim-clock";
import { DEFAULT_SESSION_CONDITIONS } from "../../src/lib/sim/weather";
import { getActiveTrackData } from "../../src/lib/track-data";
import type { ControlInputs } from "../../src/types/f1";
import * as aids from "../../src/lib/v4-aids-serializer";
import { aiTrackJson, V4FieldLink } from "../../src/lib/v4-field-link";
import { V4PlaySession } from "../../src/lib/v4-session-adapter";
import { loadTrackGeometry } from "./glb-geometry";

export const V4_WASM_DIR = path.resolve(process.env.LC_WASM_DIR ?? "public/wasm/st");
/** Whether the st build is here (scripts/build-wasm.sh); a check without it skips */
export const hasV4Wasm = (): boolean => existsSync(path.join(V4_WASM_DIR, "lc-sim-st_bg.wasm"));

type CoreArgs = Parameters<typeof createWasmWorkerCore>;
type Physics = Parameters<typeof V4FieldPlayerCar.ofPlayer>[0];

export async function startV4PageRace({ aiCars, seed = 11 }: { aiCars: number; seed?: number }) {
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
  const quiet = { info() {}, warn() {} };

  const track = getActiveTrackData(1200);
  const root = loadTrackGeometry(track);
  const found = trackColliders(root);
  const colliders = { ground: found.ground?.toBuffers() ?? null, walls: found.walls.toBuffers() };
  const env = new TrackEnvironment(track, { ...DEFAULT_SESSION_CONDITIONS });

  // The session's car, as drive-session.ts makes it
  const def = carById("lc26");
  const vehicle = carPhysics("lc26");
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
  const turn = async () => {
    for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r));
  };

  let field: V4AiField | null = null;
  const v4Car = { vehicle, chassis: aids.effectiveChassisSetup(aids.v4SetupMode(false, false, false), chassis), position: car.worldPosition, quaternion: car.worldQuaternion, speedMs: 0 };
  const play = await V4PlaySession.start({
    search: "?sim=wasm-st",
    trackId: track.id,
    car: () => {
      v4Car.position = car.worldPosition;
      v4Car.quaternion = car.worldQuaternion;
      v4Car.speedMs = car.telemetry.speedMs;
      return v4Car;
    },
    // (what the session tells V4 of the car each frame: its race's fuel is in it)
    session: {
      state: (out) => {
        if (!car.v4SessionState) return false;
        car.v4SessionState(out);
        return true;
      },
      damageLevel: () => "off",
      circuit: () => car.v4CircuitRules?.() ?? null,
      airDensity27: () => car.v4AirDensity27 ?? null,
    },
    colliders: () => colliders as never,
    baseTrackTempC: () => env.trackEvolution.baseTrackTempC,
    trackLine: () => track,
    lapTrack: () => (car.overtakingRules === undefined ? null : aiTrackJson(track)),
    carContact: () => field?.playerCarContact,
    log: quiet,
    startOptions: {
      env: { location: "https://librecorsa.org/play", capabilities },
      transportOptions: { wasm: { createWorker: () => worker as never, autoStep: true } },
    },
  });
  if (!play) throw new Error("V4 did not start");

  const link = new V4FieldLink(() => play, track, quiet);
  const base = ((car as { twin?: unknown }).twin ?? car) as unknown as Physics;
  const drivers = aiDriversFor(aiCars);
  const cars = drivers.map((_, i) => V4FieldCar.of(base, i + 1, link));
  const player = V4FieldPlayerCar.ofPlayer(base, link, car, () => play.respawn());
  field = new V4AiField(link, track, player, drivers, env, cars, 85, quiet, seed);

  const clock = new V4SimClock(0.25);
  const hold = new V4GridHold();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  let clockMs = 1000;
  const send = (inputs: Partial<ControlInputs>, dtS: number, frameS: number) => {
    clockMs += 1000 * frameS;
    play.frame(inputs, dtS, clockMs);
  };
  const race = field;
  return {
    play,
    link,
    field: race,
    car,
    vehicle,
    track,
    env,
    cars,
    quiet,
    turn,
    /** One frame with no race on: the car's inputs to V4 */
    send,
    /** One frame of the race, `frameS` long, the player's `inputs` */
    async frame(frameS: number, inputs: Partial<ControlInputs> = {}): Promise<void> {
      const waits = race.startWaits(frameS);
      const simDtS = clock.frameDt(play.simTimeS(), frameS);
      const tel = play.controller.sabHud?.getSnapshot();
      const held = hold.inputsFor(inputs, !waits && !race.playerFrozen ? "free" : "frozen", tel ? tel.speedKmh / 3.6 : 0, tel ? tel.gear !== 0 : false);
      send(held, waits ? 0 : frameS, frameS);
      link.drivePlayer({ vehicle, line: car.racingLineId ?? "f1", coolDownCapMs: null }, play.stats.spawns);
      env.update(simDtS, race.sims());
      car.inRace = race.raceRulesActive;
      race.update(simDtS);
      play.drawnPose(pos, quat);
      await turn();
    },
    /** V4 has the car: frames until it does */
    async ready(): Promise<void> {
      for (let i = 0; i < 600 && !play.ready; i++) {
        send({}, 1 / 60, 1 / 60);
        await turn();
      }
      if (!play.ready) throw new Error("V4 never had the car");
    },
    async close(): Promise<void> {
      await play.dispose();
      channel.port1.close();
      channel.port2.close();
    },
  };
}
