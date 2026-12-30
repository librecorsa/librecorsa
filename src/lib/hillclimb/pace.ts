/**
 * How quick the rivals of a hill climb weekend are. Their runs are worked out, never driven: a time up the hill and its
 * splits, on the same road the player's run is on.
 *
 * Two ways to set it:
 *
 *  - Adaptive (the default): the field is built round the player's own pace. The best rival is ADAPTIVE_LEAD quicker than
 *    the player's best run, the eighth ADAPTIVE_SPREAD behind that rival. The player's best run is the quickest of the
 *    weekend so far and of their record in that car, so holding back on Friday gains next to nothing, and more running can
 *    only make the rivals quicker
 *  - Fixed: the skill slider. At its top each car's best rival is as quick as the quickest clean lap players have driven
 *    in it (reference-times.ts), and slower by `skillGap` below that
 *
 * No React, DOM or three.js.
 */
import { CAR_META_BY_ID, type BuiltInCarId } from "@/lib/cars/car-names";
import { gaussian, seededRng } from "@/lib/sim/ai-tuning";
import type { VehicleModelId } from "@/types/f1";
import type { HillRoad, HillRunPlan } from "./hill-solver";
import type { FieldDriver } from "./rivals";

export const ADAPTIVE_LEAD = 0.005;
export const ADAPTIVE_SPREAD = 0.025;
/** The shootout's last place, in rank among a batch's rivals (0 the best) */
const EIGHTH = 7;

/**
 * Run to run, a rival's time moves this much (σ, share of the time), more or less with their consistency. One shot up a
 * hill goes wrong more easily than it goes well: the slow side is LOSS_SKEW times as long
 */
const RUN_SIGMA = 0.0038;
const LOSS_SKEW = 1.6;

/** Pace read off another road (a dry Friday, a wet Sunday) or another car is a guess: the rivals get this much slower */
export const GUESS_SLACK = 0.012;

/** How far the best rival of the fixed field is off the quickest lap in their car, by skill (0 Rookie … 100 Alien) */
export function skillGap(skill: number): number {
  const s = Math.min(100, Math.max(0, Number.isFinite(skill) ? skill : 0));
  return 0.12 * Math.pow(1 - s / 100, 1.25);
}
/** … and how far their field is spread out, best to slowest */
const fixedSpread = (skill: number) => 0.035 + 0.05 * (1 - Math.min(100, Math.max(0, skill)) / 100);

/**
 * How a run ended. Without a time: all four wheels off (`invalid`), a barrier touched (`wall`), taken back by a
 * flashback (`rewind`, practice only), away before the green, out on the way, or left
 */
export type HillRunStatus = "clean" | "invalid" | "wall" | "rewind" | "jump" | "dnf" | "quit";

export interface HillRun {
  status: HillRunStatus;
  /** Start to finish (ms), also of a run that didn't count; null: it never got to the finish */
  ms: number | null;
  /** Time at the two intermediate lines (ms from the start); null where it didn't get there */
  splits: [number | null, number | null];
}

/** The run's time where it counts for the result, else null */
export const runMs = (run: HillRun | null | undefined): number | null => (run?.status === "clean" ? run.ms : null);

/** The better of two times, either of which may be missing */
export const betterMs = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b));

/** What the pace of a hill is worked out from. A caller has one per hill (hill-context.ts) */
export interface HillPace {
  /** The quickest a car goes up the hill in the dry (ms): players' best, or worked out */
  referenceMs(physics: VehicleModelId): number;
  /** The car's run on this road (its splits, as shares of the time) */
  plan(physics: VehicleModelId, road: HillRoad): HillRunPlan;
  /** What this road costs the car: 1 in the dry */
  roadFactor(physics: VehicleModelId, road: HillRoad): number;
}

/** A clean time by the player */
export interface PlayerTime {
  physics: VehicleModelId;
  ms: number;
  road: HillRoad;
}

const wet = (road: HillRoad) => road.waterMm > 0;

/**
 * The player's best in a car as a dry time, or null without one. A run on the other kind of road (dry for wet) is a
 * guess, GUESS_SLACK slower; one more run never makes it slower, so a run held back is worth no more than that
 */
export function dryBest(pace: HillPace, times: readonly PlayerTime[], physics: VehicleModelId, road: HillRoad): number | null {
  const own = times.filter((t) => t.physics === physics);
  const dry = (t: PlayerTime) => (t.ms / pace.roadFactor(t.physics, t.road)) * (wet(t.road) === wet(road) ? 1 : 1 + GUESS_SLACK);
  return own.length ? Math.min(...own.map(dry)) : null;
}

/**
 * How far off the quickest laps the player drives (1: as quick, and never quicker), in the car they drive best; null
 * without a time in any. It stands in for their pace in a car they haven't driven: the best and not the average, or a
 * slow run in one car would slow the rivals of the next
 */
export function paceRatio(pace: HillPace, times: readonly PlayerTime[], road: HillRoad): number | null {
  const cars = [...new Set(times.map((t) => t.physics))];
  if (!cars.length) return null;
  return Math.max(1, Math.min(...cars.map((c) => dryBest(pace, times, c, road)! / pace.referenceMs(c))));
}

