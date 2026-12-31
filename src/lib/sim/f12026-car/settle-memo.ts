/**
 * Reuse of `VehiclePhysics.reset`'s settle between identical cars.
 *
 * Every placement settles the car for 3600 sub-steps (1.8 s simulated) before it is handed over, and that settle is
 * most of the cost of making a car: an AI field of five cars settled the same car on the same grid slot five times.
 * The settle is a pure function of the car's whole state before it and of the ground it stands on, so a car that starts
 * one in exactly the state another car started an earlier one in (every number in its body, wheels, tyres, drivetrain
 * and config, bit for bit) gets that settle's result copied instead of running it again. Nothing is approximated: the
 * copy is the state the settle would have produced.
 *
 * The state is read by walking the car's object graph, not from a list of fields, so a field added later is covered
 * without anyone remembering this file. Anything the walk cannot read for certain turns the reuse off for that settle:
 * an object it does not know (a Set of objects, a Map keyed by objects), a ground or barrier query whose answers depend
 * on its own earlier queries, a settle that fired an event (a barrier hit) or changed the shape of the state.
 *
 * The session's own car, which V4 drives, is also given its rest back when a race is run again and it returns to its
 * spot, which the rule above never allows: it comes with what it was last shown doing. There the copy is the rest of the
 * race's first start, not of this one: see {@link SESSION_CAR_LEFTOVER} for the only values that may differ between the
 * two ({@link placeFollowed}).
 */

/**
 * Settles kept (each about 60 KB): the grid slots of a field or two, the player's car and the AI's. One that was never
 * copied goes first (a driven car's reset is never met again), then the oldest
 */
const MAX_ENTRIES = 32;

/** A car's state flattened in walk order: its numbers, its other leaves, and a hash of its shape */
interface StateWalk {
  nums: Float64Array;
  /**
   * The identity of each object entered, in walk order: a settle that put another object in a field (a wheel's
   * surface switching from the asphalt's entry in a shared table to the kerb's) is not kept, or giving it to a car
   * would write one shared object's values into another
   */
  ids: Uint32Array;
  /** Booleans, strings, null and undefined, plus a token for each object met again and each opaque object */
  others: unknown[];
  shape: number;
  hashA: number;
  hashB: number;
}

interface Entry {
  before: StateWalk;
  after: StateWalk;
  /** Times it was copied to a car */
  uses: number;
}

/** A settle for its caller to run: `run(n)` takes its next `n` sub-steps, and says whether the last of them is taken */
export interface SettleRun {
  run(n: number): boolean;
  /** The events it has fired so far (a barrier hit) */
  readonly events: number;
}

/** What {@link beginSettle} tells the settle's caller */
interface BegunSettle {
  applied: boolean;
  store(eventsFired: boolean): void;
}

const memo = new Map<string, Entry>();
let enabled = true;
/** (`rests`: rests given back to followed cars) */
const stats = { hits: 0, misses: 0, stored: 0, refused: 0, rests: 0 };

/** Turns the reuse off (every settle runs) or back on; off clears it */
export function setSettleMemoEnabled(on: boolean): void {
  enabled = on;
  if (!on) clearSettleMemo();
}

/** Counts since the page started, for tests and timing */
export function settleMemoStats(): Readonly<typeof stats> & { entries: number } {
  return { ...stats, entries: memo.size };
}

export function clearSettleMemo(): void {
  memo.clear();
  rests.clear();
}

const TOKEN = '\u0000';
/** A number for each object's identity (opaque queries, and every object a walk enters) */
const identities = new WeakMap<object, number>();
let nextIdentity = 1;
const identity = (o: object): number => {
  let id = identities.get(o);
  if (id === undefined) identities.set(o, (id = nextIdentity++));
  return id;
};

class Unsupported extends Error {}

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

