/**
 * Hybrid Chaos R&D engine (`rndMode === 'hybrid_chaos'`).
 * Covers pre-season PU/Aero concept lock, broken CFD/wind-tunnel correlation in FP1
 * (JACKPOT | AS_EXPECTED | SIDE_EFFECT | REGRESSION), exact rollback restoring the prior
 * CarPhysicsPatch, PU homologation token spending shared across works & customers,
 * and symmetric AI development with stubbornness-driven rollback delays.
 *
 * Pure TypeScript: zero external imports.
 */
import { getEraConfig } from '../eras';
import { DeterministicPrng } from '../prng';
import type {
  AeroConceptId,
  CarPatchDelta,
  CareerSaveGame,
  CareerTeam,
  CorrelationOutcome,
  EngineSupplier,
  EngineSupplierId,
  PuConceptId,
  RndUpgradeItem,
  UpgradeDepartment,
} from '../types';
import type { Fp1ResolutionEntry } from './rnd_classic';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function scaleDelta(delta: CarPatchDelta, factor: number): CarPatchDelta {
  const out: CarPatchDelta = {};
  for (const [k, v] of Object.entries(delta) as Array<[keyof CarPatchDelta, number | undefined]>) {
    if (typeof v === 'number') {
      out[k] = Number((v * factor).toFixed(5));
    }
  }
  return out;
}

function getTeamTd(save: CareerSaveGame, team: CareerTeam) {
  if (!team.technicalDirectorId) return null;
  return save.technicalDirectors.find((td) => td.id === team.technicalDirectorId) ?? null;
}

export interface HybridCorrelationParams {
  windTunnelLevel: number;
  orgStability: number;
  tdCorrelationPrecision: number;
  aeroConcept: AeroConceptId;
  puConcept: PuConceptId;
  isPowerUnit?: boolean;
}

export interface HybridCorrelationResult {
  outcome: CorrelationOutcome;
  actualDelta: CarPatchDelta;
  note: string;
}

/**
 * Computes deterministic outcome probabilities centered around the spec baseline:
 * JACKPOT (~15%), AS_EXPECTED (~45%), SIDE_EFFECT (~25%), REGRESSION (~15%),
 * shifted by Wind Tunnel (1..5), orgStability, Technical Director precision, and concept risk.
 */
export function computeHybridCorrelationWeights(params: HybridCorrelationParams): {
  jackpot: number;
  asExpected: number;
  sideEffect: number;
  regression: number;
} {
  const wtDelta = params.windTunnelLevel - 3; // -2..+2
  const stabilityDelta = params.orgStability - 0.55;
  const tdDelta = params.tdCorrelationPrecision - 0.5;
  const aeroRisk = params.aeroConcept === 'extreme_concept' ? 1 : 0;
  const puRisk = params.puConcept === 'size_zero' ? 1 : params.puConcept === 'split_turbo' ? 0.35 : 0;
  const conceptRisk = params.isPowerUnit ? puRisk : aeroRisk * 0.85 + puRisk * 0.25;

  const jackpot = clamp(0.15 + wtDelta * 0.025 + tdDelta * 0.04 + conceptRisk * 0.05, 0.06, 0.32);
  const regression = clamp(
    0.15 - wtDelta * 0.032 - stabilityDelta * 0.08 - tdDelta * 0.05 + conceptRisk * 0.08,
    0.04,
    0.38,
  );
  const sideEffect = clamp(
    0.25 - wtDelta * 0.02 - stabilityDelta * 0.05 - tdDelta * 0.03 + conceptRisk * 0.05,
    0.10,
    0.38,
  );
  const asExpected = clamp(1 - jackpot - regression - sideEffect, 0.15, 0.72);
  const total = jackpot + asExpected + sideEffect + regression;
  return {
    jackpot: jackpot / total,
    asExpected: asExpected / total,
    sideEffect: sideEffect / total,
    regression: regression / total,
  };
}

