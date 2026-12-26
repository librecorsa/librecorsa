/**
 * Layer 2 of the race AI: racecraft as a Utility AI.
 *
 * Every `RACECRAFT_TICK_S` (100 ms of race time) each car scores six discrete actions from its situation and its
 * DriverDNA traits and commits to the best one. A tiny seeded noise term breaks ties so two identical drivers do not
 * mirror each other, while the same seed always replays the same decisions.
 *
 * Also owns the pressure model: a car chased within `PRESSURE_GAP_S` through consecutive corners builds a streak, and
 * at each new corner entry under that streak it may commit a real micro-error (a light lock-up or running wide),
 * with odds that rise with the streak and fall with `pressureComposure`.
 *
 * Pure TypeScript: no three.js, React, WebGL or src/lib imports.
 */
import type { DeterministicPrng } from '../prng';
import type { EraRegulations } from '../types';
import type { DriverAiTraits } from './driver_dna';

export const RACECRAFT_TICK_S = 0.1;

export type RacecraftAction =
  | 'HOLD_RACING_LINE'
  | 'ATTACK_INSIDE'
  | 'ATTACK_OUTSIDE'
  | 'DEFEND_INSIDE'
  | 'LIFT_AND_COAST'
  | 'DEPLOY_BOOST';

export const RACECRAFT_ACTIONS: readonly RacecraftAction[] = [
  'HOLD_RACING_LINE',
  'ATTACK_INSIDE',
  'ATTACK_OUTSIDE',
  'DEFEND_INSIDE',
  'LIFT_AND_COAST',
  'DEPLOY_BOOST',
] as const;

/** Which push-to-pass systems the era's regulations allow */
export interface BoostAvailability {
  kers: boolean;
  ers: boolean;
  drs: boolean;
}

export function boostAvailabilityForEra(rules: Pick<EraRegulations, 'hasKers' | 'hasErs' | 'hasDrs'>): BoostAvailability {
  return { kers: rules.hasKers, ers: rules.hasErs, drs: rules.hasDrs };
}

export function anyBoost(b: BoostAvailability): boolean {
  return b.kers || b.ers || b.drs;
}

/** What a driver sees at one decision tick */
export interface RacecraftContext {
  /** Time gap to the car ahead on the same lap (s), null when none within reach */
  gapAheadS: number | null;
  /** Time gap to the car behind on the same lap (s), null when none within reach */
  gapBehindS: number | null;
  /** Closing speed on the car ahead (m/s, + closing) */
  closingAheadMs: number;
  /** Closing speed of the car behind on us (m/s, + closing) */
  closingBehindMs: number;
  /** A braking zone / corner is coming up within the attack horizon */
  cornerAhead: boolean;
  /** Room (m) left on the inside / outside of the car ahead for the upcoming corner */
  insideRoomM: number;
  outsideRoomM: number;
  /** Energy store state of charge 0..1 (1 when the car has none) */
  soc: number;
  /** Laps of fuel left over the distance still to run (negative: short) */
  fuelMarginLaps: number;
  /** Most worn tread band share of its cliff (1 = at the cliff) */
  tyreWearToCliff: number;
  /** 0 dry .. 1 fully wet */
  wetLevel: number;
  /** Completed laps (lap 0 is the opening lap) */
  lapsDone: number;
  lapsLeft: number;
}

export type RacecraftScores = Record<RacecraftAction, number>;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const NEG = -1e9;

/**
 * Utility of every action for this driver in this context (higher is better; `NEG` = unavailable). Pure and
 * deterministic: no randomness here, so tests can compare drivers on the very same situation.
 */
