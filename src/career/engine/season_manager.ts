/**
 * Pure TypeScript season & weekend state machine:
 * PRE_SEASON -> FP1_CORRELATION -> RACE -> POST_RACE -> SEASON_END -> next season / era rollover.
 * Handles calendar building, standings/points, prize payouts, factory infrastructure upgrades,
 * PU component wear/thermal damage & automatic AI replacements, mid-season Technical Directives,
 * engine supplier switches, and Technical Director poaching/hiring.
 *
 * Zero external imports.
 */
import { getEraConfig, getNextEraId, isClassicRndMode } from '../eras';
import { DeterministicPrng } from '../prng';
import { createInitialComponentPool } from '../roster';
import {
  buildCareerSessionGridEntries,
  computePatchPerformanceIndex,
  computeSaveCarPhysicsPatch,
  takeExtraPuComponent,
} from '../state';
import {
  PU_COMPONENT_KINDS,
  type CareerSaveGame,
  type CareerTeam,
  type CompletedRoundSummary,
  type EngineSupplierId,
  type EraId,
  type InfraLevel,
  type PuComponentKind,
  type RoundDriverResult,
  type TeamComponentPool,
  type TechnicalDirective,
} from '../types';
import {
  resolveClassicFp1Upgrades,
  simulateAiClassicRndBetweenRounds,
  type Fp1ResolutionEntry,
} from './rnd_classic';
import {
  lockAiPreSeasonConcepts,
  revealHybridFp1Correlations,
  rollConceptAndUpgradeForAi,
} from './rnd_hybrid_chaos';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Builds a multi-round calendar cycling the installed circuits when fewer tracks are available locally. */
export function buildSeasonCalendar(
  eraId: EraId,
  availableTrackIds: readonly string[],
  targetRounds = 8,
): string[] {
  const era = getEraConfig(eraId);
  const pool = availableTrackIds.length > 0 ? availableTrackIds : era.defaultTrackIds;
  const count = Math.max(pool.length, targetRounds);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(pool[i % pool.length]);
  }
  return out;
}

/** Locks pre-season concepts and transitions PRE_SEASON -> FP1_CORRELATION. */
export function advanceFromPreSeason(save: CareerSaveGame): CareerSaveGame {
  if (save.weekendPhase !== 'PRE_SEASON') return save;
  const era = getEraConfig(save.eraId);
  const prng = DeterministicPrng.fromState(save.prngState);
  let next = save;
  if (era.rules.rndMode === 'hybrid_chaos') {
    next = lockAiPreSeasonConcepts(next, prng);
  }
  return {
    ...next,
    prngState: prng.getState(),
    weekendPhase: 'FP1_CORRELATION',
    seasonLog: [
      ...next.seasonLog.slice(-49),
      `Conceitos travados para a Temporada ${next.seasonNumber}. Abrindo TL1 da Etapa ${next.currentRoundIndex + 1}.`,
    ],
  };
}

/** Reveals FP1 correlation outcomes (classic or hybrid chaos) and transitions FP1_CORRELATION -> RACE. */
export function runFp1CorrelationSession(
  save: CareerSaveGame,
): { save: CareerSaveGame; reports: Fp1ResolutionEntry[] } {
  const era = getEraConfig(save.eraId);
  const prng = DeterministicPrng.fromState(save.prngState);
  let nextTeams = save.teams;
  let nextSuppliers = save.engineSuppliers;
  let reports: Fp1ResolutionEntry[];

  if (era.rules.rndMode === 'hybrid_chaos') {
    const res = revealHybridFp1Correlations(save, prng);
    nextTeams = res.teams;
    nextSuppliers = res.engineSuppliers;
    reports = res.reports;
  } else {
    const res = resolveClassicFp1Upgrades(save, prng);
    nextTeams = res.teams;
    reports = res.reports;
  }

  const newLogs = reports.map(
    (r) => `TL1 ${r.teamName}: ${r.upgradeName} -> ${r.outcome}${r.isSupplierShared ? ' (PU compartilhada)' : ''}.`,
  );

  return {
    save: {
      ...save,
      prngState: prng.getState(),
      teams: nextTeams,
      engineSuppliers: nextSuppliers,
      weekendPhase: 'RACE',
      seasonLog: [
        ...save.seasonLog.slice(-49),
        ...(newLogs.length > 0 ? newLogs : [`TL1 da Etapa ${save.currentRoundIndex + 1} concluido sem novos pacotes.`]),
      ],
    },
    reports,
  };
}

