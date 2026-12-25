import { BACK_OVER_M, BLINK_HAZARD, BLINK_LEFT, BLINK_OFF, BLINK_RIGHT, DRIVES, KIND_MASS, STRUCK, type TrafficCar, type TrafficModel } from "./car";
import { follow, HARDEST_MS2 } from "./driver";
import { Junctions } from "./junctions";
import { GREEN, signalAspect } from "./lights";
import { LooseCars, newPlayer, type OtherPlayer, type TrafficPlayer } from "./loose";
import { ASIDE_MS, Manoeuvres, ROUND_MS } from "./manoeuvres";
import { BEND_BRAKE_MS2, bendSpeed, laneAt, type LanePlace, LONG_BASE_M, swingAt, type TrafficNet } from "./net";
import { ParkedCars } from "./parked";
import { fitsWay, Population } from "./population";
import { STEP_S, TrafficState } from "./state";
import { StruckCars } from "./struck";

export { STEP_S };

/**
 * The traffic of a free-roam city: cars that drive its lanes by the rules, round the player. A step at a time (STEP_S),
 * the same for the same seed, the same clock and the same player: a host could run it for a room. No DOM, no three.js,
 * and nothing is allocated while it runs.
 *
 * Published models: car following is the Improved Intelligent Driver Model (driver.ts), changing lanes MOBIL
 * (manoeuvres.ts).
 */

/** The most cars there can be at once */
const MOST = 340;
/** People come and go this often (steps) */
const TEND_STEPS = 5;
/** A car turns its indicator on this far from the junction (m), or this many seconds */
const BLINK_M = 32;
const BLINK_S = 3.2;
/** The brake lamps come on when it slows by this much and go out under the other (m/s2) */
const LAMPS_ON_MS2 = -0.8;
const LAMPS_OFF_MS2 = -0.35;
/** How fast a driver changes its mind about the pedals (m/s3) */
const EASE_MS3 = 4;
const PRESS_MS3 = 14;
/** The player flashes: a car this far ahead of it is meant (m) */
const FLASH_M = 55;
/** The eye jumps further than this in a step (m): the player is somewhere else, and so is the traffic */
const JUMP_M = 120;
/** Where a car will be counts as taken this far ahead in time (s): it could not stop for one put down in front of it */
const SOON_S = [0, 0.8, 1.6];
/** Behind something that stands there for no reason a driver keeps this much more room, to get round it (m) */
const KEEP_MORE_M = 3.6;
/** That close to the light's line it may only be waiting (m) */
const QUEUE_M = 26;

export class TrafficSim {
  readonly state: TrafficState;
  readonly parked: ParkedCars;
  /** The player's car: the caller keeps it up to date */
  readonly player = newPlayer();
  /** Where it is looked at from: cars come and go out of its sight */
  readonly eye = { x: 0, z: 0 };
  /** The other players of a room this game hosts (room-host.ts): none when the player is alone */
  readonly others: OtherPlayer[] = [];
  /** How many cars there are on a kilometre of lane */
  perKm = 0;

  private readonly loose: LooseCars;
  private readonly junctions: Junctions;
  private readonly manoeuvres: Manoeuvres;
  private readonly population: Population;
  private readonly struck: StruckCars;
  private readonly front: LanePlace = { x: 0, y: 0, z: 0, dirX: 1, dirZ: 0 };
  private readonly rear: LanePlace = { x: 0, y: 0, z: 0, dirX: 1, dirZ: 0 };
  private flashed = false;
  private readonly lastEye = { x: Infinity, z: Infinity };

  constructor(
    readonly net: TrafficNet,
    readonly models: readonly TrafficModel[],
    seed: number,
  ) {
    this.state = new TrafficState(net, seed, MOST);
    this.parked = new ParkedCars(net.bays, models, seed);
    this.loose = new LooseCars(this.state);
    this.junctions = new Junctions(this.state);
    this.manoeuvres = new Manoeuvres(this.state, this.parked, (car) => this.plan(car), this.others);
    this.population = new Population(this.state, models, (car, model, lane, s) => this.enter(car, model, lane, s), this.others);
    this.struck = new StruckCars(this.state, this.parked, (car, vx, vz, spin) => this.strike(car, vx, vz, spin), (bay) => this.unpark(bay));
    this.struck.sizeOf = (model) => models[model];
  }