/** The dry time the rivals in a batch are measured against: the player's, or what it would be; null: nothing known yet */
export function playerTarget(pace: HillPace, times: readonly PlayerTime[], physics: VehicleModelId, road: HillRoad): number | null {
  const own = dryBest(pace, times, physics, road);
  if (own !== null) return own;
  const ratio = paceRatio(pace, times, road);
  return ratio === null ? null : pace.referenceMs(physics) * ratio * (1 + GUESS_SLACK);
}

export interface RivalPace {
  car: BuiltInCarId;
  /** What this rival is good for in the dry (ms) */
  dryMs: number;
}

/**
 * The car a rival takes to do `ms`: one that can (its best is no slower), and of those the ones it takes the most
 * driving in, dealt round so a field isn't all one car. The quickest car of the batch when none can
 */
function carFor(pace: HillPace, cars: readonly BuiltInCarId[], ms: number, turn: number): BuiltInCarId {
  const ref = (c: BuiltInCarId) => pace.referenceMs(CAR_META_BY_ID[c].physics);
  const can = cars.filter((c) => ref(c) <= ms * 1.002).sort((a, b) => ref(b) - ref(a));
  if (!can.length) return [...cars].sort((a, b) => ref(a) - ref(b))[0];
  const near = can.slice(0, Math.max(3, Math.ceil(can.length / 2)));
  return near[turn % near.length];
}

/**
 * The rivals of a batch built round a dry time (the player's): who does what, in the drivers' order. `keep`: the cars
 * they entered in on Saturday, which they stay in however the pace moves
 */
export function adaptiveField(
  pace: HillPace,
  field: readonly FieldDriver[],
  cars: readonly BuiltInCarId[],
  playerMs: number,
  keep?: readonly BuiltInCarId[],
): RivalPace[] {
  const forms = field.map((f) => f.form).sort((a, b) => a - b);
  const first = forms[0];
  const eighth = forms[Math.min(EIGHTH, forms.length - 1)];
  const best = playerMs * (1 - ADAPTIVE_LEAD);
  return field.map((f, i) => {
    const u = eighth > first ? (f.form - first) / (eighth - first) : 0;
    const dryMs = best * (1 + ADAPTIVE_SPREAD * u);
    return { car: keep?.[i] ?? carFor(pace, cars, dryMs, i), dryMs };
  });
}

/** The rivals of a batch at a fixed skill: the cars dealt round, each driver as far off the best lap in theirs as they are good */
export function fixedField(
  pace: HillPace,
  field: readonly FieldDriver[],
  cars: readonly BuiltInCarId[],
  skill: number,
  keep?: readonly BuiltInCarId[],
): RivalPace[] {
  const first = Math.min(...field.map((f) => f.form));
  // The best drivers have the quickest cars more often than not
  const byForm = field.map((_, i) => i).sort((a, b) => field[a].form - field[b].form);
  const ref = (c: BuiltInCarId) => pace.referenceMs(CAR_META_BY_ID[c].physics);
  const byPace = [...cars].sort((a, b) => ref(a) - ref(b));
  const out: RivalPace[] = new Array(field.length);
  byForm.forEach((i, k) => {
    const car = keep?.[i] ?? byPace[k % byPace.length];
    out[i] = { car, dryMs: ref(car) * (1 + skillGap(skill) + (field[i].form - first) * fixedSpread(skill)) };
  });
  return out;
}

/** Share of the rivals' runs that end in the bales, and that are taken off them for leaving the road */
const LOST = { quali: { dnf: 0.02, invalid: 0.04 }, final: { dnf: 0.05, invalid: 0.015 } } as const;
const WET_LOST = 1.7;

/** One run of a rival on this road */
export function rivalRun(
  pace: HillPace,
  rival: RivalPace,
  consistency: number,
  road: HillRoad,
  session: "quali" | "final",
  seed: number,
): HillRun {
  const rng = seededRng(seed);
  const physics = CAR_META_BY_ID[rival.car].physics;
  const luck = Math.max(-1.6, Math.min(2.4, gaussian(rng)));
  const g = luck > 0 ? luck * LOSS_SKEW : luck;
  const total = rival.dryMs * pace.roadFactor(physics, road) * (1 + RUN_SIGMA * (1 - 4 * consistency) * g);
  const plan = pace.plan(physics, road);
  const shares = plan.splitsS ? plan.splitsS.map((s) => s / plan.timeS) : [1 / 3, 2 / 3];
  // A sector won here is lost there: the line at each split moves by a few hundredths
  const at = shares.map((u) => Math.round(total * (u + 0.0025 * Math.max(-2, Math.min(2, gaussian(rng))))));
  const k = wet(road) ? WET_LOST : 1;
  const x = rng();
  const lost = LOST[session];
  if (x < lost.dnf * k) {
    // Where the run ended: before the first line, the second or the finish
    const lines = Math.floor(rng() * 3);
    return { status: "dnf", ms: null, splits: [lines > 0 ? at[0] : null, lines > 1 ? at[1] : null] };
  }
  const status = x < (lost.dnf + lost.invalid) * k ? "invalid" : "clean";
  return { status, ms: Math.round(total), splits: [at[0], at[1]] };
}
