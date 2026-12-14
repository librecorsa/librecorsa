/**
 * Keyboard steering (#64) and the keyboard / controller steering assist, as the game runs them: the assist settings
 * are built from the player's settings by `steeringAssistSettings`, as LibreCorsaSimulator builds them, and the keys
 * reach the cars the way the game sends them (`kbSteer`, with `padSteer` only when a controller is connected).
 *
 * On every vehicle model (AMG GT3, F1 2026 Rigid-Body, the 2026 Prototype on both engines, MTR 496R, Suzuki Liana), on
 * a flat pad (the Liana at its own, lower speeds):
 *
 * 1. D held for 3 s at a steady speed: the fronts stay near their peak slip on turn-in (first second) and when settled
 *    (last second), the car does not spin, and it corners at least as hard as the old open-loop keyboard steering did
 *    (d13b06a; the GT3 to within 1 %, the F1 cars, whose old steering scrubbed their fronts at 1.3–2.3× their peak, to
 *    within 7 %).
 * 2. Trail-braked turn-in: D and the brake held together: the fronts stay near their peak.
 * 3. A 90 ms tap on D at 200 km/h: a gentle nudge, and the car runs straight.
 * 4. D held, then let go: the car straightens itself (yaw rate and body slip back near zero).
 * 5. A D → A flick at 180 km/h: no spin.
 * 6. The tuning of the device that steers: a keyboard-only player is steered by the keyboard tuning with the keys
 *    released as much as held (whatever the controller's), a pad player by the controller's (whatever the keyboard's),
 *    and a keyboard player with a pad plugged in keeps the keyboard's until the stick moves.
 * 7. The self-steer the assist applies is the curve the setup screens draw (`selfSteerDeg`), capped at the car's lock.
 * 9. The player's Steering return reaches the whole return to centre (a quicker or slower let-go shows), and neither
 *    end spins a car on a D → A flick.
 * 8. The keyboard pedal help (ABS / traction control off) follows the tyres only while its key is held; the controller's
 *    brake trigger cue backs off at the same slip margin.
 *
 * Usage: npx tsx scripts/verify/verify-keyboard-steer.ts
 */
