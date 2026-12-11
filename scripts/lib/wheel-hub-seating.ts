/**
 * The LC26's drawn wheels against its physics' hubs over the Las Vegas kerb (the trailer's kerb shot): the shipped GLB's
 * wheels and suspension arms put on a rig the way `src/lib/lc26-car-model.ts` does, seated by the real `updateCorners`
 * from a rigid-body sim on the autopilot, one 2 ms tick at a time.
 *
 * Per tick and corner it reads the hub the rig draws (the steer pivot's height in the car frame) and the physics' hub in
 * the same frame, the drawn tyre's bottom against the collider under it, and how far each arm's outer end is from where
 * the wheel has it. The worker path is the same states captured (`captureCarState`), cloned as a message is, applied to
 * a `CarStateView` and carried forward to 60 fps frame times, then compared with the physics' hub at each frame's time.
 */
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { relativeMatrix, updateCorners, WHEEL_NODES, WHEEL_SIDES, type RigCorner, type WheelSeating } from '../../src/lib/render/corner-rig';
import { createSuspensionArms, type ArmHub, type SuspensionArms } from '../../src/lib/render/suspension-arms';
import { installTyreDeformation } from '../../src/lib/render/tyre-deformation';
import { createLc26Sim } from '../../src/lib/sim/f12026-car/Lc26Sim';
import { createGroundHit, type GroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { LC26_CHASSIS } from '../../src/lib/sim/lc26-data';
import { blankCarState, captureCarState, CarStateView, type CarState } from '../../src/lib/sim/runtime/car-state';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { loadGlbGeometry } from './glb-geometry';

export const KERB_TRACK = 'las_vegas';
export const LC26_GLB = 'public/cars/f12026/model/f12026.glb';
/** The take's first frame (s, world x / z) and speed: the car is put this far before it, on its line */
const TAKE_S = 1500.7030205985275;
const TAKE_X = 239.10934913991116;
const TAKE_Z = -240.66446694745218;
const TAKE_SPEED_MS = 12.03164879187522;
/** The window logged: from a few metres before the take to a few after it */
const RUN_IN_M = 45;
const WINDOW_FROM_S = TAKE_S - 4;
const WINDOW_TO_S = 1508.0763184927755 + 6;
const TICK_S = 0.002;

/** Physics wheel (VehiclePhysics order LF, RF, LR, RR) of each rig corner (FR, FL, RR, RL) */
const PHYSICS_WHEEL = [1, 0, 3, 2] as const;

export interface Lc26Rig {
  root: THREE.Group;
  corners: RigCorner[];
  arms: SuspensionArms | null;
  /** Each arm's outer end in its own frame at rest, and where the hub wants it (`armTipMissMm`) */
  armTips: { obj: THREE.Object3D; localTip: THREE.Vector3; tip: THREE.Vector3; hub: ArmHub; trackrod: boolean }[];
  offset: THREE.Vector3;
  radius: number[];
}

/** The LC26 rig (`attachLc26Model`'s corners and arms) from the shipped GLB, with deforming tyres on its own meshes */
export function buildLc26Rig(): Lc26Rig {
  const model = loadGlbGeometry(LC26_GLB);
  model.updateMatrixWorld(true);
  const vf = model.getObjectByName('LC26') ?? model;
  const extras = vf.userData as { wheelCentres: Record<string, [number, number, number]> };
  const lf = extras.wheelCentres.WHEEL_LF;
  const lfTyre = model.getObjectByName('WHEEL_LF_TYRE') as THREE.Mesh;
  lfTyre.geometry.computeBoundingBox();
  const cgToFront = LC26_CHASSIS.wheelbase * (1 - LC26_CHASSIS.frontWeightFraction);
  const offset = new THREE.Vector3(0, lfTyre.geometry.boundingBox!.max.y - lf[1], cgToFront - lf[2]);

  const root = new THREE.Group();
  const chassis = new THREE.Group();
  root.add(chassis);
  const bodyGroup = new THREE.Group();
  bodyGroup.position.copy(offset);
  chassis.add(bodyGroup);
  const body = model.getObjectByName('BODY');
  const modelToBody = body ? relativeMatrix(body, vf).invert() : null;
  const hubs = new Map<string, ArmHub>();
  const corners: RigCorner[] = [];
  const radius: number[] = [];
  WHEEL_NODES.forEach((name, i) => {
    const wheel = model.getObjectByName(name)!;
    const wheelBind = relativeMatrix(wheel, vf);
    const centre = new THREE.Vector3().setFromMatrixPosition(wheelBind);
    const steer = new THREE.Group();
    steer.position.copy(centre).add(offset);
    const pivotInv = new THREE.Matrix4().makeTranslation(centre.x, centre.y, centre.z).invert();
    const spin = new THREE.Group();
    for (const child of [...wheel.children]) spin.add(child);
    wheel.add(spin);
    steer.add(wheel);
    pivotInv.clone().multiply(wheelBind).decompose(wheel.position, wheel.quaternion, wheel.scale);
    root.add(steer);
    hubs.set(WHEEL_SIDES[i], { steer, centre });
    const mesh = spin.getObjectByName(`${name}_TYRE`) as THREE.Mesh;
    mesh.material = new THREE.MeshStandardMaterial();
    mesh.geometry.computeBoundingBox();
    const box = mesh.geometry.boundingBox!;
    const tyre = installTyreDeformation(mesh, { unloadedRadiusM: box.max.y, halfWidthM: box.max.x, subdivide: false });
    corners.push({ steer, spin, isFront: i < 2, isLeft: i % 2 === 1, restY: steer.position.y, tyre });
    radius.push(box.max.y);
  });
  let arms: SuspensionArms | null = null;
  const armTips: Lc26Rig['armTips'] = [];
  if (body && modelToBody) {
    bodyGroup.add(body);
    root.updateMatrixWorld(true);
    arms = createSuspensionArms(body, root, hubs, modelToBody);
    for (const obj of body.children) {
      const data = (obj.userData as { arm?: { kind?: string; tip?: [number, number, number] } }).arm;
      const hub = hubs.get(obj.name.split('_')[1] ?? '');
      if (!data?.tip || !hub) continue;
      obj.updateMatrix();
      const tip = new THREE.Vector3().fromArray(data.tip);
      const localTip = tip.clone().applyMatrix4(modelToBody).applyMatrix4(obj.matrix.clone().invert());
      armTips.push({ obj, localTip, tip, hub, trackrod: data.kind === 'trackrod' });
    }
  }
  return { root, corners, arms, armTips, offset, radius };
}

const _want = new THREE.Vector3();
const _got = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/** The farthest any arm's outer end is from where its wheel has it (mm), in the body's frame */
export function armTipMissMm(rig: Lc26Rig): number {
  let worst = 0;
  for (const a of rig.armTips) {
    _want.copy(a.tip).sub(a.hub.centre);
    if (a.trackrod) _want.applyAxisAngle(UP, a.hub.steer.rotation.y);
    _want.add(a.hub.steer.position).sub(rig.offset);
    a.obj.updateMatrix();
    _got.copy(a.localTip).applyMatrix4(a.obj.matrix);
    worst = Math.max(worst, _got.distanceTo(_want) * 1000);
  }
  return worst;
}

/** One rig corner at one tick */
export interface CornerSample {
  /** The hub the rig draws and the physics' (car frame, mm) */
  drawnHubMm: number;
  physHubMm: number;
  /** Physics deflection, and the drawn squash (mm) */
  deflMm: number;
  squashMm: number;
  onRoad: boolean;
  /**
   * The undeformed drawn tyre's lowest clearance over the collider under its tread (mm): + it floats that high, − it
   * reaches that deep into the road (the shader flattens it there). NaN while the physics' tyre is off the road
   */
  gapMm: number;
}

export interface TickSample {
  tick: number;
  s: number;
  corners: CornerSample[];
  armMissMm: number;
}

export interface KerbRun {
  ticks: TickSample[];
  /** The captured states of every tick (worker path), and the physics' world hub heights at each */
  states: CarState[];
  hubWorldY: number[][];
  car: SimulatorCar;
  ground: GroundQuery | null;
}

const _p = new THREE.Vector3();
const _qi = new THREE.Quaternion();
const _hit = createGroundHit();
/** The physics' hub of a wheel in the car frame at the car's pose (the full inverse transform, mm) */
function physicsHubInCarMm(car: SimulatorCar, k: number): number {
  const w = (car as unknown as { vehicle: { wheels: { hardpoint: THREE.Vector3; hubY: number }[] } }).vehicle.wheels[k];
  _p.set(w.hardpoint.x, 0, w.hardpoint.z).applyQuaternion(car.worldQuaternion).add(car.worldPosition);
  _p.y = w.hubY;
  _p.sub(car.worldPosition).applyQuaternion(_qi.copy(car.worldQuaternion).invert());
  return _p.y * 1000;
}

/** Samples across (share of the half tread) and along (share of the radius) the tread the clearance is taken at */
const GAP_ACROSS = [-0.9, -0.45, 0, 0.45, 0.9];
const GAP_ALONG = [-0.45, -0.22, 0, 0.22, 0.45];

/**
 * The undeformed drawn tyre's lowest clearance over the collider (mm) at the pose `wheels` draws the car at: the tyre's
 * circle over a grid under its tread, against the road under each point
 */
function tyreGapMm(c: RigCorner, radius: number, halfWidth: number, wheels: WheelSeating, ground: GroundQuery | null): number {
  if (!ground) return Number.NaN;
  const heading = c.steer.rotation.y;
  const sin = Math.sin(heading);
  const cos = Math.cos(heading);
  let gap = Infinity;
  for (const a of GAP_ACROSS) {
    for (const b of GAP_ALONG) {
      const u = a * halfWidth;
      const v = b * radius;
      _p.set(c.steer.position.x + cos * u + sin * v, c.steer.position.y - Math.sqrt(radius * radius - v * v), c.steer.position.z - sin * u + cos * v);
      _p.applyQuaternion(wheels.quaternion).add(wheels.position);
      if (!ground.query(_p.x, _p.z, _p.y + 0.6, _hit)) continue;
      gap = Math.min(gap, (_p.y - _hit.height) * 1000);
    }
  }
  return Number.isFinite(gap) ? gap : Number.NaN;
}

/**
 * Drives the LC26 over the kerb on the autopilot one tick at a time, seating `rig` every tick at the stepped pose
 * (`hubs`: on the physics' hubs, as the player's car is now; false: on road probes, as before)
 */
export function driveKerb(rig: Lc26Rig, hubs: boolean): KerbRun {
  setActiveTrack(KERB_TRACK, JSON.parse(readFileSync(`public/tracks/${KERB_TRACK}/track_data.json`, 'utf8')) as RawTrackJson);
  const track = getActiveTrackData();
  const car = createLc26Sim(track, loadGlbGeometry(`public${track.meshUrl}`));
  const sample = track.getSampleAtDistance(TAKE_S);
  const lateral = (TAKE_X - sample.position.x) * sample.binormal.x + (TAKE_Z - sample.position.z) * sample.binormal.z;
  car.teleportToDistance(TAKE_S - RUN_IN_M, TAKE_SPEED_MS, lateral);
  car.aiAutopilot = true;
  const ground = car.groundQuery ?? null;
  const wheels: WheelSeating = {
    tyres: car.tyreVisuals,
    ground,
    position: car.worldPosition,
    quaternion: car.worldQuaternion,
    hubs,
    leadS: 0,
  };
  const run: KerbRun = { ticks: [], states: [], hubWorldY: [], car, ground };
  for (let tick = 0; tick < 20000; tick++) {
    car.step(TICK_S, {});
    const s = car.sMeters;
    if (s > WINDOW_TO_S) break;
    if (s < WINDOW_FROM_S) continue;
    // (the sim's own clock: each tyre's patch squash is eased over it, the same every run)
    wheels.timeS = (tick + 1) * TICK_S;
    updateCorners(rig.corners, -car.telemetry.steering * car.maxSteerAngleRad, car.wheelRotationRad, wheels);
    rig.arms?.update();
    const tyres = car.tyreVisuals!;
    const vehicle = (car as unknown as { vehicle: { wheels: { hubY: number }[] } }).vehicle;
    run.ticks.push({
      tick,
      s,
      armMissMm: armTipMissMm(rig),
      corners: rig.corners.map((c, i) => ({
        drawnHubMm: c.steer.position.y * 1000,
        physHubMm: physicsHubInCarMm(car, PHYSICS_WHEEL[i]),
        deflMm: tyres[i].verticalDeflectionM * 1000,
        squashMm: (c.tyre?.axleDropM ?? 0) * 1000,
        onRoad: tyres[i].onRoad,
        gapMm: tyres[i].verticalDeflectionM > 0 ? tyreGapMm(c, rig.radius[i], c.tyre?.halfWidthM ?? 0.16, wheels, ground) : Number.NaN,
      })),
    });
    run.states.push(structuredClone(captureCarState(car, blankCarState())));
    run.hubWorldY.push(PHYSICS_WHEEL.map((k) => vehicle.wheels[k].hubY));
  }
  return run;
}

/** Worst per-tick change of the drawn hub against the physics' (mm), per corner, and the drawn − physics range */
export function hubStepStats(run: KerbRun, stride = 1): { maxStepDiffMm: number[]; maxDrawnStepMm: number[]; maxPhysStepMm: number[]; offsetMm: [number, number][] } {
  const n = run.ticks[0]?.corners.length ?? 0;
  const maxStepDiffMm = new Array(n).fill(0);
  const maxDrawnStepMm = new Array(n).fill(0);
  const maxPhysStepMm = new Array(n).fill(0);
  const offsetMm: [number, number][] = Array.from({ length: n }, () => [Infinity, -Infinity]);
  for (let t = 0; t < run.ticks.length; t++) {
    for (let i = 0; i < n; i++) {
      const c = run.ticks[t].corners[i];
      const off = c.drawnHubMm - c.physHubMm;
      offsetMm[i][0] = Math.min(offsetMm[i][0], off);
      offsetMm[i][1] = Math.max(offsetMm[i][1], off);
      if (t < stride) continue;
      const a = run.ticks[t - stride].corners[i];
      const dd = c.drawnHubMm - a.drawnHubMm;
      const dp = c.physHubMm - a.physHubMm;
      maxStepDiffMm[i] = Math.max(maxStepDiffMm[i], Math.abs(dd - dp));
      maxDrawnStepMm[i] = Math.max(maxDrawnStepMm[i], Math.abs(dd));
      maxPhysStepMm[i] = Math.max(maxPhysStepMm[i], Math.abs(dp));
    }
  }
  return { maxStepDiffMm, maxDrawnStepMm, maxPhysStepMm, offsetMm };
}

/**
 * Over the ticks the physics' tyre is loaded, per corner: the most the drawn tyre floats over the road (mm, its highest
 * clearance), and the most its reach into the road differs from the physics' deflection (mm, either way)
 */
export function gapStats(run: KerbRun): { maxFloatMm: number[]; maxReachVsDeflMm: number[] } {
  const n = run.ticks[0]?.corners.length ?? 0;
  const maxFloatMm = new Array(n).fill(-Infinity);
  const maxReachVsDeflMm = new Array(n).fill(0);
  for (const t of run.ticks) {
    t.corners.forEach((c, i) => {
      if (Number.isNaN(c.gapMm)) return;
      maxFloatMm[i] = Math.max(maxFloatMm[i], c.gapMm);
      maxReachVsDeflMm[i] = Math.max(maxReachVsDeflMm[i], Math.abs(-c.gapMm - c.deflMm));
    });
  }
  return { maxFloatMm, maxReachVsDeflMm };
}

/** A small seeded generator, so the worker path's frame timing is the same every run */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface WorkerPathStats {
  frames: number;
  /** Drawn world hub height − the physics' at the frame's time (mm), per corner: its mean, and the worst off the mean */
  meanErrMm: number[];
  maxDevMm: number[];
  /** Worst frame-to-frame change of that error (mm): what shows as jitter */
  maxFrameJitterMm: number[];
}

/**
 * The worker path: each 60 fps frame takes the newest state at least `latency` old (0 to `maxLatencyS`, seeded), clones
 * it as the message does, applies it to a `CarStateView` and carries it forward to the frame's time (`carryForward`),
 * then seats `rig` on the view. The physics' hub at the frame's time is interpolated between the ticks around it.
 * `useRate` false drops the hubs' rate (the hub held in the car frame while the pose is carried).
 */
export function workerPath(rig: Lc26Rig, run: KerbRun, maxLatencyS: number, useRate = true, seed = 7): WorkerPathStats {
  const view = new CarStateView(structuredClone(run.car.telemetry));
  const wheels: WheelSeating = { ground: run.ground, position: view.worldPosition, quaternion: view.worldQuaternion, hubs: true, leadS: 0 };
  const rand = mulberry32(seed);
  const n = rig.corners.length;
  const errs: number[][] = Array.from({ length: n }, () => []);
  const frameS = 1 / 60;
  const endS = (run.states.length - 1) * TICK_S;
  for (let t = 4 * TICK_S; t < endS; t += frameS) {
    const latency = rand() * maxLatencyS;
    const k = Math.max(0, Math.min(run.states.length - 1, Math.floor((t - latency) / TICK_S)));
    const state = structuredClone(run.states[k]);
    if (!useRate && state.tyres) for (const tyre of state.tyres) tyre.hubRateInCarMs = 0;
    view.apply(state);
    view.carryForward(t - k * TICK_S);
    wheels.tyres = view.tyreVisuals;
    updateCorners(rig.corners, 0, view.wheelRotationRad, wheels);
    const f = t / TICK_S;
    const k0 = Math.min(run.states.length - 2, Math.floor(f));
    const u = f - k0;
    rig.corners.forEach((c, i) => {
      _p.copy(c.steer.position).applyQuaternion(view.worldQuaternion).add(view.worldPosition);
      const truth = run.hubWorldY[k0][i] * (1 - u) + run.hubWorldY[k0 + 1][i] * u;
      errs[i].push((_p.y - truth) * 1000);
    });
  }
  const meanErrMm = errs.map((e) => e.reduce((a, b) => a + b, 0) / e.length);
  const maxDevMm = errs.map((e, i) => Math.max(...e.map((x) => Math.abs(x - meanErrMm[i]))));
  const maxFrameJitterMm = errs.map((e) => {
    let worst = 0;
    for (let j = 1; j < e.length; j++) worst = Math.max(worst, Math.abs(e[j] - e[j - 1]));
    return worst;
  });
  return { frames: errs[0]?.length ?? 0, meanErrMm, maxDevMm, maxFrameJitterMm };
}
