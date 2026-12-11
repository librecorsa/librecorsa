/**
 * The steering torque is the moment of the front tyres' road loads about their kingpins, both cars:
 *   node scripts/verify/run-verify.mjs rack-torque
 *  - pneumatic trail from the contact patch (a/3), so it grows with load
 *  - the rack's aligning moment: the tyre's trail at small slip, the brush's collapse toward the limit, and never on
 *    the car (its motion is the same bit for bit with `?ffbtrail=linear`)
 *  - Fx at the scrub radius, Fy at the caster trail, Fz's KPI / caster weight-jacking, Mz and Mx onto the axis
 *  - a parked car's tyres twist against the road: the rim is heavy when turned in place and holds steady
 *  - hydraulic power steering takes part of the rack torque, the parked load most, so it stays inside full scale
 *  - the road texture is a position-based height the tyres roll over, so the rim only feels it through them
 *  - the F1 has steering compliance, stiffer than the GT3's
 */
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { VehiclePhysics, flatSpotThumpNm } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { F12026_CAR_CONFIG, type CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { AMG_GT3_CONFIG } from '../../src/lib/sim/gt3/AmgGt3Config';
import { PORSCHE_934_RSR_CONFIG } from '../../src/lib/sim/classic/Porsche934RsrConfig';
import { VW_SCIROCCO_CONFIG } from '../../src/lib/sim/road/VwSciroccoConfig';
import { buildDoubleWishboneHardpoints, solveCornerKinematics3D } from '../../src/lib/sim/suspension-kinematics';
import {
  brushTrailShare,
  contactHalfLengthM,
  driverRackTorqueNm,
  kingpinMomentNm,
  rackTrailShare,
  setLinearRackTrail,
  spinFrictionArmM,
} from '../../src/lib/sim/f12026-car/steering-torque';
import { roadTextureHeightM, ROAD_TEXTURE_RMS_M } from '../../src/lib/sim/road-texture';

let passed = 0;
function check(name: string, fn: () => string | void) {
  const detail = fn();
  passed++;
  console.log(`  ok  ${name}${detail ? `  (${detail})` : ''}`);
}
const DT = 1 / 120;
const D2R = Math.PI / 180;
const flat = new FlatGroundQuery(0);
const CARS = [
  ['F1', F12026_CAR_CONFIG],
  ['GT3', AMG_GT3_CONFIG],
] as const;
const make = (config: (typeof CARS)[number][1], speedMs = 0) => {
  const c = new VehiclePhysics({ ground: flat, config: config as never, airDensity: 1.06 });
  c.reset(0, 0, 0, speedMs);
  c.takeFfbAverage();
  c.takeFfbSubframeSamples();
  return c;
};
const sd = (a: number[]) => {
  const m = a.reduce((s, x) => s + x, 0) / a.length;
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length);
};
/** R² of the least-squares fit y ≈ β0 + Σ βk·xk (normal equations, Gauss-Jordan) */
function linearFitR2(y: number[], X: number[][]): number {
  const p = X[0].length + 1;
  const A = Array.from({ length: p }, () => new Array<number>(p + 1).fill(0));
  for (let i = 0; i < y.length; i++) {
    const row = [1, ...X[i]];
    for (let a = 0; a < p; a++) {
      for (let b = 0; b < p; b++) A[a][b] += row[a] * row[b];
      A[a][p] += row[a] * y[i];
    }
  }
  for (let col = 0; col < p; col++) {
    let piv = col;
    for (let r = col + 1; r < p; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    [A[col], A[piv]] = [A[piv], A[col]];
    for (let r = 0; r < p; r++) {
      if (r === col) continue;
      const f = A[r][col] / A[col][col];
      for (let k = col; k <= p; k++) A[r][k] -= f * A[col][k];
    }
  }
  const beta = A.map((row, i) => row[p] / row[i]);
  const my = y.reduce((s, v) => s + v, 0) / y.length;
  let ssr = 0;
  let sst = 0;
  for (let i = 0; i < y.length; i++) {
    const fit = [1, ...X[i]].reduce((s, v, k) => s + v * beta[k], 0);
    ssr += (y[i] - fit) ** 2;
    sst += (y[i] - my) ** 2;
  }
  return 1 - ssr / sst;
}

console.log('Contact patch');
check('the patch lengthens with load, and the pneumatic trail (a/3) with it', () => {
  const R = 0.3625;
  const rate = 317_000;
  const t = [1500, 3000, 6000, 9000].map((fz) => contactHalfLengthM(R, fz / rate) / 3);
  for (let i = 1; i < t.length; i++) assert.ok(t[i] > t[i - 1], t.join(' '));
  assert.ok(t[0] > 0.015 && t[0] < 0.03 && t[3] > 0.04 && t[3] < 0.06, t.join(' '));
  return t.map((x) => `${(x * 1000).toFixed(0)} mm`).join(' / ');
});
check('the spin-friction lever is the mean distance over the patch', () => {
  assert.ok(Math.abs(spinFrictionArmM(1, 1) - 0.7652) < 1e-3);
});
check('in a corner the aligning moment carries the trail of the patch it has', () => {
  const c = make(F12026_CAR_CONFIG, 120 / 3.6);
  for (let t = 0; t < 2; t += DT) c.step(DT, { throttle: 0.3, brake: 0, steer: -0.05 * Math.min(1, t) });
  const w = c.wheels[1];
  const trail = -w.mz / w.fy / Math.max(1e-6, 1 - w.combinedSlip);
  assert.ok(Math.abs(trail - w.patchHalfLengthM / 3) < 2e-3, `${trail} vs ${w.patchHalfLengthM / 3}`);
  return `${(trail * 1000).toFixed(1)} mm at ${(w.fz / 1000).toFixed(1)} kN`;
});
check("a tyre's own trail share replaces the third of the patch", () => {
  const share = 0.24;
  const own = {
    ...F12026_CAR_CONFIG,
    tyreCompounds: Object.fromEntries(
      Object.entries(F12026_CAR_CONFIG.tyreCompounds).map(([k, t]) => [k, t && { ...t, modelData: { ...t.modelData, trailShare: share } }])
    ),
  };
  const c = make(own as never, 120 / 3.6);
  for (let t = 0; t < 2; t += DT) c.step(DT, { throttle: 0.3, brake: 0, steer: -0.05 * Math.min(1, t) });
  const w = c.wheels[1];
  const trail = -w.mz / w.fy / Math.max(1e-6, 1 - w.combinedSlip);
  assert.ok(Math.abs(trail - w.patchHalfLengthM * share) < 1e-3, `${trail} vs ${w.patchHalfLengthM * share}`);
  return `${(trail * 1000).toFixed(1)} mm, ${(trail / w.patchHalfLengthM).toFixed(3)} of the half-length`;
});

check('a flat spot thumps the rack once a revolution, as the worn sector meets the road', () => {
  const wear = new Float32Array(16).fill(0.01);
  wear[5] = 0.02;
  const n = 720;
  const shake = Array.from({ length: n }, (_, k) => flatSpotThumpNm(0.2, (k / n) * 2 * Math.PI, 80, 4000, wear));
  let peaks = 0;
  for (let k = 0; k < n; k++) if (shake[k] > shake[(k + n - 1) % n] && shake[k] >= shake[(k + 1) % n]) peaks++;
  const crest = shake.indexOf(Math.max(...shake));
  const crestSector = Math.floor((crest / n) * 16);
  assert.ok(peaks === 1 && crestSector === 5, `${peaks} peaks, crest in sector ${crestSector}`);
  assert.ok(flatSpotThumpNm(0.004, 1, 80, 4000, wear) === 0, 'no shake from a trace of a flat');
  return `${Math.max(...shake).toFixed(2)} Nm crest`;
});

console.log("The rack's aligning moment");
check("the brush's trail: (1 − u)³ / (1 − u + u²/3), gone once the patch slides", () => {
  assert.equal(brushTrailShare(0), 1);
  assert.ok(Math.abs(brushTrailShare(0.3) - 0.343 / 0.73) < 1e-12);
  assert.equal(brushTrailShare(1), 0);
  assert.equal(brushTrailShare(1.7), 0);
});
check("the rack's trail is the tyre's at small slip and falls to the brush's toward the limit", () => {
  const e = 1e-4;
  assert.equal(rackTrailShare(0), 1);
  assert.ok(Math.abs((rackTrailShare(e) - 1) / e + 1) < 1e-3, "the linear trail's slope at zero slip");
  for (let u = 0.01; u < 1; u += 0.01) {
    const r = rackTrailShare(u);
    assert.ok(r <= 1 - u + 1e-12 && r >= brushTrailShare(u) - 1e-12, `between the brush and the linear trail at ${u}`);
  }
  assert.ok(rackTrailShare(0.1) / 0.9 > 0.98, 'within 2 % of the linear trail at a tenth of the peak slip');
  assert.ok(rackTrailShare(0.75) < 0.1, 'all but gone at three quarters of the peak slip');
  assert.equal(rackTrailShare(1), 0);
  assert.equal(rackTrailShare(1.5), 0);
  // The aligning moment F(u)·t(u) of a brush tyre (no extra fullness) peaks earlier and lower than the linear trail's
  const peakAt = (share: (u: number) => number) => {
    let best = 0;
    let at = 0;
    for (let u = 0; u <= 1; u += 1e-4) {
      const m = (1 - (1 - u) ** 3) * share(u);
      if (m > best) [best, at] = [m, u];
    }
    return [at, best];
  };
  const [uLin, mLin] = peakAt((u) => Math.max(0, 1 - u));
  const [uRack, mRack] = peakAt(rackTrailShare);
  assert.ok(uLin > 0.35 && uRack > 0.27 && uRack < 0.33, `peaks at ${uLin} / ${uRack}`);
  assert.ok(mRack / mLin > 0.85 && mRack / mLin < 0.9, `${mRack / mLin}`);
  return `Mz peaks at u ${uRack.toFixed(2)} (linear ${uLin.toFixed(2)}), ${((mRack / mLin - 1) * 100).toFixed(0)} %`;
});
check("in a corner the rack feels that trail; ?ffbtrail=linear gives it the tyre's own", () => {
  const corner = () => {
    const c = make(AMG_GT3_CONFIG, 120 / 3.6);
    for (let t = 0; t < 2; t += DT) c.step(DT, { throttle: 0.3, brake: 0, steer: -0.12 * Math.min(1, t) });
    return c.wheels[1];
  };
  const w = corner();
  const share = rackTrailShare(w.combinedSlip) / Math.max(1e-6, 1 - w.combinedSlip);
  assert.ok(w.combinedSlip > 0.2 && w.combinedSlip < 0.9, `slip ${w.combinedSlip}`);
  assert.ok(Math.abs(w.mzRack / w.mz - share) < 1e-9 && share < 0.98, `${w.mzRack / w.mz} vs ${share}`);
  setLinearRackTrail(true);
  try {
    const lin = corner();
    assert.equal(lin.mzRack, lin.mz);
    assert.equal(lin.mz, w.mz);
  } finally {
    setLinearRackTrail(false);
  }
  return `u ${w.combinedSlip.toFixed(2)}: ${w.mz.toFixed(0)} → ${w.mzRack.toFixed(0)} Nm`;
});
for (const [name, config] of CARS) {
  check(`${name}: the rack's moment never reaches the car: up to the limit and past it, it moves the same bit for bit`, () => {
    const drive = (linear: boolean) => {
      setLinearRackTrail(linear);
      try {
        const c = make(config, 150 / 3.6);
        const motion: number[] = [];
        const ffb: number[] = [];
        let pedal = 0.5;
        for (let t = 0; t < 5; t += DT) {
          pedal = THREE.MathUtils.clamp(pedal + (c.telemetry.speedKmh < 150 ? 0.04 : -0.04), 0, 1);
          c.step(DT, { throttle: pedal, brake: t > 4.2 ? 0.6 : 0, steer: -Math.min(0.55, Math.max(0, t - 0.5) * 0.14) });
          motion.push(
            c.position.x, c.position.y, c.position.z, c.velocity.x, c.velocity.y, c.velocity.z,
            c.quaternion.x, c.quaternion.y, c.quaternion.z, c.quaternion.w,
            c.angularVelocity.x, c.angularVelocity.y, c.angularVelocity.z,
            ...c.wheels.map((w) => w.omega), ...c.wheels.map((w) => w.steerRad)
          );
          ffb.push(...c.takeFfbSubframeSamples());
        }
        return { motion, ffb, slip: Math.max(c.wheels[0].combinedSlip, c.wheels[1].combinedSlip) };
      } finally {
        setLinearRackTrail(false);
      }
    };
    const lin = drive(true);
    const rack = drive(false);
    assert.equal(rack.motion.length, lin.motion.length);
    for (let i = 0; i < lin.motion.length; i++) assert.ok(Object.is(rack.motion[i], lin.motion[i]), `motion differs at ${i}`);
    let lighter = 0;
    for (let i = 0; i < lin.ffb.length; i++) if (Math.abs(rack.ffb[i]) < Math.abs(lin.ffb[i]) - 1e-3) lighter++;
    assert.ok(lighter > 0.1 * lin.ffb.length, `the rim lighter in ${lighter} of ${lin.ffb.length} samples`);
    return `${lin.motion.length} values the same; rim lighter in ${((100 * lighter) / lin.ffb.length).toFixed(0)} % of samples`;
  });
}

console.log('Moments about the kingpin');
{
  const ex = new THREE.Vector3(1, 0, 0);
  const ey = new THREE.Vector3(0, 1, 0);
  const ez = new THREE.Vector3(0, 0, 1);
  const kin = { kpiRad: 10 * D2R, casterRad: 7 * D2R, casterTrailM: 0.012, scrubRadiusM: 0.04 };
  const M = (inboard: number, steer: number, fx: number, fy: number, fz: number, mz = 0) => {
    const fw = new THREE.Vector3(Math.sin(steer), 0, Math.cos(steer));
    const lw = new THREE.Vector3(Math.cos(steer), 0, -Math.sin(steer));
    return kingpinMomentNm(ex, ey, ez, ey, fw, lw, inboard, steer, 0.36, kin, fx, fy, fz, mz, 0);
  };
  check('a lateral force acts at the caster trail, turning the wheel back', () => {
    const m = M(-1, 0, 0, 1000, 0);
    assert.ok(m < 0 && Math.abs(-m / 1000 - 0.012) < 0.001, `${m}`);
  });
  check('braking acts at the scrub radius: even braking cancels across the rack, one wheel toes out', () => {
    assert.ok(Math.abs(M(-1, 0, -1000, 0, 0) + M(1, 0, -1000, 0, 0)) < 1e-9);
    assert.ok(M(-1, 0, -1000, 0, 0) > 30, 'left wheel braking turns it left');
  });
  check('the vertical load self-centres a steered pair (KPI / caster weight-jacking), none straight ahead', () => {
    assert.ok(Math.abs(M(-1, 0, 0, 0, 2000) + M(1, 0, 0, 0, 2000)) < 1e-9);
    const sums = [5, 10, 20].map((deg) => M(-1, deg * D2R, 0, 0, 2000) + M(1, deg * D2R, 0, 0, 2000));
    for (let i = 0; i < sums.length; i++) assert.ok(sums[i] < 0 && (i === 0 || sums[i] < sums[i - 1]), sums.join(' '));
    return `${sums.map((s) => s.toFixed(1)).join(' / ')} Nm at 5 / 10 / 20°`;
  });
  check('the aligning moment reaches the axis almost whole', () => {
    const m = M(-1, 0, 0, 0, 0, 100);
    assert.ok(m > 97 && m < 100, `${m}`);
  });
}

console.log('Parked and slow');
for (const [name, config] of CARS) {
  check(`${name}: turning the wheel in place builds a heavy, steady torque against it, the power steering keeping it in range`, () => {
    const c = make(config);
    for (let t = 0; t < 0.5; t += DT) {
      c.step(DT, { throttle: 0, brake: 1, steer: 0 });
      c.takeFfbSubframeSamples();
    }
    const before = c.takeFfbAverage();
    for (let k = 1; k <= 60; k++) c.step(DT, { throttle: 0, brake: 1, steer: (0.3 * k) / 60 });
    c.takeFfbAverage();
    c.takeFfbSubframeSamples();
    const held: number[] = [];
    for (let k = 0; k < 60; k++) {
      c.step(DT, { throttle: 0, brake: 1, steer: 0.3 });
      held.push(...c.takeFfbSubframeSamples());
    }
    const mean = held.reduce((s, x) => s + x, 0) / held.length;
    // Rim convention (+ = right): turned right, the tyres push it back left
    assert.ok(Math.abs(before) < 0.01, `before ${before}`);
    assert.ok(mean < -0.45 && mean > -0.75, `held ${mean}`);
    assert.ok(sd(held) < 0.01, `steady ${sd(held)}`);
    assert.ok(c.velocity.length() < 0.05, `the car stays put (${c.velocity.length()} m/s)`);
    return `${before.toFixed(3)} → ${mean.toFixed(2)}`;
  });
  check(`${name}: rolling lets the twist out, so the wheel lightens with speed`, () => {
    const at = (kmh: number) => {
      const c = make(config, kmh / 3.6);
      let pedal = 0.1;
      let sum = 0;
      let n = 0;
      for (let t = 0; t < 3; t += DT) {
        pedal = THREE.MathUtils.clamp(pedal + (c.telemetry.speedKmh < kmh ? 0.01 : -0.01), 0, 1);
        c.step(DT, { throttle: pedal, brake: 0, steer: 0.3 * Math.min(1, t / 0.5) });
        const s = c.takeFfbSubframeSamples();
        if (t > 2) {
          sum += s.reduce((a, x) => a + x, 0);
          n += s.length;
        }
      }
      return sum / n;
    };
    const parked = (() => {
      const c = make(config);
      for (let k = 1; k <= 60; k++) c.step(DT, { throttle: 0, brake: 1, steer: (0.3 * k) / 60 });
      for (let k = 0; k < 30; k++) c.step(DT, { throttle: 0, brake: 1, steer: 0.3 });
      c.takeFfbSubframeSamples();
      c.step(DT, { throttle: 0, brake: 1, steer: 0.3 });
      return c.takeFfbAverage() * -1;
    })();
    const slow = at(5);
    // The car coasts once it is rolling (the auto-clutch lets go off the pedal), and the F1's assisted rim is then
    // within a hundredth of nothing: it may not push the other way by more than that
    assert.ok(slow < 0.02 * Math.abs(parked) && Math.abs(slow) < 0.6 * Math.abs(parked), `${slow} vs parked ${parked}`);
    return `parked ${parked.toFixed(2)}, 5 km/h ${slow.toFixed(2)}`;
  });
}

console.log('Power steering');
check("the rim gets the driver's share: T·(1 + boost ratio) holds the rack, none below the valve's deadband", () => {
  for (const [, config] of CARS) {
    const ps = config.chassis.powerSteering;
    assert.ok(ps, 'both cars have power steering');
    const below = 0.9 * ps.deadbandNm * ps.steeringRatio;
    assert.equal(driverRackTorqueNm(below, 0, ps), below);
    let last = 0;
    for (const rack of [200, 400, 600, 800, 1000]) {
      const driver = driverRackTorqueNm(rack, 0, ps);
      const t = driver / ps.steeringRatio;
      const u = THREE.MathUtils.clamp((t - ps.deadbandNm) / ps.rampNm, 0, 1);
      const ratio = ps.maxRatio * u * u * (3 - 2 * u);
      assert.ok(Math.abs(t * (1 + ratio) - rack / ps.steeringRatio) < 1e-3, `${rack}: ${t}`);
      assert.ok(driver > last && driver <= rack, `rises with the rack, never above it (${rack} → ${driver})`);
      assert.equal(driverRackTorqueNm(-rack, 0, ps), -driver);
      last = driver;
    }
  }
});
check("the GT3's speed-sensitive pump gives no assist at speed; the F1's engine-driven one the same at any speed", () => {
  const gt3 = AMG_GT3_CONFIG.chassis.powerSteering;
  const f1 = F12026_CAR_CONFIG.chassis.powerSteering;
  assert.equal(driverRackTorqueNm(700, 100 / 3.6, gt3), 700);
  assert.ok(driverRackTorqueNm(700, 0, gt3) < 0.6 * 700);
  assert.equal(driverRackTorqueNm(500, 0, f1), driverRackTorqueNm(500, 80, f1));
});

console.log('Road texture');
check('a deterministic height of position, ≈ 0.5 mm RMS, that the patch smooths', () => {
  assert.equal(roadTextureHeightM(120.4, -85.2, 0.08), roadTextureHeightM(120.4, -85.2, 0.08));
  assert.ok(ROAD_TEXTURE_RMS_M > 3e-4 && ROAD_TEXTURE_RMS_M < 8e-4, `${ROAD_TEXTURE_RMS_M}`);
  const along = (a: number) => {
    const h: number[] = [];
    for (let z = 0; z < 500; z += 0.02) h.push(roadTextureHeightM(2, z, a));
    return sd(h);
  };
  assert.ok(along(0.1) < along(0), 'a longer patch averages more of it out');
  return `${(ROAD_TEXTURE_RMS_M * 1000).toFixed(2)} mm`;
});
for (const [name, config] of CARS) {
  check(`${name}: parked, nothing buzzes; at speed the rim shakes with the front tyres' loads`, () => {
    const parked = make(config);
    const still: number[] = [];
    for (let t = 0; t < 1; t += DT) {
      parked.step(DT, { throttle: 0, brake: 1, steer: 0 });
      if (t > 0.5) still.push(...parked.takeFfbSubframeSamples());
      else parked.takeFfbSubframeSamples();
    }
    const c = make(config, 200 / 3.6);
    let pedal = 0.3;
    const rim: number[] = [];
    const loads: number[][] = [];
    const dLoad: number[] = [];
    for (let t = 0; t < 2; t += 1 / 500) {
      pedal = THREE.MathUtils.clamp(pedal + (c.telemetry.speedKmh < 200 ? 0.02 : -0.02), 0, 1);
      c.step(1 / 500, { throttle: pedal, brake: 0, steer: 0 });
      const s = c.takeFfbSubframeSamples();
      if (t > 0.5) {
        const [L, R] = c.wheels;
        rim.push(s[s.length - 1] as number);
        loads.push([
          L.fx, R.fx, L.fy, R.fy, L.fz, R.fz, L.mzRack + L.mzTwistRack, R.mzRack + R.mzTwistRack, L.mx, R.mx, L.gyroSteerNm, R.gyroSteerNm,
          L.kerbHit.hitN, R.kerbHit.hitN,
        ]);
        dLoad.push(L.fz - R.fz);
      }
    }
    // Everything the rim does is the front tyres' loads at their levers, the wheels' gyroscopic torque and the kerb
    // strikes of their load hits (`kerb-hits.ts`; here the road's texture): a linear fit on them leaves nothing over
    const r2 = linearFitR2(rim, loads);
    assert.ok(sd(still) < 1e-4, `parked ${sd(still)}`);
    assert.ok(sd(rim) > 1e-3 && sd(dLoad) > 50, `rim ${sd(rim)}, load ${sd(dLoad)}`);
    assert.ok(r2 > 0.99, `R² ${r2}`);
    return `rim sd ${sd(rim).toFixed(4)}, front load difference sd ${sd(dLoad).toFixed(0)} N, R² on the tyre loads ${r2.toFixed(4)}`;
  });
}

console.log('Steering compliance');
check('the F1 gives way to lateral force too, far less than the bushed GT3', () => {
  const f1 = F12026_CAR_CONFIG.chassis.steerComplianceDegPerKN ?? 0;
  const gt3 = AMG_GT3_CONFIG.chassis.steerComplianceDegPerKN ?? 0;
  assert.ok(f1 > 0 && f1 < 0.5 * gt3, `${f1} vs ${gt3}`);
  const c = make(F12026_CAR_CONFIG, 200 / 3.6);
  for (let t = 0; t < 2; t += DT) c.step(DT, { throttle: 0.4, brake: 0, steer: -0.1 * Math.min(1, t) });
  const w = c.wheels[1];
  const perKn = (Math.abs(w.complianceRad) / D2R / Math.abs(w.fy)) * 1000;
  assert.ok(Math.abs(perKn - f1) < 0.01, `${perKn}`);
  return `${(Math.abs(w.complianceRad) / D2R).toFixed(2)}° at ${(Math.abs(w.fy) / 1000).toFixed(1)} kN`;
});

console.log('Steered kingpin geometry & rolling twist damping');
check('kingpinTrailM and kingpinScrubM stay unsteered at fixed bump so kingpinMomentNm does not rotate them twice', () => {
  for (const cfg of [F12026_CAR_CONFIG, AMG_GT3_CONFIG, PORSCHE_934_RSR_CONFIG, VW_SCIROCCO_CONFIG] as unknown as CarPhysicsConfig[]) {
    const f = cfg.suspensions.front;
    const hp = buildDoubleWishboneHardpoints(f.hardpoints, true, f.actuation, {
      geometry: f.actuation === 'pull_rod' ? 'f1' : 'gt3',
      staticCasterTrailM: cfg.chassis.ffbMechanicalTrailM ?? 0.012,
      rockerProgressivityPerM: f.rockerProgressivityPerM,
      isStrut: f.type === 'SuspensionType_Strut',
    });
    const R = cfg.tyreCompounds[cfg.compoundSlots.soft]!.front.radius;
    const k0 = solveCornerKinematics3D(hp, 0.015, 0, true, R);
    const kS = solveCornerKinematics3D(hp, 0.015, -12 * D2R, true, R);
    assert.ok(Math.abs(kS.kingpinTrailM - k0.kingpinTrailM) < 1e-12, `${cfg.screenName} trail changed with steer`);
    assert.ok(Math.abs(kS.kingpinScrubM - k0.kingpinScrubM) < 1e-12, `${cfg.screenName} scrub changed with steer`);
  }
  // Outside wheel Fy lever arm on Porsche 934 at 180° rim (10.7° road wheel) stays clearly positive (> 12 mm)
  const p = PORSCHE_934_RSR_CONFIG;
  const pHp = buildDoubleWishboneHardpoints(p.suspensions.front.hardpoints, true, p.suspensions.front.actuation, {
    geometry: 'gt3',
    staticCasterTrailM: p.chassis.ffbMechanicalTrailM ?? 0.012,
    rockerProgressivityPerM: p.suspensions.front.rockerProgressivityPerM,
    isStrut: true,
  });
  const R = p.tyreCompounds[p.compoundSlots.soft]!.front.radius;
  const k = solveCornerKinematics3D(pHp, 0, -10.7 * D2R, true, R);
  const ex = new THREE.Vector3(1, 0, 0);
  const ey = new THREE.Vector3(0, 1, 0);
  const ez = new THREE.Vector3(0, 0, 1);
  const st = k.wheelSteerRad;
  const fw = new THREE.Vector3(Math.sin(st), 0, Math.cos(st));
  const lw = new THREE.Vector3(Math.cos(st), 0, -Math.sin(st));
  const armMm = kingpinMomentNm(
    ex, ey, ez, ey, fw, lw, -1, st, R,
    { kpiRad: k.kpiRad, casterRad: k.casterRad, scrubRadiusM: k.kingpinScrubM, casterTrailM: k.kingpinTrailM },
    0, -1000, 0, 0, 0
  );
  assert.ok(armMm > 12, `934 outside Fy arm at 180° rim: ${armMm.toFixed(1)} mm`);
  return `934 outside Fy arm @180° rim = ${armMm.toFixed(1)} mm`;
});
check('parked twist hysteresis damping fades out once rolling, eliminating high-speed viscous spikes on the rack', () => {
  const c = new VehiclePhysics({ ground: flat, config: PORSCHE_934_RSR_CONFIG as never, airDensity: 1.225 });
  c.reset(0, 0, 0, 150 / 3.6);
  for (let i = 0; i < 10; i++) c.step(DT, { throttle: 0.2, brake: 0, steer: 0 });
  c.takeFfbSubframeSamples();
  // First 2 ms (500 Hz) subframe of a fast human flick (450°/s at the 1080° rim) at 150 km/h:
  // parked hysteresis damping (`PATCH_TWIST_DAMPING_S * twistRate`) would spike `mzTwist`, while `mzTwistRack` stays clean
  const h500 = 1 / 500;
  c.step(h500, { throttle: 0.2, brake: 0, steer: (450 / 540) * h500 });
  const maxTwistRack = Math.max(Math.abs(c.wheels[0].mzTwistRack), Math.abs(c.wheels[1].mzTwistRack));
  const maxTwistBody = Math.max(Math.abs(c.wheels[0].mzTwist), Math.abs(c.wheels[1].mzTwist));
  assert.ok(maxTwistRack < 5, `rack twist spike at 150 km/h: ${maxTwistRack.toFixed(1)} Nm`);
  assert.ok(maxTwistBody > 12 && maxTwistBody > 5 * maxTwistRack, `body mzTwist preserved (${maxTwistBody.toFixed(1)} vs rack ${maxTwistRack.toFixed(2)} Nm)`);
  return `150 km/h 450°/s flick (2 ms): rack ${maxTwistRack.toFixed(2)} Nm vs un-faded ${maxTwistBody.toFixed(1)} Nm`;
});

console.log(`\n${passed} checks passed`);