  get cars(): readonly TrafficCar[] {
    return this.state.cars;
  }

  /** No car in the pool from here on */
  get used(): number {
    return this.state.used;
  }

  get timeS(): number {
    return this.state.timeS;
  }

  /** All cars go (the parked ones stay) */
  clear(): void {
    for (const car of this.state.cars) if (car.on) this.state.drop(car);
    this.lastEye.x = Infinity;
  }

  /** One step. `lightS`: the clock the traffic lights go by (s) */
  step(lightS: number): void {
    const { state, player, eye, lastEye, others } = this;
    const { cars } = state;
    state.timeS += STEP_S;
    state.lightS = lightS;
    state.tick++;
    const jumped = !(Math.hypot(eye.x - lastEye.x, eye.z - lastEye.z) < JUMP_M);
    // (with others in the room a jump of the host's own must not take the cars from in front of them)
    if (jumped && (others.length === 0 || lastEye.x === Infinity)) {
      this.clear();
      this.population.fill(eye.x, eye.z, this.perKm, player);
    } else {
      if (jumped) this.population.arrive(eye.x, eye.z, eye.x, eye.z, this.perKm, player);
      if (state.tick % TEND_STEPS === 0) this.population.tend(eye.x, eye.z, this.perKm);
    }
    for (const other of others) {
      if (!other.jumped) continue;
      other.jumped = false;
      this.population.arrive(other.x, other.z, eye.x, eye.z, this.perKm, player);
    }
    lastEye.x = eye.x;
    lastEye.z = eye.z;

    if (player.flashes && !this.flashed) this.askAside(player);
    this.flashed = player.flashes;
    for (const other of others) {
      if (other.flashes && !other.flashed) this.askAside(other);
      other.flashed = other.flashes;
    }
    this.loose.gather(player, others);
    for (let i = 0; i < state.used; i++) if (cars[i].on && cars[i].mode === DRIVES) this.decide(cars[i]);
    for (let i = 0; i < state.used; i++) {
      const car = cars[i];
      if (!car.on) continue;
      car.lastX = car.x;
      car.lastY = car.y;
      car.lastZ = car.z;
      car.lastDirX = car.dirX;
      car.lastDirZ = car.dirZ;
      car.lastRolled = car.rolled;
      if (car.mode === DRIVES) this.move(car);
    }
    for (let i = 0; i < state.used; i++) if (cars[i].on && cars[i].mode === STRUCK) this.struck.move(cars[i]);
  }

  /** The cars within `reach` metres of a place, with where they are, how fast, how big, on which lane, and their id: into `out`; returns how many */
  near(x: number, z: number, reach: number, out: TrafficCar[]): number {
    let n = 0;
    for (let i = 0; i < this.state.used; i++) {
      const car = this.state.cars[i];
      if (car.on && (car.x - x) ** 2 + (car.z - z) ** 2 < reach * reach) out[n++] = car;
    }
    return n;
  }

  /** Where the cars round a place are, and where they come in the next moments: nobody should be put down there (rarely asked) */
  takenRound(x: number, z: number, reach: number): { x: number; z: number }[] {
    const cars: TrafficCar[] = [];
    this.near(x, z, reach, cars);
    return cars.flatMap((car) => SOON_S.map((t) => ({ x: car.x + car.dirX * car.v * t, z: car.z + car.dirZ * car.v * t })));
  }

  /** Something hit a car: from now on it moves so (m/s, and rad/s, + to the left), then stands there with its hazards on */
  strike(car: TrafficCar, vx: number, vz: number, spin: number): void {
    if (car.mode === DRIVES) {
      this.state.leaveRoad(car);
      car.mode = STRUCK;
      car.v = car.a = 0;
      car.steer = 0;
      car.blink = BLINK_HAZARD;
      car.braking = !car.parked;
    }
    car.vx = vx;
    car.vz = vz;
    car.spin = spin;
    car.stillS = 0;
    car.hitAt = this.state.timeS;
  }

