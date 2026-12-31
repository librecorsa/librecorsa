/**
 * The target times of a weekly time trial: Gold within 3 % of the week's fastest lap, Silver within 5 %, Bronze within
 * 10 %. They follow the fastest lap on the board, so nothing is stored: a faster lap moves them, a lap taken off the
 * board moves them back, and once the week has ended and its board takes no more laps they stand. The medals of the
 * three fastest drivers (awards) are another thing: anybody can reach a target.
 *
 * No three.js, no DOM: the Worker imports this file.
 */
export type TrialTarget = "gold" | "silver" | "bronze";

/** Best first */
export const TRIAL_TARGETS: readonly { id: TrialTarget; over: number }[] = [
  { id: "gold", over: 0.03 },
  { id: "silver", over: 0.05 },
  { id: "bronze", over: 0.1 },
];

/** The slowest lap (ms) that still makes a target, on a board whose fastest lap is `fastestMs` */
export function targetMs(target: TrialTarget, fastestMs: number): number {
  const { over } = TRIAL_TARGETS.find((t) => t.id === target)!;
  return Math.floor(fastestMs * (1 + over) + 1e-6);
}

/** The best target a lap makes; null for none (or no board yet) */
export function targetReached(lapMs: number | null, fastestMs: number | null): TrialTarget | null {
  if (lapMs === null || fastestMs === null) return null;
  return TRIAL_TARGETS.find((t) => lapMs <= targetMs(t.id, fastestMs))?.id ?? null;
}

/** The next target up from a lap and the time still missing (ms); Bronze for a driver without a lap; null with Gold */
export function nextTarget(lapMs: number | null, fastestMs: number | null): { target: TrialTarget; ms: number; gapMs: number | null } | null {
  if (fastestMs === null) return null;
  const up = [...TRIAL_TARGETS].reverse().find((t) => lapMs === null || lapMs > targetMs(t.id, fastestMs));
  if (!up) return null;
  const ms = targetMs(up.id, fastestMs);
  return { target: up.id, ms, gapMs: lapMs === null ? null : lapMs - ms };
}

/** The laps of a board in bars from the fastest lap up: how many drivers are within each slice */
export interface LapSpread {
  fastestMs: number;
  /** Width of a bar, as a share of the fastest lap */
  step: number;
  /** Drivers per bar, the fastest first; the last bar takes everyone slower too */
  bars: number[];
}

/** Bars of half a percent up to 14 % off the fastest lap: past Bronze, and room for whoever is slower */
export const SPREAD_STEP = 0.005;
export const SPREAD_BARS = 28;

/** The spread of a board's laps (one a driver, any order); null for an empty board */
export function lapSpread(lapsMs: readonly number[]): LapSpread | null {
  if (lapsMs.length === 0) return null;
  const fastestMs = lapsMs.reduce((a, b) => Math.min(a, b));
  const bars = new Array<number>(SPREAD_BARS).fill(0);
  for (const ms of lapsMs) bars[Math.min(SPREAD_BARS - 1, Math.floor((ms / fastestMs - 1) / SPREAD_STEP))]++;
  return { fastestMs, step: SPREAD_STEP, bars };
}
