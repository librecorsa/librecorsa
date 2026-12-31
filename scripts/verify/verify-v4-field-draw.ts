/**
 * The AI cars of a V4 race are drawn moving evenly when the sim worker answers late and frames run long, on a 60, a 120
 * and a 240 Hz display. Each car is drawn carried forward from the newest pose read (`renderLeadS`), on by the frame's
 * time where none is newer: a car drawn from an older pose at the newest one's lead jumped back.
 *
 * The page's V4 session, field link and field run on the real st build behind the sim worker's core, the player's car on
 * the Autopilot. In the race, one of the worker's answers in five comes a frame late (so that frame has no new time of
 * V4's, and the next has two) and one frame in ten lasts twice as long. Each car's drawn step each frame must be its
 * speed times that frame's time. Left out: a frame, and the one after, where the newest pose is further behind than the
 * drawing carries any car, the player's too (`POSE_LEAD_MAX_S`, a late answer on a long frame).
 *
 * Skipped without `public/wasm/st` (scripts/build-wasm.sh).
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-v4-field-draw.ts
 */
import "../lib/needs-rise";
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
import type { SimulatorCar } from "../../src/lib/sim/simulator-car";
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
import * as aids from "../../src/lib/v4-aids-serializer";
import { aiTrackJson, V4FieldLink } from "../../src/lib/v4-field-link";
import { POSE_LEAD_MAX_S, V4PlaySession } from "../../src/lib/v4-session-adapter";
import { loadTrackGeometry } from "../lib/glb-geometry";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

const WASM = path.resolve(process.env.LC_WASM_DIR ?? "public/wasm/st");
const AI_CARS = 3;
/** Race seconds before the drawn steps are counted (the lights, and the run up to speed), and counted */
const RUN_UP_S = 14;
const COUNTED_S = 8;

type CoreArgs = Parameters<typeof createWasmWorkerCore>;
type Physics = Parameters<typeof V4FieldPlayerCar.ofPlayer>[0];
interface FieldCarView {
  sim: SimulatorCar;
  isPlayer: boolean;
  peer: { position: THREE.Vector3; contact?: unknown };
}