  /** A parked car that is hit becomes one of the traffic's: standing in its space, or null when there is no room for another */
  unpark(bay: number): TrafficCar | null {
    const { parked, net } = this;
    const car = this.state.take();
    if (!car) return null;
    this.shape(car, parked.model[bay], parked.paint[bay]);
    car.x = car.lastX = parked.x[bay];
    car.y = car.lastY = net.bays.y[bay];
    car.z = car.lastZ = parked.z[bay];
    car.dirX = car.lastDirX = parked.dirX[bay];
    car.dirZ = car.lastDirZ = parked.dirZ[bay];
    car.climb = net.bays.climb[bay];
    car.parked = true;
    car.bay = bay;
    car.lane = -1;
    parked.leave(bay);
    this.strike(car, 0, 0, 0);
    return car;
  }

  // ---- For a room

  /** A car in nobody's lane, to be put where a room's host has it (room-guest.ts), or null: there is no room for another */
  puppet(model: number, paint: number): TrafficCar | null {
    const car = this.state.take();
    if (car) this.shape(car, model, paint);
    return car;
  }

  /** Such a car, when this game has to drive it on itself: along `lane`, its front bumper at `s`, `lat` to the side of its middle */
  takeOver(car: TrafficCar, lane: number, s: number, lat: number): void {
    this.temper(car);
    car.lane = lane;
    car.s = s;
    car.hint = 1;
    car.odo = car.latAt = car.latTo = 0;
    car.lat = car.latFrom = lat;
    car.latOver = 12;
    this.state.link(car);
    this.plan(car);
    if (this.net.lanes[lane].junction >= 0) this.state.claim(car, lane);
  }

  /** A car that was hit moves on by itself for a step, touching nothing: what it meets is the host's to say */
  coast(car: TrafficCar): void {
    this.struck.coast(car);
  }

  /** The cars there are belong to an eye here: the next step keeps them */
  keepFor(x: number, z: number): void {
    this.lastEye.x = x;
    this.lastEye.z = z;
  }

  private shape(car: TrafficCar, model: number, paint: number): void {
    const m = this.models[model];
    car.model = model;
    car.kind = m.kind;
    car.paint = paint;
    car.lengthM = m.length;
    car.halfWidthM = m.width / 2;
    car.heightM = m.height;
    car.baseM = m.wheelbase;
    car.frontM = (m.length - m.wheelbase) * 0.45;
    car.massKg = KIND_MASS[m.kind];
  }

  /** How its driver drives */
  private temper(car: TrafficCar): void {
    const { state } = this;
    const heavy = car.kind === "truck" || car.kind === "bus";
    // Most drive a little under or over the limit, few a lot (the sum of two dice)
    car.pace = (heavy ? 0.88 : 0.97) + (state.random() + state.random() - 1) * 0.11;
    car.bends = (heavy ? 0.85 : 1) + (state.random() - 0.5) * 0.2;
    car.headwayS = 1.15 + state.random() * 0.7 + (heavy ? 0.4 : 0);
    car.gapM = 1.7 + state.random() * 1.1;
    car.accel = heavy ? 0.9 + state.random() * 0.2 : 1.4 + state.random() * 0.9;
    car.brake = 1.7 + state.random() * 0.8;
    car.patienceS = 3.5 + state.random() * 4;
    car.reactS = 0.25 + state.random() * 0.8;
    car.beat = Math.floor(state.random() * 25);
  }

  /** A car comes on to the road */
  private enter(car: TrafficCar, model: number, lane: number, s: number): void {
    const { state } = this;
    this.shape(car, model, state.random());
    this.temper(car);
    car.lane = lane;
    car.s = s;
    const l = this.net.lanes[lane];
    state.link(car);
    car.v = Math.min(l.speedMs * car.pace, Math.sqrt(2 * 1.4 * Math.max(l.lengthM - s - 6, 0)));
    if (car.ahead >= 0) {
      const o = state.cars[car.ahead];
      car.v = Math.min(car.v, o.v + Math.max(0, (o.s - o.lengthM - s - 8) * 0.25));
    }
    this.plan(car);
    laneAt(l, s - car.frontM, 1, this.front);
    laneAt(l, s - car.frontM - car.baseM, 1, this.rear);
    const long = Math.hypot(this.front.x - this.rear.x, this.front.z - this.rear.z);
    car.dirX = (this.front.x - this.rear.x) / long;
    car.dirZ = (this.front.z - this.rear.z) / long;
    this.place(car, 0);
    car.lastX = car.x;
    car.lastY = car.y;
    car.lastZ = car.z;
    car.lastDirX = car.dirX;
    car.lastDirZ = car.dirZ;
  }

