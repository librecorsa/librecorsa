/**
 * A hill climb weekend: Friday practice, two timed runs on Saturday, one shot on Sunday for the eight quickest of each
 * batch, slowest first. The whole weekend is one plain object (hill-save.ts keeps it between runs); every step here takes
 * it and gives back the next one.
 *
 * What a run is worth is decided here too: a run that left the road, started early or ended in the bales has no time, a
 * run the player walked away from is one they have used, and a mulligan takes the last run back.
 *
 * No React, DOM or three.js.
 */
import type { CarId } from "@/lib/cars/car-registry";
import { CAR_META_BY_ID, type BuiltInCarId } from "@/lib/cars/car-names";
import { seededRng } from "@/lib/sim/ai-tuning";
import type { DamageLevel } from "@/lib/sim/car-damage";
import type { TimeOfDayId, WeatherPresetId } from "@/lib/sim/weather";
import type { SurfaceGripPresetId } from "@/lib/sim/track-evolution";
import type { VehicleModelId } from "@/types/f1";
import { HILL_BATCH_IDS, type HillBatchId, type HillPick } from "./batches";
import { finalTimeOfDay, makeForecast, roadOf, type HillForecast, type HillSessionId, type HillWeatherId } from "./forecast";
import type { HillRoad } from "./hill-solver";
import {
  adaptiveField,
  betterMs,
  fixedField,
  paceRatio,
  playerTarget,
  rivalRun,
  runMs,
  type HillPace,
  type HillRun,
  type PlayerTime,
  type RivalPace,
} from "./pace";
import { BATCH_ENTRIES, dealDrivers, hillDrivers, SHOOTOUT_ENTRIES, type HillDriver } from "./rivals";

export type HillFormat = "single" | "festival";
export type HillDay = "friday" | "saturday" | "sunday" | "done";

export const QUALI_RUNS = 2;
export const HILL_MAX_MULLIGANS = 6;
/** Practice runs kept in the save: the best and the last few */
const PRACTICE_KEPT = 6;

/** Points for a place in a shootout, for Driver of the Festival */
export const SHOOTOUT_POINTS: readonly number[] = [10, 8, 6, 5, 4, 3, 2, 1];

export interface HillSettings {
  /** The rivals follow the player's pace (pace.ts); else `skill` sets it */
  adaptive: boolean;
  skill: number;
  mulligans: number;
  weather: HillWeatherId;
  damage: DamageLevel;
}

export const DEFAULT_HILL_SETTINGS: Readonly<HillSettings> = { adaptive: true, skill: 70, mulligans: 0, weather: "classic", damage: "reduced" };

/** One of the player's cars */
export interface HillEntry {
  car: CarId;
  physics: VehicleModelId;
  batch: HillBatchId;
  practice: HillRun[];
  quali: HillRun[];
  final: HillRun | null;
  /** Its batch's shootout is over and its result known */
  closed: boolean;
}

export interface HillRival {
  /** hillDrivers' id */
  id: string;
  regular: boolean;
  form: number;
  /** Null until the field is dealt its cars (the first timed session) */
  car: BuiltInCarId | null;
  quali: (HillRun | null)[];
  final: HillRun | null;
}

/** A run under way: a page closed during it has used it */
export interface LiveRun {
  entry: number;
  session: HillSessionId;
}

export interface HillWeekend {
  v: 1;
  id: string;
  seed: number;
  trackId: string;
  format: HillFormat;
  settings: HillSettings;
  /** The player's three letters when it started: a rival with the same ones uses their other code */
  playerCode: string;
  day: HillDay;
  forecast: HillForecast;
  entries: HillEntry[];
  rivals: Record<HillBatchId, HillRival[]>;
  mulligansLeft: number;
  live: LiveRun | null;
  /**
   * A run under way was written off as left (settleLive): the `updatedAt` of the copy it was under way in. Another tab
   * or device that drove it to its end has a later copy than that, and its run stands (hill-save-merge.ts)
   */
  settled?: number;
  startedAt: number;
  updatedAt: number;
}

/** What the weekend needs from outside: the hill's times, the player's records and the cars there are */
export interface HillContext {
  pace: HillPace;
  /** The player's best clean run up this hill in the car on a dry road (ms); null without one */
  recordMs(car: CarId): number | null;
  /** The batch's cars in this copy of the game */
  cars(batch: HillBatchId): BuiltInCarId[];
  now(): number;
}

