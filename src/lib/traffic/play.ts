import { resolveCarToCarObbCollision, type RigidBodyCollisionCar } from "@/lib/sim/track-evolution";
import type { V4RemoteFeed } from "@/lib/sim/v4-remote-cars";
import { DRIVES, KIND_MASS, STRUCK, type TrafficCar, type TrafficModel } from "./car";
import { dentCar } from "./dents";
import { parkedShare, type TrafficLevel, trafficPerKm } from "./level";
import type { TrafficNet } from "./net";
import { STEP_S, TrafficSim } from "./sim";
import type { TrafficPlayer } from "./loose";
import { bodyOf, inertiaOf } from "./struck";

/**
 * The traffic in a session: its fixed steps out of the frames' time, and the contact between it and the player's car.
 *
 * The player's car is moved by its own physics (V4, in a worker), which takes solid bodies near it (v4-remote-cars.ts,
 * as another player's car online): it feels and keeps its half of a contact, and says how hard it was. Here the traffic
 * car gets the other half, and is one that was hit from then on (struck.ts). No DOM, no three.js.
 */

/** The longest time one frame can bring (s): after a stall the traffic does not catch up */
const MOST_S = 0.24;
/** The physics' limits of a body (crates/lc-ai/src/world/remote.rs) */
const BODY_HALF_LENGTH_M = 4;
const BODY_KG = 3000;
const BODY_INERTIA = 10_000;
/** Bodies go to the physics from this near on (m), the nearest first */
const FEED_M = 45;
const FEED_PARKED_M = 26;
const FEED_MOST = 19;
/** A hit is worked out on an outline this much larger (m): the physics has pushed the cars apart already */
const REACH_M = 0.4;
/** Two that lean against each other push, up to this fast (m/s): a real hit comes from the physics */
const PUSH_MS = 1.6;
const PUSH_REACH_M = 0.05;
const PUSH_LEAST_MS = 0.12;
/** The physics tells of the same hit more than once within this (s) */
const SAME_HIT_S = 0.3;
/** Traffic comes to rest in its queues for so long before anyone sees it (s) */
const SETTLE_S = 12;

/** The player's car against one of the traffic: for whatever wants to know (damage on traffic cars, the statistics) */
export interface TrafficTouch {
  car: TrafficCar;
  /** How fast they met (m/s) */
  impactMs: number;
  /** Where (m) */
  x: number;
  z: number;
}

const body = (): RigidBodyCollisionCar => ({ x: 0, y: 0, z: 0, fwdX: 1, fwdZ: 0, vx: 0, vz: 0, yawRateRadS: 0, massKg: 1200, yawInertiaKgM2: 1800, halfLengthM: 2.2, halfWidthM: 0.95 });

export class TrafficPlay {
  readonly sim: TrafficSim;
  /** How far the drawn moment is between the last step and the newest (0..1) */
  alpha = 1;
  /** The player's car touched one of the traffic's */
  onTouch: ((touch: TrafficTouch) => void) | null = null;
  /** The player's car's mass (kg) and yaw inertia (kg m2) */
  massKg = 1200;
  yawInertiaKgM2 = 1800;
  /** The road's height at a place near `y`, or null */
  ground: ((x: number, z: number, y: number) => number | null) | null = null;

  private left = 0;
  private level: TrafficLevel | null = null;
  private settled = false;
  private readonly near: TrafficCar[] = [];
  private readonly bays: number[] = [];
  private readonly me = body();
  private readonly other = body();
  private readonly touch: TrafficTouch;
  /** Who goes to the physics: how far (m), and the place in the pool, or a parked car's space as -1 - space */
  private readonly far = new Float32Array(FEED_MOST);
  private readonly who = new Int32Array(FEED_MOST);
  private fed = 0;
  private readonly carKeys: { id: number; key: string; rear: string }[] = [];
  private readonly bayKeys: string[] = [];

