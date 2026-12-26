/**
 * Thin simulator bridge connecting pure career contracts (src/career/*) to LibreCorsa's
 * F12026CarSim, AiOpponentField, and V4 config JSON envelope serializer.
 *
 * Never mutates base CarSimProfile or CarPhysicsConfig instances.
 */
import type * as THREE from 'three';
import type { VehicleModelId } from '@/types/f1';
import type { BuiltTrackData } from '@/lib/track-data';
import {
  anyBoost,
  boostAvailabilityForEra,
  buildCareerSessionGridEntries,
  careerLaunchReactionS,
  chooseRacecraftAction,
  DEFAULT_REFUEL_RATE_KG_S,
  deriveDriverAiTraits,
  deriveSubSeed,
  DeterministicPrng,
  dirtyAirPaceMult,
  driverDnaToAiBridgeFields,
  evaluateUndercut,
  getEraConfig,
  isIdentityPhysicsPatch,
  launchProfileFor,
  launchSpeedCapMs,
  modulationFor,
  patchCarConfigData,
  planNoRefuelStrategy,
  planRefuelStrategy,
  PressureTracker,
  RACECRAFT_TICK_S,
  racePaceBias,
  rollPressureMicroError,
  staggerTeamStopLaps,
  TeamPitScheduler,
  TYRE_CRITICAL_WEAR,
  tyreManagementPaceMult,
  type BaseChassisId,
  type CarPhysicsPatch,
  type CareerSaveGame,
  type CareerSessionGridEntry,
  type DriverAiTraits,
  type LaunchProfile,
  type RacecraftModulation,
} from '@/career';
import { carConfigToJson } from './transport/vehicle-codes';
import { garageTables } from '@/lib/v4-aids-serializer';
import { F12007_SIM_PROFILE } from './f1-2007/F12007Sim';
import { LC25_SIM_PROFILE } from './f12025-car/Lc25Sim';
import { LC26_SIM_PROFILE } from './f12026-car/Lc26Sim';
import { F12026CarSim, type CarSimProfile } from './f12026-car/F12026CarSim';
import type { CarPhysicsConfig } from './f12026-car/F12026CarConfig';
import { AiOpponentField, type AiDriverDef, type AiGridOrder } from './ai-opponents';
import type {
  CareerAiController,
  CareerAiPitDecision,
  CareerAiPitInput,
  CareerAiStartInput,
  CareerAiStartPlan,
  CareerAiTickInput,
  CareerAiTickOutput,
} from './career-ai-hooks';
import type { DamageLevel } from './car-damage';
import { TrackEnvironment } from './track-environment';
import { DEFAULT_SESSION_CONDITIONS, type WeatherPresetId } from './weather';

const BASE_SIM_PROFILES: Readonly<Record<BaseChassisId, CarSimProfile>> = {
  'f1-2007': F12007_SIM_PROFILE,
  lc25: LC25_SIM_PROFILE,
  lc26: LC26_SIM_PROFILE,
};

export function baseSimProfileForChassis(chassisId: BaseChassisId): CarSimProfile {
  return BASE_SIM_PROFILES[chassisId];
}

/**
 * Applies a Career CarPhysicsPatch onto a base CarSimProfile.
 * Returns `baseProfile` unchanged (same reference) for identity patches, guaranteeing
 * zero impact on quick race or unpatched sessions.
 */
