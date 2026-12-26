/**
 * Career save creation, PU component allocation / grid penalties, and session grid assembly.
 * Zero external imports.
 */
import { getEraConfig } from './eras';
import { computeTeamCarPhysicsPatch, type PatchCompositionContext } from './physics_patcher';
import { deriveSubSeed, DeterministicPrng } from './prng';
import { generateCareerRoster } from './roster';
import type {
  CarPhysicsPatch,
  CareerSaveGame,
  CareerSessionGridEntry,
  CareerTeam,
  DriverDNA,
  EraConfig,
  EraId,
  PuComponentKind,
  TeamComponentPool,
} from './types';

export interface CreateCareerSaveOptions {
  saveId?: string;
  seed: number;
  eraId: EraId;
  playerName: string;
  playerCode: string;
  playerTeamId?: string;
  calendarTrackIds?: readonly string[];
  nowIso?: string;
}

export function createNewCareerSave(opts: CreateCareerSaveOptions): CareerSaveGame {
  const era = getEraConfig(opts.eraId);
  const seed = opts.seed >>> 0;
  const prng = new DeterministicPrng(seed);
  const roster = generateCareerRoster(prng, {
    era,
    playerName: opts.playerName,
    playerCode: opts.playerCode,
    playerTeamId: opts.playerTeamId,
  });

  const driverPoints: Record<string, number> = {};
  for (const driver of roster.drivers) {
    driverPoints[driver.id] = 0;
  }
  const constructorPoints: Record<string, number> = {};
  for (const team of roster.teams) {
    constructorPoints[team.id] = 0;
  }

  const nowIso = opts.nowIso ?? '2026-01-01T00:00:00.000Z';
  const saveId = opts.saveId ?? `f1c_${opts.eraId}_${seed.toString(16).padStart(8, '0')}`;

  return {
    schemaVersion: 1,
    saveId,
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
    initialSeed: seed,
    prngState: prng.getState(),
    eraId: opts.eraId,
    seasonNumber: 1,
    currentRoundIndex: 0,
    weekendPhase: 'PRE_SEASON',
    playerDriverId: roster.playerDriverId,
    playerTeamId: roster.playerTeamId,
    calendarTrackIds: opts.calendarTrackIds ? [...opts.calendarTrackIds] : [...era.defaultTrackIds],
    teams: roster.teams,
    drivers: roster.drivers,
    contracts: roster.contracts,
    engineSuppliers: roster.engineSuppliers,
    technicalDirectors: roster.technicalDirectors,
    technicalDirectives: [],
    roundHistory: [],
    seasonLog: [`Temporada 1 (${era.name}) iniciada.`],
    driverPoints,
    constructorPoints,
  };
}

/** Resolves the composition context (supplier, technical director, active TDs) for a team in a save. */
export function buildPatchContextForTeam(
  save: CareerSaveGame,
  team: CareerTeam,
): PatchCompositionContext {
  const supplier = save.engineSuppliers.find((s) => s.id === team.engineSupplierId) ?? null;
  const technicalDirector =
    team.technicalDirectorId !== null
      ? (save.technicalDirectors.find((td) => td.id === team.technicalDirectorId) ?? null)
      : null;
  return {
    supplier,
    technicalDirector,
    technicalDirectives: save.technicalDirectives,
  };
}

/** Convenience helper computing a car's current CarPhysicsPatch using full save context. */
export function computeSaveCarPhysicsPatch(
  save: CareerSaveGame,
  teamId: string,
  carIndex: 0 | 1,
): CarPhysicsPatch {
  const era = getEraConfig(save.eraId);
  const team = save.teams.find((t) => t.id === teamId);
  if (!team) {
    throw new Error(`Unknown teamId: ${teamId}`);
  }
  return computeTeamCarPhysicsPatch(team, carIndex, era, buildPatchContextForTeam(save, team));
}

/** Compact single-number car performance index (~85..115) for Hub rankings. */
export function computePatchPerformanceIndex(patch: CarPhysicsPatch): number {
  const raw =
    100 +
    (patch.icePowerMult - 1) * 180 +
    (patch.ersDeployMult - 1) * 55 +
    (patch.downforceMult - 1) * 195 +
    (1 - patch.dragMult) * 135 +
    (patch.mechanicalGripMult - 1) * 140 -
    patch.massDeltaKg * 0.18 -
    patch.porpoisingSeverity * 6.5 -
    (patch.tyreWearMult - 1) * 8;
  return Number(raw.toFixed(2));
}

/** Previews the grid penalty (+0, +10, or +5) that fitting a brand-new unit of `kind` will incur. */
export function previewNextComponentPenalty(
  pool: TeamComponentPool,
  kind: PuComponentKind,
  era: EraConfig,
): number {
  const allocation = era.rules.componentAllocation[kind];
  if (allocation <= 0) return 0;
  const nextUnitIndex = pool.units[kind].length + 1;
  if (nextUnitIndex <= allocation) return 0;
  return pool.extraReplacementsTaken[kind] === 0
    ? era.rules.firstExtraComponentGridPenalty
    : era.rules.subsequentExtraComponentGridPenalty;
}