/** Two 32-bit running hashes (FNV-1a and a multiply-xorshift), and one of the shape alone */
class Hasher {
  a = 0x811c9dc5;
  b = 0x9e3779b9;
  shape = 0x811c9dc5;
  word(x: number): void {
    this.a = Math.imul(this.a ^ x, 0x01000193);
    this.b = Math.imul(this.b ^ (x >>> 16), 0x85ebca6b) ^ Math.imul(x & 0xffff, 0xc2b2ae35);
  }
  shapeWord(x: number): void {
    this.shape = Math.imul(this.shape ^ x, 0x01000193);
  }
  shapeString(s: string): void {
    for (let i = 0; i < s.length; i++) this.shapeWord(s.charCodeAt(i));
    this.shapeWord(0x2c);
  }
  number(v: number): void {
    f64[0] = v;
    this.word(u32[0]);
    this.word(u32[1]);
  }
  string(s: string): void {
    for (let i = 0; i < s.length; i++) this.word(s.charCodeAt(i));
    this.word(s.length);
  }
}

/**
 * Walks `root` depth first in own-key order. In read mode it collects the leaves into `nums` / `others`; in write mode
 * it puts `nums` / `others` (a walk of a graph of the same shape) back into the graph. Functions are skipped; objects in
 * `opaque` are not entered, they stand as their identity.
 */
class Walker {
  private readonly seen = new Map<object, number>();
  private n = 0;
  private o = 0;
  readonly nums: number[] = [];
  readonly others: unknown[] = [];
  readonly ids: number[] = [];
  readonly hash = new Hasher();

  constructor(
    private readonly opaque: ReadonlySet<object>,
    private readonly source: StateWalk | null,
    /** What to leave out of the walk of a car */
    private readonly without: Without | null = null
  ) {}

  /** Numbers that lead the walk (the settle's own inputs): read like the graph's, stepped over in write mode */
  leading(values: readonly number[]): void {
    for (const v of values) {
      this.hash.shapeWord(1);
      if (this.source) this.n++;
      else {
        this.nums.push(v);
        this.hash.number(v);
      }
    }
  }

  /** Visits `parent[key]` */
  visit(parent: Record<string | number, unknown>, key: string | number): void {
    const v = parent[key];
    const t = typeof v;
    if (t === 'function' || t === 'symbol') return;
    if (t === 'number') {
      this.hash.shapeWord(1);
      if (this.source) this.put(parent, key, this.source.nums[this.n++]);
      else {
        this.nums.push(v as number);
        this.hash.number(v as number);
      }
      return;
    }
    if (t === 'bigint') throw new Unsupported();
    if (v === null || t !== 'object') {
      this.hash.shapeWord(2);
      if (this.source) this.put(parent, key, this.source.others[this.o++]);
      else this.leaf(v);
      return;
    }
    this.object(v as object);
  }

  /** Writes only what differs: most of the state (the config) is the same, and a frozen object would throw */
  private put(parent: Record<string | number, unknown>, key: string | number, v: unknown): void {
    if (!Object.is(parent[key], v)) parent[key] = v;
  }

  private leaf(v: unknown): void {
    this.others.push(v);
    if (typeof v === 'string') this.hash.string(v);
    else this.hash.word(v === undefined ? 3 : v === null ? 4 : v ? 5 : 6);
  }

  /**
   * A token in `others` for an object met before or an opaque one. Write mode only steps over it: the graph written to
   * was read first and matched the source's shape, tokens included
   */
  private token(tok: string): void {
    this.hash.shapeWord(3);
    if (this.source) this.o++;
    else this.leaf(tok);
  }

