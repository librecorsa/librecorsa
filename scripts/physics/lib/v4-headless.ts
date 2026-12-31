/**
 * One car on the V4 WASM build (public/wasm/st, `bash scripts/build-wasm.sh`), headless. On a circuit the car is set up
 * by the page's own start: a car as a session takes it (v4-page-session.ts), then /play's V4PlaySession on a sim worker
 * run in this process, so every input the page gives V4 before a drive reaches the world. The session is a dry
 * qualifying on default settings (the lap table's use: the AI's qualifying times and the career's targets). Then the
 * world is stepped here, driven by V4's AI driver or by raw pedals, and read back from the pose and HUD frames. For the
 * measurements the lap checks rest on.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MessageChannel } from 'node:worker_threads';
import 'three/webgpu';
import * as THREE from 'three';
import { CARS } from '../../../src/lib/cars/car-registry';
import { createVehicleSim } from '../../../src/lib/cars/vehicle-models';
import { DEFAULT_PLAYER_SETTINGS } from '../../../src/lib/settings/player-settings';
import { PlayerAidLevels } from '../../../src/lib/sim/player-aids';
import { SIM_REALISM_FLAGS } from '../../../src/lib/sim/sim-realism';
import type { CarSimProfile } from '../../../src/lib/sim/f12026-car/F12026CarSim';
import { createGroundHit, type TrackColliderQuery } from '../../../src/lib/sim/f12026-car/TrackColliderQuery';
import type { SimulatorCar } from '../../../src/lib/sim/simulator-car';
import { trackColliders } from '../../../src/lib/sim/track-colliders';
import {
  CarPoseFrame,
  HUD_DAMAGE_FLAG,
  HudFrame,
  InputCommand,
  SAB_CMD_OFFSET,
  SAB_HUD_OFFSET,
  SAB_POSES_OFFSET,
  SAB_TOTAL_BYTES,
  MAX_GRID_CARS,
  SimSharedHeader,
} from '../../../src/lib/sim/transport/abi';
import { isBuiltinVehicleCode, modVehicleCodeOf, vehicleCodeOf } from '../../../src/lib/sim/transport/vehicle-codes';
import { detectWasmCapabilities } from '../../../src/lib/sim/transport/wasm-loader';
import { createWasmWorkerCore, type WorkerPortLike } from '../../../src/lib/sim/transport/wasm-sim-worker';
import type { WorkerLike } from '../../../src/lib/sim/transport/wasm-worker-transport';
import { TrackEnvironment } from '../../../src/lib/sim/track-environment';
import { resolveTimeOfDay } from '../../../src/lib/sim/weather';
import { type BuiltTrackData, getActiveTrackData, planCheckFor, type RawTrackJson, setActiveTrack } from '../../../src/lib/track-data';
import { trackDefaultTimeOfDay } from '../../../src/lib/track-registry';
import type { PlayersLine } from '../../../src/lib/sim/player-lines';
import { OWN_PHYSICS_PLAN_GRIP, v4PlanGrip } from '../../../src/lib/sim/v4-plan-grip';
import { serializeCarConfigEnvelopeJson, serializeDriverAidsJson, serializeLiveControlsJson, v4BrakeFrontShare, v4ColdPressures } from '../../../src/lib/v4-aids-serializer';
import { V4_PAD_STEER_DEFAULT } from '../../../src/lib/input/v4-pad-steer';
import { aiTrackJson, fieldLine, fieldTrackJson } from '../../../src/lib/v4-field-link';
import { fitSessionCar, giveOvertakingRules, v4EnvironmentState } from '../../../src/lib/v4-page-session';
import { V4PlaySession } from '../../../src/lib/v4-session-adapter';
import type { ChassisSetup } from '../../../src/lib/sim/car-setup';
import type { VehicleModelId } from '../../../src/types/f1';
import { loadGlbGeometry, trackModelFiles } from '../../lib/glb-geometry';
import { hasFile } from '../../lib/hosted-files';

export const STEP_S = 0.002;

interface World {
  free(): void;
  spawn_car(car: number, code: number, x: number, y: number, z: number, yaw: number, speedMs: number): void;
  step_500hz(sab: Uint8Array, steps: number): number;
  register_car_config_json(code: number, json: string): void;
  car_limits_json(code: number, json: string): string;
  set_driver_aids(car: number, json: string): void;
  load_walls_lctw(bytes: Uint8Array): void;
  load_ai_track_json(json: string): void;
  load_ai_line(id: number, sn: Float64Array): number;
  enable_ai_driver(car: number, line: number, json: string): void;
  set_field_car(car: number, on: boolean): void;
  set_car_fuel(car: number, kg: number, burns: boolean): void;
  set_damage_level(car: number, level: string): void;
  state_sha256_hex(): string;
}

export const loadGlueFiles = { js: 'public/wasm/st/lc-sim-st.js', wasm: 'public/wasm/st/lc-sim-st_bg.wasm' };

interface Glue {
  initSync(init: { module: BufferSource }): unknown;
  WasmSimWorld: new () => World;
  abi_total_bytes(): number;
  abi_layout_fingerprint_hex(): string;
  wasm_has_threads(): boolean;
}

let glue: Promise<Glue> | null = null;
function loadGlue() {
  glue ??= (async () => {
    const js = path.resolve(loadGlueFiles.js);
    if (!existsSync(js)) throw new Error('public/wasm/st is missing: bash scripts/build-wasm.sh');
    const mod = (await import(pathToFileURL(js).href)) as Glue;
    mod.initSync({ module: readFileSync(path.resolve(loadGlueFiles.wasm)) });
    return mod;
  })();
  return glue;
}

export interface Circuit {
  id: string;
  track: BuiltTrackData;
  root: THREE.Object3D;
  ground: TrackColliderQuery;
  colliders: { ground: ReturnType<TrackColliderQuery['toBuffers']>; walls: ReturnType<ReturnType<typeof trackColliders>['walls']['toBuffers']> };
  /** Makes this the loaded circuit again: the track data is global, and a later `loadCircuit` takes it */
  activate(): void;
}