  // ---- Where to

  private plan(car: TrafficCar): void {
    car.next0 = this.onward(car, car.lane);
    car.next1 = this.onward(car, car.next0);
    car.next2 = this.onward(car, car.next1);
  }

  /** The lane a car goes on to from another, by chance: straight on more often than not */
  private onward(car: TrafficCar, from: number): number {
    if (from < 0) return -1;
    const { lanes } = this.net;
    const { next } = lanes[from];
    if (next.length < 2) return next.length ? next[0] : -1;
    let [sum, widest] = [0, next[0]];
    for (const to of next) {
      sum += this.liking(to, car.baseM);
      if (lanes[to].radiusM > lanes[widest].radiusM) widest = to;
    }
    let left = this.state.random() * sum;
    for (const to of next) {
      left -= this.liking(to, car.baseM);
      if (left < 0) return to;
    }
    return widest;
  }

  private liking(way: number, baseM: number): number {
    const { lanes } = this.net;
    const { turn, radiusM, next } = lanes[way];
    if (!fitsWay(radiusM, baseM)) return 0;
    // (a bus keeps to the streets it can also leave again)
    if (baseM > LONG_BASE_M && !lanes[next[0]].next.some((on) => fitsWay(lanes[on].radiusM, baseM))) return 0.05;
    return turn === 0 ? 5 : turn > 0 ? 2.4 : 1.8;
  }

  // ---- What each driver does

  private decide(car: TrafficCar): void {
    const { state, loose, player, others } = this;
    const { lanes } = this.net;
    const { cars, last } = state;
    const lane = lanes[car.lane];
    const toEnd = lane.lengthM - car.s;
    const next = car.next0 >= 0 ? lanes[car.next0] : null;

    // How fast it likes to go here
    let wish = lane.speedMs * car.pace;
    wish = Math.min(wish, bendSpeed(lane, car.s, car.hint) * car.bends);
    if (next) {
      const bend = next.bend[0] * car.bends;
      wish = Math.min(wish, Math.sqrt(bend * bend + 2 * BEND_BRAKE_MS2 * Math.max(toEnd, 0)));
    }
    if (car.roundTo === Infinity) wish = Math.min(wish, ASIDE_MS);
    else if (car.odo < car.roundTo + 4) wish = Math.min(wish, ROUND_MS);
    wish = Math.max(wish, 1);

    // The car ahead, on this lane or the next ones
    let gap = Infinity;
    let closing = 0;
    if (car.ahead >= 0) {
      const o = cars[car.ahead];
      gap = o.s - o.lengthM - car.s;
      closing = car.v - o.v;
    } else {
      const reach = car.v * 6 + 30;
      let d = toEnd;
      for (let k = 0; k < 3 && d < reach; k++) {
        const on = k === 0 ? car.next0 : k === 1 ? car.next1 : car.next2;
        if (on < 0) break;
        if (last[on] >= 0) {
          const o = cars[last[on]];
          gap = d + o.s - o.lengthM;
          closing = car.v - o.v;
          break;
        }
        d += lanes[on].lengthM;
      }
    }
    let a = follow(car, wish, gap, closing);

    // What is in the way but no part of the traffic
    loose.scan(car);
    if (loose.gapM < Infinity) {
      if (loose.stands && loose.gapM > 9 && !(lane.junction < 0 && toEnd - loose.gapM < QUEUE_M)) car.keepsM = KEEP_MORE_M;
      else if (!loose.stands) car.keepsM = 0;
      const room = Math.max(loose.gapM - car.keepsM, Math.min(loose.gapM, car.gapM));
      a = Math.min(a, follow(car, wish, room, car.v - loose.alongMs));
    } else car.keepsM = 0;
    a = Math.min(a, this.junctions.advise(car, wish, loose.stands ? loose.gapM : Infinity));
    this.held(car, gap, toEnd);
    this.manoeuvres.lanes(car, wish, player);
    if (car.asideAt > 0 && state.timeS > car.asideAt) {
      car.asideAt = 0;
      this.manoeuvres.makeRoom(car, wish, others.length ? this.nearestPlayer(car) : player);
    }
    if (car.roundTo === Infinity) this.manoeuvres.comeBack(car, others.length ? this.nearestPlayer(car) : player);

    // The foot takes a moment, unless it is an emergency
    const least = a < -4 ? -HARDEST_MS2 : car.a - PRESS_MS3 * STEP_S;
    car.a = Math.max(Math.min(a, car.a + EASE_MS3 * STEP_S), least);
    if (car.a < LAMPS_ON_MS2 || car.v < 0.1) car.braking = true;
    else if (car.a > LAMPS_OFF_MS2) car.braking = false;
    this.signal(car, lane.junction >= 0 ? lane.turn : (next?.turn ?? 0), lane.junction >= 0, toEnd);
  }

