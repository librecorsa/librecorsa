import { DRIVES, KIND_SHARE, STRUCK, type TrafficCar, type TrafficModel } from "./car";
import type { TrafficPlayer } from "./loose";
import { pickModel } from "./parked";
import { LONG_BASE_M } from "./net";
import type { TrafficState } from "./state";

/**
 * Which streets have traffic: those round the player, and the ones further off that can be seen from there. Cars come
 * and go behind buildings only, or so far away that nobody sees it.
 */

/** There is traffic everywhere within this of the player, and as far as this where the street is in view (m) */
export const ROUND_M = 380;
export const FAR_M = 720;
/** A car goes once it is this much further away, so that none comes and goes at the edge (m) */
const LEAVE_M = 60;
/** Out of sight, but never this near (m) */
const NEAR_M = 45;
/** A place a car can come at every so many metres of lane, this far from a street's ends (m) */
const SPOT_M = 25;
const SPOT_ENDS_M = 14;
/** The places are looked at in turn, one in so many each time */
const LOOK_IN = 12;
/** A car that was hit is taken away once it has stood so long (s), out of sight or this far off (m) */
const WRECK_S = 20;
const WRECK_M = 260;
/** One that has waited so long for its turn makes way for another, out of sight (s) */
const STUCK_S = 75;

export class Population {
  private readonly lane: Int32Array;
  private readonly s: Float32Array;
  private readonly x: Float32Array;
  private readonly z: Float32Array;
  /** 1: it can be seen from where the player is */
  private readonly seen: Uint8Array;
  private looking = 0;
  /** How many cars there are to be in this moment */
  wanted = 0;

  constructor(
    private readonly state: TrafficState,
    private readonly models: readonly TrafficModel[],
    private readonly enter: (car: TrafficCar, model: number, lane: number, s: number) => void,
  ) {
    const { lanes } = state.net;
    const [lane, s, x, z]: number[][] = [[], [], [], []];
    for (const l of lanes) {
      if (l.junction >= 0) continue;
      const n = Math.max(1, Math.floor((l.lengthM - 2 * SPOT_ENDS_M) / SPOT_M));
      for (let i = 0; i < n; i++) {
        const at = SPOT_ENDS_M + ((i + 0.5) * (l.lengthM - 2 * SPOT_ENDS_M)) / n;
        let k = 1;
        while (k < l.at.length - 1 && l.at[k] < at) k++;
        const t = (at - l.at[k - 1]) / (l.at[k] - l.at[k - 1]);
        lane.push(l.id);
        s.push(at);
        x.push(l.points[k * 3 - 3] + t * (l.points[k * 3] - l.points[k * 3 - 3]));
        z.push(l.points[k * 3 - 1] + t * (l.points[k * 3 + 2] - l.points[k * 3 - 1]));
      }
    }
    this.lane = Int32Array.from(lane);
    this.s = Float32Array.from(s);
    this.x = Float32Array.from(x);
    this.z = Float32Array.from(z);
    this.seen = new Uint8Array(lane.length);
  }

  /** A few times a second: takes away who has gone, and lets others come. `perKm`: cars on a kilometre of lane */
  tend(eyeX: number, eyeZ: number, perKm: number): void {
    const { state } = this;
    const count = this.takeAway(eyeX, eyeZ);
    this.look(eyeX, eyeZ, LOOK_IN);
    this.want(eyeX, eyeZ, perKm);
    if (count > this.wanted * 1.12 + 2) this.thinOut(eyeX, eyeZ);
    let missing = Math.min(Math.ceil(this.wanted - count), 3);
    for (let tries = 0; tries < 40 && missing > 0; tries++) {
      const i = Math.floor(state.random() * this.lane.length);
      const far = Math.hypot(this.x[i] - eyeX, this.z[i] - eyeZ);
      if (far > FAR_M || far < NEAR_M || (far > ROUND_M && !this.seen[i])) continue;
      if (far < FAR_M - 50 && !this.isHidden(i, eyeX, eyeZ)) continue;
      if (this.come(i)) missing--;
    }
  }

  /** All at once, in view or not: when the player appears somewhere */
  fill(eyeX: number, eyeZ: number, perKm: number, player: TrafficPlayer): void {
    this.look(eyeX, eyeZ, 1);
    this.want(eyeX, eyeZ, perKm);
    let missing = Math.round(this.wanted);
    for (let tries = 0; tries < 4000 && missing > 0; tries++) {
      const i = Math.floor(this.state.random() * this.lane.length);
      const far = Math.hypot(this.x[i] - eyeX, this.z[i] - eyeZ);
      if (far > FAR_M || (far > ROUND_M && !this.seen[i]) || (player.on && Math.hypot(this.x[i] - player.x, this.z[i] - player.z) < 22)) continue;
      if (this.come(i)) missing--;
    }
  }