export function scoreRacecraftActions(ctx: RacecraftContext, traits: DriverAiTraits, boost: BoostAvailability): RacecraftScores {
  const wet = clamp(ctx.wetLevel, 0, 1);
  // Wet nerves: a weak wet driver races more cautiously in the rain, a strong one barely changes
  const wetCaution = wet * (1 - traits.wet);
  const openingLap = ctx.lapsDone === 0;

  // Attack opportunity: a car close ahead that we are closing on
  const ahead = ctx.gapAheadS;
  const attackRange = ahead !== null && ahead < 1.2 ? 1 - ahead / 1.2 : 0;
  const closing = clamp(ctx.closingAheadMs / 4, -1, 1);
  const opportunity = attackRange * (0.6 + 0.4 * Math.max(0, closing));
  // Race pace edge: drivers with strong race pace back themselves; qualifying specialists are less patient in a train
  const paceEdge = 0.15 * (traits.racePace - 0.5) + 0.05 * (traits.qualiPace - 0.5);
  const attackDrive = traits.attack * (1 - 0.6 * wetCaution) * (openingLap ? 0.55 : 1);
  const attackBase = opportunity * (0.25 + 0.95 * attackDrive) + paceEdge * attackRange;

  const insideOk = ctx.insideRoomM >= 2.4;
  const outsideOk = ctx.outsideRoomM >= 2.4;
  const attackInside = ahead === null || !ctx.cornerAhead || !insideOk ? NEG : attackBase + 0.06;
  // Around the outside takes commitment: only bolder drivers rate it highly
  const attackOutside = ahead === null || !ctx.cornerAhead || !outsideOk ? NEG : attackBase * (0.50 + 0.70 * traits.attack) - 0.02;

  // Defending: a car close behind and closing
  const behind = ctx.gapBehindS;
  const threat = behind !== null && behind < 1.0 ? (1 - behind / 1.0) * (0.6 + 0.4 * clamp(ctx.closingBehindMs / 4, 0, 1)) : 0;
  const defendInside = behind === null || !ctx.cornerAhead ? NEG : threat * (0.30 + 0.95 * traits.defense) * (openingLap ? 0.8 : 1);

  // Lift and coast: fuel short or tyres at the cliff with laps to go; careful drivers do it earlier
  const fuelNeed = ctx.fuelMarginLaps < 1 ? clamp(1 - ctx.fuelMarginLaps, 0, 2) * 0.75 : 0;
  const tyreNeed = ctx.tyreWearToCliff > 0.85 && ctx.lapsLeft > 2 ? clamp((ctx.tyreWearToCliff - 0.85) / 0.25, 0, 1) * (0.35 + 0.45 * traits.tyreCare) : 0;
  const freeAir = (ahead === null || ahead > 2) && (behind === null || behind > 2) ? 1 : 0.3;
  const liftAndCoast = (fuelNeed + tyreNeed) * freeAir;

  // Deploy boost: only with a system the era allows, charge to spend and a car to attack or keep behind
  let deployBoost = NEG;
  if (anyBoost(boost)) {
    const energy = boost.kers || boost.ers ? clamp((ctx.soc - 0.15) / 0.5, 0, 1) : 0;
    const drsWindow = boost.drs && ahead !== null && ahead < 1.0 && !openingLap && wet < 0.5 ? 1 : 0;
    if (energy > 0 || drsWindow > 0) {
      const battle = Math.max(opportunity, 0.8 * threat);
      deployBoost = battle * (0.50 * energy + 0.55 * drsWindow) * (0.65 + 0.55 * traits.attack) + (openingLap ? -0.15 : 0);
    }
  }

  // Holding the line: the default, stronger in the wet, on the opening lap and for calm drivers
  const hold = 0.28 + 0.18 * (1 - traits.attack) + 0.14 * wetCaution + (openingLap ? 0.10 : 0);

  return {
    HOLD_RACING_LINE: hold,
    ATTACK_INSIDE: attackInside,
    ATTACK_OUTSIDE: attackOutside,
    DEFEND_INSIDE: defendInside,
    LIFT_AND_COAST: liftAndCoast > 0 ? liftAndCoast : NEG,
    DEPLOY_BOOST: deployBoost,
  };
}

/**
 * Picks the action for this tick: best score plus a small seeded noise (σ 0.02) so close calls vary between drivers
 * but replay identically with the same seed. Exactly one PRNG draw per call keeps the stream aligned.
 */
export function chooseRacecraftAction(
  ctx: RacecraftContext,
  traits: DriverAiTraits,
  boost: BoostAvailability,
  prng: DeterministicPrng,
): { action: RacecraftAction; scores: RacecraftScores } {
  const scores = scoreRacecraftActions(ctx, traits, boost);
  const jitter = (prng.nextFloat() - 0.5) * 0.04;
  let best: RacecraftAction = 'HOLD_RACING_LINE';
  let bestScore = -Infinity;
  for (let i = 0; i < RACECRAFT_ACTIONS.length; i++) {
    const a = RACECRAFT_ACTIONS[i];
    const s = scores[a];
    if (s <= NEG) continue;
    // The jitter rotates across actions so it never systematically favours one
    const noisy = s + (i % 2 === 0 ? jitter : -jitter);
    if (noisy > bestScore) {
      bestScore = noisy;
      best = a;
    }
  }
  return { action: best, scores };
}

/** How the chosen action modulates the underlying driver (consumed by the simulator bridge) */
export interface RacecraftModulation {
  /** Added to the driver's temperament (-1..1 scale) */
  aggressionAdd: number;
  /** Added to defensive move strength (0..1 scale) */
  defendAdd: number;
  /** Preferred attack side relative to the corner: +1 inside, -1 outside, 0 no preference */
  attackSidePref: 1 | -1 | 0;
  /** Pace multiplier (lift and coast < 1) */
  paceMult: number;
  /** Energy deployment intent for cars with KERS/ERS */
  ersIntent: 'conserve' | 'balanced' | 'attack' | null;
}