import { F1Physics2026 } from '../../src/lib/f1-physics-2026';
import { KeyboardPedalAssist } from '../../src/lib/input/keyboard-pedals';
import { DEFAULT_KEYBOARD_STEER, KB_HIGH_SPEED_MS, KB_LOW_SPEED_MS, keyboardRampScales, keyboardSteerSpeedRate, NEUTRAL_KEYBOARD_STEER } from '../../src/lib/input/keyboard-steer';
import { DEFAULT_PLAYER_SETTINGS, KEYBOARD_FEEL_FIELDS, parsePlayerSettings, type KeyboardTuning, type PadTuning } from '../../src/lib/settings/player-settings';
import { NISSAN_R32_SIM_PROFILE } from '../../src/lib/sim/classic/NissanR32Sim';
import { compoundData, compoundForSlot, F12026_CAR_CONFIG, type CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { AMG_GT3_CONFIG } from '../../src/lib/sim/gt3/AmgGt3Config';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { createLc26Sim } from '../../src/lib/sim/f12026-car/Lc26Sim';
import { createMtr496rSim } from '../../src/lib/sim/proto/Mtr496rSim';
import { createSuzukiLianaSim } from '../../src/lib/sim/road/SuzukiLianaSim';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import {
  deviceAssistTuning,
  SteeringAssist,
  type SteeringAssistCarState,
  steeringAssistSettings,
  type SteeringAssistSettings,
  selfSteerDeg,
} from '../../src/lib/sim/steering-assist';
import { LC26_TYRES } from '../../src/lib/sim/lc26-data';
import type { ControlInputs } from '../../src/types/f1';
import { createFlatTestTrack } from '../lib/flat-track';

const DT = 1 / 120;
const G = 9.81;
const RAD2DEG = 180 / Math.PI;
const pad = createFlatTestTrack(30_000, 3000);

/**
 * Throttle that holds a speed, P + I as `lib/handling-tests.ts` holds it. Integral alone (as it was) wound the pedal
 * up while the car slowed through the turn-in and was still near 0.9 when the speed came back: on the merged tyre and
 * drivetrain model that is a power slide in the F1 at 70 km/h, and the assist then steered the fronts off their peak
 */
function speedHold(vT: number) {
  let integ = 0.3;
  return (vx: number) => {
    const e = vT - vx;
    integ = Math.max(0, Math.min(1, integ + 0.4 * e * DT));
    return Math.max(0, Math.min(1, integ + 0.6 * e));
  };
}

/** The assist as the game sets it up for the player's settings */
const gameAssist = (padTuning: PadTuning = DEFAULT_PLAYER_SETTINGS.padTuning, keyboardTuning: KeyboardTuning = DEFAULT_PLAYER_SETTINGS.keyboardTuning) =>
  steeringAssistSettings(padTuning, keyboardTuning);

interface CarCase {
  name: string;
  make: () => SimulatorCar;
  /** Front peak slip angle from the tyre data (deg) */
  peakDeg: (c: SimulatorCar) => number;
  /** Least the fronts' settled slip may be, as a share of their peak, with a key held */
  minSettledSlip: number;
  /** Speeds of the cases (km/h); absent: an F1 car's or a GT3's */
  speeds?: CaseSpeeds;
  /** Most the fronts' slip may be over their peak (turn-in, settled) and the most body slip (deg); absent: STRICT */
  bounds?: CaseBounds;
}

interface CaseBounds {
  turnInSlip: number;
  settledSlip: number;
  betaDeg: number;
}

const STRICT: CaseBounds = { turnInSlip: 1.1, settledSlip: 1.05, betaDeg: 8 };

interface CaseSpeeds {
  held: number[];
  trail: number[];
  tap: number;
  release: number;
  flick: number;
}

const RACE_SPEEDS: CaseSpeeds = { held: [70, 110, 150, 190], trail: [120, 180], tap: 200, release: 150, flick: 180 };

const rigidBodyPeak = (config: CarPhysicsConfig) => (c: SimulatorCar) =>
  compoundData(config, compoundForSlot(config.compoundSlots, c.tireCompound)).modelData.friction_limit_angle || 7;
/** The front peak slip of a rigid-body car's own config (a profile's, not a fixed one) */
const ownPeak = (c: SimulatorCar) => rigidBodyPeak((c as F12026CarSim).profile.config)(c);

const CARS: CarCase[] = [
  {
    name: 'AMG GT3',
    make: () => createAmgGt3Sim(pad),
    peakDeg: rigidBodyPeak(AMG_GT3_CONFIG),
    // Default targetSlip is 0.85 (capped at 0.88) to leave peak-slip headroom for direct steering; V3 overturning
    // moment Mx unloads the inside front at 70 km/h so settled slip sits around 0.81× (0.86–0.87× at 110–190 km/h).
    minSettledSlip: 0.78,
    // Its slicks have less braking grip since they were fitted to the reference laps' stops, so trail-braking from
    // 180 km/h on a held key the brake uses more of the fronts' grip and they reach 1.13× their peak slip angle (1.11×
    // with the assist's old 1.5 grip figure): the assist's slip target leaves no room for the braking share. Taking
    // that share off the target for every car cut the other cars' trail-braked steering by up to three quarters, so the
    // GT3's turn-in bound is 1.13×
    bounds: { ...STRICT, turnInSlip: 1.13 },
  },
  {
    name: 'F1 2026 Rigid-Body',
    make: () => new F12026CarSim(pad),
    peakDeg: rigidBodyPeak(F12026_CAR_CONFIG),
    minSettledSlip: 0.76,
  },
  {
    name: 'F1 2026 Prototype',
    make: () => new F1Physics2026(pad),
    peakDeg: (c) => LC26_TYRES[c.tireCompound].front.frictionLimitAngleDeg,
    minSettledSlip: 0.76,
  },
  {
    // The 2026 Prototype as players drive it (on the rigid-body engine)
    name: 'Prototype (RB)',
    make: () => createLc26Sim(pad),
    peakDeg: ownPeak,
    minSettledSlip: 0.76,
  },
  {
    name: 'MTR 496R',
    make: () => createMtr496rSim(pad),
    peakDeg: ownPeak,
    minSettledSlip: 0.76,
  },
  {
    // A 1.6 L road car tops out near 180 km/h and cannot hold 150 in a corner
    name: 'Suzuki Liana',
    make: () => createSuzukiLianaSim(pad),
    peakDeg: ownPeak,
    minSettledSlip: 0.76,
    speeds: { held: [50, 70, 90, 110], trail: [80, 110], tap: 130, release: 100, flick: 110 },
    // Its street tyres corner near the data's peak slip with a key held (their grip curve is flat past the peak) and,
    // resting on its design ride heights, it slides to ≈10.3° trail-braking from 110 km/h with the 0.85 slip target
    bounds: { turnInSlip: 1.14, settledSlip: 1.1, betaDeg: 10.6 },
  },
];

/** The keys as a driver presses them: −1 left, 0 none, +1 right, and the brake key */
type Keys = (t: number) => { dir: number; brake?: number };

interface Run {
  /** Fronts' slip over their peak: the largest in the first second, the mean of the last second */
  turnInSlip: number;
  settledSlip: number;
  /** Mean lateral g over the last second, largest lateral g of the run */
  latG: number;
  peakLatG: number;
  maxBetaDeg: number;
  /** Final yaw rate (rad/s) and body slip (deg) */
  endYaw: number;
  endBetaDeg: number;
  /** Steering every frame (−1..1) */
  steer: number[];
}

/** A car on the pad at `kmh` with the game's assist settings (or `assist`) and TC / ABS at Semi-pro */
function placed(cc: CarCase, kmh: number, assist: SteeringAssistSettings = gameAssist()): SimulatorCar {
  const c = cc.make();
  c.assistPreset = 'semi_pro';
  c.steeringAssist.settings = assist;
  c.teleportToDistance(1500, kmh / 3.6);
  // Settle driving straight
  for (let t = 0; t < 1.5; t += DT) c.step(DT, { throttle: 0.3, analogSteer: 0 });
  return c;
}

/**
 * Drive `seconds` with `keys`, holding the speed unless braking. `steering` turns the keys into the car's steering
 * inputs (default: a keyboard-only player's)
 */
function drive(
  cc: CarCase,
  kmh: number,
  seconds: number,
  keys: Keys,
  opts: { holdSpeed?: boolean; assist?: SteeringAssistSettings; steering?: (dir: number) => Partial<ControlInputs> } = {}
): Run {
  const { holdSpeed = true, steering = (dir) => ({ kbSteer: dir }) } = opts;
  const c = placed(cc, kmh, opts.assist);
  const peakRad = cc.peakDeg(c) / RAD2DEG;
  const hold = speedHold(kmh / 3.6);
  let thr = 0.3;
  let turnIn = 0, settled = 0, nSettled = 0, ay = 0, peakAy = 0, maxBeta = 0;
  const steer: number[] = [];
  for (let t = 0; t < seconds; t += DT) {
    const k = keys(t);
    const brake = k.brake ?? 0;
    if (holdSpeed && brake === 0) thr = hold(c.vxMs);
    const throttle = brake > 0 ? 0 : holdSpeed ? thr : 0.3;
    c.step(DT, { throttle, brake, ...steering(k.dir) });
    steer.push(c.steerAngleNorm);
    const sa = c.telemetry.wheelSlipAnglesDeg;
    const front = Math.max(Math.abs(sa[0]), Math.abs(sa[1])) / RAD2DEG / peakRad;
    const lat = Math.abs(c.vxMs * c.yawRateRadS) / G;
    peakAy = Math.max(peakAy, lat);
    maxBeta = Math.max(maxBeta, Math.abs(Math.atan2(c.vyMs, Math.max(1, c.vxMs))) * RAD2DEG);
    if (t < 1) turnIn = Math.max(turnIn, front);
    if (t > seconds - 1) {
      settled += front;
      ay += lat;
      nSettled++;
    }
  }
  return {
    turnInSlip: turnIn,
    settledSlip: settled / nSettled,
    latG: ay / nSettled,
    peakLatG: peakAy,
    maxBetaDeg: maxBeta,
    endYaw: c.yawRateRadS,
    endBetaDeg: Math.atan2(c.vyMs, Math.max(1, c.vxMs)) * RAD2DEG,
    steer,
  };
}

/**
 * Lateral g with the fronts held near their peak slip by a wheel (`analogSteer`, an integral loop on the slip):
 * what the car itself corners at, so the keyboard case is measured against the car rather than fixed numbers
 */
function wheelLatG(cc: CarCase, kmh: number, seconds = 4): number {
  const c = placed(cc, kmh);
  const peakRad = cc.peakDeg(c) / RAD2DEG;
  const vT = kmh / 3.6;
  const hold = speedHold(vT);
  let thr = 0.3;
  let steer = 0;
  let ay = 0;
  let n = 0;
  for (let t = 0; t < seconds; t += DT) {
    thr = hold(c.vxMs);
    c.step(DT, { throttle: thr, brake: 0, analogSteer: steer });
    const sa = c.telemetry.wheelSlipAnglesDeg;
    const front = Math.max(Math.abs(sa[0]), Math.abs(sa[1])) / RAD2DEG / peakRad;
    steer = Math.max(0, Math.min(1, steer + (0.95 - front) * 0.6 * DT));
    if (t > seconds - 1) {
      ay += Math.abs(c.vxMs * c.yawRateRadS) / G;
      n++;
    }
  }
  return ay / n;
}

/** Largest frame-by-frame difference of two steering traces */
const traceDiff = (a: readonly number[], b: readonly number[]) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);