/** Pure deterministic correlation roll transforming factory `projectedDelta` into track `actualDelta`. */
export function rollHybridCorrelationOutcome(
  prng: DeterministicPrng,
  projectedDelta: CarPatchDelta,
  params: HybridCorrelationParams,
): HybridCorrelationResult {
  const weights = computeHybridCorrelationWeights(params);
  const roll = prng.nextFloat();
  const mag = prng.nextFloat();
  const flavour = prng.nextFloat();

  if (roll < weights.jackpot) {
    const mult = 1.1 + mag * 0.15;
    return {
      outcome: 'JACKPOT',
      actualDelta: scaleDelta(projectedDelta, mult),
      note: `Correlacao superada (${Math.round(mult * 100)}% do projetado), sem efeitos colaterais.`,
    };
  }

  if (roll < weights.jackpot + weights.asExpected) {
    const mult = 0.85 + mag * 0.2;
    return {
      outcome: 'AS_EXPECTED',
      actualDelta: scaleDelta(projectedDelta, mult),
      note: `Correlacao validada na pista (${Math.round(mult * 100)}% do projetado).`,
    };
  }

  if (roll < weights.jackpot + weights.asExpected + weights.sideEffect) {
    const mult = 0.65 + mag * 0.2;
    const actualDelta = scaleDelta(projectedDelta, mult);
    if (params.isPowerUnit || params.puConcept === 'size_zero') {
      if (flavour < 0.5) {
        actualDelta.dCoolingEfficiency = Number(((actualDelta.dCoolingEfficiency ?? 0) - 0.08).toFixed(5));
        return {
          outcome: 'SIDE_EFFECT',
          actualDelta,
          note: 'Ganho parcial, porem gerou perda de refrigeracao (-8% cooling).',
        };
      }
      actualDelta.dReliabilityScore = Number(((actualDelta.dReliabilityScore ?? 0) - 0.045).toFixed(5));
      return {
        outcome: 'SIDE_EFFECT',
        actualDelta,
        note: 'Ganho parcial, porem reduziu margem de confiabilidade.',
      };
    }
    if (flavour < 0.45) {
      actualDelta.dTyreWearMult = Number(((actualDelta.dTyreWearMult ?? 0) + 0.15).toFixed(5));
      return {
        outcome: 'SIDE_EFFECT',
        actualDelta,
        note: 'Ganho parcial de apoio, porem +15% no desgaste de pneus.',
      };
    }
    actualDelta.dDragMult = Number(((actualDelta.dDragMult ?? 0) + 0.018).toFixed(5));
    return {
      outcome: 'SIDE_EFFECT',
      actualDelta,
      note: 'Ganho parcial de downforce, porem aumentou o arrasto em reta.',
    };
  }

  // REGRESSION: broken CFD/wind-tunnel correlation
  const negMult = -(0.3 + mag * 0.3);
  const actualDelta = scaleDelta(projectedDelta, negMult);
  if (params.isPowerUnit) {
    actualDelta.dCoolingEfficiency = Number(((actualDelta.dCoolingEfficiency ?? 0) - 0.12).toFixed(5));
    actualDelta.dReliabilityScore = Number(((actualDelta.dReliabilityScore ?? 0) - 0.06).toFixed(5));
    return {
      outcome: 'REGRESSION',
      actualDelta,
      note: 'Correlacao quebrada na PU: superaquecimento e queda de confiabilidade.',
    };
  }
  if (params.aeroConcept === 'extreme_concept' || flavour < 0.55) {
    actualDelta.dPorpoisingSeverity = Number(((actualDelta.dPorpoisingSeverity ?? 0) + 0.22 + mag * 0.08).toFixed(5));
    actualDelta.dTyreWindowStrictness = Number(((actualDelta.dTyreWindowStrictness ?? 0) + 0.16).toFixed(5));
    return {
      outcome: 'REGRESSION',
      actualDelta,
      note: 'Correlacao quebrada: porpoising severo e janela de pneu estreita. Rollback recomendado.',
    };
  }
  actualDelta.dCoolingEfficiency = Number(((actualDelta.dCoolingEfficiency ?? 0) - 0.11).toFixed(5));
  return {
    outcome: 'REGRESSION',
    actualDelta,
    note: 'Correlacao quebrada: fluxo instavel e superaquecimento. Rollback recomendado.',
  };
}

/** Pre-season Aero concept lock for a team (allowed in PRE_SEASON). */
export function selectTeamAeroConcept(
  save: CareerSaveGame,
  teamId: string,
  aeroConcept: AeroConceptId,
): CareerSaveGame {
  if (save.weekendPhase !== 'PRE_SEASON') return save;
  return {
    ...save,
    teams: save.teams.map((t) => (t.id === teamId ? { ...t, aeroConcept } : t)),
    seasonLog: [...save.seasonLog.slice(-49), `Conceito aero atualizado para ${aeroConcept}.`],
  };
}

