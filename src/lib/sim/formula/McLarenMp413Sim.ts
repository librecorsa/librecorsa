/**
 * The McLaren MP4-13 in the simulator: the f12026-car adapter (`F12026CarSim`) driving `MCLAREN_MP4_13_CONFIG`. No
 * ERS, DRS or push mode. The data has no ABS and no traction control (the 1998 cars raced without either), so pro
 * drives without them; semi-pro adds a light TC and ABS, and assisted tightens both.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { OPEN_WHEEL_KEYBOARD_STEER } from '@/lib/input/keyboard-steer';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { MCLAREN_MP4_13_CONFIG, MCLAREN_MP4_13_ELECTRONICS as E } from './McLarenMp413Config';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, gearbox and tyre sounds, ported from the mod's sound bank */
export const MCLAREN_MP4_13_SOUND: CarSoundSource = {
  id: 'mclaren-mp4-13',
  assetDir: '/cars/mclaren-mp4-13/audio/',
  limiterRpm: MCLAREN_MP4_13_CONFIG.gearbox.gears.redline_rpm,
  // An open cockpit, as the F1 2007's
  windGain: 0.3,
};

const C = MCLAREN_MP4_13_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The brake torque that reaches the road while the car slows: the wheels' spin (ANGULAR_INERTIA 1.2 / 1.3 kg·m²) and
 * the engine's through third gear (INERTIA 0.06) slow with it, so only this share of the 3600 Nm decelerates the car
 * [spec, derived]
 */
const rotatingKg =
  (2 * C.chassis.wheelInertiaFront + 2 * C.chassis.wheelInertiaRear) / tyreRadius('rear') ** 2 +
  C.engine.inertia * ((C.gearbox.ratios[2] * C.gearbox.finalDrive) / tyreRadius('rear')) ** 2;
const BRAKE_SHARE = C.chassis.totalMassKg / (C.chassis.totalMassKg + rotatingKg);

/** The air the planning model is stated in, as the other cars' (Rwanda, ≈ 1400 m) */
const PLAN_AIR = 1.06;

/**
 * The MP4-13's planning model for its lap-time line, braking zones, braking urgency and HUD target speed, measured on
 * its own physics (`scripts/ai/measure-ggv.ts` and the car held at speed on the flat, warm Softs, the garage's 37 kg of
 * fuel, the wings on 18 / 18). At sea level it carries 1.52 N of downforce per (m/s)² at 54 km/h, rising to 1.85 at
 * 306 km/h as the floor nears the road, 55-58 % of it on the rear, and 0.614 N of drag. It corners at 1.60 g at 54 km/h
 * and 4.30 g at 306: its grip falls little with load (DY1 −0.04 per 2 kN), so a μ of 1.5 with a load exponent of 0.2
 * stays under every speed's limit. It brakes at 1.56-1.91 g up to 126 km/h on its ABS (the data's 55 % front bias on
 * 43 % of the weight leaves the rears doing less) and 4.03 g at 306, drag included: a braking μ of 1.3 never plans a
 * stop shorter than it makes
 */
export const MCLAREN_MP4_13_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg + 37,
  downforceCoef: (PLAN_AIR / 1.225) * 1.84,
  dragCoef: (PLAN_AIR / 1.225) * 0.614,
  rearDownforceShare: 0.56,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.5,
  muLong: 1.3,
  muLoadExp: 0.2,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')) *
    BRAKE_SHARE,
  // Peak crank power (the curve is kW) through the driveline: ≈ 498 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Sixth at the 17 000 rpm limiter, ≈ 354 km/h; on the balanced wings power and drag stop it at ≈ 321 km/h in
  // sea-level air (333 on the low-downforce package), so this cap seldom binds
  vMaxMs: 98,
};

