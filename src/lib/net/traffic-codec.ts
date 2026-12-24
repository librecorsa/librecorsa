import { BLINK_HAZARD, BLINK_LEFT, BLINK_OFF, BLINK_RIGHT, STRUCK, type TrafficCar } from "@/lib/traffic/car";
import { DENT_FLOATS, DENTS } from "@/lib/traffic/dents";
import { TRAFFIC_LEVELS, type TrafficLevel } from "@/lib/traffic/level";

/**
 * A private room's free-roam traffic on the wire: what the host tells each guest about the cars near it (binary, on the
 * WebRTC state channel, so it never touches the room server), and what a guest tells the host when it hits one (a
 * control message). A car takes 14 bytes. A game from before this reads the first byte, finds it is not a car state and
 * drops the packet. No DOM, no three.js.
 */

/** The first byte: no car state (PROTOCOL_VERSION) and no bundle (0xfb) starts so */
export const TRAFFIC_MAGIC = 0xfc;
const VERSION = 1;
/** A packet is never larger, so that it goes in one piece */
export const MAX_TRAFFIC_BYTES = 1200;

export const HEAD_BYTES = 38;
export const CAR_BYTES = 14;
export const APPEAR_BYTES = 7;
export const ID_BYTES = 2;
export const DENT_BYTES = ID_BYTES + DENTS * 4;

/** A place is told to this (m), this far from the packet's origin at most */
export const PLACE_STEP_M = 0.02;
export const PLACE_REACH_M = 32_767 * PLACE_STEP_M;
export const SPEED_STEP_MS = 0.25;
const STEER_STEP_RAD = 0.08;
const SPIN_STEP_RADS = 0.05;
/** A dent's place on the car and its push (m) */
const DENT_PLACE_M = 0.05;
const DENT_PUSH_M = 0.01;
const NO_LANE = 0xffff;
const TURN = Math.PI * 2;

export const isTrafficPacket = (data: ArrayBuffer | Uint8Array): boolean => {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  return bytes.byteLength >= HEAD_BYTES && bytes[0] === TRAFFIC_MAGIC;
};

/** What a packet says besides its cars */
export interface TrafficHead {
  seq: number;
  /** The host's room clock (ms) at which the cars are so */
  timeMs: number;
  /** The clock the host's traffic lights go by at that moment (s) */
  lightS: number;
  /** The host's seed: the same cars stand at the kerb for it */
  seed: number;
  /** How many lanes and parking spaces the host's map has: another map's cars mean nothing */
  lanes: number;
  bays: number;
  level: TrafficLevel;
  originX: number;
  originZ: number;
}

export interface WireCar {
  id: number;
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  speed: number;
  blink: number;
  braking: boolean;
  struck: boolean;
  parked: boolean;
  horn: boolean;
  steer: number;
  /** While it drives: its lane, or -1 */
  lane: number;
  /** While it is struck: how it moves (m/s), and turns (rad/s, + to the left) */
  vx: number;
  vz: number;
  spin: number;
}

/** What a car looks like: told when it comes near, and now and then after */
export interface WireAppearance {
  id: number;
  model: number;
  paint: number;
  /** The parking space it stood in until something hit it, or -1 */
  bay: number;
}

export interface WireDents {
  id: number;
  /** As TrafficCar.dents */
  dents: Float32Array;
}

export interface TrafficPacket extends TrafficHead {
  cars: WireCar[];
  appear: WireAppearance[];
  /** Cars that are not there any more */
  gone: number[];
  /** Parking spaces whose car has left */
  bayGone: number[];
  dents: WireDents[];
}

/** A car's number on the wire */
export const wireId = (car: TrafficCar) => car.id & 0xffff;

export interface TrafficContent {
  cars: readonly TrafficCar[];
  appear: readonly WireAppearance[];
  gone: readonly number[];
  bayGone: readonly number[];
  dented: readonly TrafficCar[];
}

export const sizeOf = (c: TrafficContent) => HEAD_BYTES + c.cars.length * CAR_BYTES + c.appear.length * APPEAR_BYTES + (c.gone.length + c.bayGone.length) * ID_BYTES + c.dented.length * DENT_BYTES;

const clamp = (v: number, most: number) => (v > most ? most : v < -most ? -most : v);
const i16 = (m: number) => clamp(Math.round(m / PLACE_STEP_M), 32_767);
const u8 = (v: number) => Math.min(Math.max(Math.round(v), 0), 255);
const i8 = (v: number) => clamp(Math.round(v) || 0, 127);
const turns = (x: number, z: number, steps: number) => Math.round(((Math.atan2(z, x) + TURN) % TURN) * (steps / TURN)) % steps;
const BLINKS = [BLINK_OFF, BLINK_LEFT, BLINK_RIGHT, BLINK_HAZARD];