/** Issues a deterministic mid-season Technical Directive nerfing extreme concepts or classic loopholes. */
export function maybeIssueMidSeasonTechnicalDirective(
  save: CareerSaveGame,
  prng: DeterministicPrng,
  opts?: { forceIssue?: boolean },
): { save: CareerSaveGame; issued: TechnicalDirective | null } {
  const totalRounds = Math.max(1, save.calendarTrackIds.length);
  const tdRound = Math.max(1, Math.floor(totalRounds / 2) - 1);
  const alreadyIssuedThisSeason = save.technicalDirectives.some(
    (td) => td.seasonNumber === save.seasonNumber,
  );
  if (!opts?.forceIssue && (alreadyIssuedThisSeason || save.currentRoundIndex !== tdRound)) {
    return { save, issued: null };
  }

  const era = getEraConfig(save.eraId);
  let issued: TechnicalDirective | null = null;

  if (era.rules.rndMode === 'hybrid_chaos') {
    const hasExtreme = save.teams.some((t) => t.aeroConcept === 'extreme_concept');
    const hasSizeZero = save.engineSuppliers.some((s) => s.puConcept === 'size_zero');
    if (hasExtreme || opts?.forceIssue) {
      issued = {
        id: `td_s${save.seasonNumber}_r${save.currentRoundIndex}_aero`,
        code: `TD-0${30 + save.seasonNumber * 3}`,
        title: 'Metrica de Oscilacao e Assoalho Rigido',
        description: 'Nova verificacao de altura minima e rigidez do assoalho penaliza conceitos aero extremos (extreme_concept).',
        issuedAtRound: save.currentRoundIndex,
        seasonNumber: save.seasonNumber,
        targetAeroConcept: 'extreme_concept',
        penaltyDelta: {
          dDownforceMult: -0.028,
          dPorpoisingSeverity: -0.06,
          dDragMult: 0.006,
        },
        active: true,
      };
    } else if (hasSizeZero) {
      issued = {
        id: `td_s${save.seasonNumber}_r${save.currentRoundIndex}_pu`,
        code: `TD-0${35 + save.seasonNumber * 3}`,
        title: 'Fluxo de Arrefecimento de Carena',
        description: 'Exigencia de aberturas minimas reduz vantagem de pacotes size_zero.',
        issuedAtRound: save.currentRoundIndex,
        seasonNumber: save.seasonNumber,
        targetPuConcept: 'size_zero',
        penaltyDelta: {
          dDragMult: 0.016,
          dDownforceMult: -0.012,
          dCoolingEfficiency: 0.04,
        },
        active: true,
      };
    }
  } else if (isClassicRndMode(era.rules.rndMode)) {
    const loopholeCounts = new Map<string, number>();
    for (const team of save.teams) {
      if (team.activeLoophole) {
        loopholeCounts.set(team.activeLoophole, (loopholeCounts.get(team.activeLoophole) ?? 0) + 1);
      }
    }
    const targetLoophole =
      loopholeCounts.size > 0
        ? ([...loopholeCounts.entries()].sort((a, b) => b[1] - a[1])[0][0] as CareerTeam['activeLoophole'])
        : opts?.forceIssue
          ? 'double_diffuser'
          : null;
    if (targetLoophole) {
      issued = {
        id: `td_s${save.seasonNumber}_r${save.currentRoundIndex}_${targetLoophole}`,
        code: `TD-0${12 + save.seasonNumber * 2}`,
        title: `Esclarecimento Tecnico: ${targetLoophole.replace('_', ' ').toUpperCase()}`,
        description: 'Federacao restringiu a brecha de regulamento no meio da temporada, neutralizando parte do ganho.',
        issuedAtRound: save.currentRoundIndex,
        seasonNumber: save.seasonNumber,
        targetLoophole,
        penaltyDelta: {
          dDownforceMult: -0.032,
          dDragMult: 0.009,
        },
        active: true,
      };
    }
  }

  // Deterministic tie-breaker draw keeps stream balanced when forceIssue is unused.
  if (!issued && prng.nextFloat() < 0) return { save, issued: null };
  if (!issued) return { save, issued: null };

  return {
    save: {
      ...save,
      technicalDirectives: [...save.technicalDirectives, issued],
      seasonLog: [
        ...save.seasonLog.slice(-49),
        `DIRETIVA TECNICA ${issued.code}: ${issued.title}.`,
      ],
    },
    issued,
  };
}