export const MCLAREN_MP4_13_SIM_PROFILE: CarSimProfile = {
  id: 'mclaren-mp4-13',
  config: MCLAREN_MP4_13_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  // No DRS or push-to-pass in 1998
  defaultOvertakingRules: 'none',
  // [spec setup.ini PRESSURE_*: 14–29 psi cold], camber [spec CAMBER_*: front −4.1 to 0°, rear −2.1 to 0°]
  coldPsiRange: [14, 29],
  frontCamberRange: [-4.1, 0],
  rearCamberRange: [-2.1, 0],
  // −0.07° (toe-out) front, +0.1° (toe-in) rear [derived suspensions.ini TOE_OUT]: each tie rod that much longer, 0.15 mm
  // on a 132 mm steering arm ahead of the front hub's kingpin axis, 0.3 mm on a 178 mm one behind the rear's
  staticToeDeg: { front: -0.07, rear: 0.1 },
  // 200° of rim lock each way on a 13.6:1 rack [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 13.6,
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // The wings' setup angles run 0–30° in 1° steps, both set on 18 [spec setup.ini WING_0, WING_1, aero.ini ANGLE]. Low
  // downforce: front 10, rear 8 (CL·A −0.25 m², CD·A −0.12); high: front 28, rear 30 (CL·A +0.31, CD·A +0.15). Each keeps
  // the 45 % of the downforce on the front axle within half a point at rest [derived]
  aeroPackagesDeg: { low_downforce: [-8, -10], balanced: [0, 0], high_downforce: [10, 12] },
  // What it holds at low speed, where the downforce is small (measure-ggv: 1.60 g at 54 km/h on 1.06 g of load)
  padLateralMu: 1.5,
  // The autopilot brakes on 85 % of this and corners on 1.1 × that. The car corners at 1.60–4.30 g and brakes at
  // 1.56–4.03 g (measure-ggv, at sea level), so the envelope is held under both: at sea level, where its aero part is
  // × 1.156 of the stored one, 0.85 × it is 1.40 g at 54 km/h, 1.75 g at 126 and 3.87 g at 306, and 1.1 × that 1.54 g,
  // 1.93 g and 4.26 g
  braking: { lowG: 1.55, aeroG: 2.6, refMs: 85 },
  // As the other F1 cars' [est]
  understeerRadPerMs2: 0.001,
  speedProfile: MCLAREN_MP4_13_PROFILE_CAR,
  // The F1 line (no `racingLine`): a high-downforce single-seater
  // Its own driver keeps to the asphalt (`OWN_KERB_SHARE`): on the flat kerbs it ran wide out of the Red Bull Ring's
  // turn 3 on the power, its grooved rears sliding at 5-8°, and spun on the run-off in most laps; on the asphalt it laps
  // cleanly within half a second
  aiOwnKerbShare: 0,
  // An F1 car's ride height: the outer tyres stay off kerbs taller than the F1 2007's limit [est]
  aiMaxKerbRiseM: 0.05,
  // Fuel flow with the engine's speed: 0.0036 l/s per 1000 rpm, ≈ 0.061 l/s at 17 000 rpm [spec car.ini FUEL CONSUMPTION]
  fuelLPerS1000Rpm: 0.0036,
  // Levels index the electronics tables from the most intrusive (12). Pro: no aids, as the data has none. TC + ABS takes
  // TC 3 and ABS 3, Full ABS a tighter TC and ABS 6 (abs-levels.ts)
  assistDials: {
    pro: { tcLevel: 0, tc2Level: 6, absLevel: 0 },
    semi_pro: { tcLevel: 3, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 5, tc2Level: 9, absLevel: 6 },
  },
  // The autopilot's tables are the driver's (MCLAREN_MP4_13_ELECTRONICS): the AI drives on the presets' own levels
  autopilotTc: { semi_pro: 3, assisted: 5 },
  autopilotAbs: { semi_pro: 3, assisted: 6 },
  keyboardSteer: OPEN_WHEEL_KEYBOARD_STEER,
};

export function createMcLarenMp413Sim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, MCLAREN_MP4_13_SIM_PROFILE);
}
