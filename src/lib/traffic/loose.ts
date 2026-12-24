import { DRIVES, type TrafficCar } from "./car";
import { timeFor } from "./driver";
import { laneAt, type LanePlace, swingAt } from "./net";
import { STEP_S, type TrafficState } from "./state";

/**
 * What is on the road but in no lane's order: the player's car, cars that were hit, and cars on their way from one lane
 * to another or round something. A driver looks along the way it is going to go for them, where they are and where they
 * will be when it gets there.
 */

/** The player's car as the traffic sees it: the middle of its outline, the way it looks (unit) and how it moves (m/s, rad/s + to the right) */
export interface TrafficPlayer {
  on: boolean;
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  vx: number;
  vz: number;
  turnRate: number;
  halfLengthM: number;
  halfWidthM: number;
  /** It flashes its headlights */
  flashes: boolean;
}

/** Another player's car in a room this game hosts (room-host.ts): the traffic reckons with it as with the player's */
export interface OtherPlayer extends TrafficPlayer {
  massKg: number;
  yawInertiaKgM2: number;
  /** How hard it is slowing (m/s2, 0 or less) */
  gains: number;
  /** It flashed its headlights a step ago */
  flashed: boolean;
  /** It has just appeared, or is somewhere else: the streets round it have to be filled */
  jumped: boolean;
}

const NOBODY: readonly OtherPlayer[] = [];

export const newPlayer = (): TrafficPlayer => ({ on: false, x: 0, z: 0, dirX: 1, dirZ: 0, vx: 0, vz: 0, turnRate: 0, halfLengthM: 2.3, halfWidthM: 0.95, flashes: false });

/** One of them, with where it will be every half second from now on: x, z and the way it looks there */
interface Loose {
  /** Its place in the pool, -1 for the player's, or -2 - i for that of the i-th other player of a room */
  car: number;
  halfLengthM: number;
  halfWidthM: number;
  vx: number;
  vz: number;
  speed: number;
  /** From its middle to a corner (m) */
  reachM: number;
  soon: Float32Array;
}

const SOON_S = 0.5;
const SOON = 7;
const MOST = 48;
/** ... and as many more as a room has other players */
const MOST_OTHERS = 24;
/** A driver looks at its way in steps of this (m), and keeps this much to the side of what is on it (m) */
const LOOK_STEP_M = 1.5;
const LOOK_MOST = 44;
const ROOM_M = 0.25;
const ROOM_SOON_M = 0.45;
/** Where something will be counts this far ahead (s): for one that has to let it go first, and for one that does not */
const HEED_S = 3;
const HEED_LESS_S = 1.3;
/** Slower than this it stands (m/s) */
export const STANDS_MS = 0.4;

export class LooseCars {
  private readonly list: Loose[] = Array.from({ length: MOST + MOST_OTHERS }, () => ({ car: -1, halfLengthM: 0, halfWidthM: 0, vx: 0, vz: 0, speed: 0, reachM: 0, soon: new Float32Array(SOON * 4) }));
  private count = 0;
  private most = MOST;
  private playerMs = 0;
  private playerGains = 0;

  /** What scan() found: how far away (m, Infinity: nothing), how fast it goes the same way (m/s), whether it stands, and what it is */
  gapM = Infinity;
  alongMs = 0;
  stands = false;
  car = -1;

  private readonly place: LanePlace = { x: 0, y: 0, z: 0, dirX: 1, dirZ: 0 };
  private readonly px = new Float32Array(LOOK_MOST);
  private readonly pz = new Float32Array(LOOK_MOST);
  private readonly pdx = new Float32Array(LOOK_MOST);
  private readonly pdz = new Float32Array(LOOK_MOST);

  constructor(private readonly state: TrafficState) {}