/** Pre-season PU concept lock on an EngineSupplier (syncs all contracted teams' puConcept mirror). */
export function selectSupplierPuConcept(
  save: CareerSaveGame,
  supplierId: EngineSupplierId,
  puConcept: PuConceptId,
): CareerSaveGame {
  if (save.weekendPhase !== 'PRE_SEASON') return save;
  const sup = save.engineSuppliers.find((s) => s.id === supplierId);
  if (!sup) return save;
  return {
    ...save,
    engineSuppliers: save.engineSuppliers.map((s) =>
      s.id === supplierId ? { ...s, puConcept } : s,
    ),
    teams: save.teams.map((t) =>
      t.engineSupplierId === supplierId ? { ...t, puConcept } : t,
    ),
    seasonLog: [...save.seasonLog.slice(-49), `${sup.name} travou conceito de PU: ${puConcept}.`],
  };
}

/** Locks pre-season concepts for all AI teams and AI-controlled engine suppliers using TeamPhilosophy. */
export function lockAiPreSeasonConcepts(
  save: CareerSaveGame,
  prng: DeterministicPrng,
): CareerSaveGame {
  const playerTeam = save.teams.find((t) => t.id === save.playerTeamId);
  const playerOwnsWorks = playerTeam?.isWorksTeam === true;

  const nextSuppliers = save.engineSuppliers.map((sup) => {
    if (playerOwnsWorks && sup.id === playerTeam?.engineSupplierId) return sup;
    const worksTeam = save.teams.find((t) => t.id === sup.worksTeamId);
    const risk = worksTeam ? worksTeam.philosophy.riskAppetite : 0.5;
    const roll = prng.nextFloat();
    let puConcept: PuConceptId = sup.puConcept;
    if (risk >= 0.72) {
      puConcept = roll < 0.5 ? 'size_zero' : 'split_turbo';
    } else if (risk >= 0.45) {
      puConcept = roll < 0.65 ? 'split_turbo' : 'conservative';
    } else {
      puConcept = roll < 0.7 ? 'conservative' : 'split_turbo';
    }
    return { ...sup, puConcept };
  });

  const supMap = new Map(nextSuppliers.map((s) => [s.id, s]));
  const nextTeams = save.teams.map((team) => {
    const sup = supMap.get(team.engineSupplierId);
    const puConcept = sup ? sup.puConcept : team.puConcept;
    if (team.id === save.playerTeamId) {
      return { ...team, puConcept };
    }
    const risk = team.philosophy.riskAppetite;
    const aeroConcept: AeroConceptId =
      risk >= 0.68 && prng.nextFloat() < 0.62 ? 'extreme_concept' : 'downwash_stable';
    return { ...team, puConcept, aeroConcept };
  });

  return {
    ...save,
    engineSuppliers: nextSuppliers,
    teams: nextTeams,
  };
}

export interface HybridProjectResult {
  save: CareerSaveGame;
  upgrade: RndUpgradeItem | null;
  error?: string;
}

const HYBRID_DEPT_COSTS: Readonly<Record<Exclude<UpgradeDepartment, 'power_unit'>, { minor: number; major: number; label: string }>> = {
  aero: { minor: 7_500_000, major: 14_000_000, label: 'Pacote Aero' },
  chassis: { minor: 6_500_000, major: 12_000_000, label: 'Chassi & Assoalho' },
  cooling: { minor: 4_500_000, major: 8_500_000, label: 'Refrig. Sidepod' },
  reliability: { minor: 4_000_000, major: 7_500_000, label: 'Kit Confiabilidade' },
};

