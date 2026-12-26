/**
 * Core pure-TypeScript schemas for the F1 Career & AI Overhaul.
 * Strictly decoupled from Three.js, React, Next.js, WebGL, DOM, and src/lib/*.
 */

export type BaseChassisId = 'f1-2007' | 'lc25' | 'lc26';

export type HudThemeId =
  | 'era_2000_classic'
  | 'era_2007_v8'
  | 'era_2011_kers'
  | 'era_2018_modern';

export type RndMode = 'classic' | 'classic_linear' | 'hybrid_chaos';

export type EraId =
  | 'v10_2004'
  | 'v8_2007'
  | 'v8_kers_2011'
  | 'hybrid_2018'
  | 'ground_effect_2025'
  | 'active_aero_2026';

export type PuComponentKind =
  | 'ice'
  | 'turbo'
  | 'mguK'
  | 'mguH'
  | 'energyStore'
  | 'controlElectronics'
  | 'gearbox';

export const PU_COMPONENT_KINDS: readonly PuComponentKind[] = [
  'ice',
  'turbo',
  'mguK',
  'mguH',
  'energyStore',
  'controlElectronics',
  'gearbox',
] as const;

export interface EraRegulations {
  rndMode: RndMode;
  refuelingAllowed: boolean;
  hasKers: boolean;
  hasErs: boolean;
  hasDrs: boolean;
  twoDryCompoundsRequired: boolean;
  pointsTable: readonly number[];
  fastestLapPoint: boolean;
  fastestLapTopTenOnly: boolean;
  puTokensPerSeason: number;
  componentAllocation: Readonly<Record<PuComponentKind, number>>;
  firstExtraComponentGridPenalty: number;
  subsequentExtraComponentGridPenalty: number;
  costCapUsd: number | null;
  minCarMassKg: number;
}

export interface EraConfig {
  id: EraId;
  name: string;
  seasonYear: number;
  baseChassisId: BaseChassisId;
  hudTheme: HudThemeId;
  defaultTrackIds: readonly string[];
  rules: EraRegulations;
}

export type DriverRole = 'number_one' | 'equal' | 'number_two' | 'reserve';

export interface DriverDNA {
  id: string;
  name: string;
  /** Three uppercase ASCII letters */
  code: string;
  /** Fallback three uppercase ASCII letters if the player uses `code` */
  altCode: string;
  carNumber: number;
  nationality: string;
  age: number;
  rawPace: number;
  qualifyingPace: number;
  racecraft: number;
  aggression: number;
  defense: number;
  pressureComposure: number;
  tyreManagement: number;
  wetSkill: number;
  startReaction: number;
  technicalFeedback: number;
  consistency: number;
}

export interface DriverContract {
  driverId: string;
  teamId: string | null;
  role: DriverRole;
  salaryUsd: number;
  seasonsRemaining: number;
  /** 0..100 */
  morale: number;
}

/**
 * Single deterministic contract between Career Mode and the physics engine.
 * Applied at session load without mutating base vehicle definitions.
 */
export interface CarPhysicsPatch {
  patchId: string;
  teamId: string;
  baseChassisId: BaseChassisId;
  /** Default 1.0 */
  icePowerMult: number;
  /** Default 1.0 */
  ersDeployMult: number;
  /** Default 1.0 */
  ersHarvestMult: number;
  /** Default 1.0 (> 1.0 burns less fuel per lap) */
  fuelEfficiencyMult: number;
  /** Default 1.0 */
  downforceMult: number;
  /** Default 1.0 */
  dragMult: number;
  /** Default 0.0 (front aero share offset, -0.06..+0.06) */
  aeroBalanceFrontDelta: number;
  /** Default 1.0 */
  dirtyAirSensitivityMult: number;
  /** Default 0.0 (0..1) */
  porpoisingSeverity: number;
  /** Default 0 (kg) */
  massDeltaKg: number;
  /** Default 1.0 */
  mechanicalGripMult: number;
  /** Default 1.0 */
  brakeTorqueMult: number;
  /** Default 1.0 (> 1.0 wears tyres faster) */
  tyreWearMult: number;
  /** Default 1.0 (> 1.0 narrows the thermal operating window) */
  tyreWindowStrictness: number;
  /** Default 1.0 */
  coolingEfficiency: number;
  /** Default 0.95 (0.05..1.0) */
  reliabilityScore: number;
}