/**
 * Accrues post-race wear and thermal damage on every car's fitted PU/gearbox units,
 * clears served grid penalties, and triggers automatic replacement (+10 / +5) on AI cars
 * whose fitted component failed or exceeded 0.85 wear.
 */
export function applyPostRacePuWear(
  save: CareerSaveGame,
  prng: DeterministicPrng,
): { teams: CareerTeam[]; logs: string[] } {
  const era = getEraConfig(save.eraId);
  const logs: string[] = [];
  const nextTeams = save.teams.map((team) => {
    const sup = save.engineSuppliers.find((s) => s.id === team.engineSupplierId);
    const nextPools = ([0, 1] as const).map((carIdx) => {
      const patch = computeSaveCarPhysicsPatch(save, team.id, carIdx);
      const pool = team.componentPools[carIdx];
      const nextUnits = { ...pool.units };
      const coolingStrain = clamp(1.35 - patch.coolingEfficiency, 0.72, 1.85);
      const conceptHeat = sup?.puConcept === 'size_zero' ? 1.28 : 1.0;
      const year1SplitTurboRisk =
        save.seasonNumber === 1 && sup?.puConcept === 'split_turbo' ? 1.35 : 1.0;

      for (const kind of PU_COMPONENT_KINDS) {
        if (era.rules.componentAllocation[kind] <= 0) continue;
        const idx = pool.fittedIndex[kind];
        if (idx < 0 || !pool.units[kind][idx]) continue;
        const wearBase =
          kind === 'ice' || kind === 'gearbox'
            ? 0.24
            : kind === 'mguH'
              ? 0.26 * year1SplitTurboRisk
              : kind === 'turbo'
                ? 0.22 * conceptHeat
                : 0.19;
        const wearDelta = wearBase * (0.88 + prng.nextFloat() * 0.24) * clamp(1.18 - (sup?.reliabilityBase ?? 0.94) + 0.05, 0.75, 1.5);
        const thermalDelta =
          kind === 'ice' || kind === 'turbo' || kind === 'mguH' || kind === 'energyStore'
            ? clamp(0.06 * coolingStrain * conceptHeat * (0.7 + prng.nextFloat() * 0.6), 0.02, 0.25)
            : 0.02;
        const list = pool.units[kind].map((u, uIdx) => {
          if (uIdx !== idx) return u;
          const wear = clamp(Number((u.wear + wearDelta).toFixed(4)), 0, 1);
          const thermalDamage = clamp(Number((u.thermalDamage + thermalDelta).toFixed(4)), 0, 1);
          const failChance =
            wear > 0.88 ? 0.28 : thermalDamage > 0.65 ? 0.18 : 0.015 * (1 - patch.reliabilityScore) * 4;
          const failed = u.failed || prng.nextFloat() < failChance;
          return { ...u, wear, thermalDamage, failed };
        });
        nextUnits[kind] = list;
      }

      // Grid penalties served during this race reset to 0 before next round's replacements.
      let updatedPool: TeamComponentPool = {
        ...pool,
        units: nextUnits,
        pendingGridPenaltyPlaces: 0,
      };

      const isPlayerCar = team.driverIds[carIdx] === save.playerDriverId;
      if (!isPlayerCar) {
        for (const kind of PU_COMPONENT_KINDS) {
          if (era.rules.componentAllocation[kind] <= 0) continue;
          const idx = updatedPool.fittedIndex[kind];
          const unit = idx >= 0 ? updatedPool.units[kind][idx] : undefined;
          if (unit && (unit.failed || unit.wear >= 0.85)) {
            const beforePen = updatedPool.pendingGridPenaltyPlaces;
            updatedPool = takeExtraPuComponent(updatedPool, kind, era);
            const added = updatedPool.pendingGridPenaltyPlaces - beforePen;
            if (added > 0) {
              logs.push(
                `${team.name} (Carro ${carIdx + 1}) trocou ${kind.toUpperCase()} desgastado (+${added} posicoes na proxima etapa).`,
              );
            }
          }
        }
      }
      return updatedPool;
    }) as [TeamComponentPool, TeamComponentPool];

    return {
      ...team,
      componentPools: nextPools,
    };
  });

  return { teams: nextTeams, logs };
}

