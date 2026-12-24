/**
 * The people on a free-roam city's pavements: who walks, waits and stands about round the player, coming and going out
 * of sight, and getting out of a car's way. Nobody is ever hit: whoever cannot get clear in time is simply not there.
 * They touch no physics and make nothing of it. Fixed steps and seeded dice; no DOM, no three.js.
 */
import { type Walk, walkAt, walkPlace, type WalkPlace, type Walks } from "./walks";

export const PEOPLE_STEP_S = 1 / 30;
/** The longest time one frame can bring (s): after a stall they don't catch up */
const MOST_S = 0.2;

export const WALKS = 0;
/** At a kerb, looking across */
export const WAITS = 1;
/** About, against the houses */
export const STANDS = 2;
/** Getting out of a car's way */
export const DODGES = 3;

/** People round the player up to here (m); they are drawn a little less far (people-draw.ts) */
export const AROUND_M = 165;
/** One may come this near only where a building hides them (m), and from here on anywhere */
const UNSEEN_M = 115;
const HIDDEN_NEAR_M = 28;
const GONE_M = AROUND_M + 20;
/** The eye jumped this far between two steps: it was put elsewhere, and the people there are all at once (m) */
const CUT_M = 30;
const SPOT_M = 4;
/** Of those who come, this share is waiting at a crossing, and this share standing about */
const WAIT_SHARE = 0.2;
const STAND_SHARE = 0.1;
/** Those who wait at a crossing stand along this much of the kerb (m), and this far from each other */
const WAIT_SPREAD_M = 2.8;
const WAIT_APART_M = 0.7;
const CELL_M = 40;
const POOL = 200;

/** A walk and a run (m/s) */
const PACE = { least: 1.05, most: 1.6 };
const RUN_MS = 4.6;
/** Before anyone moves out of a car's way (s) */
const REACT_S = 0.18;
/** How far ahead a car's path is looked along (s), and in steps of */
const AHEAD_S = 2.6;
const AHEAD_STEP_S = 0.13;
/** A place to step to must stay clear this much longer: nobody flees along the way the car is going (s) */
const GOAL_AHEAD_S = 5;
/** This much room between a person and a car's side or nose as it goes by (m) */
const ROOM_M = 0.75;
/** Nobody is ever drawn nearer a car than this (m) */
export const GUARD_M = 0.3;

/** A car people keep clear of */
export interface Threat {
  x: number;
  y: number;
  z: number;
  /** The way its nose looks (unit, on the ground plane) */
  dirX: number;
  dirZ: number;
  vx: number;
  vz: number;
  /** Its heading's rate (rad/s, + from +x towards +z) */
  turnRate: number;
  halfLengthM: number;
  halfWidthM: number;
}

export interface Walker {
  on: boolean;
  id: number;
  /** Which figure, and 0..1 each for how they are dressed and how tall */
  figure: number;
  top: number;
  bottom: number;
  skin: number;
  tall: number;
  walk: number;
  s: number;
  hint: number;
  /** +1: from the walkway's start to its end */
  dir: 1 | -1;
  /** To the right of the way they go (m), and where in the corridor they like to be (0 left .. 1 right) */
  off: number;
  keep: number;
  /** Two who walk together choose alike */
  group: number;
  state: number;
  /** Left of this state (s) */
  t: number;
  pace: number;
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  /** As a step before, to draw between */
  lastX: number;
  lastY: number;
  lastZ: number;
  lastDirX: number;
  lastDirZ: number;
  /** Metres walked, for the feet */
  gone: number;
  lastGone: number;
  /** 0 standing .. 1 walking or running, and 0 walking .. 1 running */
  move: number;
  lastMove: number;
  run: number;
  /** Stands with a phone */
  phone: boolean;
  /** Where to look while standing */
  lookX: number;
  lookZ: number;
  /** A dodge's goal */
  toS: number;
  toOff: number;
}

const blank = (): Walker => ({
  on: false, id: 0, figure: 0, top: 0, bottom: 0, skin: 0, tall: 0, walk: 0, s: 0, hint: 1, dir: 1, off: 0, keep: 0.7, group: 0, state: WALKS, t: 0, pace: 1.3,
  x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, lastX: 0, lastY: 0, lastZ: 0, lastDirX: 0, lastDirZ: 1, gone: 0, lastGone: 0, move: 0, lastMove: 0, run: 0, phone: false, lookX: 0, lookZ: 1, toS: 0, toOff: 0,
});