  constructor(net: TrafficNet, models: readonly TrafficModel[], seed: number) {
    this.sim = new TrafficSim(net, models, seed);
    this.touch = { car: this.sim.cars[0], impactMs: 0, x: 0, z: 0 };
  }

  /** The player's setting, and the hour of the day (0..24) */
  setLevel(level: TrafficLevel, hour: number): void {
    const { sim } = this;
    sim.perKm = trafficPerKm(level, hour);
    if (level === this.level) return;
    // Chosen anew: the streets change at once
    this.level = level;
    sim.parked.fill(parkedShare(level));
    sim.clear();
    this.settled = false;
  }

  /**
   * The cars are not this game's to make: a room's guest shows its host's (room-guest.ts), and one that has lost its
   * host carries on with them. Nothing is cleared, and nothing settles first
   */
  follow(level: TrafficLevel): void {
    this.level = level;
    this.sim.parked.fill(parkedShare(level));
    this.settled = true;
    this.left = 0;
    this.alpha = 1;
  }

  /** Whether there is any at all */
  get on(): boolean {
    return this.level !== null && this.level !== "off";
  }

  /** `dtS` of driving. `lightS`: the clock the traffic lights go by (s). `sim.player` and `sim.eye` are up to date */
  advance(dtS: number, lightS: number): void {
    const { sim } = this;
    if (!this.on) return;
    if (!this.settled) {
      this.settled = true;
      const steps = Math.round(SETTLE_S / STEP_S);
      for (let i = steps; i > 0; i--) sim.step(lightS - i * STEP_S);
    }
    this.left = Math.min(this.left + dtS, MOST_S);
    while (this.left >= STEP_S) {
      this.left -= STEP_S;
      sim.step(lightS - this.left);
      if (sim.player.on) this.lean(sim.player, this.massKg, this.yawInertiaKgM2);
      for (const other of sim.others) if (other.on) this.lean(other, other.massKg, other.yawInertiaKgM2);
      this.seat();
    }
    this.alpha = this.left / STEP_S;
  }

  /** The bodies near the player's car, for its physics. `ageS`: how old this frame is when they go */
  feed(feed: V4RemoteFeed, ageS: number): void {
    const { sim, far, who } = this;
    const { player, parked } = sim;
    this.fed = 0;
    if (!this.on) return;
    const cars = sim.near(player.x, player.z, FEED_M, this.near);
    for (let i = 0; i < cars; i++) this.queue(Math.hypot(this.near[i].x - player.x, this.near[i].z - player.z) - this.near[i].lengthM / 2, this.near[i].index);
    const n = parked.near(player.x, player.z, FEED_PARKED_M, this.bays);
    for (let i = 0; i < n; i++) this.queue(Math.hypot(parked.x[this.bays[i]] - player.x, parked.z[this.bays[i]] - player.z) - 2, -1 - this.bays[i]);
    for (let i = 0; i < this.fed; i++) {
      if (far[i] > FEED_M) break;
      if (who[i] < 0) {
        const bay = -1 - who[i];
        const m = sim.models[parked.model[bay]];
        const kg = Math.min(KIND_MASS[m.kind], BODY_KG);
        const key = (this.bayKeys[bay] ??= `p${bay}`);
        feed.put(key, parked.x[bay], sim.net.bays.y[bay], parked.z[bay], parked.dirX[bay], parked.dirZ[bay], 0, 0, 0, 0, m.length / 2, m.width / 2, 0, kg, Math.min(inertiaOf(kg, m.length, m.width), BODY_INERTIA), ageS);
      } else this.feedCar(feed, sim.cars[who[i]], ageS);
    }
  }

  private queue(far: number, who: number): void {
    let i = this.fed;
    if (i === FEED_MOST) {
      if (far >= this.far[i - 1]) return;
      i--;
    } else this.fed++;
    for (; i > 0 && this.far[i - 1] > far; i--) {
      this.far[i] = this.far[i - 1];
      this.who[i] = this.who[i - 1];
    }
    this.far[i] = far;
    this.who[i] = who;
  }