export interface RaceFinishInputItem {
  driverId?: string;
  effectiveCode?: string;
  position: number;
  dnf?: boolean;
  dnfReason?: string;
  fastestLap?: boolean;
}

/**
 * Records a completed race result (from either playable `/play?f1career=1` or deterministic sim),
 * awards Driver & Constructor points, pays prize/sponsor money, accrues PU wear, runs symmetric
 * AI R&D, and checks for a mid-season Technical Directive. Transitions RACE -> POST_RACE.
 */
export function recordRaceWeekendResult(
  save: CareerSaveGame,
  finishOrder: readonly RaceFinishInputItem[],
  opts?: { weather?: 'dry' | 'wet' },
): CareerSaveGame {
  const era = getEraConfig(save.eraId);
  const prng = DeterministicPrng.fromState(save.prngState);
  const gridEntries = buildCareerSessionGridEntries(save, undefined, { applyQualifyingOrder: true });
  const entryByDriverId = new Map(gridEntries.map((e) => [e.driver.id, e]));
  const entryByCode = new Map(gridEntries.map((e) => [e.effectiveCode, e]));

  const sortedFinish = [...finishOrder].sort((a, b) => a.position - b.position);
  const nextDriverPoints = { ...save.driverPoints };
  const nextConstructorPoints = { ...save.constructorPoints };
  const teamPayouts = new Map<string, number>();

  const results: RoundDriverResult[] = [];
  const usedDrivers = new Set<string>();
  const pointsTable = era.rules.pointsTable;

  for (let i = 0; i < sortedFinish.length; i++) {
    const item = sortedFinish[i];
    const entry =
      (item.driverId ? entryByDriverId.get(item.driverId) : undefined) ??
      (item.effectiveCode ? entryByCode.get(item.effectiveCode) : undefined);
    if (!entry || usedDrivers.has(entry.driver.id)) continue;
    usedDrivers.add(entry.driver.id);

    const pos = i + 1;
    const basePts = !item.dnf && pos - 1 < pointsTable.length ? pointsTable[pos - 1] : 0;
    const flBonus =
      !item.dnf &&
      item.fastestLap &&
      era.rules.fastestLapPoint &&
      (!era.rules.fastestLapTopTenOnly || pos <= 10)
        ? 1
        : 0;
    const pointsAwarded = basePts + flBonus;

    nextDriverPoints[entry.driver.id] = (nextDriverPoints[entry.driver.id] ?? 0) + pointsAwarded;
    nextConstructorPoints[entry.teamId] = (nextConstructorPoints[entry.teamId] ?? 0) + pointsAwarded;
    const finishPayout = Math.max(400_000, (21 - pos) * 280_000 + pointsAwarded * 90_000);
    teamPayouts.set(entry.teamId, (teamPayouts.get(entry.teamId) ?? 0) + finishPayout);

    results.push({
      position: pos,
      qualifyingPosition: entry.qualifyingRank,
      gridPosition: entry.startingGridPosition,
      driverId: entry.driver.id,
      driverName: entry.driver.name,
      driverCode: entry.effectiveCode,
      teamId: entry.teamId,
      pointsAwarded,
      fastestLap: Boolean(item.fastestLap),
      dnf: Boolean(item.dnf),
      ...(item.dnfReason ? { dnfReason: item.dnfReason } : {}),
      gridPenaltyApplied: entry.gridPenaltyPlaces,
    });
  }

  // Ensure any omitted drivers (e.g. if shorter grid was raced) are appended cleanly.
  for (const entry of gridEntries) {
    if (usedDrivers.has(entry.driver.id)) continue;
    const pos = results.length + 1;
    results.push({
      position: pos,
      qualifyingPosition: entry.qualifyingRank,
      gridPosition: entry.startingGridPosition,
      driverId: entry.driver.id,
      driverName: entry.driver.name,
      driverCode: entry.effectiveCode,
      teamId: entry.teamId,
      pointsAwarded: 0,
      fastestLap: false,
      dnf: true,
      dnfReason: 'Nao classificado',
      gridPenaltyApplied: entry.gridPenaltyPlaces,
    });
  }

  let working: CareerSaveGame = {
    ...save,
    driverPoints: nextDriverPoints,
    constructorPoints: nextConstructorPoints,
    teams: save.teams.map((t) => ({
      ...t,
      budgetUsd: t.budgetUsd + (teamPayouts.get(t.id) ?? 500_000),
    })),
  };

  // Post-race PU wear & automatic AI extra replacements (+10 / +5)
  const wearRes = applyPostRacePuWear(working, prng);
  working = {
    ...working,
    teams: wearRes.teams,
  };

  // Symmetric AI R&D between rounds
  let rndLogs: string[] = [];
  if (era.rules.rndMode === 'hybrid_chaos') {
    const aiRes = rollConceptAndUpgradeForAi(working, prng);
    working = aiRes.save;
    rndLogs = aiRes.logs;
  } else {
    const aiCls = simulateAiClassicRndBetweenRounds(working, prng);
    working = {
      ...working,
      teams: aiCls.teams,
      engineSuppliers: aiCls.engineSuppliers,
    };
    rndLogs = aiCls.logs;
  }

  // Mid-season Technical Directive check
  const tdRes = maybeIssueMidSeasonTechnicalDirective(working, prng);
  working = tdRes.save;

  const trackId = working.calendarTrackIds[working.currentRoundIndex] ?? working.calendarTrackIds[0] ?? 'rwanda_official_short';
  const summary: CompletedRoundSummary = {
    seasonNumber: working.seasonNumber,
    roundIndex: working.currentRoundIndex,
    trackId,
    weather: opts?.weather ?? 'dry',
    technicalDirectiveIssuedId: tdRes.issued ? tdRes.issued.id : null,
    results,
  };

  const winner = results[0];
  const roundLog = winner
    ? `Etapa ${working.currentRoundIndex + 1} (${trackId}): vitoria de ${winner.driverName} (${winner.driverCode}).`
    : `Etapa ${working.currentRoundIndex + 1} concluida.`;

  return {
    ...working,
    prngState: prng.getState(),
    weekendPhase: 'POST_RACE',
    roundHistory: [...working.roundHistory, summary],
    seasonLog: [...working.seasonLog.slice(-49), roundLog, ...wearRes.logs.slice(0, 3), ...rndLogs.slice(0, 3)],
  };
}

