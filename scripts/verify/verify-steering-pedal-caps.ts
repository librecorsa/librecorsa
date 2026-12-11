/**
 * Verifies SteeringAssist and KeyboardPedalAssist peak-grip caps:
 * 1. SteeringAssist targetSlip is strictly capped at MAX_ASSIST_TARGET_SLIP across all presets,
 *    extreme slider inputs, and direct SteeringAssist.settings overrides.
 * 2. SteeringAssist preserves tight hairpin turn-in and catches slides cleanly while leaving
 *    measurable high-speed cornering headroom for direct steering (wheel / mouse / unassisted stick).
 * 3. KeyboardPedalAssist backs off conservatively ahead of peak slip even at strength = 0, recovers
 *    much slower than it cuts (asymmetric rise/drop), prevents lock-ups and exit spins cleanly on
 *    real cars, and leaves controller trigger haptic margins untouched.
 *
 * Usage: npx tsx scripts/verify/verify-steering-pedal-caps.ts
 */
import assert from 'node:assert/strict';
import { KeyboardPedalAssist } from '../../src/lib/input/keyboard-pedals';
import { DEFAULT_PLAYER_SETTINGS } from '../../src/lib/settings/player-settings';
import { compoundData, compoundForSlot } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { createLc26Sim } from '../../src/lib/sim/f12026-car/Lc26Sim';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import {
  ASSIST_PRESETS,
  ASSIST_SLIDERS,
  DEFAULT_DEVICE_ASSIST_TUNING,
  DEFAULT_STEERING_ASSIST,
  deviceAssistTuning,
  MAX_ASSIST_TARGET_SLIP,
  sanitizeAssistTuning,
  SteeringAssist,
  type SteeringAssistCarState,
  steeringAssistSettings,
} from '../../src/lib/sim/steering-assist';
import {
  axleSlipFromTelemetry,
  brakeSlipMargin,
  keyboardBrakeSlipMargin,
  keyboardThrottleSlipAllowance,
  throttleSlipAllowance,
} from '../../src/lib/sim/tyre-slip';
import { createFlatTestTrack } from '../lib/flat-track';

const DT = 1 / 120;
const G = 9.81;
const RAD2DEG = 180 / Math.PI;
const pad = createFlatTestTrack(30_000, 3000);

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`PASS  ${name}`);
}

function speedHold(vT: number) {
  let integ = 0.3;
  return (vx: number) => {
    const e = vT - vx;
    integ = Math.max(0, Math.min(1, integ + 0.4 * e * DT));
    return Math.max(0, Math.min(1, integ + 0.6 * e));
  };
}

function steadyCorner(
  make: () => ReturnType<typeof createAmgGt3Sim>,
  kmh: number,
  mode: 'wheel' | 'assist-default' | 'assist-loose'
) {
  const c = make();
  c.assistPreset = 'semi_pro';
  if (mode === 'assist-loose') {
    const loose = ASSIST_PRESETS.find((p) => p.id === 'loose')!.tuning;
    c.steeringAssist.settings = steeringAssistSettings(
      { ...DEFAULT_PLAYER_SETTINGS.padTuning, ...loose },
      { ...DEFAULT_PLAYER_SETTINGS.keyboardTuning, ...loose }
    );
  }
  c.teleportToDistance(1500, kmh / 3.6);
  for (let t = 0; t < 1.5; t += DT) c.step(DT, { throttle: 0.3, analogSteer: 0 });
  const hold = speedHold(kmh / 3.6);
  const peakDeg =
    compoundData(c.profile.config, compoundForSlot(c.profile.config.compoundSlots, c.tireCompound)).modelData
      .friction_limit_angle || 7;
  let steer = 0;
  let aySum = 0;
  let n = 0;
  for (let t = 0; t < 4; t += DT) {
    const thr = hold(c.vxMs);
    if (mode === 'wheel') {
      c.step(DT, { throttle: thr, brake: 0, analogSteer: steer });
      const sa = c.telemetry.wheelSlipAnglesDeg;
      const front = Math.max(Math.abs(sa[0]), Math.abs(sa[1])) / peakDeg;
      steer = Math.max(0, Math.min(1, steer + (1.0 - front) * 0.6 * DT));
    } else {
      c.step(DT, { throttle: thr, brake: 0, kbSteer: 1 });
    }
    if (t > 3) {
      aySum += Math.abs(c.vxMs * c.yawRateRadS) / G;
      n++;
    }
  }
  const latG = aySum / n;
  const v = kmh / 3.6;
  const radiusM = (v * v) / Math.max(0.1, latG * G);
  return { latG, radiusM };
}

