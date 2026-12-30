/**
 * Race A's circuit, car and time of day, new at every start (race-series.ts has its clock). A UTC day's 96 starts are
 * dealt from a shuffled deck of the scheduled races' pairs (race-rotation.ts RACE_PAIRS), so each comes up about once a
 * day: never the pair Race B or C is on that day, no circuit or car twice in a row, and none again within the hour
 * inside a day. One start in every two hours is at another time of day than the usual one.
 *
 * Worked out from the day alone, so the race's server, each split of it and the look ahead agree. A change to the list
 * of pairs deals the day it ships in again.
 *
 * No three.js, no DOM: only the Worker and the checks import this file.
 */
import trackIndex from "../../../public/tracks/index.json";
import type { VehicleModelId } from "../../types/f1";
import type { TimeOfDayId } from "../sim/weather";
import { pairsClash, RACE_PAIRS, rng, type RacePair } from "./race-rotation";
import { RACE_SERIES } from "./race-series";
import { canRace } from "./series-pairs";

/** The first start dealt like this: 31 December 2026, 00:00 UTC. Before it Race A had a pair a day and a qualifying board */
export const RACE_A_DEALT_FROM_MS = Date.UTC(2026, 11, 31);

const DAY_MS = 86_400_000;
const EVERY_MS = RACE_SERIES.a.everyMin * 60_000;
/** Race A's starts in a day */
export const RACE_A_STARTS = DAY_MS / EVERY_MS;
/** A circuit or a car comes up again this many starts later at the soonest (an hour) */
export const RACE_A_GAP = 4;
/** ... and the very same pair, on a day with fewer pairs than starts, this many */
export const RACE_A_PAIR_GAP = 24;
/** One start in this many is at another time of day */
export const RACE_A_SPECIAL_EVERY = 8;

/** The times of day a special start draws from */
export const RACE_A_SPECIAL_TIMES: readonly TimeOfDayId[] = ["dawn", "golden_hour", "dusk", "night"];
/** The cars without headlights (car-headlights.ts `carHasHeadlights`, which the Worker can't load; checked) */
export const CARS_WITHOUT_HEADLIGHTS: ReadonlySet<VehicleModelId> = new Set<VehicleModelId>([
  "lc26",
  "lc25",
  "f1-2007",
  "cat04",
  "mclaren-mp4-13",
  "fr35-2014",
  "legends-car",
]);
/** The circuits lit all the way round that race by day (circuit-night-lights.ts "floodlit"; checked) */
export const LIT_CIRCUITS: ReadonlySet<string> = new Set(["rwanda_official", "rwanda_official_short"]);
/** The circuits with a time of day of their own (a night race under lights): Race A keeps it */
const OWN_TIME: ReadonlySet<string> = new Set(trackIndex.filter((t) => "defaultTimeOfDay" in t && t.defaultTimeOfDay).map((t) => t.id));

/** A start's pair; `timeOfDay`: another time of day than the circuit's usual one */
export interface RaceADeal {
  pair: RacePair;
  timeOfDay?: TimeOfDayId;
}

const samePair = (a: RacePair, b: RacePair): boolean => a.trackId === b.trackId && a.vehicle === b.vehicle;

function shuffled<T>(items: readonly T[], next: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const seedOf = (day: number): number => Math.imul(day, 0x9e3779b1) ^ 0x3c6ef372;

/** `others`: the pairs Race B and C are on that day */
type OthersOf = (dayMs: number) => readonly RacePair[];

/** The day's pairs in the order of its first deck. The day opens on the first of them, whatever the day before ended on */
function deckOfDay(day: number, others: OthersOf): RacePair[] {
  const taken = others(day * DAY_MS);
  return shuffled(
    RACE_PAIRS.filter((p) => canRace(p) && !taken.some((t) => samePair(p, t))),
    rng(seedOf(day)),
  );
}

function dealDay(day: number, others: OthersOf): RaceADeal[] {
  const next = rng(seedOf(day) ^ 0x5bd1e995);
  const deck = deckOfDay(day, others);
  const hand = [...deck];
  while (hand.length < RACE_A_STARTS) hand.push(...shuffled(deck, next));
  hand.length = RACE_A_STARTS;
  // The next day's opening race stands after the last of this one
  hand.push(deckOfDay(day + 1, others)[0]);

  /** How many of the races round place `i` its pair can't be so near to */
  const clashesAt = (i: number): number => {
    let n = 0;
    for (let j = Math.max(0, i - RACE_A_PAIR_GAP + 1); j < Math.min(hand.length, i + RACE_A_PAIR_GAP); j++) {
      if (j !== i && (samePair(hand[i], hand[j]) || (Math.abs(i - j) < RACE_A_GAP && pairsClash(hand[i], hand[j])))) n++;
    }
    return n;
  };
  // A race too near one like it changes places with the first, from a drawn place on, that leaves fewer such pairs. The
  // opening race stays: the day before has made room for it
  for (let round = 0; round < 40; round++) {
    let bad = 0;
    for (let i = 1; i < RACE_A_STARTS; i++) {
      const here = clashesAt(i);
      if (here === 0) continue;
      bad++;
      const from = Math.floor(next() * RACE_A_STARTS);
      for (let k = 0; k < RACE_A_STARTS; k++) {
        const j = (from + k) % RACE_A_STARTS;
        if (j === 0 || j === i) continue;
        const before = here + clashesAt(j);
        [hand[i], hand[j]] = [hand[j], hand[i]];
        if (clashesAt(i) + clashesAt(j) < before) break;
        [hand[i], hand[j]] = [hand[j], hand[i]];
      }
    }
    if (bad === 0) break;
  }

  const out: RaceADeal[] = hand.slice(0, RACE_A_STARTS).map((pair) => ({ pair }));
  for (let from = 0; from < RACE_A_STARTS; from += RACE_A_SPECIAL_EVERY) {
    const at = Math.floor(next() * RACE_A_SPECIAL_EVERY);
    const draw = next();
    for (let k = 0; k < RACE_A_SPECIAL_EVERY; k++) {
      const start = out[from + ((at + k) % RACE_A_SPECIAL_EVERY)];
      if (OWN_TIME.has(start.pair.trackId)) continue;
      const dark = !CARS_WITHOUT_HEADLIGHTS.has(start.pair.vehicle) || LIT_CIRCUITS.has(start.pair.trackId);
      const times = dark ? RACE_A_SPECIAL_TIMES : RACE_A_SPECIAL_TIMES.filter((t) => t !== "night");
      start.timeOfDay = times[Math.floor(draw * times.length)];
      break;
    }
  }
  return out;
}

/** The last few days dealt */
const dealt = new Map<number, RaceADeal[]>();
const DAYS_KEPT = 4;

/** What Race A's start at `startsMs` is on */
export function raceADealAt(startsMs: number, others: OthersOf): RaceADeal {
  const day = Math.floor(startsMs / DAY_MS);
  let deal = dealt.get(day);
  if (!deal) {
    deal = dealDay(day, others);
    dealt.set(day, deal);
    if (dealt.size > DAYS_KEPT) dealt.delete(dealt.keys().next().value as number);
  }
  return deal[Math.floor((startsMs - day * DAY_MS) / EVERY_MS)];
}