let failed = 0;
const check = (ok: boolean, line: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${line}`);
};
const f2 = (v: number) => v.toFixed(2);

/** Keyboard and controller tunings far apart, so each device's shows in the steering */
const SOFT = { selfSteerStrength: 0, dampingStrength: 0, speedSensitivity: 0, slipLimitMargin: -0.2, maxSelfSteerAngleDeg: 5 };
const FIRM = { selfSteerStrength: 1, dampingStrength: 1, speedSensitivity: 1, slipLimitMargin: 0.1, maxSelfSteerAngleDeg: 30 };
const padTuning = (t: typeof SOFT): PadTuning => ({ ...DEFAULT_PLAYER_SETTINGS.padTuning, ...t });
const kbTuning = (t: typeof SOFT): KeyboardTuning => ({ ...DEFAULT_PLAYER_SETTINGS.keyboardTuning, ...t });

const ONLY = process.env.CARS?.split(',');
for (const cc of CARS.filter((c) => !ONLY || ONLY.some((o) => c.name.includes(o)))) {
  const name = cc.name.padEnd(17);
  const sp = cc.speeds ?? RACE_SPEEDS;
  const b = cc.bounds ?? STRICT;
  // 1. Held key
  sp.held.forEach((kmh) => {
    const n = drive(cc, kmh, 3, () => ({ dir: 1 }));
    const minG = 0.9 * wheelLatG(cc, kmh);
    check(
      n.turnInSlip <= b.turnInSlip &&
        n.settledSlip >= cc.minSettledSlip &&
        n.settledSlip <= b.settledSlip &&
        n.maxBetaDeg < b.betaDeg &&
        n.latG >= minG,
      `${name} D held at ${String(kmh).padStart(3)} km/h: fronts ${f2(n.turnInSlip)}× their peak slip on turn-in, ` +
        `${f2(n.settledSlip)}× settled; ${f2(n.latG)} g (at least ${f2(minG)}); body slip ${n.maxBetaDeg.toFixed(1)}°`
    );
  });
  // 2. Trail-braked turn-in
  for (const kmh of sp.trail) {
    const n = drive(cc, kmh, 1.2, (t) => ({ dir: 1, brake: t < 1.2 ? 0.6 : 0 }), { holdSpeed: false });
    check(
      n.turnInSlip <= b.turnInSlip && n.maxBetaDeg < b.betaDeg,
      `${name} D + brake from ${kmh} km/h: fronts at ${f2(n.turnInSlip)}× their peak slip, body slip ${n.maxBetaDeg.toFixed(1)}°`
    );
  }
  // 3. Tap
  {
    const n = drive(cc, sp.tap, 2.5, (t) => ({ dir: t < 0.09 ? 1 : 0 }));
    check(
      n.peakLatG <= 0.9 && Math.abs(n.endYaw) < 0.03,
      `${name} 90 ms tap at ${sp.tap} km/h: peak ${f2(n.peakLatG)} g, final yaw ${(n.endYaw * RAD2DEG).toFixed(2)}°/s`
    );
  }
  // 4. Release
  {
    const n = drive(cc, sp.release, 4, (t) => ({ dir: t < 1.5 ? 1 : 0 }));
    check(
      Math.abs(n.endYaw) < 0.05 && Math.abs(n.endBetaDeg) < 2,
      `${name} D held 1.5 s at ${sp.release} km/h then let go: straightens (yaw ${(n.endYaw * RAD2DEG).toFixed(2)}°/s, body slip ${n.endBetaDeg.toFixed(2)}°)`
    );
  }
  // 5. Flick
  {
    const n = drive(cc, sp.flick, 3, (t) => ({ dir: t < 0.4 ? 1 : t < 0.8 ? -1 : 0 }));
    check(
      n.maxBetaDeg < 8 && Math.abs(n.endYaw) < 0.05,
      `${name} D → A flick at ${sp.flick} km/h: max body slip ${n.maxBetaDeg.toFixed(1)}°, final yaw ${(n.endYaw * RAD2DEG).toFixed(2)}°/s`
    );
  }
  // 9. Steering return, at its ends: how long the steering takes to fall under 10 % once the key is let go, and the
  // flick (which passes through centre at the return pace)
  {
    const releaseMs = (steerReturnS: number) => {
      const assist = gameAssist(DEFAULT_PLAYER_SETTINGS.padTuning, { ...DEFAULT_PLAYER_SETTINGS.keyboardTuning, steerReturnS });
      const n = drive(cc, sp.release, 4, (t) => ({ dir: t < 1.5 ? 1 : 0 }), { assist });
      const i0 = Math.round(1.5 / DT);
      const held = n.steer[i0 - 1];
      return n.steer.slice(i0).findIndex((v) => Math.abs(v) < 0.1 * Math.abs(held)) * DT * 1000;
    };
    const flick = (steerReturnS: number) =>
      drive(cc, sp.flick, 3, (t) => ({ dir: t < 0.4 ? 1 : t < 0.8 ? -1 : 0 }), {
        assist: gameAssist(DEFAULT_PLAYER_SETTINGS.padTuning, { ...DEFAULT_PLAYER_SETTINGS.keyboardTuning, steerReturnS }),
      });
    const [quick, base, slow] = [0.05, DEFAULT_PLAYER_SETTINGS.keyboardTuning.steerReturnS, 1].map(releaseMs);
    const [fQuick, fSlow] = [0.05, 1].map(flick);
    check(
      quick > 0 &&
        quick < 0.75 * base &&
        slow > 1.5 * base &&
        fQuick.maxBetaDeg < b.betaDeg &&
        fSlow.maxBetaDeg < b.betaDeg &&
        Math.abs(fQuick.endYaw) < 0.05 &&
        Math.abs(fSlow.endYaw) < 0.05,
      `${name} Steering return: let go at ${sp.release} km/h, under 10 % in ${quick.toFixed(0)} ms at 50 ms, ` +
        `${base.toFixed(0)} ms at the default, ${slow.toFixed(0)} ms at 1 s; flick body slip ` +
        `${fQuick.maxBetaDeg.toFixed(1)}° / ${fSlow.maxBetaDeg.toFixed(1)}° at the two ends`
    );
  }
  // 6. The tuning of the device that steers. A held key, then 2.5 s with it released: the run's steering must not
  // depend on the other device's tuning at all
  {
    const keys: Keys = (t) => ({ dir: t < 1.5 ? 1 : 0 });
    const run = (pad: typeof SOFT, kb: typeof SOFT, steering: (dir: number) => Partial<ControlInputs>) =>
      drive(cc, sp.release, 4, keys, { assist: gameAssist(padTuning(pad), kbTuning(kb)), steering }).steer;
    const keyboardOnly = (dir: number) => ({ kbSteer: dir });
    const keysWithPad = (dir: number) => ({ kbSteer: dir, padSteer: 0 });
    const kbOnly = traceDiff(run(SOFT, FIRM, keyboardOnly), run(FIRM, FIRM, keyboardOnly));
    const kbWithPad = traceDiff(run(SOFT, FIRM, keysWithPad), run(FIRM, FIRM, keysWithPad));
    // The keyboard's own tuning does show: the same run with a soft keyboard tuning steers differently
    const kbMatters = traceDiff(run(FIRM, SOFT, keyboardOnly), run(FIRM, FIRM, keyboardOnly));
    // A pad player's stick (held right, then centred) under the controller's tuning, whatever the keyboard's
    const stick = (dir: number) => ({ kbSteer: 0, padSteer: dir });
    const padOnly = traceDiff(run(FIRM, SOFT, stick), run(FIRM, FIRM, stick));
    check(
      kbOnly < 1e-9 && kbWithPad < 1e-9 && kbMatters > 0.01 && padOnly < 1e-9,
      `${name} each device steers with its own tuning: keyboard-only ${kbOnly.toExponential(1)}, keys with a pad ` +
        `plugged in ${kbWithPad.toExponential(1)}, pad ${padOnly.toExponential(1)} off from the run with the other ` +
        `device's tuning changed (the keyboard's own tuning moves it by ${f2(kbMatters)})`
    );
  }
  // 7. The assist's self-steer in a slide is the setup screens' curve, at this car's lock
  {
    const c = cc.make();
    const lockDeg = c.maxSteerAngleRad * RAD2DEG;
    const settledSelfSteer = (maxSelfSteerAngleDeg: number, rearDeg: number) => {
      const tuning = { ...kbTuning(FIRM), maxSelfSteerAngleDeg };
      const a = new SteeringAssist(gameAssist(DEFAULT_PLAYER_SETTINGS.padTuning, tuning));
      const vx = 30;
      // Sliding with no yaw rate (no yaw damping), the rear axle travelling `rearDeg` to the right
      const state: SteeringAssistCarState = {
        vxMs: vx,
        vyMs: -vx * Math.tan(rearDeg / RAD2DEG),
        yawRateRadS: 0,
        cgToFrontAxleM: c.wheelbaseM / 2,
        cgToRearAxleM: c.wheelbaseM / 2,
        wheelbaseM: c.wheelbaseM,
        maxSteerAngleRad: c.maxSteerAngleRad,
        frontPeakSlipRad: 0.1,
        brake: 0,
        maxLateralAccel: 15,
      };
      let out = 0;
      for (let i = 0; i < 600; i++) out = a.steer({ kbSteer: 0, steerLeft: 0, steerRight: 0, brake: 0 }, true, () => state, DT);
      const curve = selfSteerDeg(rearDeg, deviceAssistTuning(tuning, 'keyboard'), lockDeg);
      return { appliedDeg: out * lockDeg, curveDeg: curve };
    };
    const capped = settledSelfSteer(8, 60);
    const full = settledSelfSteer(30, 60);
    // The slider stops at 30°: a car with more lock than that (the Liana's 36°) is capped there
    const fullCapDeg = Math.min(lockDeg, 30);
    const small = settledSelfSteer(30, 6);
    check(
      Math.abs(capped.appliedDeg - capped.curveDeg) < 0.05 &&
        Math.abs(capped.curveDeg - 8) < 0.05 &&
        Math.abs(full.appliedDeg - full.curveDeg) < 0.05 &&
        full.curveDeg <= fullCapDeg + 1e-9 &&
        full.curveDeg > fullCapDeg - 0.05 &&
        Math.abs(small.appliedDeg - small.curveDeg) < 0.05,
      `${name} self-steer in a 60° slide: ${capped.appliedDeg.toFixed(2)}° with an 8° cap (curve ${capped.curveDeg.toFixed(2)}°), ` +
        `${full.appliedDeg.toFixed(2)}° with a 30° cap (the car's lock ${lockDeg.toFixed(1)}°; curve ` +
        `${full.curveDeg.toFixed(2)}°); a 6° slide ${small.appliedDeg.toFixed(2)}° (curve ${small.curveDeg.toFixed(2)}°)`
    );
  }
}