  /** Who they are in this step */
  gather(player: TrafficPlayer, others: readonly OtherPlayer[] = NOBODY): void {
    this.count = 0;
    this.most = MOST + Math.min(others.length, MOST_OTHERS);
    if (player.on) {
      const speed = Math.hypot(player.vx, player.vz);
      // (braking for a light counts: what it does is not what it would do at this speed)
      this.playerGains += (Math.min(Math.max((speed - this.playerMs) / STEP_S, -10), 0) - this.playerGains) * 0.2;
      this.playerMs = speed;
      this.add(-1, player.x, player.z, player.dirX, player.dirZ, player.halfLengthM, player.halfWidthM, player.vx, player.vz, player.turnRate, this.playerGains);
    }
    for (let k = 0; k < others.length; k++) {
      const o = others[k];
      if (o.on) this.add(-2 - k, o.x, o.z, o.dirX, o.dirZ, o.halfLengthM, o.halfWidthM, o.vx, o.vz, o.turnRate, o.gains);
    }
    const { cars, used } = this.state;
    for (let i = 0; i < used; i++) {
      const c = cars[i];
      if (!c.on) continue;
      if (c.mode !== DRIVES) this.add(i, c.x, c.z, c.dirX, c.dirZ, c.lengthM / 2, c.halfWidthM, c.vx, c.vz, 0, -5);
      else if (Math.abs(c.lat) > 0.6) this.add(i, c.x, c.z, c.dirX, c.dirZ, c.lengthM / 2, c.halfWidthM, c.dirX * c.v, c.dirZ * c.v, 0, Math.min(c.a, 0));
    }
  }

  private add(car: number, x: number, z: number, dirX: number, dirZ: number, halfLengthM: number, halfWidthM: number, vx: number, vz: number, turnRate: number, gains: number): void {
    if (this.count >= this.most) return;
    const o = this.list[this.count++];
    const speed = Math.hypot(vx, vz);
    o.car = car;
    o.halfLengthM = halfLengthM;
    o.halfWidthM = halfWidthM;
    o.vx = vx;
    o.vz = vz;
    o.speed = speed;
    o.reachM = Math.hypot(halfLengthM, halfWidthM);
    const ux = speed > 0.1 ? vx / speed : dirX;
    const uz = speed > 0.1 ? vz / speed : dirZ;
    let [atX, atZ, cos, sin] = [x, z, 1, 0];
    const [stepCos, stepSin] = [Math.cos(turnRate * SOON_S), Math.sin(turnRate * SOON_S)];
    let v = speed;
    for (let k = 0; k < SOON; k++) {
      o.soon[k * 4] = atX;
      o.soon[k * 4 + 1] = atZ;
      o.soon[k * 4 + 2] = dirX * cos - dirZ * sin;
      o.soon[k * 4 + 3] = dirX * sin + dirZ * cos;
      const on = Math.max(v + gains * SOON_S, 0);
      const d = ((v + on) / 2) * SOON_S;
      v = on;
      atX += (ux * cos - uz * sin) * d;
      atZ += (ux * sin + uz * cos) * d;
      [cos, sin] = [cos * stepCos - sin * stepSin, sin * stepCos + cos * stepSin];
    }
  }

  /** Looks along the way a car is going to go for the first of them that is in it, or will be */
  scan(car: TrafficCar): void {
    this.gapM = Infinity;
    this.alongMs = 0;
    this.stands = false;
    this.car = -1;
    const lookM = Math.min(LOOK_MOST * LOOK_STEP_M, (car.v * car.v) / 4 + car.v * 1.2 + 10);
    const frontX = car.x + (car.dirX * car.lengthM) / 2;
    const frontZ = car.z + (car.dirZ * car.lengthM) / 2;
    let seen = 0;
    for (let i = 0; i < this.count; i++) {
      const o = this.list[i];
      if (o.car === car.index) continue;
      const dx = o.soon[0] - frontX;
      const dz = o.soon[1] - frontZ;
      const far = o.reachM + car.halfWidthM + 1;
      const near = Math.hypot(dx, dz) - far;
      // (what comes towards the car may be in its way before it is this near)
      if (near > lookM + (o.speed > 1.5 ? o.speed * HEED_S : 0) || dx * car.dirX + dz * car.dirZ < -far - 6) continue;
      if (seen === 0) seen = this.look(car, lookM);
      this.meet(car, o, seen, Math.max(0, Math.floor(near / LOOK_STEP_M)));
    }
  }

