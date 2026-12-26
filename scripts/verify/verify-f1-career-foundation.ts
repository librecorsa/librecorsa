/**
 * Verifies Fase 1 of the F1 Career & AI Overhaul:
 *   1. Strict decoupling: src/career/ has zero forbidden imports (three, react, next, webgl, @/components, @/lib).
 *   2. Deterministic PRNG state snapshot/restore, savegame round-trip persistence, and PU component grid penalties.
 *   3. All 6 era configs map to valid base chassis & HUD themes; fictional driver codes never match real F1 codes.
 *   4. Immutability of base CarSimProfiles, V4 JSON envelope serialization (with porpoising/wear/window patches),
 *      and measurable 6-second launch speed ordering on test_pad (boosted > baseline > penalised).
 *   5. Deterministic multi-car headless AI field stepping (identical seed => bit-exact distances and positions).
 *
 * Run: node scripts/verify/run-verify.mjs f1-career-foundation
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  ALL_ERA_IDS,
  buildCareerSessionGridEntries,
  createIdentityPhysicsPatch,
  createMemoryCareerStorage,
  createNewCareerSave,
  deserializeCareerSave,
  DeterministicPrng,
  F1_CAREER_STORAGE_KEY,
  FORBIDDEN_REAL_DRIVER_CODES,
  getEraConfig,
  loadCareerGame,
  saveCareerGame,
  serializeCareerSave,
  takeExtraPuComponent,
  type BaseChassisId,
  type CarPhysicsPatch,
  type HudThemeId,
} from '../../src/career';
import { setActiveTrack, getActiveTrackData, type RawTrackJson } from '../../src/lib/track-data';
import { F12007_SIM_PROFILE } from '../../src/lib/sim/f1-2007/F12007Sim';
import { LC25_SIM_PROFILE } from '../../src/lib/sim/f12025-car/Lc25Sim';
import { LC26_SIM_PROFILE } from '../../src/lib/sim/f12026-car/Lc26Sim';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { carConfigToJson } from '../../src/lib/sim/transport/vehicle-codes';
import {
  applyCarPhysicsPatchToSimProfile,
  baseSimProfileForChassis,
  buildCareerAiOpponentField,
  serializePatchedCareerV4Envelope,
} from '../../src/lib/sim/career-sim-bridge';

const ROOT = resolve(import.meta.dirname, '../..');
let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++;
    console.log(`  ok  ${name}`);
  } else {
    failed++;
    console.error(`FAIL  ${name}${detail ? `: ${detail}` : ''}`);
  }
}

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) out.push(...collectTsFiles(abs));
    else if (name.endsWith('.ts') || name.endsWith('.tsx')) out.push(abs);
  }
  return out;
}

function checkDecoupling(): void {
  console.log('1. Strict decoupling (src/career/ imports)');
  const careerDir = join(ROOT, 'src/career');
  const files = collectTsFiles(careerDir);
  check('src/career contains TypeScript modules', files.length >= 7, `${files.length} file(s)`);

  const forbidden = [
    /^three(\/|$)/,
    /^react(-dom)?(\/|$)/,
    /^next(\/|$)/,
    /webgl/i,
    /^@\/components(\/|$)/,
    /^@\/lib(\/|$)/,
    /^\.\.\/lib(\/|$)/,
    /^\.\.\/components(\/|$)/,
  ];
  const importRe = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)/g;
  const violations: string[] = [];

  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    for (const match of src.matchAll(importRe)) {
      const spec = match[1] ?? match[2] ?? '';
      if (forbidden.some((re) => re.test(spec))) {
        violations.push(`${file}: imports "${spec}"`);
      }
    }
  }
  check('zero forbidden imports in src/career/', violations.length === 0, violations.join('; '));
}

function checkPrngPersistenceAndPenalties(): void {
  console.log('\n2. Deterministic PRNG, savegame persistence & PU grid penalties');
  const prngA = new DeterministicPrng(123456);
  const warm = [prngA.nextUint32(), prngA.nextFloat(), prngA.nextGaussian()];
  const snap = prngA.getState();
  const tailA = Array.from({ length: 10 }, () => prngA.nextUint32());
  const prngB = DeterministicPrng.fromState(snap);
  const tailB = Array.from({ length: 10 }, () => prngB.nextUint32());
  check(
    'PRNG snapshot/restore produces identical sequence',
    warm.length === 3 && JSON.stringify(tailA) === JSON.stringify(tailB),
    `${tailA[0]} vs ${tailB[0]}`,
  );

  const save = createNewCareerSave({
    seed: 2025,
    eraId: 'ground_effect_2025',
    playerName: 'Test Driver',
    playerCode: 'TST',
    nowIso: '2026-01-01T00:00:00.000Z',
  });
  const storage = createMemoryCareerStorage();
  saveCareerGame(storage, save);
  const loaded = loadCareerGame(storage);
  check(
    'save/load round-trips CareerSaveGame identically under lc.f1CareerSave',
    F1_CAREER_STORAGE_KEY === 'lc.f1CareerSave' &&
      loaded !== null &&
      serializeCareerSave(loaded) === serializeCareerSave(save) &&
      JSON.stringify(deserializeCareerSave(serializeCareerSave(save))) === JSON.stringify(save),
  );

  const era25 = getEraConfig('ground_effect_2025');
  let pool = save.teams[0].componentPools[0];
  const alloc = era25.rules.componentAllocation.ice;
  for (let i = pool.units.ice.length; i < alloc; i++) {
    pool = takeExtraPuComponent(pool, 'ice', era25);
  }
  check('within season ICE allocation incurs 0 grid penalty', pool.pendingGridPenaltyPlaces === 0, `${pool.pendingGridPenaltyPlaces}`);
  pool = takeExtraPuComponent(pool, 'ice', era25);
  check('1st extra ICE incurs +10 grid penalty', pool.pendingGridPenaltyPlaces === 10 && pool.extraReplacementsTaken.ice === 1, `${pool.pendingGridPenaltyPlaces}`);
  pool = takeExtraPuComponent(pool, 'ice', era25);
  check('2nd extra ICE incurs +5 grid penalty (total 15)', pool.pendingGridPenaltyPlaces === 15 && pool.extraReplacementsTaken.ice === 2, `${pool.pendingGridPenaltyPlaces}`);
}

function checkErasAndRoster(): void {
  console.log('\n3. Era configs & fictional roster integrity');
  const validChassis = new Set<BaseChassisId>(['f1-2007', 'lc25', 'lc26']);
  const validThemes = new Set<HudThemeId>([
    'era_2000_classic',
    'era_2007_v8',
    'era_2011_kers',
    'era_2018_modern',
  ]);
  check('defines all 6 eras', ALL_ERA_IDS.length === 6, ALL_ERA_IDS.join(','));
  const allValid = ALL_ERA_IDS.every((id) => {
    const era = getEraConfig(id);
    return validChassis.has(era.baseChassisId) && validThemes.has(era.hudTheme);
  });
  check('every era resolves valid BaseChassisId and HudThemeId', allValid);

  const clashes: string[] = [];
  for (const eraId of ALL_ERA_IDS) {
    const save = createNewCareerSave({
      seed: 999,
      eraId,
      playerName: 'Check Player',
      playerCode: 'CHK',
    });
    for (const d of save.drivers) {
      if (d.id === save.playerDriverId) continue;
      if (FORBIDDEN_REAL_DRIVER_CODES.has(d.code)) clashes.push(`${eraId}:${d.code}`);
      if (FORBIDDEN_REAL_DRIVER_CODES.has(d.altCode)) clashes.push(`${eraId}:${d.altCode}(alt)`);
    }
    const entries = buildCareerSessionGridEntries(save);
    const codes = new Set(entries.map((e) => e.effectiveCode));
    if (entries.length !== 20 || codes.size !== 20) {
      clashes.push(`${eraId}:grid=${entries.length}/unique=${codes.size}`);
    }
  }
  check('no generated driver code or altCode collides with real F1 codes and grids have 20 unique entries', clashes.length === 0, clashes.join(', '));
}

function checkPatchingSerializationAndLaunch(): void {
  console.log('\n4. Immutability, V4 wire serialization & physics launch ordering');
  const testPadRaw = JSON.parse(readFileSync(join(ROOT, 'test-content/tracks/test_pad/track_data.json'), 'utf8')) as RawTrackJson;
  setActiveTrack('test_pad', testPadRaw);
  const track = getActiveTrackData(1200);

  const chassisList: BaseChassisId[] = ['f1-2007', 'lc25', 'lc26'];
  const baseRefs = {
    'f1-2007': F12007_SIM_PROFILE,
    lc25: LC25_SIM_PROFILE,
    lc26: LC26_SIM_PROFILE,
  };
  const beforeSnapshots = Object.fromEntries(
    chassisList.map((id) => [id, carConfigToJson(baseRefs[id].config)]),
  );

  for (const chassisId of chassisList) {
    const base = baseSimProfileForChassis(chassisId);
    const identity = createIdentityPhysicsPatch(chassisId, 'id_check');
    check(
      `${chassisId}: identity patch returns exact baseProfile reference`,
      applyCarPhysicsPatchToSimProfile(base, identity) === base,
    );

    const stressPatch: CarPhysicsPatch = {
      ...identity,
      patchId: `career:${chassisId}:stress:00000001`,
      teamId: 'stress_team',
      icePowerMult: 1.07,
      ersDeployMult: 1.05,
      ersHarvestMult: 1.08,
      fuelEfficiencyMult: 1.06,
      downforceMult: 1.09,
      dragMult: 0.96,
      aeroBalanceFrontDelta: 0.02,
      dirtyAirSensitivityMult: 1.15,
      porpoisingSeverity: 0.5,
      massDeltaKg: -10,
      mechanicalGripMult: 1.04,
      brakeTorqueMult: 1.05,
      tyreWearMult: 1.4,
      tyreWindowStrictness: 1.6,
      coolingEfficiency: 0.85,
      reliabilityScore: 0.82,
    };

    const patched = applyCarPhysicsPatchToSimProfile(base, stressPatch);
    const jsonOk = (() => {
      const cfgJson = carConfigToJson(patched.config);
      const envJson = serializePatchedCareerV4Envelope(stressPatch);
      const parsedEnv = JSON.parse(envJson) as { config?: unknown; garage?: unknown; carId?: string };
      return cfgJson.length > 100 && parsedEnv.carId === chassisId && Boolean(parsedEnv.config) && Boolean(parsedEnv.garage);
    })();
    check(`${chassisId}: patched config and V4 envelope serialize cleanly`, jsonOk);
    check(
      `${chassisId}: base CarSimProfile/config was not mutated`,
      carConfigToJson(baseRefs[chassisId].config) === beforeSnapshots[chassisId],
    );
  }

  // 6-second full-throttle launch comparison on test_pad (root = null)
  const runLaunchKmh = (patch: CarPhysicsPatch): number => {
    const profile = applyCarPhysicsPatchToSimProfile(LC25_SIM_PROFILE, patch);
    const sim = new F12026CarSim(track, null, profile);
    sim.aiAutopilot = false;
    sim.autoGearbox = true;
    sim.tireCompound = 'soft';
    sim.resetToStartGrid(false);
    for (let i = 0; i < 60 * 6; i++) {
      sim.step(1 / 60, { throttle: 1, brake: 0 });
    }
    return sim.telemetry.speedKmh;
  };

  const basePatch = createIdentityPhysicsPatch('lc25', 'launch_base');
  const boostedPatch: CarPhysicsPatch = {
    ...basePatch,
    patchId: 'career:lc25:launch_boosted:1',
    icePowerMult: 1.08,
    dragMult: 0.95,
    massDeltaKg: -15,
  };
  const penalisedPatch: CarPhysicsPatch = {
    ...basePatch,
    patchId: 'career:lc25:launch_penalised:1',
    icePowerMult: 0.93,
    massDeltaKg: 35,
  };

  const boostedKmh = runLaunchKmh(boostedPatch);
  const baseKmh = runLaunchKmh(basePatch);
  const penalisedKmh = runLaunchKmh(penalisedPatch);
  check(
    '6s launch speed ordering: boosted > baseline > penalised (lc25 on test_pad)',
    boostedKmh > baseKmh && baseKmh > penalisedKmh,
    `boosted=${boostedKmh.toFixed(2)} baseline=${baseKmh.toFixed(2)} penalised=${penalisedKmh.toFixed(2)} km/h`,
  );
}

function checkDeterministicMultiCarField(): void {
  console.log('\n5. Deterministic multi-car headless career field step');
  const testPadRaw = JSON.parse(readFileSync(join(ROOT, 'test-content/tracks/test_pad/track_data.json'), 'utf8')) as RawTrackJson;
  setActiveTrack('test_pad', testPadRaw);
  const track = getActiveTrackData(1200);

  const runTicks = () => {
    const save = createNewCareerSave({
      seed: 777,
      eraId: 'ground_effect_2025',
      playerName: 'Det Check',
      playerCode: 'DET',
      calendarTrackIds: ['test_pad'],
    });
    const built = buildCareerAiOpponentField(track, null, save, {
      maxCars: 4,
      skill: 75,
      spectate: true,
      learning: false,
      damage: 'off',
    });
    built.field.raceLaps = 2;
    built.field.startRace(true);
    const dt = 1 / 60;
    for (let i = 0; i < 300; i++) {
      built.env.update(dt, built.field.sims());
      built.field.update(dt);
    }
    return built.field.report().cars.map((c) => ({
      code: c.code,
      position: c.position,
      distM: c.distM,
    }));
  };

  const run1 = runTicks();
  const run2 = runTicks();
  const exact =
    run1.length === 4 &&
    run1.every((c, i) => c.code === run2[i].code && c.position === run2[i].position && c.distM === run2[i].distM);
  check(
    'identical seed (777, 4 cars, 300 ticks) produces bit-exact distances and positions',
    exact,
    JSON.stringify({ run1, run2 }),
  );
}

checkDecoupling();
checkPrngPersistenceAndPenalties();
checkErasAndRoster();
checkPatchingSerializationAndLaunch();
checkDeterministicMultiCarField();

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