// 8. Keyboard pedal help (ABS / traction control off), as the game calls it: the key's held flag and pedal, the tyres'
// slip, the player's strength
{
  const strength = DEFAULT_PLAYER_SETTINGS.keyboardTuning.pedalAssistStrength;
  const help = new KeyboardPedalAssist();
  // A second of cornering at 0.95 slip with the brake key up, then the first press
  for (let t = 0; t < 1; t += DT) help.brakeScale(false, 0, 0.95, DT, true, strength);
  const firstPress = help.brakeScale(true, 0.05, 0.95, DT, true, strength);
  // Held past the grip: eased; back under it: recovers
  let minBrake = 1;
  for (let t = 0; t < 0.5; t += DT) minBrake = Math.min(minBrake, help.brakeScale(true, 1, Math.min(1.3, 0.6 + t * 2), DT, true, strength));
  // Let go while eased: the scale holds while the pedal falls back, then is 1 once it is up
  const onRelease = help.brakeScale(false, 0.6, 1.3, DT, true, strength);
  const released = help.brakeScale(false, 0, 1.3, DT, true, strength);
  let recovered = 0;
  for (let t = 0; t < 1; t += DT) recovered = help.brakeScale(true, 1, 0.4, DT, true, strength);
  const absOn = help.brakeScale(true, 1, 1.5, DT, false, strength);
  // Throttle: a second of wheelspin with the key up, then the first press; then held in wheelspin
  for (let t = 0; t < 1; t += DT) help.throttleScale(false, 0, 1.6, 30, DT, true, strength);
  const firstThrottle = help.throttleScale(true, 0.05, 1.6, 30, DT, true, strength);
  let minThrottle = 1;
  for (let t = 0; t < 0.5; t += DT) minThrottle = Math.min(minThrottle, help.throttleScale(true, 1, 1.6, 30, DT, true, strength));
  check(
    firstPress > 0.9 &&
      minBrake < 0.6 &&
      minBrake >= 0.3 &&
      Math.abs(onRelease - minBrake) < 0.2 &&
      onRelease < 1 &&
      released === 1 &&
      recovered > 0.99 &&
      absOn === 1 &&
      firstThrottle > 0.8 &&
      minThrottle < 0.9 &&
      minThrottle >= 0.55,
    `Keyboard pedal help: first brake press after a second of cornering with the key up ${f2(firstPress)}; held past ` +
      `the grip eased to ${f2(minBrake)}, ${f2(onRelease)} while the released pedal falls, ${released} once it is up, ` +
      `${f2(recovered)} back under the grip; ${absOn} with ABS on; throttle ${f2(firstThrottle)} on the first press ` +
      `after wheelspin with the key up, eased to ${f2(minThrottle)} held in wheelspin`
  );
}