export interface NewWeekend {
  id: string;
  seed: number;
  trackId: string;
  format: HillFormat;
  settings: HillSettings;
  playerCode: string;
  picks: readonly (Pick<HillPick, "car" | "batch"> & { physics: VehicleModelId })[];
  now: number;
}

export function newWeekend(o: NewWeekend): HillWeekend {
  // Slowest batch first, the order they run in on Sunday
  const picks = [...o.picks].sort((a, b) => HILL_BATCH_IDS.indexOf(a.batch) - HILL_BATCH_IDS.indexOf(b.batch));
  const mine = picks.map((p) => p.batch);
  if (!mine.length || new Set(mine).size !== mine.length) throw new Error("A weekend needs one car per batch");
  const dealt = dealDrivers(o.seed, o.playerCode, mine);
  const rivals = {} as Record<HillBatchId, HillRival[]>;
  for (const b of HILL_BATCH_IDS) {
    rivals[b] = dealt[b].map((d) => ({ id: d.driver.id, regular: d.regular, form: Math.round(d.form * 1000) / 1000, car: null, quali: [], final: null }));
  }
  return {
    v: 1,
    id: o.id,
    seed: o.seed,
    trackId: o.trackId,
    format: o.format,
    settings: { ...o.settings },
    playerCode: o.playerCode,
    day: "friday",
    forecast: makeForecast(o.seed, o.settings.weather),
    entries: picks.map((p) => ({ car: p.car, physics: p.physics, batch: p.batch, practice: [], quali: [], final: null, closed: false })),
    rivals,
    mulligansLeft: o.settings.mulligans,
    live: null,
    startedAt: o.now,
    updatedAt: o.now,
  };
}

const touched = (w: HillWeekend, ctx: Pick<HillContext, "now">, patch: Partial<HillWeekend>): HillWeekend => ({ ...w, ...patch, updatedAt: ctx.now() });

const withEntry = (w: HillWeekend, i: number, patch: Partial<HillEntry>): HillEntry[] => w.entries.map((e, k) => (k === i ? { ...e, ...patch } : e));

export const entryOf = (w: HillWeekend, batch: HillBatchId): HillEntry | undefined => w.entries.find((e) => e.batch === batch);

// ---------------------------------------------------------------------------------------------------------------------
// Rivals
// ---------------------------------------------------------------------------------------------------------------------

/** Every clean time the player has set this weekend, and their records in the cars they entered (records count as dry) */
export function playerTimes(w: HillWeekend, ctx: HillContext): PlayerTime[] {
  const out: PlayerTime[] = [];
  const add = (e: HillEntry, run: HillRun | null | undefined, session: HillSessionId) => {
    const ms = runMs(run);
    if (ms !== null) out.push({ physics: e.physics, ms, road: roadOf(w.forecast[session]) });
  };
  for (const e of w.entries) {
    const record = ctx.recordMs(e.car);
    if (record !== null) out.push({ physics: e.physics, ms: record, road: { waterMm: 0, rubber: 1 } });
    e.practice.forEach((r) => add(e, r, "practice"));
    e.quali.forEach((r, k) => add(e, r, k === 0 ? "quali1" : "quali2"));
  }
  return out;
}

/**
 * A batch's rivals on this road, or null while an adaptive field has nothing of the player's to go by. `settle`: go by
 * the skill slider then (a qualifying run without a time leaves nothing else)
 */
function fieldPace(w: HillWeekend, ctx: HillContext, batch: HillBatchId, road: HillRoad, settle: boolean): RivalPace[] | null {
  const cars = ctx.cars(batch);
  const rivals = w.rivals[batch];
  if (!cars.length) return null;
  const field = rivals.map((r) => ({ driver: null as unknown as HillDriver, regular: r.regular, form: r.form }));
  const keep = rivals.every((r) => r.car) ? rivals.map((r) => r.car!) : undefined;
  if (w.settings.adaptive) {
    const times = playerTimes(w, ctx);
    const entry = entryOf(w, batch);
    let target: number | null;
    if (entry) target = playerTarget(ctx.pace, times, entry.physics, road);
    else {
      const ratio = paceRatio(ctx.pace, times, road);
      target = ratio === null ? null : ratio * Math.min(...cars.map((c) => ctx.pace.referenceMs(CAR_META_BY_ID[c].physics)));
    }
    if (target !== null) return adaptiveField(ctx.pace, field, cars, target, keep);
    if (!settle) return null;
  }
  return fixedField(ctx.pace, field, cars, w.settings.skill, keep);
}

