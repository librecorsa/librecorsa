/**
 * What the game keeps of hill climb weekends: the one under way (saved after every run, so it can be left and picked up
 * on any device), the finished ones, the trophies and the player's best time per hill and batch. Synced with the account
 * (`librecorsa.hillclimb`).
 */
import type { CarId } from "@/lib/cars/car-registry";
import { HILL_BATCH_IDS, isHillBatch, type HillBatchId } from "./batches";
import { combineHillclimb, HILL_KEPT, HILL_STORAGE_KEY } from "./hill-save-merge";
import { bestOf, festivalBoard, festivalTally, PLAYER_ID, qualifying, shootout, type HillFormat, type HillWeekend } from "./weekend";

export { HILL_STORAGE_KEY };

/** What a trophy is for: a batch's shootout, or Driver of the Festival */
export type TrophyFor = HillBatchId | "festival";

export interface HillTrophy {
  /** Weekend and what it is for: the same one is never kept twice */
  id: string;
  trackId: string;
  kind: TrophyFor;
  place: 1 | 2 | 3;
  /** A shootout's time and car; the festival's points */
  ms: number | null;
  car: CarId | null;
  points: number | null;
  at: number;
}

export interface HillPastEntry {
  batch: HillBatchId;
  car: CarId;
  /** Places in qualifying and the shootout; null: no time, or not through */
  quali: number | null;
  final: number | null;
  /** The quickest run of the weekend that counted */
  ms: number | null;
}

export interface HillPast {
  id: string;
  trackId: string;
  format: HillFormat;
  at: number;
  entries: HillPastEntry[];
  /** Place on the festival's board, over every batch */
  overall: number | null;
  /** Driver of the Festival's table, in a full festival */
  tally: { place: number; points: number } | null;
}

export interface HillRecord {
  ms: number;
  car: CarId;
  at: number;
}

export interface HillSave {
  v: 1;
  weekend: HillWeekend | null;
  past: HillPast[];
  trophies: HillTrophy[];
  /** By circuit, then batch */
  records: Record<string, Partial<Record<HillBatchId, HillRecord>>>;
  /** Weekends finished or given up: another device's copy of one doesn't bring it back */
  ended: string[];
}

export const EMPTY_HILL_SAVE: HillSave = { v: 1, weekend: null, past: [], trophies: [], records: {}, ended: [] };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A weekend this build can go on with */
function isWeekend(v: unknown): v is HillWeekend {
  if (!isObj(v) || v.v !== 1 || typeof v.id !== "string" || typeof v.seed !== "number" || typeof v.trackId !== "string") return false;
  if (!["friday", "saturday", "sunday", "done"].includes(v.day as string) || !isObj(v.settings) || !isObj(v.forecast) || !isObj(v.rivals)) return false;
  const rivals = v.rivals;
  return (
    HILL_BATCH_IDS.every((b) => Array.isArray(rivals[b])) &&
    Array.isArray(v.entries) &&
    v.entries.length > 0 &&
    v.entries.every((e) => isObj(e) && isHillBatch(e.batch) && typeof e.car === "string" && Array.isArray(e.quali) && Array.isArray(e.practice))
  );
}

/** A save read back; null for one a later build wrote, which this one leaves alone */
export function parseHillSave(raw: unknown): HillSave | null {
  if (!isObj(raw)) return EMPTY_HILL_SAVE;
  if (typeof raw.v === "number" && raw.v > 1) return null;
  if (raw.v !== 1) return EMPTY_HILL_SAVE;
  const listed = <T extends { id: string }>(v: unknown): T[] => (Array.isArray(v) ? v.filter((x) => isObj(x) && typeof x.id === "string" && typeof x.trackId === "string") : []) as T[];
  const records: HillSave["records"] = {};
  if (isObj(raw.records)) {
    for (const [track, byBatch] of Object.entries(raw.records)) {
      if (!isObj(byBatch)) continue;
      for (const [batch, r] of Object.entries(byBatch)) {
        if (isHillBatch(batch) && isObj(r) && typeof r.ms === "number" && r.ms > 0 && typeof r.car === "string") (records[track] ??= {})[batch] = r as unknown as HillRecord;
      }
    }
  }
  return {
    v: 1,
    weekend: isWeekend(raw.weekend) ? raw.weekend : null,
    past: listed<HillPast>(raw.past).filter((p) => Array.isArray(p.entries)),
    trophies: listed<HillTrophy>(raw.trophies).filter((t) => t.place === 1 || t.place === 2 || t.place === 3),
    records,
    ended: Array.isArray(raw.ended) ? raw.ended.filter((x): x is string => typeof x === "string") : [],
  };
}

let locked = false;
/** What the browser's storage held when this page last read or wrote it: anything else is another tab's, or the account's */
let seen: string | null = null;

