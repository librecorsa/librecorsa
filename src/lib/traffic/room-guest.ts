import type { CityHit, TrafficPacket, WireCar } from "@/lib/net/traffic-codec";
import { BLINK_HAZARD, DRIVES, STRUCK, type TrafficCar } from "./car";
import { newestDent } from "./dents";
import { setLightsAhead } from "./lights";
import type { Lane } from "./net";
import type { TrafficPlay } from "./play";
import { STEP_S } from "./state";

/**
 * The traffic of a private room, on a guest: no car is simulated here. Each is shown where the host had it a moment ago,
 * between the two words of it on either side of that moment, or carried on a little past the newest. It goes into the
 * guest's own pool, so it is drawn, heard and solid as the player's own traffic is. A car the guest hits moves at once
 * on its screen, by the same rules, and the host's word of it takes over once it includes the hit. No DOM, no three.js.
 */

/** A guest shows the room this much behind the newest word it can expect (ms), at most this far behind the host */
const BEHIND_MS = 130;
const BEHIND_MOST_MS = 450;
/** A car is carried on past its newest word for at least, and at most, so long (s): then it stands */
const CARRY_S = 0.3;
const CARRY_MOST_S = 1.2;
/** A place that turns out to be wrong is made good over about this long (s); one further off than this jumps (m) */
const CORRECT_S = 0.2;
const JUMP_M = 12;
/** Not heard of for so long while the host talks (ms): the car is gone */
const STALE_MS = 8000;
const SAMPLES = 8;
const PUPPETS_MOST = 400;
/** A second hit on a car is not told of within (ms) */
const AGAIN_MS = 300;
/** A parked car the host does not have leave so long after a hit here (ms) is put back */
const UNCONFIRMED_MS = 800;
/** This guest has heard its own hit already: the host's word of it within so long (ms) is no other */
const HEARD_MS = 2500;
/** A car that stands bent when it is first shown was hit before: later than this (s) it is news */
const NEWS_S = 2.5;

type Sample = WireCar & { t: number };

/** A car this guest hit, as it moves here until the host's word includes the hit: its last two steps */
interface Mine {
  /** The room's time, as shown, from which the host's word holds */
  until: number;
  left: number;
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  wasX: number;
  wasZ: number;
  wasDirX: number;
  wasDirZ: number;
}

interface Puppet {
  /** The host's number of it, or -1: it left a parking space here and the host has not said so yet */
  id: number;
  bay: number;
  car: TrafficCar | null;
  model: number;
  paint: number;
  samples: Sample[];
  heardMs: number;
  /** Where the host's words put it at the last frame, and how it moved: a new place that does not follow is eased in */
  fresh: boolean;
  x: number;
  z: number;
  vx: number;
  vz: number;
  angle: number;
  turn: number;
  offX: number;
  offZ: number;
  offAngle: number;
  /** What is bent on it, and when the host said so (its clock, ms) */
  dents: Float32Array | null;
  dentsMs: number;
  mine: Mine | null;
  hitMs: number;
  /** Since when it is shown (the simulation's time, s) */
  sinceS: number;
}

const clamp = (v: number, least: number, most: number) => (v < least ? least : v > most ? most : v);
const wrap = (a: number) => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));

export class GuestTraffic {
  private readonly puppets = new Map<number, Puppet>();
  private newestMs = -Infinity;
  private heardMs = 0;
  private lateMs: number | null = null;
  private playMs = NaN;
  private light: { t: number; s: number } | null = null;

  constructor(private readonly play: TrafficPlay) {}

  /** How far behind the host's clock the cars are shown (ms) */
  get delayMs(): number {
    return Math.min((this.lateMs ?? 0) + BEHIND_MS, BEHIND_MOST_MS);
  }

  /** The room's time that is shown (ms), NaN: nothing yet */
  get shownMs(): number {
    return this.playMs;
  }

