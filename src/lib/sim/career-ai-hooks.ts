/**
 * Decoupled hook interfaces between AiOpponentField and Career Mode's 3-layer AI adapter.
 * Quick Race leaves `options.careerAi` undefined so zero career logic runs in non-career sessions.
 */

export interface CareerAiStartInput {
  standing: boolean;
  raceCount: number;
  raceLaps: number;
  hasPitLane: boolean;
  pitLaneLossS: number;
  fuelLap: { kgPerLap: number; tankKg: number } | null;
  cars: Array<{ code: string; gridSlot: number; isPlayer: boolean; basePace: number }>;
}

export interface CareerAiStartPlan {
  pitStopsRequired: number;
  twoDryCompounds: boolean;
  perCar: Map<string, { launchReactS?: number; pitLaps: number[]; startFuelKg: number | null }>;
}

export interface CareerAiTickInput {
  code: string;
  raceTimeS: number;
  lapsDone: number;
  lapsLeft: number;
  speedMs: number;
  gapAheadS: number | null;
  gapBehindS: number | null;
  closingAheadMs: number;
  closingBehindMs: number;
  inCorner: boolean;
  fastCorner: boolean;
  cornerAhead: boolean;
  insideRoomM: number;
  outsideRoomM: number;
  braking: boolean;
  soc: number;
  fuelKg: number;
  surfaceTempC: number;
  tyreWearToCliff: number;
  wetLevel: number;
  yellow: boolean;
  racing: boolean;
  canRollMistake: boolean;
  insideSign: number;
}

export interface CareerAiTickOutput {
  paceMult: number;
  aggressionAdd: number;
  defendAdd: number;
  attackSidePref: 1 | -1 | 0;
  ersIntent: 'conserve' | 'balanced' | 'attack' | null;
  allowBoostSystems: boolean;
  pressureError: {
    kind: 'lockup' | 'missed_apex';
    durationS: number;
    severity: number;
    cornerSide: number;
  } | null;
}

export interface CareerAiPitInput {
  code: string;
  lap: number;
  lapsDone: number;
  lapsLeft: number;
  stopLapsLeft: number;
  pitStopsDone: number;
  pitStopsRequired: number;
  plannedLaps: number[];
  tyreWearToCliff: number;
  lapWear: number;
  myTyreAgeLaps: number;
  damageOverall: number;
  damageOn: boolean;
  fuelKg: number;
  gapAheadS: number | null;
  aheadInTraffic: boolean;
  aheadTyreAgeLaps: number;
  aheadJustPitted: boolean;
  teammatePittingNow: boolean;
}

export interface CareerAiPitDecision {
  stopNow: boolean;
  consumePlanned: boolean;
  nextPlannedLaps?: number[];
  repairOnly?: boolean;
  refuelKg?: number;
  refuelTimeS?: number;
}

export interface CareerAiController {
  onRaceStart(input: CareerAiStartInput): CareerAiStartPlan;
  launchSpeedCapMs(
    code: string,
    raceTimeS: number,
    launchReactS: number,
    wetLevel: number,
    lapsDone: number,
    distM: number,
  ): number;
  evaluateTick(input: CareerAiTickInput): CareerAiTickOutput;
  decidePitStop(input: CareerAiPitInput): CareerAiPitDecision;
  allowWeatherStop(code: string, lap: number, critical: boolean, teammatePittingNow: boolean): boolean;
  onPitServiced(code: string, lapsDone: number): void;
  areTeammates(codeA: string, codeB: string): boolean;
  /** Optional custom starting grid mapping driver code -> gridSlot (0-based). Return null to keep default grid ordering. */
  assignStartingGrid?(cars: readonly { code: string; isPlayer: boolean }[]): ReadonlyMap<string, number> | null;
}