  object(v: object): void {
    if (this.opaque.has(v)) return this.token(`${TOKEN}o${identity(v)}`);
    const at = this.seen.get(v);
    if (at !== undefined) return this.token(`${TOKEN}r${at}`);
    this.seen.set(v, this.seen.size);
    if (!this.source) this.ids.push(identity(v));
    if (ArrayBuffer.isView(v)) {
      if (v instanceof DataView || v instanceof BigInt64Array || v instanceof BigUint64Array) throw new Unsupported();
      const a = v as unknown as { length: number; [i: number]: number };
      this.hash.shapeString(Object.prototype.toString.call(v));
      this.hash.shapeWord(a.length);
      if (this.source)
        for (let i = 0; i < a.length; i++) {
          const x = this.source.nums[this.n++];
          if (!Object.is(a[i], x)) a[i] = x;
        }
      else
        for (let i = 0; i < a.length; i++) {
          this.nums.push(a[i]);
          this.hash.number(a[i]);
        }
      return;
    }
    if (Array.isArray(v)) {
      this.hash.shapeWord(0x5b);
      this.hash.shapeWord(v.length);
      for (let i = 0; i < v.length; i++) this.visit(v as unknown as Record<number, unknown>, i);
      return;
    }
    if (v instanceof Map) {
      this.hash.shapeWord(0x4d);
      this.hash.shapeWord(v.size);
      for (const [k, x] of v) {
        if (typeof k === 'object' && k !== null) throw new Unsupported();
        this.hash.shapeString(String(k));
        if (x !== null && typeof x === 'object') this.object(x);
        else if (typeof x !== 'function') {
          // A primitive value in a Map is a leaf that cannot be written back in place
          throw new Unsupported();
        }
      }
      return;
    }
    if (v instanceof Set) {
      // A Set of strings or numbers (the DRS zones a car is armed for) is all shape: its members go in the shape hash, so
      // a car is only ever given a settle that started, and ended, with the same members, and there is nothing to write
      this.hash.shapeWord(0x53);
      this.hash.shapeWord(v.size);
      for (const x of v) {
        if (typeof x === 'string') this.hash.shapeString(`s${x}`);
        else if (typeof x === 'number') this.hash.shapeString(`n${Object.is(x, -0) ? '-0' : String(x)}`);
        else throw new Unsupported();
      }
      return;
    }
    const proto = Object.getPrototypeOf(v);
    if (v instanceof WeakMap || v instanceof WeakSet || v instanceof Promise || v instanceof Date || v instanceof ArrayBuffer) {
      throw new Unsupported();
    }
    this.hash.shapeString(proto?.constructor?.name ?? '');
    const rec = v as Record<string, unknown>;
    // (the walk's first object is the car)
    const out = this.without && (this.seen.size === 1 ? this.without.car : 'hubY' in rec ? this.without.wheel : null);
    for (const k in rec) {
      if (!Object.prototype.hasOwnProperty.call(rec, k) || out?.has(k)) continue;
      this.hash.shapeString(k);
      this.visit(rec, k);
    }
  }

  result(): StateWalk {
    return {
      nums: Float64Array.from(this.nums),
      ids: Uint32Array.from(this.ids),
      others: this.others,
      shape: this.hash.shape >>> 0,
      hashA: this.hash.a >>> 0,
      hashB: this.hash.b >>> 0,
    };
  }
}

const keyOf = (w: StateWalk) => `${w.shape}:${w.hashA}:${w.hashB}:${w.nums.length}:${w.others.length}`;

function sameWalk(a: StateWalk, b: StateWalk): boolean {
  if (a.shape !== b.shape || a.nums.length !== b.nums.length || a.others.length !== b.others.length) return false;
  const ua = new Uint32Array(a.nums.buffer, a.nums.byteOffset, a.nums.length * 2);
  const ub = new Uint32Array(b.nums.buffer, b.nums.byteOffset, b.nums.length * 2);
  for (let i = 0; i < ua.length; i++) if (ua[i] !== ub[i]) return false;
  for (let i = 0; i < a.others.length; i++) if (!Object.is(a.others[i], b.others[i])) return false;
  return true;
}