  /** A packet of the host's, taken in at `hostNowMs` */
  receive(packet: TrafficPacket, hostNowMs: number): void {
    const { play } = this;
    const { parked, net } = play.sim;
    // (another map's cars mean nothing here)
    if (packet.lanes !== net.lanes.length || packet.bays !== net.bays.count) return;
    if (packet.seed !== parked.seededBy || packet.timeMs < this.newestMs - 5000) {
      this.reset();
      parked.deal(packet.seed);
    } else if (packet.timeMs < this.newestMs - 2000) return;
    play.follow(packet.level);
    const late = clamp(hostNowMs - packet.timeMs, 0, 600);
    this.lateMs = this.lateMs === null ? late : this.lateMs + (late - this.lateMs) * 0.05;
    if (packet.timeMs >= this.newestMs) {
      this.newestMs = packet.timeMs;
      this.light = { t: packet.timeMs, s: packet.lightS };
    }
    this.heardMs = hostNowMs;

    for (const look of packet.appear) {
      let puppet = this.puppets.get(look.id);
      if (look.bay >= 0 && look.bay < net.bays.count) {
        this.leave(look.bay);
        const mine = this.puppets.get(-1 - look.bay);
        if (mine) {
          this.puppets.delete(-1 - look.bay);
          if (puppet) this.drop(mine);
          else this.puppets.set(look.id, (puppet = mine));
          puppet.id = look.id;
        }
      }
      puppet ??= this.add(look.id, hostNowMs);
      if (!puppet) continue;
      puppet.model = Math.min(look.model, play.sim.models.length - 1);
      puppet.paint = look.paint;
      puppet.bay = look.bay;
    }
    for (const told of packet.cars) {
      const puppet = this.puppets.get(told.id) ?? this.add(told.id, hostNowMs);
      if (!puppet) continue;
      puppet.heardMs = hostNowMs;
      const { samples } = puppet;
      let at = samples.length;
      // (the channel does not keep order: a late one goes between, an old one is of no use)
      while (at > 0 && samples[at - 1].t > packet.timeMs) at--;
      if (at > 0 && samples[at - 1].t === packet.timeMs) continue;
      samples.splice(at, 0, { ...told, t: packet.timeMs });
      if (samples.length > SAMPLES) samples.shift();
    }
    for (const id of packet.gone) {
      const puppet = this.puppets.get(id);
      if (puppet) this.remove(id, puppet);
    }
    for (const bay of packet.bayGone) if (bay < net.bays.count) this.leave(bay);
    for (const { id, dents } of packet.dents) {
      const puppet = this.puppets.get(id);
      if (!puppet || packet.timeMs < puppet.dentsMs) continue;
      puppet.dents = dents;
      puppet.dentsMs = packet.timeMs;
    }
  }

  /** Once a frame: puts every car where it is shown now */
  frame(hostNowMs: number, dtS: number): void {
    const { sim } = this.play;
    const target = hostNowMs - this.delayMs;
    // (the shown time runs with the frames, and is nudged to where it belongs: it never steps back)
    if (!(Math.abs(target - this.playMs) < 1000)) this.playMs = target;
    else this.playMs += dtS * 1000 + clamp(target - this.playMs - dtS * 1000, -dtS * 100, dtS * 100);
    sim.state.timeS += dtS;
    this.play.alpha = 1;
    if (this.light) setLightsAhead(this.light.s + (this.playMs - this.light.t) / 1000 - Date.now() / 1000);
    for (const [key, puppet] of this.puppets) {
      if (puppet.id >= 0 && puppet.heardMs < this.heardMs - STALE_MS) {
        this.remove(key, puppet);
        continue;
      }
      if (!puppet.car) {
        if (puppet.model < 0 || puppet.samples.length === 0 || puppet.samples[0].t > this.playMs + 300) continue;
        puppet.car = sim.puppet(puppet.model, puppet.paint);
        if (!puppet.car) continue;
        puppet.car.bay = puppet.bay;
        puppet.fresh = true;
        puppet.sinceS = sim.timeS;
      }
      const { mine } = puppet;
      if (mine) {
        if (this.playMs < mine.until || puppet.samples.length === 0) {
          // The host never had it leave its space: back it goes
          if (puppet.id < 0 && this.playMs > mine.until + UNCONFIRMED_MS) {
            this.remove(key, puppet);
            sim.parked.back(puppet.bay);
          } else this.predict(puppet, mine, dtS);
          continue;
        }
        const car = puppet.car;
        puppet.mine = null;
        puppet.x = car.x;
        puppet.z = car.z;
        puppet.vx = car.vx;
        puppet.vz = car.vz;
        puppet.angle = Math.atan2(car.dirZ, car.dirX);
        puppet.turn = -car.spin;
        puppet.offX = puppet.offZ = puppet.offAngle = 0;
        puppet.fresh = false;
      }
      this.show(puppet, puppet.car, dtS);
    }
  }

