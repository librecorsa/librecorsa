/**
 * Verifies Fase 3 of the F1 Career Overhaul: team DNA, engine suppliers, classic + hybrid-chaos R&D,
 * rollback, technical directives, PU grid penalties, season loop determinism and engine decoupling.
 *
 * Run: node scripts/verify/run-verify.mjs f1-career-rnd
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  ALL_ERA_IDS,
  buildCareerSessionGridEntries,
  computeSaveCarPhysicsPatch,
  createNewCareerSave,
  deserializeCareerSave,
  DeterministicPrng,
  getEraConfig,
  serializeCareerSave,
  takeExtraPuComponent,
  type CareerSaveGame,
  type EraId,
} from '../../src/career';
import {
  advanceFromPreSeason,
  maybeIssueMidSeasonTechnicalDirective,
  recordRaceWeekendResult,
  rollbackTeamUpgrade,
  rollConceptAndUpgradeForAi,
  rollHybridCorrelationOutcome,
  simulateCareerRaceDeterministically,
  spendSupplierPuTokens,
  switchTeamEngineSupplier,
  startClassicUpgradeProject,
} from '../../src/career/engine';

let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed++;
}

const hybridEra = ALL_ERA_IDS.find((id) => getEraConfig(id).rules.rndMode === 'hybrid_chaos') as EraId;
const classicEra = ALL_ERA_IDS.find((id) => getEraConfig(id).rules.rndMode === 'classic') as EraId;
const mk = (eraId: EraId, seed = 7): CareerSaveGame =>
  createNewCareerSave({ seed, eraId, playerName: 'Teste Piloto', playerCode: 'TQX' });

// 1. Decoupling of src/career/** including engine/
{
  const bad: string[] = [];
  const walk = (dir: string): void => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.ts')) {
        const src = readFileSync(p, 'utf8');
        for (const m of src.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
          if (/^(three|react|next|@\/)/.test(m[1]) || /webgl/i.test(m[1])) bad.push(`${p}: ${m[1]}`);
        }
      }
    }
  };
  walk(resolve('src/career'));
  check('src/career/** (incl. engine/) sem imports de three/react/next/@/', bad.length === 0, bad.join('; '));
}

// 2. Team philosophy shapes the patch
{
  const save = mk(classicEra);
  const [a, b] = save.teams;
  const withBias = (bias: number, quali: number): CareerSaveGame => ({
    ...save,
    teams: save.teams.map((t) =>
      t.id === a.id ? { ...t, philosophy: { ...t.philosophy, aeroVsPowerBias: bias, qualiVsRaceBias: quali } } : t,
    ),
  });
  const pAero = computeSaveCarPhysicsPatch(withBias(1, 1), a.id, 0);
  const pPower = computeSaveCarPhysicsPatch(withBias(-1, -1), a.id, 0);
  check('Filosofia opostas geram patches diferentes', JSON.stringify(pAero) !== JSON.stringify(pPower));
  const again = computeSaveCarPhysicsPatch(withBias(1, 1), a.id, 0);
  check('Patch deterministico', JSON.stringify(pAero) === JSON.stringify(again));
  check('4 fornecedores de PU', save.engineSuppliers.length === 4 && !!b);
}

// 3. Supplier inheritance
{
  const save = mk(hybridEra);
  const sup = save.engineSuppliers[0];
  const customer = save.teams.find((t) => t.engineSupplierId === sup.id && !t.isWorksTeam) ?? save.teams.find((t) => t.engineSupplierId === sup.id)!;
  const other = save.teams.find((t) => t.engineSupplierId !== sup.id)!;
  const before = [customer, other].map((t) => JSON.stringify(computeSaveCarPhysicsPatch(save, t.id, 0)));
  const res = spendSupplierPuTokens(save, sup.id, { area: 'ice', tokens: 1, immediate: true });
  check('spendSupplierPuTokens sem erro', !res.error, res.error ?? '');
  const after = [customer, other].map((t) => JSON.stringify(computeSaveCarPhysicsPatch(res.save, t.id, 0)));
  check('Upgrade do fornecedor altera equipes contratadas', before[0] !== after[0]);
  check('Nao altera equipes de outro fornecedor', before[1] === after[1]);
  const pre = { ...save, weekendPhase: 'PRE_SEASON' as const };
  const customerOnly = save.teams.find((t) => !t.isWorksTeam)!;
  const target = save.engineSuppliers.find((s) => s.id !== customerOnly.engineSupplierId)!;
  const sw = switchTeamEngineSupplier(pre, customerOnly.id, target.id);
  check(
    'Troca de fornecedor na pre-temporada',
    !sw.error && sw.save.teams.find((t) => t.id === customerOnly.id)!.engineSupplierId === target.id,
    sw.error ?? '',
  );
}

// 4. Correlation outcomes
{
  const rollMany = (params: Parameters<typeof rollHybridCorrelationOutcome>[2], n: number) => {
    const counts: Record<string, number> = {};
    const prng = new DeterministicPrng(99);
    for (let i = 0; i < n; i++) {
      const r = rollHybridCorrelationOutcome(prng, { dDownforceMult: 0.03 } as never, params);
      counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
    }
    return counts;
  };
  const good = rollMany(
    { windTunnelLevel: 5, orgStability: 0.95, tdCorrelationPrecision: 0.9, aeroConcept: 'downwash_stable', puConcept: 'conservative' },
    600,
  );
  const bad = rollMany(
    { windTunnelLevel: 1, orgStability: 0.1, tdCorrelationPrecision: 0.1, aeroConcept: 'extreme_concept', puConcept: 'size_zero' },
    600,
  );
  check(
    'Os 4 resultados de correlacao ocorrem',
    ['JACKPOT', 'AS_EXPECTED', 'SIDE_EFFECT', 'REGRESSION'].every((k) => (good[k] ?? 0) + (bad[k] ?? 0) > 0),
    JSON.stringify({ good, bad }),
  );
  check('Tunel 5 + TD preciso => menos REGRESSION que tunel 1 + extremo', (good.REGRESSION ?? 0) < (bad.REGRESSION ?? 0));
}

// 5. Rollback + stubbornness
{
  const save = mk(hybridEra);
  const team = save.teams.find((t) => t.id === save.playerTeamId)!;
  const before = computeSaveCarPhysicsPatch(save, team.id, 0);
  const upg = {
    id: 'forced-regression',
    name: 'Forced',
    department: 'aero' as const,
    costUsd: 0,
    tokenCost: 0,
    projectedDelta: { dDownforceMult: 0.05 },
    actualDelta: { dDownforceMult: -0.06, dDragMult: 0.04 },
    correlationOutcome: 'REGRESSION' as const,
    status: 'active' as const,
    roundsRemaining: 0,
  };
  const withUpg: CareerSaveGame = {
    ...save,
    teams: save.teams.map((t) => (t.id === team.id ? { ...t, upgrades: [...t.upgrades, upg as never] } : t)),
  };
  const regressed = computeSaveCarPhysicsPatch(withUpg, team.id, 0);
  check('Upgrade com REGRESSION altera o patch', JSON.stringify(before) !== JSON.stringify(regressed));
  const rolled = rollbackTeamUpgrade(withUpg, team.id, upg.id);
  const restored = computeSaveCarPhysicsPatch(rolled, team.id, 0);
  check('Rollback restaura patch original (incl. patchId)', JSON.stringify(before) === JSON.stringify(restored));

  const waitCount = (stub: number): number => {
    let rolledBack = 0;
    for (let seed = 1; seed <= 40; seed++) {
      let s: CareerSaveGame = {
        ...save,
        teams: save.teams.map((t) =>
          t.id === team.id
            ? t
            : {
                ...t,
                philosophy: { ...t.philosophy, stubbornness: stub },
                upgrades: [...t.upgrades, upg as never],
              },
        ),
      };
      const prng = new DeterministicPrng(seed);
      s = rollConceptAndUpgradeForAi(s, prng).save;
      s = rollConceptAndUpgradeForAi(s, prng).save;
      const aiTeams = s.teams.filter((t) => t.id !== team.id);
      rolledBack += aiTeams.filter((t) => t.upgrades.find((u) => u.id === upg.id)?.status !== 'active').length;
    }
    return rolledBack;
  };
  const lo = waitCount(0);
  const hi = waitCount(1);
  check('IA teimosa faz rollback menos que IA flexivel', hi < lo, `stubborn=${hi} flexible=${lo}`);
}

// 6. Technical directives
{
  const save = mk(hybridEra);
  const nerfed: CareerSaveGame = {
    ...save,
    teams: save.teams.map((t, i) => ({ ...t, aeroConcept: i === 0 ? 'extreme_concept' : 'downwash_stable' })),
  };
  const res = maybeIssueMidSeasonTechnicalDirective(nerfed, new DeterministicPrng(5), { forceIssue: true });
  check('Diretiva tecnica emitida', res.issued !== null);
  const t0 = nerfed.teams[0].id;
  const t1 = nerfed.teams[1].id;
  const d0 = JSON.stringify(computeSaveCarPhysicsPatch(nerfed, t0, 0)) !== JSON.stringify(computeSaveCarPhysicsPatch(res.save, t0, 0));
  const d1 = JSON.stringify(computeSaveCarPhysicsPatch(nerfed, t1, 0)) === JSON.stringify(computeSaveCarPhysicsPatch(res.save, t1, 0));
  check('TD nerfa extreme_concept e poupa downwash_stable', d0 && d1, `nerf=${d0} spared=${d1}`);
}

// 7. PU penalties, season loop determinism, round-trip
{
  const save = mk(classicEra, 11);
  const era = getEraConfig(save.eraId);
  let pool = save.teams[0].componentPools[0];
  const kind = 'ice' as keyof typeof pool.units;
  const allocN = era.rules.componentAllocation[kind];
  for (let i = pool.units[kind].length; i < allocN; i++) pool = takeExtraPuComponent(pool, kind, era);
  check('Dentro da alocacao: sem penalidade', pool.pendingGridPenaltyPlaces === 0);
  pool = takeExtraPuComponent(pool, kind, era);
  check('1o extra: +10', pool.pendingGridPenaltyPlaces === 10, String(pool.pendingGridPenaltyPlaces));
  pool = takeExtraPuComponent(pool, kind, era);
  check('2o extra: +5 (15 total)', pool.pendingGridPenaltyPlaces === 15, String(pool.pendingGridPenaltyPlaces));
  const penSave: CareerSaveGame = {
    ...save,
    teams: save.teams.map((t, i) => (i === 0 ? { ...t, componentPools: [pool, t.componentPools[1]] } : t)),
  };
  const g0 = buildCareerSessionGridEntries(save, undefined, { applyQualifyingOrder: true });
  const g1 = buildCareerSessionGridEntries(penSave, undefined, { applyQualifyingOrder: true });
  const carId = g0.find((e) => e.teamId === save.teams[0].id)!;
  const before = carId.startingGridPosition;
  const after = g1.find((e) => e.driver.id === carId.driver.id)!.startingGridPosition;
  check('Penalidade rebaixa posicao de largada', after > before, `${before} -> ${after}`);

  const a = simulateCareerRaceDeterministically(save);
  const b = simulateCareerRaceDeterministically(save);
  check('simulateCareerRaceDeterministically deterministico', serializeCareerSave(a.save) === serializeCareerSave(b.save));
  const rt = deserializeCareerSave(serializeCareerSave(a.save));
  check('Round-trip JSON', rt !== null && serializeCareerSave(rt as CareerSaveGame) === serializeCareerSave(a.save));
  const grid = buildCareerSessionGridEntries(a.save, undefined, { applyQualifyingOrder: true });
  check('Grid tem startingGridPosition unico', new Set(grid.map((g) => g.startingGridPosition)).size === grid.length);
  check('Corrida avanca historico', a.save.roundHistory.length === save.roundHistory.length + 1);

  const classicProj = startClassicUpgradeProject(save, save.playerTeamId, 'aero');
  check('P&D classico inicia projeto', !!classicProj.upgrade, classicProj.error ?? '');
  void advanceFromPreSeason;
  void recordRaceWeekendResult;
}

if (failed > 0) {
  console.error(`\n${failed} verificacao(oes) falharam.`);
  process.exit(1);
}
console.log('\nverify-f1-career-rnd: todas as verificacoes passaram.');
