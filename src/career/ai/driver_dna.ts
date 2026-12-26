/**
 * DriverDNA → AI driving traits (Layer 1 helpers of the 3-layer race AI).
 *
 * Pure TypeScript: no three.js, React, WebGL or src/lib imports. Every function is a deterministic projection of its
 * inputs, so the same DNA and the same race state always give the same driving behaviour.
 */
import type { DriverDNA } from '../types';

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0);
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Normalized (0..1) driving traits the racecraft, launch and tyre layers read */
export interface DriverAiTraits {
  /** Willingness to start and commit to passes (aggression blended with racecraft) */
  attack: number;
  /** Strength of defensive moves (defense blended with racecraft) */
  defense: number;
  /** Resistance to mistakes while chased (pressureComposure) */
  composure: number;
  /** How gently the driver treats hot/worn tyres (tyreManagement) */
  tyreCare: number;
  /** Wet-weather confidence (wetSkill) */
  wet: number;
  /** One-lap pace (qualifyingPace) */
  qualiPace: number;
  /** Race pace (rawPace) */
  racePace: number;
  /** Launch reaction and clutch control (startReaction) */
  launch: number;
  /** Lap-to-lap consistency */
  consistency: number;
  /** Racecraft rating on its own (spatial awareness) */
  racecraft: number;
}

export function deriveDriverAiTraits(dna: DriverDNA): DriverAiTraits {
  const n = (v: number) => clamp01(v / 100);
  return {
    attack: clamp01(0.6 * n(dna.aggression) + 0.4 * n(dna.racecraft)),
    defense: clamp01(0.7 * n(dna.defense) + 0.3 * n(dna.racecraft)),
    composure: n(dna.pressureComposure),
    tyreCare: n(dna.tyreManagement),
    wet: n(dna.wetSkill),
    qualiPace: n(dna.qualifyingPace),
    racePace: n(dna.rawPace),
    launch: n(dna.startReaction),
    consistency: n(dna.consistency),
    racecraft: n(dna.racecraft),
  };
}

/** Progressive launch envelope: the speed the driver lets the car reach `tSinceReactS` after reacting */
export interface LaunchProfile {
  /** Speed allowed at the instant of release (m/s) */
  initialMs: number;
  /** Longitudinal acceleration the driver feeds in (m/s²): below the traction limit so the rears never light up */
  accelMs2: number;
  /** After this long the envelope is released entirely (s) */
  rampS: number;
}

/**
 * The launch a driver makes off a standing start. A smooth starter feeds the throttle in faster (more acceleration
 * without wheelspin); a poor one is held to a gentler ramp. Cars further down the grid get a slightly softer ramp so
 * the field concertinas less into the first corner. Grid row `gridSlot` is 0-based.
 */
export function launchProfileFor(
  traits: DriverAiTraits,
  gridSlot: number,
  chassisLaunchMs2 = 11,
  wetLevel = 0,
): LaunchProfile {
  const rowSoftening = clamp(gridSlot, 0, 24) * 0.035;
  const wetScale = 1 - 0.35 * clamp01(wetLevel);
  const accel = chassisLaunchMs2 * (0.78 + 0.16 * traits.launch) * wetScale - rowSoftening;
  return { initialMs: 3.5, accelMs2: Math.max(5.0, accel), rampS: 6.5 };
}

/**
 * Standing-start reaction time (s) derived from startReaction trait, with a slight row stagger
 * to reduce concertina pileups into Turn 1 and a small deterministic jitter.
 */
export function careerLaunchReactionS(traits: DriverAiTraits, gridSlot: number, jitter01: number): number {
  const base = 0.16 + 0.18 * (1 - traits.launch);
  const rowStagger = 0.015 * Math.min(Math.max(0, gridSlot), 12);
  const jitter = (clamp01(jitter01) - 0.5) * 0.06;
  return Math.max(0.12, base + rowStagger + jitter);
}

