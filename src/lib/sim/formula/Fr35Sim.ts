/**
 * The Formula Renault 3.5 2014 in the simulator: the f12026-car adapter (`F12026CarSim`) driving `FR35_CONFIG`. No ERS,
 * DRS or push mode, as in the mod's data. It has no ABS and no traction control, so pro drives without them; semi-pro
 * adds a light TC and ABS, and assisted tightens both.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { OPEN_WHEEL_KEYBOARD_STEER } from '@/lib/input/keyboard-steer';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { FR35_CONFIG, FR35_ELECTRONICS as E } from './Fr35Config';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, gearbox and tyre sounds, ported from the mod's sound bank */
export const FR35_SOUND: CarSoundSource = {
  id: 'fr35-2014',
  assetDir: '/cars/fr35-2014/audio/',
  limiterRpm: FR35_CONFIG.gearbox.gears.redline_rpm,
  // An open cockpit, as the F1 2007's
  windGain: 0.3,
};

const C = FR35_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The brake torque that reaches the road while the car slows: the wheels' spin (ANGULAR_INERTIA 1.25 / 1.3 kg·m²) and
 * the engine's through third gear (INERTIA 0.06) slow with it, so only this share of the 3500 Nm decelerates the car
 * [spec, derived]
 */
const rotatingKg =
  (2 * C.chassis.wheelInertiaFront + 2 * C.chassis.wheelInertiaRear) / tyreRadius('rear') ** 2 +
  C.engine.inertia * ((C.gearbox.ratios[2] * C.gearbox.finalDrive) / tyreRadius('rear')) ** 2;
const BRAKE_SHARE = C.chassis.totalMassKg / (C.chassis.totalMassKg + rotatingKg);

/** The air the planning model is stated in, as the other cars' (Rwanda, ≈ 1400 m) */
const PLAN_AIR = 1.06;

/**
 * The FR3.5's planning model for its lap-time line, braking zones, braking urgency and HUD target speed, measured on its
 * own physics (`scripts/ai/measure-ggv.ts` and the car held at speed on the flat, warm tyres, the garage's 22 kg of fuel,
 * the medium-downforce wings). At sea level it carries 2.02-2.16 N of downforce per (m/s)² from 100 to 280 km/h,
 * falling off as the floor nears the road, 57-62 % of it on the rear, and 0.67 N of drag. It corners at 1.55 g at
 * 54 km/h and 3.61 g at 306, braking at 1.46-3.64 g, so a μ of 1.42 with a load exponent of 0.2 stays under every
 * speed's limit
 */
export const FR35_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg + 22,
  downforceCoef: (PLAN_AIR / 1.225) * 2.08,
  dragCoef: (PLAN_AIR / 1.225) * 0.674,
  rearDownforceShare: 0.59,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.42,
  muLong: 1.3,
  muLoadExp: 0.2,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')) *
    BRAKE_SHARE,
  // Peak crank power (the curve is kW) through the driveline
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Sixth at the 9500 rpm limiter, ≈ 297 km/h; on the medium wings drag stops it just short
  vMaxMs: 85,
};

export const FR35_SIM_PROFILE: CarSimProfile = {
  id: 'fr35-2014',
  config: FR35_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  defaultOvertakingRules: 'none',
  // [spec setup.ini PRESSURE_*: 12–24 psi cold], camber [spec CAMBER_*: front −4.1 to −0.6°, rear −3.1 to −0.5°]
  coldPsiRange: [12, 24],
  frontCamberRange: [-4.1, -0.6],
  rearCamberRange: [-3.1, -0.5],
  // −0.21° (toe-out) front, +0.05° (toe-in) rear [derived suspensions.ini TOE_OUT]: each tie rod that much longer, 0.35 mm
  // on a 95 mm steering arm ahead of the front hub's kingpin axis, 0.15 mm on a 171 mm one behind the rear's
  staticToeDeg: { front: -0.21, rear: 0.05 },
  // 270° of rim lock each way on a 14.3:1 rack [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 14.3,
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // The mod's three cars as packages [spec aero.ini / setup.ini, each car's]: the front flap on 6 / 14 / 28° and the
  // rear on 11 / 31 / 57° (low, medium and high downforce); the floors' drag rides on the rear flap's rows
  // (`Fr35Config.ts`), and the low-downforce gears are the second gear set
  aeroPackagesDeg: { low_downforce: [-8, -20], balanced: [0, 0], high_downforce: [14, 26] },
  // What it holds at low speed, where the downforce is small (measure-ggv: 1.55 g at 54 km/h)
  padLateralMu: 1.45,
  // The autopilot brakes on 85 % of this, held under the car's 1.46-3.64 g (measure-ggv): at sea level, where its aero
  // part is × 1.156 of the stored one, 0.85 × it is 1.3 g at 54 km/h and 3.4 g at 306
  braking: { lowG: 1.45, aeroG: 2.2, refMs: 85 },
  // As the other single-seaters' [est]
  understeerRadPerMs2: 0.001,
  speedProfile: FR35_PROFILE_CAR,
  // The F1 line (no `racingLine`): a high-downforce single-seater
  // The own driver keeps off the flat kerbs, as the MP4-13's: with its share of them this front-limited car ran wide
  // out of the Red Bull Ring's turn 4 on the power and spun on the run-off every lap; on the asphalt it stays within
  // half a metre
  aiOwnKerbShare: 0,
  // A single-seater's ride height: the outer tyres stay off kerbs taller than the F1 2007's limit [est]
  aiMaxKerbRiseM: 0.05,
  // Fuel flow with the engine's speed: 0.00468 l/s per 1000 rpm, ≈ 0.044 l/s at 9500 rpm [spec car.ini CONSUMPTION]
  fuelLPerS1000Rpm: 0.00468,
  // Levels index the electronics tables from the most intrusive (12). Pro: no aids, as the data has none. TC + ABS takes
  // TC 3 and ABS 3, Full ABS a tighter TC and ABS 6 (abs-levels.ts)
  assistDials: {
    pro: { tcLevel: 0, tc2Level: 6, absLevel: 0 },
    semi_pro: { tcLevel: 3, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 5, tc2Level: 9, absLevel: 6 },
  },
  // The autopilot's tables are the driver's (FR35_ELECTRONICS): the AI drives on the presets' own levels
  autopilotTc: { semi_pro: 3, assisted: 5 },
  autopilotAbs: { semi_pro: 3, assisted: 6 },
  keyboardSteer: OPEN_WHEEL_KEYBOARD_STEER,
};

export function createFr35Sim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, FR35_SIM_PROFILE);
}