/** 0..1, the same for the same three numbers */
function hash(a: number, b: number, c: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x165667b1, 0xc2b2ae35) ^ Math.imul(c + 0x27d4eb2f, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

export class PeopleSim {
  readonly walkers: Walker[] = Array.from({ length: POOL }, blank);
  /** How far the drawn moment is between the last step and the newest (0..1) */
  alpha = 1;
  /** People on a kilometre of walkway, and the most of them */
  perKm = 0;
  most = 120;
  eyeX = 0;
  eyeZ = 0;
  /** How many there are to be, and how many there are */
  wanted = 0;
  count = 0;
  /** Cars to keep clear of, the first `threatCount` of them */
  readonly threats: Threat[] = [];
  threatCount = 0;

  private seed: number;
  private nextId = 1;
  private left = 0;
  private tendIn = 0;
  private lastEyeX = Infinity;
  private lastEyeZ = Infinity;
  private readonly spotWalk: Int32Array;
  private readonly spotS: Float32Array;
  private readonly spotX: Float32Array;
  private readonly spotZ: Float32Array;
  private readonly cells = new Map<number, number[]>();
  private readonly near: number[] = [];
  /** The crossings' waits by the cell they are in, and those near the eye */
  private readonly waitCells = new Map<number, number[]>();
  private readonly nearWaits: number[] = [];
  private readonly place: WalkPlace = walkPlace();
  private readonly other: WalkPlace = walkPlace();
  /** Who is where, a few metres a square: for keeping off each other */
  private readonly crowd = new Map<number, number[]>();
  private readonly path = new Float32Array(Math.ceil(GOAL_AHEAD_S / AHEAD_STEP_S + 1) * 4);

  constructor(
    readonly walks: Walks,
    private readonly figures: number,
    seed: number,
  ) {
    this.seed = seed >>> 0;
    const [walk, s, x, z]: number[][] = [[], [], [], []];
    for (const w of walks.walks) {
      const n = Math.max(1, Math.round(w.lengthM / SPOT_M));
      for (let i = 0; i < n; i++) {
        const at = ((i + 0.5) * w.lengthM) / n;
        walkAt(w, at, 1, this.place);
        const key = this.cellOf(this.place.x, this.place.z);
        let cell = this.cells.get(key);
        if (!cell) this.cells.set(key, (cell = []));
        cell.push(walk.length);
        walk.push(w.id);
        s.push(at);
        x.push(this.place.x);
        z.push(this.place.z);
      }
    }
    walks.waits.forEach((wait, i) => {
      walkAt(walks.walks[wait.walk], wait.s, 1, this.place);
      const key = this.cellOf(this.place.x, this.place.z);
      let cell = this.waitCells.get(key);
      if (!cell) this.waitCells.set(key, (cell = []));
      cell.push(i);
    });
    this.spotWalk = Int32Array.from(walk);
    this.spotS = Float32Array.from(s);
    this.spotX = Float32Array.from(x);
    this.spotZ = Float32Array.from(z);
  }

  random(): number {
    this.seed = (this.seed + 0x6d2b79f5) >>> 0;
    let t = this.seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  clear(): void {
    for (const w of this.walkers) w.on = false;
    this.count = 0;
    this.lastEyeX = this.lastEyeZ = Infinity;
    this.tendIn = 0;
    this.left = 0;
  }

  /** `dtS` of the world's time. `eye`, `perKm` and the threats are up to date */
  advance(dtS: number): void {
    if (this.lastEyeX === Infinity && this.perKm > 0) this.tend();
    this.left = Math.min(this.left + dtS, MOST_S);
    while (this.left >= PEOPLE_STEP_S) {
      this.left -= PEOPLE_STEP_S;
      this.step(PEOPLE_STEP_S);
    }
    this.alpha = this.left / PEOPLE_STEP_S;
  }

  step(dt: number): void {
    this.tendIn -= dt;
    if (this.tendIn <= 0 || Math.hypot(this.eyeX - this.lastEyeX, this.eyeZ - this.lastEyeZ) > CUT_M) this.tend();
    this.fillCrowd();
    for (const w of this.walkers) {
      if (!w.on) continue;
      w.lastX = w.x;
      w.lastY = w.y;
      w.lastZ = w.z;
      w.lastDirX = w.dirX;
      w.lastDirZ = w.dirZ;
      w.lastGone = w.gone;
      w.lastMove = w.move;
      this.walkStep(w, dt);
    }
    for (let i = 0; i < this.threatCount; i++) this.avoid(this.threats[i]);
  }

  /** The nearby people in metres round a place, a near one counting more: for the city's murmur */
  murmur(x: number, z: number): number {
    let sum = 0;
    for (const w of this.walkers) {
      if (!w.on) continue;
      const d = Math.hypot(w.x - x, w.z - z);
      if (d < 45) sum += 1 / (1 + (d / 14) ** 2);
    }
    return sum;
  }

  /** Whether a place is within `more` metres of a car's outline */
  static under(t: Threat, x: number, z: number, more: number, cx = t.x, cz = t.z, dirX = t.dirX, dirZ = t.dirZ): boolean {
    const dx = x - cx;
    const dz = z - cz;
    return Math.abs(dx * dirX + dz * dirZ) < t.halfLengthM + more && Math.abs(dz * dirX - dx * dirZ) < t.halfWidthM + more;
  }

  remove(w: Walker): void {
    if (!w.on) return;
    w.on = false;
    this.count--;
  }

  // ---- Coming and going

  private cellOf(x: number, z: number): number {
    return Math.floor(x / CELL_M) * 100000 + Math.floor(z / CELL_M);
  }

  /** A few times a second: who is too far away goes, and others come */
  private tend(): void {
    const cut = Math.hypot(this.eyeX - this.lastEyeX, this.eyeZ - this.lastEyeZ) > CUT_M;
    this.lastEyeX = this.eyeX;
    this.lastEyeZ = this.eyeZ;
    this.tendIn = 0.25;
    for (const w of this.walkers) if (w.on && Math.hypot(w.x - this.eyeX, w.z - this.eyeZ) > GONE_M) this.remove(w);
    const near = this.near;
    near.length = 0;
    this.nearWaits.length = 0;
    const reach = Math.ceil(AROUND_M / CELL_M);
    const [cx, cz] = [Math.floor(this.eyeX / CELL_M), Math.floor(this.eyeZ / CELL_M)];
    for (let i = -reach; i <= reach; i++) {
      for (let k = -reach; k <= reach; k++) {
        for (const spot of this.cells.get((cx + i) * 100000 + cz + k) ?? []) {
          if (Math.hypot(this.spotX[spot] - this.eyeX, this.spotZ[spot] - this.eyeZ) < AROUND_M) near.push(spot);
        }
        for (const wait of this.waitCells.get((cx + i) * 100000 + cz + k) ?? []) this.nearWaits.push(wait);
      }
    }
    this.wanted = Math.min(Math.round((near.length * SPOT_M * this.perKm) / 1000), this.most, POOL - 8);
    if (this.count > this.wanted * 1.15 + 2) this.thin();
    if (!near.length) return;
    // All at once where the eye has just come to, else a few at a time, out of sight
    const anywhere = cut;
    let missing = anywhere ? this.wanted - this.count : Math.min(this.wanted - this.count, 5);
    for (let tries = anywhere ? 900 : 40; tries > 0 && missing > 0; tries--) missing -= this.come(near[Math.floor(this.random() * near.length)], anywhere);
  }

  private hiddenFromEye(x: number, z: number): boolean {
    const { hides } = this.walks;
    return hides.hidden(this.eyeX, this.eyeZ, x, z) && hides.hidden(this.eyeX, this.eyeZ, x + 1.5, z) && hides.hidden(this.eyeX, this.eyeZ, x, z + 1.5);
  }

  private mayCome(x: number, z: number): boolean {
    const far = Math.hypot(x - this.eyeX, z - this.eyeZ);
    return far >= UNSEEN_M || (far > HIDDEN_NEAR_M && this.hiddenFromEye(x, z));
  }

  /** One goes who nobody sees go */
  private thin(): void {
    const from = Math.floor(this.random() * POOL);
    let gone = 0;
    for (let k = 0; k < POOL && gone < 4; k++) {
      const w = this.walkers[(from + k) % POOL];
      if (w.on && this.mayCome(w.x, w.z)) {
        this.remove(w);
        gone++;
      }
    }
  }

  private slot(): Walker | null {
    for (const w of this.walkers) if (!w.on) return w;
    return null;
  }

  /** Someone (or two) at a spot; returns how many came */
  private come(spot: number, anywhere: boolean): number {
    let walk = this.walks.walks[this.spotWalk[spot]];
    let s = this.spotS[spot] + (this.random() - 0.5) * SPOT_M * 0.8;
    const roll = this.random();
    // A share waits at one of the crossings round (a few to a kerb), a share stands about
    const waiting = roll < WAIT_SHARE && this.nearWaits.length > 0;
    const standing = !waiting && roll < WAIT_SHARE + STAND_SHARE;
    const wait = waiting ? this.walks.waits[this.nearWaits[Math.floor(this.random() * this.nearWaits.length)]] : null;
    if (wait) {
      walk = this.walks.walks[wait.walk];
      s = wait.s + (this.random() - 0.5) * WAIT_SPREAD_M;
    }
    s = Math.min(Math.max(s, 0), walk.lengthM);
    const p = this.place;
    const hint = walkAt(walk, s, 1, p);
    if (!anywhere && !this.mayCome(p.x, p.z)) return 0;
    for (let i = 0; i < this.threatCount; i++) if (Math.hypot(p.x - this.threats[i].x, p.z - this.threats[i].z) < 12) return 0;
    // (at a crossing they stand at the kerb, the walkway's road side)
    const kerb = !waiting ? 0 : walk.road > 0 ? p.hi : walk.road < 0 ? p.lo : (p.lo + p.hi) / 2;
    if (this.crowded(p.x - p.dirZ * kerb, p.z + p.dirX * kerb, waiting ? WAIT_APART_M : 1.6)) return 0;
    const w = this.slot();
    if (!w) return 0;
    this.dress(w);
    w.walk = walk.id;
    w.s = s;
    w.hint = hint;
    w.dir = this.random() < 0.5 ? 1 : -1;
    w.keep = 0.5 + this.random() * 0.45;
    const [c0, c1] = this.corridor(w.dir, p.lo, p.hi);
    // The house side and the road side, the way this one walks
    const roadSide = walk.road * w.dir;
    if (wait) {
      w.state = WAITS;
      w.t = 4 + this.random() * 20;
      w.lookX = wait.lookX;
      w.lookZ = wait.lookZ;
      w.off = roadSide > 0 ? c1 : roadSide < 0 ? c0 : (c0 + c1) / 2;
    } else if (standing) {
      w.state = STANDS;
      w.t = 25 + this.random() * 90;
      w.off = roadSide > 0 ? c0 : roadSide < 0 ? c1 : c0 + (c1 - c0) * w.keep;
      const out = roadSide || 1;
      // Mostly facing the street, turned a bit
      const turn = (this.random() - 0.5) * 1.8;
      const [ox, oz] = [-p.dirZ * w.dir * out, p.dirX * w.dir * out];
      w.lookX = ox * Math.cos(turn) - oz * Math.sin(turn);
      w.lookZ = oz * Math.cos(turn) + ox * Math.sin(turn);
      w.phone = this.random() < 0.3;
    } else {
      w.state = WALKS;
      w.off = c0 + (c1 - c0) * w.keep;
    }
    this.stand(w, p);
    let made = 1;
    // Some are two: side by side while walking, face to face while standing
    if (!waiting && this.random() < (standing ? 0.45 : 0.2)) {
      const o = this.slot();
      if (o && c1 - c0 > (standing ? 0 : 0.6)) {
        this.dress(o);
        o.group = w.group;
        o.walk = w.walk;
        o.dir = w.dir;
        o.pace = w.pace;
        o.state = w.state;
        o.t = w.t;
        o.phone = false;
        if (standing) {
          const along = 0.85 + this.random() * 0.3;
          o.s = Math.min(Math.max(s + along * w.dir, 0), walk.lengthM);
          o.hint = walkAt(walk, o.s, hint, this.other);
          o.off = w.off;
          o.keep = w.keep;
          const [ax, az] = [this.other.x - p.x, this.other.z - p.z];
          const long = Math.hypot(ax, az) || 1;
          [w.lookX, w.lookZ, o.lookX, o.lookZ] = [ax / long, az / long, -ax / long, -az / long];
          w.phone = false;
        } else {
          o.s = s;
          o.hint = hint;
          o.off = w.off - 0.62 >= c0 ? w.off - 0.62 : Math.min(w.off + 0.62, c1);
          w.keep = c1 > c0 ? (w.off - c0) / (c1 - c0) : 0.5;
          o.keep = c1 > c0 ? (o.off - c0) / (c1 - c0) : 0.5;
          walkAt(walk, o.s, o.hint, this.other);
        }
        this.stand(o, standing ? this.other : p);
        made = 2;
      }
    }
    return made;
  }

  private dress(w: Walker): void {
    w.on = true;
    w.id = this.nextId++;
    w.group = w.id;
    w.figure = Math.floor(this.random() * this.figures);
    w.top = this.random();
    w.bottom = this.random();
    w.skin = this.random();
    w.tall = this.random();
    w.pace = PACE.least + this.random() * (PACE.most - PACE.least);
    w.gone = w.lastGone = this.random() * 3;
    w.run = 0;
    w.phone = false;
    this.count++;
  }

  /** At its place, with nothing to draw from before */
  private stand(w: Walker, p: WalkPlace): void {
    w.x = w.lastX = p.x - p.dirZ * w.dir * w.off;
    w.y = w.lastY = p.y;
    w.z = w.lastZ = p.z + p.dirX * w.dir * w.off;
    const walking = w.state === WALKS;
    w.dirX = w.lastDirX = walking ? p.dirX * w.dir : w.lookX;
    w.dirZ = w.lastDirZ = walking ? p.dirZ * w.dir : w.lookZ;
    w.move = w.lastMove = walking ? 1 : 0;
  }

  // ---- A step of one

  private corridor(dir: 1 | -1, lo: number, hi: number): [number, number] {
    return dir > 0 ? [lo, hi] : [-hi, -lo];
  }

  private walkStep(w: Walker, dt: number): void {
    const walk = this.walks.walks[w.walk];
    const p = this.place;
    let speed = 0;
    let lateral = 0.45;
    if (w.state === DODGES) {
      w.t -= dt;
      speed = w.t > 0 ? 0 : RUN_MS;
      const ds = w.toS - w.s;
      w.s += Math.sign(ds) * Math.min(Math.abs(ds), speed * dt);
      w.hint = walkAt(walk, w.s, w.hint, p);
      lateral = speed;
      w.off += Math.min(Math.max(w.toOff - w.off, -lateral * dt), lateral * dt);
    } else {
      if (w.state === WALKS) speed = w.pace;
      else if ((w.t -= dt) <= 0) {
        w.state = WALKS;
        w.phone = false;
      }
      const before = w.s;
      if (speed > 0) {
        speed *= this.keepApart(w, dt);
        w.s += speed * dt * w.dir;
        this.passWait(w, walk, before);
      }
      this.turnCorner(w, this.walks.walks[w.walk]);
      const now = this.walks.walks[w.walk];
      w.hint = walkAt(now, w.s, w.hint, p);
      if (w.state === WALKS) {
        const [c0, c1] = this.corridor(w.dir, p.lo, p.hi);
        const want = c0 + (c1 - c0) * w.keep;
        w.off += Math.min(Math.max(want - w.off, -lateral * dt), lateral * dt);
      }
    }
    const tx = p.x - p.dirZ * w.dir * w.off;
    const tz = p.z + p.dirX * w.dir * w.off;
    let dx = tx - w.x;
    let dz = tz - w.z;
    let far = Math.hypot(dx, dz);
    // Never faster than they would go: round a corner the feet keep their pace
    const most = w.state === DODGES ? (speed > 0 ? RUN_MS * 1.15 * dt : 0) : (speed + 0.7) * dt;
    if (far > most) {
      dx *= most / far;
      dz *= most / far;
      far = most;
    }
    w.x += dx;
    w.z += dz;
    w.y += Math.min(Math.max(p.y - w.y, -1.2 * dt), 1.2 * dt);
    w.gone += far;
    const moving = far > 0.25 * dt;
    let [lx, lz] = moving ? [dx / far, dz / far] : w.state === WALKS ? [p.dirX * w.dir, p.dirZ * w.dir] : [w.lookX, w.lookZ];
    if (w.state === DODGES && !moving) [lx, lz] = [w.lookX, w.lookZ];
    this.face(w, lx, lz, (w.state === DODGES ? 11 : 3.5) * dt);
    const goes = moving ? 1 : 0;
    w.move += Math.min(Math.max(goes - w.move, -3.5 * dt), 3.5 * dt);
    w.run += Math.min(Math.max((far / dt > 2.6 ? 1 : 0) - w.run, -4 * dt), 5 * dt);
    // There: a look at what went by, then on
    if (w.state === DODGES && w.t <= 0 && Math.hypot(tx - w.x, tz - w.z) < 0.08 && Math.abs(w.toS - w.s) < 0.05 && Math.abs(w.toOff - w.off) < 0.05) {
      w.state = STANDS;
      w.t = 2.5 + hash(w.id, 3, 5) * 3;
    }
  }

  private face(w: Walker, x: number, z: number, most: number): void {
    const angle = Math.atan2(x * w.dirZ - z * w.dirX, x * w.dirX + z * w.dirZ);
    const by = Math.min(Math.max(angle, -most), most);
    // (angle > 0: the goal is clockwise of the heading, seen with x right and z down)
    const c = Math.cos(by);
    const s = Math.sin(by);
    const nx = w.dirX * c + w.dirZ * s;
    const nz = w.dirZ * c - w.dirX * s;
    const long = Math.hypot(nx, nz) || 1;
    w.dirX = nx / long;
    w.dirZ = nz / long;
  }

  /** At a walkway's end: on into one of those that leave from there, or round */
  private turnCorner(w: Walker, walk: Walk): void {
    const over = w.dir > 0 ? w.s - walk.lengthM : -w.s;
    if (over <= 0) return;
    const end = w.dir > 0 ? 1 : 0;
    const node = w.dir > 0 ? walk.b : walk.a;
    const p = this.other;
    walkAt(walk, w.dir > 0 ? walk.lengthM : 0, w.hint, p);
    const [ax, az] = [p.dirX * w.dir, p.dirZ * w.dir];
    const ways = this.walks.ends[node];
    let total = 0;
    const weights: number[] = [];
    for (const way of ways) {
      if (way === walk.id * 2 + end) {
        weights.push(0);
        continue;
      }
      const next = this.walks.walks[way >> 1];
      const from = way & 1;
      walkAt(next, from ? next.lengthM - 1 : 1, 1, p);
      const sign = from ? -1 : 1;
      const weight = Math.max(0.06, (ax * p.dirX * sign + az * p.dirZ * sign + 1) ** 2);
      weights.push(weight);
      total += weight;
    }
    if (total === 0) {
      w.s = w.dir > 0 ? walk.lengthM - over : over;
      w.dir = -w.dir as 1 | -1;
      w.off = -w.off;
      w.keep = 0.5 + hash(w.group, node, 11) * 0.45;
      return;
    }
    let left = hash(w.group, node, walk.id) * total;
    let pick = 0;
    for (; pick < ways.length - 1; pick++) {
      if (weights[pick] > 0 && left < weights[pick]) break;
      left -= weights[pick];
    }
    const way = ways[pick];
    const next = this.walks.walks[way >> 1];
    const from = way & 1;
    w.walk = next.id;
    w.dir = from ? -1 : 1;
    w.s = from ? Math.max(next.lengthM - over, 0) : Math.min(over, next.lengthM);
    w.hint = walkAt(next, w.s, from ? next.at.length - 1 : 1, p);
    // Where they are now, seen from the new way
    w.off = (w.x - p.x) * -p.dirZ * w.dir + (w.z - p.z) * p.dirX * w.dir;
  }

  /** Passing a marked crossing, some stop at the kerb for a while, spread along it and never where another stands */
  private passWait(w: Walker, walk: Walk, before: number): void {
    for (const i of this.walks.waitsOn[walk.id]) {
      const wait = this.walks.waits[i];
      const at = Math.min(Math.max(wait.s + (hash(w.group, i, 13) - 0.5) * WAIT_SPREAD_M, 0), walk.lengthM);
      if ((before - at) * (w.s - at) > 0 || hash(w.group, i, 7) > 0.45 || this.taken(w)) continue;
      w.state = WAITS;
      w.s = at;
      w.t = 5 + hash(w.group, i, 9) * 22;
      w.lookX = wait.lookX;
      w.lookZ = wait.lookZ;
      return;
    }
  }

  // ---- Each other

  private fillCrowd(): void {
    for (const list of this.crowd.values()) list.length = 0;
    for (let i = 0; i < POOL; i++) {
      const w = this.walkers[i];
      if (!w.on) continue;
      const key = Math.floor(w.x / 2) * 100000 + Math.floor(w.z / 2);
      let list = this.crowd.get(key);
      if (!list) this.crowd.set(key, (list = []));
      list.push(i);
    }
  }

  private crowded(x: number, z: number, r: number): boolean {
    for (const w of this.walkers) if (w.on && Math.abs(w.x - x) < r && Math.abs(w.z - z) < r) return true;
    return false;
  }

  /** Whether somebody already stands where this one is, their own company apart */
  private taken(w: Walker): boolean {
    for (const o of this.walkers) if (o.on && o.group !== w.group && o.state !== WALKS && Math.hypot(o.x - w.x, o.z - w.z) < WAIT_APART_M) return true;
    return false;
  }

  /** Someone ahead: move over, and slow if it is close. Returns the share of the pace */
  private keepApart(w: Walker, dt: number): number {
    const cx = Math.floor(w.x / 2);
    const cz = Math.floor(w.z / 2);
    let share = 1;
    for (let i = -1; i <= 1; i++) {
      for (let k = -1; k <= 1; k++) {
        for (const j of this.crowd.get((cx + i) * 100000 + cz + k) ?? []) {
          const o = this.walkers[j];
          if (o === w || o.group === w.group) continue;
          const dx = o.x - w.x;
          const dz = o.z - w.z;
          const ahead = dx * w.dirX + dz * w.dirZ;
          const side = dz * w.dirX - dx * w.dirZ;
          if (ahead < -0.1 || ahead > 1.8 || Math.abs(side) > 0.65) continue;
          // Round them on the side they aren't on, to the right when they are dead ahead
          w.off += (side > 0.05 ? -0.9 : 0.9) * dt;
          w.keep = Math.min(Math.max(w.keep + (side > 0.05 ? -0.5 : 0.5) * dt, 0), 1);
          if (ahead < 0.75 && ahead > 0) share = Math.min(share, o.move < 0.5 ? 0.45 : 0.75);
        }
      }
    }
    return share;
  }

  // ---- The cars

  /** Where a car will be: x, z and the way it looks, every AHEAD_STEP_S. Returns how many there are */
  private predict(t: Threat): number {
    const path = this.path;
    let { x, z } = t;
    let [dx, dz] = [t.dirX, t.dirZ];
    let [vx, vz] = [t.vx, t.vz];
    const turn = Math.min(Math.max(t.turnRate, -0.9), 0.9) * AHEAD_STEP_S;
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    let n = 0;
    for (let at = 0; at <= GOAL_AHEAD_S; at += AHEAD_STEP_S, n++) {
      path[n * 4] = x;
      path[n * 4 + 1] = z;
      path[n * 4 + 2] = dx;
      path[n * 4 + 3] = dz;
      x += vx * AHEAD_STEP_S;
      z += vz * AHEAD_STEP_S;
      [vx, vz] = [vx * c - vz * s, vx * s + vz * c];
      [dx, dz] = [dx * c - dz * s, dx * s + dz * c];
    }
    return n;
  }

  /** When the car's path first comes to a place (s), or -1 */
  private comes(t: Threat, n: number, x: number, z: number, room: number): number {
    const path = this.path;
    // (a very fast car's places are further apart than it is long: nobody slips between two)
    const long = Math.max(room, (Math.hypot(t.vx, t.vz) * AHEAD_STEP_S) / 2 - t.halfLengthM);
    for (let i = 0; i < n; i++) {
      const dx = x - path[i * 4];
      const dz = z - path[i * 4 + 1];
      const [ax, az] = [path[i * 4 + 2], path[i * 4 + 3]];
      if (Math.abs(dx * ax + dz * az) < t.halfLengthM + long && Math.abs(dz * ax - dx * az) < t.halfWidthM + room) return i * AHEAD_STEP_S;
    }
    return -1;
  }

  private avoid(t: Threat): void {
    const speed = Math.hypot(t.vx, t.vz);
    const reach = 14 + speed * AHEAD_S;
    let n = -1;
    for (const w of this.walkers) {
      if (!w.on) continue;
      const dx = w.x - t.x;
      const dz = w.z - t.z;
      if (Math.abs(dx) > reach || Math.abs(dz) > reach || Math.abs(w.y - t.y) > 3) continue;
      // Under it now, or in a step's time: they are not there
      if (PeopleSim.under(t, w.x, w.z, GUARD_M) || PeopleSim.under(t, w.x, w.z, GUARD_M, t.x + t.vx * 0.07, t.z + t.vz * 0.07)) {
        this.remove(w);
        continue;
      }
      // (a car standing still is walked round, not fled from)
      if (speed < 0.4) continue;
      if (n < 0) n = this.predict(t);
      // Slow cars are let near; a fast one gets more room
      const room = Math.min(0.35 + speed * 0.06, ROOM_M);
      const when = this.comes(t, n, w.x, w.z, room);
      if (when < 0 || when > AHEAD_S) continue;
      // Already on the way somewhere clear
      if (w.state === DODGES) {
        const to = this.other;
        walkAt(this.walks.walks[w.walk], w.toS, w.hint, to);
        const gx = to.x - to.dirZ * w.dir * w.toOff;
        const gz = to.z + to.dirX * w.dir * w.toOff;
        if (this.comes(t, n, gx, gz, room * 0.8) < 0) continue;
      }
      this.dodge(w, t, n, when, room);
    }
  }

  /** The nearest place clear of the car, if they can be there in time; else they are not there */
  private dodge(w: Walker, t: Threat, n: number, when: number, room: number): void {
    const walk = this.walks.walks[w.walk];
    const to = this.other;
    let best = Infinity;
    let bestS = w.s;
    let bestOff = w.off;
    for (const ds of [0, 1.2, -1.2, 2.5, -2.5]) {
      const s = Math.min(Math.max(w.s + ds, 0), walk.lengthM);
      walkAt(walk, s, w.hint, to);
      const [e0, e1] = this.corridor(w.dir, to.out0, to.out1);
      for (const off of [e0, e1, (e0 + e1) / 2, Math.min(Math.max(w.off, e0), e1)]) {
        const x = to.x - to.dirZ * w.dir * off;
        const z = to.z + to.dirX * w.dir * off;
        const far = Math.hypot(x - w.x, z - w.z);
        if (far >= best || this.comes(t, n, x, z, room) >= 0) continue;
        // The way there mustn't lead across the car's nose
        if (PeopleSim.under(t, (x + w.x) / 2, (z + w.z) / 2, GUARD_M)) continue;
        best = far;
        bestS = s;
        bestOff = off;
      }
    }
    const react = w.state === DODGES ? Math.max(w.t, 0) : REACT_S;
    if (best === Infinity || react + best / RUN_MS > when + 0.2) {
      // No way out: gone before the car is on them (not while it is far off: it may yet turn). One it only passes close
      // by stands their ground
      const hit = this.comes(t, n, w.x, w.z, GUARD_M);
      if (hit >= 0 && hit < 0.45) this.remove(w);
      return;
    }
    w.state = DODGES;
    w.t = react;
    w.toS = bestS;
    w.toOff = bestOff;
    w.phone = false;
    // Then they look at the street where the car was
    const long = Math.hypot(t.x - w.x, t.z - w.z) || 1;
    w.lookX = (t.x - w.x) / long;
    w.lookZ = (t.z - w.z) / long;
  }
}
