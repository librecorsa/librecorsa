import { type CityHit, encodeTraffic, ID_BYTES, APPEAR_BYTES, CAR_BYTES, DENT_BYTES, HEAD_BYTES, MAX_TRAFFIC_BYTES, PLACE_REACH_M, type TrafficContent, type WireAppearance, wireId } from "@/lib/net/traffic-codec";
import { DRIVES, STRUCK, type TrafficCar } from "./car";
import { dentCar } from "./dents";
import type { TrafficLevel } from "./level";
import type { OtherPlayer } from "./loose";
import type { TrafficPlay } from "./play";

/**
 * The traffic of a private room, on its host: the host's one simulation reckons with every player's car (sim.others),
 * and each guest is told about the cars near it, the nearest the most often. It costs the room server nothing: the
 * packets go over the WebRTC state channel. No DOM, no three.js.
 *
 * The cost: no relay message in any size of room, and no server bytes unless a guest's link runs through TURN. A guest
 * gets 36,000 packets an hour of 200 to 400 bytes on the heavy setting (1,200 at most): 7 to 14 MB an hour, so the
 * host uploads about that in a room of 2, 50 to 100 MB in a room of 8 and 140 to 270 MB in a room of 20.
 */

/** Packets a second to a guest, and to one behind a TURN relay, whose bytes are paid for */
export const SEND_HZ = 10;
export const TURN_SEND_HZ = 5;
/** A guest is told of the cars this near to it (m), and of one it knows until it is this much further */
export const SEND_M = 600;
const LEAVE_M = 40;
/** How much of a place in the next packet a car gains, by how far from the guest it is (m) */
const WEIGHTS: readonly (readonly [far: number, weight: number])[] = [
  [60, 1],
  [150, 0.5],
  [300, 0.25],
  [Infinity, 0.1],
];
/** One that stands gains less */
const STANDS = 0.5;
/** What a car looks like is told so many times when it comes near, and again after this (ms) */
const APPEAR_TIMES = 3;
const APPEAR_EVERY_MS = 3000;
/** Its dents are told so many times when they change, and again after this (ms) */
const DENT_TIMES = 3;
const DENT_EVERY_MS = 3000;
const DENTS_MOST = 6;
/** A car that is gone is said so many times */
const GONE_TIMES = 3;
const GONE_MOST = 40;
/** Packets at once to a guest, at most, when its turn comes after a long wait */
const CATCH_UP_MOST = 4;
/** Parking spaces whose car has left, in a packet: all of them are gone through in turn */
const BAYS_MOST = 16;
/** A guest's hit: the car has to be this near to it (m, and more the faster it goes), and so many a second are heard */
const HIT_REACH_M = 14;
const HIT_REACH_S = 0.6;
const HITS_A_SECOND = 6;
const SPIN_MOST = 8;

/** Another player of the room, as its host knows it this frame */
export interface RoomPlayer {
  peerId: string;
  /** The middle of its outline, and the way it looks (unit) */
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  vx: number;
  vz: number;
  /** rad/s, + to the right */
  turnRate: number;
  halfLengthM: number;
  halfWidthM: number;
  massKg: number;
  yawInertiaKgM2: number;
  flashes: boolean;
}

export interface TrafficGuest {
  peerId: string;
  viaTurn: boolean;
}

/** What a guest has been told of a car */
interface Known {
  car: TrafficCar;
  id: number;
  due: number;
  told: number;
  toldMs: number;
  knocks: number;
  dentTold: number;
  dentMs: number;
}

interface Guest {
  nextMs: number;
  /** When it was last sent one */
  lastMs: number;
  seq: number;
  known: Map<number, Known>;
  /** Cars to be said to be gone, and how often still */
  gone: Map<number, number>;
  bayFrom: number;
  hits: number;
  hitsSinceMs: number;
}

type Player = OtherPlayer & { peerId: string; speed: number; here: boolean };

export class HostTraffic {
  /** The last packet had no room for every car due */
  private behind = false;
  private readonly players = new Map<string, Player>();
  private readonly guests = new Map<string, Guest>();
  private readonly due: Known[] = [];
  private readonly bays: number[] = [];

  constructor(private readonly play: TrafficPlay) {}

  /** Who is on the road besides the host, `dtS` after the last time */
  setPlayers(list: readonly RoomPlayer[], dtS: number): void {
    const { others } = this.play.sim;
    for (const player of this.players.values()) player.here = false;
    for (const now of list) {
      let player = this.players.get(now.peerId);
      const speed = Math.hypot(now.vx, now.vz);
      if (!player) {
        player = { ...now, on: true, gains: 0, flashed: false, jumped: true, speed, here: true };
        this.players.set(now.peerId, player);
        others.push(player);
        continue;
      }
      // (braking for a light counts: what it does is not what it would do at this speed)
      if (dtS > 0) player.gains += (Math.min(Math.max((speed - player.speed) / dtS, -10), 0) - player.gains) * Math.min(1, dtS * 5);
      player.jumped ||= Math.hypot(now.x - player.x, now.z - player.z) > 120;
      Object.assign(player, now);
      player.speed = speed;
      player.here = true;
    }
    for (const [peerId, player] of this.players) {
      if (player.here) continue;
      this.players.delete(peerId);
      others.splice(others.indexOf(player), 1);
    }
  }