/** Commissions a new non-PU upgrade package at the factory (revealed in FP1). */
export function startHybridUpgradeProject(
  save: CareerSaveGame,
  teamId: string,
  opts: {
    department: Exclude<UpgradeDepartment, 'power_unit'>;
    tier?: 'minor' | 'major';
  },
): HybridProjectResult {
  const era = getEraConfig(save.eraId);
  if (era.rules.rndMode !== 'hybrid_chaos') {
    return { save, upgrade: null, error: 'Pacotes caoticos hibridos disponiveis apenas nas eras hibridas.' };
  }
  const team = save.teams.find((t) => t.id === teamId);
  if (!team) return { save, upgrade: null, error: 'Equipe nao encontrada.' };
  const tier = opts.tier ?? 'minor';
  const cfg = HYBRID_DEPT_COSTS[opts.department];
  const costUsd = cfg[tier];
  if (team.budgetUsd < costUsd) {
    return { save, upgrade: null, error: 'Orcamento insuficiente.' };
  }

  const td = getTeamTd(save, team);
  const scale = tier === 'major' ? 1.65 : 1.0;
  const aeroBonus = td ? td.aeroCeilingBonus * 0.4 : 0;
  const b = team.philosophy.aeroVsPowerBias;
  const q = team.philosophy.qualiVsRaceBias;
  const conceptCeiling = team.aeroConcept === 'extreme_concept' ? 1.18 : 1.0;
  const riskMult = 0.94 + team.philosophy.riskAppetite * 0.2;

  let projectedDelta: CarPatchDelta;
  switch (opts.department) {
    case 'aero':
      projectedDelta = {
        dDownforceMult: Number(((0.015 + aeroBonus + 0.006 * Math.max(0, b)) * scale * conceptCeiling * riskMult).toFixed(5)),
        dDragMult: Number(((-0.005 - 0.004 * Math.max(0, -b)) * scale * riskMult).toFixed(5)),
      };
      break;
    case 'chassis':
      projectedDelta = {
        dMechanicalGripMult: Number(((0.008 + 0.0018 * team.factoryInfra.simulatorLevel) * scale * riskMult).toFixed(5)),
        dMassDeltaKg: Number(((-2.2 - 0.8 * Math.max(0, q)) * scale).toFixed(2)),
        dTyreWearMult: Number((-0.03 * scale).toFixed(5)),
      };
      break;
    case 'cooling':
      projectedDelta = {
        dCoolingEfficiency: Number(((0.065 + 0.012 * team.factoryInfra.coolingLabLevel) * scale).toFixed(5)),
        dReliabilityScore: Number((0.02 * scale).toFixed(5)),
      };
      break;
    case 'reliability':
    default:
      projectedDelta = {
        dReliabilityScore: Number((0.035 * scale).toFixed(5)),
        dCoolingEfficiency: Number((0.02 * scale).toFixed(5)),
      };
      break;
  }

  const seq = team.upgrades.length + 1;
  const roundsRemaining = tier === 'major' ? 1 : 0;
  const upgrade: RndUpgradeItem = {
    id: `upg_hyb_${team.id}_s${save.seasonNumber}_${seq}`,
    name: `${cfg.label} ${tier === 'major' ? 'Major' : 'Minor'} #${seq}`,
    department: opts.department,
    costUsd,
    tokenCost: 0,
    projectedDelta,
    actualDelta: null,
    correlationOutcome: null,
    status: roundsRemaining === 0 ? 'ready_for_fp1' : 'in_development',
    roundsRemaining,
    createdRound: save.currentRoundIndex,
  };

  return {
    save: {
      ...save,
      teams: save.teams.map((t) =>
        t.id === teamId
          ? {
              ...t,
              budgetUsd: t.budgetUsd - costUsd,
              upgrades: [...t.upgrades, upgrade],
            }
          : t,
      ),
      seasonLog: [
        ...save.seasonLog.slice(-49),
        `${team.name} encomendou ${upgrade.name} (${roundsRemaining === 0 ? 'pronto para TL1' : '1 etapa na fabrica'}).`,
      ],
    },
    upgrade,
  };
}

export interface PuTokenUpgradeResult {
  save: CareerSaveGame;
  upgrade: RndUpgradeItem | null;
  error?: string;
}

