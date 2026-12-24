import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { BLINK_HAZARD, BLINK_LEFT, BLINK_RIGHT, DRIVES, type TrafficCar, type TrafficKind } from "@/lib/traffic/car";
import { BREAKS, DENT_FLOATS, dentShift, DENTS, hurtAt } from "@/lib/traffic/dents";
import type { TrafficSim } from "@/lib/traffic/sim";
import { getFlareTexture, HEADLIGHT_SPOT_HEIGHT_LIFT_M, LOW_BEAM_AIM_M, LOW_BEAM_AIM_Y_M, MERGED_SPOT_INTENSITY_MULT, type HeadlightBeam } from "./car-headlights";
import { carShadowProxyMaterial } from "./car-shadow-proxy";
import { CONTACT_SHADOW_RENDER_ORDER, contactShadowMaterial } from "./contact-shadow";
import { SHADOW_PROXY_LAYER } from "./layers";
import { HEAD_L, HEAD_R, LAMP_BRAKE, LAMP_BROKEN, LAMP_LEFT, LAMP_LIGHTS, LAMP_RIGHT, TAIL_L, TAIL_R, type TrafficMaterial } from "./traffic-material";
import type { DrawnModel } from "./traffic-models";

/**
 * Draws a city's traffic (traffic/sim.ts), driving and parked: one instanced draw per model and level of detail, all
 * with one material, and one each for the wheels, the sun's shadows, the shadows on the ground and the lamps' glow at
 * night. In every buffer the parked cars come first; they are only written again once the camera has moved on.
 */

/** A car that drives is drawn this far (m): a room's host simulates some that are far further off (traffic/room-host.ts) */
const DRIVEN_M = 850;
/** Parked cars are drawn this far (m), and picked again after the camera has moved this far (m) */
const PARKED_M = 430;
const PARKED_MOVE_M = 6;
/** Shadows of the sun, and the soft ones under the cars, up to here (m) */
const CAST_M = 170;
const CONTACT_M = 130;
/** Lamps glow up to here (m); from this far on, a pair is one */
const GLOW_M = 700;
const PAIR_M = 110;
/** A car keeps its level until this much past the switch */
const HYSTERESIS = 0.06;
/** Cars whose headlights light the road: the nearest few, this near (m) */
const BEAMS = 8;
const BEAM_M = 120;
const BEAM_INTENSITY = 230;
const BEAM_RANGE_M = 190;
/** Room in the buffers, for each model and level and for what all share */
const ROOM = [36, 140, 420];
const ROOM_SHARED = 420;
/** A wheel whose corner is pushed in moves with it by this much, and leans by this much for a metre (rad), at most so far */
const WHEEL_GOES = 0.8;
const WHEEL_LEANS = 1.1;
const WHEEL_LEANS_MOST = 0.35;

/** The body dips and rises with the pedals, this much (rad per m/s2) */
const DIVE = 0.0065;

/** What people drive (sRGB, and how common) */
type Palette = readonly (readonly [color: number, share: number])[];
const CARS: Palette = [
  // (fewer white and silver ones than on a real street: under lamps and in headlights both look white, a whole queue of them)
  [0xe9e9e6, 14],
  [0x101113, 17],
  [0x55595d, 14],
  [0xa9adb0, 11],
  [0x2c3034, 7],
  [0x1f3557, 9],
  [0x35618f, 6],
  [0x7c1518, 7],
  [0xa8231f, 5],
  [0x5b4a3b, 3],
  [0xb8a98b, 3],
  [0x24402f, 3],
  [0xc7772a, 1],
];
const PALETTES: Readonly<Record<TrafficKind, Palette>> = {
  car: CARS,
  taxi: [[0xf0a80c, 1]],
  van: [
    [0xecebe7, 7],
    [0xa9adb0, 2],
    [0x2c3034, 1],
    [0x24476e, 1],
  ],
  truck: [
    [0xe4e4e0, 4],
    [0x1f4a86, 2],
    [0x8e1c1c, 2],
    [0x2f4a36, 1],
  ],
  bus: [
    [0xd9dcdc, 2],
    [0x1f5d8c, 1],
  ],
};

