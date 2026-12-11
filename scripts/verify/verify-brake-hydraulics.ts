/**
 * Brake hydraulics, clean brake-disc thermal accounting, and dynamic-peak ABS/TC verification
 * (`src/lib/sim/f12026-car/brake-hydraulics.ts`, `VehiclePhysics.ts`, `F12026CarSim.ts`):
 * - Per-wheel hydraulic pressure build/release lag (12–18 ms) and step-size independence
 * - Clean brake-disc thermal accounting (caliper friction torque only, excluding rolling resistance and handbrake)
 * - Active brush tyre longitudinal peak slip (braking & traction) matching `brushForces()` maxima, plus cold/wet shrink
 *   and conservative low-grip scaling with preserved dial ordering
 * - 3-phase ABS hydraulic modulator (DUMP / HOLD / BUILD) with spin-up recovery
 * - Dry and wet 240→60 km/h ABS stops (stopping distance, wheel-speed troughs, disc peak temperature) vs pre-change
 *   baseline on AMG GT3, F1 2026, Nissan R32/R33
 * - AMG GT3 threshold braking g stability within ±2 %
 *
 *   npx tsx scripts/verify/verify-brake-hydraulics.ts
 */
import {
  ABS_VALVE_BUILD,
  ABS_VALVE_DUMP,
  ABS_VALVE_HOLD,
  absSolenoidPulseFactor,
  brushPeakBrakeSlipRatio,
  brushPeakDriveSlipRatio,
  computeAbsWheelTarget,
  computeTcDynamicPeak,
  lowGripSlipScale,
  resolveBrakeHydraulicParams,
  stepAbsChannelValve,
  stepWheelHydraulicPressure,
  type AbsChannelStepOut,
  type TcDynamicPeakOut,
} from '../../src/lib/sim/f12026-car/brake-hydraulics';
import { brushForces, brushPeakSlipTan, type BrushForces } from '../../src/lib/sim/f12026-car/brush-tyre';
import { compoundData, F12026_CAR_CONFIG, type CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { createTyreRuntime, VehiclePhysics } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import { AMG_GT3_CONFIG } from '../../src/lib/sim/gt3/AmgGt3Config';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { createNissanR32Sim } from '../../src/lib/sim/classic/NissanR32Sim';
import { NISSAN_R33_CONFIG } from '../../src/lib/sim/classic/NissanR33Config';
import { createNissanR33Sim } from '../../src/lib/sim/classic/NissanR33Sim';
import { SUZUKI_LIANA_CONFIG } from '../../src/lib/sim/road/SuzukiLianaConfig';
import { createFlatTestTrack } from '../lib/flat-track';
import { GT3_REF, measureGt3 } from '../lib/gt3-reference';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(68)} ${detail}`);
  if (!ok) failures.push(name);
};
const fmt = (v: number, d = 2) => v.toFixed(d);
const flat = new FlatGroundQuery(0);
const flatTrack = createFlatTestTrack(40_000, 3000);
const DT = 1 / 120;

// ---------------------------------------------------------------------------
// 1. Per-wheel hydraulic pressure build / release lag (12–18 ms)
// ---------------------------------------------------------------------------
console.log('== 1. Per-wheel brake hydraulic pressure lag');
{
  const bbw = resolveBrakeHydraulicParams(F12026_CAR_CONFIG.brakes);
  const race = resolveBrakeHydraulicParams(AMG_GT3_CONFIG.brakes);
  const road = resolveBrakeHydraulicParams(SUZUKI_LIANA_CONFIG.brakes);
  check(
    'Class hydraulic lag spans 12–18 ms (BBW < race < road), fast ABS dump',
    bbw.buildLagS >= 0.012 &&
      bbw.buildLagS < race.buildLagS &&
      race.buildLagS < road.buildLagS &&
      road.buildLagS <= 0.018 &&
      race.absDumpLagS < race.releaseLagS,
    `BBW ${(bbw.buildLagS * 1000).toFixed(0)}ms, race ${(race.buildLagS * 1000).toFixed(0)}ms, road ${(road.buildLagS * 1000).toFixed(0)}ms, dump ${(race.absDumpLagS * 1000).toFixed(0)}ms`
  );

  // Step-size invariance: one 2 ms step vs four 0.5 ms substeps
  const pOne = stepWheelHydraulicPressure(0, 1, false, race, 0.002);
  let pFour = 0;
  for (let k = 0; k < 4; k++) pFour = stepWheelHydraulicPressure(pFour, 1, false, race, 0.0005);
  check(
    'Hydraulic exponential integrator is step-size independent (500 Hz vs 2 kHz)',
    Math.abs(pOne - pFour) < 1e-12,
    `|Δ| = ${Math.abs(pOne - pFour).toExponential(1)}`
  );

  // Full-car AMG GT3 step build & release response
  const car = new VehiclePhysics({ ground: flat, config: AMG_GT3_CONFIG as unknown as CarPhysicsConfig, airDensity: 1.2 });
  car.reset(0, 0, 0, 60);
  car.step(0.002, { throttle: 0, brake: 1, steer: 0 });
  const p2ms = car.wheels[0].brakePressure;
  let t63 = NaN;
  for (let ms = 4; ms <= 100; ms += 2) {
    car.step(0.002, { throttle: 0, brake: 1, steer: 0 });
    if (Number.isNaN(t63) && car.wheels[0].brakePressure >= 1 - Math.exp(-1)) t63 = ms;
  }
  const p100ms = car.wheels[0].brakePressure;
  let tRel37 = NaN;
  for (let ms = 2; ms <= 150; ms += 2) {
    car.step(0.002, { throttle: 0, brake: 0, steer: 0 });
    if (Number.isNaN(tRel37) && car.wheels[0].brakePressure <= Math.exp(-1)) tRel37 = ms;
  }
  const pAfterRelease = car.wheels[0].brakePressure;
  check(
    'AMG GT3 hydraulic step builds in ~15 ms (not instant) and releases cleanly',
    p2ms > 0.08 && p2ms < 0.2 && t63 >= 14 && t63 <= 18 && p100ms > 0.99 && tRel37 >= 12 && tRel37 <= 16 && pAfterRelease === 0,
    `p(2ms)=${fmt(p2ms, 3)}, τ_build=${t63}ms, p(100ms)=${fmt(p100ms, 3)}, τ_rel=${tRel37}ms, final=${pAfterRelease}`
  );
}

// ---------------------------------------------------------------------------
// 2. Clean brake-disc thermal accounting (friction torque only)
// ---------------------------------------------------------------------------
console.log('\n== 2. Clean brake-disc thermal accounting');
{
  const runGt3 = (brake: number) => {
    const car = new VehiclePhysics({ ground: flat, config: AMG_GT3_CONFIG as unknown as CarPhysicsConfig, airDensity: 1.2 });
    car.reset(0, 0, 0, 250 / 3.6);
    for (const w of car.wheels) w.brakeDisc.surfaceTempC = w.brakeDisc.coreTempC = 200;
    for (let t = 0; t < 3; t += 0.002) car.step(0.002, { throttle: 0.7, brake, steer: 0 });
    return {
      discC: car.wheels[0].brakeDisc.surfaceTempC,
      frictionNm: car.wheels[0].brakeFrictionTorqueNm,
      totalBrakeNm: car.wheels[0].brakeTorqueNm,
    };
  };
  const coast = runGt3(0);
  const light = runGt3(0.015);
  const expectedCaliperNm = 0.015 * AMG_GT3_CONFIG.brakes.maxTorqueNm * AMG_GT3_CONFIG.brakes.front_bias;
  check(
    'Rolling resistance stays in wheel drag but never enters brakeFrictionTorqueNm',
    coast.frictionNm === 0 &&
      coast.totalBrakeNm > 15 &&
      Math.abs(light.frictionNm - expectedCaliperNm) < 1.5 &&
      light.totalBrakeNm > light.frictionNm + 15 &&
      light.discC < 185.5,
    `coast fric=${fmt(coast.frictionNm, 1)} / tot=${fmt(coast.totalBrakeNm, 1)} Nm; light fric=${fmt(light.frictionNm, 1)} Nm (exp ${fmt(expectedCaliperNm, 1)}), disc ${fmt(light.discC, 1)}°C (was 187.5°C)`
  );

  // Handbrake must not heat rear service brake discs when foot brake is lightly touched
  const runLianaHb = (handbrake: number, brake: number) => {
    const car = new VehiclePhysics({ ground: flat, config: SUZUKI_LIANA_CONFIG as unknown as CarPhysicsConfig, airDensity: 1.2 });
    car.reset(0, 0, 0, 120 / 3.6);
    for (const w of car.wheels) w.brakeDisc.surfaceTempC = w.brakeDisc.coreTempC = 80;
    for (let t = 0; t < 1.5; t += 0.002) car.step(0.002, { throttle: 0, brake, handbrake, steer: 0 });
    return {
      rearDiscC: car.wheels[2].brakeDisc.surfaceTempC,
      rearFrictionNm: car.wheels[2].brakeFrictionTorqueNm,
      rearTotalNm: car.wheels[2].brakeTorqueNm,
    };
  };
  const noHb = runLianaHb(0, 0.02);
  const withHb = runLianaHb(1, 0.02);
  check(
    'Liana handbrake (1600 Nm) does not feed rear service disc thermal model',
    withHb.rearTotalNm > 1500 &&
      withHb.rearFrictionNm < 25 &&
      withHb.rearDiscC <= noHb.rearDiscC + 0.1 &&
      withHb.rearDiscC < 79.0,
    `hb=0 disc=${fmt(noHb.rearDiscC, 2)}°C vs hb=1 disc=${fmt(withHb.rearDiscC, 2)}°C (was 82.5°C), fric=${fmt(withHb.rearFrictionNm, 1)} vs tot=${fmt(withHb.rearTotalNm, 0)} Nm`
  );
}

// ---------------------------------------------------------------------------
// 3. Active-tyre longitudinal peak slip & low-grip scaling
// ---------------------------------------------------------------------------
console.log('\n== 3. Active brush tyre longitudinal peak slip & low-grip scaling');
{
  const out: BrushForces = { fx: 0, fy: 0, slipNorm: 0 };
  for (const [name, cfg] of [
    ['AMG GT3', AMG_GT3_CONFIG as unknown as CarPhysicsConfig],
    ['F1 2026', F12026_CAR_CONFIG as unknown as CarPhysicsConfig],
    ['Nissan R33', NISSAN_R33_CONFIG as unknown as CarPhysicsConfig],
    ['Suzuki Liana', SUZUKI_LIANA_CONFIG as unknown as CarPhysicsConfig],
  ] as const) {
    const soft = compoundData(cfg, cfg.compoundSlots.soft);
    const rt = createTyreRuntime(soft, false);
    const bt = rt.brush!;
    const tanPeak = brushPeakSlipTan(bt, soft.modelData.Fz0, 1, 1);
    const kBrk = brushPeakBrakeSlipRatio(tanPeak, bt.longStiffnessMult);
    const kDrv = brushPeakDriveSlipRatio(tanPeak, bt.longStiffnessMult);
    brushForces(bt, -kBrk, 0, tanPeak, out);
    const brkFx = -out.fx;
    const brkU = out.slipNorm;
    brushForces(bt, kDrv, 0, tanPeak, out);
    const drvFx = out.fx;
    const drvU = out.slipNorm;
    check(
      `${name}: derived braking (${fmt(kBrk * 100, 1)}%) and drive (${fmt(kDrv * 100, 1)}%) peaks hit |Fx|=1, u=1`,
      Math.abs(brkFx - 1) < 1e-9 && Math.abs(brkU - 1) < 1e-9 && Math.abs(drvFx - 1) < 1e-9 && Math.abs(drvU - 1) < 1e-9,
      `brake κ=${fmt(kBrk, 4)} (Fx=${fmt(brkFx, 4)}), drive κ=${fmt(kDrv, 4)} (Fx=${fmt(drvFx, 4)})`
    );
  }

  // Wet/cold peak-slip shrink + conservative low-grip scaling + strict dial monotonicity
  const dryTarget3 = computeAbsWheelTarget({
    peakBrakeSlip: 0.094,
    nominalPeakBrakeSlip: 0.093,
    gripState: 1.0,
    rearLatGuard: 1,
    mapShare: 0.98,
    tableTarget: 0,
  });
  const wetTarget3 = computeAbsWheelTarget({
    peakBrakeSlip: 0.078,
    nominalPeakBrakeSlip: 0.093,
    gripState: 0.72,
    rearLatGuard: 1,
    mapShare: 0.98,
    tableTarget: 0,
  });
  const aquaTarget3 = computeAbsWheelTarget({
    peakBrakeSlip: 0.036,
    nominalPeakBrakeSlip: 0.093,
    gripState: 0.18,
    rearLatGuard: 1,
    mapShare: 0.98,
    tableTarget: 0,
  });
  check(
    'ABS target shrinks with tyre peak and tightens conservatively in low grip',
    lowGripSlipScale(1.0) === 1 &&
      lowGripSlipScale(0.5) < 0.9 &&
      wetTarget3 < dryTarget3 * 0.82 &&
      aquaTarget3 < dryTarget3 * 0.35,
    `dry=${fmt(dryTarget3, 4)} → wet=${fmt(wetTarget3, 4)} → aqua=${fmt(aquaTarget3, 4)}`
  );

  // Table-based ABS maintains strict level ordering in wet conditions
  const f1Levels = [0.08, 0.1, 0.12, 0.15, 0.19];
  const wetTargets = f1Levels.map((tbl) =>
    computeAbsWheelTarget({
      peakBrakeSlip: 0.068,
      nominalPeakBrakeSlip: 0.086,
      gripState: 0.68,
      rearLatGuard: 1,
      mapShare: null,
      tableTarget: tbl,
    })
  );
  const monotonic = wetTargets.every((v, idx) => idx === 0 || v > wetTargets[idx - 1]);
  check(
    'Table-based ABS preserves dial monotonicity in wet while curbing loose-level overshoot',
    monotonic && wetTargets[3] < 0.11,
    `wet targets: ${wetTargets.map((v) => fmt(v, 3)).join(' < ')}`
  );

  // Conservative road-car table target far below live wet peak (Liana 8 % on 19 % nom / 14.25 % wet peak) stays
  // monotonic and avoids over-choking while still protecting against aquaplaning
  const lianaLevels = [0.05, 0.08, 0.11, 0.14, 0.16];
  const lianaWetTargets = lianaLevels.map((tbl) =>
    computeAbsWheelTarget({
      peakBrakeSlip: 0.1425,
      nominalPeakBrakeSlip: 0.19,
      gripState: 0.56,
      rearLatGuard: 1,
      mapShare: null,
      tableTarget: tbl,
    })
  );
  const lianaAqua = computeAbsWheelTarget({
    peakBrakeSlip: 0.04,
    nominalPeakBrakeSlip: 0.19,
    gripState: 0.2,
    rearLatGuard: 1,
    mapShare: null,
    tableTarget: 0.08,
  });
  const lianaMono = lianaWetTargets.every((v, idx) => idx === 0 || v > lianaWetTargets[idx - 1]);
  check(
    'Road-car table ABS avoids over-choking in wet while tightening under aquaplaning',
    lianaMono && lianaWetTargets[1] > 0.06 && lianaWetTargets[1] < 0.08 && lianaAqua < 0.03,
    `Liana wet 8%=${fmt(lianaWetTargets[1], 4)}, aqua=${fmt(lianaAqua, 4)}, ladder=${lianaWetTargets.map((v) => fmt(v, 3)).join('<')}`
  );

  // TC dynamic peak tightens on split-mu wet wheel
  const tcDry: TcDynamicPeakOut = { targetScale: 1, peakDriveSlip: 0.1, peakSlipAngleRad: 0.1 };
  const tcWet: TcDynamicPeakOut = { targetScale: 1, peakDriveSlip: 0.1, peakSlipAngleRad: 0.1 };
  computeTcDynamicPeak(0.1, 0.114, 0.114, 0.114, 0.114, 1.0, 1.0, 0.11, 0.11, 0.11, tcDry);
  computeTcDynamicPeak(0.1, 0.114, 0.068, 0.114, 0.114, 1.0, 0.52, 0.11, 0.075, 0.11, tcWet);
  check(
    'TC dynamic peak tightens target and Stage-B peak when one driven wheel hits a wet patch',
    Math.abs(tcDry.targetScale - 1) < 1e-9 && tcWet.targetScale < 0.72 && tcWet.peakDriveSlip < 0.09,
    `dry scale=${fmt(tcDry.targetScale, 3)}, split-mu wet scale=${fmt(tcWet.targetScale, 3)}, peak=${fmt(tcWet.peakDriveSlip, 3)}`
  );
}

// ---------------------------------------------------------------------------
// 4. 3-phase ABS modulator (DUMP / HOLD / BUILD)
// ---------------------------------------------------------------------------
console.log('\n== 4. 3-phase ABS modulator (DUMP / HOLD / BUILD)');
{
  const out: AbsChannelStepOut = { cut: 1, phase: ABS_VALVE_BUILD };
  const base = {
    currentCut: 0.85,
    slipLock: 0.13,
    wheelAccelRadS2: -90,
    carDecelRadS2: 50,
    rollingRadiusM: 0.34,
    speedMs: 40,
    effTarget: 0.09,
    gripState: 1,
    absRateHz: 240,
    absApplyShare: 0.65,
    absReleaseShare: 0.16,
    reapplyScale: 1.2,
    absGain: 12.5,
    absFloor: 0.08,
    absAnticipationS: 0.016,
    h: 0.002,
  };
  stepAbsChannelValve(base, out);
  const dumped = out.phase === ABS_VALVE_DUMP && out.cut < base.currentCut;
  // In crest deadband with steady wheel decel: HOLD
  stepAbsChannelValve({ ...base, currentCut: 0.7, slipLock: 0.082, wheelAccelRadS2: -50 }, out);
  const held = out.phase === ABS_VALVE_HOLD && out.cut === 0.7;
  // Rapid spin-up recovery: BUILD
  stepAbsChannelValve({ ...base, currentCut: 0.55, slipLock: 0.095, wheelAccelRadS2: 10 }, out);
  const built = out.phase === ABS_VALVE_BUILD && out.cut > 0.55;
  // Smoothly decelerating wheel below the crest deadband (zero excess decel): must exit HOLD into BUILD
  stepAbsChannelValve({ ...base, currentCut: 0.5, slipLock: 0.045, wheelAccelRadS2: -18, carDecelRadS2: 18, speedMs: 8, effTarget: 0.065 }, out);
  const exitsHold = out.phase === ABS_VALVE_BUILD && out.cut > 0.5;
  check(
    'ABS valve enters DUMP on excess slip, HOLD in crest band, BUILD on spin-up & below deadband',
    dumped && held && built && exitsHold,
    `dump=${dumped} hold=${held} build=${built} exitsHold=${exitsHold}`
  );

  // Solenoid accumulator vent pulse dips cleanly inside [0, duty) and returns 1 outside
  const pStart = absSolenoidPulseFactor(0, 0.2, 0.6);
  const pMid = absSolenoidPulseFactor(0.1, 0.2, 0.6);
  const pOut = absSolenoidPulseFactor(0.25, 0.2, 0.6);
  check(
    'ABS solenoid vent pulse vents smoothly inside duty window and stays 1 outside',
    Math.abs(pStart - 1) < 1e-9 && Math.abs(pMid - 0.4) < 1e-9 && pOut === 1,
    `start=${fmt(pStart, 2)} mid=${fmt(pMid, 2)} out=${fmt(pOut, 2)}`
  );
}

// ---------------------------------------------------------------------------
// 5. Dry & wet 240→60 km/h ABS stops (before vs after)
// ---------------------------------------------------------------------------
console.log('\n== 5. Dry & wet 240→60 km/h ABS stops (before vs after)');
interface StopMetrics {
  distM: number;
  meanG: number;
  maxFrontLockPct: number;
  minFrontWheelRatio: number;
  peakFrontDiscC: number;
  deepLockPct: number;
  phasesSeen: [number, number, number];
}

function measureAbsStop(
  makeSim: () => F12026CarSim,
  absLevel: number,
  fromKmh: number,
  toKmh: number,
  waterMm: number,
  compound: 'soft' | 'wet' = 'soft'
): StopMetrics {
  const sim = makeSim();
  sim.tireCompound = compound;
  sim.assistPreset = absLevel > 0 ? 'semi_pro' : 'pro';
  sim.setLiveTuner({ absLevel, tcLevel: 0 });
  sim.teleportToDistance(1000, fromKmh / 3.6);
  const v = sim.vehicle;
  v.waterMm = waterMm;
  v.wheelWaterMm.fill(waterMm);
  const warmC = compound === 'wet' ? 65 : 78;
  for (const w of v.wheels) {
    w.surfaceTempC = w.coreTempC = warmC;
    for (let b = 0; b < 3; b++) w.bandTempsC[b] = w.bandCarcassTempsC[b] = w.bandCoreTempsC[b] = warmC;
    w.circumferentialTempsC.fill(warmC);
  }
  const s0 = sim.telemetry.trackDistanceM;
  let maxLock = 0;
  let minRatio = 1;
  let peakDisc = 0;
  let deepSteps = 0;
  let steps = 0;
  const phasesSeen: [number, number, number] = [0, 0, 0];
  for (let t = 0; t < 15 && sim.telemetry.speedKmh > toKmh; t += DT) {
    v.waterMm = waterMm;
    v.wheelWaterMm.fill(waterMm);
    sim.step(DT, { brake: 1, throttle: 0 });
    steps++;
    const fl = v.wheels[0];
    const fr = v.wheels[1];
    const lock = Math.max(-fl.slipRatio, -fr.slipRatio);
    maxLock = Math.max(maxLock, lock);
    minRatio = Math.min(minRatio, (fl.omega * fl.rollingRadius) / Math.max(1, fl.vx), (fr.omega * fr.rollingRadius) / Math.max(1, fr.vx));
    peakDisc = Math.max(peakDisc, fl.brakeDisc.surfaceTempC, fr.brakeDisc.surfaceTempC);
    if (lock > 0.25) deepSteps++;
    const ph = (sim as unknown as { absValvePhase: number[] }).absValvePhase;
    phasesSeen[ph[0]]++;
  }
  const distM = sim.telemetry.trackDistanceM - s0;
  const meanG = ((fromKmh / 3.6) ** 2 - (toKmh / 3.6) ** 2) / (2 * distM * 9.81);
  return {
    distM,
    meanG,
    maxFrontLockPct: maxLock * 100,
    minFrontWheelRatio: minRatio,
    peakFrontDiscC: peakDisc,
    deepLockPct: (deepSteps / Math.max(1, steps)) * 100,
    phasesSeen,
  };
}

// Recorded pre-rank-9 baseline on 230fae393:
//   AMG GT3 dry ABS 3:               105.2 m, trough 0.895, maxLock 10.5 %, disc 399 °C
//   AMG GT3 wet 1.2mm (wet) ABS 3:   173.7 m, trough 0.846, maxLock 15.3 %, disc 320 °C
//   AMG GT3 wet 1.2mm (wet) ABS 11:  174.6 m, trough 0.834, maxLock 16.6 %, disc 317 °C
//   AMG GT3 wet 1.0mm (slick) ABS 3: 692.2 m, trough 0.000, maxLock 100.0 %, deepLock 97.4 %, disc 198 °C
//   F1 2026 dry ABS 5:                69.4 m, trough 0.824, maxLock 17.6 %, disc 577 °C
//   F1 2026 wet 1.2mm (wet) ABS 5:    96.7 m, trough 0.805, maxLock 19.5 %, disc 513 °C
{
  const gt3Dry = measureAbsStop(() => createAmgGt3Sim(flatTrack), 3, 240, 60, 0, 'soft');
  check(
    'AMG GT3 dry 240→60 ABS 3: tight stop, all 3 ABS phases active, clean trough',
    gt3Dry.distM > 102 &&
      gt3Dry.distM < 110 &&
      gt3Dry.minFrontWheelRatio >= 0.89 &&
      gt3Dry.maxFrontLockPct < 10.5 &&
      gt3Dry.peakFrontDiscC > 370 &&
      gt3Dry.peakFrontDiscC < 430 &&
      gt3Dry.phasesSeen[ABS_VALVE_DUMP] > 0 &&
      gt3Dry.phasesSeen[ABS_VALVE_HOLD] > 0 &&
      gt3Dry.phasesSeen[ABS_VALVE_BUILD] > 0,
    `${fmt(gt3Dry.distM, 1)} m (was 105.2), trough ${fmt(gt3Dry.minFrontWheelRatio, 3)} (was 0.895), maxLock ${fmt(gt3Dry.maxFrontLockPct, 1)}%, disc ${fmt(gt3Dry.peakFrontDiscC, 0)}°C, B/H/D=${gt3Dry.phasesSeen.join('/')}`
  );

  const gt3Wet3 = measureAbsStop(() => createAmgGt3Sim(flatTrack), 3, 240, 60, 1.2, 'wet');
  check(
    'AMG GT3 wet 240→60 (1.2mm, wet tyres) ABS 3: shorter & shallower trough than before',
    gt3Wet3.distM < 173.0 && gt3Wet3.minFrontWheelRatio > 0.87 && gt3Wet3.maxFrontLockPct < 13.0,
    `${fmt(gt3Wet3.distM, 1)} m (was 173.7), trough ${fmt(gt3Wet3.minFrontWheelRatio, 3)} (was 0.846), maxLock ${fmt(gt3Wet3.maxFrontLockPct, 1)}% (was 15.3%), disc ${fmt(gt3Wet3.peakFrontDiscC, 0)}°C`
  );

  const gt3Wet11 = measureAbsStop(() => createAmgGt3Sim(flatTrack), 11, 240, 60, 1.2, 'wet');
  check(
    'AMG GT3 wet 240→60 (1.2mm, wet tyres) ABS 11: shorter & shallower trough than before',
    gt3Wet11.distM < 173.5 && gt3Wet11.minFrontWheelRatio > 0.86 && gt3Wet11.maxFrontLockPct < 13.5,
    `${fmt(gt3Wet11.distM, 1)} m (was 174.6), trough ${fmt(gt3Wet11.minFrontWheelRatio, 3)} (was 0.834), maxLock ${fmt(gt3Wet11.maxFrontLockPct, 1)}% (was 16.6%), disc ${fmt(gt3Wet11.peakFrontDiscC, 0)}°C`
  );

  const gt3AquaSlick = measureAbsStop(() => createAmgGt3Sim(flatTrack), 3, 240, 60, 1.0, 'soft');
  check(
    'AMG GT3 wet 240→60 (1.0mm, slicks) ABS 3: eliminates aquaplaning full lock-up',
    gt3AquaSlick.distM < 688 && gt3AquaSlick.minFrontWheelRatio > 0.85 && gt3AquaSlick.deepLockPct === 0,
    `${fmt(gt3AquaSlick.distM, 1)} m (was 692.2), trough ${fmt(gt3AquaSlick.minFrontWheelRatio, 3)} (was 0.000), deepLock ${fmt(gt3AquaSlick.deepLockPct, 1)}% (was 97.4%)`
  );

  // F1 2026 has no factory ABS (pro.absLevel === 0): dry non-factory driver-aid ABS intentionally trades ~8–14 %
  // dry stopping distance vs unassisted threshold braking (~71 m), while wet ABS remains sharp and lock-free.
  const f1Dry = measureAbsStop(() => new F12026CarSim(flatTrack), 5, 240, 60, 0, 'soft');
  const f1Wet = measureAbsStop(() => new F12026CarSim(flatTrack), 5, 240, 60, 1.2, 'wet');
  check(
    'F1 2026 dry & wet 240→60 ABS 5: dry reflects non-factory aid trade-off, wet stops shorter with shallow trough',
    f1Dry.distM > 74 && f1Dry.distM < 84 && f1Wet.distM < 96.5 && f1Wet.minFrontWheelRatio > 0.835 && f1Wet.maxFrontLockPct < 16.5,
    `dry ${fmt(f1Dry.distM, 1)} m (non-factory aid, was superhuman 69.4) disc ${fmt(f1Dry.peakFrontDiscC, 0)}°C; wet ${fmt(f1Wet.distM, 1)} m (was 96.7), trough ${fmt(f1Wet.minFrontWheelRatio, 3)} (was 0.805), maxLock ${fmt(f1Wet.maxFrontLockPct, 1)}% (was 19.5%)`
  );

  // Skyline R32 & R33 regression guard: R32 ~1.25 g, R33 ~1.50 g, ABS on beats ABS off in wet
  const r32Dry = measureAbsStop(() => createNissanR32Sim(flatTrack), 0, 200, 10, 0, 'soft');
  const r32WetOff = measureAbsStop(() => createNissanR32Sim(flatTrack), 0, 200, 10, 1.2, 'wet');
  const r32WetOn = measureAbsStop(() => createNissanR32Sim(flatTrack), 6, 200, 10, 1.2, 'wet');
  const r33Dry = measureAbsStop(() => createNissanR33Sim(flatTrack), 0, 200, 10, 0, 'soft');
  const r33WetOff = measureAbsStop(() => createNissanR33Sim(flatTrack), 0, 200, 10, 1.2, 'wet');
  const r33WetOn = measureAbsStop(() => createNissanR33Sim(flatTrack), 4, 200, 10, 1.2, 'wet');
  check(
    'Skyline R32 & R33 keep calibrated dry braking g (~1.25 / ~1.50 g) and ABS wins in wet',
    r32Dry.meanG > 1.2 &&
      r32Dry.meanG < 1.32 &&
      r33Dry.meanG > 1.44 &&
      r33Dry.meanG < 1.56 &&
      r32WetOn.distM < r32WetOff.distM - 20 &&
      r33WetOn.distM < r33WetOff.distM - 10,
    `R32 dry ${fmt(r32Dry.meanG)}g, wet ${fmt(r32WetOn.distM, 1)}m vs ${fmt(r32WetOff.distM, 1)}m; R33 dry ${fmt(r33Dry.meanG)}g, wet ${fmt(r33WetOn.distM, 1)}m vs ${fmt(r33WetOff.distM, 1)}m`
  );
}

// ---------------------------------------------------------------------------
// 6. GT3 threshold braking g within ±2 % of MoTeC calibration
// ---------------------------------------------------------------------------
console.log('\n== 6. AMG GT3 telemetry braking g stability');
{
  const m = measureGt3();
  const tyreBins = m.brakingG.filter(([kmh]) => kmh < 200);
  const maxErrPct = Math.max(...tyreBins.map(([, ours, ref]) => Math.abs((ours / ref - 1) * 100)));
  const meanOurs = m.brakingG.reduce((s, [, ours]) => s + ours, 0) / m.brakingG.length;
  // Pre-change mean across the 6 speed bins on 230fae393 was 1.950 g
  const meanDeltaPct = ((meanOurs / 1.95 - 1) * 100);
  check(
    'AMG GT3 tyre-limited braking g stays within ±2 % of MoTeC ref and baseline mean',
    maxErrPct <= 2.0 && Math.abs(meanDeltaPct) <= 2.0 && m.brakingG.length === GT3_REF.brakingG.length,
    `max tyre-bin err ${fmt(maxErrPct, 2)} %, mean ${fmt(meanOurs, 3)} g (${meanDeltaPct >= 0 ? '+' : ''}${fmt(meanDeltaPct, 2)} % vs 1.950 g)`
  );

  // AMG GT3 ABS on paved run-off (0.92 grip): must stop within 12 % of road distance without wheel lock-up
  const gt3SurfaceAbs = (surface: 'road' | 'runoff', kmh: number) => {
    const sim = createAmgGt3Sim(flatTrack);
    sim.assistPreset = 'semi_pro';
    const veh = (sim as unknown as { vehicle: VehiclePhysics }).vehicle;
    (veh as unknown as { ground: FlatGroundQuery }).ground = new FlatGroundQuery(0, surface);
    sim.teleportToDistance(1000, kmh / 3.6);
    for (const w of veh.wheels) w.brakeDisc.surfaceTempC = w.brakeDisc.coreTempC = 400;
    for (let t = 0; t < 0.3; t += DT) sim.step(DT, { throttle: 0, brake: 0 });
    const s0 = sim.sMeters;
    let maxLock = 0;
    for (let t = 0; t < 20 && sim.vxMs > 1; t += DT) {
      sim.step(DT, { brake: 1 });
      maxLock = Math.max(maxLock, -Math.min(...sim.telemetry.wheelSlipRatios));
    }
    return { distM: sim.sMeters - s0, maxLock };
  };
  const r100 = gt3SurfaceAbs('road', 100);
  const o100 = gt3SurfaceAbs('runoff', 100);
  const r200 = gt3SurfaceAbs('road', 200);
  const o200 = gt3SurfaceAbs('runoff', 200);
  check(
    'AMG GT3 ABS on paved run-off stops within 12 % of road (100 & 200 km/h, no deep lock)',
    o100.distM < r100.distM * 1.12 &&
      o200.distM < r200.distM * 1.12 &&
      o100.maxLock < 0.3 &&
      o200.maxLock < 0.3,
    `100: ${fmt(o100.distM, 1)} vs ${fmt(r100.distM, 1)} m (×${fmt(o100.distM / r100.distM, 3)}, lock ${fmt(o100.maxLock)}); 200: ${fmt(o200.distM, 1)} vs ${fmt(r200.distM, 1)} m (×${fmt(o200.distM / r200.distM, 3)}, lock ${fmt(o200.maxLock)})`
  );
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll brake hydraulics & dynamic ABS/TC checks passed.');
if (failures.length) process.exitCode = 1;
