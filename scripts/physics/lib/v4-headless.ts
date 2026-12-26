/**
 * One car on the V4 WASM build (public/wasm/st, `bash scripts/build-wasm.sh`), headless: the circuit's colliders, AI
 * track and racing line loaded as the page sends them (v4-field-link.ts), the car spawned at a pose, driven by V4's AI
 * driver or by raw pedals, and read back from the pose and HUD frames. For the measurements the lap checks rest on.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as THREE from 'three';
import { createVehicleSim } from '../../../src/lib/cars/vehicle-models';
import { createGroundHit, type TrackColliderQuery } from '../../../src/lib/sim/f12026-car/TrackColliderQuery';
import type { SimulatorCar } from '../../../src/lib/sim/simulator-car';
import { trackColliders } from '../../../src/lib/sim/track-colliders';
import { encodeTrackCollider, encodeTrackWalls } from '../../../src/lib/sim/transport/track-codec';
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
import type { CarSimProfile } from '../../../src/lib/sim/f12026-car/F12026CarSim';
import { isBuiltinVehicleCode, modVehicleCodeOf, vehicleCodeOf } from '../../../src/lib/sim/transport/vehicle-codes';
import { type BuiltTrackData, getActiveTrackData, planCheckFor, type RawTrackJson, setActiveTrack } from '../../../src/lib/track-data';
import { OWN_PHYSICS_PLAN_GRIP, v4PlanGrip } from '../../../src/lib/sim/v4-plan-grip';
import { serializeCarConfigEnvelopeJson } from '../../../src/lib/v4-aids-serializer';
import { aiTrackJson, fieldLine } from '../../../src/lib/v4-field-link';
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
  load_track_lctg(bytes: Uint8Array): void;
  load_walls_lctw(bytes: Uint8Array): void;
  load_ai_track_json(json: string): void;
  load_ai_line(id: number, sn: Float64Array): number;
  enable_ai_driver(car: number, line: number, json: string): void;
  set_car_fuel(car: number, kg: number, burns: boolean): void;
  set_damage_level(car: number, level: string): void;
  state_sha256_hex(): string;
}

export const loadGlueFiles = { js: 'public/wasm/st/lc-sim-st.js', wasm: 'public/wasm/st/lc-sim-st_bg.wasm' };

let glue: Promise<{ WasmSimWorld: new () => World }> | null = null;
function loadGlue() {
  glue ??= (async () => {
    const js = path.resolve(loadGlueFiles.js);
    if (!existsSync(js)) throw new Error('public/wasm/st is missing: bash scripts/build-wasm.sh');
    const mod = await import(pathToFileURL(js).href);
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
  lctg: Uint8Array;
  lctw: Uint8Array;
  aiJson: string;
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
    lctg: encodeTrackCollider(ground.toBuffers()),
    lctw: encodeTrackWalls(walls.toBuffers()),
    aiJson: aiTrackJson(track),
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
}

/** The TS car as the page holds it at a start: what V4's car is spawned at (v4-session-adapter.ts) */
export function startOf(c: Circuit, vehicle: VehicleModelId, flying: boolean, own?: CarSimProfile | null): { car: SimulatorCar; start: StartPoint } {
  c.activate();
  const car = createVehicleSim(vehicle, c.track, c.root, undefined, own ?? undefined);
  car.resetToStartGrid(flying);
  const f = new THREE.Vector3(0, 0, 1).applyQuaternion(car.worldQuaternion);
  const p = car.worldPosition;
  return {
    car,
    start: { x: p.x, y: p.y, z: p.z, yawRad: Math.atan2(f.x, f.z), speedMs: car.vxMs, s: car.sMeters },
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

export class V4Car {
  private readonly img = new Uint8Array(SAB_TOTAL_BYTES);
  private readonly dv = new DataView(this.img.buffer);
  private seq = 0;
  private constructor(private readonly world: World) {}

  /**
   * `vehicle` alone on `circuit` (null: an endless flat pad), spawned at `start`. `driver`: V4's AI driver on the
   * circuit's line at that skill; else raw pedals (`step`). `own`: the physics of its own the car runs, made on `vehicle`
   * (a mod car's), registered and measured as the page does it (v4-own-cars.ts). `aids`: its driver layer
   * (`serializeDriverAidsJson`). `registered`: what a page registered (envelopes by code), and the code to spawn, in
   * place of `vehicle`'s own
   */
  static async create(vehicle: VehicleModelId, circuit: Circuit | null, start: Omit<StartPoint, 's'>, opts: { driver?: { skill: number; aggression: number }; line?: 'f1' | 'road' | string; fuelKg?: number; walls?: Uint8Array; damage?: 'off' | 'full'; own?: CarSimProfile | null; aids?: string; registered?: { code: number; configs: ReadonlyMap<number, string> } } = {}): Promise<V4Car> {
    circuit?.activate();
    const { WasmSimWorld } = await loadGlue();
    const world = new WasmSimWorld();
    const own = opts.own ?? null;
    const code = opts.registered?.code ?? (own ? modVehicleCodeOf(own) : vehicleCodeOf(vehicle));
    if (opts.registered) opts.registered.configs.forEach((json, c) => world.register_car_config_json(c, json));
    else if (own) {
      world.register_car_config_json(code, serializeCarConfigEnvelopeJson(vehicle, own));
      if (opts.driver) world.car_limits_json(code, '{}');
    } else if (!isBuiltinVehicleCode(code)) world.register_car_config_json(code, serializeCarConfigEnvelopeJson(vehicle));
    if (circuit) {
      world.load_track_lctg(circuit.lctg);
      world.load_walls_lctw(circuit.lctw);
    }
    if (opts.walls) world.load_walls_lctw(opts.walls);
    world.spawn_car(0, code, start.x, start.y, start.z, start.yawRad, start.speedMs);
    if (opts.driver) {
      if (!circuit) throw new Error('the AI driver needs a circuit');
      const line = (opts.line ?? 'f1') as Parameters<typeof fieldLine>[1];
      world.load_ai_track_json(circuit.aiJson);
      world.load_ai_line(1, fieldLine(circuit.track, line));
      const grip = own ? OWN_PHYSICS_PLAN_GRIP : v4PlanGrip(vehicle, circuit.id, planCheckFor(vehicle, line));
      world.enable_ai_driver(0, 1, JSON.stringify({ ...opts.driver, ...(grip !== undefined ? { gripScale: grip } : {}) }));
    }
    if (opts.aids !== undefined) world.set_driver_aids(0, opts.aids);
    if (opts.damage) world.set_damage_level(0, opts.damage);
    if (opts.fuelKg !== undefined) world.set_car_fuel(0, opts.fuelKg, false);
    return new V4Car(world);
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
    this.world.free();
  }
}
