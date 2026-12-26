/**
 * Layer 3 of the race AI: pit strategy.
 *
 *  - Refuelling eras (`rules.refuellingAllowed`): the start load and a 1- or 2-stop plan that balances the lap time
 *    the fuel's weight costs against the time lost in the pit lane (plus the refuelling time at the box).
 *  - No refuelling: a full tank from the start, stops set by tyre life / the two-compound rule, and lap-by-lap
 *    undercut / overcut calls from the real tyre degradation and the traffic ahead.
 *  - Team-mates never lock into a double stack: the second car holds a lap (unless its tyres are critical) and
 *    planned windows are staggered.
 *
 * Pure TypeScript: no three.js, React, WebGL or src/lib imports. Deterministic (no randomness inside).
 */

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Lap-time cost of carrying fuel (s per kg per lap): the classic ~0.03 s/kg figure of the refuelling era */
export const DEFAULT_FUEL_WEIGHT_COST_S_PER_KG_LAP = 0.03;
/** Fuel rig flow (kg/s): ~12 l/s rigs of 2004-2009 at ~0.75 kg/l */
export const DEFAULT_REFUEL_RATE_KG_S = 9;
/** A tyre change alone (s) */
export const DEFAULT_TYRE_CHANGE_S = 3;

export interface StrategyCandidate {
  stops: number;
  stopLaps: number[];
  /** Fuel loaded for each stint (kg); [0] is the start load. Empty for no-refuel plans except the start load */
  stintFuelKg: number[];
  totalCostS: number;
  feasible: boolean;
}

export interface PitStrategyPlan {
  refuelling: boolean;
  stops: number;
  /** Laps (1-based lap numbers) at whose start the car is called in */
  stopLaps: number[];
  startFuelKg: number;
  /** Fuel to load at each stop (refuelling eras); empty otherwise */
  refuelKg: number[];
  candidates: StrategyCandidate[];
}

export interface RefuelStrategyInput {
  raceLaps: number;
  fuelPerLapKg: number;
  tankCapacityKg: number;
  /** Time lost driving through the lane against staying out (s) */
  pitLaneLossS: number;
  fuelWeightCostSPerKgLap?: number;
  refuelRateKgPerS?: number;
  tyreChangeS?: number;
  /** Laps a tyre lasts before the cliff */
  tyreLifeLaps: number;
  /** Extra lap time per lap of tyre age (s) */
  tyreDegSPerLap: number;
  reserveLaps?: number;
  minStops?: number;
  maxStops?: number;
}

/** Even split of `laps` into `n` stints (earlier stints get the remainder: lighter last stint) */
function stintLengths(laps: number, n: number): number[] {
  const base = Math.floor(laps / n);
  const rem = laps - base * n;
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(base + (i < rem ? 1 : 0));
  return out;
}

function stopLapsFromStints(stints: number[]): number[] {
  const out: number[] = [];
  let lap = 0;
  for (let i = 0; i < stints.length - 1; i++) {
    lap += stints[i];
    // The car comes in at the end of lap `lap`, i.e. called at the start of lap `lap` (it pits as it completes it)
    out.push(lap);
  }
  return out;
}

/** Tyre degradation cost of a stint of `n` laps: Σ age × deg */
function degCostS(n: number, degSPerLap: number): number {
  return (degSPerLap * n * (n - 1)) / 2;
}

/**
 * Chooses 1 or 2 stops (or `minStops..maxStops`) for a refuelling race: each candidate's cost is the pit lane loss,
 * the stationary time (the longer of the tyre change and the refuel), the weight of the fuel carried lap by lap and the
 * tyre degradation of each stint. Ties go to fewer stops.
 */
