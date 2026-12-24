import { DRIVES, type TrafficCar } from "./car";
import { follow } from "./driver";
import type { TrafficPlayer } from "./loose";
import { laneAt, type Lane, type LanePlace } from "./net";
import type { ParkedCars } from "./parked";
import type { TrafficState } from "./state";

/**
 * What the traffic does besides following its lane: changing lanes (MOBIL, Kesting, Treiber and Helbing, 2007), going
 * round something that stands in the way, and making room for a player who flashes the headlights.
 */

/** MOBIL: how much of the others' loss counts, what a change has to bring (m/s2), and the harder braking it may ask of the one behind (m/s2) */
const POLITE = 0.3;
const WORTH_MS2 = 0.25;
const KEEP_RIGHT_MS2 = 0.12;
const SAFE_MS2 = -2.5;
/** The indicator goes on this long before a car changes lanes (s) */
const SIGNAL_S = 1.2;
/** Not this near to the end of a street (m), and another change after this long (s) */
const CHANGE_CLEAR_M = 30;
const CHANGE_AGAIN_S = 8;
/** Between two cars side by side, one of them going round the other (m), and to the kerb (m) */
const PASS_M = 0.5;
const KERB_M = 0.3;
/** Going round something: this fast (m/s) */
export const ROUND_MS = 5.5;
/** Standing aside: this slow (m/s), at most so long (s), and this much to the side at least (m) */
export const ASIDE_MS = 6;
const ASIDE_S = 9;
const ASIDE_LEAST_M = 0.7;

/** Over how much road a car at `v` m/s changes lanes (m) */
const changeOver = (v: number) => Math.max(14, v * 3.4);

export class Manoeuvres {
  private readonly place: LanePlace = { x: 0, y: 0, z: 0, dirX: 1, dirZ: 0 };
  private readonly bays: number[] = [];

  constructor(
    private readonly state: TrafficState,
    private readonly parked: ParkedCars,
    /** Picks where a car that has changed lanes goes on to */
    private readonly plan: (car: TrafficCar) => void,
    /** The other players of a room this game hosts */
    private readonly others: readonly TrafficPlayer[] = [],
  ) {}

  /** Lanes: whether to change, then the indicator, then the change. Asked every step; it makes up its mind about once a second */
  lanes(car: TrafficCar, wish: number, player: TrafficPlayer): void {
    const { state } = this;
    const { lanes } = state.net;
    const lane = lanes[car.lane];
    if (lane.junction >= 0 || (lane.left < 0 && lane.right < 0)) {
      car.wants = -1;
      return;
    }
    if (car.wants >= 0) {
      if (state.timeS - car.wantsAt < SIGNAL_S) return;
      if (this.gain(car, wish, lane, lanes[car.wants], player) > -Infinity) this.change(car, lane, lanes[car.wants]);
      car.wants = -1;
      return;
    }
    if ((state.tick + car.beat) % 25 !== 0 || state.timeS < car.changeAt || !Number.isNaN(car.roundTo)) return;
    let best = WORTH_MS2;
    for (const to of [lane.left, lane.right]) {
      if (to < 0) continue;
      const gain = this.gain(car, wish, lane, lanes[to], player) + (to === lane.right ? KEEP_RIGHT_MS2 : -KEEP_RIGHT_MS2);
      if (gain > best) {
        best = gain;
        car.wants = to;
        car.wantsAt = state.timeS;
      }
    }
  }

  /** What a change of lanes brings the car and the two behind it (m/s2), or -Infinity: it is not safe */
  private gain(car: TrafficCar, wish: number, lane: Lane, to: Lane, player: TrafficPlayer): number {
    const { cars, last } = this.state;
    const s = (car.s / lane.lengthM) * to.lengthM;
    if (car.s < car.lengthM + 4 || lane.lengthM - car.s < CHANGE_CLEAR_M + car.v * 3) return -Infinity;
    let behind = -1;
    let ahead = last[to.id];
    while (ahead >= 0 && cars[ahead].s < s) {
      behind = ahead;
      ahead = cars[ahead].ahead;
    }
    const inFront = ahead >= 0 ? cars[ahead] : null;
    const after = behind >= 0 ? cars[behind] : null;
    const front = inFront ? inFront.s - inFront.lengthM - s : Infinity;
    const back = after ? s - car.lengthM - after.s : Infinity;
    // (it has to get past the tail of the one it leaves behind)
    const own = car.ahead >= 0 ? cars[car.ahead] : null;
    if (own && own.s - own.lengthM - car.s < changeOver(car.v) * 0.7 + Math.max(car.v - own.v, 0) * 2) return -Infinity;
    if (front < 2 || back < 2 || this.playerBeside(car, to, s, player)) return -Infinity;
    const now = own ? follow(car, wish, own.s - own.lengthM - car.s, car.v - own.v) : follow(car, wish, Infinity, 0);
    const then = inFront ? follow(car, wish, front, car.v - inFront.v) : follow(car, wish, Infinity, 0);
    if (then < SAFE_MS2) return -Infinity;
    let others = 0;
    if (after) {
      const its = to.speedMs * after.pace;
      const loses = follow(after, its, back, after.v - car.v);
      if (loses < SAFE_MS2) return -Infinity;
      others += loses - after.a;
    }
    return then - now + POLITE * others;
  }