const _color = new THREE.Color();
/** The colour of a car from its `paint` (0..1), into `out` */
export function paintOf(kind: TrafficKind, paint: number, out: THREE.Color): THREE.Color {
  const palette = PALETTES[kind];
  let left = paint * palette.reduce((sum, [, share]) => sum + share, 0);
  for (const [color, share] of palette) {
    if (left < share) return out.setHex(color);
    left -= share;
  }
  return out.setHex(palette[0][0]);
}

/** How far the car that is put in came since the last frame (m): what Ultra's motion vectors go by, as its slot changes hands */
const _move = new THREE.Vector3();
/** ... and what is bent on it (traffic/dents.ts), or null: nothing */
let _dents: Float32Array | null = null;
const CAR_FLOATS = 8 + DENTS * DENT_FLOATS;

/** One instanced draw: the parked cars' part first, then what moves */
class Instances {
  readonly mesh: THREE.InstancedMesh;
  private readonly at: Float32Array;
  /** r, g, b and the lamps' bits (`aCar`), how far it came since the last frame (`aMove`), then its dents (`aDentA`..) */
  private readonly car: THREE.InstancedInterleavedBuffer | null;
  private readonly color: Float32Array | null;
  private readonly room: number;
  private fixed = 0;
  private from = 0;
  count = 0;

  constructor(parent: THREE.Object3D, name: string, geometry: THREE.BufferGeometry, material: THREE.Material, room: number, kind: "car" | "plain" | "colored") {
    const mesh = new THREE.InstancedMesh(geometry, material, room);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.car = kind === "car" ? new THREE.InstancedInterleavedBuffer(new Float32Array(room * CAR_FLOATS), CAR_FLOATS) : null;
    if (this.car) {
      this.car.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute("aCar", new THREE.InterleavedBufferAttribute(this.car, 4, 0));
      geometry.setAttribute("aMove", new THREE.InterleavedBufferAttribute(this.car, 3, 4));
      ["aDentA", "aDentB", "aDentC"].forEach((name, k) => geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(this.car!, 4, 8 + k * DENT_FLOATS)));
    }
    if (kind === "colored") {
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(room * 3), 3);
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    this.color = (mesh.instanceColor?.array as Float32Array | undefined) ?? null;
    this.at = mesh.instanceMatrix.array as Float32Array;
    this.room = room;
    mesh.name = name;
    // Filled with what is near: the cameras' views overlap (the mirrors, the probe)
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = false;
    // One of nothing until it is first filled, so that the loading's warm-up builds its program
    mesh.count = 1;
    parent.add(mesh);
    this.mesh = mesh;
  }

  /** From here on: everything anew, or only what moves */
  begin(all: boolean): void {
    this.count = this.from = all ? 0 : this.fixed;
  }

  /** What was put in so far stays */
  fix(): void {
    this.fixed = this.count;
  }

  /** The next one, at a matrix (its first 16 numbers); false when it is full */
  put(m: Float32Array, r = 0, g = 0, b = 0, lamps = 0): boolean {
    const i = this.count;
    if (i >= this.room) return false;
    this.at.set(m, i * 16);
    if (this.car) {
      const a = this.car.array;
      const k = i * CAR_FLOATS;
      a[k] = r;
      a[k + 1] = g;
      a[k + 2] = b;
      a[k + 3] = lamps;
      a[k + 4] = _move.x;
      a[k + 5] = _move.y;
      a[k + 6] = _move.z;
      if (_dents) a.set(_dents, k + 8);
      else a.fill(0, k + 8, k + CAR_FLOATS);
    } else if (this.color) {
      this.color[i * 3] = r;
      this.color[i * 3 + 1] = g;
      this.color[i * 3 + 2] = b;
    }
    this.count++;
    return true;
  }

  end(): void {
    const { mesh, count, from } = this;
    mesh.count = count;
    mesh.visible = count > 0;
    if (count <= from) return;
    upload(mesh.instanceMatrix, from, count, 16);
    if (this.car) upload(this.car, from, count, CAR_FLOATS);
    if (mesh.instanceColor) upload(mesh.instanceColor, from, count, 3);
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }
}