  /** Held up by something that stands there: it waits, sounds its horn, then goes round it if it can */
  private held(car: TrafficCar, gap: number, toEnd: number): void {
    const { loose, state, player } = this;
    const lane = this.net.lanes[car.lane];
    const next = car.next0 >= 0 ? this.net.lanes[car.next0] : null;
    const stuck = loose.stands && loose.gapM < 8 && loose.gapM < gap && car.v < 0.4;
    // (someone who waits for a red light holds nobody up)
    const waits = lane.junction < 0 && next !== null && next.light >= 0 && toEnd < 45 && signalAspect(state.lightS, next.light, next.lightTurn) !== GREEN;
    if (!stuck || waits) {
      car.heldS = Math.max(0, car.heldS - 2 * STEP_S);
      return;
    }
    car.heldS += STEP_S;
    const o = loose.car >= 0 ? state.cars[loose.car] : null;
    if (car.heldS > car.patienceS && !o && state.timeS > car.hornAt) {
      car.hornUntil = state.timeS + 0.18 + state.random() * (car.hornAt > 0 ? 0.9 : 0.25);
      car.hornAt = state.timeS + 4 + state.random() * 9;
    }
    if (car.heldS < (o ? 2 : car.patienceS + 1.5) || (state.tick + car.beat) % 12 !== 0) return;
    if (o) this.manoeuvres.round(car, o.x, o.z, o.dirX, o.dirZ, o.lengthM / 2, o.halfWidthM, player);
    else {
      const who = loose.car < -1 ? this.others[-2 - loose.car] : player;
      this.manoeuvres.round(car, who.x, who.z, who.dirX, who.dirZ, who.halfLengthM, who.halfWidthM, player);
    }
  }

  private nearestPlayer(car: TrafficCar): TrafficPlayer {
    let best = this.player;
    let least = best.on ? Math.hypot(best.x - car.x, best.z - car.z) : Infinity;
    for (const other of this.others) {
      const far = Math.hypot(other.x - car.x, other.z - car.z);
      if (other.on && far < least) [best, least] = [other, far];
    }
    return best;
  }

  private signal(car: TrafficCar, turn: number, inside: boolean, toEnd: number): void {
    const { odo } = car;
    if (car.wants >= 0) car.blink = car.wants === this.net.lanes[car.lane].left ? BLINK_LEFT : BLINK_RIGHT;
    else if (car.latFrom !== 0 && Number.isNaN(car.roundTo)) car.blink = car.latFrom > 0 ? BLINK_LEFT : BLINK_RIGHT;
    else if (!Number.isNaN(car.roundTo)) car.blink = odo < car.latAt + car.latOver ? (car.latTo < 0 ? BLINK_LEFT : BLINK_RIGHT) : odo > car.roundTo - 6 ? (car.latTo < 0 ? BLINK_RIGHT : BLINK_LEFT) : BLINK_OFF;
    else if (turn !== 0 && (inside || toEnd < Math.max(BLINK_M, car.v * BLINK_S))) car.blink = turn < 0 ? BLINK_LEFT : BLINK_RIGHT;
    else car.blink = BLINK_OFF;
  }