/** Spends PU homologation tokens on an EngineSupplier — shared automatically across works & customer teams! */
export function spendSupplierPuTokens(
  save: CareerSaveGame,
  supplierId: EngineSupplierId,
  opts: {
    area: 'ice' | 'ers' | 'cooling_reliability';
    tokens: number;
    immediate?: boolean;
  },
): PuTokenUpgradeResult {
  const sup = save.engineSuppliers.find((s) => s.id === supplierId);
  if (!sup) return { save, upgrade: null, error: 'Fornecedor de PU nao encontrado.' };
  const tokens = Math.max(1, Math.floor(opts.tokens));
  if (sup.tokensRemaining < tokens) {
    return { save, upgrade: null, error: `Tokens insuficientes (${sup.tokensRemaining} disponiveis).` };
  }

  let projectedDelta: CarPatchDelta;
  let areaLabel: string;
  if (opts.area === 'ice') {
    projectedDelta = {
      dIcePowerMult: Number((0.008 * tokens).toFixed(5)),
      dFuelEfficiencyMult: Number((0.004 * tokens).toFixed(5)),
    };
    areaLabel = 'ICE / Combustao';
  } else if (opts.area === 'ers') {
    projectedDelta = {
      dErsDeployMult: Number((0.014 * tokens).toFixed(5)),
      dErsHarvestMult: Number((0.014 * tokens).toFixed(5)),
    };
    areaLabel = 'ERS / MGU';
  } else {
    projectedDelta = {
      dCoolingEfficiency: Number((0.03 * tokens).toFixed(5)),
      dReliabilityScore: Number((0.018 * tokens).toFixed(5)),
    };
    areaLabel = 'Refrig. & Fiabilidade PU';
  }

  const seq = sup.upgrades.length + 1;
  const upgrade: RndUpgradeItem = {
    id: `upg_pu_${sup.id}_s${save.seasonNumber}_${seq}`,
    name: `${sup.shortCode} ${areaLabel} (${tokens} tok)`,
    department: 'power_unit',
    costUsd: 0,
    tokenCost: tokens,
    projectedDelta,
    actualDelta: opts.immediate ? { ...projectedDelta } : null,
    correlationOutcome: opts.immediate ? 'AS_EXPECTED' : null,
    status: opts.immediate ? 'active' : 'ready_for_fp1',
    roundsRemaining: 0,
    createdRound: save.currentRoundIndex,
    ...(opts.immediate ? { activatedRound: save.currentRoundIndex } : {}),
  };

  return {
    save: {
      ...save,
      engineSuppliers: save.engineSuppliers.map((s) =>
        s.id === supplierId
          ? {
              ...s,
              tokensRemaining: s.tokensRemaining - tokens,
              upgrades: [...s.upgrades, upgrade],
            }
          : s,
      ),
      teams: save.teams.map((t) =>
        t.engineSupplierId === supplierId
          ? { ...t, puTokensRemaining: sup.tokensRemaining - tokens }
          : t,
      ),
      seasonLog: [
        ...save.seasonLog.slice(-49),
        `${sup.name} investiu ${tokens} token(s) em ${areaLabel}${opts.immediate ? ' (ativo para todas as equipes clientes).' : ' (validacao no TL1).' }`,
      ],
    },
    upgrade,
  };
}

/** Immediately rolls back an active team upgrade, restoring the exact previous CarPhysicsPatch. Money is not refunded. */
export function rollbackTeamUpgrade(
  save: CareerSaveGame,
  teamId: string,
  upgradeId: string,
): CareerSaveGame {
  const team = save.teams.find((t) => t.id === teamId);
  if (!team) return save;
  const target = team.upgrades.find((u) => u.id === upgradeId);
  if (!target || target.status !== 'active') return save;

  const remainingRegressions = team.upgrades.some(
    (u) => u.id !== upgradeId && u.status === 'active' && u.correlationOutcome === 'REGRESSION',
  );

  return {
    ...save,
    teams: save.teams.map((t) =>
      t.id === teamId
        ? {
            ...t,
            regressionStreakRounds: remainingRegressions ? t.regressionStreakRounds : 0,
            upgrades: t.upgrades.map((u) =>
              u.id === upgradeId ? { ...u, status: 'rolled_back' as const } : u,
            ),
          }
        : t,
    ),
    seasonLog: [
      ...save.seasonLog.slice(-49),
      `${team.name} fez ROLLBACK de ${target.name} (especificacao anterior restaurada).`,
    ],
  };
}