  private show(puppet: Puppet, car: TrafficCar, dtS: number): void {
    const { samples } = puppet;
    if (samples.length === 0) return;
    const t = this.playMs;
    let i = samples.length - 1;
    while (i > 0 && samples[i].t > t) i--;
    const a = samples[i];
    const b = a.t <= t ? samples[i + 1] : undefined;
    let { x, y, z, speed: v, struck, vx, vz } = a;
    let angle = Math.atan2(a.dirZ, a.dirX);
    let [turn, rise, gains] = [0, 0, 0];
    if (b) {
      const span = (b.t - a.t) / 1000;
      const f = (t - a.t) / 1000 / span;
      const turned = wrap(Math.atan2(b.dirZ, b.dirX) - angle);
      x += (b.x - a.x) * f;
      y += (b.y - a.y) * f;
      z += (b.z - a.z) * f;
      angle += turned * f;
      v += (b.speed - a.speed) * f;
      turn = turned / span;
      rise = (b.y - a.y) / span;
      gains = (b.speed - a.speed) / span;
      if (f > 0.5) struck = b.struck;
      vx += (b.vx - a.vx) * f;
      vz += (b.vz - a.vz) * f;
      const run = Math.hypot(b.x - a.x, b.z - a.z);
      if (run > 0.5) car.climb = (b.y - a.y) / run;
    } else if (t > a.t) {
      // Past the newest word: on as it went, for a while, then it stands
      const before = samples[i - 1];
      const gap = before ? (a.t - before.t) / 1000 : 0.1;
      const age = (t - a.t) / 1000;
      const carried = Math.min(age, clamp(gap * 1.6, CARRY_S, CARRY_MOST_S));
      if (before && !struck && v > 1) turn = clamp(wrap(angle - Math.atan2(before.dirZ, before.dirX)) / gap, -1.2, 1.2);
      if (struck) {
        x += vx * carried;
        z += vz * carried;
      } else {
        x += Math.cos(angle + (turn * carried) / 2) * v * carried;
        z += Math.sin(angle + (turn * carried) / 2) * v * carried;
        angle += turn * carried;
      }
      if (age > carried) v = turn = vx = vz = 0;
    }
    if (!struck) {
      vx = Math.cos(angle) * v;
      vz = Math.sin(angle) * v;
    }

    if (puppet.fresh) {
      puppet.fresh = false;
      puppet.offX = puppet.offZ = puppet.offAngle = 0;
    } else {
      const ex = puppet.x + puppet.vx * dtS - x;
      const ez = puppet.z + puppet.vz * dtS - z;
      if (Math.hypot(ex, ez) > 0.2 + 1.5 * Math.hypot(puppet.vx, puppet.vz) * dtS) {
        puppet.offX += ex;
        puppet.offZ += ez;
      }
      const turned = wrap(puppet.angle + puppet.turn * dtS - angle);
      if (Math.abs(turned) > 0.06 + 1.5 * Math.abs(puppet.turn) * dtS) puppet.offAngle = wrap(puppet.offAngle + turned);
      const keep = Math.exp(-dtS / CORRECT_S);
      puppet.offX *= keep;
      puppet.offZ *= keep;
      puppet.offAngle *= keep;
      if (Math.hypot(puppet.offX, puppet.offZ) > JUMP_M) puppet.offX = puppet.offZ = puppet.offAngle = 0;
    }
    puppet.x = x;
    puppet.z = z;
    puppet.vx = vx;
    puppet.vz = vz;
    puppet.angle = angle;
    puppet.turn = turn;

    const shown = angle + puppet.offAngle;
    car.x = x + puppet.offX;
    car.y = y;
    car.z = z + puppet.offZ;
    car.dirX = Math.cos(shown);
    car.dirZ = Math.sin(shown);
    // (a step ago, so that whoever asks how it moves gets the same answer as from a simulated one)
    car.lastX = car.x - vx * STEP_S;
    car.lastY = car.y - rise * STEP_S;
    car.lastZ = car.z - vz * STEP_S;
    car.lastDirX = Math.cos(shown - turn * STEP_S);
    car.lastDirZ = Math.sin(shown - turn * STEP_S);
    car.mode = struck ? STRUCK : DRIVES;
    car.v = v;
    car.a = gains;
    car.vx = struck ? vx : 0;
    car.vz = struck ? vz : 0;
    car.spin = struck ? a.spin : 0;
    car.blink = a.blink;
    car.braking = a.braking;
    car.parked = a.parked;
    car.steer += (a.steer - car.steer) * Math.min(1, dtS * 8);
    car.rolled += v * dtS;
    car.lastRolled = car.rolled;
    if (a.horn) car.hornUntil = this.play.sim.timeS + 0.15;
    // (not before the hit itself is shown)
    if (puppet.dents && t >= puppet.dentsMs && !same(car.dents, puppet.dents)) {
      const news = t > puppet.hitMs + HEARD_MS && (Math.hypot(vx, vz) > 0.3 || this.play.sim.timeS > puppet.sinceS + NEWS_S) ? newestDent(car.dents, puppet.dents) : null;
      car.dents.set(puppet.dents);
      car.knocks = (car.knocks + 1) & 0xffff;
      if (news) {
        const { dirX, dirZ } = car;
        this.play.sim.state.crashed(car, null, false, car.x + dirZ * news.x + dirX * news.z, car.z - dirX * news.x + dirZ * news.z, dirZ * news.px + dirX * news.pz, dirZ * news.pz - dirX * news.px, news.ms);
      }
    }
  }