export function applyCarPhysicsPatchToSimProfile(
  baseProfile: CarSimProfile,
  patch: CarPhysicsPatch,
): CarSimProfile {
  if (isIdentityPhysicsPatch(patch)) {
    return baseProfile;
  }

  const patchedConfig = patchCarConfigData(baseProfile.config, patch) as CarPhysicsConfig;
  const baseMass = baseProfile.config.chassis.totalMassKg;
  const patchedMass = patchedConfig.chassis.totalMassKg;
  const massRatio = baseMass / patchedMass;
  const fuelBurnScale = 1 / patch.fuelEfficiencyMult;

  const speedProfile = baseProfile.speedProfile
    ? {
        ...baseProfile.speedProfile,
        massKg: patchedMass + Math.max(0, baseProfile.speedProfile.massKg - baseMass),
        downforceCoef: baseProfile.speedProfile.downforceCoef * patch.downforceMult,
        dragCoef: baseProfile.speedProfile.dragCoef * patch.dragMult,
        muLat: baseProfile.speedProfile.muLat * patch.mechanicalGripMult,
        muLong: baseProfile.speedProfile.muLong * patch.mechanicalGripMult,
        maxBrakeForceN: baseProfile.speedProfile.maxBrakeForceN * patch.brakeTorqueMult,
        maxDrivePowerW:
          baseProfile.speedProfile.maxDrivePowerW *
          (baseProfile.hasErs
            ? 0.8 * patch.icePowerMult + 0.2 * patch.ersDeployMult
            : patch.icePowerMult),
        ...(baseProfile.speedProfile.downforceCoefAt
          ? {
              downforceCoefAt: (vMs: number) =>
                baseProfile.speedProfile!.downforceCoefAt!(vMs) * patch.downforceMult,
            }
          : {}),
      }
    : undefined;

  return {
    ...baseProfile,
    id: patch.patchId,
    model: (baseProfile.model ?? baseProfile.id) as VehicleModelId,
    config: patchedConfig,
    ...(baseProfile.fuelFlowKgS !== undefined
      ? { fuelFlowKgS: baseProfile.fuelFlowKgS * fuelBurnScale }
      : {}),
    ...(baseProfile.fuelLPerS1000Rpm !== undefined
      ? { fuelLPerS1000Rpm: baseProfile.fuelLPerS1000Rpm * fuelBurnScale }
      : {}),
    ...(baseProfile.fuelFlowCurveKgS
      ? {
          fuelFlowCurveKgS: baseProfile.fuelFlowCurveKgS.map(([rpm, flow]): [number, number] => [
            rpm,
            flow * fuelBurnScale,
          ]),
        }
      : {}),
    padLateralMu: baseProfile.padLateralMu * patch.mechanicalGripMult,
    braking: {
      ...baseProfile.braking,
      lowG: baseProfile.braking.lowG * patch.mechanicalGripMult * massRatio,
      aeroG: baseProfile.braking.aeroG * patch.downforceMult * massRatio,
    },
    ...(speedProfile ? { speedProfile } : {}),
  };
}

/** Instantiates a single F12026CarSim using the entry's patched base chassis profile. */
export function createCareerEntrySim(
  track: BuiltTrackData,
  trackRoot: THREE.Object3D | null,
  entry: CareerSessionGridEntry,
  opts?: { aiLite?: boolean },
): F12026CarSim {
  const baseProfile = baseSimProfileForChassis(entry.patch.baseChassisId);
  const patchedProfile = applyCarPhysicsPatchToSimProfile(baseProfile, entry.patch);
  const sim = new F12026CarSim(
    track,
    trackRoot,
    patchedProfile,
    opts?.aiLite ? { aiLite: true } : undefined,
  );
  if (opts?.aiLite) {
    sim.aiAutoTyres = true;
  }
  return sim;
}

/**
 * Serializes a patched career car configuration into the JSON envelope accepted by
 * V4's `registerCarConfigJson(customCode, json)`.
 */
export function serializePatchedCareerV4Envelope(patch: CarPhysicsPatch): string {
  const baseProfile = baseSimProfileForChassis(patch.baseChassisId);
  const patchedProfile = applyCarPhysicsPatchToSimProfile(baseProfile, patch);
  const garage = garageTables(patch.baseChassisId);
  return `{\n"config": ${carConfigToJson(patchedProfile.config)},\n"garage": ${JSON.stringify(garage)},\n"carId": ${JSON.stringify(patch.baseChassisId)}\n}`;
}

interface CareerAiCarState {
  entry: CareerSessionGridEntry;
  traits: DriverAiTraits;
  prng: DeterministicPrng;
  launchProfile: LaunchProfile;
  gridSlot: number;
  pressureTracker: PressureTracker;
  lastEvalSlot: number;
  modulation: RacecraftModulation;
  fuelPerLapKg: number;
  tankKg: number;
  tyreDegSPerLap: number;
  refuelQueue: number[];
  lastPitLap: number;
}