/** `nowS`: the host's traffic's own time, for the horns. At most 255 of each kind of thing */
export function encodeTraffic(head: TrafficHead, content: TrafficContent, nowS: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(sizeOf(content));
  const view = new DataView(out.buffer);
  out[0] = TRAFFIC_MAGIC;
  out[1] = VERSION;
  view.setUint16(2, head.seq & 0xffff);
  view.setUint32(4, head.timeMs >>> 0);
  view.setUint32(8, head.seed >>> 0);
  view.setUint16(12, head.lanes);
  view.setUint16(14, head.bays);
  out[16] = TRAFFIC_LEVELS.indexOf(head.level);
  view.setFloat64(17, head.lightS);
  const originX = Math.round(head.originX * 100);
  const originZ = Math.round(head.originZ * 100);
  view.setInt32(25, originX);
  view.setInt32(29, originZ);
  out[33] = content.cars.length;
  out[34] = content.appear.length;
  out[35] = content.gone.length;
  out[36] = content.bayGone.length;
  out[37] = content.dented.length;
  let at = HEAD_BYTES;
  for (const car of content.cars) {
    const struck = car.mode === STRUCK;
    view.setUint16(at, wireId(car));
    view.setInt16(at + 2, i16(car.x - originX / 100));
    view.setInt16(at + 4, i16(car.z - originZ / 100));
    view.setInt16(at + 6, i16(car.y));
    view.setUint16(at + 8, (turns(car.dirX, car.dirZ, 16_384) << 2) | Math.max(BLINKS.indexOf(car.blink), 0));
    out[at + 10] = u8((struck ? Math.hypot(car.vx, car.vz) : car.v) / SPEED_STEP_MS);
    const steer = clamp(Math.round(car.steer / STEER_STEP_RAD) || 0, 7);
    out[at + 11] = (car.braking ? 1 : 0) | (struck ? 2 : 0) | (car.parked ? 4 : 0) | (car.hornUntil > nowS ? 8 : 0) | ((steer & 15) << 4);
    if (struck) {
      out[at + 12] = turns(car.vx, car.vz, 256);
      view.setInt8(at + 13, i8(car.spin / SPIN_STEP_RADS));
    } else view.setUint16(at + 12, car.lane < 0 ? NO_LANE : car.lane);
    at += CAR_BYTES;
  }
  for (const a of content.appear) {
    view.setUint16(at, a.id);
    out[at + 2] = a.model;
    view.setUint16(at + 3, Math.round(Math.min(Math.max(a.paint, 0), 1) * 65_535));
    view.setUint16(at + 5, a.bay < 0 ? NO_LANE : a.bay);
    at += APPEAR_BYTES;
  }
  for (const list of [content.gone, content.bayGone]) {
    for (const id of list) {
      view.setUint16(at, id);
      at += ID_BYTES;
    }
  }
  for (const car of content.dented) {
    view.setUint16(at, wireId(car));
    for (let i = 0; i < DENTS; i++) {
      const from = i * DENT_FLOATS;
      for (let k = 0; k < 4; k++) view.setInt8(at + ID_BYTES + i * 4 + k, i8(car.dents[from + k] / (k < 2 ? DENT_PLACE_M : DENT_PUSH_M)));
    }
    at += DENT_BYTES;
  }
  return out;
}