export interface CarPatchDelta {
  dIcePowerMult?: number;
  dErsDeployMult?: number;
  dErsHarvestMult?: number;
  dFuelEfficiencyMult?: number;
  dDownforceMult?: number;
  dDragMult?: number;
  dAeroBalanceFrontDelta?: number;
  dDirtyAirSensitivityMult?: number;
  dPorpoisingSeverity?: number;
  dMassDeltaKg?: number;
  dMechanicalGripMult?: number;
  dBrakeTorqueMult?: number;
  dTyreWearMult?: number;
  dTyreWindowStrictness?: number;
  dCoolingEfficiency?: number;
  dReliabilityScore?: number;
}

export type PuConceptId = 'conservative' | 'split_turbo' | 'size_zero';
export type AeroConceptId = 'downwash_stable' | 'extreme_concept';
export type CorrelationOutcome = 'JACKPOT' | 'AS_EXPECTED' | 'SIDE_EFFECT' | 'REGRESSION';
export type InfraLevel = 1 | 2 | 3 | 4 | 5;
export type WindTunnelLevel = InfraLevel;
export type UpgradeDepartment = 'power_unit' | 'aero' | 'chassis' | 'cooling' | 'reliability';
export type UpgradeStatus = 'in_development' | 'ready_for_fp1' | 'active' | 'rolled_back';

export type EngineSupplierId =
  | 'vulcano_motori'
  | 'rhein_powertrains'
  | 'lumiere_propulsion'
  | 'kurogane_works';

export type RegulationLoopholeId =
  | 'double_diffuser'
  | 'f_duct'
  | 'coanda_exhaust'
  | 'flexi_floor';

export type WeekendPhase =
  | 'PRE_SEASON'
  | 'FP1_CORRELATION'
  | 'RACE'
  | 'POST_RACE'
  | 'SEASON_END';

export type TechnicalDirectorSpecialty = 'aero' | 'chassis' | 'hybrid_packaging';

/** Team engineering philosophy (`designBias`) steering both physics balance and AI R&D decisions. */
export interface TeamPhilosophy {
  /** -1 (power/low-drag) .. +1 (downforce/cornering) */
  aeroVsPowerBias: number;
  /** -1 (race tyre life/cooling) .. +1 (peak one-lap pace) */
  qualiVsRaceBias: number;
  /** 0 (conservative) .. 1 (aggressive concepts & loopholes) */
  riskAppetite: number;
  /** 0 (quick rollback) .. 1 (persists with broken concept across multiple races) */
  stubbornness: number;
  /** 0 (chaotic correlation) .. 1 (stable execution & tighter CFD correlation) */
  orgStability: number;
}

export interface FactoryInfra {
  windTunnelLevel: InfraLevel;
  simulatorLevel: InfraLevel;
  coolingLabLevel: InfraLevel;
}

export interface TechnicalDirector {
  id: string;
  name: string;
  nationality: string;
  /** Added to aero ceiling / R&D projection (0.005..0.035) */
  aeroCeilingBonus: number;
  /** 0..1 reduces correlation variance & regression odds */
  correlationPrecision: number;
  specialty: TechnicalDirectorSpecialty;
  salaryUsd: number;
  contractTeamId: string | null;
  poachCostUsd: number;
}

export interface EngineSupplier {
  id: EngineSupplierId;
  name: string;
  shortCode: string;
  country: string;
  worksTeamId: string | null;
  customerFeeUsd: number;
  basePowerMult: number;
  ersEfficiencyMult: number;
  fuelEfficiencyMult: number;
  reliabilityBase: number;
  puConcept: PuConceptId;
  tokensRemaining: number;
  upgrades: RndUpgradeItem[];
}

export interface TechnicalDirective {
  id: string;
  code: string;
  title: string;
  description: string;
  issuedAtRound: number;
  seasonNumber: number;
  targetAeroConcept?: AeroConceptId;
  targetPuConcept?: PuConceptId;
  targetLoophole?: RegulationLoopholeId;
  penaltyDelta: CarPatchDelta;
  active: boolean;
}

export interface RndUpgradeItem {
  id: string;
  name: string;
  department: UpgradeDepartment;
  costUsd: number;
  tokenCost: number;
  projectedDelta: CarPatchDelta;
  actualDelta: CarPatchDelta | null;
  correlationOutcome: CorrelationOutcome | null;
  status: UpgradeStatus;
  roundsRemaining: number;
  createdRound?: number;
  activatedRound?: number;
  loopholeId?: RegulationLoopholeId;
}