/** Sends the instances from..to on: together with what an earlier frame wrote and nobody has drawn yet */
function upload(attribute: THREE.InstancedBufferAttribute | THREE.InstancedInterleavedBuffer, from: number, to: number, size: number): void {
  let [start, end] = [from * size, to * size];
  for (const r of attribute.updateRanges) {
    start = Math.min(start, r.start);
    end = Math.max(end, r.start + r.count);
  }
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(start, end - start);
  attribute.needsUpdate = true;
}

/** What a car's shadow is cast by, in a box of 1 x 1 x 1 m round its place on the ground: a car's, and one that is tall all over */
function casterGeometry(tall: boolean): THREE.BufferGeometry {
  const box = (w: number, h: number, l: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, l).translate(x, y, z);
  const parts = tall ? [box(0.96, 0.82, 0.98, 0, 0.57, 0)] : [box(0.94, 0.4, 0.97, 0, 0.4, 0), box(0.76, 0.36, 0.46, 0, 0.78, -0.08)];
  const [r, z] = tall ? [0.16, 0.3] : [0.22, 0.3];
  for (const side of [0.4, -0.4]) for (const along of [z, -z]) parts.push(box(0.13, r * 2, r * 0.62, side, r, along));
  for (const g of parts) {
    g.deleteAttribute("normal");
    g.deleteAttribute("uv");
  }
  return mergeGeometries(parts)!;
}

interface Drawn {
  model: DrawnModel;
  levels: Instances[];
  wheels: Instances | null;
  tall: boolean;
}

/** How the traffic is lit in this frame */
export interface TrafficLight {
  /** The cars drive with their lights on */
  lights: boolean;
  /** 0 day .. 1 night */
  night: number;
}

const _m = new Float32Array(16);
const _w = new Float32Array(16);
const _g = new Float32Array(16);
const _shift = { x: 0, z: 0 };

export class TrafficCars {
  /** Goes into the scene itself, not under the circuit: the sun's cached shadows would keep the cars where they were */
  readonly group = new THREE.Group();
  private readonly drawn: Drawn[];
  private readonly all: Instances[] = [];
  private readonly lowCast: Instances;
  private readonly tallCast: Instances;
  private readonly contact: Instances | null;
  private readonly glow: Instances | null;
  private readonly glowMaterial: THREE.MeshBasicMaterial | null;
  private readonly level = new Uint8Array(1024);
  private readonly dive = new Float32Array(1024);
  /** The colour of the car in each place of the pool: for its id */
  private readonly paintId = new Int32Array(1024).fill(-1);
  private readonly paint = new Float32Array(1024 * 3);
  /** Its broken lamps: worked out again when it has been hit again */
  private readonly broken = new Uint8Array(1024);
  private readonly brokenAt = new Uint16Array(1024);
  /** Where it was drawn last */
  private readonly shown = new Float32Array(1024 * 3);
  private readonly bays: number[] = [];
  private readonly parkedAt = new THREE.Vector3(Infinity, 0, 0);
  private parkedVersion = -1;
  private readonly eye = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly above = new THREE.Vector3();
  private zoom = 1;
  private lit = false;
  /** The nearest with their headlights on: where they are and how far */
  private readonly beamOf: { x: number; y: number; z: number; dirX: number; dirZ: number; climb: number; model: number; far: number; broken: number }[] = Array.from({ length: BEAMS }, () => ({ x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, climb: 0, model: 0, far: 0, broken: 0 }));
  private beams = 0;