  private predict(puppet: Puppet, mine: Mine, dtS: number): void {
    const car = puppet.car!;
    mine.left = Math.min(mine.left + dtS, 0.24);
    while (mine.left >= STEP_S) {
      mine.left -= STEP_S;
      mine.wasX = car.x = mine.x;
      mine.wasZ = car.z = mine.z;
      mine.wasDirX = car.dirX = mine.dirX;
      mine.wasDirZ = car.dirZ = mine.dirZ;
      this.play.sim.coast(car);
      mine.x = car.x;
      mine.z = car.z;
      mine.dirX = car.dirX;
      mine.dirZ = car.dirZ;
    }
    const f = mine.left / STEP_S;
    car.x = mine.wasX + (mine.x - mine.wasX) * f;
    car.z = mine.wasZ + (mine.z - mine.wasZ) * f;
    const dirX = mine.wasDirX + (mine.dirX - mine.wasDirX) * f;
    const dirZ = mine.wasDirZ + (mine.dirZ - mine.wasDirZ) * f;
    const long = Math.hypot(dirX, dirZ);
    car.dirX = dirX / long;
    car.dirZ = dirZ / long;
    car.lastX = car.x - car.vx * STEP_S;
    car.lastZ = car.z - car.vz * STEP_S;
    car.lastY = car.y;
    const angle = Math.atan2(car.dirZ, car.dirX) + car.spin * STEP_S;
    car.lastDirX = Math.cos(angle);
    car.lastDirZ = Math.sin(angle);
    car.rolled = car.lastRolled;
  }

  /**
   * The guest's physics says that its car hit the body `key` this fast (m/s): the car moves here at once, and what is
   * returned is for the host, or null: nothing to tell
   */
  hit(key: string, impactMs: number, hostNowMs: number): CityHit | null {
    const { sim } = this.play;
    const n = Number(key.slice(1));
    let puppet: Puppet | undefined;
    let [wasX, wasZ, bay] = [0, 0, -1];
    if (key[0] === "p") {
      if (!sim.parked.taken[n]) return null;
      bay = n;
    } else {
      for (const p of this.puppets.values()) if (p.car?.id === n) puppet = p;
      if (!puppet?.car) return null;
      const { car } = puppet;
      wasX = car.mode === DRIVES ? car.dirX * car.v : car.vx;
      wasZ = car.mode === DRIVES ? car.dirZ * car.v : car.vz;
    }
    const touch = this.play.hit(key, impactMs);
    if (!touch) return null;
    const { car } = touch;
    if (!puppet) {
      puppet = this.add(-1 - bay, hostNowMs);
      if (!puppet) return null;
      Object.assign(puppet, { id: -1, bay, car, model: car.model, paint: car.paint, fresh: false });
    }
    // The host's word includes the hit once the time shown has passed the moment it heard of it
    const until = hostNowMs + (this.lateMs ?? 0) + 80;
    if (puppet.mine) puppet.mine.until = until;
    else puppet.mine = { until, left: 0, x: car.x, z: car.z, dirX: car.dirX, dirZ: car.dirZ, wasX: car.x, wasZ: car.z, wasDirX: car.dirX, wasDirZ: car.dirZ };
    const [dx, dz] = [car.vx - wasX, car.vz - wasZ];
    const gains = Math.hypot(dx, dz);
    if (gains < 0.05 || hostNowMs - puppet.hitMs < AGAIN_MS) return null;
    puppet.hitMs = hostNowMs;
    const [rx, rz] = [touch.x - car.x, touch.z - car.z];
    return {
      car: puppet.id,
      bay: puppet.id < 0 ? puppet.bay : -1,
      along: clamp(rx * car.dirX + rz * car.dirZ, -car.lengthM / 2, car.lengthM / 2),
      side: clamp(rx * car.dirZ - rz * car.dirX, -car.halfWidthM, car.halfWidthM),
      nx: dx / gains,
      nz: dz / gains,
      impact: clamp(impactMs, 0, 90),
      vx: clamp(car.vx, -100, 100),
      vz: clamp(car.vz, -100, 100),
      spin: clamp(car.spin, -12, 12),
    };
  }