async function race(hz: number): Promise<void> {
  const glue = (await import(pathToFileURL(path.join(WASM, "lc-sim-st.js")).href)) as Record<string, (...a: never[]) => unknown> & { WasmSimWorld: unknown };
  const bytes = readFileSync(path.join(WASM, "lc-sim-st_bg.wasm"));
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
  const settings = DEFAULT_PLAYER_SETTINGS;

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
  car.autoClutch = settings.autoClutch;
  car.tireCompound = car.v4StartCompound ?? car.tyreCompounds?.[0] ?? "soft";
  car.resetToStartGrid(false);
  car.setTyreSetup(car.getTyreSetup());
  const chassis = clampChassisToCarSheet(vehicle, DEFAULT_CHASSIS_SETUP);
  car.applyChassisSetup?.(chassis);

  // The page's clock, its frames; and what the worker sends, held until the frame it is due at
  let clockMs = 1000;
  let late = false;
  let dice = 3;
  const rand = () => (dice = (dice * 16807) % 2147483647) / 2147483647;
  const inbox: { dueFrame: number; data: unknown }[] = [];
  let frame = 0;
  /** The frame the answers to this frame's command are due at: the next, or one time in five the one after */
  let dueFrame = 0;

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
  channel.port1.on("message", (data) => {
    // (only the sim's frames come late: not the answers to requests, nor the copy transport's "taken", without which
    // the page holds its next command back, as it does not where the two share memory)
    if (!late || (data as { type?: string }).type !== "frame") return worker.onmessage?.({ data });
    inbox.push({ dueFrame, data });
  });
  // (in the order sent, as a port delivers them: a late answer holds those behind it)
  const arrive = () => {
    while (inbox.length && inbox[0].dueFrame <= frame) worker.onmessage?.({ data: inbox.shift()!.data });
  };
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
  const drivers = aiDriversFor(AI_CARS);
  const cars = drivers.map((_, i) => V4FieldCar.of(base, i + 1, link));
  const player = V4FieldPlayerCar.ofPlayer(base, link, car, () => play.respawn());
  field = new V4AiField(link, track, player, drivers, env, cars, 85, quiet, 11);
  field.gridOrder = "pace";
  field.playerGrid = "back";

  const clock = new V4SimClock(0.25);
  const hold = new V4GridHold();
  for (let i = 0; i < 600 && !play.ready; i++) {
    clockMs += 1000 / hz;
    play.frame({}, 1 / hz, clockMs);
    await turn();
  }
  if (!play.ready) throw new Error("V4 never had the car");
  field.startRace(true);
  play.respawn();
  car.aiAutopilot = true;
  await turn();
  late = true;

  const race_ = field;
  const drawnPos = new THREE.Vector3();
  const drawnQuat = new THREE.Quaternion();
  const ai = (race_ as unknown as { cars: FieldCarView[] }).cars.filter((c) => !c.isPlayer);
  const last = ai.map((c) => c.peer.position.clone());
  let worst = 0;
  let counted = 0;
  let longFrames = 0;
  let beyond = 0;
  let wasBeyond = false;
  let t = 0;
  while (t < RUN_UP_S + COUNTED_S) {
    const long = rand() < 0.1;
    if (long) longFrames++;
    const frameS = (long ? 2 : 1) / hz;
    t += frameS;
    clockMs += 1000 * frameS;
    frame++;
    arrive();
    dueFrame = frame + (rand() < 0.2 ? 2 : 1);
    const waits = race_.startWaits(frameS);
    const simDtS = clock.frameDt(play.simTimeS(), frameS);
    const stepped = !waits && !race_.playerFrozen;
    const tel = play.controller.sabHud?.getSnapshot();
    const inputs = hold.inputsFor({}, stepped ? "free" : "frozen", tel ? tel.speedKmh / 3.6 : 0, tel ? tel.gear !== 0 : false);
    play.frame(inputs, waits ? 0 : frameS, clockMs);
    link.drivePlayer({ vehicle, line: car.racingLineId ?? "f1", coolDownCapMs: null }, play.stats.spawns);
    env.update(simDtS, race_.sims());
    car.inRace = race_.raceRulesActive;
    race_.update(simDtS);
    // (the page draws the player's car after the field's step, which reads the newest pose frames)
    play.drawnPose(drawnPos, drawnQuat);
    await turn();
    const isBeyond = link.leadS > POSE_LEAD_MAX_S - 1e-9;
    const skip = isBeyond || wasBeyond;
    wasBeyond = isBeyond;
    if (t >= RUN_UP_S && skip) beyond++;
    ai.forEach((c, k) => {
      const p = c.peer.position;
      const step = p.distanceTo(last[k]);
      last[k].copy(p);
      const speed = c.sim.worldVelocity?.length() ?? 0;
      if (t < RUN_UP_S || skip || race_.phase !== "racing" || speed < 30 || c.peer.contact) return;
      counted++;
      worst = Math.max(worst, Math.abs(step / (speed * frameS) - 1));
    });
  }
  check(
    `${hz} Hz: each AI car is drawn moving its speed times the frame's time`,
    counted > hz * COUNTED_S && longFrames > 0 && beyond < (hz * COUNTED_S) / 10 && worst < 0.05,
    `worst ${(worst * 100).toFixed(1)} % off, ${counted} car-frames above 30 m/s, ${longFrames} frames of double length, ${beyond} beyond the drawing's reach`
  );
  race_.dispose();
  // (the worker's answers to the end of the session come as they are sent)
  late = false;
  while (inbox.length) worker.onmessage?.({ data: inbox.shift()!.data });
  await play.dispose();
  channel.port1.close();
  channel.port2.close();
}

async function main(): Promise<void> {
  if (!existsSync(path.join(WASM, "lc-sim-st_bg.wasm"))) {
    console.log(`SKIP: needs ${WASM} (scripts/build-wasm.sh)`);
    return;
  }
  for (const hz of [60, 120, 240]) await race(hz);
  if (failures.length) {
    console.log(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log("\nThe AI cars of a V4 race move with the frame.");
  process.exit(0);
}
void main();
