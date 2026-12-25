/**
 * The Lamborghini Diablo SE30 Jota in the simulator: the f12026-car adapter (`F12026CarSim`) driving
 * `DIABLO_SE30_JOTA_CONFIG`. No ERS, DRS or push mode; the engine cover's Gurney flap is its one aero adjustment. The car
 * has traction control but no ABS: pro and semi-pro start on the car's own TC; semi-pro adds a light ABS for the AI, which
 * brakes on the semi-pro aids; assisted tightens both.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { DIABLO_SE30_JOTA_CONFIG, DIABLO_SE30_JOTA_ELECTRONICS as E } from './DiabloSe30JotaConfig';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, gearbox and tyre sounds, ported from the mod's sound bank */
export const DIABLO_SE30_JOTA_SOUND: CarSoundSource = {
  id: 'lamborghini-diablo-se30-jota',
  assetDir: '/cars/lamborghini-diablo-se30-jota/audio/',
  limiterRpm: DIABLO_SE30_JOTA_CONFIG.gearbox.gears.redline_rpm,
};

const C = DIABLO_SE30_JOTA_CONFIG;
const REAR_RADIUS = C.tyreCompounds.PhysicsTyreCompound_Road_Street.rear.radius;
const FRONT_RADIUS = C.tyreCompounds.PhysicsTyreCompound_Road_Street.front.radius;
const AIR = 0.5 * C.aero.airDensity;

/**
 * The Diablo's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its aero at
 * sea-level air as it comes (the Gurney flap at 0): CL·A 0.14 m², nearly all on the front element, CD·A 0.60 m²; brake
 * force and power at the wheels from the car's data. Grip as `scripts/ai/measure-ggv.ts` measures it: 0.83 g held in a
 * corner at 54–90 km/h, rising to 0.97 g at 306 as the front element loads the nose the car runs out of. It brakes on
 * μ 1.0, so a 100→0 km/h stop on the AI's ABS is planned 39 m against the 36 m it takes, 200→80 km/h 126 m against 117.
 */
export const DIABLO_SE30_JOTA_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: AIR * 0.137,
  dragCoef: AIR * 0.605,
  // The front element ahead of the front axle carries all of it and a little more (the rear axle's share is negative)
  rearDownforceShare: 0,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 0.85,
  muLong: 1,
  // Full pedal at the front's and the rear's bias, at each axle's tyre radius
  maxBrakeForceN: (2 * C.brakes.maxTorqueNm * C.brakes.front_bias) / FRONT_RADIUS + (2 * C.brakes.maxTorqueNm * (1 - C.brakes.front_bias)) / REAR_RADIUS,
  // Peak crank power (the curve is kW) through the driveline: ≈ 386 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Its 354 km/h flat out in fifth, a little over
  vMaxMs: 99,
};

export const DIABLO_SE30_JOTA_SIM_PROFILE: CarSimProfile = {
  id: 'lamborghini-diablo-se30-jota',
  config: DIABLO_SE30_JOTA_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  // The data's gauges read 10–100 psi; a street tyre's usable range [est]. Camber: the upper arms' adjusters, ±5 mm,
  // give ±1.15° at the front and ±1.27° at the rear about the static −0.31° / −0.01° [derived setup.ini DJ2_LENGTH_OFFSET]
  coldPsiRange: [15, 50],
  frontCamberRange: [-1.5, 0.8],
  rearCamberRange: [-1.3, 1.3],
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // The Gurney flap: 0, 4 or 8 [spec setup.ini WING_2], the front element fixed. It comes at 0, so the default package
  // is the car as it comes, and only the high package adds the flap
  aeroPackagesDeg: { low_downforce: [0, 0], balanced: [0, 0], high_downforce: [0, 8] },
  // What it holds at low speed (measure-ggv: 0.83 g at 54–90 km/h)
  padLateralMu: 0.83,
  // 576° of rim lock on a 23.49:1 rack [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 23.49,
  // The autopilot brakes on 85 % of this and corners on 1.1 × that. The car corners at 0.83 g slow and 0.97 g at
  // 306 km/h and brakes at 0.86–1.07 g (measure-ggv), so the envelope is held under the corners: 1.1 × 0.85 × it is
  // 0.82 g slow and 0.96 g at 306, and its braking (0.75–0.88 g) sits under the brakes'
  braking: { lowG: 0.88, aeroG: 0.15, refMs: 85 },
  // 6.5° of front against 2.9° of rear slip at the peak of a 110 km/h steer ramp (1.0 g,
  // scripts/verify/verify-lamborghini-diablo-se30-jota.ts)
  understeerRadPerMs2: 0.0064,
  speedProfile: DIABLO_SE30_JOTA_PROFILE_CAR,
  // Its own driver keeps to the asphalt, as the other road cars' do
  aiOwnKerbShare: 0,
  // Tracks a plan at 3600°/s at the rim, as the other road cars do
  aiPlanRimSpeedDegS: 3600,
  // The road cars' line where a circuit has one for it, else the GT3's
  racingLine: 'road',
  // Fuel flow with the engine's speed: 0.00308 l/s per 1000 rpm flat out, ≈ 0.022 l/s at 7000 rpm [spec car.ini FUEL
  // CONSUMPTION]
  fuelLPerS1000Rpm: 0.00308,
  // Levels index the electronics tables from the most intrusive (12). Pro starts on the car's own traction control: the
  // data's default, 12 % wheelspin, is 1.05 × the rear tyre's peak, nearest TC 3 (0.88 ×) on the scale every car shares
  // (tc-levels.ts); no ABS: the car has none. TC + ABS adds ABS 3, Full TC 5 and ABS 6 (abs-levels.ts)
  assistDials: {
    pro: { tcLevel: 3, tc2Level: 6, absLevel: 0 },
    semi_pro: { tcLevel: 3, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 5, tc2Level: 9, absLevel: 6 },
  },
  autopilotTc: { semi_pro: 3, assisted: 5 },
  autopilotAbs: { semi_pro: 3, assisted: 6 },
  // A road car with 25° of lock to wind on a slow rack [est]
  keyboardSteer: { lowSpeedRate: 1.3, highSpeedRate: 1, returnRate: 1.1 },
};

export function createDiabloSe30JotaSim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, DIABLO_SE30_JOTA_SIM_PROFILE);
}