/** Deterministic pure-TS race simulator used in Hub fast-sim and multi-season tests. */
export function simulateCareerRaceDeterministically(
  save: CareerSaveGame,
): { save: CareerSaveGame; summary: CompletedRoundSummary } {
  const ready =
    save.weekendPhase === 'PRE_SEASON'
      ? runFp1CorrelationSession(advanceFromPreSeason(save)).save
      : save.weekendPhase === 'FP1_CORRELATION'
        ? runFp1CorrelationSession(save).save
        : save;

  const prng = DeterministicPrng.fromState(ready.prngState);
  const weather: 'dry' | 'wet' = prng.nextFloat() < 0.18 ? 'wet' : 'dry';
  const entries = buildCareerSessionGridEntries(ready, undefined, { applyQualifyingOrder: true });

  const scored = entries.map((entry) => {
    const carPerf = computePatchPerformanceIndex(entry.patch);
    const driverBase =
      weather === 'wet'
        ? entry.driver.rawPace * 0.16 + entry.driver.wetSkill * 0.16 + entry.driver.racecraft * 0.10
        : entry.driver.rawPace * 0.22 + entry.driver.racecraft * 0.14 + entry.driver.tyreManagement * 0.08;
    const gridAdvantage = (entries.length - entry.startingGridPosition) * 0.24;
    const raceNoise = prng.nextGaussian() * (1.8 + (100 - entry.driver.consistency) * 0.025);
    const dnfRoll = prng.nextFloat();
    const dnfChance = clamp((1 - entry.patch.reliabilityScore) * 0.65, 0.01, 0.35);
    const dnf = dnfRoll < dnfChance;
    return {
      entry,
      dnf,
      dnfReason: dnf ? 'Falha mecanica / abandono' : undefined,
      score: dnf ? -1e6 + prng.nextFloat() * 100 : carPerf + driverBase + gridAdvantage + raceNoise,
    };
  });

  scored.sort((a, b) => b.score - a.score);
  const finishOrder: RaceFinishInputItem[] = scored.map((item, idx) => ({
    driverId: item.entry.driver.id,
    effectiveCode: item.entry.effectiveCode,
    position: idx + 1,
    dnf: item.dnf,
    dnfReason: item.dnfReason,
    fastestLap: idx === 0 && !item.dnf,
  }));

  const updated = recordRaceWeekendResult(
    { ...ready, prngState: prng.getState() },
    finishOrder,
    { weather },
  );
  const summary = updated.roundHistory[updated.roundHistory.length - 1];
  return { save: updated, summary };
}