  private feedCar(feed: V4RemoteFeed, car: TrafficCar, ageS: number): void {
    const { alpha } = this;
    let keys = this.carKeys[car.index];
    if (keys?.id !== car.id) keys = this.carKeys[car.index] = { id: car.id, key: `t${car.id}`, rear: `r${car.id}` };
    const x = car.lastX + (car.x - car.lastX) * alpha;
    const y = car.lastY + (car.y - car.lastY) * alpha;
    const z = car.lastZ + (car.z - car.lastZ) * alpha;
    let dirX = car.lastDirX + (car.dirX - car.lastDirX) * alpha;
    let dirZ = car.lastDirZ + (car.dirZ - car.lastDirZ) * alpha;
    const long = Math.hypot(dirX, dirZ);
    dirX /= long;
    dirZ /= long;
    const struck = car.mode === STRUCK;
    const vx = struck ? car.vx : (car.x - car.lastX) / STEP_S;
    const vz = struck ? car.vz : (car.z - car.lastZ) / STEP_S;
    const vy = (car.y - car.lastY) / STEP_S;
    const turn = struck ? -car.spin : ((car.dirZ - car.lastDirZ) * dirX - (car.dirX - car.lastDirX) * dirZ) / STEP_S;
    const half = car.lengthM / 2;
    // A bus is longer than a body may be: it is two, one behind the other
    const parts = half > BODY_HALF_LENGTH_M ? 2 : 1;
    const kg = Math.min(car.massKg / parts, BODY_KG);
    const inertia = Math.min(inertiaOf(kg, car.lengthM / parts, car.halfWidthM * 2), BODY_INERTIA);
    for (let i = 0; i < parts; i++) {
      const at = parts === 1 ? 0 : i === 0 ? half / 2 : -half / 2;
      feed.put(i === 0 ? keys.key : keys.rear, x + dirX * at, y, z + dirZ * at, dirX, dirZ, vx, vy, vz, turn, half / parts, car.halfWidthM, 0, kg, inertia, ageS);
    }
  }

  /** The physics says that the player's car hit the body `key` this fast (m/s): what came of it, or null */
  hit(key: string, impactMs: number): TrafficTouch | null {
    const { sim, me, other } = this;
    const id = Number(key.slice(1));
    let car: TrafficCar | null = null;
    if (key[0] === "p") car = sim.parked.taken[id] ? sim.unpark(id) : null;
    else for (let i = 0; i < sim.used; i++) if (sim.cars[i].on && sim.cars[i].id === id) car = sim.cars[i];
    if (!car) return null;
    this.meAs(REACH_M, car.y);
    bodyOf(car, other);
    // Which way the push goes, and where: from the two outlines
    let first = resolveCarToCarObbCollision(me, other);
    if (!first.collided) {
      const [dx, dz] = [other.x - me.x, other.z - me.z];
      const d = Math.max(Math.hypot(dx, dz), 1e-3);
      first = { ...first, nx: dx / d, nz: dz / d, contactX: me.x + dx / 2, contactZ: me.z + dz / 2 };
    }
    const { nx, nz } = first;
    this.touch.car = car;
    this.touch.impactMs = impactMs;
    this.touch.x = first.contactX;
    this.touch.z = first.contactZ;
    // As fast towards each other as the physics had them, and along each other as they still are
    const slide = Math.min(Math.max((me.vz - other.vz) * nx - (me.vx - other.vx) * nz, -6), 6);
    me.vx = other.vx + nx * impactMs - nz * slide;
    me.vz = other.vz + nz * impactMs + nx * slide;
    me.yawRateRadS = other.yawRateRadS = 0;
    const r = resolveCarToCarObbCollision(me, other);
    const [dvx, dvz] = r.collided ? r.velDeltaB : [(nx * impactMs * me.massKg) / (me.massKg + other.massKg), (nz * impactMs * me.massKg) / (me.massKg + other.massKg)];
    const gains = dvx * nx + dvz * nz;
    const again = car.mode === STRUCK && sim.timeS - car.hitAt < SAME_HIT_S && car.vx * nx + car.vz * nz > gains * 0.8;
    if (!again) {
      dentCar(car, first.contactX, first.contactZ, nx, nz, impactMs, me.massKg);
      sim.strike(car, other.vx + dvx, other.vz + dvz, car.spin + (r.collided ? r.yawDeltaB : 0));
      sim.state.crashed(car, null, true, first.contactX, first.contactZ, nx, nz, impactMs);
    }
    this.onTouch?.(this.touch);
    return this.touch;
  }

