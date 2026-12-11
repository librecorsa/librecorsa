/**
 * Physics V3 tyre forces & contact-patch load verification:
 * - Anisotropic combined slip (`longStiffnessMult > 1`): peak normalisation, friction envelope, adhesion-to-sliding
 *   direction blend, C¹ continuity at u = 1
 * - Normalised C¹-smooth post-peak falloff and post-peak sliding-speed grip decay across slick, street & vintage tyres
 * - Lateral-force contact-patch band load shift: camber vs lateral balance on AMG GT3 (~2 g corner & camber sweep)
 *   and proportional scaling on gentler-camber compounds (F1 2007)
 * - Physical lateral carcass compliance & overturning moment (Mx) applied to chassis roll torque
 * - FFB guard checks across AMG GT3, F1 2026 and LC26
 *
 *   npx tsx scripts/verify/verify-v3-tyre-forces.ts
 */
import * as THREE from 'three';
import {
  brushCurve,
  brushForces,
  brushPeakSlipTan,
  brushRelaxationLength,
  brushSlipStiffness,
  brushSpeedGrip,
  type BrushForces,
} from '../../src/lib/sim/f12026-car/brush-tyre';
import {
  computeContactBandLoadShares,
  computeLateralCarcassDeflectionM,
  computeLateralCarcassStiffness,
  computeOverturningMomentNm,
} from '../../src/lib/sim/f12026-car/contact-patch-load';
import { compoundData, F12026_CAR_CONFIG, type CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { LC26_CAR_CONFIG } from '../../src/lib/sim/f12026-car/Lc26Config';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { createTyreRuntime, tyrePeakMu, VehiclePhysics } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import { AMG_GT3_CONFIG } from '../../src/lib/sim/gt3/AmgGt3Config';
import { BMW_M6_GT3_CONFIG } from '../../src/lib/sim/gt3/BmwM6Gt3Config';
import { LC_LMDH_CONFIG } from '../../src/lib/sim/proto/LcLmdhConfig';
import { MTR_496R_CONFIG } from '../../src/lib/sim/proto/Mtr496rConfig';
import { BMW_M1_PROCAR_CONFIG } from '../../src/lib/sim/classic/BmwM1ProcarConfig';
import { VW_SCIROCCO_CONFIG } from '../../src/lib/sim/road/VwSciroccoConfig';
import { SUZUKI_LIANA_CONFIG } from '../../src/lib/sim/road/SuzukiLianaConfig';
import { F12007_CONFIG } from '../../src/lib/sim/f1-2007/F12007Config';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(68)} ${detail}`);
  if (!ok) failures.push(name);
};
const fmt = (v: number, d = 3) => v.toFixed(d);
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
const DEG = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const flat = new FlatGroundQuery(0);

console.log('== 1. Anisotropic combined slip (longStiffnessMult > 1)');
{
  const out: BrushForces = { fx: 0, fy: 0, slipNorm: 0 };
  // AMG GT3 front: longStiffnessMult = 1.15, exponent = 2 (exact friction circle)
  const gt3Rt = createTyreRuntime(compoundData(AMG_GT3_CONFIG as unknown as CarPhysicsConfig, AMG_GT3_CONFIG.compoundSlots.soft), false);
  const gt3 = gt3Rt.brush!;
  const peak = brushPeakSlipTan(gt3, 4000, 1, 1);
  const peakX = peak / gt3.longStiffnessMult;

  let maxMagErr = 0;
  let maxNormErr = 0;
  for (const deg of [0, 15, 30, 45, 60, 75, 90]) {
    const ux = -Math.cos(deg * DEG);
    const uy = Math.sin(deg * DEG);
    const sx = ux * peakX;
    const sy = uy * peak;
    const kappa = sx / (1 - sx);
    const tanA = sy * (1 + kappa);
    brushForces(gt3, kappa, tanA, peak, out);
    maxMagErr = Math.max(maxMagErr, Math.abs(Math.hypot(out.fx, out.fy) - 1));
    maxNormErr = Math.max(maxNormErr, Math.abs(out.slipNorm - 1));
  }
  check('AMG GT3 (p=2, longMult=1.15): unit ellipse gives |F|=1 and slipNorm=1', maxMagErr < 1e-9 && maxNormErr < 1e-9,
    `max |F|-1 = ${maxMagErr.toExponential(1)}, max |u|-1 = ${maxNormErr.toExponential(1)}`);

  // MTR 496R (longMult = 1.24): small-slip adhesion points along anisotropic stiffness direction, full slide along slip
  const protoRt = createTyreRuntime(compoundData(MTR_496R_CONFIG as unknown as CarPhysicsConfig, MTR_496R_CONFIG.compoundSlots.soft), false);
  const proto = protoRt.brush!;
  const pPeak = brushPeakSlipTan(proto, 4000, 1, 1);
  const sSmall = 0.05 * pPeak;
  const kSmall = sSmall / (1 - sSmall);
  brushForces(proto, kSmall, sSmall * (1 + kSmall), pPeak, out);
  const adhRatio = out.fx / out.fy;
  check('496R (longMult=1.24): small-slip force ratio tracks anisotropic stiffness', adhRatio > 1.18 && adhRatio < 1.25,
    `fx/fy = ${fmt(adhRatio)} (longMult ${fmt(proto.longStiffnessMult, 2)})`);

  const sSlide = 1.8 * pPeak;
  const kSlide = -sSlide / (1 + sSlide);
  brushForces(proto, kSlide, sSlide * (1 + kSlide), pPeak, out);
  check('496R: past peak, full-sliding force aligns with sliding velocity', near(Math.abs(out.fx / out.fy), 1, 1e-9),
    `|fx/fy| = ${fmt(Math.abs(out.fx / out.fy))}, slipNorm = ${fmt(out.slipNorm)}`);

  // C¹ continuity across u = 1 in combined slip
  const eps = 1e-5;
  const evalAt = (r: number) => {
    const ux = -r * Math.SQRT1_2;
    const uy = r * Math.SQRT1_2;
    const sx = ux * peakX;
    const sy = uy * peak;
    const k = sx / (1 - sx);
    const b: BrushForces = { fx: 0, fy: 0, slipNorm: 0 };
    brushForces(gt3, k, sy * (1 + k), peak, b);
    return b;
  };
  const bLo = evalAt(1 - eps);
  const bAt = evalAt(1);
  const bHi = evalAt(1 + eps);
  const dLeft = (bAt.fy - bLo.fy) / eps;
  const dRight = (bHi.fy - bAt.fy) / eps;
  check('Combined-slip transition at u=1 is C¹ continuous (no kink)', Math.abs(dRight - dLeft) < 1e-3,
    `slope left ${fmt(dLeft, 4)} vs right ${fmt(dRight, 4)}`);
}

console.log('\n== 2. Normalised post-peak falloff & sliding-speed grip decay');
{
  const slicks: [string, CarPhysicsConfig][] = [
    ['amg-gt3', AMG_GT3_CONFIG as unknown as CarPhysicsConfig],
    ['bmw-m6-gt3', BMW_M6_GT3_CONFIG as unknown as CarPhysicsConfig],
    ['f12026-car', F12026_CAR_CONFIG as unknown as CarPhysicsConfig],
    ['lc26', LC26_CAR_CONFIG as unknown as CarPhysicsConfig],
    ['lc-lmdh', LC_LMDH_CONFIG as unknown as CarPhysicsConfig],
    ['mtr-496r', MTR_496R_CONFIG as unknown as CarPhysicsConfig],
  ];
  const out: BrushForces = { fx: 0, fy: 0, slipNorm: 0 };
  for (const [id, cfg] of slicks) {
    const rt = createTyreRuntime(compoundData(cfg, cfg.compoundSlots.soft), false);
    const bt = rt.brush!;
    const peak = brushPeakSlipTan(bt, 4000, 1, 1);
    const at105 = brushCurve(bt, 1.05 * peak, peak);
    const evalMult = (m: number) => {
      const tanA = m * peak;
      brushForces(bt, 0, tanA, peak, out);
      return out.fy * brushSpeedGrip(bt, 45 * tanA, out.slipNorm);
    };
    const g2 = evalMult(2);
    const g3 = evalMult(3);
    check(`${id}: smooth crest, 2x peak 84–90 %, 3x peak 80–86 %`, at105 > 0.99 && g2 >= 0.84 && g2 <= 0.90 && g3 >= 0.80 && g3 <= 0.86,
      `1.05x=${(at105 * 100).toFixed(1)}%  2x=${(g2 * 100).toFixed(1)}%  3x=${(g3 * 100).toFixed(1)}%`);
  }

  // Street / vintage tyres remain milder on the curve itself (>= 90 % at 2x peak)
  for (const [id, cfg] of [
    ['vw-scirocco', VW_SCIROCCO_CONFIG as unknown as CarPhysicsConfig],
    ['bmw-m1-procar', BMW_M1_PROCAR_CONFIG as unknown as CarPhysicsConfig],
  ] as [string, CarPhysicsConfig][]) {
    const rt = createTyreRuntime(compoundData(cfg, cfg.compoundSlots.soft), false);
    const bt = rt.brush!;
    const peak = brushPeakSlipTan(bt, 3500, 1, 1);
    const c2 = brushCurve(bt, 2 * peak, peak);
    const g2 = c2 * brushSpeedGrip(bt, 30 * 2 * peak, 2);
    check(`${id}: milder street/vintage 2x falloff (curve >= 90 %, w/v >= 87 %)`, c2 >= 0.90 && g2 >= 0.87 && g2 <= 0.96,
      `curve=${(c2 * 100).toFixed(1)}%  w/v=${(g2 * 100).toFixed(1)}%`);
  }

  // Sliding-speed sensitivity: zero shift at u <= 1, realistic loss on high-speed lockup even for BMW M6 GT3
  const m6Rt = createTyreRuntime(compoundData(BMW_M6_GT3_CONFIG as unknown as CarPhysicsConfig, BMW_M6_GT3_CONFIG.compoundSlots.soft), false);
  const m6 = m6Rt.brush!;
  const atPeak = brushSpeedGrip(m6, 5.5, 1.0);
  const atLock200 = brushSpeedGrip(m6, 55, 10);
  check('BMW M6 GT3 (speedSens 1e-5): peak grip untouched, 200 km/h lockup loses >8 %', near(atPeak, 1 / (1 + m6.speedSensitivity * 5.5), 1e-12) && atLock200 < 0.92,
    `peak=${fmt(atPeak, 4)}, lockup=${fmt(atLock200, 4)}`);
}

console.log('\n== 3. Contact-patch lateral load shift & AMG GT3 camber sweep');
{
  // Straight ahead vs cornering band shares
  const sh: [number, number, number] = [0, 0, 0];
  computeContactBandLoadShares(sh, 3.2 * DEG, 26.3, 26.3, 0.62, 0, undefined, 0);
  const straightInner = sh[0];
  computeContactBandLoadShares(sh, 3.2 * DEG, 26.3, 26.3, 0.62, 0, undefined, 1.75);
  check('Band load shift: straight loads inner (>55 %), 1.75 Fy/Fz flattens patch', straightInner > 0.55 && sh[0] > 0.25 && sh[0] < 0.42 && sh[2] > 0.25 && sh[2] < 0.42,
    `straight inner=${fmt(straightInner)}, corner I/M/O=${sh.map((x) => fmt(x)).join('/')}`);

  // F1 2007 gentler stripCamberShift scales lateral shift proportionally
  const f07Shift = compoundData(F12007_CONFIG as unknown as CarPhysicsConfig, F12007_CONFIG.compoundSlots.soft).thermalData.stripCamberShift!;
  computeContactBandLoadShares(sh, 3.0 * DEG, 22, 22, 0.03, 0, f07Shift, 2.0);
  check('F1 2007 gentler stripCamberShift keeps balanced I/M/O under 2.0 Fy/Fz', sh[0] > 0.30 && sh[0] < 0.38 && sh[2] > 0.30 && sh[2] < 0.38,
    `I/M/O=${sh.map((x) => fmt(x)).join('/')}`);

  // AMG GT3 ~2 g steady corner camber sweep
  const runCorner = (staticCamber?: number) => {
    const cfg = staticCamber === undefined
      ? AMG_GT3_CONFIG
      : {
          ...AMG_GT3_CONFIG,
          suspensions: {
            ...AMG_GT3_CONFIG.suspensions,
            front: { ...AMG_GT3_CONFIG.suspensions.front, staticCamber },
          },
        };
    const car = new VehiclePhysics({ ground: flat, config: cfg as unknown as CarPhysicsConfig, airDensity: 1.2 });
    car.reset(0, 0, 0, 162 / 3.6);
    for (const w of car.wheels) {
      w.surfaceTempC = w.coreTempC = 77;
      for (let b = 0; b < 3; b++) w.bandTempsC[b] = w.bandCarcassTempsC[b] = w.bandCoreTempsC[b] = 77;
    }
    let pedal = 0.4;
    const DT = 1 / 120;
    let latGSum = 0;
    let latGCount = 0;
    for (let t = 0; t < 5; t += DT) {
      pedal = THREE.MathUtils.clamp(pedal + (car.telemetry.speedKmh < 162 ? 0.02 : -0.02), 0, 1);
      car.step(DT, { throttle: pedal, brake: 0, steer: -0.34 * Math.min(1, t / 1.5) });
      // Average over the settled final second so ISO 8608 road-texture & speed-loop ripple don't alias a single frame
      if (t >= 4) {
        latGSum += Math.abs(car.telemetry.latG);
        latGCount++;
      }
    }
    const fr = car.wheels[1];
    const ey = new THREE.Vector3(0, 1, 0).applyQuaternion(car.quaternion);
    const ex = new THREE.Vector3(1, 0, 0).applyQuaternion(car.quaternion);
    return {
      latG: latGCount > 0 ? latGSum / latGCount : Math.abs(car.telemetry.latG),
      rollDeg: Math.abs(Math.atan2(ex.y, ey.y) * RAD2DEG),
      bands: [...fr.bandLoadShares] as [number, number, number],
      temps: [...fr.bandTempsC] as [number, number, number],
      mx: fr.mx,
    };
  };
  const raceCam = runCorner();
  const zeroCam = runCorner(0);
  check('AMG GT3 -3.2° camber at ~2 g: balanced I/M/O load (each 0.28–0.38)', raceCam.bands.every((b) => b >= 0.28 && b <= 0.38),
    `I/M/O=${raceCam.bands.map((x) => fmt(x)).join('/')}, temps=${raceCam.temps.map((x) => x.toFixed(1)).join('/')}°C`);
  check('AMG GT3 0° camber at ~2 g: outer shoulder overloads (>0.50) & overheats', zeroCam.bands[2] > 0.5 && zeroCam.temps[2] > zeroCam.temps[0] + 15,
    `I/M/O=${zeroCam.bands.map((x) => fmt(x)).join('/')}, temps=${zeroCam.temps.map((x) => x.toFixed(1)).join('/')}°C`);
  check('AMG GT3 -3.2° race camber generates more lateral g than 0° camber', raceCam.latG > zeroCam.latG + 0.02,
    `${fmt(raceCam.latG)} g vs ${fmt(zeroCam.latG)} g`);
}

console.log('\n== 4. Lateral carcass compliance & chassis overturning moment (Mx)');
{
  const kLatOf = (cfg: CarPhysicsConfig, fz: number) => {
    const rt = createTyreRuntime(compoundData(cfg, cfg.compoundSlots.soft), false);
    const bt = rt.brush!;
    const peak = brushPeakSlipTan(bt, fz, 1, 1);
    const cfa = tyrePeakMu(rt, fz, 'y') * fz * brushSlipStiffness(bt, peak);
    const sig0 = brushRelaxationLength(bt, fz, 0);
    return computeLateralCarcassStiffness(cfa, sig0);
  };
  const kF1 = kLatOf(F12026_CAR_CONFIG as unknown as CarPhysicsConfig, 5000);
  const kGt3 = kLatOf(AMG_GT3_CONFIG as unknown as CarPhysicsConfig, 5000);
  const kStreet = kLatOf(SUZUKI_LIANA_CONFIG as unknown as CarPhysicsConfig, 3500);
  check('Lateral carcass stiffness: F1 stiffer than GT3, all in physical range', kF1 > kGt3 && kGt3 > 250_000 && kF1 < 1_500_000 && kStreet > 100_000,
    `F1=${(kF1 / 1000).toFixed(0)} / GT3=${(kGt3 / 1000).toFixed(0)} / Liana=${(kStreet / 1000).toFixed(0)} kN/m`);

  const deflGt3 = computeLateralCarcassDeflectionM(10_500, 0.305, kGt3 * 0.45, 0.45);
  check('GT3 lateral carcass deflection at ~10.5 kN is realistic (15–30 mm)', deflGt3 > 0.015 && deflGt3 < 0.030,
    `${(deflGt3 * 1000).toFixed(1)} mm`);

  // Straight-ahead symmetric Mx cancels across axle; cornering outside tyre produces positive outward Mx
  const mxLeft = computeOverturningMomentNm(4000, 0, 0.305, -1, [0.59, 0.34, 0.07], 180_000, 0.42);
  const mxRight = computeOverturningMomentNm(4000, 0, 0.305, 1, [0.59, 0.34, 0.07], 180_000, 0.42);
  const mxCorner = computeOverturningMomentNm(6500, 11_000, 0.305, 1, [0.35, 0.34, 0.31], 240_000, 0.48);
  check('Mx cancels on straight axle and adds outward roll torque (+Mx) in left turn', near(mxLeft + mxRight, 0, 1e-9) && mxCorner > 100 && mxCorner < 250,
    `straight sum=${fmt(mxLeft + mxRight, 2)} Nm, corner outside=${mxCorner.toFixed(1)} Nm`);
}

console.log('\n== 5. FFB guard sanity (AMG GT3, F1 2026, LC26)');
{
  const checkFfb = (name: string, cfg: CarPhysicsConfig, speedKmh: number, cornerSteer: number, slideSteer: number) => {
    const runMean = (steerMax: number) => {
      const c = new VehiclePhysics({ ground: flat, config: cfg, airDensity: 1.2 });
      c.reset(0, 0, 0, speedKmh / 3.6);
      let pedal = 0.4;
      const samples: number[] = [];
      for (let t = 0; t < 3.5; t += 1 / 120) {
        pedal = THREE.MathUtils.clamp(pedal + (c.telemetry.speedKmh < speedKmh ? 0.02 : -0.02), 0, 1);
        c.step(1 / 120, { throttle: pedal, brake: 0, steer: -steerMax * Math.min(1, t / 0.9) });
        const s = c.takeFfbSubframeSamples();
        if (t >= 1.5) samples.push(...s);
      }
      const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
      const peak = Math.max(...samples.map(Math.abs));
      return { mean, peak };
    };
    const corner = runMean(cornerSteer);
    const slide = runMean(slideSteer);
    // Fixing the double-rotated steered kingpin offset preserves real mechanical trail (~35 mm on F1 2026) when
    // pneumatic trail collapses to 0 in steady front-limited understeer (~23% unloading vs >25% under the old bug).
    check(`${name}: strong corner FFB without hard clip, progressive slide unloading`,
      corner.mean > 0.50 && corner.peak <= 1.0 && slide.mean < corner.mean * 0.80,
      `corner mean=${fmt(corner.mean)} (peak ${fmt(corner.peak)}), slide mean=${fmt(slide.mean)}`);
  };
  checkFfb('AMG GT3', AMG_GT3_CONFIG as unknown as CarPhysicsConfig, 150, 0.22, 0.55);
  checkFfb('F1 2026', F12026_CAR_CONFIG as unknown as CarPhysicsConfig, 170, 0.16, 0.42);
  checkFfb('LC26', LC26_CAR_CONFIG as unknown as CarPhysicsConfig, 170, 0.16, 0.42);
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll V3 tyre force & contact-patch checks passed.');
if (failures.length) process.exitCode = 1;
