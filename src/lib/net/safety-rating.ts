/**
 * The safety rating of a driver in the open races: 0 to 100, from 50 for a driver race control has not seen yet.
 *
 * After each race it climbs with the distance driven and falls with the race's incident points (race-steward.ts):
 *  - the climb is GAIN_PER_KM per km of exposure, scaled by the room left above the rating (1 - SR/100), so it slows
 *    toward the top. Exposure is the distance driven plus the distance driven close to another car again: clean
 *    wheel-to-wheel racing earns twice what a lap alone does, and hiding at the back earns least;
 *  - the fall is LOSS_PER_POINT per incident point, whoever was at fault while race control only logs (both cars of a
 *    contact score its points); with its calls applied, the car at fault scores more and the car it hit half;
 *  - one race moves it MAX_RACE_CHANGE at most either way.
 *
 * The ghosts of the open races (race.ts, each behind a switch):
 *  - the safety ghost (SAFETY_GHOSTS): a driver whose rating falls under SR_GHOST_LINE races as a ghost until it is back
 *    over `ghostExitLine` (30 the first time, 40 every time after). On it, a race earns the climb from its distance
 *    alone (driving through cars proves nothing about racing close to them), and its track-limits strikes cost
 *    nothing: only what race control itself counts does (sent to the pits, removed, wrong way). The driver, and no one
 *    else, is told the line and about how many clean races it is away (`safetyExit`);
 *  - probation (SAFETY_PROBATION): a driver with fewer than PROBATION_RACES rated races, or who never proved a driver
 *    key, races as a ghost. A fresh key is a fresh driver, so a new key doesn't wipe a ghost away.
 *
 * No three.js and no DOM: the race server imports this file.
 */

export const SR_START = 50;
export const SR_MAX = 100;
export const GAIN_PER_KM = 0.2;
export const LOSS_PER_POINT = 1.5;
export const MAX_RACE_CHANGE = 15;
export const SR_GHOST_LINE = 20;
/** Each time on the safety ghost, the rating it takes to come off it rises by this much, to at most SR_GHOST_EXIT_MAX */
export const SR_GHOST_EXIT_STEP = 10;
export const SR_GHOST_EXIT_MAX = 40;
/** A new driver's open races raced as a ghost (probation) */
export const PROBATION_RACES = 3;

/** The rating a driver on the safety ghost for the `ghostCount`-th time needs to come off it */
export const ghostExitLine = (ghostCount: number): number =>
  Math.min(SR_GHOST_EXIT_MAX, SR_GHOST_LINE + SR_GHOST_EXIT_STEP * Math.max(1, Math.floor(ghostCount)));

/** Incident points (race-steward.ts) */
export const POINTS = {
  /** A contact under this closing speed is a touch: no points (m/s) */
  touchBelowMs: 1.5,
  /** Contact: light (under `hardFromMs`), hard (under `heavyFromMs`), heavy */
  light: 1,
  hardFromMs: 3,
  hard: 2,
  heavyFromMs: 8,
  heavy: 4,
  /** On top, for the car at fault while race control's calls are applied */
  atFault: 2,
  /** A track-limits strike (the car's own count, from its finish) */
  trackLimitStrike: 0.5,
  /** Auto-moderation: sent to the pits, taken out of the race */
  pits: 2,
  removed: 4,
} as const;

/** A contact's points for each car, before any for fault */
export function contactPoints(impactMs: number): number {
  if (impactMs < POINTS.touchBelowMs) return 0;
  if (impactMs < POINTS.hardFromMs) return POINTS.light;
  if (impactMs < POINTS.heavyFromMs) return POINTS.hard;
  return POINTS.heavy;
}

/** One race of one driver, as race control counted it */
export interface RaceSafety {
  /** Distance raced (km), and the part of it close to another car (km) */
  km: number;
  closeKm: number;
  points: number;
}

/** The rating after a race; `ghosted`: raced on the safety ghost (the climb from the distance alone) */
export function nextSafetyRating(sr: number, race: RaceSafety, ghosted = false): number {
  const from = Number.isFinite(sr) ? Math.max(0, Math.min(SR_MAX, sr)) : SR_START;
  const exposure = Math.max(0, race.km) + (ghosted ? 0 : Math.max(0, race.closeKm));
  const gain = GAIN_PER_KM * exposure * (1 - from / SR_MAX);
  const loss = LOSS_PER_POINT * Math.max(0, race.points);
  const change = Math.max(-MAX_RACE_CHANGE, Math.min(MAX_RACE_CHANGE, gain - loss));
  return Math.round(Math.max(0, Math.min(SR_MAX, from + change)) * 100) / 100;
}

