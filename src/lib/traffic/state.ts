import { DRIVES, TrafficCar } from "./car";
import { CRASH_LEAST_MS, type TrafficCrash } from "./crash";
import type { TrafficNet } from "./net";

/** The simulation's step (s) */
export const STEP_S = 0.04;

/**
 * What the traffic's parts share: the cars, who is on which lane in which order, who has decided on a way through which
 * junction, the time, and chance. Everything is made once; nothing here allocates while driving.
 */
export class TrafficState {
  readonly cars: TrafficCar[];
  /** Of every lane, the car that is furthest along and the one that is least far (places in the pool, -1: none) */
  readonly first: Int32Array;
  readonly last: Int32Array;
  /** Of every junction, the first of the cars that go through it (then TrafficCar.peer) */
  readonly through: Int32Array;
  /** Since the start, and the traffic lights' clock (s) */
  timeS = 0;
  lightS = 0;
  tick = 0;
  /** No place in the pool from here on is taken */
  used = 0;
  onCrash: ((crash: TrafficCrash) => void) | null = null;
  private readonly crash: TrafficCrash;
  private lastId = 0;
  private dice: number;

  constructor(
    readonly net: TrafficNet,
    seed: number,
    most: number,
  ) {
    this.cars = Array.from({ length: most }, (_, i) => new TrafficCar(i));
    this.first = new Int32Array(net.lanes.length).fill(-1);
    this.last = new Int32Array(net.lanes.length).fill(-1);
    this.through = new Int32Array(net.junctions).fill(-1);
    this.dice = seed >>> 0;
    this.crash = { car: this.cars[0], other: null, own: false, x: 0, y: 0, z: 0, nx: 1, nz: 0, ms: 0 };
  }

  /** Tells of a crash (TrafficCrash) */
  crashed(car: TrafficCar, other: TrafficCar | null, own: boolean, x: number, z: number, nx: number, nz: number, ms: number): void {
    if (!this.onCrash || ms < CRASH_LEAST_MS) return;
    this.onCrash(Object.assign(this.crash, { car, other, own, x, y: car.y, z, nx, nz, ms }));
  }

  /** The next number from 0 to 1 of the seed's (mulberry32) */
  random(): number {
    let t = (this.dice = (this.dice + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  }

  /** A free place in the pool, as a car nobody has seen before, or null */
  take(): TrafficCar | null {
    for (const car of this.cars) {
      if (car.on) continue;
      car.reset(++this.lastId);
      this.used = Math.max(this.used, car.index + 1);
      return car;
    }
    return null;
  }

  drop(car: TrafficCar): void {
    this.leaveRoad(car);
    car.on = false;
    while (this.used > 0 && !this.cars[this.used - 1].on) this.used--;
  }

  /** Off the lanes and out of the junctions' order: it is taken away, or something hit it */
  leaveRoad(car: TrafficCar): void {
    if (car.lane >= 0 && car.mode === DRIVES) this.unlink(car);
    this.release(car);
  }

  /** Puts a car on its lane between those already there, by its `s` */
  link(car: TrafficCar): void {
    const { cars, first, last } = this;
    let behind = -1;
    let ahead = last[car.lane];
    while (ahead >= 0 && cars[ahead].s < car.s) {
      behind = ahead;
      ahead = cars[ahead].ahead;
    }
    car.ahead = ahead;
    car.behind = behind;
    if (ahead >= 0) cars[ahead].behind = car.index;
    else first[car.lane] = car.index;
    if (behind >= 0) cars[behind].ahead = car.index;
    else last[car.lane] = car.index;
  }

  unlink(car: TrafficCar): void {
    const { cars, first, last } = this;
    if (car.ahead >= 0) cars[car.ahead].behind = car.behind;
    else first[car.lane] = car.behind;
    if (car.behind >= 0) cars[car.behind].ahead = car.ahead;
    else last[car.lane] = car.ahead;
    car.ahead = car.behind = -1;
  }

  /** The car takes the way `way` through a junction: from now on the others there reckon with it */
  claim(car: TrafficCar, way: number): void {
    if (car.going === way) return;
    this.release(car);
    const junction = this.net.lanes[way].junction;
    car.going = way;
    car.goingAt = this.timeS;
    car.peer = this.through[junction];
    this.through[junction] = car.index;
  }

  release(car: TrafficCar): void {
    if (car.going < 0) return;
    const junction = this.net.lanes[car.going].junction;
    let at = this.through[junction];
    if (at === car.index) this.through[junction] = car.peer;
    else {
      while (this.cars[at].peer !== car.index) at = this.cars[at].peer;
      this.cars[at].peer = car.peer;
    }
    car.going = car.peer = -1;
    car.goingAt = Infinity;
  }

  /** How far along the way it is going its front bumper is (m): below 0 before it, beyond the way's length after it */
  along(car: TrafficCar): number {
    if (car.lane === car.going) return car.s;
    return car.next0 === car.going ? car.s - this.net.lanes[car.lane].lengthM : this.net.lanes[car.going].lengthM + car.s;
  }
}