  /** A player flashes its headlights: the car ahead of it in its lane will make room, once it has seen it */
  private askAside(player: TrafficPlayer): void {
    const { state } = this;
    if (!player.on) return;
    let [nearest, best]: [TrafficCar | null, number] = [null, FLASH_M];
    for (let i = 0; i < state.used; i++) {
      const car = state.cars[i];
      if (!car.on || car.mode !== DRIVES || car.dirX * player.dirX + car.dirZ * player.dirZ < 0.85) continue;
      const dx = car.x - player.x;
      const dz = car.z - player.z;
      const ahead = dx * player.dirX + dz * player.dirZ;
      if (ahead < 2 || ahead > best || Math.abs(-dx * player.dirZ + dz * player.dirX) > 1.9) continue;
      nearest = car;
      best = ahead;
    }
    if (nearest) nearest.asideAt = state.timeS + 0.5 + nearest.reactS;
  }

  // ---- Moving

  private move(car: TrafficCar): void {
    const { state } = this;
    const { cars } = state;
    const { lanes } = this.net;
    const was = car.v;
    car.v = Math.max(0, was + car.a * STEP_S);
    // (the last hand's breadth to a stand is not crept)
    if (car.v < 0.06 && car.a < 0.12) car.v = 0;
    let d = ((was + car.v) / 2) * STEP_S;
    if (car.ahead >= 0) {
      const o = cars[car.ahead];
      const most = Math.max(o.s - o.lengthM - 0.2 - car.s, 0);
      if (d > most) {
        d = most;
        car.v = Math.min(car.v, o.v);
      }
    }
    if (car.next0 < 0 && car.s + d > lanes[car.lane].lengthM) {
      d = Math.max(lanes[car.lane].lengthM - car.s, 0);
      car.v = 0;
    }
    car.s += d;
    car.odo += d;
    car.rolled += d;
    while (car.next0 >= 0 && car.s > lanes[car.lane].lengthM) {
      state.unlink(car);
      car.s -= lanes[car.lane].lengthM;
      car.lane = car.next0;
      car.next0 = car.next1;
      car.next1 = car.next2;
      car.next2 = this.onward(car, car.next1);
      car.hint = 1;
      car.lineS = car.waitS = car.seenS = 0;
      state.link(car);
      if (lanes[car.lane].junction >= 0) state.claim(car, car.lane);
    }
    if (car.going >= 0 && state.along(car) - car.lengthM > lanes[car.going].lengthM + 1.5) state.release(car);
    if (car.odo > car.roundTo + BACK_OVER_M || (Number.isNaN(car.roundTo) && car.latFrom !== 0 && car.odo > car.latAt + car.latOver)) {
      car.latFrom = car.latTo = 0;
      car.roundTo = NaN;
    }
    this.place(car, d);
  }

  /** Where the car is: its front axle on its way, the rear one drawn along behind it */
  private place(car: TrafficCar, moved: number): void {
    const { front, rear } = this;
    const lane = this.net.lanes[car.lane];
    const s = car.s - car.frontM;
    car.hint = laneAt(lane, s, car.hint, front);
    laneAt(lane, s - car.baseM, car.hint, rear);
    car.lat = car.latAtOdo(car.odo);
    const way = car.going >= 0 && car.going !== car.next0 ? this.net.lanes[car.going] : null;
    const lat = car.lat + (way ? swingAt(way, this.state.along(car) - car.frontM, car.baseM) : 0);
    const x = front.x - front.dirZ * lat;
    const z = front.z + front.dirX * lat;
    // (from the middle back to the rear axle, where it was)
    const back = car.lengthM / 2 - car.frontM - car.baseM;
    if (moved > 0) {
      const rearX = car.x + car.dirX * back;
      const rearZ = car.z + car.dirZ * back;
      const [goX, goZ] = [x - (rearX + car.dirX * car.baseM), z - (rearZ + car.dirZ * car.baseM)];
      const long = Math.hypot(x - rearX, z - rearZ);
      const went = Math.hypot(goX, goZ);
      if (went > 0.01) {
        const turned = Math.asin(Math.min(Math.max((car.dirX * goZ - car.dirZ * goX) / went, -0.6), 0.6));
        car.steer += (turned - car.steer) * Math.min(1, went * 1.6);
      }
      car.dirX = (x - rearX) / long;
      car.dirZ = (z - rearZ) / long;
    }
    const middle = car.frontM - car.lengthM / 2;
    car.x = x + car.dirX * middle;
    car.z = z + car.dirZ * middle;
    car.climb = (front.y - rear.y) / car.baseM;
    car.y = front.y + car.climb * middle;
  }
}