/** Advances POST_RACE -> next round's FP1_CORRELATION (or SEASON_END after the final round). */
export function advanceToNextRound(save: CareerSaveGame): CareerSaveGame {
  if (save.weekendPhase !== 'POST_RACE') return save;
  const nextIndex = save.currentRoundIndex + 1;
  if (nextIndex >= save.calendarTrackIds.length) {
    return {
      ...save,
      weekendPhase: 'SEASON_END',
      seasonLog: [
        ...save.seasonLog.slice(-49),
        `Fim da Temporada ${save.seasonNumber}! Mercado de fornecedores, diretores e transicao de era abertos.`,
      ],
    };
  }
  return {
    ...save,
    currentRoundIndex: nextIndex,
    weekendPhase: 'FP1_CORRELATION',
    seasonLog: [
      ...save.seasonLog.slice(-49),
      `Preparando Etapa ${nextIndex + 1}/${save.calendarTrackIds.length}.`,
    ],
  };
}

export const INFRA_UPGRADE_COSTS: Readonly<Record<InfraLevel, number>> = {
  1: 0,
  2: 8_000_000,
  3: 14_000_000,
  4: 22_000_000,
  5: 32_000_000,
};

export function upgradeFactoryInfra(
  save: CareerSaveGame,
  teamId: string,
  facility: 'windTunnelLevel' | 'simulatorLevel' | 'coolingLabLevel',
): { save: CareerSaveGame; error?: string } {
  const team = save.teams.find((t) => t.id === teamId);
  if (!team) return { save, error: 'Equipe nao encontrada.' };
  const current = team.factoryInfra[facility];
  if (current >= 5) return { save, error: 'Instalacao ja esta no nivel maximo (5).' };
  const nextLevel = (current + 1) as InfraLevel;
  const costUsd = INFRA_UPGRADE_COSTS[nextLevel];
  if (team.budgetUsd < costUsd) return { save, error: `Orcamento insuficiente ($${(costUsd / 1_000_000).toFixed(1)}M).` };

  const nextInfra = { ...team.factoryInfra, [facility]: nextLevel };
  return {
    save: {
      ...save,
      teams: save.teams.map((t) =>
        t.id === teamId
          ? {
              ...t,
              budgetUsd: t.budgetUsd - costUsd,
              factoryInfra: nextInfra,
              windTunnelLevel: nextInfra.windTunnelLevel,
            }
          : t,
      ),
      seasonLog: [
        ...save.seasonLog.slice(-49),
        `${team.name} evoluiu ${facility} para Nivel ${nextLevel}.`,
      ],
    },
  };
}

