import type { TrafficCar } from "./car";
import { canBrake, canStop, follow, stopIn, timeFor } from "./driver";
import { AMBER, GREEN, signalAspect } from "./lights";
import { CROSSES, type Crossing, type Lane, PARTS } from "./net";
import { STEP_S, type TrafficState } from "./state";

/**
 * How the traffic goes through a junction: a car takes its way when its light or stop sign lets it, there is room for it
 * on the other side, and nobody who goes first is in or near its way. Who has decided is known to the others at once, and
 * a car decides anew every step for as long as it can still stop.
 */

/** A car stops this far before the line (m) */
const LINE_M = 1.2;
/** A car looks at the junction from here on (m), or from this many seconds away */
const LOOK_M = 40;
const LOOK_S = 5;
/** Who waits inside a junction for a gap stands this far before the other's way, at least so far over the line (m) */
const HOLD_M = 1;
const HOLD_LEAST_M = 0.5;
/** ... or a little further on: nobody stops to the hand's breadth (m) */
const SLACK_M = 0.4;
/** So much is kept clear before and after a car where it crosses another's way (m) */
const EDGE_M = 0.5;
/** A gap is long enough with this much to spare (s): crossing in front of another, and turning into its lane */
const SPARE_S = 1;
const SPARE_MERGE_S = 1.6;
/** After so long a driver goes before one who has the right of way but stands (s) */
const TIRED_S = 10;
const STOP_SIGN_S = 0.8;
/** To let another in ahead a car only eases off, for as long as it can still wait where the two ways meet (m/s2) */
const FALL_BACK_MS2 = -2;

export class Junctions {
  /** Where on its way the car has to stand (m along it, Infinity: nowhere), from yieldTo */
  private standAt = Infinity;

  constructor(private readonly state: TrafficState) {}

  /**
   * The acceleration the junction ahead of a car (or the one it is in) lets it have. `wish`: how fast it likes to go;
   * `blockedM`: how far away something stands on its way that is no part of the traffic (m)
   */
  advise(car: TrafficCar, wish: number, blockedM: number): number {
    const { state } = this;
    const { lanes } = state.net;
    const lane = lanes[car.lane];
    const inside = lane.junction >= 0;
    if (!inside && car.next0 < 0) return stopIn(car, wish, Math.max(lane.lengthM - car.s - LINE_M, 0));
    const way = inside ? lane : lanes[car.next0];
    // (one street that becomes another: there is no junction)
    if (way.junction < 0) return Infinity;
    const pos = inside ? car.s : car.s - lane.lengthM;
    if (!inside && -pos > Math.max(LOOK_M, car.v * LOOK_S)) {
      if (car.going === way.id) state.release(car);
      return Infinity;
    }
    let a = this.yieldTo(car, way, pos, wish);
    car.standAt = this.standAt;
    if (inside) {
      if (this.standAt === Infinity) return a;
      if (car.v < 0.3) car.waitS += STEP_S;
      return Math.min(a, this.toStand(car, wish, pos));
    }

    const line = Math.max(-pos - LINE_M, 0);
    const lit = way.light < 0 || this.lightLets(car, way, -pos);
    if (way.stop && car.v < 0.3 && line < 2.5) car.lineS += STEP_S;
    let may =
      lit &&
      (!way.stop || car.lineS >= STOP_SIGN_S) &&
      (this.standAt === Infinity || (way.light >= 0 && this.standAt >= HOLD_LEAST_M)) &&
      blockedM > way.lengthM - pos + car.lengthM + car.gapM &&
      this.hasRoomAfter(car, way, pos);
    if (car.v < 0.3 && line < 4) {
      if (lit) car.waitS += STEP_S;
      car.seenS = may ? car.seenS + STEP_S : 0;
      may &&= car.seenS >= car.reactS;
    }
    // (for a light that has just changed a car only stops if it can do so firmly; for another car it brakes as it can)
    if (!may && (lit ? canBrake(car.v, -pos) : canStop(car.v, -pos))) {
      if (car.going === way.id) state.release(car);
      return Math.min(a, stopIn(car, wish, line));
    }
    // (or it is too late to stop)
    state.claim(car, way.id);
    return Math.min(a, this.toStand(car, wish, pos));
  }

  /** The acceleration to stand where the car has to wait, unless it is past that */
  private toStand(car: TrafficCar, wish: number, pos: number): number {
    const gap = this.standAt - pos;
    return gap < Infinity && canBrake(car.v, gap + SLACK_M) ? stopIn(car, wish, Math.max(gap, 0)) : Infinity;
  }

  private lightLets(car: TrafficCar, way: Lane, toLine: number): boolean {
    const aspect = signalAspect(this.state.lightS, way.light, way.lightTurn);
    return aspect === GREEN || (aspect === AMBER && !canStop(car.v, toLine));
  }

  /** Whether the car can leave the junction again: room behind the last one there, less what others are on their way to take */
  private hasRoomAfter(car: TrafficCar, way: Lane, pos: number): boolean {
    const { cars, last, through, net } = this.state;
    const to = way.next[0];
    const end = last[to];
    if (end < 0) return true;
    const o = cars[end];
    let room = o.s - o.lengthM + Math.min(o.v * 2.5, 25);
    for (let i = through[way.junction]; i >= 0; i = cars[i].peer) {
      const p = cars[i];
      const other = net.lanes[p.going];
      if (p === car || other.next[0] !== to) continue;
      const left = other.lengthM - this.state.along(p);
      if (left > 0 && left < way.lengthM - pos) room -= p.lengthM + p.gapM;
    }
    return room > car.lengthM + car.gapM + 1;
  }

