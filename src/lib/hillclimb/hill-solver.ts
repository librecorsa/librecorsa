/**
 * How long a car takes up a hill climb from a standing start: a point-mass run on the car's measured limits
 * (`GGV_TABLES`), with the road's slope, crests and banking, from rest in the start box to the finish line. As in the
 * game the car stands a few metres short of the start line and the clock starts as it crosses it (v4-lap-clock.ts).
 *
 *  1. The highest speed each corner allows, and before it the braking into it, as `planSpeeds` works them out for a lap.
 *     The course isn't a loop, so nothing beyond the finish slows the car (a run ends flat out) and nothing before the
 *     start feeds it speed
 *  2. One pass forward from rest: full throttle within what the corner leaves of the grip, against the climb
 *
 * These are the rivals' times and splits (pace.ts), and how much the weather and a green road cost each car. No car is
 * driven for them.
 */
import type { AiTrack } from "@/lib/sim/ai/ai-track";
import { pathGeometry } from "@/lib/sim/ai/ai-track";
import { CarLimits, G, GGV_TABLES } from "@/lib/sim/ai/ggv";
import type { TireCompound, VehicleModelId } from "@/types/f1";
import { recommendedCompound, WET_TYRE_TRAITS, wetGripFactor } from "@/lib/sim/wet-tyres";

/** The road's state on a run, as far as the time up the hill goes */
export interface HillRoad {
  /** Water on the racing line (mm) */
  waterMm: number;
  /** Grip of the rubber on it: 1 on a normally rubbered road, about 0.96 on a green one */
  rubber: number;
}

export const DRY_ROAD: Readonly<HillRoad> = { waterMm: 0, rubber: 1 };

/** What a car's grip is worth on this road, on the right tyre for it: 1 in the dry on slicks */
export function roadGrip(road: HillRoad, speedMs = 40, tyre: TireCompound = recommendedCompound(road.waterMm, "medium")): number {
  const traits = WET_TYRE_TRAITS[tyre];
  return Math.max(0.3, road.rubber * traits.dryGrip * wetGripFactor(traits, road.waterMm, speedMs));
}

export interface HillCourse {
  track: AiTrack;
  /** Line across the road per grid point (m, + right) */
  offsets: ArrayLike<number>;
  finishS: number;
  /** How far short of the start line the car stands (m) */
  runUpM: number;
  /** Where sectors 2 and 3 begin (m); null where the course has none */
  sectors: readonly [number, number] | null;
}

export interface HillRunPlan {
  /** Start line to finish line (s), as the game times it */
  timeS: number;
  /** Time at each sector line, from the start (s): the two intermediate splits */
  splitsS: [number, number] | null;
  /** Speed over the finish line (m/s) */
  finishMs: number;
  /** Time since the start line at every `stepM` metres of road from it (s), up to the step past the finish */
  clockS: Float32Array;
  stepM: number;
}

const COMBINED_EXP = 2;

const longShare = (aLatUsed: number, aLatMax: number) => {
  const r = Math.min(1, Math.abs(aLatUsed) / Math.max(1e-6, aLatMax));
  return Math.pow(Math.max(0, 1 - Math.pow(r, COMBINED_EXP)), 1 / COMBINED_EXP);
};