  /** The room is over, or this game is not its host any more */
  reset(): void {
    this.players.clear();
    this.guests.clear();
    this.play.sim.others.length = 0;
  }

  /**
   * The packets that are due, one a guest, to `send`. `nowMs`: this game's clock; `stampMs` and `lightS`: the room's
   * clock and the lights' at the moment the cars are so
   */
  packets(nowMs: number, stampMs: number, lightS: number, level: TrafficLevel, guests: readonly TrafficGuest[], send: (peerId: string, bytes: Uint8Array<ArrayBuffer>) => void): void {
    if (this.guests.size > guests.length) for (const peerId of this.guests.keys()) if (!guests.some((g) => g.peerId === peerId)) this.guests.delete(peerId);
    for (const { peerId, viaTurn } of guests) {
      let guest = this.guests.get(peerId);
      if (!guest) this.guests.set(peerId, (guest = { nextMs: nowMs, lastMs: nowMs, seq: 0, known: new Map(), gone: new Map(), bayFrom: 0, hits: 0, hitsSinceMs: nowMs }));
      if (nowMs < guest.nextMs) continue;
      const every = 1000 / (viaTurn ? TURN_SEND_HZ : SEND_HZ);
      // (a frame late is made up, a stall is not)
      guest.nextMs = Math.max(guest.nextMs + every, nowMs - every);
      // (a car's turn comes with time, not with packets: where they go seldom, to a TURN relay or from a host that gets
      // few frames, a far car is not left so long that its guest stops it and then has to jump it on)
      const turns = Math.min(Math.max(Math.round(((nowMs - guest.lastMs) * SEND_HZ) / 1000), 1), 1 / WEIGHTS[WEIGHTS.length - 1][1]);
      guest.lastMs = nowMs;
      send(peerId, this.packet(guest, this.centre(peerId), nowMs, stampMs, lightS, level, turns));
      // (and after a long wait, what did not fit in one goes in a few more)
      for (let more = Math.min(turns, CATCH_UP_MOST) - 1; more > 0 && this.behind; more--) send(peerId, this.packet(guest, this.centre(peerId), nowMs, stampMs, lightS, level, 0));
    }
  }

  /** Where a guest is: its car, or for one that only watches, the first player's */
  private centre(peerId: string): { x: number; z: number } {
    const { player, eye, others } = this.play.sim;
    return this.players.get(peerId) ?? (player.on ? player : (others[0] ?? eye));
  }

  private packet(guest: Guest, at: { x: number; z: number }, nowMs: number, stampMs: number, lightS: number, level: TrafficLevel, turns: number): Uint8Array<ArrayBuffer> {
    const { sim } = this.play;
    const { known, gone } = guest;
    const reach = Math.min(SEND_M, PLACE_REACH_M - LEAVE_M);
    for (let i = 0; i < sim.used; i++) {
      const car = sim.cars[i];
      if (!car.on) continue;
      const far = Math.hypot(car.x - at.x, car.z - at.z);
      let entry = known.get(car.id);
      if (far > (entry ? reach + LEAVE_M : reach)) {
        if (entry) this.forget(guest, car.id);
        continue;
      }
      // (a new one goes before all others)
      if (!entry) known.set(car.id, (entry = { car, id: car.id, due: 8, told: 0, toldMs: nowMs, knocks: 0, dentTold: 0, dentMs: nowMs }));
      let weight = 0.1;
      for (const [upTo, w] of WEIGHTS) {
        if (far < upTo) {
          weight = w;
          break;
        }
      }
      if (car.mode === STRUCK && (car.vx !== 0 || car.vz !== 0 || car.spin !== 0)) weight = 1;
      else if (car.v === 0 && far > 60) weight *= STANDS;
      entry.due += weight * turns;
      // (and where packets go seldom, one that would be late by the next goes in this)
      if (turns > 1 && entry.due + weight * turns > 1) entry.due = Math.max(entry.due, 1);
    }
    const { due } = this;
    due.length = 0;
    for (const entry of known.values()) {
      if (!entry.car.on || entry.car.id !== entry.id) this.forget(guest, entry.id);
      else if (entry.due >= 1) due.push(entry);
    }
    due.sort((a, b) => b.due - a.due);

    const content = { cars: [] as TrafficCar[], appear: [] as WireAppearance[], gone: [] as number[], bayGone: this.baysFor(guest, at), dented: [] as TrafficCar[] } satisfies TrafficContent;
    for (const [id, times] of gone) {
      if (content.gone.length >= GONE_MOST) break;
      content.gone.push(id);
      if (times > 1) gone.set(id, times - 1);
      else gone.delete(id);
    }
    let bytes = HEAD_BYTES + (content.gone.length + content.bayGone.length) * ID_BYTES;
    for (const entry of known.values()) {
      const { car } = entry;
      if (content.dented.length >= DENTS_MOST) break;
      if (car.knocks === 0) continue;
      if (car.knocks !== entry.knocks) {
        entry.knocks = car.knocks;
        entry.dentTold = 0;
      }
      if (entry.dentTold >= DENT_TIMES && nowMs - entry.dentMs < DENT_EVERY_MS) continue;
      entry.dentTold++;
      entry.dentMs = nowMs;
      content.dented.push(car);
      bytes += DENT_BYTES;
    }
    this.behind = false;
    for (const entry of due) {
      const appear = entry.told < APPEAR_TIMES || nowMs - entry.toldMs > APPEAR_EVERY_MS;
      const size = CAR_BYTES + (appear ? APPEAR_BYTES : 0);
      if (bytes + size > MAX_TRAFFIC_BYTES || content.cars.length >= 255) {
        this.behind = true;
        break;
      }
      bytes += size;
      const { car } = entry;
      content.cars.push(car);
      if (appear) {
        content.appear.push({ id: wireId(car), model: car.model, paint: car.paint, bay: car.bay });
        entry.told++;
        entry.toldMs = nowMs;
      }
      entry.due = 0;
    }
    return encodeTraffic(
      { seq: guest.seq++, timeMs: stampMs, lightS, seed: sim.parked.seededBy, lanes: sim.net.lanes.length, bays: sim.net.bays.count, level, originX: at.x, originZ: at.z },
      content,
      sim.timeS,
    );
  }

