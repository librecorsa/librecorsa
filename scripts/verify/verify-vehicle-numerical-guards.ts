/**
 * Regression checks for numerical guards in `VehiclePhysics`:
 *   1. Camber-shift tangent pole on high-camber brush-tyre cars (Chaparral 2D, Porsche 934 RSR)
 *   2. Zero-grip friction-circle divisions (`muX === 0` / `muY === 0` with `fz > 0`)
 *   3. Non-finite / non-positive `dtSeconds` in `VehiclePhysics.step`
 *
 *   npx tsx scripts/verify/verify-vehicle-numerical-guards.ts
 */
import * as THREE from 'three';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import { F12026_CAR_CONFIG, type CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { CHAPARRAL_2D_CONFIG } from '../../src/lib/sim/classic/Chaparral2dConfig';
import { PORSCHE_934_RSR_CONFIG } from '../../src/lib/sim/classic/Porsche934RsrConfig';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(64)} ${detail}`);
  if (!ok) failures.push(name);
};

const IDLE_INPUTS: VehicleInputs = {
  throttle: 0,
  brake: 0,
  steer: 0,
  shiftUp: false,
  shiftDown: false,
  neutral: false,
  drs: false,
};

const flat = new FlatGroundQuery(0);

/**
 * 1. Camber-shift pole guard on high-camber brush-tyre configs.
 *
 * When `w.tanSlipAngle` saturates at ±5 (atan = ±1.3734 rad) and the wheel leans heavily
 * (`|camberLeftRad|` large enough that `camberGain * sin(camberLeftRad)` exceeds 0.1974 rad),
 * an unclamped `Math.tan(Math.atan(w.tanSlipAngle) - camberShift)` crosses ±π/2 and inverts `fy`.
 */
function testCamberShiftPole(label: string, config: CarPhysicsConfig): void {
  for (const dir of [1, -1] as const) {
    const dirLabel = dir > 0 ? '+slip/-roll' : '-slip/+roll';
    const car = new VehiclePhysics({ config, ground: flat });
    car.reset(0, 0, 0);
    // Settle on flat ground first
    for (let i = 0; i < 60; i++) car.step(VehiclePhysics.FIXED_DT, IDLE_INPUTS);

    // Induce extreme body roll (~65° around +Z) while moving forward (> 3 m/s so camber thrust is full)
    // and sliding strongly sideways so `tanSlipAngle` saturates at ±5 and `camberLeftRad` has the
    // opposite sign, pushing `Math.atan(tanSlipAngle) - camberShift` past ±π/2 if unguarded.
    const rollAngle = dir * 1.15;
    car.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), rollAngle);
    car.velocity.set(dir * 45, 0, 8);
    car.angularVelocity.set(0, 0, 0);
    for (const w of car.wheels) {
      w.tanSlipAngle = dir * 5;
      w.slipAngleRad = Math.atan(w.tanSlipAngle);
      w.omega = 25;
    }

    const activeComp = config.tyreCompounds[config.compoundSlots.soft]!;
    const rearCamberGain = activeComp.rearOverride?.camberData?.camberGain ?? activeComp.camberData.camberGain;

    let poleCrossingSamples = 0;
    let anyInverted = false;
    let allFinite = true;
    let maxAbsUnguardedAngle = 0;
    let sampleDetail = '';

    for (let step = 0; step < 5; step++) {
      car.step(VehiclePhysics.FIXED_DT, IDLE_INPUTS);
      if (!car.stateIsSane()) allFinite = false;
      // Rear wheels carry the highest camberGain (0.28 on Chaparral 2D, 0.26 on Porsche 934 RSR)
      for (const w of [car.wheels[2], car.wheels[3]]) {
        if (!Number.isFinite(w.fy) || !Number.isFinite(w.fx) || !Number.isFinite(w.circleFraction)) {
          allFinite = false;
        }
        if (w.fz > 0 && Math.abs(w.tanSlipAngle) > 4.5) {
          const unguardedEff = Math.atan(w.tanSlipAngle) - Math.sin(w.camberLeftRad) * rearCamberGain;
          maxAbsUnguardedAngle = Math.max(maxAbsUnguardedAngle, Math.abs(unguardedEff));
          if (Math.abs(unguardedEff) > Math.PI / 2) {
            poleCrossingSamples++;
          }
          // Lateral force `fy` must oppose the lateral slip direction (`fy * tanSlipAngle <= 0`).
          if (w.fy * w.tanSlipAngle > 0) {
            anyInverted = true;
            sampleDetail = `step=${step} w=${w.name} tanSA=${w.tanSlipAngle.toFixed(2)} camber=${w.camberLeftRad.toFixed(3)} unguarded=${unguardedEff.toFixed(3)} fy=${w.fy.toFixed(1)}`;
          } else if (!sampleDetail) {
            sampleDetail = `w=${w.name} tanSA=${w.tanSlipAngle.toFixed(2)} camber=${w.camberLeftRad.toFixed(3)} unguarded=${unguardedEff.toFixed(3)} fy=${w.fy.toFixed(1)}`;
          }
        }
      }
    }

    check(
      `${label} camber-shift pole (${dirLabel}): unguarded angle crosses ±π/2`,
      poleCrossingSamples > 0 && maxAbsUnguardedAngle > Math.PI / 2,
      `poleSamples=${poleCrossingSamples}, max|unguarded|=${maxAbsUnguardedAngle.toFixed(3)} rad (> ${(Math.PI / 2).toFixed(3)})`
    );
    check(
      `${label} camber-shift pole (${dirLabel}): fy finite & monotonic sign`,
      allFinite && !anyInverted && car.stateIsSane(),
      sampleDetail || 'no sample'
    );
  }
}

/**
 * 2. Zero-grip friction-circle division guard.
 *
 * When `fz > 0` and `muX === 0` or `muY === 0`, `1 / (muX * fz)` would be `Infinity` and
 * `fx * invMaxX = 0 * Infinity = NaN`.
 */
function testZeroGripDivision(): void {
  const zeroGripGround = new FlatGroundQuery(0, 'road', 0);

  // 2a. Both muX === 0 and muY === 0 on zero-grip surface (low-speed fade > 0 and high-speed fade === 0)
  for (const [label, config] of [
    ['F1 2026 (Pacejka)', F12026_CAR_CONFIG],
    ['Chaparral 2D (brush)', CHAPARRAL_2D_CONFIG],
  ] as const) {
    for (const [speedLabel, vx] of [
      ['low-speed (fade>0)', 0.5],
      ['high-speed (fade=0)', 25],
    ] as const) {
      const car = new VehiclePhysics({ config, ground: zeroGripGround });
      car.reset(0, 0, 0);
      car.velocity.set(2, 0, vx);
      let loadedZeroMuWheels = 0;
      let allFinite = true;
      for (let i = 0; i < 40; i++) {
        car.step(VehiclePhysics.FIXED_DT, {
          ...IDLE_INPUTS,
          throttle: 0.6,
          brake: i % 2 === 0 ? 0.3 : 0,
          steer: 0.4,
        });
        if (!car.stateIsSane()) allFinite = false;
        for (const w of car.wheels) {
          if (w.fz > 0 && w.muX === 0 && w.muY === 0) loadedZeroMuWheels++;
          if (
            !Number.isFinite(w.circleFraction) ||
            !Number.isFinite(w.fx) ||
            !Number.isFinite(w.fy) ||
            w.circleFraction < 0 ||
            w.circleFraction > 1
          ) {
            allFinite = false;
          }
        }
      }
      check(
        `zero-grip ${label} ${speedLabel}`,
        allFinite && loadedZeroMuWheels > 0 && car.stateIsSane(),
        `loadedZeroMuSamples=${loadedZeroMuWheels}, sane=${car.stateIsSane()}`
      );
    }
  }

  // 2b. Single-axis zero grip: muX === 0 with muY > 0, and muY === 0 with muX > 0
  for (const axis of ['muX=0', 'muY=0'] as const) {
    const baseCfg: CarPhysicsConfig = structuredClone(F12026_CAR_CONFIG);
    for (const comp of Object.values(baseCfg.tyreCompounds)) {
      if (!comp) continue;
      if (axis === 'muX=0') {
        comp.modelData.Dx0 = 0;
        comp.modelData.dxCurve = undefined;
        if (comp.rearOverride?.modelData) {
          comp.rearOverride.modelData.Dx0 = 0;
          comp.rearOverride.modelData.dxCurve = undefined;
        }
      } else {
        comp.modelData.Dy0 = 0;
        comp.modelData.dyCurve = undefined;
        if (comp.rearOverride?.modelData) {
          comp.rearOverride.modelData.Dy0 = 0;
          comp.rearOverride.modelData.dyCurve = undefined;
        }
      }
    }
    const car = new VehiclePhysics({ config: baseCfg, ground: flat });
    car.reset(0, 0, 0);
    car.velocity.set(3, 0, 2);
    let matchedAxis = 0;
    let allFinite = true;
    for (let i = 0; i < 40; i++) {
      car.step(VehiclePhysics.FIXED_DT, { ...IDLE_INPUTS, throttle: 0.5, steer: 0.3 });
      if (!car.stateIsSane()) allFinite = false;
      for (const w of car.wheels) {
        if (w.fz > 0) {
          if (axis === 'muX=0' && w.muX === 0 && w.muY > 0) matchedAxis++;
          if (axis === 'muY=0' && w.muY === 0 && w.muX > 0) matchedAxis++;
        }
        if (!Number.isFinite(w.circleFraction) || !Number.isFinite(w.fx) || !Number.isFinite(w.fy)) {
          allFinite = false;
        }
      }
    }
    check(
      `single-axis zero grip (${axis}) keeps circleFraction finite`,
      allFinite && matchedAxis > 0 && car.stateIsSane(),
      `matchedSamples=${matchedAxis}, sane=${car.stateIsSane()}`
    );
  }
}

/**
 * 3. Non-finite and non-positive `dtSeconds` in `VehiclePhysics.step`.
 *
 * A single `step(NaN)` previously poisoned `timeAccumulator` forever; negative `dtSeconds`
 * stalled future frames; `Infinity` jumped the accumulator to 0.1 s.
 */
function testNonFiniteStepDt(): void {
  const car = new VehiclePhysics({ config: CHAPARRAL_2D_CONFIG, ground: flat });
  car.reset(0, 0, 0, 15);
  // Settle while rolling forward
  for (let i = 0; i < 20; i++) car.step(VehiclePhysics.FIXED_DT, IDLE_INPUTS);

  // Seed a sub-step remainder (half of FIXED_DT = 0.001 s)
  const remainder = VehiclePhysics.FIXED_DT * 0.5;
  car.step(remainder, IDLE_INPUTS);
  const initialRemainder = car.unsteppedS;
  check(
    'step dt guard: sub-step remainder seeded',
    Math.abs(initialRemainder - remainder) < 1e-12 && car.lastStepTimeS === 0,
    `unsteppedS=${initialRemainder.toFixed(6)}, lastStepTimeS=${car.lastStepTimeS}`
  );

  for (const [label, badDt] of [
    ['NaN', Number.NaN],
    ['-1', -1],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['0', 0],
  ] as const) {
    car.step(badDt, { ...IDLE_INPUTS, throttle: 1 });
    const ok =
      car.lastStepTimeS === 0 &&
      Number.isFinite(car.unsteppedS) &&
      Math.abs(car.unsteppedS - initialRemainder) < 1e-12 &&
      car.stateIsSane();
    check(
      `step(${label}) advances 0 ticks and preserves accumulator`,
      ok,
      `lastStepTimeS=${car.lastStepTimeS}, unsteppedS=${car.unsteppedS}, sane=${car.stateIsSane()}`
    );
  }

  // Verify normal 0.016 s frame recovers immediately
  const zBefore = car.position.z;
  for (let i = 0; i < 10; i++) {
    car.step(0.016, { ...IDLE_INPUTS, throttle: 1 });
  }
  const recovered =
    Math.abs(car.lastStepTimeS - 0.016) < 1e-12 &&
    Number.isFinite(car.unsteppedS) &&
    car.stateIsSane() &&
    car.position.z > zBefore + 0.05;
  check(
    'step(0.016) recovers normally after malformed dt frames',
    recovered,
    `lastStepTimeS=${car.lastStepTimeS.toFixed(4)}, dz=${(car.position.z - zBefore).toFixed(3)} m, sane=${car.stateIsSane()}`
  );
}

testCamberShiftPole('Chaparral 2D', CHAPARRAL_2D_CONFIG);
testCamberShiftPole('Porsche 934 RSR', PORSCHE_934_RSR_CONFIG);
testZeroGripDivision();
testNonFiniteStepDt();

console.log('');
if (failures.length > 0) {
  console.error(`${failures.length} check(s) failed:\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log('All vehicle numerical guard checks passed.');