  private takeAway(eyeX: number, eyeZ: number): number {
    const { state } = this;
    let count = 0;
    for (let i = 0; i < state.used; i++) {
      const car = state.cars[i];
      if (!car.on) continue;
      const far = Math.hypot(car.x - eyeX, car.z - eyeZ);
      const wreck = car.mode === STRUCK;
      // (a bus that can only go on by a turn too tight for it is spared that where nobody sees it)
      const may = wreck ? car.stillS > WRECK_S : far > ROUND_M + LEAVE_M || (far > NEAR_M && (car.waitS > STUCK_S || !this.fits(car)));
      if (far > FAR_M + LEAVE_M || (wreck && may && far > WRECK_M) || (may && this.carHidden(car, eyeX, eyeZ))) state.drop(car);
      else if (!wreck) count++;
    }
    return count;
  }

  private fits(car: TrafficCar): boolean {
    return car.baseM < LONG_BASE_M || car.next0 < 0 || fitsWay(this.state.net.lanes[car.next0].radiusM, car.baseM);
  }

  private look(eyeX: number, eyeZ: number, inTurns: number): void {
    const { hides } = this.state.net;
    this.looking = (this.looking + 1) % inTurns;
    for (let i = this.looking; i < this.lane.length; i += inTurns) {
      const far = Math.hypot(this.x[i] - eyeX, this.z[i] - eyeZ);
      this.seen[i] = far < FAR_M && !hides.hidden(eyeX, eyeZ, this.x[i], this.z[i]) ? 1 : 0;
    }
  }

  private want(eyeX: number, eyeZ: number, perKm: number): void {
    let spots = 0;
    for (let i = 0; i < this.lane.length; i++) {
      const dx = this.x[i] - eyeX;
      const dz = this.z[i] - eyeZ;
      const far2 = dx * dx + dz * dz;
      if (far2 < ROUND_M * ROUND_M || (this.seen[i] && far2 < FAR_M * FAR_M)) spots++;
    }
    this.wanted = Math.min((spots * SPOT_M * perKm) / 1000, this.state.cars.length - 24);
  }

  /** One too many: the first that is out of sight goes */
  private thinOut(eyeX: number, eyeZ: number): void {
    const { state } = this;
    const from = Math.floor(state.random() * state.used);
    for (let k = 0; k < state.used; k++) {
      const car = state.cars[(from + k) % state.used];
      if (!car.on || car.mode !== DRIVES || Math.hypot(car.x - eyeX, car.z - eyeZ) < NEAR_M * 2 || !this.carHidden(car, eyeX, eyeZ)) continue;
      state.drop(car);
      return;
    }
  }

  private carHidden(car: TrafficCar, eyeX: number, eyeZ: number): boolean {
    const { hides } = this.state.net;
    const half = car.lengthM / 2 + 1;
    for (let k = -1; k <= 1; k++) if (!hides.hidden(eyeX, eyeZ, car.x + car.dirX * half * k, car.z + car.dirZ * half * k)) return false;
    return true;
  }

  private isHidden(i: number, eyeX: number, eyeZ: number): boolean {
    const { hides } = this.state.net;
    for (const [dx, dz] of AROUND) if (!hides.hidden(eyeX, eyeZ, this.x[i] + dx, this.z[i] + dz)) return false;
    return true;
  }

  /** A car at a place, if there is room for it between those on the lane */
  private come(i: number): boolean {
    const { state } = this;
    const { cars, last } = state;
    const lane = this.lane[i];
    const s = this.s[i];
    const model = pickModel(this.models, KIND_SHARE, state.random(), (m) => state.net.lanes[lane].next.some((way) => fitsWay(state.net.lanes[way].radiusM, m.wheelbase)));
    const lengthM = this.models[model].length;
    let behind = -1;
    let ahead = last[lane];
    while (ahead >= 0 && cars[ahead].s < s) {
      behind = ahead;
      ahead = cars[ahead].ahead;
    }
    if (ahead >= 0 && cars[ahead].s - cars[ahead].lengthM - s < 12) return false;
    if (behind >= 0 && s - lengthM - cars[behind].s < 8 + cars[behind].v * 1.6) return false;
    if (s - lengthM < 2) return false;
    const car = state.take();
    if (!car) return false;
    this.enter(car, model, lane, s);
    return true;
  }
}

/** Round a place: all of a car that comes there has to be out of sight */
const AROUND: readonly (readonly [number, number])[] = [0, 4, 9].flatMap((r) =>
  r === 0
    ? [[0, 0] as const]
    : [
        [r, 0],
        [-r, 0],
        [0, r],
        [0, -r],
      ] as const,
);

/** Whether a car of this wheelbase gets round a bend without its rear wheels cutting it (they do by base² / 2 radius) */
export const fitsWay = (radiusM: number, baseM: number) => baseM < LONG_BASE_M || radiusM > (baseM * baseM) / 1.5;