  constructor(
    models: readonly DrawnModel[],
    private readonly surface: TrafficMaterial,
  ) {
    this.group.name = "CityTraffic";
    this.group.matrixAutoUpdate = false;
    const add = (...args: [name: string, geometry: THREE.BufferGeometry, material: THREE.Material, room: number, kind: "car" | "plain" | "colored"]) => {
      const made = new Instances(this.group, ...args);
      this.all.push(made);
      return made;
    };
    const { material } = surface;
    this.drawn = models.map((model) => {
      const levels = model.levels.map((l, i) => add(`Traffic_${model.id}_${i}`, l.geometry, material, ROOM[Math.min(i, ROOM.length - 1)], "car"));
      const wheels = model.wheel ? add(`Traffic_${model.id}_wheels`, model.wheel, material, ROOM[0] * 4, "car") : null;
      for (const l of wheels ? [...levels, wheels] : levels) l.mesh.receiveShadow = true;
      return { model, levels, wheels, tall: model.kind === "van" || model.kind === "truck" || model.kind === "bus" };
    });
    const cast = (name: string, tall: boolean) => {
      const made = add(name, casterGeometry(tall), carShadowProxyMaterial(), ROOM_SHARED, "plain");
      made.mesh.layers.set(SHADOW_PROXY_LAYER);
      made.mesh.castShadow = true;
      return made;
    };
    this.lowCast = cast("TrafficShadowLow", false);
    this.tallCast = cast("TrafficShadowTall", true);
    const soft = contactShadowMaterial();
    this.contact = soft ? add("TrafficContactShadow", new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), soft, ROOM_SHARED, "plain") : null;
    if (this.contact) this.contact.mesh.renderOrder = CONTACT_SHADOW_RENDER_ORDER;
    const flare = getFlareTexture();
    // (both sides: a mirror's camera looks the other way)
    this.glowMaterial = flare ? new THREE.MeshBasicMaterial({ map: flare, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide }) : null;
    this.glow = this.glowMaterial ? add("TrafficGlow", new THREE.PlaneGeometry(1, 1), this.glowMaterial, ROOM_SHARED * 2, "colored") : null;
    if (this.glow) this.glow.mesh.renderOrder = 3;
    _m.fill(0);
    for (const i of this.all) i.put(_m);
  }

  /** Once a drawn frame. `alpha`: how far between the last step and this one; `nowS`: for the indicators; `dtS`: since the last frame; `parkedOnly`: without those that drive */
  update(sim: TrafficSim, alpha: number, camera: THREE.PerspectiveCamera, light: TrafficLight, nowS: number, dtS: number, parkedOnly = false): void {
    const { eye, look, parkedAt } = this;
    eye.setFromMatrixPosition(camera.matrixWorld);
    look.setFromMatrixColumn(camera.matrixWorld, 2).negate();
    this.right.setFromMatrixColumn(camera.matrixWorld, 0);
    this.above.setFromMatrixColumn(camera.matrixWorld, 1);
    // A long lens brings a car nearer
    this.zoom = 1 / Math.min(Math.max(camera.projectionMatrix.elements[5] / 1.7, 1), 5);
    this.lit = light.lights;
    this.surface.uniforms.uLcTrafficLamps.value = 1 - 0.55 * light.night;
    const { parked } = sim;
    const again = parked.version !== this.parkedVersion || eye.distanceToSquared(parkedAt) > PARKED_MOVE_M * PARKED_MOVE_M;
    for (const i of this.all) i.begin(again);
    this.beams = 0;
    if (again) {
      this.parkedVersion = parked.version;
      parkedAt.copy(eye);
      _move.set(0, 0, 0);
      const n = parked.near(eye.x, eye.z, PARKED_M, this.bays);
      for (let k = 0; k < n; k++) {
        const bay = this.bays[k];
        paintOf(this.drawn[parked.model[bay]].model.kind, parked.paint[bay], _color);
        this.place(parked.model[bay], parked.x[bay], sim.net.bays.y[bay], parked.z[bay], parked.dirX[bay], parked.dirZ[bay], sim.net.bays.climb[bay], 0, 0, 0, _color.r, _color.g, _color.b, 0, -1);
      }
      for (const i of this.all) i.fix();
    }
    if (!parkedOnly) {
      for (let i = 0; i < sim.used; i++) {
        const car = sim.cars[i];
        if (car.on && (car.x - eye.x) ** 2 + (car.z - eye.z) ** 2 < DRIVEN_M * DRIVEN_M) this.drive(car, alpha, nowS, dtS, light);
      }
    }
    for (const i of this.all) i.end();
    if (this.glowMaterial) this.glowMaterial.opacity = 0.25 + 0.75 * light.night;
  }

  /** One car of the traffic, between its last two steps */
  private drive(car: TrafficCar, alpha: number, nowS: number, dtS: number, light: TrafficLight): void {
    const { index } = car;
    const p = index * 3;
    const fresh = this.paintId[index] !== car.id;
    if (fresh) {
      this.paintId[index] = car.id;
      paintOf(car.kind, car.paint, _color).toArray(this.paint, p);
      this.dive[index] = 0;
      this.level[index] = 255;
      this.broken[index] = this.brokenAt[index] = 0;
    }
    if (this.brokenAt[index] !== car.knocks) {
      this.brokenAt[index] = car.knocks;
      this.broken[index] = this.brokenLamps(car);
    }
    const x = car.lastX + (car.x - car.lastX) * alpha;
    const y = car.lastY + (car.y - car.lastY) * alpha;
    const z = car.lastZ + (car.z - car.lastZ) * alpha;
    if (fresh) _move.set(0, 0, 0);
    else _move.set(x - this.shown[p], y - this.shown[p + 1], z - this.shown[p + 2]);
    this.shown[p] = x;
    this.shown[p + 1] = y;
    this.shown[p + 2] = z;
    let dirX = car.lastDirX + (car.dirX - car.lastDirX) * alpha;
    let dirZ = car.lastDirZ + (car.dirZ - car.lastDirZ) * alpha;
    const long = Math.hypot(dirX, dirZ);
    dirX /= long;
    dirZ /= long;
    const pedals = car.mode === DRIVES && car.v > 0.05 ? car.a : 0;
    this.dive[index] += (pedals * DIVE - this.dive[index]) * Math.min(1, dtS * 6);
    // Every indicator has a beat of its own
    const blinks = car.blink !== 0 && (nowS * (1.38 + (index % 7) * 0.03) + index * 0.37) % 1 < 0.5;
    const lights = light.lights && !car.parked;
    const lamps =
      (car.braking ? LAMP_BRAKE : 0) +
      (blinks && (car.blink === BLINK_LEFT || car.blink === BLINK_HAZARD) ? LAMP_LEFT : 0) +
      (blinks && (car.blink === BLINK_RIGHT || car.blink === BLINK_HAZARD) ? LAMP_RIGHT : 0) +
      (lights ? LAMP_LIGHTS : 0);
    const rolled = car.lastRolled + (car.rolled - car.lastRolled) * alpha;
    const broken = this.broken[index];
    _dents = car.knocks > 0 ? car.dents : null;
    const far = this.place(car.model, x, y, z, dirX, dirZ, car.climb, this.dive[index], car.steer, rolled, this.paint[p], this.paint[p + 1], this.paint[p + 2], lamps + LAMP_BROKEN * broken, index);
    _dents = null;
    if (this.glow && far < GLOW_M && (lights || (light.night > 0.3 && lamps > 0))) this.shine(car.model, x, y, z, dirX, dirZ, car.climb, far, lamps, broken);
    if (lights && far < BEAM_M && (broken & (HEAD_L | HEAD_R)) !== (HEAD_L | HEAD_R)) this.noteBeam(car.model, x, y, z, dirX, dirZ, car.climb, far, broken);
  }

  private brokenLamps(car: TrafficCar): number {
    const { headAt, tailAt } = this.drawn[car.model].model;
    const gone = (at: THREE.Vector3, side: number, bit: number) => (hurtAt(car.dents, side * at.x, at.y, at.z) >= BREAKS.lamp ? bit : 0);
    return gone(headAt, 1, HEAD_L) | gone(headAt, -1, HEAD_R) | gone(tailAt, 1, TAIL_L) | gone(tailAt, -1, TAIL_R);
  }

  /** A car in the buffers of the level its distance asks for, with its wheels and shadows. Returns how far away it is */
  private place(model: number, x: number, y: number, z: number, dirX: number, dirZ: number, climb: number, dive: number, steer: number, rolled: number, r: number, g: number, b: number, lamps: number, index: number): number {
    const { eye, look } = this;
    const drawn = this.drawn[model];
    const [dx, dy, dz] = [x - eye.x, y + 0.7 - eye.y, z - eye.z];
    const far = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const d = far * this.zoom;
    const { levels } = drawn.model;
    let level = 0;
    while (level + 1 < levels.length && d >= levels[level + 1].from) level++;
    if (index >= 0) {
      const was = this.level[index];
      if (was < level && d < levels[level].from * (1 + HYSTERESIS)) level = was;
      this.level[index] = level;
    }
    // Behind the camera only the mirrors see it, and they are small
    if (level === 0 && levels.length > 1 && far > 14 && dx * look.x + dy * look.y + dz * look.z < -0.3 * far) level = 1;

    basis(_m, x, y, z, dirX, dirZ, climb);
    if (level === 0) {
      if (drawn.wheels) {
        const at = drawn.model.wheelsAt;
        const dents = _dents;
        _dents = null;
        for (let k = 0; k < at.length; k++) {
          _shift.x = _shift.z = 0;
          if (dents) dentShift(dents, at[k].x, at[k].y, at[k].z, _shift);
          wheelMatrix(_w, _m, at[k], k % 2 === 0 ? steer : 0, rolled / drawn.model.wheelRadius, at[k].x < 0, _shift.x * WHEEL_GOES, _shift.z * WHEEL_GOES);
          drawn.wheels.put(_w, r, g, b, 0);
        }
        _dents = dents;
      }
      basis(_w, x, y, z, dirX, dirZ, climb + dive);
      drawn.levels[0].put(_w, r, g, b, lamps);
    } else drawn.levels[level].put(_m, r, g, b, lamps);

    if (far > CAST_M) return far;
    const { width, length, height } = drawn.model;
    scaled(_w, _m, width, height, length, 0);
    (drawn.tall ? this.tallCast : this.lowCast).put(_w);
    if (far < CONTACT_M && this.contact) {
      scaled(_w, _m, width * 1.36, 1, length * 1.19, 0.02);
      this.contact.put(_w);
    }
    return far;
  }

  /** The glow round a car's lamps that look at the camera */
  private shine(model: number, x: number, y: number, z: number, dirX: number, dirZ: number, climb: number, far: number, lamps: number, broken: number): void {
    const m = this.drawn[model].model;
    const facing = (dirX * (this.eye.x - x) + dirZ * (this.eye.z - z)) / Math.max(far, 1);
    const front = facing > 0;
    const strength = Math.abs(facing);
    if (strength < 0.12) return;
    const at = front ? m.headAt : m.tailAt;
    const goneL = (broken & (front ? HEAD_L : TAIL_L)) !== 0;
    const goneR = (broken & (front ? HEAD_R : TAIL_R)) !== 0;
    const lights = lamps >= LAMP_LIGHTS;
    const brakes = (lamps & LAMP_BRAKE) !== 0;
    if (lights || (brakes && !front)) {
      // Headlights are aimed: bright from ahead, faint from the side
      const k = front ? 0.12 + 0.88 * strength ** 6 : (0.35 + 0.65 * strength) * (brakes ? 1 : 0.36);
      const size = front ? 0.55 + far * 0.0075 : (brakes ? 0.5 : 0.36) + far * 0.0035;
      const [r, g, b] = front ? [0.95 * k, 0.9 * k, 0.8 * k] : [0.95 * k, 0.05 * k, 0.03 * k];
      if (far > PAIR_M && !goneL && !goneR) this.quad(x, y, z, dirX, dirZ, climb, 0, at.y, at.z, size * 1.35, r, g, b);
      else for (const side of [1, -1]) if (!(side > 0 ? goneL : goneR)) this.quad(x, y, z, dirX, dirZ, climb, side * at.x, at.y, at.z, size, r, g, b);
    }
    if (far > PAIR_M) return;
    for (const [bit, side] of TURNS) {
      if (lamps & bit && !(side > 0 ? goneL : goneR)) this.quad(x, y, z, dirX, dirZ, climb, side * (m.width / 2 - 0.08), at.y, at.z, 0.42, 0.8 * strength, 0.3 * strength, 0.02);
    }
  }

  /** A square of glow at a place on a car, turned to the camera and a little towards it */
  private quad(x: number, y: number, z: number, dirX: number, dirZ: number, climb: number, side: number, up: number, along: number, size: number, r: number, g: number, b: number): void {
    const { eye, right, above } = this;
    const px = x + dirX * along + dirZ * side;
    const py = y + up + climb * along;
    const pz = z + dirZ * along - dirX * side;
    const [ex, ey, ez] = [eye.x - px, eye.y - py, eye.z - pz];
    const near = 0.3 / Math.max(Math.hypot(ex, ey, ez), 0.3);
    _g[0] = right.x * size;
    _g[1] = right.y * size;
    _g[2] = right.z * size;
    _g[4] = above.x * size;
    _g[5] = above.y * size;
    _g[6] = above.z * size;
    _g[8] = -this.look.x;
    _g[9] = -this.look.y;
    _g[10] = -this.look.z;
    _g[12] = px + ex * near;
    _g[13] = py + ey * near;
    _g[14] = pz + ez * near;
    _g[15] = 1;
    this.glow!.put(_g, r, g, b);
  }

  private noteBeam(model: number, x: number, y: number, z: number, dirX: number, dirZ: number, climb: number, far: number, broken: number): void {
    const { beamOf } = this;
    let i = this.beams;
    if (i === BEAMS) {
      if (far >= beamOf[BEAMS - 1].far) return;
      i--;
    } else this.beams++;
    const b = beamOf[i];
    b.x = x;
    b.y = y;
    b.z = z;
    b.dirX = dirX;
    b.dirZ = dirZ;
    b.climb = climb;
    b.model = model;
    b.far = far;
    b.broken = broken;
    for (; i > 0 && beamOf[i - 1].far > far; i--) {
      beamOf[i] = beamOf[i - 1];
      beamOf[i - 1] = b;
    }
  }

  /** The nearest cars' headlights on the road, into `out` from place `from`; returns how many there are then */
  collectBeams(out: HeadlightBeam[], from: number): number {
    if (!this.lit) return from;
    for (let i = 0; i < this.beams; i++) {
      const b = this.beamOf[i];
      const { model } = this.drawn[b.model];
      const slot = (out[from + i] ??= { pos: new THREE.Vector3(), dir: new THREE.Vector3(), intensity: 0, range: 1 });
      const up = model.headAt.y + HEADLIGHT_SPOT_HEIGHT_LIFT_M;
      const along = model.headAt.z;
      slot.pos.set(b.x + b.dirX * along, b.y + up + b.climb * along, b.z + b.dirZ * along);
      slot.dir.set(b.dirX, b.climb - (up - LOW_BEAM_AIM_Y_M) / LOW_BEAM_AIM_M, b.dirZ).normalize();
      slot.intensity = BEAM_INTENSITY * MERGED_SPOT_INTENSITY_MULT * (b.broken & (HEAD_L | HEAD_R) ? 0.5 : 1);
      slot.range = BEAM_RANGE_M;
    }
    return from + this.beams;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const i of this.all) i.dispose();
    this.glowMaterial?.dispose();
    this.surface.material.dispose();
    this.surface.uniforms.uLcTrafficMap.value.dispose();
  }
}

