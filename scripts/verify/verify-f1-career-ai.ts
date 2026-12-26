/**
 * Verifies Fase 2 of the F1 Career & AI Overhaul:
 *   (a) driver_dna.ts + racecraft_utility.ts (launch ramp, dirty air, tyre care, aggressive vs conservative
 *       attack rates, era-gated DEPLOY_BOOST, defense, lift-and-coast, deterministic pressure micro-errors)
 *   (b) pit_strategy.ts (refuelling 1 vs 2 stops, no-refuel full tank, undercut/overcut, double-stack prevention)
 *   (c) Full headless race determinism with identical seed (rwanda_official_short 4 cars × 3 laps, or test_pad fallback)
 *
 * Run: node scripts/verify/run-verify.mjs f1-career-ai
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  boostAvailabilityForEra,
  chooseRacecraftAction,
  createNewCareerSave,
  deriveDriverAiTraits,
  DeterministicPrng,
  dirtyAirPaceMult,
  evaluateUndercut,
  getEraConfig,
  launchProfileFor,
  launchSpeedCapMs,
  planNoRefuelStrategy,
  planRefuelStrategy,
  PressureTracker,
  rollPressureMicroError,
  scoreRacecraftActions,
  staggerTeamStopLaps,
  TeamPitScheduler,
  tyreManagementPaceMult,
  type DriverDNA,
  type RacecraftAction,
  type RacecraftContext,
} from '../../src/career';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { buildCareerAiOpponentField } from '../../src/lib/sim/career-sim-bridge';
import type { AiFieldReport } from '../../src/lib/sim/ai-opponents';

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

function makeDna(overrides: Partial<DriverDNA>): DriverDNA {
  return {
    id: 'test_drv',
    name: 'Test Driver',
    code: 'TST',
    altCode: 'TSX',
    carNumber: 99,
    nationality: 'BR',
    age: 25,
    rawPace: 80,
    qualifyingPace: 80,
    racecraft: 75,
    aggression: 50,
    defense: 50,
    pressureComposure: 70,
    tyreManagement: 70,
    wetSkill: 70,
    startReaction: 75,
    technicalFeedback: 70,
    consistency: 80,
    ...overrides,
  };
}

function verifyLayer1AndRacecraft(): void {
  console.log('1. Layer 1 helpers & Layer 2 Utility AI (driver_dna + racecraft_utility)');

  const strongStarter = deriveDriverAiTraits(makeDna({ startReaction: 90, racecraft: 80 }));
  const frontDry = launchProfileFor(strongStarter, 0, 11, 0);
  const backDry = launchProfileFor(strongStarter, 18, 11, 0);
  const frontWet = launchProfileFor(strongStarter, 0, 11, 1);
  const caps = [0, 0.5, 1, 2, 4, 6.5].map((t) => launchSpeedCapMs(frontDry, t));
  const monotonic = caps.every((v, i) => i === 0 || v >= caps[i - 1]) && caps[caps.length - 1] === Infinity;
  check('launchSpeedCapMs is progressive and monotonic', monotonic, caps.join(','));
  check(
    'launch ramp softens for back-of-grid and wet starts',
    launchSpeedCapMs(backDry, 2) < launchSpeedCapMs(frontDry, 2) &&
      launchSpeedCapMs(frontWet, 2) < launchSpeedCapMs(frontDry, 2),
    `frontDry=${launchSpeedCapMs(frontDry, 2).toFixed(2)} backDry=${launchSpeedCapMs(backDry, 2).toFixed(2)} frontWet=${launchSpeedCapMs(frontWet, 2).toFixed(2)}`,
  );

  const daClose = dirtyAirPaceMult({ gapAheadS: 0.4, fastCorner: true, sensitivity: 1.0, traits: strongStarter });
  const daClear = dirtyAirPaceMult({ gapAheadS: 2.0, fastCorner: true, sensitivity: 1.0, traits: strongStarter });
  const daSlow = dirtyAirPaceMult({ gapAheadS: 0.4, fastCorner: false, sensitivity: 1.0, traits: strongStarter });
  check(
    'dirtyAirPaceMult reduces pace inside 1.5s fast corners only',
    daClose < 1 && daClear === 1 && daSlow === 1,
    `close=${daClose.toFixed(4)} clear=${daClear} slow=${daSlow}`,
  );

  const highCare = deriveDriverAiTraits(makeDna({ tyreManagement: 95 }));
  const lowCare = deriveDriverAiTraits(makeDna({ tyreManagement: 20 }));
  const hotHigh = tyreManagementPaceMult({ traits: highCare, surfaceTempC: 122, wearToCliff: 0.95, strictness: 1.2, wet: false });
  const hotLow = tyreManagementPaceMult({ traits: lowCare, surfaceTempC: 122, wearToCliff: 0.95, strictness: 1.2, wet: false });
  check(
    'tyreManagementPaceMult modulates overheating & wear response',
    hotHigh < hotLow && hotLow < 1,
    `highCare=${hotHigh.toFixed(4)} lowCare=${hotLow.toFixed(4)}`,
  );

  const aggressive = deriveDriverAiTraits(makeDna({ aggression: 95, racecraft: 85 }));
  const conservative = deriveDriverAiTraits(makeDna({ aggression: 15, racecraft: 65 }));
  const attackCtx: RacecraftContext = {
    gapAheadS: 0.65,
    gapBehindS: 3.0,
    closingAheadMs: 1.5,
    closingBehindMs: -0.5,
    cornerAhead: true,
    insideRoomM: 4,
    outsideRoomM: 4,
    soc: 0.8,
    fuelMarginLaps: 2,
    tyreWearToCliff: 0.4,
    wetLevel: 0,
    lapsDone: 2,
    lapsLeft: 8,
  };
  const noBoost = boostAvailabilityForEra(getEraConfig('v8_2007').rules);
  const fullBoost = boostAvailabilityForEra(getEraConfig('ground_effect_2025').rules);
  const aggrScores = scoreRacecraftActions(attackCtx, aggressive, noBoost);
  const consScores = scoreRacecraftActions(attackCtx, conservative, noBoost);
  check(
    'aggressive driver scores ATTACK_INSIDE strictly higher than conservative',
    aggrScores.ATTACK_INSIDE > consScores.ATTACK_INSIDE,
    `${aggrScores.ATTACK_INSIDE.toFixed(3)} vs ${consScores.ATTACK_INSIDE.toFixed(3)}`,
  );

  const countAttacks = (traits: typeof aggressive): number => {
    const prng = new DeterministicPrng(42);
    let attacks = 0;
    for (let i = 0; i < 100; i++) {
      const { action } = chooseRacecraftAction(attackCtx, traits, noBoost, prng);
      if (action === 'ATTACK_INSIDE' || action === 'ATTACK_OUTSIDE') attacks++;
    }
    return attacks;
  };
  const aggrAttacks = countAttacks(aggressive);
  const consAttacks = countAttacks(conservative);
  check(
    'aggressive driver chooses attack actions strictly more often than conservative (100 ticks)',
    aggrAttacks > consAttacks,
    `aggr=${aggrAttacks} cons=${consAttacks}`,
  );

  const straightBattle: RacecraftContext = { ...attackCtx, cornerAhead: false, gapAheadS: 0.5, closingAheadMs: 2.0, soc: 0.9 };
  const v8Prng = new DeterministicPrng(77);
  let v8Boosts = 0;
  for (let i = 0; i < 50; i++) {
    if (chooseRacecraftAction(straightBattle, aggressive, noBoost, v8Prng).action === 'DEPLOY_BOOST') v8Boosts++;
  }
  const gePrng = new DeterministicPrng(77);
  let geBoosts = 0;
  for (let i = 0; i < 50; i++) {
    if (chooseRacecraftAction(straightBattle, aggressive, fullBoost, gePrng).action === 'DEPLOY_BOOST') geBoosts++;
  }
  check(
    'DEPLOY_BOOST gated by era rules (v8_2007=0, ground_effect_2025>0)',
    v8Boosts === 0 && geBoosts > 0,
    `v8=${v8Boosts} ge25=${geBoosts}`,
  );

  const defender = deriveDriverAiTraits(makeDna({ defense: 95, racecraft: 85 }));
  const defCtx: RacecraftContext = {
    ...attackCtx,
    gapAheadS: 4.0,
    gapBehindS: 0.4,
    closingAheadMs: 0,
    closingBehindMs: 2.5,
  };
  const defScores = scoreRacecraftActions(defCtx, defender, noBoost);
  check(
    'defensive driver prefers DEFEND_INSIDE when chased into a corner',
    defScores.DEFEND_INSIDE > defScores.HOLD_RACING_LINE,
    `defend=${defScores.DEFEND_INSIDE.toFixed(3)} hold=${defScores.HOLD_RACING_LINE.toFixed(3)}`,
  );

  const saveCtx: RacecraftContext = {
    ...attackCtx,
    gapAheadS: 5.0,
    gapBehindS: 5.0,
    cornerAhead: false,
    fuelMarginLaps: -0.3,
    tyreWearToCliff: 0.98,
    lapsLeft: 5,
  };
  const saveScores = scoreRacecraftActions(saveCtx, highCare, noBoost);
  check(
    'low fuel / worn tyres in clean air promotes LIFT_AND_COAST',
    saveScores.LIFT_AND_COAST > saveScores.HOLD_RACING_LINE,
    `lift=${saveScores.LIFT_AND_COAST.toFixed(3)} hold=${saveScores.HOLD_RACING_LINE.toFixed(3)}`,
  );

  // Pressure tracker & deterministic micro-errors
  const tracker = new PressureTracker();
  tracker.update(true, 0.45);
  tracker.update(false, 0.45);
  tracker.update(true, 0.5);
  tracker.update(false, 0.5);
  const streakAfter2 = tracker.streak;
  const entryOn3 = tracker.update(true, 0.4);
  tracker.update(false, 2.0);
  const streakAfterClean = tracker.streak;
  check(
    'PressureTracker accumulates streak under <0.7s and resets when clear',
    streakAfter2 === 2 && entryOn3 === 'entry' && streakAfterClean === 0,
    `streak2=${streakAfter2} entry3=${entryOn3} afterClean=${streakAfterClean}`,
  );

  const runPressureRolls = (composure01: number): string[] => {
    const prng = new DeterministicPrng(42);
    const results: string[] = [];
    for (let i = 0; i < 60; i++) {
      const err = rollPressureMicroError({
        streak: 4,
        composure01,
        braking: i % 2 === 0,
        wetLevel: 0,
        prng,
      });
      results.push(err ? err.kind : 'none');
    }
    return results;
  };
  const lowCompA = runPressureRolls(0.30);
  const lowCompB = runPressureRolls(0.30);
  const top10Comp = runPressureRolls(0.88);
  const highComp = runPressureRolls(0.95);
  const lowCount = lowCompA.filter((x) => x !== 'none').length;
  const top10Count = top10Comp.filter((x) => x !== 'none').length;
  const highCount = highComp.filter((x) => x !== 'none').length;
  check(
    'pressure micro-errors are deterministic for fixed seed and scale with 100 - pressureComposure (incl. Top 10)',
    lowCount > top10Count &&
      top10Count > 0 &&
      lowCount > highCount &&
      JSON.stringify(lowCompA) === JSON.stringify(lowCompB),
    `low=${lowCount} top10=${top10Count} high=${highCount}`,
  );
}

function verifyPitStrategy(): void {
  console.log('\n2. Layer 3 Pit Strategy (pit_strategy.ts)');

  const fullRaceFuel20 = 20 * 2.5 + 1.2 * 2.5;
  const refuel1 = planRefuelStrategy({
    raceLaps: 20,
    fuelPerLapKg: 2.5,
    tankCapacityKg: 96,
    pitLaneLossS: 26,
    fuelWeightCostSPerKgLap: 0.03,
    tyreLifeLaps: 14,
    tyreDegSPerLap: 0.05,
    reserveLaps: 1.2,
    minStops: 1,
    maxStops: 2,
  });
  const refuel2 = planRefuelStrategy({
    raceLaps: 20,
    fuelPerLapKg: 2.5,
    tankCapacityKg: 96,
    pitLaneLossS: 10,
    fuelWeightCostSPerKgLap: 0.08,
    tyreLifeLaps: 10,
    tyreDegSPerLap: 0.35,
    reserveLaps: 1.2,
    minStops: 1,
    maxStops: 2,
  });
  check(
    'refuel era carries less than full-race fuel, refuels > 0, and switches 1 vs 2 stops',
    refuel1.refuelling &&
      refuel1.startFuelKg < fullRaceFuel20 &&
      refuel1.refuelKg.length === refuel1.stops &&
      refuel1.refuelKg.every((kg) => kg > 0) &&
      refuel1.stops === 1 &&
      refuel2.stops === 2,
    `refuel1=(stops:${refuel1.stops}, start:${refuel1.startFuelKg}) refuel2=(stops:${refuel2.stops}, start:${refuel2.startFuelKg})`,
  );

  const noRefuel = planNoRefuelStrategy({
    raceLaps: 20,
    fuelPerLapKg: 1.9,
    tankCapacityKg: 110,
    pitLaneLossS: 22,
    tyreLifeLaps: 14,
    tyreDegSPerLap: 0.15,
    twoCompoundRule: true,
    reserveLaps: 1.0,
    maxStops: 2,
  });
  check(
    'no-refuel era starts with full-race fuel, no refuelKg, and >= 1 mandatory stop',
    !noRefuel.refuelling &&
      noRefuel.startFuelKg === 1.9 * 21 &&
      noRefuel.refuelKg.length === 0 &&
      noRefuel.stops >= 1,
    `start=${noRefuel.startFuelKg} stops=${noRefuel.stops}`,
  );

  const undercut = evaluateUndercut({
    lap: 8,
    plannedStopLap: 9,
    lapsLeft: 12,
    gapAheadS: 1.2,
    aheadInTraffic: true,
    aheadTyreAgeLaps: 8,
    myTyreAgeLaps: 8,
    myWearToCliff: 0.72,
    tyreDegSPerLap: 0.2,
    aheadJustPitted: false,
  });
  const overcut = evaluateUndercut({
    lap: 9,
    plannedStopLap: 9,
    lapsLeft: 11,
    gapAheadS: 3.0,
    aheadInTraffic: false,
    aheadTyreAgeLaps: 1,
    myTyreAgeLaps: 8,
    myWearToCliff: 0.65,
    tyreDegSPerLap: 0.15,
    aheadJustPitted: true,
  });
  const stay = evaluateUndercut({
    lap: 4,
    plannedStopLap: 9,
    lapsLeft: 16,
    gapAheadS: 1.0,
    aheadInTraffic: true,
    aheadTyreAgeLaps: 4,
    myTyreAgeLaps: 4,
    myWearToCliff: 0.3,
    tyreDegSPerLap: 0.15,
    aheadJustPitted: false,
  });
  check(
    'evaluateUndercut returns UNDERCUT, OVERCUT, and STAY appropriately',
    undercut === 'UNDERCUT' && overcut === 'OVERCUT' && stay === 'STAY',
    `undercut=${undercut} overcut=${overcut} stay=${stay}`,
  );

  const staggered = staggerTeamStopLaps(
    [
      { code: 'AAA', teamId: 'team_1', stopLaps: [5] },
      { code: 'BBB', teamId: 'team_1', stopLaps: [5] },
    ],
    10,
  );
  const lapA = staggered.get('AAA')?.[0] ?? 0;
  const lapB = staggered.get('BBB')?.[0] ?? 0;
  check(
    'staggerTeamStopLaps separates teammates onto different valid laps >= 2',
    lapA !== lapB && lapA >= 2 && lapB >= 2,
    `AAA=${lapA} BBB=${lapB}`,
  );

  const scheduler = new TeamPitScheduler();
  const g1 = scheduler.request('t1', 'AAA', 5, false);
  const g2Hold = scheduler.request('t1', 'BBB', 5, false);
  const g2Next = scheduler.request('t1', 'BBB', 6, false);
  const g2Crit = scheduler.request('t1', 'BBB', 5, true);
  check(
    'TeamPitScheduler blocks non-critical double stack and allows critical only',
    g1 && !g2Hold && g2Next && g2Crit && scheduler.holds === 1 && scheduler.doubleStacks === 1,
    `g1=${g1} hold=${g2Hold} next=${g2Next} crit=${g2Crit} holds=${scheduler.holds} dbl=${scheduler.doubleStacks}`,
  );
}

function snapshotReport(r: AiFieldReport) {
  return [...r.cars]
    .sort((a, b) => a.position - b.position)
    .map((c) => ({
      code: c.code,
      position: c.position,
      distM: c.distM,
      finishTimeS: c.finishTimeS,
      bestLapMs: c.bestLapMs,
      pitStops: c.pitStops,
      passes: c.stats.passes,
      onTrackPasses: c.stats.onTrackPasses,
      mistakes: c.stats.mistakes,
      pressureMistakes: c.stats.pressureMistakes,
      spins: c.stats.spins,
      offTracks: c.stats.offTracks,
      wallHits: c.stats.wallHits,
      contacts: c.stats.contacts,
    }));
}

function verifyRaceDeterminism(): void {
  console.log('\n3. Full headless race determinism (same seed)');
  const rwandaPath = join(ROOT, 'public/tracks/rwanda_official_short/track_data.json');
  const testPadPath = join(ROOT, 'test-content/tracks/test_pad/track_data.json');
  const useRwanda = existsSync(rwandaPath);
  const trackId = useRwanda ? 'rwanda_official_short' : 'test_pad';
  const raw = JSON.parse(readFileSync(useRwanda ? rwandaPath : testPadPath, 'utf8')) as RawTrackJson;
  setActiveTrack(trackId, raw);
  const track = getActiveTrackData(1200);
  const DT = 1 / 120;

  if (useRwanda) {
    const runRace = (eraId: 'ground_effect_2025' | 'v8_2007', laps: number, maxCars: number) => {
      const save = createNewCareerSave({
        seed: 42,
        eraId,
        playerName: 'Verify Driver',
        playerCode: 'VFY',
        calendarTrackIds: [trackId],
      });
      const { field, env } = buildCareerAiOpponentField(track, null, save, {
        maxCars,
        skill: 70,
        weather: 'clear',
        spectate: true,
        learning: true,
        damage: 'reduced',
        gridOrder: 'pace',
      });
      field.raceLaps = laps;
      field.startRace(true);
      const startFuels = field.sims().map((s) => s.telemetry.fuelKg);
      let t = 0;
      const limitS = 30 + laps * 180;
      while (field.phase !== 'finished' && t < limitS) {
        env.update(DT, field.sims());
        field.update(DT);
        t += DT;
      }
      return { report: field.report(), startFuels };
    };

    const run1 = runRace('ground_effect_2025', 3, 4);
    const run2 = runRace('ground_effect_2025', 3, 4);
    const snap1 = snapshotReport(run1.report);
    const snap2 = snapshotReport(run2.report);
    check(
      'rwanda_official_short 4-car × 3-lap ground_effect_2025 is 100% deterministic',
      JSON.stringify(snap1) === JSON.stringify(snap2),
      `pos1=${snap1.map((c) => c.code).join(',')} pos2=${snap2.map((c) => c.code).join(',')}`,
    );
    const allPitted = snap1.every((c) => c.pitStops >= 1);
    const zeroSpins = snap1.every((c) => c.spins === 0);
    check(
      'all cars completed mandatory pit stop with zero spins',
      allPitted && zeroSpins,
      `pits=${snap1.map((c) => `${c.code}:${c.pitStops}`).join(',')} spins=${snap1.map((c) => c.spins).join(',')}`,
    );

    const v8Save = createNewCareerSave({
      seed: 42,
      eraId: 'v8_2007',
      playerName: 'Verify Driver',
      playerCode: 'VFY',
      calendarTrackIds: [trackId],
    });
    const v8Built = buildCareerAiOpponentField(track, null, v8Save, {
      maxCars: 4,
      skill: 70,
      weather: 'clear',
      spectate: true,
      learning: true,
      damage: 'reduced',
      gridOrder: 'pace',
    });
    v8Built.field.raceLaps = 3;
    v8Built.field.startRace(true);
    const v8StartFuels = v8Built.field.sims().map((s) => s.telemetry.fuelKg);
    const v8AvgFuel = v8StartFuels.reduce((a, b) => a + b, 0) / v8StartFuels.length;
    const geAvgFuel = run1.startFuels.reduce((a, b) => a + b, 0) / run1.startFuels.length;
    // Compare v8_2007 stint fuel vs a full 3-lap + 2-reserve load (refuelling starts lighter than full race)
    const fullRaceV8Built = buildCareerAiOpponentField(track, null, v8Save, {
      maxCars: 4,
      skill: 70,
      weather: 'clear',
      spectate: true,
      learning: true,
      damage: 'reduced',
      gridOrder: 'pace',
    });
    fullRaceV8Built.field.raceLaps = 10;
    fullRaceV8Built.field.startRace(true);
    const v8StartFuel10 = fullRaceV8Built.field.sims()[0].telemetry.fuelKg;
    const refuelLighter = v8StartFuel10 > 0 && v8AvgFuel <= v8StartFuel10 && v8StartFuels.every((kg) => kg > 0);
    check(
      'v8_2007 refuelling era loads light stint fuel at race start',
      refuelLighter,
      `v8_3lapAvg=${v8AvgFuel.toFixed(2)}kg v8_10lapCar0=${v8StartFuel10.toFixed(2)}kg ge25_3lapAvg=${geAvgFuel.toFixed(2)}kg`,
    );
  } else {
    const runPad = () => {
      const save = createNewCareerSave({
        seed: 42,
        eraId: 'ground_effect_2025',
        playerName: 'Verify Driver',
        playerCode: 'VFY',
        calendarTrackIds: [trackId],
      });
      const { field, env } = buildCareerAiOpponentField(track, null, save, {
        maxCars: 6,
        skill: 70,
        weather: 'clear',
        spectate: true,
        learning: true,
        damage: 'reduced',
        gridOrder: 'pace',
      });
      field.raceLaps = 3;
      field.startRace(true);
      for (let i = 0; i < 2400; i++) {
        env.update(DT, field.sims());
        field.update(DT);
      }
      return field.report();
    };
    const s1 = snapshotReport(runPad());
    const s2 = snapshotReport(runPad());
    check(
      'test_pad 6-car × 2400 ticks is 100% deterministic with zero spins',
      JSON.stringify(s1) === JSON.stringify(s2) && s1.every((c) => c.spins === 0),
    );
  }
}

console.log('=== Verifying F1 Career AI (Fase 2) ===');
verifyLayer1AndRacecraft();
verifyPitStrategy();
verifyRaceDeterminism();

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