/** A circuit's data and colliders, or null where this copy doesn't have its files */
export function loadCircuit(id: string): Circuit | null {
  const data = `public/tracks/${id}/track_data.json`;
  if (!hasFile(data)) return null;
  const raw = JSON.parse(readFileSync(data, 'utf8')) as RawTrackJson & { metadata: { mesh: { url: string } } };
  const files = trackModelFiles({ id, meshUrl: raw.metadata.mesh.url });
  if (!hasFile(files.path) || (files.shared && !hasFile(files.shared))) return null;
  setActiveTrack(id, raw);
  const track = getActiveTrackData(1200);
  const root = loadGlbGeometry(files.path, files.shared);
  const { ground, walls } = trackColliders(root);
  if (!ground) return null;
  return {
    id,
    track,
    root,
    ground,
    colliders: { ground: ground.toBuffers(), walls: walls.toBuffers() },
    activate: () => setActiveTrack(id, raw),
  };
}

export interface StartPoint {
  x: number;
  y: number;
  z: number;
  yawRad: number;
  speedMs: number;
  /** Along the lap (m) */
  s: number;
  /** The car the start was taken from (`startOf`), which V4's car is set up as */
  session?: ReturnType<typeof sessionCar>;
}

/**
 * A car as a qualifying session on default settings takes it (drive-session.ts `createCar`), and its sky and road.
 * `own`: the physics of its own the car runs, made on `vehicle` (a mod car's)
 */