const TURNS = [
  [LAMP_LEFT, 1],
  [LAMP_RIGHT, -1],
] as const;

/** A car's matrix: its place on the ground, the way it looks and how much it climbs (three's order, +Z ahead, +X to its left) */
function basis(m: Float32Array, x: number, y: number, z: number, dirX: number, dirZ: number, climb: number): void {
  const k = 1 / Math.sqrt(1 + climb * climb);
  m[0] = dirZ;
  m[1] = 0;
  m[2] = -dirX;
  m[4] = -dirX * climb * k;
  m[5] = k;
  m[6] = -dirZ * climb * k;
  m[8] = dirX * k;
  m[9] = climb * k;
  m[10] = dirZ * k;
  m[12] = x;
  m[13] = y;
  m[14] = z;
  m[3] = m[7] = m[11] = 0;
  m[15] = 1;
}

/** `m` made as large as (sx, sy, sz), and lifted (m) */
function scaled(out: Float32Array, m: Float32Array, sx: number, sy: number, sz: number, lift: number): void {
  for (let i = 0; i < 3; i++) {
    out[i] = m[i] * sx;
    out[4 + i] = m[4 + i] * sy;
    out[8 + i] = m[8 + i] * sz;
    out[12 + i] = m[12 + i] + m[4 + i] * lift;
  }
  out[3] = out[7] = out[11] = 0;
  out[15] = 1;
}