console.log('SteeringAssist targetSlip caps');

check('all presets sit in slider range, stay <= MAX_ASSIST_TARGET_SLIP, and progress sensibly', () => {
  const slipSlider = ASSIST_SLIDERS.find((s) => s.key === 'slipLimitMargin')!;
  assert.equal(slipSlider.min, -0.25);
  assert.ok(slipSlider.max <= 0.05, `slipLimitMargin max ${slipSlider.max} should be tightened`);

  const byId = new Map<string, number>();
  for (const p of ASSIST_PRESETS) {
    assert.deepEqual(sanitizeAssistTuning(p.tuning), p.tuning, `${p.id} within slider bounds`);
    for (const dev of ['keyboard', 'controller'] as const) {
      const resolved = deviceAssistTuning(p.tuning, dev);
      assert.ok(
        resolved.targetSlip <= MAX_ASSIST_TARGET_SLIP + 1e-12,
        `${p.id} (${dev}) targetSlip ${resolved.targetSlip} > ${MAX_ASSIST_TARGET_SLIP}`
      );
      assert.ok(resolved.targetSlip < 0.9, `${p.id} (${dev}) must stay below 0.90`);
    }
    byId.set(p.id, deviceAssistTuning(p.tuning, 'keyboard').targetSlip);
  }
  assert.ok(byId.get('stable')! < byId.get('balanced')!, 'stable < balanced');
  assert.ok(byId.get('balanced')! < byId.get('loose')!, 'balanced < loose');
  assert.equal(byId.get('loose'), MAX_ASSIST_TARGET_SLIP);
  assert.equal(byId.get('drift'), MAX_ASSIST_TARGET_SLIP);
});

check('extreme slider inputs and direct targetSlip overrides are hard-clamped to MAX_ASSIST_TARGET_SLIP', () => {
  for (const raw of [
    { ...DEFAULT_DEVICE_ASSIST_TUNING, slipLimitMargin: 0.25 },
    { ...DEFAULT_DEVICE_ASSIST_TUNING, selfSteerStrength: 0, slipLimitMargin: 1.0 },
    { ...DEFAULT_DEVICE_ASSIST_TUNING, selfSteerStrength: 0, slipLimitMargin: 0.05 },
  ]) {
    const clean = sanitizeAssistTuning(raw);
    assert.ok(clean.slipLimitMargin <= 0.03, `sanitized slipLimitMargin ${clean.slipLimitMargin}`);
    for (const dev of ['keyboard', 'controller'] as const) {
      assert.ok(
        deviceAssistTuning(raw, dev).targetSlip <= MAX_ASSIST_TARGET_SLIP + 1e-12,
        `${dev} targetSlip must not exceed ${MAX_ASSIST_TARGET_SLIP}`
      );
    }
  }

  // Even bypassing deviceAssistTuning with settings.keyboard.targetSlip = 1.25 stays clamped at runtime
  const atCap = new SteeringAssist({
    controller: { ...DEFAULT_STEERING_ASSIST.controller, targetSlip: MAX_ASSIST_TARGET_SLIP },
    keyboard: { ...DEFAULT_STEERING_ASSIST.keyboard, targetSlip: MAX_ASSIST_TARGET_SLIP },
  });
  const bypassed = new SteeringAssist({
    controller: { ...DEFAULT_STEERING_ASSIST.controller, targetSlip: 1.25 },
    keyboard: { ...DEFAULT_STEERING_ASSIST.keyboard, targetSlip: 1.25 },
  });
  const state: SteeringAssistCarState = {
    vxMs: 50,
    vyMs: 0.6,
    yawRateRadS: 0.35,
    cgToFrontAxleM: 1.4,
    cgToRearAxleM: 1.4,
    wheelbaseM: 2.8,
    maxSteerAngleRad: 22 / RAD2DEG,
    frontPeakSlipRad: 7 / RAD2DEG,
    brake: 0,
    maxLateralAccel: 22,
  };
  let maxDiff = 0;
  for (let i = 0; i < 120; i++) {
    const a = atCap.steer({ kbSteer: 1, steerLeft: 0, steerRight: 1, brake: 0 }, true, () => state, DT);
    const b = bypassed.steer({ kbSteer: 1, steerLeft: 0, steerRight: 1, brake: 0 }, true, () => state, DT);
    maxDiff = Math.max(maxDiff, Math.abs(a - b));
  }
  assert.ok(maxDiff < 1e-12, `runtime override diverged by ${maxDiff}`);
});