/**
 * Fits a fresh PU/gearbox component unit into a car's pool.
 * Within the season allocation: no grid penalty.
 * Beyond the allocation: +10 places on the first extra unit, +5 on each subsequent extra unit
 * (configurable via era.rules).
 */
export function takeExtraPuComponent(
  pool: TeamComponentPool,
  kind: PuComponentKind,
  era: EraConfig,
): TeamComponentPool {
  const allocation = era.rules.componentAllocation[kind];
  if (allocation <= 0) {
    return pool;
  }
  const existing = pool.units[kind];
  const nextUnitIndex = existing.length + 1;
  const isExtra = nextUnitIndex > allocation;
  const prevExtras = pool.extraReplacementsTaken[kind];
  const penalty = previewNextComponentPenalty(pool, kind, era);

  const nextUnits = [
    ...existing,
    {
      unitIndex: nextUnitIndex,
      kind,
      wear: 0,
      thermalDamage: 0,
      failed: false,
    },
  ];

  return {
    units: {
      ...pool.units,
      [kind]: nextUnits,
    },
    fittedIndex: {
      ...pool.fittedIndex,
      [kind]: nextUnits.length - 1,
    },
    extraReplacementsTaken: {
      ...pool.extraReplacementsTaken,
      [kind]: isExtra ? prevExtras + 1 : prevExtras,
    },
    pendingGridPenaltyPlaces: pool.pendingGridPenaltyPlaces + penalty,
  };
}

/** Switches back to an existing healthy unit already in the pool (0 grid penalty). */
export function switchFittedPuComponent(
  pool: TeamComponentPool,
  kind: PuComponentKind,
  unitArrayIndex: number,
): TeamComponentPool {
  const list = pool.units[kind];
  if (!list || unitArrayIndex < 0 || unitArrayIndex >= list.length) {
    return pool;
  }
  return {
    ...pool,
    fittedIndex: {
      ...pool.fittedIndex,
      [kind]: unitArrayIndex,
    },
  };
}

/** Installs a brand-new PU/gearbox component on a team's car directly inside the savegame. */
export function installNewTeamPuComponent(
  save: CareerSaveGame,
  teamId: string,
  carIndex: 0 | 1,
  kind: PuComponentKind,
): { save: CareerSaveGame; penaltyApplied: number } {
  const era = getEraConfig(save.eraId);
  const team = save.teams.find((t) => t.id === teamId);
  if (!team) {
    return { save, penaltyApplied: 0 };
  }
  const prevPool = team.componentPools[carIndex];
  const penaltyApplied = previewNextComponentPenalty(prevPool, kind, era);
  const nextPool = takeExtraPuComponent(prevPool, kind, era);
  const nextPools: [TeamComponentPool, TeamComponentPool] =
    carIndex === 0 ? [nextPool, team.componentPools[1]] : [team.componentPools[0], nextPool];
  const nextTeams = save.teams.map((t) =>
    t.id === teamId ? { ...t, componentPools: nextPools } : t,
  );
  const logEntry =
    penaltyApplied > 0
      ? `${team.name} (Carro ${carIndex + 1}) trocou ${kind.toUpperCase()} extra (+${penaltyApplied} posições no grid).`
      : `${team.name} (Carro ${carIndex + 1}) instalou novo ${kind.toUpperCase()} dentro da alocação.`;
  return {
    save: {
      ...save,
      teams: nextTeams,
      seasonLog: [...save.seasonLog.slice(-49), logEntry],
    },
    penaltyApplied,
  };
}

export function switchTeamFittedPuComponent(
  save: CareerSaveGame,
  teamId: string,
  carIndex: 0 | 1,
  kind: PuComponentKind,
  unitArrayIndex: number,
): CareerSaveGame {
  const team = save.teams.find((t) => t.id === teamId);
  if (!team) return save;
  const nextPool = switchFittedPuComponent(team.componentPools[carIndex], kind, unitArrayIndex);
  const nextPools: [TeamComponentPool, TeamComponentPool] =
    carIndex === 0 ? [nextPool, team.componentPools[1]] : [team.componentPools[0], nextPool];
  return {
    ...save,
    teams: save.teams.map((t) => (t.id === teamId ? { ...t, componentPools: nextPools } : t)),
  };
}

export interface BuildGridEntriesOptions {
  applyQualifyingOrder?: boolean;
}

/**
 * Builds the deterministic session grid entries for the active round, attaching
 * each car's composed CarPhysicsPatch and applying PU grid penalties (+10 / +5).
 * Always retains the player car when maxCars trims the field, and resolves any
 * 3-letter code collisions via altCode.
 */