/**
 * A wheel's: at its place on the car `m`, turned by `steer` (rad, + to the right) and rolled by `roll` (rad); a right one
 * looks the other way. One that was hit is pushed along by (`goesX`, `goesZ`) (m), its top further than its foot
 */
function wheelMatrix(out: Float32Array, m: Float32Array, at: THREE.Vector3, steer: number, roll: number, right: boolean, goesX: number, goesZ: number): void {
  const lean = Math.min(Math.max(-goesX * WHEEL_LEANS, -WHEEL_LEANS_MOST), WHEEL_LEANS_MOST);
  const [cl, sl] = [Math.cos(lean), Math.sin(lean)];
  const [cs, ss] = [Math.cos(steer), -Math.sin(steer)];
  // (turned about by half a circle, it rolls the other way round)
  const side = right ? -1 : 1;
  const [cr, sr] = [Math.cos(roll), Math.sin(roll) * side];
  // Its own axes on the car: x out of the wheel's face, y and z round it
  const ax = [side * cs, 0, -side * ss];
  const az = [side * ss, 0, side * cs];
  for (let i = 0; i < 3; i++) {
    const [ox, oy, mz] = [m[i], m[4 + i], m[8 + i]];
    const [mx, my] = [ox * cl + oy * sl, oy * cl - ox * sl];
    const x = mx * ax[0] + mz * ax[2];
    const zed = mx * az[0] + mz * az[2];
    out[i] = x;
    out[4 + i] = my * cr + zed * sr;
    out[8 + i] = zed * cr - my * sr;
    out[12 + i] = m[12 + i] + ox * (at.x + goesX) + oy * at.y + mz * (at.z + goesZ);
  }
  out[3] = out[7] = out[11] = 0;
  out[15] = 1;
}