console.log('Real-car cornering headroom, hairpins & slide catch');

check('tight 50 km/h hairpins keep full turning capability on AMG GT3 and LC26', () => {
  for (const [name, make] of [
    ['AMG GT3', () => createAmgGt3Sim(pad)],
    ['LC26', () => createLc26Sim(pad)],
  ] as const) {
    const wheel = steadyCorner(make, 50, 'wheel');
    const assist = steadyCorner(make, 50, 'assist-default');
    assert.ok(
      assist.radiusM <= wheel.radiusM * 1.03,
      `${name} 50 km/h hairpin radius ${assist.radiusM.toFixed(2)} m vs wheel ${wheel.radiusM.toFixed(2)} m`
    );
  }
});

check('high-speed cornering preserves real lateral headroom for direct wheel steering even on loose preset', () => {
  for (const [name, make, kmh] of [
    ['AMG GT3', () => createAmgGt3Sim(pad), 190],
    ['LC26', () => createLc26Sim(pad), 200],
  ] as const) {
    const wheel = steadyCorner(make, kmh, 'wheel');
    const loose = steadyCorner(make, kmh, 'assist-loose');
    const def = steadyCorner(make, kmh, 'assist-default');
    assert.ok(
      wheel.latG > loose.latG * 1.008,
      `${name} ${kmh} km/h: wheel ${wheel.latG.toFixed(3)}g should clearly beat loose ${loose.latG.toFixed(3)}g`
    );
    assert.ok(
      loose.latG >= def.latG - 1e-3,
      `${name} ${kmh} km/h: loose ${loose.latG.toFixed(3)}g >= default ${def.latG.toFixed(3)}g`
    );
  }
});

check('SteeringAssist catches an induced rear slide cleanly with a held key', () => {
  const c = createAmgGt3Sim(pad);
  c.assistPreset = 'semi_pro';
  c.teleportToDistance(1500, 140 / 3.6);
  for (let t = 0; t < 1; t += DT) c.step(DT, { throttle: 0.3, analogSteer: 0 });
  // Flick right then abruptly hold left while feathering throttle to provoke rear slide
  let maxBeta = 0;
  for (let t = 0; t < 3.5; t += DT) {
    const kbSteer = t < 0.45 ? 1 : t < 1.1 ? -1 : 0;
    c.step(DT, { throttle: t < 1.1 ? 0.55 : 0.2, brake: 0, kbSteer });
    maxBeta = Math.max(maxBeta, Math.abs(Math.atan2(c.vyMs, Math.max(1, c.vxMs))) * RAD2DEG);
  }
  const endBeta = Math.abs(Math.atan2(c.vyMs, Math.max(1, c.vxMs))) * RAD2DEG;
  assert.ok(maxBeta < 12 && endBeta < 2 && Math.abs(c.yawRateRadS) < 0.08, `maxBeta=${maxBeta.toFixed(1)}°, endBeta=${endBeta.toFixed(2)}°`);
});

console.log('KeyboardPedalAssist conservative margins & asymmetric recovery');