  /** Whether a player is where the car wants to go, or about to be */
  private playerBeside(car: TrafficCar, to: Lane, s: number, player: TrafficPlayer): boolean {
    if (this.beside(car, to, s, player)) return true;
    for (const other of this.others) if (this.beside(car, to, s, other)) return true;
    return false;
  }

  private beside(car: TrafficCar, to: Lane, s: number, player: TrafficPlayer): boolean {
    if (!player.on) return false;
    const { place } = this;
    laneAt(to, s - car.lengthM / 2, car.hint, place);
    const dx = player.x - place.x;
    const dz = player.z - place.z;
    if (Math.abs(-dx * place.dirZ + dz * place.dirX) > car.halfWidthM + player.halfWidthM + 0.8) return false;
    const along = dx * place.dirX + dz * place.dirZ;
    const nears = player.vx * place.dirX + player.vz * place.dirZ - car.v;
    const clear = car.lengthM / 2 + player.halfLengthM + 3;
    return along > -clear - Math.max(nears, 0) * 3 && along < clear + Math.max(-nears, 0) * 3;
  }

  private change(car: TrafficCar, lane: Lane, to: Lane): void {
    const { state, place } = this;
    const lat = car.latAtOdo(car.odo);
    laneAt(lane, car.s - car.frontM, car.hint, place);
    const x = place.x - place.dirZ * lat;
    const z = place.z + place.dirX * lat;
    state.unlink(car);
    if (car.going >= 0 && car.going === car.next0) state.release(car);
    car.s = (car.s / lane.lengthM) * to.lengthM;
    car.lane = to.id;
    car.hint = laneAt(to, car.s - car.frontM, car.hint, place);
    car.latFrom = -(x - place.x) * place.dirZ + (z - place.z) * place.dirX;
    car.latTo = 0;
    car.latAt = car.odo;
    car.latOver = changeOver(car.v);
    car.roundTo = NaN;
    car.changeAt = state.timeS + CHANGE_AGAIN_S;
    state.link(car);
    this.plan(car);
  }

  /** Round what stands `gapM` ahead, if there is room beside it and nobody is coming. `x`, `z`, `dirX`, `dirZ` and the half sizes are its outline's */
  round(car: TrafficCar, x: number, z: number, dirX: number, dirZ: number, halfLengthM: number, halfWidthM: number, player: TrafficPlayer): boolean {
    const { state, place } = this;
    const lane = state.net.lanes[car.lane];
    if (lane.junction >= 0) return false;
    laneAt(lane, car.s, car.hint, place);
    const dx = x - place.x;
    const dz = z - place.z;
    const along = dx * place.dirX + dz * place.dirZ;
    const beside = -dx * place.dirZ + dz * place.dirX;
    const [turned, straight] = [Math.abs(-dirX * place.dirZ + dirZ * place.dirX), Math.abs(dirX * place.dirX + dirZ * place.dirZ)];
    const long = halfLengthM * straight + halfWidthM * turned;
    const wide = halfLengthM * turned + halfWidthM * straight;
    const until = along + long + car.lengthM + 1;
    if (along - long < 3.2 || car.s + until + 12 > lane.lengthM) return false;
    // On its left, or else on its right
    for (const side of [-1, 1]) {
      const lat = beside + side * (wide + car.halfWidthM + PASS_M);
      if (side < 0 ? -lat > lane.roomLeftM - car.halfWidthM - KERB_M : lat > lane.roomRightM - car.halfWidthM - KERB_M) continue;
      if (!this.isClear(car, place, lat, until, player)) continue;
      car.latFrom = car.latAtOdo(car.odo);
      car.latTo = lat;
      car.latAt = car.odo;
      car.latOver = Math.min(Math.max(along - long + 2, 6), 14);
      car.roundTo = car.odo + until;
      car.heldS = 0;
      return true;
    }
    return false;
  }

