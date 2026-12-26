/**
 * Classic linear R&D engine for V10/V8 eras (`rndMode === 'classic' | 'classic_linear'`).
 * Driven by TeamPhilosophy, TechnicalDirector, FactoryInfra, and optional regulation loophole bets.
 * Pure TypeScript: zero external imports.
 */
import { getEraConfig, isClassicRndMode } from '../eras';
import { CLASSIC_LOOPHOLE_EFFECTS } from '../physics_patcher';
import { DeterministicPrng } from '../prng';
import type {
  CarPatchDelta,
  CareerSaveGame,
  CareerTeam,
  CorrelationOutcome,
  EngineSupplier,
  RegulationLoopholeId,
  RndUpgradeItem,
  UpgradeDepartment,
} from '../types';

export interface LoopholeCatalogEntry {
  id: RegulationLoopholeId;
  name: string;
  description: string;
  costUsd: number;
  baseSuccessChance: number;
  effect: CarPatchDelta;
}

export const CLASSIC_LOOPHOLE_CATALOG: readonly LoopholeCatalogEntry[] = [
  {
    id: 'double_diffuser',
    name: 'Difusor Duplo',
    description: 'Canal extra sob o assoalho traseiro que eleva o downforce em curvas de media e alta.',
    costUsd: 12_000_000,
    baseSuccessChance: 0.56,
    effect: CLASSIC_LOOPHOLE_EFFECTS.double_diffuser,
  },
  {
    id: 'f_duct',
    name: 'Duto F (Stall de Asa)',
    description: 'Reduz arrasto em reta desviando fluxo pela asa traseira.',
    costUsd: 9_000_000,
    baseSuccessChance: 0.62,
    effect: CLASSIC_LOOPHOLE_EFFECTS.f_duct,
  },
  {
    id: 'coanda_exhaust',
    name: 'Escape Coanda',
    description: 'Direciona gases do escapamento para selar o difusor em troca de consumo maior.',
    costUsd: 11_000_000,
    baseSuccessChance: 0.54,
    effect: CLASSIC_LOOPHOLE_EFFECTS.coanda_exhaust,
  },
  {
    id: 'flexi_floor',
    name: 'Assoalho Flexivel',
    description: 'Borda que deforma sob carga aerodinamica para ganhar apoio nas curvas rapidas.',
    costUsd: 10_000_000,
    baseSuccessChance: 0.58,
    effect: CLASSIC_LOOPHOLE_EFFECTS.flexi_floor,
  },
] as const;

export interface ClassicUpgradeResult {
  save: CareerSaveGame;
  upgrade: RndUpgradeItem | null;
  error?: string;
}

export interface LoopholeBetResult {
  save: CareerSaveGame;
  success: boolean;
  message: string;
}

export interface Fp1ResolutionEntry {
  teamId: string;
  teamName: string;
  upgradeId: string;
  upgradeName: string;
  department: UpgradeDepartment;
  outcome: CorrelationOutcome;
  projectedDelta: CarPatchDelta;
  actualDelta: CarPatchDelta;
  isSupplierShared: boolean;
}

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