function sessionCar(c: Circuit, vehicle: VehicleModelId, own: CarSimProfile | null = null): { car: SimulatorCar; chassis: ChassisSetup; env: TrackEnvironment; own: CarSimProfile | null } {
  c.activate();
  const settings = DEFAULT_PLAYER_SETTINGS;
  // (the page's sky and road, and its realism: LibreCorsaSimulator.tsx)
  const env = new TrackEnvironment(c.track, resolveTimeOfDay(settings.conditions, settings.timeOfDayChosen, trackDefaultTimeOfDay(c.id)));
  env.setSimRealism(SIM_REALISM_FLAGS[settings.realism]);
  const def = CARS.find((d) => d.id === vehicle) ?? CARS.find((d) => d.physics === vehicle);
  if (!def) throw new Error(`no car drives on ${vehicle}`);
  const profile = own ?? (def.physics === vehicle ? def.simProfile : undefined);
  const car = createVehicleSim(vehicle, c.track, c.root, def.bodyPlan, profile);
  car.useV4Brakes?.(v4BrakeFrontShare(vehicle, profile));
  car.useV4ColdPressures?.(v4ColdPressures(vehicle, profile));
  giveOvertakingRules(car, def.id);
  const { chassis } = fitSessionCar(car, { vehicle, prev: null, settings, playerAids: new PlayerAidLevels(), v4: true, lineWaterMm: () => env.weather.lineWaterMm });
  // A qualifying session's energy allowances (drive-session.ts, each driving frame)
  car.setEnergySession?.(true);
  return { car, chassis, env, own };
}

/** The car as the page holds it at a start: what V4's car is spawned at (v4-session-adapter.ts) */
export function startOf(c: Circuit, vehicle: VehicleModelId, flying: boolean, own?: CarSimProfile | null): { car: SimulatorCar; start: StartPoint } {
  const session = sessionCar(c, vehicle, own ?? null);
  const { car } = session;
  car.resetToStartGrid(flying);
  const f = new THREE.Vector3(0, 0, 1).applyQuaternion(car.worldQuaternion);
  const p = car.worldPosition;
  return {
    car,
    start: { x: p.x, y: p.y, z: p.z, yawRad: Math.atan2(f.x, f.z), speedMs: car.vxMs, s: car.sMeters, session },
  };
}

/** The revision of the V4 build loaded (`v4_physics_revision`) */
export async function v4Revision(): Promise<number> {
  return ((await loadGlue()) as unknown as { v4_physics_revision(): number }).v4_physics_revision();
}

/** The TS car's wheels in its own frame: the footprint a start is checked with */
export function wheelFootprint(car: SimulatorCar): THREE.Vector3[] {
  const back = new THREE.Quaternion().copy(car.worldQuaternion).invert();
  return car.wheels.map((w) => new THREE.Vector3(w.worldPos.x, w.worldPos.y, w.worldPos.z).sub(car.worldPosition).applyQuaternion(back));
}

const footHit = createGroundHit();
const footAt = new THREE.Vector3();
const footQ = new THREE.Quaternion();
/** How many wheels of a car at `p` are off the road and kerbs, and the surface under the last such one */
export function wheelsOffRoad(c: Circuit, wheels: readonly THREE.Vector3[], p: Pose): { off: number; surface: string } {
  footQ.set(p.qx, p.qy, p.qz, p.qw);
  let off = 0;
  let surface = '';
  for (const rel of wheels) {
    footAt.copy(rel).applyQuaternion(footQ);
    if (!c.ground.query(footAt.x + p.x, footAt.z + p.z, p.y + 1.5, footHit) || (footHit.surface !== 'road' && footHit.surface !== 'kerb')) {
      off++;
      surface = footHit.surface ?? 'none';
    }
  }
  return { off, surface };
}

export interface Pose {
  t: number;
  s: number;
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  speedKmh: number;
  throttle: number;
  brake: number;
  steer: number;
  gear: number;
  flags: number;
  /** Seconds against a barrier while moving (the HUD frame's `wall_contact_s`) */
  wallS: number;
  /** The car's damage has put it out (`HUD_DAMAGE_FLAG.TERMINAL`) */
  terminal: boolean;
}

export interface Pedals {
  throttle: number;
  brake: number;
  steer: number;
}

const ST_CAPS = detectWasmCapabilities({ crossOriginIsolated: false, SharedArrayBuffer, Atomics, validate: (b) => WebAssembly.validate(b), hardwareConcurrency: 8 });