export function loadHillSave(): HillSave {
  if (typeof window === "undefined") return EMPTY_HILL_SAVE;
  try {
    const raw = window.localStorage.getItem(HILL_STORAGE_KEY);
    seen = raw;
    if (!raw) return EMPTY_HILL_SAVE;
    const save = parseHillSave(JSON.parse(raw));
    // A later build's save: played without from here, and never written over
    locked = save === null;
    return save ?? EMPTY_HILL_SAVE;
  } catch {
    return EMPTY_HILL_SAVE;
  }
}

/** `save` with whatever another tab or the account has written since this page last looked */
export function freshHillSave(save: HillSave): HillSave {
  if (typeof window === "undefined" || locked) return save;
  try {
    const held = window.localStorage.getItem(HILL_STORAGE_KEY);
    if (held === null || held === seen) return save;
    seen = held;
    const both = parseHillSave(JSON.parse(combineHillclimb(held, JSON.stringify(save))));
    // (a later build has written it: left alone from here)
    locked = both === null;
    return both ?? save;
  } catch {
    return save;
  }
}

/** Keeps the save, over nothing another tab has written: what is kept comes back */
export function storeHillSave(save: HillSave): HillSave {
  const kept = freshHillSave(save);
  if (typeof window === "undefined" || locked) return kept;
  try {
    const text = JSON.stringify(kept);
    window.localStorage.setItem(HILL_STORAGE_KEY, text);
    seen = text;
  } catch {
    // Storage full or blocked: the weekend lasts for this session only
  }
  return kept;
}

const newest = <T extends { at: number }>(xs: readonly T[], kept: number): T[] => [...xs].sort((a, b) => b.at - a.at).slice(0, kept);

/** The weekend as it stands now: the player's records follow it, and its trophies once it is over */
export function withWeekend(save: HillSave, w: HillWeekend): HillSave {
  const byBatch = { ...save.records[w.trackId] };
  for (const e of w.entries) {
    const ms = bestOf([...e.quali, ...(e.final ? [e.final] : [])]);
    if (ms !== null && ms < (byBatch[e.batch]?.ms ?? Infinity)) byBatch[e.batch] = { ms, car: e.car, at: w.updatedAt };
  }
  const next: HillSave = { ...save, weekend: w, records: Object.keys(byBatch).length ? { ...save.records, [w.trackId]: byBatch } : save.records };
  if (w.day !== "done" || save.past.some((p) => p.id === w.id)) return next;
  const result = resultOf(w);
  const trophies: HillTrophy[] = result.entries
    .filter((e) => e.final !== null && e.final <= 3)
    .map((e) => ({
      id: `${w.id}:${e.batch}`,
      trackId: w.trackId,
      kind: e.batch,
      place: e.final as 1 | 2 | 3,
      ms: shootout(w, e.batch).find((r) => r.id === PLAYER_ID)?.ms ?? null,
      car: e.car,
      points: null,
      at: w.updatedAt,
    }));
  if (result.tally && result.tally.points > 0 && result.tally.place <= 3) {
    trophies.push({ id: `${w.id}:festival`, trackId: w.trackId, kind: "festival", place: result.tally.place as 1 | 2 | 3, ms: null, car: null, points: result.tally.points, at: w.updatedAt });
  }
  return { ...next, past: newest([result, ...save.past], HILL_KEPT.past), trophies: newest([...trophies, ...save.trophies], HILL_KEPT.trophies) };
}

/** What a finished weekend comes to */
export function resultOf(w: HillWeekend): HillPast {
  const tally = w.format === "festival" ? festivalTally(w).find((r) => r.id === PLAYER_ID) : undefined;
  return {
    id: w.id,
    trackId: w.trackId,
    format: w.format,
    at: w.updatedAt,
    entries: w.entries.map((e) => {
      const q = qualifying(w, e.batch).find((r) => r.id === PLAYER_ID);
      const f = shootout(w, e.batch).find((r) => r.id === PLAYER_ID);
      return {
        batch: e.batch,
        car: e.car,
        quali: q && q.ms !== null ? q.place : null,
        final: f && f.ms !== null ? f.place : null,
        ms: bestOf([...e.quali, ...(e.final ? [e.final] : [])]),
      };
    }),
    overall: festivalBoard(w).find((r) => r.id === PLAYER_ID)?.place ?? null,
    tally: tally ? { place: tally.place, points: tally.points } : null,
  };
}

/** The weekend is put away (finished and seen, or given up) */
export const withoutWeekend = (save: HillSave): HillSave =>
  save.weekend ? { ...save, weekend: null, ended: [...save.ended.filter((id) => id !== save.weekend!.id), save.weekend.id].slice(-HILL_KEPT.ended) } : save;