const DEFAULT_MODULATION: RacecraftModulation = {
  aggressionAdd: 0,
  defendAdd: 0,
  attackSidePref: 0,
  paceMult: 1,
  ersIntent: null,
};

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/**
 * Adapts the pure 3-layer Career AI (src/career/ai/*) to AiOpponentField's CareerAiController hooks.
 * All stochastic decisions run off per-car PRNGs derived deterministically from `roundSeed`.
 */
export function createCareerAiController(
  save: CareerSaveGame,
  entries: readonly CareerSessionGridEntry[],
  roundSeed: number,
  forceCustomGrid = false,
): CareerAiController {
  const era = getEraConfig(save.eraId);
  const boost = boostAvailabilityForEra(era.rules);
  const allowBoostSystems = anyBoost(boost);
  const chassisLaunchMs2 = era.baseChassisId === 'f1-2007' ? 10.5 : 11.0;
  const teamScheduler = new TeamPitScheduler();

  const teamOrder = new Map<string, number>();
  for (const e of entries) {
    if (!teamOrder.has(e.teamId)) teamOrder.set(e.teamId, teamOrder.size);
  }

  const states = new Map<string, CareerAiCarState>();
  for (const entry of entries) {
    const traits = deriveDriverAiTraits(entry.driver);
    const prng = new DeterministicPrng(deriveSubSeed(roundSeed, `ai:init:${entry.effectiveCode}`));
    states.set(entry.effectiveCode, {
      entry,
      traits,
      prng,
      launchProfile: launchProfileFor(traits, entry.carSlot, chassisLaunchMs2, 0),
      gridSlot: entry.carSlot,
      pressureTracker: new PressureTracker(),
      lastEvalSlot: -1,
      modulation: DEFAULT_MODULATION,
      fuelPerLapKg: era.baseChassisId === 'f1-2007' ? 2.6 : 1.9,
      tankKg: era.baseChassisId === 'f1-2007' ? 96 : 110,
      tyreDegSPerLap: 0.18,
      refuelQueue: [],
      lastPitLap: -999,
    });
  }

  return {
    onRaceStart(input: CareerAiStartInput): CareerAiStartPlan {
      teamScheduler.reset();
      const perCar = new Map<string, { launchReactS?: number; pitLaps: number[]; startFuelKg: number | null }>();
      const baseFuelPerLap = input.fuelLap?.kgPerLap ?? (era.baseChassisId === 'f1-2007' ? 2.6 : 1.9);
      const tankKg = input.fuelLap?.tankKg ?? (era.baseChassisId === 'f1-2007' ? 96 : 110);
      const ordered = [...input.cars].sort((a, b) => a.gridSlot - b.gridSlot);

      const rawPlans: Array<{
        code: string;
        teamId: string;
        stopLaps: number[];
        startFuelKg: number;
      }> = [];

      for (const car of ordered) {
        const st = states.get(car.code);
        if (!st) continue;
        st.prng = new DeterministicPrng(deriveSubSeed(roundSeed, `ai:r${input.raceCount}:${car.code}`));
        st.gridSlot = car.gridSlot;
        st.launchProfile = launchProfileFor(st.traits, car.gridSlot, chassisLaunchMs2, 0);
        st.pressureTracker.reset();
        st.lastEvalSlot = -1;
        st.modulation = DEFAULT_MODULATION;
        st.refuelQueue = [];
        st.lastPitLap = -999;
        st.fuelPerLapKg = baseFuelPerLap / st.entry.patch.fuelEfficiencyMult;
        st.tankKg = tankKg;
        st.tyreDegSPerLap = 0.18 * st.entry.patch.tyreWearMult * (1.15 - 0.3 * st.traits.tyreCare);

        const launchReactS = careerLaunchReactionS(st.traits, car.gridSlot, st.prng.nextFloat());
        if (!input.hasPitLane || input.raceLaps < 3) {
          const startFuelKg = input.fuelLap
            ? Math.min(tankKg, st.fuelPerLapKg * (input.raceLaps + 1.5))
            : null;
          perCar.set(car.code, { launchReactS, pitLaps: [], startFuelKg });
          continue;
        }

        const tyreLifeLaps = Math.max(
          4,
          Math.round((8.5 / st.entry.patch.tyreWearMult) * (0.85 + 0.3 * st.traits.tyreCare)),
        );
        const plan = era.rules.refuelingAllowed
          ? planRefuelStrategy({
              raceLaps: input.raceLaps,
              fuelPerLapKg: st.fuelPerLapKg,
              tankCapacityKg: tankKg,
              pitLaneLossS: input.pitLaneLossS,
              tyreLifeLaps,
              tyreDegSPerLap: st.tyreDegSPerLap,
              reserveLaps: 2.0,
              minStops: 1,
              maxStops: 2,
            })
          : planNoRefuelStrategy({
              raceLaps: input.raceLaps,
              fuelPerLapKg: st.fuelPerLapKg,
              tankCapacityKg: tankKg,
              pitLaneLossS: input.pitLaneLossS,
              tyreLifeLaps,
              tyreDegSPerLap: st.tyreDegSPerLap,
              twoCompoundRule: era.rules.twoDryCompoundsRequired,
              reserveLaps: 1.5,
              maxStops: 2,
            });

        const minStopLap = input.raceLaps >= 4 ? 2 : 1;
        const maxStopLap = Math.max(minStopLap, input.raceLaps - 2);
        const teamIdx = teamOrder.get(st.entry.teamId) ?? 0;
        const teamSeedHash = deriveSubSeed(roundSeed, `pitwin:${st.entry.teamId}`);
        const windowOffset = ((teamIdx + teamSeedHash) % 3) - 1;
        const offsetStops = plan.stopLaps.map((lap) => clamp(lap + windowOffset, minStopLap, maxStopLap));

        rawPlans.push({
          code: car.code,
          teamId: st.entry.teamId,
          stopLaps: offsetStops,
          startFuelKg: plan.startFuelKg,
        });
        perCar.set(car.code, { launchReactS, pitLaps: [], startFuelKg: plan.startFuelKg });
      }

      const staggered = staggerTeamStopLaps(rawPlans, input.raceLaps);
      for (const rp of rawPlans) {
        const st = states.get(rp.code);
        const entryOut = perCar.get(rp.code);
        if (!st || !entryOut) continue;
        const pitLaps = staggered.get(rp.code) ?? [];
        entryOut.pitLaps = pitLaps;
        if (era.rules.refuelingAllowed && pitLaps.length > 0) {
          entryOut.startFuelKg = Math.min(tankKg, st.fuelPerLapKg * (pitLaps[0] + 2.0));
          const queue: number[] = [];
          for (let i = 0; i < pitLaps.length; i++) {
            const nextLap = i + 1 < pitLaps.length ? pitLaps[i + 1] : input.raceLaps;
            const stintLaps = Math.max(1, nextLap - pitLaps[i]);
            queue.push(Math.min(tankKg, st.fuelPerLapKg * (stintLaps + 2.0)));
          }
          st.refuelQueue = queue;
        }
      }

      const pitStopsRequired =
        input.hasPitLane &&
        input.raceLaps >= 3 &&
        (era.rules.refuelingAllowed || era.rules.twoDryCompoundsRequired)
          ? 1
          : 0;
      return {
        pitStopsRequired,
        twoDryCompounds: era.rules.twoDryCompoundsRequired,
        perCar,
      };
    },

    launchSpeedCapMs(
      code: string,
      raceTimeS: number,
      launchReactS: number,
      wetLevel: number,
      lapsDone: number,
      distM: number,
    ): number {
      const st = states.get(code);
      if (!st || lapsDone > 0 || distM >= 350) return Infinity;
      const profile =
        wetLevel > 0
          ? launchProfileFor(st.traits, st.gridSlot, chassisLaunchMs2, wetLevel)
          : st.launchProfile;
      return launchSpeedCapMs(profile, raceTimeS - launchReactS);
    },

    evaluateTick(input: CareerAiTickInput): CareerAiTickOutput {
      const st = states.get(input.code);
      if (!st) {
        return {
          paceMult: 1,
          aggressionAdd: 0,
          defendAdd: 0,
          attackSidePref: 0,
          ersIntent: null,
          allowBoostSystems,
          pressureError: null,
        };
      }

      const dirtyMult = dirtyAirPaceMult({
        gapAheadS: input.gapAheadS,
        fastCorner: input.fastCorner,
        sensitivity: st.entry.patch.dirtyAirSensitivityMult,
        traits: st.traits,
      });
      const tyreMult = tyreManagementPaceMult({
        traits: st.traits,
        surfaceTempC: input.surfaceTempC,
        wearToCliff: input.tyreWearToCliff,
        strictness: st.entry.patch.tyreWindowStrictness,
        wet: input.wetLevel > 0.35,
      });

      const slot = Math.floor(input.raceTimeS / RACECRAFT_TICK_S + 1e-6);
      if (slot > st.lastEvalSlot) {
        st.lastEvalSlot = slot;
        const fuelMarginLaps = input.fuelKg / Math.max(0.1, st.fuelPerLapKg) - input.lapsLeft;
        const { action } = chooseRacecraftAction(
          {
            gapAheadS: input.gapAheadS,
            gapBehindS: input.gapBehindS,
            closingAheadMs: input.closingAheadMs,
            closingBehindMs: input.closingBehindMs,
            cornerAhead: input.cornerAhead,
            insideRoomM: input.insideRoomM,
            outsideRoomM: input.outsideRoomM,
            soc: input.soc,
            fuelMarginLaps,
            tyreWearToCliff: input.tyreWearToCliff,
            wetLevel: input.wetLevel,
            lapsDone: input.lapsDone,
            lapsLeft: input.lapsLeft,
          },
          st.traits,
          boost,
          st.prng,
        );
        st.modulation = modulationFor(action, st.traits);
      }

      let pressureError: CareerAiTickOutput['pressureError'] = null;
      if (!input.yellow && input.lapsDone >= 1 && input.racing) {
        const ev = st.pressureTracker.update(input.inCorner, input.gapBehindS);
        if (ev === 'entry' && input.canRollMistake) {
          const err = rollPressureMicroError({
            streak: st.pressureTracker.streak,
            composure01: st.traits.composure,
            braking: input.braking,
            wetLevel: input.wetLevel,
            prng: st.prng,
          });
          if (err) {
            st.pressureTracker.streak = 0;
            pressureError = {
              kind: err.kind === 'lockup' ? 'lockup' : 'missed_apex',
              durationS: err.kind === 'lockup' ? 1.2 : 1.0,
              severity: err.severity * 0.58,
              cornerSide: input.insideSign || 1,
            };
          }
        }
      }

      return {
        paceMult: dirtyMult * tyreMult * (1 + racePaceBias(st.traits)) * st.modulation.paceMult,
        aggressionAdd: st.modulation.aggressionAdd,
        defendAdd: st.modulation.defendAdd,
        attackSidePref: st.modulation.attackSidePref,
        ersIntent: st.modulation.ersIntent,
        allowBoostSystems,
        pressureError,
      };
    },

    decidePitStop(input: CareerAiPitInput): CareerAiPitDecision {
      const st = states.get(input.code);
      if (!st || input.stopLapsLeft < 1) {
        return { stopNow: false, consumePlanned: false };
      }

      const damageCritical = input.damageOn && input.damageOverall >= 0.35 && input.lapsLeft >= 2;
      const tyreCritical = input.tyreWearToCliff >= TYRE_CRITICAL_WEAR;
      const fuelCritical =
        era.rules.refuelingAllowed && input.fuelKg > 0 && input.fuelKg < st.fuelPerLapKg * 1.5;
      const lastChanceMandatory =
        input.stopLapsLeft === 1 && input.pitStopsDone < input.pitStopsRequired;
      const critical = damageCritical || tyreCritical || fuelCritical || lastChanceMandatory;

      const plannedLap = input.plannedLaps.length > 0 ? input.plannedLaps[0] : null;
      let wantStop = false;
      let consumePlanned = false;
      let nextPlannedLaps: number[] | undefined;

      if (!era.rules.refuelingAllowed && plannedLap !== null) {
        const call = evaluateUndercut({
          lap: input.lap,
          plannedStopLap: plannedLap,
          lapsLeft: input.lapsLeft,
          gapAheadS: input.gapAheadS,
          aheadInTraffic: input.aheadInTraffic,
          aheadTyreAgeLaps: input.aheadTyreAgeLaps,
          myTyreAgeLaps: input.myTyreAgeLaps,
          myWearToCliff: input.tyreWearToCliff,
          tyreDegSPerLap: st.tyreDegSPerLap,
          aheadJustPitted: input.aheadJustPitted,
        });
        if (call === 'UNDERCUT') {
          wantStop = true;
          consumePlanned = true;
        } else if (call === 'OVERCUT' && plannedLap <= input.lap && !critical && input.stopLapsLeft >= 2) {
          nextPlannedLaps = [
            Math.min(input.lap + 1, input.lap + input.stopLapsLeft - 1),
            ...input.plannedLaps.slice(1),
          ];
          return { stopNow: false, consumePlanned: false, nextPlannedLaps };
        }
      }

      if (!wantStop && plannedLap !== null && plannedLap <= input.lap) {
        wantStop = true;
        consumePlanned = true;
      } else if (
        !wantStop &&
        (critical || (input.tyreWearToCliff + input.lapWear >= 1 && input.lapsLeft >= 3))
      ) {
        wantStop = true;
        consumePlanned = input.plannedLaps.length > 0;
      }

      if (!wantStop) {
        return { stopNow: false, consumePlanned: false };
      }

      const allowed =
        !(input.teammatePittingNow && !critical) &&
        teamScheduler.request(st.entry.teamId, input.code, input.lap, critical);

      if (!allowed) {
        if (input.stopLapsLeft >= 2 && input.plannedLaps.length > 0) {
          const deferredLap = Math.min(input.lap + 1, input.lap + input.stopLapsLeft - 1);
          nextPlannedLaps = [deferredLap, ...input.plannedLaps.slice(1)];
        }
        return { stopNow: false, consumePlanned: false, nextPlannedLaps };
      }

      if (era.rules.refuelingAllowed) {
        const queued = st.refuelQueue.shift();
        const needed = Math.min(st.tankKg, st.fuelPerLapKg * (Math.max(1, input.lapsLeft - 1) + 2.0));
        const refuelKg = st.refuelQueue.length === 0 ? Math.max(queued ?? 0, needed) : (queued ?? needed);
        const clampedFuelKg = Math.min(st.tankKg, refuelKg);
        const refuelTimeS = clampedFuelKg / DEFAULT_REFUEL_RATE_KG_S;
        return { stopNow: true, consumePlanned, refuelKg: clampedFuelKg, refuelTimeS };
      }

      return { stopNow: true, consumePlanned };
    },

    allowWeatherStop(
      code: string,
      lap: number,
      critical: boolean,
      teammatePittingNow: boolean,
    ): boolean {
      const st = states.get(code);
      if (!st) return true;
      if (teammatePittingNow && !critical) return false;
      return teamScheduler.request(st.entry.teamId, code, lap, critical);
    },

    onPitServiced(code: string, lapsDone: number): void {
      const st = states.get(code);
      if (st) st.lastPitLap = lapsDone;
    },

    areTeammates(codeA: string, codeB: string): boolean {
      const a = states.get(codeA);
      const b = states.get(codeB);
      return a !== undefined && b !== undefined && a.entry.teamId === b.entry.teamId;
    },

    assignStartingGrid(): ReadonlyMap<string, number> | null {
      const anyPenalty = entries.some((e) => e.gridPenaltyPlaces > 0);
      if (!forceCustomGrid && !anyPenalty) return null;
      const map = new Map<string, number>();
      for (const e of entries) {
        map.set(e.effectiveCode, e.carSlot);
      }
      return map;
    },
  };
}