/** A driver's standing in the open races, as safety_ratings keeps it */
export interface SafetyStanding {
  sr: number;
  /** Rated races */
  races: number;
  /** On the safety ghost, and how many times they have been put on it */
  ghosted: boolean;
  ghostCount: number;
}

/** Which ghosts are switched on (race.ts: SAFETY_GHOSTS with race control enforcing; SAFETY_PROBATION) */
export interface GhostSwitches {
  safety: boolean;
  probation: boolean;
}

export type SafetyGhostReason = 'safety' | 'probation';

/**
 * On the safety ghost: under the line that takes them off it, or, without the flag, under the ghost line (a rating that
 * fell some other way, a report's penalty). The flag alone keeps nobody on: a line that has come down lets them off at
 * their next start
 */
const onSafetyGhost = (s: SafetyStanding): boolean => s.sr < (s.ghosted ? ghostExitLine(s.ghostCount) : SR_GHOST_LINE);

/**
 * Why a driver races an open race as a ghost, or null. `standing` undefined: a driver race control has not rated, or
 * who never proved a driver key (or whose rating had not come back when the grid formed): on probation
 */
export function safetyGhostReason(standing: SafetyStanding | undefined, on: GhostSwitches): SafetyGhostReason | null {
  if (on.safety && standing && onSafetyGhost(standing)) return 'safety';
  if (on.probation && (!standing || standing.races < PROBATION_RACES)) return 'probation';
  return null;
}

/** What a driver on the safety ghost is told of their exit: the rating they have and the one that takes them off it */
export interface SafetyExit {
  sr: number;
  line: number;
}

/** The driver's exit from the safety ghost, or null while they are not on it (or it is switched off) */
export function safetyExit(standing: SafetyStanding | undefined, on: GhostSwitches): SafetyExit | null {
  if (!standing || safetyGhostReason(standing, on) !== 'safety') return null;
  // Without the flag, this race puts them on it once more
  return { sr: standing.sr, line: ghostExitLine(standing.ghosted ? standing.ghostCount : standing.ghostCount + 1) };
}

/**
 * The numbers of "Safety rating 27 of 40. About 4 clean races to go.": clean races of `km`, counted with
 * nextSafetyRating itself. Null without an exit, or when such races never get there (no distance)
 */
export function safetyExitNote(exit: SafetyExit | undefined, km: number): { rating: number; line: number; races: number } | null {
  if (!exit) return null;
  let sr = exit.sr;
  for (let races = 1; races <= 999; races++) {
    const next = nextSafetyRating(sr, { km, closeKm: 0, points: 0 }, true);
    if (!(next > sr)) break;
    // (rounded down: 39.9 must not read "40 of 40")
    if (next >= exit.line) return { rating: Math.floor(exit.sr), line: exit.line, races };
    sr = next;
  }
  return null;
}

/**
 * The standing after a race. The safety ghost moves only while it is switched on (`on.safety`): on under the line, off
 * again over `ghostExitLine`; switched off, the flags stay as they were and the race counts as a normal one
 */
export function nextSafetyStanding(before: SafetyStanding | undefined, race: RaceSafety, on: GhostSwitches): SafetyStanding {
  const from: SafetyStanding = before ?? { sr: SR_START, races: 0, ghosted: false, ghostCount: 0 };
  const wasOn = on.safety && onSafetyGhost(from);
  const sr = nextSafetyRating(from.sr, race, wasOn);
  if (!on.safety) return { ...from, sr, races: from.races + 1 };
  // Put on it now (under the line without the flag): this is another time on it
  const ghostCount = wasOn && !from.ghosted ? from.ghostCount + 1 : from.ghostCount;
  const ghosted = wasOn ? sr < ghostExitLine(ghostCount) : sr < SR_GHOST_LINE;
  return { sr, races: from.races + 1, ghosted, ghostCount: ghosted && !wasOn ? ghostCount + 1 : ghostCount };
}

export type SafetyGrade = 'A' | 'B' | 'C' | 'D' | 'E';

/** The letter a rating shows as */
export function safetyGrade(sr: number): SafetyGrade {
  if (sr >= 80) return 'A';
  if (sr >= 65) return 'B';
  if (sr >= 45) return 'C';
  if (sr >= 30) return 'D';
  return 'E';
}