function buildClassicUpgradeDelta(
  save: CareerSaveGame,
  team: CareerTeam,
  department: UpgradeDepartment,
): CarPatchDelta {
  const td = getTeamTd(save, team);
  const aeroBonus = td ? td.aeroCeilingBonus * 0.45 : 0;
  const aeroBias = team.philosophy.aeroVsPowerBias;
  const qualiBias = team.philosophy.qualiVsRaceBias;
  const wtScale = 0.85 + team.factoryInfra.windTunnelLevel * 0.08;
  const riskScale = 0.92 + team.philosophy.riskAppetite * 0.22;

  switch (department) {
    case 'aero':
      return {
        dDownforceMult: Number(((0.016 + 0.008 * Math.max(0, aeroBias) + aeroBonus) * wtScale * riskScale).toFixed(5)),
        dDragMult: Number(((-0.004 - 0.005 * Math.max(0, -aeroBias)) * wtScale).toFixed(5)),
      };
    case 'chassis':
      return {
        dMechanicalGripMult: Number(((0.009 + 0.002 * team.factoryInfra.simulatorLevel) * riskScale).toFixed(5)),
        dMassDeltaKg: Number((-2.0 - Math.max(0, qualiBias) * 1.2).toFixed(2)),
        dTyreWearMult: Number((-0.025 + Math.max(0, qualiBias) * 0.015).toFixed(5)),
      };
    case 'cooling':
      return {
        dCoolingEfficiency: Number((0.065 + 0.01 * team.factoryInfra.coolingLabLevel).toFixed(5)),
        dReliabilityScore: 0.018,
      };
    case 'reliability':
      return {
        dReliabilityScore: 0.032,
        dCoolingEfficiency: 0.025,
      };
    case 'power_unit':
    default:
      return {
        dIcePowerMult: Number(((0.012 + 0.005 * Math.max(0, -aeroBias)) * riskScale).toFixed(5)),
        dFuelEfficiencyMult: 0.008,
      };
  }
}

const CLASSIC_UPGRADE_COSTS: Readonly<Record<UpgradeDepartment, number>> = {
  aero: 8_500_000,
  chassis: 7_500_000,
  cooling: 5_000_000,
  reliability: 4_500_000,
  power_unit: 9_000_000,
};

const DEPT_LABELS: Readonly<Record<UpgradeDepartment, string>> = {
  aero: 'Pacote Aero',
  chassis: 'Chassi & Suspensao',
  cooling: 'Arrefecimento',
  reliability: 'Confiabilidade',
  power_unit: 'Evolucao de Motor',
};

export function startClassicUpgradeProject(
  save: CareerSaveGame,
  teamId: string,
  department: UpgradeDepartment,
): ClassicUpgradeResult {
  const era = getEraConfig(save.eraId);
  if (!isClassicRndMode(era.rules.rndMode)) {
    return { save, upgrade: null, error: 'P&D classico disponivel apenas em eras V10/V8.' };
  }
  const team = save.teams.find((t) => t.id === teamId);
  if (!team) {
    return { save, upgrade: null, error: 'Equipe nao encontrada.' };
  }
  const costUsd = CLASSIC_UPGRADE_COSTS[department];
  if (team.budgetUsd < costUsd) {
    return { save, upgrade: null, error: 'Orcamento insuficiente para este projeto.' };
  }

  const projectedDelta = buildClassicUpgradeDelta(save, team, department);
  const seq = team.upgrades.length + 1;
  const upgrade: RndUpgradeItem = {
    id: `upg_cls_${team.id}_s${save.seasonNumber}_${seq}`,
    name: `${DEPT_LABELS[department]} Spec ${seq}`,
    department,
    costUsd,
    tokenCost: 0,
    projectedDelta,
    actualDelta: null,
    correlationOutcome: null,
    status: 'ready_for_fp1',
    roundsRemaining: 0,
    createdRound: save.currentRoundIndex,
  };

  const nextTeams = save.teams.map((t) =>
    t.id === teamId
      ? {
          ...t,
          budgetUsd: t.budgetUsd - costUsd,
          upgrades: [...t.upgrades, upgrade],
        }
      : t,
  );
  return {
    save: {
      ...save,
      teams: nextTeams,
      seasonLog: [...save.seasonLog.slice(-49), `${team.name} iniciou ${upgrade.name} (pronto para TL1).`],
    },
    upgrade,
  };
}