export interface BuildCareerFieldOptions {
  maxCars?: number;
  skill?: number;
  weather?: WeatherPresetId;
  spectate?: boolean;
  learning?: boolean;
  damage?: DamageLevel;
  gridOrder?: AiGridOrder;
}

export interface BuiltCareerAiField {
  field: AiOpponentField;
  playerSim: F12026CarSim;
  env: TrackEnvironment;
  entries: CareerSessionGridEntry[];
}

/**
 * Constructs a deterministic AiOpponentField where every car runs the era's shared
 * base chassis differentiated solely by its team CarPhysicsPatch and DriverDNA.
 */
export function buildCareerAiOpponentField(
  track: BuiltTrackData,
  trackRoot: THREE.Object3D | null,
  save: CareerSaveGame,
  opts?: BuildCareerFieldOptions,
): BuiltCareerAiField {
  const weather: WeatherPresetId = opts?.weather ?? 'clear';
  const spectate = opts?.spectate ?? false;
  const isWet = weather === 'light_rain' || weather === 'heavy_rain' || weather === 'drying';

  const entries = buildCareerSessionGridEntries(save, opts?.maxCars);
  if (entries.length === 0) {
    throw new Error('buildCareerAiOpponentField: career save produced an empty grid');
  }

  const playerEntry = entries.find((e) => e.isPlayer) ?? entries[0];
  const opponentEntries = spectate ? entries : entries.filter((e) => e !== playerEntry);

  const playerSim = createCareerEntrySim(track, trackRoot, playerEntry, { aiLite: false });
  const peers = opponentEntries.map((entry) =>
    createCareerEntrySim(track, trackRoot, entry, { aiLite: true }),
  );
  const aiDrivers: AiDriverDef[] = opponentEntries.map((entry) => {
    const bridge = driverDnaToAiBridgeFields(entry.driver, isWet);
    return {
      code: entry.effectiveCode,
      name: entry.driver.name,
      teamColorHex: entry.teamColorHex,
      pace: bridge.pace,
      aggression: bridge.aggression,
      consistencyBias: bridge.consistencyBias,
    };
  });

  const env = new TrackEnvironment(track, { ...DEFAULT_SESSION_CONDITIONS, weather });
  const roundSeed = deriveSubSeed(
    save.initialSeed,
    `s${save.seasonNumber}:r${save.currentRoundIndex}`,
  );
  const careerAi = createCareerAiController(save, entries, roundSeed, !spectate);

  const field = new AiOpponentField(track, playerSim, aiDrivers, env, {
    skill: opts?.skill ?? 70,
    seed: roundSeed,
    learning: opts?.learning ?? true,
    spectate,
    trackId: track.id,
    gridOrder: opts?.gridOrder ?? 'pace',
    damage: opts?.damage ?? 'reduced',
    peers,
    careerAi,
  });

  return { field, playerSim, env, entries };
}