/** Speed cap of a launch profile at `tSinceReactS` (Infinity once released) */
export function launchSpeedCapMs(profile: LaunchProfile, tSinceReactS: number): number {
  if (!(tSinceReactS >= 0)) return 0;
  if (tSinceReactS >= profile.rampS) return Infinity;
  return profile.initialMs + profile.accelMs2 * tSinceReactS;
}

/** Following within this time gap costs downforce in a fast corner */
export const DIRTY_AIR_GAP_S = 1.5;

/**
 * Pace share a driver gives away while following within `DIRTY_AIR_GAP_S` through a fast corner (the physics lose the
 * downforce; this is the driver respecting it instead of finding the wall). Scaled by how close (linear to 0 at 1.5 s),
 * by the car's `dirtyAirSensitivityMult`, and slightly by racecraft (a good racer positions off the wake).
 */
export function dirtyAirPaceMult(opts: {
  gapAheadS: number | null;
  fastCorner: boolean;
  sensitivity: number;
  traits: DriverAiTraits;
}): number {
  const { gapAheadS, fastCorner, sensitivity, traits } = opts;
  if (!fastCorner || gapAheadS === null || !(gapAheadS < DIRTY_AIR_GAP_S) || gapAheadS < 0) return 1;
  const closeness = 1 - gapAheadS / DIRTY_AIR_GAP_S;
  const loss = 0.028 * closeness * clamp(sensitivity, 0.4, 2) * (1.1 - 0.3 * traits.racecraft);
  return 1 - clamp(loss, 0, 0.05);
}

/** Tyre operating window (°C) for a dry slick, narrowed by the car's `tyreWindowStrictness` */
export function tyreWindowC(strictness: number): { lowC: number; highC: number } {
  const s = clamp(strictness, 0.6, 2);
  const mid = 98;
  const half = 16 / s;
  return { lowC: mid - half, highC: mid + half };
}

/**
 * Pace share a driver gives away for tyres out of their window or worn toward the cliff. A careful driver (high
 * `tyreCare`) backs off earlier and more gently (keeping the tyre alive), a careless one pushes until the tyre gives up.
 *  - `surfaceTempC`: mean surface temperature of the four tyres
 *  - `wearToCliff`: most-worn tread band share of its compound's cliff (1 = at the cliff)
 */
export function tyreManagementPaceMult(opts: {
  traits: DriverAiTraits;
  surfaceTempC: number;
  wearToCliff: number;
  strictness: number;
  wet: boolean;
}): number {
  const { traits, surfaceTempC, wearToCliff, strictness, wet } = opts;
  let mult = 1;
  if (!wet && Number.isFinite(surfaceTempC)) {
    const { highC } = tyreWindowC(strictness);
    const over = surfaceTempC - highC;
    if (over > 0) {
      // Careful drivers lift sooner to cool the tyre (bigger, earlier response); 0.25 %/°C .. 0.1 %/°C
      const perC = 0.001 + 0.0015 * traits.tyreCare;
      mult *= 1 - clamp(over * perC, 0, 0.03);
    }
  }
  if (Number.isFinite(wearToCliff) && wearToCliff > 0.7) {
    const worn = clamp((wearToCliff - 0.7) / 0.5, 0, 1);
    // Manage the last laps of a stint: careful drivers save the tyre, careless ones only slow at the cliff itself
    const manage = 0.004 + 0.012 * traits.tyreCare;
    const cliff = wearToCliff >= 1 ? 0.012 * (1 - traits.tyreCare) : 0;
    mult *= 1 - clamp(worn * manage + cliff, 0, 0.03);
  }
  if (wet) {
    // Wet confidence: a strong wet driver keeps nearly all the pace the conditions allow
    mult *= 1 - 0.02 * (1 - traits.wet);
  }
  return mult;
}

/** Race pace versus one-lap pace: a driver whose race pace outstrips their qualifying is a touch stronger in the race */
export function racePaceBias(traits: DriverAiTraits): number {
  return clamp((traits.racePace - traits.qualiPace) * 0.01, -0.004, 0.004);
}