/** The page's sim worker (wasm-sim-worker.ts) on a MessageChannel, keeping the world it makes */
function workerRig(mod: Glue) {
  const ch = new MessageChannel();
  const rig: { world: World | null; worker: WorkerLike; idle(): Promise<void>; close(): void } = {
    world: null,
    worker: {
      postMessage: (m, t) => ch.port1.postMessage(m, t as never),
      onmessage: null,
      onerror: null,
      terminate: () => ch.port1.close(),
    },
    idle: () => core.idle(),
    close: () => {
      ch.port1.close();
      ch.port2.close();
    },
  };
  const core = createWasmWorkerCore(ch.port2 as unknown as WorkerPortLike, {
    loadOptions: {
      capabilities: ST_CAPS,
      threads: 1,
      importModule: async () => ({
        WasmSimWorld: function () {
          rig.world = new mod.WasmSimWorld();
          return rig.world;
        } as unknown as new () => never,
        abi_total_bytes: () => mod.abi_total_bytes(),
        abi_layout_fingerprint_hex: () => mod.abi_layout_fingerprint_hex(),
        hasThreads: () => mod.wasm_has_threads(),
        default: async () => undefined,
      }),
    },
    close: () => ch.port2.close(),
  });
  ch.port1.onmessage = (ev) => rig.worker.onmessage?.({ data: ev.data });
  return rig;
}

const tickMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * /play's own start of car 0 (v4-session-adapter.ts V4PlaySession) at `start`: the circuit, the car's config and setup,
 * the lap's track, everything the session tells it and the spawn. The world it made, and how to end it
 */
async function pageStart(vehicle: VehicleModelId, c: Circuit, start: Omit<StartPoint, 's'>, damage: 'off' | 'full', own: CarSimProfile | null): Promise<{ world: World; end(): Promise<void> }> {
  if (start.session && start.session.own !== own) throw new Error(`${vehicle}: the start was taken from a car on other physics (give startOf the same \`own\`)`);
  const { car, chassis, env } = start.session ?? sessionCar(c, vehicle, own);
  // (a start given without its car: a moving one is a flying lap's, whose tyres are warm)
  if (!start.session) car.resetToStartGrid(start.speedMs > 0);
  if (!car.v4SessionState) throw new Error(`${vehicle}: the car tells V4 nothing`);
  // The drive's frames update the sky, the road and the car's weather from the first
  env.update(1 / 60, [car]);
  const rig = workerRig(await loadGlue());
  const why: string[] = [];
  const at = { x: start.x, y: start.y, z: start.z };
  const quat = { x: 0, y: Math.sin(start.yawRad / 2), z: 0, w: Math.cos(start.yawRad / 2) };
  const play = await V4PlaySession.start({
    search: '?sim=wasm-st',
    trackId: c.id,
    car: () => ({ vehicle, own, chassis, position: at, quaternion: quat, speedMs: start.speedMs }),
    colliders: () => c.colliders,
    trackLine: () => c.track,
    baseTrackTempC: () => env.trackEvolution.baseTrackTempC,
    // drive-session.ts's lines, which verify-v4-lap-place.ts holds: every car is placed on the lap, and the road's rubber
    // lies along its class's racing line
    lapTrack: () => aiTrackJson(c.track),
    playerLine: () => fieldLine(c.track, car.racingLineId ?? 'f1'),
    session: {
      state: (out) => {
        car.v4SessionState!(out);
        // (a car alone with no race and no qualifying: a practice's road)
        v4EnvironmentState(out, env, true);
        return true;
      },
      damageLevel: () => damage,
      circuit: () => car.v4CircuitRules?.() ?? null,
      airDensity27: () => car.v4AirDensity27 ?? null,
    },
    onUnavailable: (kind, w) => void why.push(`${kind}: ${w}`),
    // (a car V4 would drive on its model's physics instead is not the car asked for)
    onOwnRefused: (o, w) => void why.push(`own physics of ${o.id} refused: ${w}`),
    log: { info: () => undefined, warn: (...a: unknown[]) => void why.push(a.map(String).join(' ')) },
    startOptions: {
      env: { location: 'https://librecorsa.org/play', capabilities: ST_CAPS },
      transportOptions: { wasm: { createWorker: () => rig.worker, autoStep: false } },
    },
  });
  const end = async () => {
    await play?.dispose();
    rig.close();
  };
  try {
    if (!play) throw new Error(`V4 did not start: ${why.join('; ')}`);
    // The player's driver layer and cockpit dials, as the drive's frames send them (drive-session.ts
    // `syncV4DriverAids`; V4's AI driver goes past the layer)
    const st = car.getLiveTunerState?.();
    if (st) {
      const settings = DEFAULT_PLAYER_SETTINGS;
      play.setLiveControls(serializeLiveControlsJson(st, st.v4Bias?.dialled === true));
      play.setDriverAids(serializeDriverAidsJson(vehicle, { keyboardTuning: settings.keyboardTuning, padTuning: settings.padTuning, gamepadAssist: car.gamepadAssistEnabled, assistPreset: car.assistPreset }, st, car.autoGearbox, true, V4_PAD_STEER_DEFAULT, own));
    }
    // Frames until the car is in, then a few more for what the session sends after the spawn
    for (let i = 0, after = 0; after < 3; i++) {
      if (why.length > 0) throw new Error(`V4's page start failed: ${why.join('; ')}`);
      if (i > 5000) throw new Error("V4's page start did not finish");
      play.frame({}, 1 / 60, i * (1000 / 60));
      await tickMs(1);
      await rig.idle();
      if (play.ready) after++;
    }
    if (!rig.world) throw new Error('the worker made no world');
    return { world: rig.world, end };
  } catch (err) {
    await end();
    throw err;
  }
}

