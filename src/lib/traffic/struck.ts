import { resolveCarToCarObbCollision, type RigidBodyCollisionCar } from "@/lib/sim/track-evolution";
import { DRIVES, STRUCK, type TrafficCar } from "./car";
import { dentCar } from "./dents";
import type { ParkedCars } from "./parked";
import { STEP_S, type TrafficState } from "./state";

/**
 * Cars that something has hit: each a box that slides on its locked wheels until it stands, off walls and into other
 * cars, which are then hit in turn. The same contact as between the race cars (sim/track-evolution.ts).
 */

const SUBSTEPS = 4;
const DT = STEP_S / SUBSTEPS;
/** A locked tyre on asphalt */
const GRIP = 0.72;
const G = 9.81;
/** Under this it stands (m/s, rad/s) */
const REST_MS = 0.12;
const REST_RADS = 0.05;

const bodyA: RigidBodyCollisionCar = { x: 0, y: 0, z: 0, fwdX: 1, fwdZ: 0, vx: 0, vz: 0, yawRateRadS: 0, massKg: 0, yawInertiaKgM2: 0, halfLengthM: 0, halfWidthM: 0 };
const bodyB: RigidBodyCollisionCar = { ...bodyA };

/** A car's yaw inertia (kg m2), as a box of its size, a little lighter at its ends */
export const inertiaOf = (massKg: number, lengthM: number, widthM: number) => (massKg * (lengthM * lengthM + widthM * widthM)) / 13;

/** A car of the traffic as the contact solver takes it */
export function bodyOf(car: TrafficCar, out: RigidBodyCollisionCar): RigidBodyCollisionCar {
  out.x = car.x;
  out.y = car.y;
  out.z = car.z;
  out.fwdX = car.dirX;
  out.fwdZ = car.dirZ;
  out.vx = car.mode === DRIVES ? car.dirX * car.v : car.vx;
  out.vz = car.mode === DRIVES ? car.dirZ * car.v : car.vz;
  out.yawRateRadS = car.spin;
  out.massKg = car.massKg;
  out.yawInertiaKgM2 = inertiaOf(car.massKg, car.lengthM, car.halfWidthM * 2);
  out.halfLengthM = car.lengthM / 2;
  out.halfWidthM = car.halfWidthM;
  return out;
}

export class StruckCars {
  private readonly bays: number[] = [];

  constructor(
    private readonly state: TrafficState,
    private readonly parked: ParkedCars,
    /** A car that is hit in turn, and one that stood at the kerb (null: there is no room for another car) */
    private readonly strike: (car: TrafficCar, vx: number, vz: number, spin: number) => void,
    private readonly unpark: (bay: number) => TrafficCar | null,
  ) {}

  /** One step of a car that was hit */
  move(car: TrafficCar): void {
    this.meetOthers(car, this.coast(car));
  }

  /** Its own motion only, and whether it moved */
  coast(car: TrafficCar): boolean {
    const moves = car.vx !== 0 || car.vz !== 0 || car.spin !== 0;
    if (moves) {
      for (let i = 0; i < SUBSTEPS; i++) this.slide(car);
      if (Math.hypot(car.vx, car.vz) < REST_MS && Math.abs(car.spin) < REST_RADS) car.vx = car.vz = car.spin = 0;
      car.stillS = 0;
    } else car.stillS += STEP_S;
    return moves;
  }

  private slide(car: TrafficCar): void {
    const inertia = inertiaOf(car.massKg, car.lengthM, car.halfWidthM * 2);
    const arm = car.baseM / 2;
    let [fx, fz, torque] = [0, 0, 0];
    for (const at of [arm, -arm]) {
      const rx = car.dirX * at;
      const rz = car.dirZ * at;
      const vx = car.vx + car.spin * rz;
      const vz = car.vz - car.spin * rx;
      const speed = Math.hypot(vx, vz);
      // (eased near a stand, so that it comes to rest instead of trembling)
      const grip = (GRIP * G * car.massKg * 0.5 * Math.min(1, speed / 0.25)) / Math.max(speed, 1e-3);
      fx -= vx * grip;
      fz -= vz * grip;
      torque += rz * (-vx * grip) - rx * (-vz * grip);
    }
    car.vx += (fx / car.massKg) * DT;
    car.vz += (fz / car.massKg) * DT;
    car.spin += (torque / inertia) * DT;
    const [x, z, dirX, dirZ] = [car.x, car.z, car.dirX, car.dirZ];
    const [cos, sin] = [Math.cos(car.spin * DT), Math.sin(car.spin * DT)];
    car.x += car.vx * DT;
    car.z += car.vz * DT;
    car.dirX = dirX * cos + dirZ * sin;
    car.dirZ = dirZ * cos - dirX * sin;
    const wall = this.inWall(car);
    if (wall === 0) return;
    const speed = Math.hypot(car.vx, car.vz);
    if (speed > 0) {
      const [wx, wz, nx, nz] = [car.x + car.dirX * wall, car.z + car.dirZ * wall, -car.vx / speed, -car.vz / speed];
      dentCar(car, wx, wz, nx, nz, speed, Infinity);
      this.state.crashed(car, null, false, wx, wz, nx, nz, speed);
    }
    car.x = x;
    car.z = z;
    car.dirX = dirX;
    car.dirZ = dirZ;
    car.vx *= -0.15;
    car.vz *= -0.15;
    car.spin *= -0.3;
  }