export interface PuComponentUnit {
  unitIndex: number;
  kind: PuComponentKind;
  /** 0 (new) .. 1 (worn out) */
  wear: number;
  /** 0 (clean) .. 1 (overheated/damaged) */
  thermalDamage: number;
  failed: boolean;
}

export interface TeamComponentPool {
  units: Record<PuComponentKind, PuComponentUnit[]>;
  fittedIndex: Record<PuComponentKind, number>;
  extraReplacementsTaken: Record<PuComponentKind, number>;
  pendingGridPenaltyPlaces: number;
}

export interface CareerTeam {
  id: string;
  name: string;
  shortCode: string;
  primaryColorHex: string;
  secondaryColorHex: string;
  budgetUsd: number;
  windTunnelLevel: WindTunnelLevel;
  puConcept: PuConceptId;
  aeroConcept: AeroConceptId;
  puTokensRemaining: number;
  baselineDelta: CarPatchDelta;
  upgrades: RndUpgradeItem[];
  driverIds: [string, string];
  reserveDriverId?: string;
  componentPools: [TeamComponentPool, TeamComponentPool];
  engineSupplierId: EngineSupplierId;
  isWorksTeam: boolean;
  philosophy: TeamPhilosophy;
  factoryInfra: FactoryInfra;
  technicalDirectorId: string | null;
  activeLoophole: RegulationLoopholeId | null;
  regressionStreakRounds: number;
}

export interface PrngState {
  a: number;
  b: number;
  c: number;
  d: number;
}

export interface CareerSessionGridEntry {
  carSlot: number;
  qualifyingRank: number;
  startingGridPosition: number;
  isPlayer: boolean;
  driver: DriverDNA;
  effectiveCode: string;
  teamId: string;
  teamName: string;
  teamColorHex: string;
  carIndexInTeam: 0 | 1;
  gridPenaltyPlaces: number;
  patch: CarPhysicsPatch;
}

export interface RoundDriverResult {
  position: number;
  qualifyingPosition: number;
  gridPosition: number;
  driverId: string;
  driverName: string;
  driverCode: string;
  teamId: string;
  pointsAwarded: number;
  fastestLap: boolean;
  dnf: boolean;
  dnfReason?: string;
  gridPenaltyApplied: number;
}

export interface CompletedRoundSummary {
  seasonNumber: number;
  roundIndex: number;
  trackId: string;
  weather: 'dry' | 'wet';
  technicalDirectiveIssuedId: string | null;
  results: RoundDriverResult[];
}

export type CareerTyreCompound =
  | 'supersoft'
  | 'soft'
  | 'medium'
  | 'hard'
  | 'intermediate'
  | 'wet';

export type HudFlagStatus = 'green' | 'yellow' | 'vsc' | 'sc' | 'red' | 'chequered';

export interface HudTelemetrySnapshot {
  position: number;
  totalCars: number;
  currentLap: number;
  totalLaps: number;
  gapToLeaderS: number;
  gapAheadS: number | null;
  gapBehindS: number | null;
  speedKmh: number;
  rpm: number;
  maxRpm: number;
  gear: number;
  tyreCompound: CareerTyreCompound;
  tyreSurfaceTempC: [number, number, number, number];
  tyreWearFraction: [number, number, number, number];
  fuelKg: number;
  fuelLapsRemaining: number;
  energySoc: number;
  energyDeploying: boolean;
  drsAvailable: boolean;
  drsActive: boolean;
  flagStatus: HudFlagStatus;
  reliabilityAlert?: string;
}

export interface CareerSaveGame {
  schemaVersion: 1;
  saveId: string;
  createdAtIso: string;
  updatedAtIso: string;
  initialSeed: number;
  prngState: PrngState;
  eraId: EraId;
  seasonNumber: number;
  currentRoundIndex: number;
  weekendPhase: WeekendPhase;
  playerDriverId: string;
  playerTeamId: string;
  calendarTrackIds: readonly string[];
  teams: CareerTeam[];
  drivers: DriverDNA[];
  contracts: DriverContract[];
  engineSuppliers: EngineSupplier[];
  technicalDirectors: TechnicalDirector[];
  technicalDirectives: TechnicalDirective[];
  roundHistory: CompletedRoundSummary[];
  seasonLog: string[];
  driverPoints: Record<string, number>;
  constructorPoints: Record<string, number>;
}
