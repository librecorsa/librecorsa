/**
 * One car of the traffic: what the simulation keeps of it, where it is drawn and what its lamps show. A pool of them is
 * made once (sim.ts), so a car that leaves makes room for the next. No DOM, no three.js.
 */

import { DENT_FLOATS, DENTS } from "./dents";

export type TrafficKind = "car" | "van" | "truck" | "bus" | "taxi";

/** A kind of car there is: the sizes the simulation needs of the drawn model (m) */
export interface TrafficModel {
  id: string;
  kind: TrafficKind;
  length: number;
  width: number;
  height: number;
  wheelbase: number;
  wheelRadius: number;
}

/** How often each kind comes, out of the traffic's whole, and what one weighs (kg) */
export const KIND_SHARE: Readonly<Record<TrafficKind, number>> = { car: 80, taxi: 7, van: 8, truck: 3, bus: 2 };
export const KIND_MASS: Readonly<Record<TrafficKind, number>> = { car: 1450, taxi: 1550, van: 2300, truck: 6500, bus: 11000 };
/** ... and of the cars parked at the kerb: no lorry or bus fits a marked space */
export const PARKED_SHARE: Readonly<Record<TrafficKind, number>> = { car: 88, taxi: 3, van: 9, truck: 0, bus: 0 };

/** Driven by the rules of the road, or pushed about since something hit it */
export const DRIVES = 0;
export const STRUCK = 1;

/** What the indicators do */
export const BLINK_OFF = 0;
export const BLINK_LEFT = -1;
export const BLINK_RIGHT = 1;
export const BLINK_HAZARD = 2;

export class TrafficCar {
  /** Its place in the pool, and a number no other car had before it (0: the place is free) */
  readonly index: number;
  id = 0;
  on = false;
  mode = DRIVES;
  model = 0;
  kind: TrafficKind = "car";
  /** 0..1: picks its colour */
  paint = 0;
  /** It stood at the kerb with nobody in it before something hit it, and in which space (-1: none) */
  parked = false;
  bay = -1;
  lengthM = 4.5;
  halfWidthM = 0.9;
  heightM = 1.5;
  /** From the front bumper back to the front axle, and from there to the rear one (m) */
  frontM = 0.85;
  baseM = 2.7;
  massKg = 1450;

  // ---- On its lane
  lane = -1;
  hint = 1;
  /** The front bumper's place on the lane (m), the speed (m/s), the acceleration (m/s2), and how far it has come (m) */
  s = 0;
  v = 0;
  a = 0;
  odo = 0;
  /** The lanes it goes on to */
  next0 = -1;
  next1 = -1;
  next2 = -1;
  /** The cars before and behind it on its lane (places in the pool) */
  ahead = -1;
  behind = -1;
  /** The way through a junction it has decided to take, from then until its tail has left it (-1: none), and since when (s) */
  going = -1;
  goingAt = Infinity;
  /** Where on that way it has to stand and wait (m along it, Infinity: nowhere) */
  standAt = Infinity;
  /** The next car that has decided on one of the same junction's ways */
  peer = -1;
  /** How long it has stood at a stop sign, waited for its turn, and seen that it may go (s) */
  lineS = 0;
  waitS = 0;
  seenS = 0;
  /** The lane beside its own that it wants to change to (-1: none), and since when (s) */
  wants = -1;
  wantsAt = 0;

  // ---- To the side of its lane's middle (m, + to the right), as a function of how far it has come
  latFrom = 0;
  latTo = 0;
  latAt = 0;
  latOver = 1;
  /** Going round something, or standing aside: back to the middle from here (odo); Infinity: not yet; NaN: neither */
  roundTo = NaN;
  /** The player asked it to make room: when it does (s, 0: not asked), and until when it stays aside */
  asideAt = 0;
  asideUntil = 0;
  /** How far to the side it is now (m) */
  lat = 0;

  // ---- The driver
  /** Of the speed limit, of what a bend allows, the time gap kept (s), the gap at rest (m), accelerating and braking (m/s2) */
  pace = 1;
  bends = 1;
  headwayS = 1.4;
  gapM = 2;
  accel = 1.6;
  brake = 2;
  /** Before the horn, and before going round (s) */
  patienceS = 5;
  /** From green to moving (s) */
  reactS = 0.5;
  /** The car's own moment for what is not asked every step */
  beat = 0;
  /** How long something that is no part of the traffic has kept it standing (s), and the extra room it keeps behind that (m) */
  heldS = 0;
  keepsM = 0;
  /** Not before then (s of the simulation's time): the horn, another change of lanes */
  hornAt = 0;
  /** The horn sounds until then (s of the simulation's time) */
  hornUntil = 0;
  changeAt = 0;

  // ---- Struck: how it moves (m/s, world), how fast it turns (rad/s, + to the left), since when it has stood still (s)
  vx = 0;
  vz = 0;
  spin = 0;
  stillS = 0;
  hitAt = 0;
  /** What is bent (dents.ts), and how often that has changed */
  readonly dents = new Float32Array(DENTS * DENT_FLOATS);
  knocks = 0;

  // ---- Where it is drawn: under its middle, on the ground, and the way it looks (unit), now and a step ago
  x = 0;
  y = 0;
  z = 0;
  dirX = 1;
  dirZ = 0;
  /** How much it climbs, as a slope */
  climb = 0;
  lastX = 0;
  lastY = 0;
  lastZ = 0;
  lastDirX = 1;
  lastDirZ = 0;
  /** How far the front wheels are turned (rad, + to the right), and how far the wheels have rolled (m) */
  steer = 0;
  rolled = 0;
  lastRolled = 0;

  // ---- The lamps
  blink = BLINK_OFF;
  braking = false;

  constructor(index: number) {
    this.index = index;
  }

  /** As new, for the next car that comes: only what a car does not get when it is put on the road */
  reset(id: number): void {
    this.id = id;
    this.on = true;
    this.mode = DRIVES;
    this.parked = false;
    this.bay = -1;
    this.hint = 1;
    this.a = this.odo = 0;
    this.next0 = this.next1 = this.next2 = this.ahead = this.behind = this.going = this.peer = this.wants = -1;
    this.goingAt = this.standAt = Infinity;
    this.lineS = this.waitS = this.seenS = this.wantsAt = 0;
    this.latFrom = this.latTo = this.latAt = this.lat = 0;
    this.latOver = 1;
    this.roundTo = NaN;
    this.asideAt = this.asideUntil = 0;
    this.heldS = this.keepsM = this.hornAt = this.hornUntil = this.changeAt = 0;
    this.vx = this.vz = this.spin = this.stillS = this.hitAt = this.knocks = 0;
    this.dents.fill(0);
    this.steer = this.rolled = this.lastRolled = this.climb = 0;
    this.blink = BLINK_OFF;
    this.braking = false;
  }

  /** How far to the side of its lane's middle it is where it has come `odo` metres (m, + to the right) */
  latAtOdo(odo: number): number {
    const t = (odo - this.latAt) / this.latOver;
    const out = t <= 0 ? this.latFrom : t >= 1 ? this.latTo : this.latFrom + (this.latTo - this.latFrom) * t * t * t * (t * (6 * t - 15) + 10);
    if (!(odo > this.roundTo)) return out;
    const back = (odo - this.roundTo) / BACK_OVER_M;
    return back >= 1 ? 0 : out * (1 - back * back * back * (back * (6 * back - 15) + 10));
  }
}

/** A car that went round something is back in the middle of its lane after this much (m) */
export const BACK_OVER_M = 10;