const NO_IDS = new Uint32Array(0);
const sameIds = (a: Uint32Array, b: Uint32Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** The tokens (objects met again, opaque ones) sit at the same places with the same values in both walks */
function sameTokens(a: StateWalk, b: StateWalk): boolean {
  for (let i = 0; i < a.others.length; i++) {
    const x = a.others[i];
    const y = b.others[i];
    const tx = typeof x === 'string' && x.startsWith(TOKEN);
    const ty = typeof y === 'string' && y.startsWith(TOKEN);
    if ((tx || ty) && x !== y) return false;
  }
  return true;
}

function read(root: object, opaque: ReadonlySet<object>, inputs: readonly number[], without: Without | null = null): StateWalk | null {
  try {
    const w = new Walker(opaque, null, without);
    w.leading(inputs);
    w.object(root);
    return w.result();
  } catch (e) {
    if (e instanceof Unsupported) return null;
    throw e;
  }
}

/** Fields left out of a walk: the car's own (`VehiclePhysics`), and each wheel's */
interface Without {
  car: ReadonlySet<string>;
  wheel: ReadonlySet<string>;
}

/**
 * What the session gives a car while it races: the air, the track's state, the wake it runs in, its last pedals. A
 * settle reads some of it and writes none. A followed car keeps its own
 */
const SESSION = ['airDensity', 'ambientC', 'trackTempC', 'trackEvolution', 'wheelEvoGrip', 'windWorld', 'aeroWake', 'wakeTowDragMult', 'lastInputs', 'followInputs', 'lastStepTimeS'];
/**
 * What a car still has from before it was put on its spot, and the settle works out anew: what it shows (`telemetry`),
 * where its parts were, the last contact and suspension solutions. Everything not named here or in {@link SESSION} (its
 * setup, tyres and their heat, fuel, damage, where it stands) has to be equal to the last bit for a rest to be given back
 */
export const LEFTOVER: Without = {
  car: new Set([
    ...SESSION,
    'telemetry',
    'modelPosition',
    'force',
    'torque',
    'frontKin',
    'rearKin',
    'aeroYawDeg',
    'diffActivePhase',
    'dynamicBrakeBias',
    'ersOmegaStep',
  ]),
  wheel: new Set([
    'hardpointWorld',
    'hardpointVel',
    'groundRefX',
    'groundRefY',
    'groundRefZ',
    'bumpStopTravel',
    'kerbHit',
    'rotationRad',
    'casterTrailM',
    'scrubRadiusM',
    'bandLoadShares',
    'peakSlipAngleRad',
    'thermalGrip',
    'verticalRate',
  ]),
};
const OWN: Without = { car: new Set(SESSION), wheel: new Set() };

/** What of {@link SESSION} only records what the car was last doing: a settle's result holds none of it */
const LAST_DRIVEN = ['lastInputs', 'followInputs', 'lastStepTimeS'];
/**
 * The match of the session's own car ({@link placeFollowed}). Unlike {@link LEFTOVER}, the race's air, track and wake
 * have to be equal too: changed, it settles again. Left out besides, what a placement works out from the tyres the car
 * last had (it is fuelled, and its hubs' static travel found, before its tyres are made fresh): that travel and the
 * height it is seated at. Where it stands is in the settle's own inputs. What the setup says of those tyres goes with
 * the placement instead (`also`). Nor `wallIds`, the wall query's scratch buffer: on a grid beside a wall it still
 * lists the barriers of wherever the car drove last
 */
export const SESSION_CAR_LEFTOVER: Without = {
  car: new Set([...[...LEFTOVER.car].filter((k) => !SESSION.includes(k) || LAST_DRIVEN.includes(k)), 'position', 'wallIds']),
  wheel: new Set([...LEFTOVER.wheel, 'staticHubDist']),
};

/** The rests followed cars came to, by the state they were put down in ({@link LEFTOVER} left out); the oldest goes first */
const rests = new Map<string, { before: StateWalk; after: StateWalk }>();
/** How each followed car is matched: what is left out of its walk, and values that have to be equal besides */
const followed = new WeakMap<object, { without: Without; also: readonly number[] }>();

/**
 * Puts the session's own car (a `VehiclePhysics`) on a race's grid with `place`, followed for that one placement: V4
 * drives it, so a race run again with the car as it was is given, to the last bit, the rest it came to there at an
 * earlier start. `also`: what the settle depends on that the car's state does not show when it starts (the setup's cold
 * pressures, put on after it). Every other placement of it settles as any car's does
 */
export function placeFollowed(car: object, also: readonly number[], place: () => void): void {
  followed.set(car, { without: SESSION_CAR_LEFTOVER, also });
  try {
    place();
  } finally {
    followed.delete(car);
  }
}

/** The rest of a followed car about to settle: `give` it, if one is known, or `keep` the one it has come to */
function followedRest(car: object, opaque: ReadonlySet<object>, inputs: readonly number[], without: Without): { give(): boolean; keep(): void } | null {
  const before = read(car, opaque, inputs, without);
  if (!before) return null;
  const key = keyOf(before);
  const known = rests.get(key);
  const rest = known && sameWalk(known.before, before) ? known : null;
  return {
    give() {
      const now = rest && read(car, opaque, inputs, OWN);
      if (!rest || !now || now.shape !== rest.after.shape || !sameTokens(now, rest.after)) return false;
      const w = new Walker(opaque, rest.after, OWN);
      w.leading(inputs);
      w.object(car);
      rests.delete(key);
      rests.set(key, rest);
      stats.rests++;
      return true;
    },
    keep() {
      if (rest) return;
      const after = read(car, opaque, inputs, OWN);
      if (!after) return;
      rests.set(key, { before: { ...before, ids: NO_IDS }, after: { ...after, ids: NO_IDS } });
      if (rests.size > MAX_ENTRIES) rests.delete(rests.keys().next().value as string);
    },
  };
}

/** The two walks went through the same objects with the same kinds of leaves, so one can be written over the other */
const sameShape = (a: StateWalk, b: StateWalk): boolean =>
  a.shape === b.shape && a.nums.length === b.nums.length && a.others.length === b.others.length && sameTokens(a, b) && sameIds(a.ids, b.ids);

/**
 * A settle about to run on `car` (the settle's own inputs in `inputs`; `opaque`: the shared, stateless queries it reads,
 * taken by identity). Returns a token to finish it with: `apply` when a settle from this very state is known (the car
 * now holds its result), otherwise `store` once the settle has run.
 */
export function beginSettle(car: object, opaque: ReadonlySet<object>, inputs: readonly number[]): BegunSettle {
  const none = { applied: false, store: () => {} };
  if (!enabled) return none;
  const before = read(car, opaque, inputs);
  if (!before) {
    stats.refused++;
    return none;
  }
  const key = keyOf(before);
  const hit = memo.get(key);
  const follow = followed.get(car);
  const rest = follow ? followedRest(car, opaque, [...inputs, ...follow.also], follow.without) : null;
  if (hit && sameWalk(hit.before, before)) {
    // The car's graph was just read as the same shape as the stored settle's, so this walk lines up value for value
    const w = new Walker(opaque, hit.after);
    w.leading(inputs);
    w.object(car);
    memo.delete(key);
    memo.set(key, hit);
    hit.uses++;
    stats.hits++;
    rest?.keep();
    return { applied: true, store: () => {} };
  }
  if (rest?.give()) return { applied: true, store: () => {} };
  stats.misses++;
  const store = (eventsFired: boolean): void => {
    const after = eventsFired ? null : read(car, opaque, inputs);
    if (!after || !sameShape(before, after)) {
      stats.refused++;
      return;
    }
    rest?.keep();
    // Identities are this car's, of no use to another
    memo.set(key, { before: { ...before, ids: NO_IDS }, after: { ...after, ids: NO_IDS }, uses: 0 });
    stats.stored++;
    while (memo.size > MAX_ENTRIES) {
      let drop: string | undefined;
      for (const [k, e] of memo) {
        if (k !== key && e.uses === 0) {
          drop = k;
          break;
        }
      }
      memo.delete(drop ?? (memo.keys().next().value as string));
    }
  };
  return { applied: false, store };
}
