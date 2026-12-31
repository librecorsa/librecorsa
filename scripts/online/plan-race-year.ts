/**
 * Writes the year's calendar of Race A, B and C (src/lib/net/race-year-2027.ts): the real race weekends first
 * (race-weekends-2027.ts), then every other day and week from the pairs that race, the ones that waited longest first.
 * The same seed writes the same year. Never run it again over a year that has begun: a day's qualifying board belongs to
 * the pair it began with. For the next year, copy the two files, change the dates and add a calendar
 * (series-rotation.ts CALENDARS).
 *
 *   npx tsx scripts/online/plan-race-year.ts [--seed 1] [--tries 200] [--write]
 *
 * Held to (and checked again by verify-race-series.ts): no circuit and no car on two of the three races of a day, none
 * of Race A's or B's on it again the next day, Race C on neither for three weeks, and all of it both with and without
 * the circuits that aren't in the game yet.
 */
import { writeFileSync } from "node:fs";
import { MIN_RACE_LAPS, RACE_PAIRS, SLOW_PACE, venueOf, type RacePair } from "../../src/lib/net/race-rotation";
import { RACE_SERIES, SERIES_FROM_MS } from "../../src/lib/net/race-series";
import { canRace, LONG_PAIRS, pairNamed, SERIES_PAIRS, SPRINT_PAIRS } from "../../src/lib/net/series-pairs";
import { RACE_WEEKENDS_2027 } from "./race-weekends-2027";

const argv = process.argv.slice(2);
const option = (name: string, fallback: number) => Number(argv[argv.indexOf(`--${name}`) + 1] || fallback);
const seed = argv.includes("--seed") ? option("seed", 1) : 1;
const tries = argv.includes("--tries") ? option("tries", 200) : 200;

const DAY_MS = 86_400_000;
const DAYS = 364;
const WEEKS = DAYS / 7;
const dayOf = (iso: string): number => Math.round((Date.parse(`${iso}T00:00:00Z`) - SERIES_FROM_MS) / DAY_MS);

/** One seat of the calendar: its pair, and the one that stands in until its circuit is in the game */
interface Slot {
  text: string;
  pairs: readonly RacePair[];
}
const slot = (text: string): Slot => ({ text, pairs: text.split(" | ").map(pairNamed) });
const clash = (x: Slot | undefined, y: Slot | undefined): boolean =>
  !!x && !!y && x.pairs.some((p) => y.pairs.some((q) => venueOf(p.trackId) === venueOf(q.trackId) || p.vehicle === q.vehicle));

const textOf = (p: RacePair): string => `${p.trackId} ${p.car ?? p.vehicle}`;
/** Race A takes any pair of three laps or more that a slow driver finishes in time */
const sprint = [...RACE_PAIRS, ...SERIES_PAIRS]
  .filter((p) => Math.floor((RACE_SERIES.a.busyMin * 60) / (p.lapS * SLOW_PACE)) > MIN_RACE_LAPS && canRace(p))
  .map((p) => slot(textOf(p)));
const middle = SPRINT_PAIRS.map(slot);
const long = LONG_PAIRS.map(slot);

/** Cars most people know: Race A's and B's on a Saturday and a Sunday */
const WEEKEND_CARS = new Set(["lc26", "lc25", "f1-2007", "amg-gt3", "bmw-m6-gt3", "lc-gt3", "porsche-911-rsr", "ferrari-488-gte", "aston-vantage-gte", "lc-lmdh", "oreca-07", "vanwall-680", "audi-r8-hit", "nissan-gtr-gt1", "zonda-c12r"]);

const fixed = { a: new Map<number, Slot>(), b: new Map<number, Slot>(), c: new Map<number, Slot>() };
for (const w of RACE_WEEKENDS_2027) {
  for (const id of ["a", "b"] as const) for (const [date, text] of Object.entries(w[id] ?? {})) fixed[id].set(dayOf(date), slot(text));
  if (w.c) fixed.c.set(Math.floor(dayOf(w.days[0]) / 7), slot(w.c));
}