check('keyboard brake/throttle margins stay conservative across strength 0..1 while haptic margins stay intact', () => {
  // Keyboard brake margin is always strictly positive (never negative at strength = 0)
  assert.ok(keyboardBrakeSlipMargin(0) >= 0.2, `s=0 brake margin ${keyboardBrakeSlipMargin(0)}`);
  assert.ok(keyboardBrakeSlipMargin(0.5) > keyboardBrakeSlipMargin(0));
  assert.ok(keyboardBrakeSlipMargin(1) > keyboardBrakeSlipMargin(0.5));
  assert.ok(keyboardBrakeSlipMargin(1) <= 0.45);

  // Keyboard throttle allowance never allows riding 1.45+ slip even at strength = 0
  assert.ok(keyboardThrottleSlipAllowance(160, 0) <= 0.15, `s=0 throttle allowance ${keyboardThrottleSlipAllowance(160, 0)}`);
  assert.ok(keyboardThrottleSlipAllowance(60, 0.5) < 0, `default low-speed allowance should back off before peak`);
  assert.ok(keyboardThrottleSlipAllowance(160, 1) < keyboardThrottleSlipAllowance(160, 0.5));

  // Controller trigger haptic functions remain at their original reference values
  assert.ok(Math.abs(brakeSlipMargin(0.5) - 0.15) < 1e-9, `haptic brakeSlipMargin(0.5) = ${brakeSlipMargin(0.5)}`);
  assert.ok(Math.abs(throttleSlipAllowance(40, 0.5) - 0.25) < 1e-9, `haptic throttleSlipAllowance(40, 0.5)`);
});

check('SlipLimitedPedal cuts much faster than it recovers on both brake and throttle', () => {
  const help = new KeyboardPedalAssist();
  // Brake: 0.1 s at +0.25 past threshold vs 0.1 s at -0.25 below threshold
  const targetBrakeSlip = 1 - keyboardBrakeSlipMargin(0.5);
  const startBrake = 1;
  let afterDrop = startBrake;
  for (let i = 0; i < 12; i++) afterDrop = help.brakeScale(true, 1, targetBrakeSlip + 0.25, DT, true, 0.5);
  const dropDelta = startBrake - afterDrop;
  let afterRise = afterDrop;
  for (let i = 0; i < 12; i++) afterRise = help.brakeScale(true, 1, targetBrakeSlip - 0.25, DT, true, 0.5);
  const riseDelta = afterRise - afterDrop;
  assert.ok(
    dropDelta > riseDelta * 4 && riseDelta > 0,
    `brake drop ${dropDelta.toFixed(3)} should be >>4× slower recovery ${riseDelta.toFixed(3)}`
  );

  // Throttle: same asymmetry check
  const speedMs = 25;
  const targetThrSlip = 1 + keyboardThrottleSlipAllowance(speedMs * 3.6, 0.5);
  let tDrop = 1;
  for (let i = 0; i < 12; i++) tDrop = help.throttleScale(true, 1, targetThrSlip + 0.25, speedMs, DT, true, 0.5);
  const thrDropDelta = 1 - tDrop;
  let tRise = tDrop;
  for (let i = 0; i < 12; i++) tRise = help.throttleScale(true, 1, targetThrSlip - 0.25, speedMs, DT, true, 0.5);
  const thrRiseDelta = tRise - tDrop;
  assert.ok(
    thrDropDelta > thrRiseDelta * 4 && thrRiseDelta > 0,
    `throttle drop ${thrDropDelta.toFixed(3)} should be >>4× slower recovery ${thrRiseDelta.toFixed(3)}`
  );
});

