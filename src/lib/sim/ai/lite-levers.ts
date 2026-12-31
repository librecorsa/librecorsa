/**
 * CPU levers of the AI-lite tier (`VehiclePhysics.aiLitePhysics`; the player's car never reads them). The race A/B
 * (`scripts/ai/race-ab.ts --a-levers / --b-levers`) turns them off to race the old tier against the new in one tree,
 * and `scripts/ai/ai-physics-cost.ts` times each.
 *
 * Off with main's AI racecraft (switchback, corridor discipline, mistakes): `kinematicsOncePerStep` and
 * `skipRoadTexture`. With them on, LC26 Monaco races (11 AI, 12 seeds) went from 0 to 19 wall hits and 4 spins, AI laps
 * 0.49 s slower, and race-craft's duel had a hard contact in 13 of 24 seeds against 5; with both off, 2 walls, 0 spins
 * and 5 of 24, as without any lever.
 *
 * A module of its own: the field reads the tier distances, and takes nothing else of the TypeScript car with them.
 */
export const AI_LITE_LEVERS = {
  /** The suspension kinematics (wishbone LUT) solved on an outer step's first substep only, the others reusing it */
  kinematicsOncePerStep: false,
  /** The rear axle's solve (no steer: compression and loaded radius alone) reused while those stay within 0.5 mm */
  rearKinematicsCache: true,
  /** No road micro-texture (`roadTextureHeightM`) under an AI car's tyres: the collider's own surface alone */
  skipRoadTexture: false,
  /**
   * The plank's ground probed on an outer step's first substep only; the others take the height of the plane found
   * there (as an AI car's wheels already do), halving an AI car's collider queries
   */
  plankProbeOncePerStep: true,
  /**
   * Substeps per outer step of an AI car the field marks far from the player (`aiFarDetail` / Tier 2), against the near
   * AI car's 2 (2 keeps every AI car at the near detail)
   */
  farSubsteps: 1,
  /** How far (m along the lap) from the player an AI car turns Tier 2 (`setAiPlayerGap`), turning Tier 1 again 50 m closer */
  farDistanceM: 300,
  /** Distance from the player (m along the lap) beyond which an eligible isolated AI car may demote to Tier 3 rail */
  railDistanceM: 600,
  /** Distance from the player (m along the lap) inside which a Tier 3 AI car immediately promotes back to <= Tier 2 */
  railExitDistanceM: 500,
  /** Continuous seconds an AI car must stay eligible before demoting into Tier 3 kinematic rail */
  railDwellS: 1.5,
  /** Nearest active on-road AI car distance (m along the lap) inside which a car immediately promotes to <= Tier 2 */
  battlePromoteM: 60,
  /** Outer-step autopilot decimation divisor in Tier 2 (2 = 250 Hz autopilot on 500 Hz outer steps) */
  tier2AutopilotDiv: 2,
  /** Enables Tier 3 plan-guided kinematic rail simulation for distant isolated AI cars */
  tier3Kinematic: true,
  /** Pace calibration factor applied to ideal `plan.vExpected` on Tier 3 rail to match real rigid-body lap times */
  railPaceFactor: 0.992,
};