export class V4Car {
  private readonly img = new Uint8Array(SAB_TOTAL_BYTES);
  private readonly dv = new DataView(this.img.buffer);
  private seq = 0;
  private constructor(
    private readonly world: World,
    private readonly end: () => void
  ) {}

  /**
   * `vehicle` alone on `circuit` (null: an endless flat pad, with nothing told it), spawned at `start`. `driver`: V4's AI
   * driver on the circuit's line at that skill; else raw pedals (`step`). `own`: the physics of its own the car runs, made
   * on `vehicle` (a mod car's), registered and measured as the page does it (v4-own-cars.ts). `aids`: its driver layer
   * (`serializeDriverAidsJson`), over the page's. `registered`, on the flat pad only: what a page registered (envelopes by
   * code), and the code to spawn, in place of `vehicle`'s own.
   *
   * A car with `driver` is driven as one of a race's AI cars (the field's lighter physics, and the lock its line needs),
   * which is what a tool judging the AI wants. `asPlayer`: the driver only stands in for the player's hands, on the
   * player's car. `path`: the driver's line in place of the circuit's own (player-lines.ts); `planGrip`: the share of the
   * car's grip it plans on
   */
  static async create(vehicle: VehicleModelId, circuit: Circuit | null, start: Omit<StartPoint, 's'>, opts: { driver?: { skill: number; aggression: number }; line?: 'f1' | 'road' | string; path?: PlayersLine | null; planGrip?: number; fuelKg?: number; walls?: Uint8Array; damage?: 'off' | 'full'; own?: CarSimProfile | null; aids?: string; registered?: { code: number; configs: ReadonlyMap<number, string> }; asPlayer?: boolean } = {}): Promise<V4Car> {
    let world: World;
    let end: () => void;
    const own = opts.own ?? null;
    if (circuit) {
      if (opts.registered) throw new Error('what a page registered goes on the flat pad: on a circuit the page registers the car');
      circuit.activate();
      const page = await pageStart(vehicle, circuit, start, opts.damage ?? 'off', own);
      world = page.world;
      end = () => void page.end();
    } else {
      const { WasmSimWorld } = await loadGlue();
      world = new WasmSimWorld();
      const code = opts.registered?.code ?? (own ? modVehicleCodeOf(own) : vehicleCodeOf(vehicle));
      if (opts.registered) opts.registered.configs.forEach((json, c) => world.register_car_config_json(c, json));
      else if (own) world.register_car_config_json(code, serializeCarConfigEnvelopeJson(vehicle, own));
      else if (!isBuiltinVehicleCode(code)) world.register_car_config_json(code, serializeCarConfigEnvelopeJson(vehicle));
      world.spawn_car(0, code, start.x, start.y, start.z, start.yawRad, start.speedMs);
      end = () => world.free();
    }
    if (opts.walls) world.load_walls_lctw(opts.walls);
    if (opts.driver) {
      if (!circuit) throw new Error('the AI driver needs a circuit');
      circuit.activate();
      const line = (opts.line ?? 'f1') as Parameters<typeof fieldLine>[1];
      // As the field's AI cars get theirs (v4-field-link.ts); the page sent the lap's track already for a car with flaps
      // V4's driver drives on the AI's road (between cones, the lane); a rules car's session has put the player's in already
      const road = fieldTrackJson(circuit.track);
      if ((start.session?.car ?? sessionCar(circuit, vehicle, own).car).overtakingRules === undefined || road !== aiTrackJson(circuit.track)) world.load_ai_track_json(road);
      world.load_ai_line(1, fieldLine(circuit.track, line, opts.path));
      const grip = opts.planGrip ?? (own ? OWN_PHYSICS_PLAN_GRIP : v4PlanGrip(vehicle, circuit.id, planCheckFor(vehicle, line)));
      if (!opts.asPlayer) world.set_field_car(0, true);
      world.enable_ai_driver(0, 1, JSON.stringify({ ...opts.driver, ...(grip !== undefined ? { gripScale: grip } : {}) }));
    }
    if (opts.aids !== undefined) world.set_driver_aids(0, opts.aids);
    if (!circuit && opts.damage) world.set_damage_level(0, opts.damage);
    if (opts.fuelKg !== undefined) world.set_car_fuel(0, opts.fuelKg, false);
    return new V4Car(world, end);
  }

