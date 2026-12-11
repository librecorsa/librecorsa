/**
 * Assist pace & trade-off verification (`F12026CarSim.ts`, `brake-hydraulics.ts`, `tc-levels.ts`, `abs-levels.ts`):
 *
 * Ensures non-factory driver-aid TC and ABS provide safe, stable assistance without ever out-pacing skilled
 * unassisted driving, and verifies realistic ABS modulation trade-off on factory-ABS GT3s as well as monotonicity
 * across levels 1–12 (no high-dial exploit).
 *
 *   npx tsx scripts/verify/verify-assist-pace.ts
 */
import { createFlatTestTrack } from "../lib/flat-track";
import type { F12026CarSim } from "../../src/lib/sim/f12026-car/F12026CarSim";
import { createLc26Sim } from "../../src/lib/sim/f12026-car/Lc26Sim";
import { createAmgGt3Sim } from "../../src/lib/sim/gt3/AmgGt3Sim";
import { createZondaC12rSim } from "../../src/lib/sim/proto/ZondaC12rSim";
import { createF12007Sim } from "../../src/lib/sim/f1-2007/F12007Sim";
import { steerForGrip } from "../cars/tc-levels-report";

const DT = 1 / 120;
const flat = createFlatTestTrack(40_000, 3000);

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(70)} ${detail}`);
  if (!ok) failures.push(name);
};
const fmt = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : "NaN");

function warmTyres(sim: F12026CarSim, tempC = 82) {
  for (const w of sim.vehicle.wheels) {
    w.surfaceTempC = w.coreTempC = tempC;
    for (let b = 0; b < 3; b++) w.bandTempsC[b] = w.bandCarcassTempsC[b] = w.bandCoreTempsC[b] = tempC;
    w.circumferentialTempsC.fill(tempC);
  }
}

interface BrakeBenchResult {
  distM: number;
  timeS: number;
  meanG: number;
  maxFrontLock: number;
  meanFrontSlipShare: number;
  locked: boolean;
}

/**
 * Straight-line flat-pad braking benchmark from `fromKmh` to `toKmh`.
 * - `absLevel > 0`: 100% brake pedal stomp into ABS
 * - `absLevel === 0`: skilled single-pedal threshold braker targeting ~96% of front/limiting wheel peak slip
 */
function benchmarkBrake(
  makeSim: () => F12026CarSim,
  absLevel: number,
  fromKmh: number,
  toKmh: number
): BrakeBenchResult {
  const sim = makeSim();
  sim.assistPreset = absLevel > 0 ? "semi_pro" : "pro";
  sim.setLiveTuner({ tcLevel: 0, absLevel });
  sim.teleportToDistance(1500, fromKmh / 3.6);
  warmTyres(sim);
  // Brief 0.25s cruise to settle suspension/aero at speed
  let cruiseThrottle = 0.4;
  for (let t = 0; t < 0.25; t += DT) {
    const err = fromKmh / 3.6 - sim.vxMs;
    cruiseThrottle = Math.max(0, Math.min(1, cruiseThrottle + err * 0.5 * DT));
    sim.step(DT, { throttle: cruiseThrottle, brake: 0, analogSteer: 0, steerRim: true });
  }
  const s0 = sim.telemetry.trackDistanceM;
  const v0Ms = sim.vxMs;
  let pedal = 1.0;
  let prevMaxNorm = 0;
  let maxFrontLock = 0;
  let slipShareSum = 0;
  let slipSamples = 0;
  let locked = false;
  let timeS = 0;

  for (let t = 0; t < 15 && sim.telemetry.speedKmh > toKmh; t += DT) {
    let brakeCmd = 1;
    if (absLevel === 0) {
      const W = sim.vehicle.wheels;
      // Human single-pedal threshold modulation watching the closest-to-lock axle
      let worstNorm = 0;
      for (let i = 0; i < 4; i++) {
        const norm = Math.max(0, -W[i].slipRatio) / Math.max(0.02, W[i].peakBrakeSlipRatio);
        if (norm > worstNorm) worstNorm = norm;
      }
      const dWorst = (worstNorm - prevMaxNorm) / DT;
      prevMaxNorm = worstNorm;
      const pred = worstNorm + dWorst * 0.015;
      const err = 0.98 - pred;
      pedal = Math.max(0.05, Math.min(1, pedal + (err < 0 ? 3.5 : 2.5) * err * DT));
      brakeCmd = Math.max(0.05, Math.min(1, pedal + err * 0.35));
    }
    sim.step(DT, { throttle: 0, brake: brakeCmd, analogSteer: 0, steerRim: true });
    timeS += DT;
    const W = sim.vehicle.wheels;
    const fLock = Math.max(-W[0].slipRatio, -W[1].slipRatio);
    maxFrontLock = Math.max(maxFrontLock, fLock);
    if (W.some((w) => w.slipRatio < -0.5)) locked = true;
    const fShare =
      0.5 *
      (Math.max(0, -W[0].slipRatio) / Math.max(0.02, W[0].peakBrakeSlipRatio) +
        Math.max(0, -W[1].slipRatio) / Math.max(0.02, W[1].peakBrakeSlipRatio));
    slipShareSum += fShare;
    slipSamples++;
  }
  const distM = sim.telemetry.trackDistanceM - s0;
  const v1Ms = sim.vxMs;
  const meanG = (v0Ms * v0Ms - v1Ms * v1Ms) / (2 * Math.max(1, distM) * 9.81);
  return {
    distM,
    timeS,
    meanG,
    maxFrontLock,
    meanFrontSlipShare: slipShareSum / Math.max(1, slipSamples),
    locked,
  };
}

interface AccelBenchResult {
  timeS: number;
  endKmh: number;
  distM: number;
  maxBetaDeg: number;
  meanSlip: number;
  spun: boolean;
}

/**
 * Standing-start 0 → targetKmh acceleration benchmark.
 * - `tcLevel > 0`: 100% throttle stomp into TC (tc2Level from preset/default)
 * - `tcLevel === 0`: skilled single-pedal throttle modulation staying near peak drive slip
 */
function benchmarkStandingAccel(
  makeSim: () => F12026CarSim,
  tcLevel: number,
  tc2Level: number,
  targetKmh: number
): AccelBenchResult {
  const sim = makeSim();
  sim.assistPreset = tcLevel > 0 ? "semi_pro" : "pro";
  sim.setLiveTuner({ tcLevel, tc2Level, absLevel: 0 });
  sim.teleportToDistance(1500, 0);
  warmTyres(sim);
  const s0 = sim.telemetry.trackDistanceM;
  const [dl, dr] = sim.vehicle.drivenWheels;
  let pedal = 1.0;
  let prevNorm = 0;
  let timeS = NaN;
  let maxBeta = 0;
  let slipSum = 0;
  let samples = 0;

  for (let t = 0; t < 15; t += DT) {
    let thrCmd = 1;
    if (tcLevel === 0) {
      const W = sim.vehicle.wheels;
      const v = sim.vehicle.speedMs;
      const norm =
        v < 11.1
          ? Math.max(
              Math.max(0, W[dl].omega * W[dl].rollingRadius - W[dl].vx),
              Math.max(0, W[dr].omega * W[dr].rollingRadius - W[dr].vx)
            ) /
            (11.1 * Math.max(0.04, 0.5 * (W[dl].peakDriveSlipRatio + W[dr].peakDriveSlipRatio)))
          : Math.max(
              Math.max(0, W[dl].slipRatio) / Math.max(0.04, W[dl].peakDriveSlipRatio),
              Math.max(0, W[dr].slipRatio) / Math.max(0.04, W[dr].peakDriveSlipRatio)
            );
      const lead = norm + (norm - prevNorm) * 2.0;
      prevNorm = norm;
      const target = 0.99;
      pedal = Math.max(0.2, Math.min(1, pedal + (target - lead) * 0.35));
      thrCmd = pedal;
    }
    sim.step(DT, { throttle: thrCmd, brake: 0, analogSteer: 0, steerRim: true });
    const W = sim.vehicle.wheels;
    slipSum += Math.max(Math.max(0, W[dl].slipRatio), Math.max(0, W[dr].slipRatio));
    samples++;
    const beta = Math.abs(Math.atan2(sim.vyMs, Math.max(1, Math.abs(sim.vxMs))));
    maxBeta = Math.max(maxBeta, beta);
    if (sim.telemetry.speedKmh >= targetKmh) {
      timeS = t + DT;
      break;
    }
  }
  return {
    timeS,
    endKmh: sim.telemetry.speedKmh,
    distM: sim.telemetry.trackDistanceM - s0,
    maxBetaDeg: (maxBeta * 180) / Math.PI,
    meanSlip: slipSum / Math.max(1, samples),
    spun: (maxBeta * 180) / Math.PI > 20,
  };
}

/**
 * Corner-exit acceleration benchmark from steady `cornerKmh` holding `steer` for 2.5 s.
 * - `tcLevel > 0`: 100% throttle stomp into TC while unwinding steer slightly
 * - `tcLevel === 0`: skilled single-pedal throttle modulation keeping driven wheels on combined-slip crest
 */
function benchmarkCornerExit(
  makeSim: () => F12026CarSim,
  tcLevel: number,
  tc2Level: number,
  cornerKmh: number,
  steer: number,
  durationS = 2.5,
  unwindShare = 0.7
): AccelBenchResult {
  const sim = makeSim();
  sim.assistPreset = tcLevel > 0 ? "semi_pro" : "pro";
  sim.setLiveTuner({ tcLevel, tc2Level, absLevel: 0 });
  const vMs = cornerKmh / 3.6;
  sim.teleportToDistance(1500, vMs);
  warmTyres(sim);
  // Establish steady cornering for 2 s
  let holdI = 0.3;
  for (let t = 0; t < 2.0; t += DT) {
    const e = vMs - sim.vxMs;
    holdI = Math.max(0, Math.min(1, holdI + 0.4 * e * DT));
    const thr = Math.max(0, Math.min(1, holdI + 0.6 * e));
    sim.step(DT, { throttle: thr, brake: 0, analogSteer: steer * Math.min(1, t / 0.8), steerRim: true });
  }
  const s0 = sim.telemetry.trackDistanceM;
  const [dl, dr] = sim.vehicle.drivenWheels;
  let pedal = 0.85;
  let prevCombined = 0;
  let maxBeta = 0;
  let slipSum = 0;
  let samples = 0;

  for (let t = 0; t < durationS; t += DT) {
    // Gradually unwind steering on exit
    const curSteer = steer * (1 - unwindShare * Math.min(1, t / 1.8));
    let thrCmd = 1;
    if (tcLevel === 0) {
      const W = sim.vehicle.wheels;
      // Modulate throttle to hold rear combined slip near ~0.99 (staying clean, no spin)
      const comb = Math.max(W[dl].combinedSlip, W[dr].combinedSlip);
      const lead = comb + (comb - prevCombined) * 2.0;
      prevCombined = comb;
      pedal = Math.max(0.25, Math.min(1, pedal + (0.99 - lead) * 0.45));
      thrCmd = pedal;
    }
    sim.step(DT, { throttle: thrCmd, brake: 0, analogSteer: curSteer, steerRim: true });
    const W = sim.vehicle.wheels;
    slipSum += Math.max(Math.max(0, W[dl].slipRatio), Math.max(0, W[dr].slipRatio));
    samples++;
    const beta = Math.abs(Math.atan2(sim.vyMs, Math.max(1, Math.abs(sim.vxMs))));
    maxBeta = Math.max(maxBeta, beta);
  }
  return {
    timeS: durationS,
    endKmh: sim.telemetry.speedKmh,
    distM: sim.telemetry.trackDistanceM - s0,
    maxBetaDeg: (maxBeta * 180) / Math.PI,
    meanSlip: slipSum / Math.max(1, samples),
    spun: (maxBeta * 180) / Math.PI > 18,
  };
}

// ============================================================================
// 1. LC26 Braking (non-factory ABS): 280 -> 60 km/h
// ============================================================================
console.log("== 1. LC26 Braking 280->60 km/h (non-factory ABS)");
const lc26Brk0 = benchmarkBrake(() => createLc26Sim(flat), 0, 280, 60);
const lc26BrkLevels = [1, 2, 3, 6, 9, 12] as const;
const lc26Brk = Object.fromEntries(lc26BrkLevels.map((lv) => [lv, benchmarkBrake(() => createLc26Sim(flat), lv, 280, 60)]));
console.log(`   ABS  0 (thresh): ${fmt(lc26Brk0.distM, 2)} m | ${fmt(lc26Brk0.meanG, 3)} g | slipShare=${fmt(lc26Brk0.meanFrontSlipShare, 3)} | locked=${lc26Brk0.locked}`);
for (const lv of lc26BrkLevels) {
  const r = lc26Brk[lv];
  const pct = ((r.distM / lc26Brk0.distM - 1) * 100);
  console.log(`   ABS ${String(lv).padStart(2)} (stomp) : ${fmt(r.distM, 2)} m (${pct >= 0 ? "+" : ""}${fmt(pct, 2)}%) | ${fmt(r.meanG, 3)} g | slipShare=${fmt(r.meanFrontSlipShare, 3)} | maxLock=${fmt(r.maxFrontLock * 100, 1)}% | locked=${r.locked}`);
}

check(
  "LC26: threshold ABS=0 stops strictly shorter than non-factory ABS 3 (by >=4%)",
  !lc26Brk0.locked && lc26Brk[3].distM >= lc26Brk0.distM * 1.04,
  `ABS 0=${fmt(lc26Brk0.distM, 1)}m vs ABS 3=${fmt(lc26Brk[3].distM, 1)}m (+${fmt((lc26Brk[3].distM / lc26Brk0.distM - 1) * 100, 1)}%)`
);
check(
  "LC26: non-factory ABS stopping distance is monotonic ABS 3 < ABS 6 < ABS 12",
  lc26Brk[3].distM < lc26Brk[6].distM && lc26Brk[6].distM < lc26Brk[12].distM,
  `ABS 3=${fmt(lc26Brk[3].distM, 1)}m < ABS 6=${fmt(lc26Brk[6].distM, 1)}m < ABS 12=${fmt(lc26Brk[12].distM, 1)}m`
);
check(
  "LC26: non-factory ABS 1–12 never beats threshold braking and stays lock-free (ABS>=3)",
  lc26BrkLevels.every((lv) => lc26Brk[lv].distM > lc26Brk0.distM) && !lc26Brk[3].locked && !lc26Brk[6].locked && !lc26Brk[12].locked,
  `min ABS dist=${fmt(Math.min(...lc26BrkLevels.map((lv) => lc26Brk[lv].distM)), 1)}m vs thresh=${fmt(lc26Brk0.distM, 1)}m`
);

// ============================================================================
// 2. LC26 Acceleration & Corner Exit (non-factory TC)
// ============================================================================
console.log("\n== 2. LC26 Standing 0->200 km/h & Corner Exit 75 km/h (non-factory TC)");
const lc26Acc0 = benchmarkStandingAccel(() => createLc26Sim(flat), 0, 6, 200);
const lc26TcLevels = [1, 2, 3, 5, 8, 12] as const;
const lc26Acc = Object.fromEntries(
  lc26TcLevels.map((lv) => [lv, benchmarkStandingAccel(() => createLc26Sim(flat), lv, lv >= 5 ? 9 : 6, 200)])
);
console.log(`   Standing 0->200:`);
console.log(`   TC  0 (clean) : ${fmt(lc26Acc0.timeS, 3)} s | slip=${fmt(lc26Acc0.meanSlip * 100, 1)}% | beta=${fmt(lc26Acc0.maxBetaDeg, 1)}°`);
for (const lv of lc26TcLevels) {
  const r = lc26Acc[lv];
  const pct = (r.timeS / lc26Acc0.timeS - 1) * 100;
  console.log(`   TC ${String(lv).padStart(2)} (stomp) : ${fmt(r.timeS, 3)} s (${pct >= 0 ? "+" : ""}${fmt(pct, 2)}%) | slip=${fmt(r.meanSlip * 100, 1)}% | beta=${fmt(r.maxBetaDeg, 1)}°`);
}

const lc26Steer = steerForGrip("lc26", false, 75 / 3.6);
const lc26Exit0 = benchmarkCornerExit(() => createLc26Sim(flat), 0, 6, 75, lc26Steer);
const lc26Exit = Object.fromEntries(
  lc26TcLevels.map((lv) => [lv, benchmarkCornerExit(() => createLc26Sim(flat), lv, lv >= 5 ? 9 : 6, 75, lc26Steer)])
);
console.log(`   Corner exit 75 km/h (2.5 s, steer=${fmt(lc26Steer, 3)}):`);
console.log(`   TC  0 (clean) : end=${fmt(lc26Exit0.endKmh, 1)} km/h | dist=${fmt(lc26Exit0.distM, 1)} m | beta=${fmt(lc26Exit0.maxBetaDeg, 1)}° | spun=${lc26Exit0.spun}`);
for (const lv of lc26TcLevels) {
  const r = lc26Exit[lv];
  const dKmh = r.endKmh - lc26Exit0.endKmh;
  console.log(`   TC ${String(lv).padStart(2)} (stomp) : end=${fmt(r.endKmh, 1)} km/h (${dKmh >= 0 ? "+" : ""}${fmt(dKmh, 1)}) | dist=${fmt(r.distM, 1)} m | beta=${fmt(r.maxBetaDeg, 1)}° | spun=${r.spun}`);
}

check(
  "LC26: clean TC=0 accelerates strictly faster 0->200 than non-factory TC 3",
  lc26Acc[3].timeS > lc26Acc0.timeS + 0.02 && !lc26Acc0.spun,
  `TC 0=${fmt(lc26Acc0.timeS, 3)}s vs TC 3=${fmt(lc26Acc[3].timeS, 3)}s (+${fmt((lc26Acc[3].timeS / lc26Acc0.timeS - 1) * 100, 1)}%)`
);
check(
  "LC26: standing 0->200 monotonic TC 3 < TC 5 < TC 12",
  lc26Acc[3].timeS < lc26Acc[5].timeS && lc26Acc[5].timeS < lc26Acc[12].timeS,
  `TC 3=${fmt(lc26Acc[3].timeS, 3)}s < TC 5=${fmt(lc26Acc[5].timeS, 3)}s < TC 12=${fmt(lc26Acc[12].timeS, 3)}s`
);
check(
  "LC26: corner exit clean TC=0 beats TC 3 > TC 5 > TC 12, and TC>=3 never spins",
  !lc26Exit0.spun &&
    lc26Exit0.endKmh > lc26Exit[3].endKmh + 2 &&
    lc26Exit[3].endKmh > lc26Exit[5].endKmh &&
    lc26Exit[5].endKmh > lc26Exit[12].endKmh &&
    !lc26Exit[3].spun &&
    !lc26Exit[5].spun &&
    !lc26Exit[12].spun,
  `TC 0=${fmt(lc26Exit0.endKmh, 1)} > TC 3=${fmt(lc26Exit[3].endKmh, 1)} > TC 5=${fmt(lc26Exit[5].endKmh, 1)} > TC 12=${fmt(lc26Exit[12].endKmh, 1)} km/h`
);

// ============================================================================
// 3. AMG GT3 Braking (factory ABS): 240 -> 60 km/h
// ============================================================================
console.log("\n== 3. AMG GT3 Braking 240->60 km/h (factory ABS)");
const gt3Brk0 = benchmarkBrake(() => createAmgGt3Sim(flat), 0, 240, 60);
const gt3BrkLevels = [1, 2, 3, 6, 9, 12] as const;
const gt3Brk = Object.fromEntries(gt3BrkLevels.map((lv) => [lv, benchmarkBrake(() => createAmgGt3Sim(flat), lv, 240, 60)]));
console.log(`   ABS  0 (thresh): ${fmt(gt3Brk0.distM, 2)} m | ${fmt(gt3Brk0.meanG, 3)} g | slipShare=${fmt(gt3Brk0.meanFrontSlipShare, 3)} | locked=${gt3Brk0.locked}`);
for (const lv of gt3BrkLevels) {
  const r = gt3Brk[lv];
  const pct = (r.distM / gt3Brk0.distM - 1) * 100;
  console.log(`   ABS ${String(lv).padStart(2)} (stomp) : ${fmt(r.distM, 2)} m (${pct >= 0 ? "+" : ""}${fmt(pct, 2)}%) | ${fmt(r.meanG, 3)} g | slipShare=${fmt(r.meanFrontSlipShare, 3)} | maxLock=${fmt(r.maxFrontLock * 100, 1)}% | locked=${r.locked}`);
}

check(
  "AMG GT3: threshold braking is slightly shorter than 100%-stomp factory ABS 3 (by 1.5–6%)",
  !gt3Brk0.locked && gt3Brk[3].distM >= gt3Brk0.distM * 1.015 && gt3Brk[3].distM <= gt3Brk0.distM * 1.06,
  `ABS 0=${fmt(gt3Brk0.distM, 1)}m vs ABS 3=${fmt(gt3Brk[3].distM, 1)}m (+${fmt((gt3Brk[3].distM / gt3Brk0.distM - 1) * 100, 2)}%)`
);
check(
  "AMG GT3: factory ABS stopping distance is monotonic ABS 3 < ABS 6 < ABS 12 and lock-free",
  gt3Brk[3].distM < gt3Brk[6].distM && gt3Brk[6].distM < gt3Brk[12].distM && !gt3Brk[3].locked && !gt3Brk[6].locked,
  `ABS 3=${fmt(gt3Brk[3].distM, 1)}m < ABS 6=${fmt(gt3Brk[6].distM, 1)}m < ABS 12=${fmt(gt3Brk[12].distM, 1)}m`
);

// ============================================================================
// 4. Spot-checks: Zonda C12R (no factory TC/ABS) & F1-2007 (factory TC, no factory ABS)
// ============================================================================
console.log("\n== 4. Spot-checks: Zonda C12R & F1-2007");
const zondaBrk0 = benchmarkBrake(() => createZondaC12rSim(flat), 0, 240, 60);
const zondaBrk3 = benchmarkBrake(() => createZondaC12rSim(flat), 3, 240, 60);
const zondaBrk6 = benchmarkBrake(() => createZondaC12rSim(flat), 6, 240, 60);
check(
  "Zonda C12R: threshold ABS=0 < non-factory ABS 3 < ABS 6",
  !zondaBrk0.locked && zondaBrk3.distM >= zondaBrk0.distM * 1.04 && zondaBrk3.distM < zondaBrk6.distM && !zondaBrk3.locked,
  `ABS 0=${fmt(zondaBrk0.distM, 1)}m, ABS 3=${fmt(zondaBrk3.distM, 1)}m (+${fmt((zondaBrk3.distM / zondaBrk0.distM - 1) * 100, 1)}%), ABS 6=${fmt(zondaBrk6.distM, 1)}m`
);

const zondaSteer = steerForGrip("zonda-c12r", false, 45 / 3.6);
const zondaExit0 = benchmarkCornerExit(() => createZondaC12rSim(flat), 0, 6, 45, zondaSteer, 2.5, 0);
const zondaExit3 = benchmarkCornerExit(() => createZondaC12rSim(flat), 3, 6, 45, zondaSteer, 2.5, 0);
const zondaExit5 = benchmarkCornerExit(() => createZondaC12rSim(flat), 5, 9, 45, zondaSteer, 2.5, 0);
check(
  "Zonda C12R: corner exit clean TC=0 > non-factory TC 3 > TC 5, no spin",
  !zondaExit0.spun && zondaExit0.endKmh > zondaExit3.endKmh + 1.5 && zondaExit3.endKmh > zondaExit5.endKmh && !zondaExit3.spun && !zondaExit5.spun,
  `TC 0=${fmt(zondaExit0.endKmh, 1)} > TC 3=${fmt(zondaExit3.endKmh, 1)} > TC 5=${fmt(zondaExit5.endKmh, 1)} km/h`
);

const f107Brk0 = benchmarkBrake(() => createF12007Sim(flat), 0, 280, 60);
const f107Brk3 = benchmarkBrake(() => createF12007Sim(flat), 3, 280, 60);
const f107Brk6 = benchmarkBrake(() => createF12007Sim(flat), 6, 280, 60);
check(
  "F1-2007: threshold ABS=0 < non-factory ABS 3 < ABS 6",
  !f107Brk0.locked && f107Brk3.distM >= f107Brk0.distM * 1.04 && f107Brk3.distM < f107Brk6.distM && !f107Brk3.locked,
  `ABS 0=${fmt(f107Brk0.distM, 1)}m, ABS 3=${fmt(f107Brk3.distM, 1)}m (+${fmt((f107Brk3.distM / f107Brk0.distM - 1) * 100, 1)}%), ABS 6=${fmt(f107Brk6.distM, 1)}m`
);

// ============================================================================
// 5. Autopilot / AI isolation check
// ============================================================================
console.log("\n== 5. Autopilot / AI electronics isolation");
{
  const lc26Ai = createLc26Sim(flat);
  const gt3Ai = createAmgGt3Sim(flat);
  const lc26Ap = (lc26Ai as unknown as { autopilotDials: () => { tcLevels?: readonly number[]; absLevels?: readonly number[] } }).autopilotDials();
  const gt3Ap = (gt3Ai as unknown as { autopilotDials: () => { tcLevels?: readonly number[]; absLevels?: readonly number[] } }).autopilotDials();
  check(
    "Autopilot passes explicit tcLevels & absLevels (isolated from player assist tuning)",
    lc26Ap.tcLevels !== undefined && lc26Ap.absLevels !== undefined && gt3Ap.tcLevels !== undefined && gt3Ap.absLevels !== undefined,
    `LC26 tc=${lc26Ap.tcLevels?.length} abs=${lc26Ap.absLevels?.length}, GT3 tc=${gt3Ap.tcLevels?.length} abs=${gt3Ap.absLevels?.length}`
  );
}

console.log(failures.length ? `\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}` : "\nAll assist pace checks passed.");
if (failures.length) process.exitCode = 1;