/** Switches a customer team's Engine Supplier (available in SEASON_END or PRE_SEASON). */
export function switchTeamEngineSupplier(
  save: CareerSaveGame,
  teamId: string,
  newSupplierId: EngineSupplierId,
): { save: CareerSaveGame; error?: string } {
  if (save.weekendPhase !== 'SEASON_END' && save.weekendPhase !== 'PRE_SEASON') {
    return { save, error: 'Troca de fornecedor disponivel apenas na Pre-Temporada ou Virada de Temporada.' };
  }
  const team = save.teams.find((t) => t.id === teamId);
  const newSup = save.engineSuppliers.find((s) => s.id === newSupplierId);
  if (!team || !newSup) return { save, error: 'Equipe ou fornecedor invalido.' };
  if (team.engineSupplierId === newSupplierId) return { save, error: 'A equipe ja usa este fornecedor.' };
  if (team.isWorksTeam) return { save, error: 'Equipes de fabrica nao podem romper com a propria matriz de PU.' };
  if (team.budgetUsd < newSup.customerFeeUsd) {
    return { save, error: `Orcamento insuficiente ($${(newSup.customerFeeUsd / 1_000_000).toFixed(1)}M).` };
  }

  return {
    save: {
      ...save,
      teams: save.teams.map((t) =>
        t.id === teamId
          ? {
              ...t,
              budgetUsd: t.budgetUsd - newSup.customerFeeUsd,
              engineSupplierId: newSupplierId,
              puConcept: newSup.puConcept,
              puTokensRemaining: newSup.tokensRemaining,
            }
          : t,
      ),
      seasonLog: [
        ...save.seasonLog.slice(-49),
        `${team.name} assinou contrato cliente com ${newSup.name}.`,
      ],
    },
  };
}

/** Hires a free-agent Technical Director or poaches one from a rival team (SEASON_END or PRE_SEASON). */
export function hireOrPoachTechnicalDirector(
  save: CareerSaveGame,
  teamId: string,
  directorId: string,
): { save: CareerSaveGame; error?: string } {
  if (save.weekendPhase !== 'SEASON_END' && save.weekendPhase !== 'PRE_SEASON') {
    return { save, error: 'Contratacao de Diretor Tecnico disponivel apenas na Pre-Temporada ou Virada de Ano.' };
  }
  const team = save.teams.find((t) => t.id === teamId);
  const td = save.technicalDirectors.find((d) => d.id === directorId);
  if (!team || !td) return { save, error: 'Equipe ou Diretor Tecnico invalido.' };
  if (team.technicalDirectorId === directorId) return { save, error: 'Este Diretor Tecnico ja trabalha na equipe.' };
  if (team.budgetUsd < td.poachCostUsd) {
    return { save, error: `Orcamento insuficiente ($${(td.poachCostUsd / 1_000_000).toFixed(1)}M).` };
  }

  const prevTeamId = td.contractTeamId;
  const oldTdId = team.technicalDirectorId;
  const nextDirectors = save.technicalDirectors.map((d) => {
    if (d.id === directorId) return { ...d, contractTeamId: teamId };
    if (d.id === oldTdId) return { ...d, contractTeamId: null };
    return d;
  });
  const nextTeams = save.teams.map((t) => {
    if (t.id === teamId) {
      return { ...t, budgetUsd: t.budgetUsd - td.poachCostUsd, technicalDirectorId: directorId };
    }
    if (prevTeamId && t.id === prevTeamId) {
      return { ...t, technicalDirectorId: null };
    }
    return t;
  });

  return {
    save: {
      ...save,
      teams: nextTeams,
      technicalDirectors: nextDirectors,
      seasonLog: [
        ...save.seasonLog.slice(-49),
        `${team.name} contratou ${td.name} como novo Diretor Tecnico.`,
      ],
    },
  };
}