// 10. A car without a keyboard curve of its own (the R32 JTCC: the classics and the karts have none) steers in on the
// default curve, slower at speed and quicker back to centre, not on the base ramp at every speed
{
  const own: CarCase = { name: 'R32 JTCC', make: () => new F12026CarSim(pad, null, NISSAN_R32_SIM_PROFILE), peakDeg: ownPeak, minSettledSlip: 0.7 };
  const base: CarCase = { ...own, make: () => new F12026CarSim(pad, null, { ...NISSAN_R32_SIM_PROFILE, keyboardSteer: NEUTRAL_KEYBOARD_STEER }) };
  const lo = keyboardSteerSpeedRate(DEFAULT_KEYBOARD_STEER, KB_LOW_SPEED_MS);
  const hi = keyboardSteerSpeedRate(DEFAULT_KEYBOARD_STEER, KB_HIGH_SPEED_MS);
  const mid = keyboardSteerSpeedRate(DEFAULT_KEYBOARD_STEER, 130 / 3.6);
  check(
    NISSAN_R32_SIM_PROFILE.keyboardSteer === undefined && lo === 1.18 && hi === 0.78 && mid < lo && mid > hi && DEFAULT_KEYBOARD_STEER.returnRate === 1.1,
    `Default keyboard curve: steer-in ${f2(lo)}× the base ramp at 60 km/h, ${f2(mid)}× at 130, ${f2(hi)}× at 200; return ${f2(DEFAULT_KEYBOARD_STEER.returnRate)}×`
  );
  const tap = (cc: CarCase) => drive(cc, 200, 2.5, (t) => ({ dir: t < 0.09 ? 1 : 0 }));
  const [tOwn, tBase] = [tap(own), tap(base)];
  // How long the steering takes to reach half of what a held key settles at, and to fall under 10 % once it is let go
  const ramp = (cc: CarCase, kmh: number) => {
    const n = drive(cc, kmh, 4, (t) => ({ dir: t < 2 ? 1 : 0 }));
    const i0 = Math.round(2 / DT);
    const held = Math.abs(n.steer[i0 - 1]);
    return { inMs: n.steer.findIndex((v) => Math.abs(v) >= 0.5 * held) * DT * 1000, outMs: n.steer.slice(i0).findIndex((v) => Math.abs(v) < 0.1 * held) * DT * 1000 };
  };
  const [fastOwn, fastBase, slowOwn, slowBase] = [ramp(own, 190), ramp(base, 190), ramp(own, 70), ramp(base, 70)];
  check(
    tOwn.peakLatG < 0.9 * tBase.peakLatG && fastOwn.inMs > 1.1 * fastBase.inMs && slowOwn.inMs < slowBase.inMs && fastOwn.outMs < fastBase.outMs && slowOwn.outMs < slowBase.outMs,
    `R32 JTCC (no curve of its own) against the base ramp: a 90 ms tap at 200 km/h ${f2(tOwn.peakLatG)} g (${f2(tBase.peakLatG)}); half the held steering in ` +
      `${fastOwn.inMs.toFixed(0)} ms at 190 km/h (${fastBase.inMs.toFixed(0)}), ${slowOwn.inMs.toFixed(0)} ms at 70 (${slowBase.inMs.toFixed(0)}); let go, under 10 % in ` +
      `${fastOwn.outMs.toFixed(0)} ms at 190 (${fastBase.outMs.toFixed(0)}), ${slowOwn.outMs.toFixed(0)} ms at 70 (${slowBase.outMs.toFixed(0)})`
  );
  for (const kmh of [70, 150]) {
    const n = drive(own, kmh, 3, () => ({ dir: 1 }));
    const minG = 0.9 * wheelLatG(own, kmh);
    check(n.latG >= minG && n.maxBetaDeg < STRICT.betaDeg, `R32 JTCC          D held at ${String(kmh).padStart(3)} km/h on the default curve: ${f2(n.latG)} g (at least ${f2(minG)}), body slip ${n.maxBetaDeg.toFixed(1)}°`);
  }
}