/**
 * Constructs a playable AiOpponentField around DriveSession's own patched playerCar and TrackEnvironment,
 * applying full Phase 2 3-layer Career AI and PU grid penalties to all 20 cars.
 */
export function buildPlayableCareerOpponentField(args: {
  track: BuiltTrackData;
  trackRoot: THREE.Object3D | null;
  playerCar: F12026CarSim;
  env: TrackEnvironment;
  save: CareerSaveGame;
  skill?: number;
  entries?: CareerSessionGridEntry[];
}): AiOpponentField {
  const entries =
    args.entries ?? buildCareerSessionGridEntries(args.save, undefined, { applyQualifyingOrder: true });
  const playerEntry = entries.find((e) => e.isPlayer) ?? entries[0];
  const opponentEntries = entries.filter((e) => e !== playerEntry);
  const isWet = args.env.weather.lineWaterMm > 0.25;

  const peers = opponentEntries.map((entry) =>
    createCareerEntrySim(args.track, args.trackRoot, entry, { aiLite: true }),
  );
  const aiDrivers: AiDriverDef[] = opponentEntries.map((entry) => {
    const bridge = driverDnaToAiBridgeFields(entry.driver, isWet);
    return {
      code: entry.effectiveCode,
      name: entry.driver.name,
      teamColorHex: entry.teamColorHex,
      pace: bridge.pace,
      aggression: bridge.aggression,
      consistencyBias: bridge.consistencyBias,
    };
  });

  const roundSeed = deriveSubSeed(
    args.save.initialSeed,
    `s${args.save.seasonNumber}:r${args.save.currentRoundIndex}`,
  );
  const careerAi = createCareerAiController(args.save, entries, roundSeed, true);

  return new AiOpponentField(args.track, args.playerCar, aiDrivers, args.env, {
    skill: args.skill ?? 76,
    seed: roundSeed,
    learning: true,
    spectate: false,
    trackId: args.track.id,
    gridOrder: 'pace',
    damage: 'reduced',
    peers,
    careerAi,
  });
}