export function planRefuelStrategy(input: RefuelStrategyInput): PitStrategyPlan {
  const laps = Math.max(1, Math.floor(input.raceLaps));
  const kgLap = Math.max(0.1, input.fuelPerLapKg);
  const wCost = input.fuelWeightCostSPerKgLap ?? DEFAULT_FUEL_WEIGHT_COST_S_PER_KG_LAP;
  const rate = input.refuelRateKgPerS ?? DEFAULT_REFUEL_RATE_KG_S;
  const tyreS = input.tyreChangeS ?? DEFAULT_TYRE_CHANGE_S;
  const reserve = input.reserveLaps ?? 1.2;
  const minStops = clamp(Math.floor(input.minStops ?? 1), 0, 3);
  const maxStops = clamp(Math.floor(input.maxStops ?? 2), minStops, 3);
  const candidates: StrategyCandidate[] = [];
  for (let stops = minStops; stops <= maxStops; stops++) {
    const n = stops + 1;
    if (n > laps) break;
    const stints = stintLengths(laps, n);
    const stintFuelKg = stints.map((s) => Number((kgLap * (s + reserve)).toFixed(2)));
    let cost = 0;
    let feasible = true;
    stints.forEach((s, i) => {
      if (stintFuelKg[i] > input.tankCapacityKg + 1e-9) feasible = false;
      if (s > input.tyreLifeLaps) {
        // Over the cliff: heavy penalty per lap beyond life
        cost += (s - input.tyreLifeLaps) * 2.5;
      }
      // Fuel carried: the mean load over each lap of the stint
      for (let l = 0; l < s; l++) cost += (stintFuelKg[i] - kgLap * (l + 0.5)) * wCost;
      cost += degCostS(s, input.tyreDegSPerLap);
      if (i > 0) cost += input.pitLaneLossS + Math.max(tyreS, stintFuelKg[i] / rate);
    });
    candidates.push({ stops, stopLaps: stopLapsFromStints(stints), stintFuelKg, totalCostS: Number(cost.toFixed(3)), feasible });
  }
  const pool = candidates.filter((c) => c.feasible);
  const pick = (pool.length ? pool : candidates).reduce((best, c) => (c.totalCostS < best.totalCostS - 1e-9 ? c : best));
  return {
    refuelling: true,
    stops: pick.stops,
    stopLaps: pick.stopLaps,
    startFuelKg: pick.stintFuelKg[0],
    refuelKg: pick.stintFuelKg.slice(1),
    candidates,
  };
}

export interface NoRefuelStrategyInput {
  raceLaps: number;
  fuelPerLapKg: number;
  tankCapacityKg: number;
  pitLaneLossS: number;
  tyreLifeLaps: number;
  tyreDegSPerLap: number;
  /** Two dry compounds must be used: at least one stop */
  twoCompoundRule: boolean;
  reserveLaps?: number;
  maxStops?: number;
}

/**
 * No refuelling: the car starts with the race's fuel (capped by the tank) and stops only for tyres. The number of
 * stops is the cheapest of pit loss against the degradation (and cliff) of longer stints, at least one under the
 * two-compound rule.
 */
export function planNoRefuelStrategy(input: NoRefuelStrategyInput): PitStrategyPlan {
  const laps = Math.max(1, Math.floor(input.raceLaps));
  const reserve = input.reserveLaps ?? 1;
  const startFuelKg = Number(Math.min(input.tankCapacityKg, Math.max(0.1, input.fuelPerLapKg) * (laps + reserve)).toFixed(2));
  const minStops = input.twoCompoundRule && laps >= 3 ? 1 : 0;
  const maxStops = clamp(Math.floor(input.maxStops ?? 2), minStops, 3);
  const candidates: StrategyCandidate[] = [];
  for (let stops = minStops; stops <= maxStops; stops++) {
    const n = stops + 1;
    if (n > laps) break;
    const stints = stintLengths(laps, n);
    let cost = stops * input.pitLaneLossS;
    for (const s of stints) {
      cost += degCostS(s, input.tyreDegSPerLap);
      if (s > input.tyreLifeLaps) cost += (s - input.tyreLifeLaps) * 2.5;
    }
    candidates.push({ stops, stopLaps: stopLapsFromStints(stints), stintFuelKg: [startFuelKg], totalCostS: Number(cost.toFixed(3)), feasible: true });
  }
  const pick = candidates.reduce((best, c) => (c.totalCostS < best.totalCostS - 1e-9 ? c : best));
  return { refuelling: false, stops: pick.stops, stopLaps: pick.stopLaps, startFuelKg, refuelKg: [], candidates };
}

export type StintCall = 'UNDERCUT' | 'OVERCUT' | 'STAY';

export interface UndercutContext {
  /** The lap about to start (1-based) */
  lap: number;
  /** The planned stop lap for this stint (null: none planned) */
  plannedStopLap: number | null;
  lapsLeft: number;
  /** Gap to the car ahead (s), null when clear */
  gapAheadS: number | null;
  /** The car ahead is itself held up (within 1 s of the car in front of it) */
  aheadInTraffic: boolean;
  /** Tyre age of the car ahead and ours (laps) */
  aheadTyreAgeLaps: number;
  myTyreAgeLaps: number;
  /** Our most worn band share of its cliff */
  myWearToCliff: number;
  /** Lap time lost per lap of tyre age (s) */
  tyreDegSPerLap: number;
  /** The car ahead pitted within the last lap */
  aheadJustPitted: boolean;
}