export function betOnClassicLoophole(
  save: CareerSaveGame,
  teamId: string,
  loopholeId: RegulationLoopholeId,
): LoopholeBetResult {
  const era = getEraConfig(save.eraId);
  if (!isClassicRndMode(era.rules.rndMode)) {
    return { save, success: false, message: 'Apostas em brecha classica disponiveis apenas nas eras V10/V8.' };
  }
  const team = save.teams.find((t) => t.id === teamId);
  const entry = CLASSIC_LOOPHOLE_CATALOG.find((c) => c.id === loopholeId);
  if (!team || !entry) {
    return { save, success: false, message: 'Equipe ou brecha invalida.' };
  }
  if (team.activeLoophole === loopholeId) {
    return { save, success: false, message: 'A equipe ja utiliza esta brecha.' };
  }
  if (team.budgetUsd < entry.costUsd) {
    return { save, success: false, message: 'Orcamento insuficiente para pesquisar a brecha.' };
  }

  const prng = DeterministicPrng.fromState(save.prngState);
  const td = getTeamTd(save, team);
  const successChance = clamp(
    entry.baseSuccessChance +
      (team.factoryInfra.windTunnelLevel - 3) * 0.06 +
      (td ? td.correlationPrecision * 0.14 : 0) +
      (team.philosophy.riskAppetite - 0.5) * 0.12,
    0.2,
    0.92,
  );
  const success = prng.nextFloat() < successChance;

  let nextTeams: CareerTeam[];
  let message: string;
  if (success) {
    nextTeams = save.teams.map((t) =>
      t.id === teamId
        ? {
            ...t,
            budgetUsd: t.budgetUsd - entry.costUsd,
            activeLoophole: loopholeId,
          }
        : t,
    );
    message = `${team.name} validou a brecha ${entry.name}! Ganho ativo ate eventual Diretiva Tecnica.`;
  } else {
    const learningUpgrade: RndUpgradeItem = {
      id: `upg_loopfail_${team.id}_s${save.seasonNumber}_${team.upgrades.length + 1}`,
      name: `Aprendizado ${entry.name}`,
      department: 'aero',
      costUsd: entry.costUsd,
      tokenCost: 0,
      projectedDelta: { dDownforceMult: 0.008 },
      actualDelta: { dDownforceMult: 0.004 },
      correlationOutcome: 'SIDE_EFFECT',
      status: 'active',
      roundsRemaining: 0,
      createdRound: save.currentRoundIndex,
      activatedRound: save.currentRoundIndex,
      loopholeId,
    };
    nextTeams = save.teams.map((t) =>
      t.id === teamId
        ? {
            ...t,
            budgetUsd: t.budgetUsd - entry.costUsd,
            upgrades: [...t.upgrades, learningUpgrade],
          }
        : t,
    );
    message = `${team.name} nao aprovou ${entry.name} no tunel; pequeno ganho residual aplicado.`;
  }

  return {
    save: {
      ...save,
      prngState: prng.getState(),
      teams: nextTeams,
      seasonLog: [...save.seasonLog.slice(-49), message],
    },
    success,
    message,
  };
}

/** Resolves pending classic upgrades cleanly with tight wind-tunnel correlation. */
export function resolveClassicFp1Upgrades(
  save: CareerSaveGame,
  prng: DeterministicPrng,
): { teams: CareerTeam[]; reports: Fp1ResolutionEntry[] } {
  const reports: Fp1ResolutionEntry[] = [];
  const nextTeams = save.teams.map((team) => {
    let changed = false;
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
      const td = getTeamTd(save, team);
      const wtBoost = (team.factoryInfra.windTunnelLevel - 3) * 0.03;
      const stabBoost = (team.philosophy.orgStability - 0.5) * 0.06;
      const tdBoost = td ? td.correlationPrecision * 0.05 : 0;
      const r = prng.nextFloat();

      let outcome: CorrelationOutcome = 'AS_EXPECTED';
      let actualDelta: CarPatchDelta;
      if (r < clamp(0.15 + wtBoost + tdBoost, 0.06, 0.35)) {
        outcome = 'JACKPOT';
        actualDelta = scaleDelta(u.projectedDelta, 1.12 + prng.nextFloat() * 0.1);
      } else if (r > clamp(0.95 + stabBoost, 0.85, 0.98)) {
        outcome = 'SIDE_EFFECT';
        actualDelta = {
          ...scaleDelta(u.projectedDelta, 0.78),
          dDragMult: (u.projectedDelta.dDragMult ?? 0) + 0.008,
        };
      } else {
        outcome = 'AS_EXPECTED';
        actualDelta = scaleDelta(u.projectedDelta, 0.92 + prng.nextFloat() * 0.12);
      }

      reports.push({
        teamId: team.id,
        teamName: team.name,
        upgradeId: u.id,
        upgradeName: u.name,
        department: u.department,
        outcome,
        projectedDelta: u.projectedDelta,
        actualDelta,
        isSupplierShared: false,
      });

      return {
        ...u,
        status: 'active' as const,
        correlationOutcome: outcome,
        actualDelta,
        activatedRound: save.currentRoundIndex,
      };
    });
    return changed ? { ...team, upgrades: nextUpgrades } : team;
  });

  return { teams: nextTeams, reports };
}