  /** Whether the strip `lat` metres to the side of the lane is free for as long as going round takes */
  private isClear(car: TrafficCar, from: LanePlace, lat: number, until: number, player: TrafficPlayer): boolean {
    const { cars, used } = this.state;
    const takesS = (until + 12) / (ROUND_MS * 0.7);
    const free = (x: number, z: number, vx: number, vz: number, halfLengthM: number, halfWidthM: number): boolean => {
      const along = (x - from.x) * from.dirX + (z - from.z) * from.dirZ;
      const beside = -(x - from.x) * from.dirZ + (z - from.z) * from.dirX;
      if (Math.abs(beside - lat) > halfWidthM + car.halfWidthM + PASS_M * 0.8) return true;
      const nears = -(vx * from.dirX + vz * from.dirZ);
      return along < -halfLengthM - 2 + Math.min(nears, 0) * 3 || along > until + 14 + halfLengthM + Math.max(nears, 0) * takesS;
    };
    for (let i = 0; i < used; i++) {
      const o = cars[i];
      if (o.on && o !== car && !free(o.x, o.z, o.mode === DRIVES ? o.dirX * o.v : o.vx, o.mode === DRIVES ? o.dirZ * o.v : o.vz, o.lengthM / 2, o.halfWidthM)) return false;
    }
    if (player.on && !free(player.x, player.z, player.vx, player.vz, player.halfLengthM, player.halfWidthM)) return false;
    for (const o of this.others) if (o.on && !free(o.x, o.z, o.vx, o.vz, o.halfLengthM, o.halfWidthM)) return false;
    return this.noneParked(car, from, lat, until);
  }

  private noneParked(car: TrafficCar, from: LanePlace, lat: number, until: number): boolean {
    const { parked, bays } = this;
    const n = parked.near(from.x + (from.dirX * until) / 2, from.z + (from.dirZ * until) / 2, until / 2 + 12, bays);
    for (let i = 0; i < n; i++) {
      const dx = parked.x[bays[i]] - from.x;
      const dz = parked.z[bays[i]] - from.z;
      const along = dx * from.dirX + dz * from.dirZ;
      if (along > -car.lengthM - 3 && along < until + 3 && Math.abs(-dx * from.dirZ + dz * from.dirX - lat) < car.halfWidthM + 1.15) return false;
    }
    return true;
  }

  /** The player comes up behind and flashes: the car changes lanes or pulls over to the kerb, if it safely can */
  makeRoom(car: TrafficCar, wish: number, player: TrafficPlayer): void {
    const { state, place } = this;
    const { lanes } = state.net;
    const lane = lanes[car.lane];
    if (lane.junction >= 0 || !Number.isNaN(car.roundTo) || car.wants >= 0) return;
    for (const to of [lane.right, lane.left]) {
      if (to < 0 || this.gain(car, wish, lane, lanes[to], player) === -Infinity) continue;
      car.wants = to;
      // (it has seen the lights: a short signal will do)
      car.wantsAt = state.timeS - SIGNAL_S / 2;
      return;
    }
    const lat = Math.min(lane.roomRightM - car.halfWidthM - KERB_M, 2.6);
    const roomM = 26 + car.v * 1.6;
    if (lat < ASIDE_LEAST_M || lane.lengthM - car.s < roomM + 8 || car.s < car.lengthM) return;
    laneAt(lane, car.s, car.hint, place);
    if (!this.noneParked(car, place, lat, roomM)) return;
    car.latFrom = car.latAtOdo(car.odo);
    car.latTo = lat;
    car.latAt = car.odo;
    car.latOver = Math.max(14, car.v * 2.2);
    car.roundTo = Infinity;
    car.asideUntil = state.timeS + ASIDE_S;
  }

  /** Standing aside: back into the lane once the player is past, or after a while */
  comeBack(car: TrafficCar, player: TrafficPlayer): void {
    if (car.roundTo !== Infinity) return;
    const ahead = (player.x - car.x) * car.dirX + (player.z - car.z) * car.dirZ;
    const beside = Math.abs(ahead) < car.lengthM / 2 + player.halfLengthM + 6 && Math.hypot(player.x - car.x, player.z - car.z) < 12;
    const lane = this.state.net.lanes[car.lane];
    if ((!beside && (ahead > 0 || this.state.timeS > car.asideUntil)) || lane.lengthM - car.s < 28) car.roundTo = car.odo + 1;
  }
}