  /** Which of its ends is in a wall: how far ahead of its middle (m), or 0 */
  private inWall(car: TrafficCar): number {
    const { hides } = this.state.net;
    for (const at of [car.lengthM / 2, -car.lengthM / 2]) {
      if (hides.inside(car.x + car.dirX * at, car.z + car.dirZ * at)) return at;
    }
    return 0;
  }

  private meetOthers(car: TrafficCar, moves: boolean): void {
    const { cars } = this.state;
    for (let i = 0; i < this.state.used; i++) {
      const o = cars[i];
      if (!o.on || o === car || (o.mode === STRUCK && (!moves || o.index < car.index)) || !isNear(car, o.x, o.z, o.lengthM)) continue;
      this.meet(car, o);
    }
    if (!moves) return;
    const n = this.parked.near(car.x, car.z, car.lengthM / 2 + 3.5, this.bays);
    for (let i = 0; i < n; i++) {
      const bay = this.bays[i];
      const { model } = this.parked;
      // (only one that is really touched becomes a car of the traffic)
      const o = this.touchesBay(car, bay, model[bay]) ? this.unpark(bay) : null;
      if (o) this.meet(car, o);
    }
  }

  /** The size of a car model: set by the simulation, which knows them */
  sizeOf: (model: number) => { length: number; width: number } = () => ({ length: 4.5, width: 1.8 });

  private touchesBay(car: TrafficCar, bay: number, model: number): boolean {
    const { parked } = this;
    const size = this.sizeOf(model);
    bodyOf(car, bodyA);
    bodyB.x = parked.x[bay];
    bodyB.y = car.y;
    bodyB.z = parked.z[bay];
    bodyB.fwdX = parked.dirX[bay];
    bodyB.fwdZ = parked.dirZ[bay];
    bodyB.vx = bodyB.vz = bodyB.yawRateRadS = 0;
    bodyB.halfLengthM = size.length / 2;
    bodyB.halfWidthM = size.width / 2;
    bodyB.massKg = 1450;
    bodyB.yawInertiaKgM2 = 2500;
    return resolveCarToCarObbCollision(bodyA, bodyB).collided;
  }

  private meet(car: TrafficCar, o: TrafficCar): void {
    const hit = resolveCarToCarObbCollision(bodyOf(car, bodyA), bodyOf(o, bodyB));
    if (!hit.collided) return;
    if (hit.impactSpeedMs < 0.05 && o.mode !== DRIVES) {
      // Two that lie against each other: apart, and at rest
      car.x += hit.posDeltaA[0];
      car.z += hit.posDeltaA[1];
      return;
    }
    dentCar(car, hit.contactX, hit.contactZ, -hit.nx, -hit.nz, hit.impactSpeedMs, o.massKg);
    dentCar(o, hit.contactX, hit.contactZ, hit.nx, hit.nz, hit.impactSpeedMs, car.massKg);
    this.state.crashed(o, car, false, hit.contactX, hit.contactZ, hit.nx, hit.nz, hit.impactSpeedMs);
    car.x += hit.posDeltaA[0];
    car.z += hit.posDeltaA[1];
    car.vx += hit.velDeltaA[0];
    car.vz += hit.velDeltaA[1];
    car.spin += hit.yawDeltaA;
    this.strike(o, bodyB.vx + hit.velDeltaB[0], bodyB.vz + hit.velDeltaB[1], bodyB.yawRateRadS + hit.yawDeltaB);
    o.x += hit.posDeltaB[0];
    o.z += hit.posDeltaB[1];
  }
}

const isNear = (car: TrafficCar, x: number, z: number, lengthM: number) => Math.abs(car.x - x) + Math.abs(car.z - z) < (car.lengthM + lengthM) * 0.8;