/** Symmetric AI classic R&D & loophole betting between rounds, plus classic engine supplier steps. */
export function simulateAiClassicRndBetweenRounds(
  save: CareerSaveGame,
  prng: DeterministicPrng,
): { teams: CareerTeam[]; engineSuppliers: EngineSupplier[]; logs: string[] } {
  const logs: string[] = [];
  let workingSave: CareerSaveGame = { ...save };

  for (const team of save.teams) {
    if (team.id === save.playerTeamId) continue;
    const roll = prng.nextFloat();
    if (roll < 0.32 + team.philosophy.riskAppetite * 0.15) {
      const dept: UpgradeDepartment =
        team.philosophy.aeroVsPowerBias > 0.25
          ? 'aero'
          : team.philosophy.aeroVsPowerBias < -0.25
            ? 'power_unit'
            : prng.nextFloat() < 0.5
              ? 'aero'
              : 'chassis';
      const res = startClassicUpgradeProject(workingSave, team.id, dept);
      if (res.upgrade) {
        workingSave = res.save;
      }
    }
    // High-risk AI teams occasionally gamble on classic regulation loopholes once per season.
    const currentTeam = workingSave.teams.find((t) => t.id === team.id)!;
    if (
      currentTeam.activeLoophole === null &&
      save.currentRoundIndex <= 3 &&
      prng.nextFloat() < 0.14 * currentTeam.philosophy.riskAppetite
    ) {
      const choice = CLASSIC_LOOPHOLE_CATALOG[prng.nextInt(0, CLASSIC_LOOPHOLE_CATALOG.length - 1)];
      workingSave = { ...workingSave, prngState: prng.getState() };
      const bet = betOnClassicLoophole(workingSave, team.id, choice.id);
      workingSave = bet.save;
      prng.nextFloat(); // advance shared stream past the draw consumed by the bet
      if (bet.success) {
        logs.push(bet.message);
      }
    }
  }

  const engineSuppliers = workingSave.engineSuppliers.map((sup) => {
    if (prng.nextFloat() >= 0.22) return sup;
    const seq = sup.upgrades.length + 1;
    const delta: CarPatchDelta = {
      dIcePowerMult: Number((0.004 + prng.nextFloat() * 0.006).toFixed(5)),
      dReliabilityScore: 0.005,
    };
    logs.push(`Fornecedor ${sup.name} homologou evolucao classica Spec ${seq}.`);
    return {
      ...sup,
      upgrades: [
        ...sup.upgrades,
        {
          id: `upg_sup_cls_${sup.id}_s${save.seasonNumber}_${seq}`,
          name: `${sup.shortCode} Motor Spec ${seq}`,
          department: 'power_unit' as const,
          costUsd: 0,
          tokenCost: 0,
          projectedDelta: delta,
          actualDelta: delta,
          correlationOutcome: 'AS_EXPECTED' as const,
          status: 'active' as const,
          roundsRemaining: 0,
          createdRound: save.currentRoundIndex,
          activatedRound: save.currentRoundIndex,
        },
      ],
    };
  });

  return { teams: workingSave.teams, engineSuppliers, logs };
}