/** The run of a car with these limits */
export function solveHillRun(course: HillCourse, limits: CarLimits, road: HillRoad = DRY_ROAD): HillRunPlan {
  const { track, offsets, finishS, runUpM } = course;
  const grip = roadGrip(road);
  const lim = grip === 1 ? limits : new CarLimits(limits.table, limits.gripScale * grip);
  const { kappa, seg } = pathGeometry(track, offsets);
  const { ds, n } = track;
  // Grid steps from the one the car stands in to the one the finish line is in; those before the line wrap round
  const from = Math.floor(-runUpM / ds);
  const to = Math.ceil(finishS / ds);
  const at = (i: number) => ((i % n) + n) % n;
  const vTop = lim.topSpeedMs;
  const gEffAt = (k: number, v: number) => G * Math.cos(track.slope[k]) * Math.cos(track.bank[k]) + v * v * track.vcurv[k];
  const bankHelp = (k: number) => G * Math.sin(track.bank[k]) * Math.sign(kappa[k] || 1);

  /** The most speed at each step: the corner's, then what can still be braked off before the ones after it */
  const cap = new Float64Array(to - from + 1);
  for (let i = from; i <= to; i++) {
    const k = at(i);
    const bend = Math.abs(kappa[k]);
    let v = vTop;
    if (bend >= 1e-5) {
      let lo = 1;
      let hi = vTop;
      for (let it = 0; it < 26; it++) {
        const mid = 0.5 * (lo + hi);
        if (mid * mid * bend <= lim.lateral(mid, gEffAt(k, mid)) + bankHelp(k)) lo = mid;
        else hi = mid;
      }
      v = lo;
    }
    cap[i - from] = v;
  }
  for (let i = to - 1; i >= from; i--) {
    const vj = cap[i + 1 - from];
    const j = at(i + 1);
    const aLatMax = lim.lateral(vj, gEffAt(j, vj)) + bankHelp(j);
    const aBrake = lim.braking(vj, gEffAt(j, vj)) * longShare(vj * vj * kappa[j], aLatMax) + G * Math.sin(track.slope[at(i)]);
    cap[i - from] = Math.min(cap[i - from], Math.sqrt(vj * vj + 2 * Math.max(0.5, aBrake) * seg[at(i)]));
  }

  // Forward from rest, noting when each line is crossed
  const lines = [0, course.sectors?.[0] ?? NaN, course.sectors?.[1] ?? NaN, finishS];
  const crossed = lines.map(() => NaN);
  const marks = new Float64Array(to + 1);
  let finishMs = 0;
  let v = 0;
  let t = 0;
  for (let i = from; i < to; i++) {
    const k = at(i);
    // The step along the road, and how much of it is left for a car that stands part way along the first one
    const s0 = Math.max(i * ds, -runUpM);
    const s1 = (i + 1) * ds;
    const len = seg[k] * ((s1 - s0) / ds);
    const aLatMax = lim.lateral(v, gEffAt(k, v)) + bankHelp(k);
    // A car on a slope it can only just climb still creeps up it
    const a = Math.max(0.15, lim.traction(v) * longShare(v * v * kappa[k], aLatMax) - G * Math.sin(track.slope[k]));
    const next = Math.min(cap[i + 1 - from], Math.sqrt(v * v + 2 * a * len));
    const acc = (next * next - v * v) / (2 * len);
    /** Time from the step's start to `d` metres into it */
    const after = (d: number) => (2 * d) / Math.max(1e-3, v + Math.sqrt(Math.max(0, v * v + 2 * acc * d)));
    lines.forEach((line, q) => {
      if (Number.isNaN(crossed[q]) && line >= s0 && line <= s1) {
        const d = len * ((line - s0) / (s1 - s0));
        crossed[q] = t + (d > 0 ? after(d) : 0);
        if (q === 3) finishMs = Math.sqrt(Math.max(0, v * v + 2 * acc * d));
      }
    });
    t += after(len);
    if (i + 1 >= 0) marks[i + 1] = t;
    v = next;
  }
  const [start, first, second, finish] = crossed;
  return {
    timeS: finish - start,
    splitsS: Number.isFinite(first) && Number.isFinite(second) ? [first - start, second - start] : null,
    finishMs,
    clockS: Float32Array.from(marks, (m) => Math.max(0, m - start)),
    stepM: ds,
  };
}

/**
 * The clock of a run (ms) as it passed `s` metres of road, from its two splits and its time: between the lines it goes
 * as the car's calculated run does. Null before the start line or past the finish
 */
export function runClockMs(course: { finishS: number; sectors: readonly [number, number] | null }, plan: HillRunPlan, ms: number, splits: readonly [number | null, number | null], s: number): number | null {
  if (!(s >= 0) || s > course.finishS) return null;
  const at = (d: number) => {
    const x = Math.min(plan.clockS.length - 1, d / plan.stepM);
    const i = Math.min(plan.clockS.length - 2, Math.floor(x));
    return plan.clockS[i] + (plan.clockS[i + 1] - plan.clockS[i]) * (x - i);
  };
  const gates = course.sectors && splits[0] !== null && splits[1] !== null ? [0, course.sectors[0], course.sectors[1], course.finishS] : [0, course.finishS];
  const clock = gates.length === 4 ? [0, splits[0]!, splits[1]!, ms] : [0, ms];
  let k = 0;
  while (k < gates.length - 2 && s > gates[k + 1]) k++;
  const a = at(gates[k]);
  const span = at(gates[k + 1]) - a;
  return clock[k] + (clock[k + 1] - clock[k]) * (span > 0 ? Math.min(1, (at(s) - a) / span) : 0);
}

/** The times of any car up one hill, each solved once per road state */
export class HillTimes {
  private readonly solved = new Map<string, HillRunPlan>();

  constructor(readonly course: HillCourse, private readonly offsetsFor?: (physics: VehicleModelId) => ArrayLike<number> | null) {}

  plan(physics: VehicleModelId, road: HillRoad = DRY_ROAD): HillRunPlan {
    const key = `${physics}|${road.waterMm.toFixed(2)}|${road.rubber.toFixed(3)}`;
    const known = this.solved.get(key);
    if (known) return known;
    const offsets = this.offsetsFor?.(physics) ?? this.course.offsets;
    const plan = solveHillRun({ ...this.course, offsets }, new CarLimits(GGV_TABLES[physics] ?? GGV_TABLES["f12026-car"], 1), road);
    this.solved.set(key, plan);
    return plan;
  }

  /** What this road costs the car: its time on it over its time in the dry */
  roadFactor(physics: VehicleModelId, road: HillRoad): number {
    return this.plan(physics, road).timeS / this.plan(physics).timeS;
  }
}