  /** The way ahead of a car's front bumper, in steps */
  private look(car: TrafficCar, lookM: number): number {
    const { lanes } = this.state.net;
    const { place } = this;
    const n = Math.min(LOOK_MOST, Math.ceil(lookM / LOOK_STEP_M) + 1);
    let lane = lanes[car.lane];
    let [from, hint, turn] = [0, car.hint, 0];
    for (let k = 0; k < n; k++) {
      const ds = k * LOOK_STEP_M;
      while (car.s + ds - from > lane.lengthM && turn < 3) {
        const next = turn === 0 ? car.next0 : turn === 1 ? car.next1 : car.next2;
        if (next < 0) break;
        from += lane.lengthM;
        lane = lanes[next];
        hint = 1;
        turn++;
      }
      hint = laneAt(lane, car.s + ds - from, hint, place);
      const lat = car.latAtOdo(car.odo + car.frontM + ds) + swingAt(lane, car.s + ds - from, car.baseM);
      this.px[k] = place.x - place.dirZ * lat;
      this.pz[k] = place.z + place.dirX * lat;
      this.pdx[k] = place.dirX;
      this.pdz[k] = place.dirZ;
    }
    return n;
  }

  private meet(car: TrafficCar, o: Loose, n: number, from: number): void {
    const { soon } = o;
    const now = car.halfWidthM + ROOM_M;
    const then = car.halfWidthM + ROOM_SOON_M;
    const lane = this.state.net.lanes[car.lane];
    const way = lane.junction >= 0 ? lane : car.next0 >= 0 && lane.lengthM - car.s < 25 ? this.state.net.lanes[car.next0] : null;
    const heedS = way && (way.turn < 0 || way.stop) ? HEED_S : HEED_LESS_S;
    for (let k = o.speed > 1.5 ? 0 : from; k < n; k++) {
      const ds = k * LOOK_STEP_M;
      if (ds > this.gapM) return;
      const gap = k >= from ? this.reaches(o, 0, k, now) : -1;
      if (gap >= 0) {
        if (ds + gap >= this.gapM) return;
        this.gapM = ds + gap;
        this.alongMs = o.vx * this.pdx[k] + o.vz * this.pdz[k];
        this.stands = o.speed < STANDS_MS;
        this.car = o.car;
        return;
      }
      if (o.speed <= 1.5) continue;
      const t = timeFor(ds, car.v, 1.5, Math.max(car.v, 8));
      if (t > heedS) continue;
      for (let i = Math.max(1, Math.floor((t - 0.6) / SOON_S)); i <= Math.min(SOON - 1, Math.ceil((t + 0.6) / SOON_S)); i++) {
        // What goes the same way is met where it is, and what comes past on its own side is no danger
        const same = soon[i * 4 + 2] * this.pdx[k] + soon[i * 4 + 3] * this.pdz[k];
        if (same > 0.8 || (same < -0.8 && i > 1) || this.reaches(o, i, k, then) < 0) continue;
        this.gapM = Math.max(ds - 1.5, 0);
        this.alongMs = 0;
        this.stands = false;
        this.car = o.car;
        return;
      }
    }
  }

  /** How far ahead of step `k` of the way something is there, half a second times `i` from now (m), or -1: it is clear of it */
  private reaches(o: Loose, i: number, k: number, room: number): number {
    const { soon } = o;
    const dirX = soon[i * 4 + 2];
    const dirZ = soon[i * 4 + 3];
    const rx = this.px[k] - soon[i * 4];
    const rz = this.pz[k] - soon[i * 4 + 1];
    const along = rx * dirX + rz * dirZ;
    const beside = -rx * dirZ + rz * dirX;
    const ex = Math.min(Math.max(along, -o.halfLengthM), o.halfLengthM) - along;
    const ez = Math.min(Math.max(beside, -o.halfWidthM), o.halfWidthM) - beside;
    if (ex * ex + ez * ez >= room * room) return -1;
    return Math.max(0, (ex * dirX - ez * dirZ) * this.pdx[k] + (ex * dirZ + ez * dirX) * this.pdz[k]);
  }
}