const SESSION_SALT: Record<HillSessionId, number> = { practice: 1, quali1: 2, quali2: 3, final: 4 };

/** The batch's rivals have run the session: their times are set, once and for all. Batches already run keep theirs */
function runRivals(w: HillWeekend, ctx: HillContext, batch: HillBatchId, session: Exclude<HillSessionId, "practice">, settle: boolean): HillRival[] {
  const rivals = w.rivals[batch];
  const slot = session === "quali2" ? 1 : 0;
  const done = session === "final" ? rivals.some((r) => r.final) : rivals.every((r) => r.quali[slot]);
  if (done) return rivals;
  const road = roadOf(w.forecast[session]);
  const pace = fieldPace(w, ctx, batch, road, settle);
  if (!pace) return rivals;
  const drivers = hillDrivers(w.seed, w.playerCode);
  const through = session === "final" ? new Set(qualifiers(w, batch).map((q) => q.id)) : null;
  return rivals.map((r, i) => {
    if (through && !through.has(r.id)) return r;
    const seed = (w.seed ^ Math.imul(HILL_BATCH_IDS.indexOf(batch) * 64 + i + 1, 0x9e3779b1) ^ Math.imul(SESSION_SALT[session], 0x85ebca6b)) >>> 0;
    const run = rivalRun(ctx.pace, pace[i], drivers.get(r.id)?.consistency ?? 0, road, session === "final" ? "final" : "quali", seed);
    if (session === "final") return { ...r, car: pace[i].car, final: run };
    const quali = [r.quali[0] ?? null, r.quali[1] ?? null];
    quali[slot] = run;
    return { ...r, car: pace[i].car, quali };
  });
}