check('real-car braking prevents lock-ups smoothly while staying conservative vs optimal', () => {
  function stopTest(make: () => ReturnType<typeof createAmgGt3Sim>, v0Kmh: number, v1Kmh: number, strength: number) {
    const c = make();
    c.assistPreset = 'pro'; // ABS = 0
    c.teleportToDistance(1500, v0Kmh / 3.6);
    for (let t = 0; t < 0.8; t += DT) c.step(DT, { throttle: 0.2, brake: 0, analogSteer: 0 });
    const help = new KeyboardPedalAssist();
    let dist = 0;
    let locked = 0;
    let frames = 0;
    while (c.vxMs > v1Kmh / 3.6 && frames < 1200) {
      const slip = axleSlipFromTelemetry(c.telemetry);
      const brake = help.brakeScale(true, 1, slip.totalNdSlip, DT, true, strength);
      c.step(DT, { throttle: 0, brake, analogSteer: 0 });
      dist += c.vxMs * DT;
      frames++;
      if (Math.min(...c.telemetry.wheelSlipRatios) < -0.25) locked++;
    }
    return { dist, lockedPct: (100 * locked) / Math.max(1, frames) };
  }

  const lcDef = stopTest(() => createLc26Sim(pad), 300, 80, 0.5);
  const lcHigh = stopTest(() => createLc26Sim(pad), 300, 80, 1.0);
  assert.equal(lcDef.lockedPct, 0, `LC26 default should not lock up (got ${lcDef.lockedPct.toFixed(1)}%)`);
  assert.ok(lcHigh.dist > lcDef.dist, `LC26 higher strength should brake more conservatively (${lcHigh.dist.toFixed(1)}m vs ${lcDef.dist.toFixed(1)}m)`);

  const gtLow = stopTest(() => createAmgGt3Sim(pad), 240, 70, 0);
  const gtDef = stopTest(() => createAmgGt3Sim(pad), 240, 70, 0.5);
  const gtHigh = stopTest(() => createAmgGt3Sim(pad), 240, 70, 1.0);
  assert.equal(gtDef.lockedPct, 0, `AMG GT3 default should not lock up`);
  assert.ok(
    gtLow.dist > 100 && gtDef.dist > gtLow.dist && gtHigh.dist > gtDef.dist,
    `AMG GT3 conservative monotonic stops: ${gtLow.dist.toFixed(1)}m < ${gtDef.dist.toFixed(1)}m < ${gtHigh.dist.toFixed(1)}m`
  );
});

check('real-car corner exit prevents spins smoothly while staying behind skilled manual modulation', () => {
  function exitTest(make: () => ReturnType<typeof createAmgGt3Sim>, mode: 'manual' | 'assist') {
    const c = make();
    c.assistPreset = 'pro'; // TC = 0
    c.teleportToDistance(1500, 55 / 3.6);
    for (let t = 0; t < 1.2; t += DT) c.step(DT, { throttle: 0.25, brake: 0, analogSteer: 0.45 });
    const help = new KeyboardPedalAssist();
    let time = 0;
    let maxBeta = 0;
    let manualThr = 0.4;
    while (c.vxMs < 180 / 3.6 && time < 10) {
      const slip = axleSlipFromTelemetry(c.telemetry);
      const steer = Math.max(0, 0.45 * (1 - time / 1.8));
      let thr = 1;
      if (mode === 'manual') {
        manualThr = Math.max(0.2, Math.min(1, manualThr + (0.98 - slip.rearNdSlip) * 4 * DT));
        thr = manualThr;
      } else {
        thr = help.throttleScale(true, 1, slip.rearNdSlip, Math.max(0, c.vxMs), DT, true, 0.5);
      }
      c.step(DT, { throttle: thr, brake: 0, analogSteer: steer });
      maxBeta = Math.max(maxBeta, Math.abs(Math.atan2(c.vyMs, Math.max(1, c.vxMs))) * RAD2DEG);
      time += DT;
    }
    return { time, maxBeta };
  }

  const lcAssist = exitTest(() => createLc26Sim(pad), 'assist');
  assert.ok(lcAssist.maxBeta < 6 && lcAssist.time < 4.5, `LC26 exit stable: ${lcAssist.time.toFixed(3)}s, maxBeta=${lcAssist.maxBeta.toFixed(1)}°`);

  const gtManual = exitTest(() => createAmgGt3Sim(pad), 'manual');
  const gtAssist = exitTest(() => createAmgGt3Sim(pad), 'assist');
  assert.ok(gtAssist.maxBeta < 5, `AMG GT3 exit stable: maxBeta=${gtAssist.maxBeta.toFixed(1)}°`);
  assert.ok(
    gtAssist.time > gtManual.time + 0.08,
    `AMG GT3 assist exit (${gtAssist.time.toFixed(3)}s) should stay behind manual modulation (${gtManual.time.toFixed(3)}s)`
  );
});

console.log(`\n${passed} checks passed`);