/** Spends 1 round and $3.5M to debug a SIDE_EFFECT or REGRESSION upgrade toward AS_EXPECTED. */
export function attemptFixRegressedUpgrade(
  save: CareerSaveGame,
  teamId: string,
  upgradeId: string,
): { save: CareerSaveGame; error?: string } {
  const fixCost = 3_500_000;
  const team = save.teams.find((t) => t.id === teamId);
  if (!team) return { save, error: 'Equipe nao encontrada.' };
  const target = team.upgrades.find((u) => u.id === upgradeId);
  if (!target || target.status !== 'active') return { save, error: 'Upgrade nao ativo.' };
  if (target.correlationOutcome !== 'REGRESSION' && target.correlationOutcome !== 'SIDE_EFFECT') {
    return { save, error: 'Apenas pacotes com regressao ou efeito colateral podem ser corrigidos.' };
  }
  if (team.budgetUsd < fixCost) return { save, error: 'Orcamento insuficiente ($3.5M necessarios).' };

  return {
    save: {
      ...save,
      teams: save.teams.map((t) =>
        t.id === teamId
          ? {
              ...t,
              budgetUsd: t.budgetUsd - fixCost,
              regressionStreakRounds: 0,
              upgrades: t.upgrades.map((u) =>
                u.id === upgradeId
                  ? {
                      ...u,
                      status: 'in_development' as const,
                      roundsRemaining: 1,
                      projectedDelta: scaleDelta(u.projectedDelta, 0.85),
                    }
                  : u,
              ),
            }
          : t,
      ),
      seasonLog: [
        ...save.seasonLog.slice(-49),
        `${team.name} abriu correcao de correlacao para ${target.name} (1 etapa).`,
      ],
    },
  };
}

/** Reveals CFD/wind-tunnel correlation for all ready hybrid upgrades across teams and engine suppliers. */
export function revealHybridFp1Correlations(
  save: CareerSaveGame,
  prng: DeterministicPrng,
): { teams: CareerTeam[]; engineSuppliers: EngineSupplier[]; reports: Fp1ResolutionEntry[] } {
  const reports: Fp1ResolutionEntry[] = [];

  const nextSuppliers = save.engineSuppliers.map((sup) => {
    let changed = false;
    const worksTeam = save.teams.find((t) => t.id === sup.worksTeamId);
    const nextUpgrades = sup.upgrades.map((u) => {
      if (u.status === 'in_development') {
        changed = true;
        const left = Math.max(0, u.roundsRemaining - 1);
        return {
          ...u,
          roundsRemaining: left,
          status: left === 0 ? ('ready_for_fp1' as const) : ('in_development' as const),
        };
      }
      if (u.status !== 'ready_for_fp1') return u;
      changed = true;
      const td = worksTeam ? getTeamTd(save, worksTeam) : null;
      const rolled = rollHybridCorrelationOutcome(prng, u.projectedDelta, {
        windTunnelLevel: worksTeam ? worksTeam.factoryInfra.windTunnelLevel : 3,
        orgStability: worksTeam ? worksTeam.philosophy.orgStability : 0.6,
        tdCorrelationPrecision: td ? td.correlationPrecision : 0.5,
        aeroConcept: worksTeam ? worksTeam.aeroConcept : 'downwash_stable',
        puConcept: sup.puConcept,
        isPowerUnit: true,
      });
      reports.push({
        teamId: sup.id,
        teamName: `PU ${sup.name}`,
        upgradeId: u.id,
        upgradeName: u.name,
        department: 'power_unit',
        outcome: rolled.outcome,
        projectedDelta: u.projectedDelta,
        actualDelta: rolled.actualDelta,
        isSupplierShared: true,
      });
      return {
        ...u,
        status: 'active' as const,
        correlationOutcome: rolled.outcome,
        actualDelta: rolled.actualDelta,
        activatedRound: save.currentRoundIndex,
      };
    });
    return changed ? { ...sup, upgrades: nextUpgrades } : sup;
  });

  const supMap = new Map(nextSuppliers.map((s) => [s.id, s]));

  const nextTeams = save.teams.map((team) => {
    let changed = false;
    const sup = supMap.get(team.engineSupplierId);
    const td = getTeamTd(save, team);
    const nextUpgrades = team.upgrades.map((u) => {
      if (u.status === 'in_development') {
        changed = true;
        const left = Math.max(0, u.roundsRemaining - 1);
        return {
          ...u,
          roundsRemaining: left,
          status: left === 0 ? ('ready_for_fp1' as const) : ('in_development' as const),
        };
      }
      if (u.status !== 'ready_for_fp1') return u;
      changed = true;
      const rolled = rollHybridCorrelationOutcome(prng, u.projectedDelta, {
        windTunnelLevel: team.factoryInfra.windTunnelLevel,
        orgStability: team.philosophy.orgStability,
        tdCorrelationPrecision: td ? td.correlationPrecision : 0.5,
        aeroConcept: team.aeroConcept,
        puConcept: sup ? sup.puConcept : team.puConcept,
        isPowerUnit: false,
      });
      reports.push({
        teamId: team.id,
        teamName: team.name,
        upgradeId: u.id,
        upgradeName: u.name,
        department: u.department,
        outcome: rolled.outcome,
        projectedDelta: u.projectedDelta,
        actualDelta: rolled.actualDelta,
        isSupplierShared: false,
      });
      return {
        ...u,
        status: 'active' as const,
        correlationOutcome: rolled.outcome,
        actualDelta: rolled.actualDelta,
        activatedRound: save.currentRoundIndex,
      };
    });
    return changed ? { ...team, upgrades: nextUpgrades } : team;
  });

  return { teams: nextTeams, engineSuppliers: nextSuppliers, reports };
}