// 11. The player's steering sensitivity (Keyboard feel): the setting, and what it does to a tap and to a held key
{
  const read = (v: unknown) => parsePlayerSettings({ keyboardTuning: { steerSensitivity: v } }).keyboardTuning.steerSensitivity;
  check(
    DEFAULT_PLAYER_SETTINGS.keyboardTuning.steerSensitivity === 1 && parsePlayerSettings(undefined).keyboardTuning.steerSensitivity === 1 && read(0.7) === 0.7 && read(0.1) === 0.5 && read(9) === 1.5 && read('x') === 1 &&
      (KEYBOARD_FEEL_FIELDS as readonly string[]).includes('steerSensitivity') && keyboardRampScales(0.22, 0.14).sensitivity === 1 && keyboardRampScales(0.22, 0.14, 3).sensitivity === 1.5 && keyboardRampScales(0.22, 0.14, NaN).sensitivity === 1,
    `Steering sensitivity setting: 1 by default and in an old save, kept in 0.5–1.5 (0.1 → ${read(0.1)}, 9 → ${read(9)}), reset with the Keyboard feel card`
  );
  const cc = CARS[0];
  const b = cc.bounds ?? STRICT;
  const withSens = (steerSensitivity: number) => gameAssist(DEFAULT_PLAYER_SETTINGS.padTuning, { ...DEFAULT_PLAYER_SETTINGS.keyboardTuning, steerSensitivity });
  const tap = (s: number) => drive(cc, 200, 2.5, (t) => ({ dir: t < 0.09 ? 1 : 0 }), { assist: withSens(s) }).peakLatG;
  const [tLow, tDef, tHigh] = [0.5, 1, 1.5].map(tap);
  const held = (s: number) => drive(cc, 110, 3, () => ({ dir: 1 }), { assist: withSens(s) });
  const [hLow, hDef, hHigh] = [0.5, 1, 1.5].map(held);
  const halfMs = (n: Run) => n.steer.findIndex((v) => Math.abs(v) >= 0.5 * Math.abs(n.steer[n.steer.length - 1])) * DT * 1000;
  const minG = 0.9 * wheelLatG(cc, 110);
  const same = traceDiff(hDef.steer, drive(cc, 110, 3, () => ({ dir: 1 })).steer);
  check(
    tLow < 0.8 * tDef && tHigh > 1.1 * tDef && halfMs(hLow) > 1.3 * halfMs(hDef) && halfMs(hHigh) < 0.9 * halfMs(hDef) && same < 1e-12 &&
      [hLow, hDef, hHigh].every((n) => n.latG >= minG && n.turnInSlip <= b.turnInSlip && n.maxBetaDeg < b.betaDeg),
    `${cc.name} steering sensitivity 0.5 / 1 / 1.5: a 90 ms tap at 200 km/h ${f2(tLow)} / ${f2(tDef)} / ${f2(tHigh)} g; D held at 110 km/h, half its steering in ` +
      `${halfMs(hLow).toFixed(0)} / ${halfMs(hDef).toFixed(0)} / ${halfMs(hHigh).toFixed(0)} ms, ${f2(hLow.latG)} / ${f2(hDef.latG)} / ${f2(hHigh.latG)} g settled (at least ${f2(minG)}), fronts ` +
      `${f2(hLow.turnInSlip)} / ${f2(hDef.turnInSlip)} / ${f2(hHigh.turnInSlip)}× their peak slip on turn-in`
  );
}

console.log(failed ? `${failed} case(s) failed.` : 'Keyboard steering holds every car at its grip, gently, and lets it straighten.');
process.exit(failed ? 1 : 0);