/** The packet, or null when it is not one this game can read. Every number in it is finite and in range */
export function decodeTraffic(bytes: Uint8Array): TrafficPacket | null {
  if (bytes.byteLength > MAX_TRAFFIC_BYTES || !isTrafficPacket(bytes) || bytes[1] !== VERSION) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const [nCars, nAppear, nGone, nBays, nDents] = [bytes[33], bytes[34], bytes[35], bytes[36], bytes[37]];
  if (bytes.byteLength !== HEAD_BYTES + nCars * CAR_BYTES + nAppear * APPEAR_BYTES + (nGone + nBays) * ID_BYTES + nDents * DENT_BYTES) return null;
  const level = TRAFFIC_LEVELS[bytes[16]];
  const lightS = view.getFloat64(17);
  if (!level || !(lightS >= 0 && lightS < 1e11)) return null;
  const originX = view.getInt32(25) / 100;
  const originZ = view.getInt32(29) / 100;
  const packet: TrafficPacket = {
    seq: view.getUint16(2),
    timeMs: view.getUint32(4),
    seed: view.getUint32(8),
    lanes: view.getUint16(12),
    bays: view.getUint16(14),
    level,
    lightS,
    originX,
    originZ,
    cars: [],
    appear: [],
    gone: [],
    bayGone: [],
    dents: [],
  };
  let at = HEAD_BYTES;
  for (let n = 0; n < nCars; n++) {
    const heading = view.getUint16(at + 8);
    const angle = ((heading >> 2) * TURN) / 16_384;
    const flags = bytes[at + 11];
    const struck = (flags & 2) !== 0;
    const speed = bytes[at + 10] * SPEED_STEP_MS;
    const going = struck ? (bytes[at + 12] * TURN) / 256 : 0;
    const lane = struck ? NO_LANE : view.getUint16(at + 12);
    packet.cars.push({
      id: view.getUint16(at),
      x: originX + view.getInt16(at + 2) * PLACE_STEP_M,
      z: originZ + view.getInt16(at + 4) * PLACE_STEP_M,
      y: view.getInt16(at + 6) * PLACE_STEP_M,
      dirX: Math.cos(angle),
      dirZ: Math.sin(angle),
      speed,
      blink: BLINKS[heading & 3],
      braking: (flags & 1) !== 0,
      struck,
      parked: (flags & 4) !== 0,
      horn: (flags & 8) !== 0,
      steer: ((flags << 24) >> 28) * STEER_STEP_RAD,
      lane: lane === NO_LANE ? -1 : lane,
      vx: struck ? Math.cos(going) * speed : 0,
      vz: struck ? Math.sin(going) * speed : 0,
      spin: struck ? view.getInt8(at + 13) * SPIN_STEP_RADS : 0,
    });
    at += CAR_BYTES;
  }
  for (let n = 0; n < nAppear; n++) {
    const bay = view.getUint16(at + 5);
    packet.appear.push({ id: view.getUint16(at), model: bytes[at + 2], paint: view.getUint16(at + 3) / 65_535, bay: bay === NO_LANE ? -1 : bay });
    at += APPEAR_BYTES;
  }
  for (const [list, count] of [
    [packet.gone, nGone],
    [packet.bayGone, nBays],
  ] as const) {
    for (let n = 0; n < count; n++) {
      list.push(view.getUint16(at));
      at += ID_BYTES;
    }
  }
  for (let n = 0; n < nDents; n++) {
    const dents = new Float32Array(DENTS * DENT_FLOATS);
    for (let i = 0; i < DENTS; i++) {
      for (let k = 0; k < 4; k++) dents[i * DENT_FLOATS + k] = view.getInt8(at + ID_BYTES + i * 4 + k) * (k < 2 ? DENT_PLACE_M : DENT_PUSH_M);
    }
    packet.dents.push({ id: view.getUint16(at), dents });
    at += DENT_BYTES;
  }
  return packet;
}

// ---- A guest's hit

/** A guest's car met one of the host's: which, where on it, which way, how hard, and how the guest has it move since */
export interface CityHit {
  /** The car's number on the wire, or -1: one that stood at the kerb */
  car: number;
  /** The parking space it stood in, or -1 */
  bay: number;
  /** Where on the car: ahead of its middle and to its left (m) */
  along: number;
  side: number;
  /** The way it was pushed (unit, the world's) */
  nx: number;
  nz: number;
  /** How fast they met (m/s) */
  impact: number;
  vx: number;
  vz: number;
  spin: number;
}

/** A guest's hit as it may be taken, or null. Only finite numbers within what a hit can be get through */
export function sanitizeCityHit(v: unknown): CityHit | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const num = (key: string, least: number, most: number) => {
    const n = o[key];
    return typeof n === "number" && n >= least && n <= most ? n : null;
  };
  const car = num("car", -1, 0xffff);
  const bay = num("bay", -1, 0xfffe);
  const along = num("along", -8, 8);
  const side = num("side", -2, 2);
  const nx = num("nx", -1.001, 1.001);
  const nz = num("nz", -1.001, 1.001);
  const impact = num("impact", 0, 90);
  const vx = num("vx", -100, 100);
  const vz = num("vz", -100, 100);
  const spin = num("spin", -12, 12);
  if (car === null || bay === null || along === null || side === null || nx === null || nz === null || impact === null || vx === null || vz === null || spin === null) return null;
  const long = Math.hypot(nx, nz);
  if (!Number.isInteger(car) || !Number.isInteger(bay) || (car < 0 && bay < 0) || !(long > 0.9 && long < 1.1)) return null;
  return { car, bay, along, side, nx: nx / long, nz: nz / long, impact, vx, vz, spin };
}