  /**
   * There is no host to show any more, or this game is to run the room: the cars drive on from where they are, as if
   * they had always been its own. `eyeX`, `eyeZ`: where it looks from
   */
  takeOver(eyeX: number, eyeZ: number): void {
    const { sim } = this.play;
    const { lanes } = sim.net;
    for (const puppet of this.puppets.values()) {
      const { car } = puppet;
      if (!car) continue;
      car.lastX = car.x;
      car.lastZ = car.z;
      car.lastDirX = car.dirX;
      car.lastDirZ = car.dirZ;
      if (car.mode === STRUCK || puppet.mine) {
        car.mode = STRUCK;
        car.blink = BLINK_HAZARD;
        car.lane = -1;
        continue;
      }
      const told = puppet.samples.at(-1);
      // (by its front axle, as the simulation places it)
      const ahead = car.lengthM / 2 - car.frontM;
      const place = told && told.lane >= 0 && told.lane < lanes.length ? nearest(lanes, told.lane, car.x + car.dirX * ahead, car.z + car.dirZ * ahead) : null;
      if (place && place.far < 5) sim.takeOver(car, place.lane, place.s + car.frontM, place.lat);
      // (nowhere to be found: it stands, and goes when nobody sees it)
      else sim.strike(car, 0, 0, 0);
    }
    this.puppets.clear();
    sim.keepFor(eyeX, eyeZ);
    this.forget();
  }

  /** The cars of the host's go (parked ones stay) */
  reset(): void {
    for (const puppet of this.puppets.values()) this.drop(puppet);
    this.puppets.clear();
    this.forget();
  }

  private forget(): void {
    this.newestMs = -Infinity;
    this.lateMs = this.light = null;
    this.playMs = NaN;
  }

  private add(key: number, nowMs: number): Puppet | undefined {
    if (this.puppets.size >= PUPPETS_MOST) return undefined;
    const puppet: Puppet = {
      id: key,
      bay: -1,
      car: null,
      model: -1,
      paint: 0,
      samples: [],
      heardMs: nowMs,
      fresh: true,
      x: 0,
      z: 0,
      vx: 0,
      vz: 0,
      angle: 0,
      turn: 0,
      offX: 0,
      offZ: 0,
      offAngle: 0,
      dents: null,
      dentsMs: -Infinity,
      mine: null,
      hitMs: -Infinity,
      sinceS: 0,
    };
    this.puppets.set(key, puppet);
    return puppet;
  }

  private drop(puppet: Puppet): void {
    if (puppet.car?.on) this.play.sim.state.drop(puppet.car);
    puppet.car = null;
  }

  private remove(key: number, puppet: Puppet): void {
    this.drop(puppet);
    this.puppets.delete(key);
  }

  private leave(bay: number): void {
    const { parked } = this.play.sim;
    if (!parked.left.has(bay)) parked.leave(bay);
  }
}

const same = (a: Float32Array, b: Float32Array) => a.every((v, i) => v === b[i]);

/** How far before a lane's start a car of it may still have its front axle (m) */
const BEHIND_START_M = 4;

/** Where on a lane, or on one that goes on from it, a place is nearest */
function nearest(lanes: readonly Lane[], from: number, x: number, z: number): { lane: number; s: number; lat: number; far: number } | null {
  let best: { lane: number; s: number; lat: number; far: number } | null = null;
  for (const id of [from, ...lanes[from].next]) {
    const { points, at } = lanes[id];
    for (let k = 1; k < at.length; k++) {
      const [ax, az] = [points[k * 3 - 3], points[k * 3 - 1]];
      const [dx, dz] = [points[k * 3] - ax, points[k * 3 + 2] - az];
      const long2 = dx * dx + dz * dz;
      if (long2 === 0) continue;
      // (a car just onto its lane has its front axle still behind the lane's start, on the line carried back)
      const t = clamp(((x - ax) * dx + (z - az) * dz) / long2, k === 1 && id === from ? -BEHIND_START_M / Math.sqrt(long2) : 0, 1);
      const [ox, oz] = [x - ax - dx * t, z - az - dz * t];
      const far = Math.hypot(ox, oz);
      if (best && far >= best.far) continue;
      best = { lane: id, s: at[k - 1] + t * (at[k] - at[k - 1]), lat: (-ox * dz + oz * dx) / Math.sqrt(long2), far };
    }
  }
  return best;
}