  /** Steps `n` of the 500 Hz steps on `pedals` (ignored while the AI driver drives) and reads the car */
  step(n: number, pedals: Pedals = { throttle: 0, brake: 0, steer: 0 }): Pose {
    const { img, dv } = this;
    img.fill(0, SAB_CMD_OFFSET, SAB_CMD_OFFSET + InputCommand.size);
    dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.seq.offset, ++this.seq, true);
    dv.setFloat64(SAB_CMD_OFFSET + InputCommand.f.frame_dt_s.offset, n * STEP_S, true);
    dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.folded_frames.offset, 1, true);
    dv.setFloat32(SAB_CMD_OFFSET + InputCommand.f.throttle.offset, pedals.throttle, true);
    dv.setFloat32(SAB_CMD_OFFSET + InputCommand.f.brake.offset, pedals.brake, true);
    dv.setFloat32(SAB_CMD_OFFSET + InputCommand.f.steer.offset, pedals.steer, true);
    this.world.step_500hz(img, n);
    const p = SAB_POSES_OFFSET + dv.getUint32(SimSharedHeader.f.pose_front_idx.offset, true) * CarPoseFrame.size * MAX_GRID_CARS;
    const h = SAB_HUD_OFFSET + dv.getUint32(SimSharedHeader.f.hud_front_idx.offset, true) * HudFrame.size;
    const f = CarPoseFrame.f;
    const d = (off: number) => dv.getFloat64(p + f.pos.offset + off * 8, true);
    const q = (off: number) => dv.getFloat64(p + f.quat.offset + off * 8, true);
    const g = (field: { offset: number }) => dv.getFloat32(p + field.offset, true);
    return {
      t: dv.getFloat64(h + HudFrame.f.sim_time_s.offset, true),
      s: g(f.track_s),
      x: d(0),
      y: d(1),
      z: d(2),
      qx: q(0),
      qy: q(1),
      qz: q(2),
      qw: q(3),
      speedKmh: g(f.speed_kmh),
      throttle: g(f.throttle),
      brake: g(f.brake),
      steer: dv.getFloat32(h + HudFrame.f.steer_norm.offset, true),
      gear: dv.getInt8(p + f.gear.offset),
      flags: dv.getUint32(p + f.flags.offset, true),
      wallS: dv.getFloat32(h + HudFrame.f.wall_contact_s.offset, true),
      terminal: (dv.getUint32(h + HudFrame.f.damage_flags.offset, true) & HUD_DAMAGE_FLAG.TERMINAL) !== 0,
    };
  }

  /** The sim's whole state, as a digest */
  digest(): string {
    return this.world.state_sha256_hex();
  }

  free(): void {
    this.end();
  }
}