/**
 * Undercut / overcut call at a lap start inside the stop window (planned ± 2 laps):
 *  - UNDERCUT: within 2.5 s of a car on older tyres or stuck in traffic, and two laps on fresh tyres gain more than the
 *    gap → stop now, up to 2 laps early.
 *  - OVERCUT: the car ahead has just pitted and our tyres still have life → stay out up to 2 laps in clean air.
 *  - STAY: keep the plan.
 */
export function evaluateUndercut(ctx: UndercutContext): StintCall {
  if (ctx.plannedStopLap === null || ctx.lapsLeft <= 2) return 'STAY';
  const toPlan = ctx.plannedStopLap - ctx.lap;
  const freshGainPerLap = Math.max(0.05, ctx.tyreDegSPerLap * Math.max(1, ctx.myTyreAgeLaps));
  if (toPlan >= 1 && toPlan <= 2 && ctx.gapAheadS !== null && ctx.gapAheadS < 2.5) {
    const olderAhead = ctx.aheadTyreAgeLaps >= ctx.myTyreAgeLaps;
    const gain = 2 * freshGainPerLap + (ctx.aheadInTraffic ? 0.6 : 0);
    if ((olderAhead || ctx.aheadInTraffic) && gain >= ctx.gapAheadS + 0.2) return 'UNDERCUT';
  }
  if (toPlan <= 0 && toPlan >= -1 && ctx.aheadJustPitted && ctx.myWearToCliff < 0.85) return 'OVERCUT';
  return 'STAY';
}

// ---------------------------------------------------------------------------------------------------------------
// Team double-stack prevention
// ---------------------------------------------------------------------------------------------------------------

/** Tyre wear share of the cliff from which a stop can no longer wait */
export const TYRE_CRITICAL_WEAR = 1.08;

/**
 * Per-race scheduler of team stop calls. The first car of a team to call a stop on a lap gets it; the team-mate calling
 * the same lap is held one lap unless its tyres (or fuel) are critical, in which case the double stack is accepted.
 */
export class TeamPitScheduler {
  private readonly byTeamLap = new Map<string, string>();
  holds = 0;
  doubleStacks = 0;

  /** Whether `code` may stop on `lap` now. Records the grant. */
  request(teamId: string, code: string, lap: number, critical: boolean): boolean {
    const key = `${teamId}#${lap}`;
    const holder = this.byTeamLap.get(key);
    if (holder === undefined || holder === code) {
      this.byTeamLap.set(key, code);
      return true;
    }
    if (critical) {
      this.doubleStacks++;
      return true;
    }
    this.holds++;
    return false;
  }

  reset(): void {
    this.byTeamLap.clear();
    this.holds = 0;
    this.doubleStacks = 0;
  }
}

/**
 * Staggers planned stop laps between team-mates before the race: where the second car of a team would stop on the
 * same lap as the first, it moves one lap later (or earlier when that would be the last lap). Input order decides
 * who is "first" (pass the higher-placed car first). Returns new arrays; inputs are not mutated.
 */
export function staggerTeamStopLaps<T extends { code: string; teamId: string; stopLaps: readonly number[] }>(
  plans: readonly T[],
  raceLaps: number,
): Map<string, number[]> {
  const minLap = raceLaps >= 4 ? 2 : 1;
  const maxLap = Math.max(minLap, raceLaps - 1);
  const taken = new Map<string, Set<number>>();
  const out = new Map<string, number[]>();
  for (const p of plans) {
    const set = taken.get(p.teamId) ?? new Set<number>();
    const laps: number[] = [];
    for (const lap0 of p.stopLaps) {
      let lap = clamp(lap0, minLap, maxLap);
      if (set.has(lap)) {
        if (lap + 1 <= maxLap && !set.has(lap + 1)) {
          lap = lap + 1;
        } else if (lap - 1 >= minLap && !set.has(lap - 1)) {
          lap = lap - 1;
        } else {
          let free: number | null = null;
          for (let candidate = minLap; candidate <= maxLap; candidate++) {
            if (!set.has(candidate)) {
              free = candidate;
              break;
            }
          }
          lap = free ?? clamp(lap, minLap, maxLap);
        }
      }
      laps.push(lap);
      set.add(lap);
    }
    taken.set(p.teamId, set);
    out.set(p.code, laps.sort((a, b) => a - b));
  }
  return out;
}