  private forget(guest: Guest, id: number): void {
    guest.known.delete(id);
    guest.gone.set(id & 0xffff, GONE_TIMES);
  }

  /** The spaces near a guest whose car has left, a few at a time */
  private baysFor(guest: Guest, at: { x: number; z: number }): number[] {
    const { parked } = this.play.sim;
    const near = this.bays;
    near.length = 0;
    for (const bay of parked.left) if (Math.hypot(parked.x[bay] - at.x, parked.z[bay] - at.z) < SEND_M) near.push(bay);
    if (near.length <= BAYS_MOST) return near.slice();
    const from = guest.bayFrom % near.length;
    guest.bayFrom = from + BAYS_MOST;
    return Array.from({ length: BAYS_MOST }, (_, i) => near[(from + i) % near.length]);
  }

  /** A guest says it hit a car: checked for sense, then struck. Returns the car, or null when it was not taken */
  hit(peerId: string, hit: CityHit, nowMs: number): TrafficCar | null {
    const player = this.players.get(peerId);
    const guest = this.guests.get(peerId);
    if (!player || !guest) return null;
    if (nowMs - guest.hitsSinceMs > 1000) {
      guest.hitsSinceMs = nowMs;
      guest.hits = 0;
    }
    if (++guest.hits > HITS_A_SECOND) return null;
    const { sim } = this.play;
    const { parked } = sim;
    let car: TrafficCar | null = null;
    for (let i = 0; i < sim.used; i++) {
      const c = sim.cars[i];
      if (c.on && (hit.car >= 0 ? wireId(c) === hit.car : c.bay === hit.bay)) {
        car = c;
        break;
      }
    }
    const reach = HIT_REACH_M + player.speed * HIT_REACH_S;
    const [x, z] = car ? [car.x, car.z] : hit.car < 0 && hit.bay < parked.taken.length && parked.taken[hit.bay] ? [parked.x[hit.bay], parked.z[hit.bay]] : [Infinity, Infinity];
    if (Math.hypot(x - player.x, z - player.z) > reach) return null;
    car ??= sim.unpark(hit.bay);
    if (!car) return null;
    const was = car.mode === DRIVES ? car.v : Math.hypot(car.vx, car.vz);
    // Nobody meets a car faster than the two of them go
    const impact = Math.min(hit.impact, player.speed + was + 10);
    const vx = car.mode === DRIVES ? car.dirX * car.v : car.vx;
    const vz = car.mode === DRIVES ? car.dirZ * car.v : car.vz;
    const [dx, dz] = [hit.vx - vx, hit.vz - vz];
    const gains = Math.hypot(dx, dz);
    const share = gains > 0 ? Math.min(1, (impact * 1.8 + 1.5) / gains) : 0;
    const halfLong = car.lengthM / 2;
    const along = Math.min(Math.max(hit.along, -halfLong), halfLong);
    const side = Math.min(Math.max(hit.side, -car.halfWidthM), car.halfWidthM);
    const [hx, hz] = [car.x + car.dirX * along + car.dirZ * side, car.z + car.dirZ * along - car.dirX * side];
    dentCar(car, hx, hz, hit.nx, hit.nz, impact, player.massKg);
    sim.state.crashed(car, null, false, hx, hz, hit.nx, hit.nz, impact);
    sim.strike(car, vx + dx * share, vz + dz * share, Math.min(Math.max(hit.spin, -SPIN_MOST), SPIN_MOST));
    return car;
  }
}