/** Rolls over to the next season, distributing prize pool, resetting PU allocations/tokens, and optionally switching era. */
export function startNextCareerSeason(
  save: CareerSaveGame,
  opts?: { nextEraId?: EraId; calendarTrackIds?: readonly string[] },
): CareerSaveGame {
  const nextEraId: EraId = opts?.nextEraId ?? save.eraId;
  const nextEra = getEraConfig(nextEraId);
  const eraChanged = nextEraId !== save.eraId;
  const nextSeason = save.seasonNumber + 1;

  // Rank constructors for prize money payout.
  const rankedConstructors = [...save.teams].sort(
    (a, b) => (save.constructorPoints[b.id] ?? 0) - (save.constructorPoints[a.id] ?? 0),
  );
  const prizeByTeam = new Map<string, number>();
  rankedConstructors.forEach((team, idx) => {
    prizeByTeam.set(team.id, Math.max(25_000_000, 95_000_000 - idx * 7_500_000));
  });

  const nextSuppliers = save.engineSuppliers.map((sup) => ({
    ...sup,
    tokensRemaining: nextEra.rules.puTokensPerSeason,
    upgrades: eraChanged ? [] : sup.upgrades,
  }));
  const supMap = new Map(nextSuppliers.map((s) => [s.id, s]));

  const nextTeams = save.teams.map((team) => {
    const sup = supMap.get(team.engineSupplierId);
    const prize = prizeByTeam.get(team.id) ?? 25_000_000;
    const rawBudget = team.budgetUsd + prize;
    const cappedBudget = nextEra.rules.costCapUsd ? Math.min(rawBudget, nextEra.rules.costCapUsd + 30_000_000) : rawBudget;
    return {
      ...team,
      budgetUsd: cappedBudget,
      puConcept: sup ? sup.puConcept : team.puConcept,
      puTokensRemaining: nextEra.rules.puTokensPerSeason,
      upgrades: eraChanged ? [] : team.upgrades.filter((u) => u.status === 'active'),
      activeLoophole: eraChanged ? null : team.activeLoophole,
      regressionStreakRounds: 0,
      componentPools: [createInitialComponentPool(nextEra), createInitialComponentPool(nextEra)] as [
        TeamComponentPool,
        TeamComponentPool,
      ],
    };
  });

  const nextDriverPoints: Record<string, number> = {};
  for (const d of save.drivers) nextDriverPoints[d.id] = 0;
  const nextConstructorPoints: Record<string, number> = {};
  for (const t of nextTeams) nextConstructorPoints[t.id] = 0;

  const suggestedEra = eraChanged ? nextEra.name : getEraConfig(save.eraId).name;
  const nextCalendar = opts?.calendarTrackIds
    ? [...opts.calendarTrackIds]
    : [...save.calendarTrackIds];

  return {
    ...save,
    eraId: nextEraId,
    seasonNumber: nextSeason,
    currentRoundIndex: 0,
    weekendPhase: 'PRE_SEASON',
    calendarTrackIds: nextCalendar,
    teams: nextTeams,
    engineSuppliers: nextSuppliers,
    technicalDirectives: save.technicalDirectives.map((td) => ({ ...td, active: false })),
    driverPoints: nextDriverPoints,
    constructorPoints: nextConstructorPoints,
    seasonLog: [
      ...save.seasonLog.slice(-49),
      `Temporada ${nextSeason} (${suggestedEra}) iniciada! Alocacoes de PU e tokens renovados.`,
    ],
  };
}

export { getNextEraId };