  /** A player's car as a body, `more` metres larger all round */
  private meAs(more: number, y: number, player: TrafficPlayer = this.sim.player, massKg = this.massKg, inertia = this.yawInertiaKgM2): void {
    const { me } = this;
    me.x = player.x;
    me.y = y;
    me.z = player.z;
    me.fwdX = player.dirX;
    me.fwdZ = player.dirZ;
    me.vx = player.vx;
    me.vz = player.vz;
    me.yawRateRadS = -player.turnRate;
    me.halfLengthM = player.halfLengthM + more;
    me.halfWidthM = player.halfWidthM + more;
    me.massKg = massKg;
    me.yawInertiaKgM2 = inertia;
  }

  /** What a player's car leans against gives way slowly */
  private lean(player: TrafficPlayer, massKg: number, inertia: number): void {
    const { sim, me, other } = this;
    const { parked } = sim;
    const n = sim.near(player.x, player.z, 10, this.near);
    for (let i = 0; i < n; i++) {
      const car = this.near[i];
      this.meAs(PUSH_REACH_M, car.y, player, massKg, inertia);
      const r = resolveCarToCarObbCollision(me, bodyOf(car, other), 0);
      if (!r.collided || r.impactSpeedMs < PUSH_LEAST_MS || r.impactSpeedMs > PUSH_MS) continue;
      sim.strike(car, other.vx + r.velDeltaB[0], other.vz + r.velDeltaB[1], car.spin + r.yawDeltaB);
    }
    if (Math.hypot(player.vx, player.vz) < PUSH_LEAST_MS) return;
    const m = parked.near(player.x, player.z, 6, this.bays);
    for (let i = 0; i < m; i++) {
      const bay = this.bays[i];
      const { length, width } = sim.models[parked.model[bay]];
      this.meAs(PUSH_REACH_M, 0, player, massKg, inertia);
      other.x = parked.x[bay];
      other.y = 0;
      other.z = parked.z[bay];
      other.fwdX = parked.dirX[bay];
      other.fwdZ = parked.dirZ[bay];
      other.vx = other.vz = other.yawRateRadS = 0;
      other.halfLengthM = length / 2;
      other.halfWidthM = width / 2;
      other.massKg = KIND_MASS[sim.models[parked.model[bay]].kind];
      other.yawInertiaKgM2 = inertiaOf(other.massKg, length, width);
      const r = resolveCarToCarObbCollision(me, other, 0);
      if (!r.collided || r.impactSpeedMs < PUSH_LEAST_MS || r.impactSpeedMs > PUSH_MS) continue;
      const car = sim.unpark(bay);
      if (car) sim.strike(car, r.velDeltaB[0], r.velDeltaB[1], r.yawDeltaB);
    }
  }

  /** Cars that slide off their lane stand on the ground that is there */
  private seat(): void {
    const { sim, ground } = this;
    if (!ground) return;
    for (let i = 0; i < sim.used; i++) {
      const car = sim.cars[i];
      if (!car.on || car.mode === DRIVES || car.stillS > 0.2) continue;
      const arm = car.baseM / 2;
      const front = ground(car.x + car.dirX * arm, car.z + car.dirZ * arm, car.y);
      const rear = ground(car.x - car.dirX * arm, car.z - car.dirZ * arm, car.y);
      if (front === null || rear === null || Math.abs(front - rear) > car.baseM * 0.4) continue;
      car.y = (front + rear) / 2;
      car.climb = (front - rear) / car.baseM;
    }
  }
}