function random(from: number): () => number {
  let s = from;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How long ago (or how soon, for a day already given) `same` was last true on a list, at most `most` */
function gap(list: (Slot | undefined)[], at: number, same: (s: Slot) => boolean, most: number): number {
  for (let k = 1; k < most; k++) if ([list[at - k], list[at + k]].some((s) => s && same(s))) return k;
  return most;
}

function plan(rnd: () => number): { a: Slot[]; b: Slot[]; c: Slot[]; score: number } | null {
  const c: (Slot | undefined)[] = Array.from({ length: WEEKS }, (_, w) => fixed.c.get(w));
  const a: (Slot | undefined)[] = Array.from({ length: DAYS }, (_, d) => fixed.a.get(d));
  const b: (Slot | undefined)[] = Array.from({ length: DAYS }, (_, d) => fixed.b.get(d));
  let score = 0;
  const pick = (pool: Slot[], list: (Slot | undefined)[], at: number, ok: (s: Slot) => boolean, far: { pair: number; car: number; venue: number }, liked: (s: Slot) => number): Slot | null => {
    let best: Slot | null = null;
    let most = -Infinity;
    for (const s of pool) {
      if (!ok(s)) continue;
      const [p] = s.pairs;
      const used = list.filter((x) => x?.text === s.text).length;
      const v =
        gap(list, at, (x) => x.text === s.text, far.pair) / far.pair +
        0.6 * (gap(list, at, (x) => x.pairs[0].vehicle === p.vehicle, far.car) / far.car) +
        0.6 * (gap(list, at, (x) => venueOf(x.pairs[0].trackId) === venueOf(p.trackId), far.venue) / far.venue) -
        0.35 * used + liked(s) + 0.25 * rnd();
      if (v > most) [best, most] = [s, v];
    }
    return best;
  };
  for (let w = 0; w < WEEKS; w++) {
    if (c[w]) continue;
    const days = Array.from({ length: 7 }, (_, i) => w * 7 + i);
    const s = pick(long, c, w, (x) => days.every((d) => !clash(x, a[d]) && !clash(x, b[d])) && [1, 2].every((k) => !clash(x, c[w - k]) && !clash(x, c[w + k])), { pair: 26, car: 6, venue: 8 }, () => 0);
    if (!s) return null;
    c[w] = s;
  }
  for (let d = 0; d < DAYS; d++) {
    const week = c[Math.floor(d / 7)];
    const weekend = d % 7 >= 5;
    const liked = (s: Slot) => (weekend ? (WEEKEND_CARS.has(s.pairs[0].vehicle) ? 0 : -1.5) : 0);
    const free = (list: (Slot | undefined)[], other: Slot | undefined) => (s: Slot) =>
      !clash(s, week) && !clash(s, other) && !clash(s, list[(d + DAYS - 1) % DAYS]) && !clash(s, list[(d + 1) % DAYS]);
    // B first: it has the fewer pairs
    b[d] ??= pick(middle, b, d, free(b, a[d]), { pair: 45, car: 8, venue: 8 }, (s) => liked(s) - ([-6, -5, -4, -3, -2, -1, 1, 2, 3, 4, 5, 6].some((k) => a[d + k]?.text === s.text) ? 0.8 : 0)) ?? undefined;
    if (!b[d]) return null;
    // Nor what B had or has within a week of it, and rather not its circuit or car the day before or after
    const near = (s: Slot) => ([-1, 1].some((k) => clash(b[d + k], s)) ? 0.4 : 0) + ([-6, -5, -4, -3, -2, -1, 1, 2, 3, 4, 5, 6].some((k) => b[d + k]?.text === s.text) ? 0.8 : 0);
    a[d] ??= pick(sprint, a, d, free(a, b[d]), { pair: 75, car: 9, venue: 7 }, (s) => liked(s) - near(s)) ?? undefined;
    if (!a[d]) return null;
  }
  // The year with the longest waits: every pair's shortest wait on its race, summed
  for (const [list, most] of [[a, 75], [b, 45], [c, 26]] as const) list.forEach((s, i) => { const g = gap(list as Slot[], i, (x) => x.text === s!.text, most) / most; score -= (1 - g) ** 2 / list.length; });
  return { a: a as Slot[], b: b as Slot[], c: c as Slot[], score };
}

let best: ReturnType<typeof plan> = null;
for (let i = 0; i < tries; i++) {
  const p = plan(random(seed * 1000 + i));
  if (p && (!best || p.score > best.score)) best = p;
}
if (!best) throw new Error("No year keeps every rule: look at the weekends' pairs first");

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const lines = best.c.map((c, w) => {
  const monday = SERIES_FROM_MS + w * 7 * DAY_MS;
  const date = new Date(monday);
  const events = RACE_WEEKENDS_2027.filter((e) => Math.floor(dayOf(e.days[0]) / 7) === w).map((e) => e.event);
  const days = (list: Slot[]) => `[${list.slice(w * 7, w * 7 + 7).map((s) => JSON.stringify(s.text)).join(", ")}]`;
  return `  // ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}${events.length ? `. ${events.join("; ")}` : ""}\n  {\n    a: ${days(best!.a)},\n    b: ${days(best!.b)},\n    c: ${JSON.stringify(c.text)},\n  },`;
});
const count = (list: Slot[]) => {
  const n = new Map<string, number>();
  for (const s of list) n.set(s.text, (n.get(s.text) ?? 0) + 1);
  return [...n].sort((x, y) => y[1] - x[1]);
};
for (const id of ["a", "b", "c"] as const) {
  const n = count(best[id]);
  console.log(`${id.toUpperCase()}: ${n.length} pairs, ${n[0][1]} times at most (${n[0][0]}), ${n[n.length - 1][1]} at least (${n[n.length - 1][0]})`);
}
console.log(`score ${best.score.toFixed(4)}`);
if (argv.includes("--write")) {
  writeFileSync(
    "src/lib/net/race-year-2027.ts",
    `/**
 * Race A, B and C from Monday 4 January 2027, 52 weeks, written by scripts/online/plan-race-year.ts: the real race
 * weekends (scripts/online/race-weekends-2027.ts) in the nearest car, every other day from all the pairs that race. A
 * circuit and a car each ("monaco lc26", series-pairs.ts); after a bar the pair that races while the circuit isn't in
 * the game or is on hold. Never edit a week that has begun.
 *
 * Plain data, no imports: only the Worker and the checks read it (series-rotation.ts).
 */
export interface RaceWeek {
  /** Monday to Sunday */
  a: readonly string[];
  b: readonly string[];
  /** The whole week */
  c: string;
}

export const RACE_YEAR_2027: readonly RaceWeek[] = [
${lines.join("\n")}
];
`,
  );
}