export function buildCareerSessionGridEntries(
  save: CareerSaveGame,
  maxCars?: number,
  opts?: BuildGridEntriesOptions,
): CareerSessionGridEntry[] {
  const era = getEraConfig(save.eraId);
  const driverById = new Map<string, DriverDNA>();
  for (const d of save.drivers) {
    driverById.set(d.id, d);
  }

  const allEntries: CareerSessionGridEntry[] = [];
  for (const team of save.teams) {
    const ctx = buildPatchContextForTeam(save, team);
    for (const carIdx of [0, 1] as const) {
      const driverId = team.driverIds[carIdx];
      const driver = driverById.get(driverId);
      if (!driver) continue;
      const patch = computeTeamCarPhysicsPatch(team, carIdx, era, ctx);
      const pool = team.componentPools[carIdx];
      allEntries.push({
        carSlot: 0,
        qualifyingRank: 0,
        startingGridPosition: 0,
        isPlayer: driver.id === save.playerDriverId,
        driver,
        effectiveCode: driver.code,
        teamId: team.id,
        teamName: team.name,
        teamColorHex: team.primaryColorHex,
        carIndexInTeam: carIdx,
        gridPenaltyPlaces: pool.pendingGridPenaltyPlaces,
        patch,
      });
    }
  }

  let selected: CareerSessionGridEntry[];
  if (maxCars !== undefined && maxCars > 0 && maxCars < allEntries.length) {
    const playerEntry = allEntries.find((e) => e.isPlayer);
    const nonPlayer = allEntries.filter((e) => !e.isPlayer);
    if (playerEntry) {
      selected = [playerEntry, ...nonPlayer.slice(0, maxCars - 1)];
    } else {
      selected = allEntries.slice(0, maxCars);
    }
  } else {
    selected = allEntries;
  }

  // Compute deterministic qualifying order from CarPhysicsPatch + DriverDNA + round scatter.
  const scored = selected.map((entry) => {
    const team = save.teams.find((t) => t.id === entry.teamId);
    const qualiBias = team ? team.philosophy.qualiVsRaceBias : 0;
    const rng = new DeterministicPrng(
      deriveSubSeed(save.initialSeed, `quali:s${save.seasonNumber}:r${save.currentRoundIndex}:${entry.driver.id}`),
    );
    const carPerf = computePatchPerformanceIndex(entry.patch);
    const driverScore = entry.driver.qualifyingPace * 0.24 + entry.driver.rawPace * 0.08 + qualiBias * 1.4;
    const lapVariance = rng.nextGaussian() * 1.35;
    return {
      entry,
      qualiScore: carPerf + driverScore + lapVariance,
    };
  });
  scored.sort((a, b) => b.qualiScore - a.qualiScore || a.entry.driver.id.localeCompare(b.entry.driver.id));

  const qualiRankByDriver = new Map<string, number>();
  scored.forEach((s, idx) => {
    qualiRankByDriver.set(s.entry.driver.id, idx + 1);
  });

  const anyPenalty = selected.some((e) => e.gridPenaltyPlaces > 0);
  const useOrderedGrid = anyPenalty || opts?.applyQualifyingOrder === true;

  let ordered: CareerSessionGridEntry[];
  if (useOrderedGrid) {
    const penalized = scored.map((s) => {
      const qualiRank = qualiRankByDriver.get(s.entry.driver.id) ?? 1;
      return {
        entry: s.entry,
        qualiRank,
        effectiveSlot: qualiRank + s.entry.gridPenaltyPlaces,
      };
    });
    // Sort ascending by penalized grid target; ties favor driver without/with smaller penalty who qualified higher.
    penalized.sort(
      (a, b) =>
        a.effectiveSlot - b.effectiveSlot ||
        a.entry.gridPenaltyPlaces - b.entry.gridPenaltyPlaces ||
        a.qualiRank - b.qualiRank,
    );
    ordered = penalized.map((p) => p.entry);
  } else {
    ordered = selected;
  }

  // Ensure unique 3-letter codes across the active field (player keeps their own).
  const takenCodes = new Set<string>();
  const playerEntry = ordered.find((e) => e.isPlayer);
  if (playerEntry) {
    takenCodes.add(playerEntry.driver.code);
  }

  return ordered.map((entry, idx) => {
    let effectiveCode = entry.driver.code;
    if (!entry.isPlayer) {
      if (takenCodes.has(effectiveCode)) {
        effectiveCode = !takenCodes.has(entry.driver.altCode)
          ? entry.driver.altCode
          : `C${String(idx + 1).padStart(2, '0')}`;
      }
      takenCodes.add(effectiveCode);
    }
    const qualifyingRank = qualiRankByDriver.get(entry.driver.id) ?? idx + 1;
    return {
      ...entry,
      carSlot: idx,
      qualifyingRank,
      startingGridPosition: idx + 1,
      effectiveCode,
    };
  });
}