export function modulationFor(action: RacecraftAction, traits: DriverAiTraits): RacecraftModulation {
  switch (action) {
    case 'ATTACK_INSIDE':
      return { aggressionAdd: 0.15 + 0.35 * traits.attack, defendAdd: 0, attackSidePref: 1, paceMult: 1, ersIntent: null };
    case 'ATTACK_OUTSIDE':
      return { aggressionAdd: 0.2 + 0.4 * traits.attack, defendAdd: 0, attackSidePref: -1, paceMult: 1, ersIntent: null };
    case 'DEFEND_INSIDE':
      return { aggressionAdd: 0, defendAdd: 0.15 + 0.45 * traits.defense, attackSidePref: 0, paceMult: 1, ersIntent: null };
    case 'LIFT_AND_COAST':
      return { aggressionAdd: -0.2, defendAdd: 0, attackSidePref: 0, paceMult: 0.992 - 0.004 * traits.tyreCare, ersIntent: 'conserve' };
    case 'DEPLOY_BOOST':
      return { aggressionAdd: 0.1 + 0.2 * traits.attack, defendAdd: 0.1, attackSidePref: 0, paceMult: 1, ersIntent: 'attack' };
    case 'HOLD_RACING_LINE':
    default:
      return { aggressionAdd: -0.15 * (1 - traits.attack), defendAdd: 0, attackSidePref: 0, paceMult: 1, ersIntent: null };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Pressure → micro-errors
// ---------------------------------------------------------------------------------------------------------------

/** A chaser within this time gap puts the car ahead under pressure */
export const PRESSURE_GAP_S = 0.7;
/** Pressure streak (consecutive pressured corners) from which errors become possible */
export const PRESSURE_MIN_STREAK = 2;

export type MicroErrorKind = 'lockup' | 'wide_exit';

/**
 * Consecutive corners a car has been chased within `PRESSURE_GAP_S`. A corner counts as pressured when the chaser
 * was inside the gap at any time through it; one clean corner (or a chaser dropping back) resets the streak.
 */
export class PressureTracker {
  streak = 0;
  private inCorner = false;
  private pressuredThisCorner = false;
  private emittedThisCorner = false;

  /**
   * Feed one observation. Returns `'entry'` once per corner when pressured (`gapBehindS < PRESSURE_GAP_S`)
   * at entry or when braking compression brings the chaser inside the threshold later in the corner.
   */
  update(inCorner: boolean, gapBehindS: number | null): 'entry' | null {
    const pressured = gapBehindS !== null && gapBehindS >= 0 && gapBehindS < PRESSURE_GAP_S;
    let event: 'entry' | null = null;
    if (inCorner && !this.inCorner) {
      this.emittedThisCorner = false;
      this.pressuredThisCorner = pressured;
      if (pressured) {
        event = 'entry';
        this.emittedThisCorner = true;
      }
    } else if (inCorner && pressured) {
      this.pressuredThisCorner = true;
      if (!this.emittedThisCorner) {
        event = 'entry';
        this.emittedThisCorner = true;
      }
    }
    if (!inCorner && this.inCorner) {
      this.streak = this.pressuredThisCorner ? this.streak + 1 : 0;
      this.pressuredThisCorner = false;
      this.emittedThisCorner = false;
    }
    if (!inCorner && (gapBehindS === null || gapBehindS > 1.35)) this.streak = 0;
    this.inCorner = inCorner;
    return event;
  }

  reset(): void {
    this.streak = 0;
    this.inCorner = false;
    this.pressuredThisCorner = false;
    this.emittedThisCorner = false;
  }
}

/**
 * Chance of a micro-error at a corner entry under a pressure streak: grows with each pressured corner past the
 * threshold and is inversely proportional to composure (`100 - pressureComposure`), with a realistic human baseline
 * so Top-10 drivers chased within 0.7s across consecutive corners can still commit light lock-ups or wide exits.
 */
export function pressureMicroErrorChance(streak: number, composure01: number, wetLevel = 0): number {
  if (streak < PRESSURE_MIN_STREAK) return 0;
  const rawNerves = clamp(1 - composure01, 0, 1);
  const effectiveNerves = 0.09 + 0.91 * Math.pow(rawNerves, 1.1);
  const build = 1 + 0.55 * (streak - PRESSURE_MIN_STREAK);
  return clamp(0.18 * build * effectiveNerves * (1 + 0.45 * clamp(wetLevel, 0, 1)), 0, 0.45);
}

/**
 * Rolls a micro-error at a corner entry. Always consumes exactly two PRNG draws (whether or not an error happens) so
 * the stream stays aligned across drivers and replays. A heavy-braking entry favours a lock-up; otherwise a wide exit.
 */
export function rollPressureMicroError(opts: {
  streak: number;
  composure01: number;
  braking: boolean;
  wetLevel?: number;
  prng: DeterministicPrng;
}): { kind: MicroErrorKind; severity: number } | null {
  const p = pressureMicroErrorChance(opts.streak, opts.composure01, opts.wetLevel ?? 0);
  const roll = opts.prng.nextFloat();
  const flavour = opts.prng.nextFloat();
  if (roll >= p) return null;
  const lockupShare = opts.braking ? 0.7 : 0.35;
  const kind: MicroErrorKind = flavour < lockupShare ? 'lockup' : 'wide_exit';
  const severity = clamp(0.28 + 0.45 * (1 - opts.composure01) + 0.14 * flavour, 0.28, 0.92);
  return { kind, severity };
}