  /**
   * What the others who go through the junction ask of the car: the acceleration to stay behind those it follows, and
   * (standAt) where it has to wait for the ones it lets go first
   */
  private yieldTo(car: TrafficCar, way: Lane, pos: number, wish: number): number {
    const { state } = this;
    const { cars, net } = state;
    let a = Infinity;
    this.standAt = Infinity;
    const tail = pos - car.lengthM;
    for (let i = state.through[way.junction]; i >= 0; i = cars[i].peer) {
      if (i === car.index) continue;
      const o = cars[i];
      const others = net.lanes[o.going];
      const list = way.versus[others.place];
      if (!list) continue;
      const front = state.along(o);
      for (const c of list) {
        // (the places are for two cars: wider ones are in each other's way for longer)
        const edge = EDGE_M + Math.max(car.halfWidthM + o.halfWidthM - 1.9, 0) * 2;
        if (front - o.lengthM > c.otherTo + edge || tail > c.to + edge) continue;
        if (c.kind === PARTS) {
          // Both come from one lane: in its order for as long as they are side by side
          if (front > pos || (front === pos && o.index < car.index)) {
            const gap = front - o.lengthM - pos;
            a = Math.min(a, follow(car, wish, gap, car.v - o.v));
            // (two do not wait in a junction one behind the other)
            if (pos <= 0 && o.v < 1.5 && gap + pos < car.lengthM + car.gapM + 1) this.standAt = -1;
          }
          continue;
        }
        const first = this.goesFirst(car, way, pos, o, others, front, c);
        if (c.kind === CROSSES) this.cross(car, way, pos, o, others, front, c, first, wish);
        else a = Math.min(a, this.merge(car, way, pos, o, others, front, c, first, wish));
      }
    }
    if (pos <= 0) {
      const before = state.last[way.id];
      if (before >= 0 && cars[before].v < 1.5 && cars[before].s - cars[before].lengthM < car.lengthM + car.gapM + 1) this.standAt = -1;
    }
    return a;
  }

  /** Whether the car goes before `o`, where their ways meet */
  private goesFirst(car: TrafficCar, way: Lane, pos: number, o: TrafficCar, others: Lane, front: number, c: Crossing): boolean {
    // Who is still inside when the lights change leaves first
    const changed = way.light >= 0 && others.light >= 0 && way.lightTurn !== others.lightTurn;
    if (changed && pos > 0 !== front > 0) return pos > 0;
    if (c.gives !== 2 && !changed) return c.gives === 0;
    return car.goingAt < o.goingAt || (car.goingAt === o.goingAt && car.index < o.index);
  }

  private cross(car: TrafficCar, way: Lane, pos: number, o: TrafficCar, others: Lane, front: number, c: Crossing, first: boolean, wish: number): void {
    // (in it already: the only way is on)
    if (pos > c.from) return;
    const there = front > c.otherFrom - EDGE_M;
    if (first && !there && canStop(o.v, c.otherFrom - HOLD_M + SLACK_M - front)) return;
    const top = way.turn === 0 ? wish : Math.min(way.slowMs * 1.1, wish);
    const theirs = others.turn === 0 ? others.speedMs : Math.min(others.slowMs * 1.2, others.speedMs);
    const inS = timeFor(c.from - pos, car.v, car.accel, top);
    const outS = timeFor(c.to - pos + car.lengthM, car.v, car.accel, top);
    const theyInS = there ? 0 : timeFor(c.otherFrom - front, o.v, o.accel, Math.max(theirs, o.v));
    if (outS + SPARE_S < theyInS) return;
    const clears = o.v > 1 && o.standAt - o.lengthM > c.otherTo;
    if (clears && timeFor(c.otherTo - front + o.lengthM, o.v, o.accel, Math.max(theirs * 0.8, o.v)) + 0.4 < inS) return;
    if (!there && o.v < 0.1 && car.waitS > TIRED_S) return;
    this.standAt = Math.min(this.standAt, c.from - HOLD_M);
  }

  private merge(car: TrafficCar, way: Lane, pos: number, o: TrafficCar, others: Lane, front: number, c: Crossing, first: boolean, wish: number): number {
    const mine = way.lengthM - pos;
    const its = others.lengthM - front;
    const there = front > c.otherFrom - EDGE_M;
    if (its < mine || (its === mine && o.index < car.index) || (there && pos < c.from)) {
      if (first && !there && canStop(o.v, c.otherFrom - HOLD_M + SLACK_M - front)) return Infinity;
      const gap = mine - its - o.lengthM;
      if (pos >= c.from) return follow(car, wish, Math.max(gap, 0.2), car.v - o.v);
      if (gap > car.gapM + 1) return Math.max(follow(car, wish, gap, car.v - o.v), FALL_BACK_MS2);
      this.standAt = Math.min(this.standAt, c.from - HOLD_M);
      return Infinity;
    }
    if (first || pos > c.from) return Infinity;
    const top = way.turn === 0 ? wish : Math.min(way.slowMs * 1.1, wish);
    const soon = timeFor(its, o.v, o.accel, Math.max(others.turn === 0 ? others.speedMs : others.slowMs * 1.2, o.v));
    // (the faster the other comes, the more room it needs behind a car that has just turned in)
    const spare = SPARE_MERGE_S + Math.max(others.speedMs - top, 0) / 4;
    if (soon - timeFor(mine, car.v, car.accel, top) > spare || (o.v < 0.1 && car.waitS > TIRED_S)) return Infinity;
    this.standAt = Math.min(this.standAt, c.from - HOLD_M);
    return Infinity;
  }
}