/**
 * Symmetric AI development & rollback evaluation between rounds.
 * High-`stubbornness` AI teams hold onto a REGRESSION for more races before rolling back.
 */
export function rollConceptAndUpgradeForAi(
  save: CareerSaveGame,
  prng: DeterministicPrng,
): { save: CareerSaveGame; logs: string[] } {
  const logs: string[] = [];
  let working = save;

  // Evaluate stubbornness-driven rollbacks for AI teams carrying active regressions.
  for (const team of working.teams) {
    if (team.id === working.playerTeamId) continue;
    const regressed = team.upgrades.filter(
      (u) => u.status === 'active' && u.correlationOutcome === 'REGRESSION',
    );
    if (regressed.length === 0) {
      if (team.regressionStreakRounds > 0) {
        working = {
          ...working,
          teams: working.teams.map((t) =>
            t.id === team.id ? { ...t, regressionStreakRounds: 0 } : t,
          ),
        };
      }
      continue;
    }
    const nextStreak = team.regressionStreakRounds + 1;
    const patienceLimit = Math.round(1 + team.philosophy.stubbornness * 2); // 1..3 rounds
    if (nextStreak > patienceLimit) {
      for (const u of regressed) {
        working = rollbackTeamUpgrade(working, team.id, u.id);
      }
      logs.push(`${team.name} abandonou regressao apos ${nextStreak} etapa(s) (stubbornness=${team.philosophy.stubbornness.toFixed(2)}).`);
    } else {
      working = {
        ...working,
        teams: working.teams.map((t) =>
          t.id === team.id ? { ...t, regressionStreakRounds: nextStreak } : t,
        ),
      };
    }
  }

  // Commission new AI chassis/aero/cooling upgrades symmetrically.
  for (const team of working.teams) {
    if (team.id === working.playerTeamId) continue;
    const pendingCount = team.upgrades.filter(
      (u) => u.status === 'in_development' || u.status === 'ready_for_fp1',
    ).length;
    if (pendingCount >= 2) continue;
    if (prng.nextFloat() < 0.34 + team.philosophy.riskAppetite * 0.14) {
      const deptRoll = prng.nextFloat();
      const dept: Exclude<UpgradeDepartment, 'power_unit'> =
        deptRoll < 0.5 ? 'aero' : deptRoll < 0.78 ? 'chassis' : deptRoll < 0.9 ? 'cooling' : 'reliability';
      const tier = team.budgetUsd > 22_000_000 && prng.nextFloat() < 0.35 ? 'major' : 'minor';
      const res = startHybridUpgradeProject(working, team.id, { department: dept, tier });
      if (res.upgrade) {
        working = res.save;
      }
    }
  }

  // Symmetric PU homologation token spending across the 4 engine suppliers.
  const playerTeam = working.teams.find((t) => t.id === working.playerTeamId);
  const playerOwnsWorks = playerTeam?.isWorksTeam === true;
  for (const sup of working.engineSuppliers) {
    if (playerOwnsWorks && sup.id === playerTeam?.engineSupplierId) continue;
    if (sup.tokensRemaining <= 0) continue;
    if (prng.nextFloat() < 0.38) {
      const tokens = Math.min(sup.tokensRemaining, prng.nextInt(1, 3));
      const areaRoll = prng.nextFloat();
      const area: 'ice' | 'ers' | 'cooling_reliability' =
        areaRoll < 0.48 ? 'ice' : areaRoll < 0.8 ? 'ers' : 'cooling_reliability';
      const res = spendSupplierPuTokens(working, sup.id, { area, tokens });
      if (res.upgrade) {
        working = res.save;
        logs.push(`Fornecedor ${sup.name} preparou ${res.upgrade.name}.`);
      }
    }
  }

  return { save: working, logs };
}