function runAll(w: HillWeekend, ctx: HillContext, session: Exclude<HillSessionId, "practice">, settle: boolean, only?: readonly HillBatchId[]): Record<HillBatchId, HillRival[]> {
  const out = { ...w.rivals };
  for (const b of only ?? HILL_BATCH_IDS) out[b] = runRivals(w, ctx, b, session, settle);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// The days
// ---------------------------------------------------------------------------------------------------------------------

/** The session the entry's next run is in; null: it has none left today */
export function nextSession(w: HillWeekend, i: number): HillSessionId | null {
  const e = w.entries[i];
  if (!e) return null;
  if (w.day === "friday") return "practice";
  if (w.day === "saturday") return e.quali.length === 0 ? "quali1" : e.quali.length === 1 ? "quali2" : null;
  if (w.day === "sunday") return !e.closed && !e.final && qualified(w, i) ? "final" : null;
  return null;
}

export function startSaturday(w: HillWeekend, ctx: HillContext): HillWeekend {
  if (w.day !== "friday") return w;
  const next = touched(w, ctx, { day: "saturday", live: null });
  return { ...next, rivals: runAll(next, ctx, "quali1", false) };
}

/** Every car has had both of its runs */
export const qualifyingOver = (w: HillWeekend): boolean => w.entries.every((e) => e.quali.length >= QUALI_RUNS);

/** Sunday: the shootout fields are set, and so is every rival's time in them */
export function startSunday(w: HillWeekend, ctx: HillContext): HillWeekend {
  if (w.day !== "saturday" || !qualifyingOver(w)) return w;
  // Batches the player isn't in have both of their runs behind them as well
  let next: HillWeekend = { ...w, rivals: runAll(w, ctx, "quali1", true) };
  next = { ...next, rivals: runAll(next, ctx, "quali2", true) };
  next = touched(next, ctx, { day: "sunday", live: null });
  return { ...next, rivals: runAll(next, ctx, "final", true) };
}

/** The player goes to the start: the rivals who ran before them have set their times. A timed run is used from here on */
export function beginRun(w: HillWeekend, i: number, ctx: HillContext): HillWeekend {
  const session = nextSession(w, i);
  if (!session) return w;
  const batch = w.entries[i].batch;
  const ready = session === "quali1" || session === "quali2" ? { ...w, rivals: runAll(w, ctx, session, false, [batch]) } : w;
  return touched(ready, ctx, { live: session === "practice" ? null : { entry: i, session } });
}

const bestRun = (runs: readonly HillRun[]): HillRun | null =>
  runs.reduce<HillRun | null>((best, r) => (runMs(r) !== null && (best === null || runMs(r)! < runMs(best)!) ? r : best), null);

/** The best of an entry's practice or qualifying runs that count */
export const bestOf = (runs: readonly HillRun[]): number | null => runMs(bestRun(runs));

function keptPractice(runs: readonly HillRun[]): HillRun[] {
  if (runs.length <= PRACTICE_KEPT) return [...runs];
  const best = bestRun(runs);
  const last = runs.slice(-PRACTICE_KEPT);
  return best && !last.includes(best) ? [best, ...last.slice(1)] : last;
}

/** A run of the player's is over, however it ended */
export function recordRun(w: HillWeekend, i: number, run: HillRun, ctx: HillContext): HillWeekend {
  const e = w.entries[i];
  const session = nextSession(w, i);
  if (!e || !session) return w;
  const over = { live: null, settled: undefined };
  if (session === "practice") return touched(w, ctx, { ...over, entries: withEntry(w, i, { practice: keptPractice([...e.practice, run]) }) });
  if (session === "final") return touched(w, ctx, { ...over, entries: withEntry(w, i, { final: run }) });
  const next = touched(w, ctx, { ...over, entries: withEntry(w, i, { quali: [...e.quali, run] }) });
  // Rivals an adaptive field had nothing to go by for run now, by what the player just did
  return { ...next, rivals: runAll(next, ctx, session, true, [e.batch]) };
}

/** The player left the line before the green: nothing is used */
export const cancelRun = (w: HillWeekend, ctx: Pick<HillContext, "now">): HillWeekend => (w.live ? touched(w, ctx, { live: null }) : w);

/** A page closed or left during a timed run: the run is used */
export function settleLive(w: HillWeekend, ctx: HillContext): HillWeekend {
  if (!w.live) return w;
  const { entry, session } = w.live;
  if (nextSession(w, entry) !== session) return touched(w, ctx, { live: null });
  return { ...recordRun(w, entry, { status: "quit", ms: null, splits: [null, null] }, ctx), settled: w.updatedAt };
}

/** The entry's last timed run can still be taken back */
export function canMulligan(w: HillWeekend, i: number): boolean {
  const e = w.entries[i];
  if (!e || w.mulligansLeft <= 0) return false;
  if (w.day === "saturday") return e.quali.length > 0;
  return w.day === "sunday" && !e.closed && e.final !== null;
}

/** The last run never happened: its place is free again. What the rivals did stands */
export function takeMulligan(w: HillWeekend, i: number, ctx: HillContext): HillWeekend {
  if (!canMulligan(w, i)) return w;
  const e = w.entries[i];
  const patch = w.day === "saturday" ? { quali: e.quali.slice(0, -1) } : { final: null };
  return touched(w, ctx, { entries: withEntry(w, i, patch), mulligansLeft: w.mulligansLeft - 1 });
}

/** The batch's shootout is over; after the last one the weekend is */
export function closeBatch(w: HillWeekend, i: number, ctx: HillContext): HillWeekend {
  const e = w.entries[i];
  if (w.day !== "sunday" || !e || e.closed || (qualified(w, i) && !e.final)) return w;
  const entries = withEntry(w, i, { closed: true });
  return touched(w, ctx, { entries, day: entries.every((x) => x.closed) ? "done" : "sunday", live: null });
}

// ---------------------------------------------------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------------------------------------------------

/** The player's id in every table */
export const PLAYER_ID = "player";

export interface HillRow {
  id: string;
  car: CarId | null;
  regular: boolean;
  /** The time that counts, or null */
  ms: number | null;
  /** The run it was set in, or else the last one: its splits, and why there is no time */
  run: HillRun | null;
  /** From 1; those without a time follow the ones with */
  place: number;
}

interface Entrant {
  id: string;
  car: CarId | null;
  regular: boolean;
  quali: readonly (HillRun | null | undefined)[];
  final: HillRun | null;
}

const entrants = (w: HillWeekend, batch: HillBatchId): Entrant[] => {
  const e = entryOf(w, batch);
  return [...(e ? [{ id: PLAYER_ID, car: e.car, regular: false, quali: e.quali, final: e.final }] : []), ...w.rivals[batch]];
};

/** By time; the ones without a time behind, in the order they came in */
function ranked(rows: Omit<HillRow, "place">[]): HillRow[] {
  return rows
    .map((r, k) => ({ r, k }))
    .sort((a, b) => (a.r.ms === null || b.r.ms === null ? Number(a.r.ms === null) - Number(b.r.ms === null) || a.k - b.k : a.r.ms - b.r.ms || a.k - b.k))
    .map(({ r }, k) => ({ ...r, place: k + 1 }));
}

/** Where the player's car comes in qualifying's running order: some rivals have set a time already, some are still to go */
export function qualiOrder(w: HillWeekend, batch: HillBatchId): string[] {
  const ids = w.rivals[batch].map((r) => r.id);
  const rng = seededRng(w.seed ^ Math.imul(HILL_BATCH_IDS.indexOf(batch) + 1, 0x27d4eb2f));
  for (let k = ids.length - 1; k > 0; k--) {
    const j = Math.floor(rng() * (k + 1));
    [ids[k], ids[j]] = [ids[j], ids[k]];
  }
  if (entryOf(w, batch)) ids.splice(5 + Math.floor(rng() * 4), 0, PLAYER_ID);
  return ids;
}

/**
 * Qualifying as far as it has got: both runs of everyone who has had them. A rival who goes after the player in a run
 * shows it only once the player's is done
 */
export function qualifying(w: HillWeekend, batch: HillBatchId): HillRow[] {
  const mine = entryOf(w, batch);
  const order = qualiOrder(w, batch);
  const at = order.indexOf(PLAYER_ID);
  const running = w.live !== null && w.entries[w.live.entry] === mine;
  const rows = entrants(w, batch).map((e) => {
    let runs = e.quali;
    if (mine && e.id !== PLAYER_ID && w.day === "saturday") {
      const had = mine.quali.length;
      const before = order.indexOf(e.id) < at;
      runs = e.quali.slice(0, had + (before && (running || had < QUALI_RUNS) ? 1 : 0));
    }
    const done = runs.filter((r): r is HillRun => !!r);
    const best = bestRun(done);
    return { id: e.id, car: e.car, regular: e.regular, ms: runMs(best), run: best ?? done[done.length - 1] ?? null };
  });
  return ranked(rows);
}

/** Through to the shootout: the quickest eight with a time, quickest first */
export const qualifiers = (w: HillWeekend, batch: HillBatchId): HillRow[] => qualifying(w, batch).filter((r) => r.ms !== null && r.place <= SHOOTOUT_ENTRIES);

export const qualified = (w: HillWeekend, i: number): boolean => {
  const e = w.entries[i];
  return !!e && qualifiers(w, e.batch).some((r) => r.id === PLAYER_ID);
};

/** The time of the last car through as it stands, or null while a place is free */
export function cutMs(w: HillWeekend, batch: HillBatchId): number | null {
  const through = qualifiers(w, batch);
  return through.length < SHOOTOUT_ENTRIES ? null : through[SHOOTOUT_ENTRIES - 1].ms;
}

/** Sunday's running order: the slowest qualifier first */
export const runningOrder = (w: HillWeekend, batch: HillBatchId): HillRow[] => [...qualifiers(w, batch)].reverse();

/** The shootout with the first `runs` cars of the running order up the hill (all of them by default) */
export function shootout(w: HillWeekend, batch: HillBatchId, runs = Infinity): HillRow[] {
  const all = new Map(entrants(w, batch).map((e) => [e.id, e]));
  const rows = runningOrder(w, batch)
    .slice(0, runs)
    .map((q) => ({ id: q.id, car: q.car, regular: q.regular, ms: runMs(all.get(q.id)!.final), run: all.get(q.id)!.final }));
  // Among those without a time the better qualifier is ahead
  return ranked(rows.reverse());
}

/** The player's place in the running order (0 first), or -1 when they aren't through */
export const playerTurn = (w: HillWeekend, batch: HillBatchId): number => runningOrder(w, batch).findIndex((r) => r.id === PLAYER_ID);

/** A batch's shootout is known: the player's own once it is closed, another's when its turn on Sunday has passed */
export function finalKnown(w: HillWeekend, batch: HillBatchId): boolean {
  if (w.day === "done") return true;
  if (w.day !== "sunday") return false;
  const e = entryOf(w, batch);
  if (e) return e.closed;
  const turn = HILL_BATCH_IDS.indexOf(batch);
  return w.entries.some((x) => x.closed && HILL_BATCH_IDS.indexOf(x.batch) > turn);
}

export interface FestivalRow extends HillRow {
  batch: HillBatchId;
}

/** The festival's board: everyone's quickest run of the weekend so far, whatever they drove it in */
export function festivalBoard(w: HillWeekend): FestivalRow[] {
  const rows: (Omit<HillRow, "place"> & { batch: HillBatchId })[] = [];
  for (const batch of HILL_BATCH_IDS) {
    // On Saturday a batch without the player has run what the player's have
    const shown = w.day === "saturday" && !entryOf(w, batch) && !w.entries.some((e) => e.quali.length) ? [] : qualifying(w, batch);
    const finals = finalKnown(w, batch) ? new Map(shootout(w, batch).map((r) => [r.id, r])) : null;
    for (const q of shown) {
      const f = finals?.get(q.id);
      const ms = betterMs(q.ms, f?.ms ?? null);
      if (ms !== null) rows.push({ id: q.id, car: q.car, regular: q.regular, ms, run: ms === q.ms ? q.run : f!.run, batch });
    }
  }
  return ranked(rows) as FestivalRow[];
}

export interface TallyRow {
  id: string;
  points: number;
  /** Shootouts won, and the best place in one */
  wins: number;
  best: number;
  /** By the player's batches: points, or null where they had none (not through, no time, or not run yet) */
  byBatch: (number | null)[];
  place: number;
}

/** Driver of the Festival: points for places in the shootouts of the player's batches that are over */
export function festivalTally(w: HillWeekend): TallyRow[] {
  const rows = new Map<string, Omit<TallyRow, "place">>();
  const row = (id: string) => {
    let r = rows.get(id);
    if (!r) rows.set(id, (r = { id, points: 0, wins: 0, best: 99, byBatch: w.entries.map(() => null) }));
    return r;
  };
  row(PLAYER_ID);
  w.entries.forEach((e, k) => {
    w.rivals[e.batch].forEach((r) => r.regular && row(r.id));
    if (!finalKnown(w, e.batch)) return;
    for (const f of shootout(w, e.batch)) {
      if (f.ms === null) continue;
      const r = row(f.id);
      const points = SHOOTOUT_POINTS[f.place - 1] ?? 0;
      r.points += points;
      r.byBatch[k] = points;
      r.wins += f.place === 1 ? 1 : 0;
      r.best = Math.min(r.best, f.place);
    }
  });
  return [...rows.values()]
    .sort((a, b) => b.points - a.points || b.wins - a.wins || a.best - b.best || Number(b.id === PLAYER_ID) - Number(a.id === PLAYER_ID))
    .map((r, k) => ({ ...r, place: k + 1 }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Driving it
// ---------------------------------------------------------------------------------------------------------------------

/** What the page sets for a run (it goes over the player's own settings, which stay as they are) */
export interface HillDrive {
  session: HillSessionId;
  car: CarId;
  weather: Exclude<WeatherPresetId, "dynamic">;
  timeOfDay: TimeOfDayId;
  rubber: SurfaceGripPresetId;
  waterMm: number;
  damage: DamageLevel;
  flashbacks: boolean;
  ghosts: boolean;
}

export function driveOf(w: HillWeekend, i: number): HillDrive | null {
  const session = nextSession(w, i);
  if (!session) return null;
  const sky = w.forecast[session];
  return {
    session,
    car: w.entries[i].car,
    weather: sky.weather,
    timeOfDay: session === "final" ? finalTimeOfDay(i, w.entries.length) : sky.timeOfDay,
    rubber: sky.rubber,
    waterMm: roadOf(sky).waterMm,
    damage: w.settings.damage,
    flashbacks: session === "practice",
    ghosts: session !== "final",
  };
}

/** The sky over the paddock: the entry's next run's, or its last one's once the day's are done */
export function skyOver(w: HillWeekend, i: number): Pick<HillDrive, "weather" | "timeOfDay" | "rubber"> {
  const next = driveOf(w, i);
  if (next) return next;
  const session: HillSessionId = w.day === "friday" ? "practice" : w.day === "saturday" ? "quali2" : "final";
  const sky = w.forecast[session];
  return { weather: sky.weather, timeOfDay: session === "final" ? finalTimeOfDay(i, w.entries.length) : sky.timeOfDay, rubber: sky.rubber };
}

/** The entry the hub opens on: the first with something left to do today */
export function nextEntry(w: HillWeekend): number {
  const i = w.entries.findIndex((e, k) => (w.day === "sunday" ? !e.closed : nextSession(w, k) !== null));
  return i < 0 ? 0 : i;
}

export { BATCH_ENTRIES, SHOOTOUT_ENTRIES };
