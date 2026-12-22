/**
 * The Legends Car '34 coupe in the simulator: the f12026-car adapter (`F12026CarSim`) driving `LEGENDS_CAR_CONFIG`.
 * No ERS, DRS or push mode. The car has no ABS and no traction control, so pro drives without either; semi-pro adds a
 * light TC and ABS, and assisted tightens both.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { LEGENDS_CAR_CONFIG, LEGENDS_CAR_ELECTRONICS as E } from './LegendsCarConfig';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, from the mod's sound bank; everything else is the game's */
export const LEGENDS_CAR_SOUND: CarSoundSource = {
  id: 'legends-car',
  assetDir: '/cars/legends-car/audio/',
  limiterRpm: LEGENDS_CAR_CONFIG.gearbox.gears.redline_rpm,
};

const C = LEGENDS_CAR_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The car's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. No downforce (the
 * data's slight lift is left out of the plan), CD·A 0.90 m² of drag at ρ 1.06 (0.48 v²), brake force and power at the
 * wheels from the car's data. Grip per g of weight from its g-g-v table (measure-ggv).
 */
export const LEGENDS_CAR_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: 0,
  dragCoef: 0.48,
  rearDownforceShare: 0.5,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.05,
  muLong: 0.97,
  muLoadExp: 0.09,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power (the curve is kW) through the driveline: ≈ 99 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  vMaxMs: 60,
};

export const LEGENDS_CAR_SIM_PROFILE: CarSimProfile = {
  id: 'legends-car',
  config: LEGENDS_CAR_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  // [spec setup.ini]: pressures 9–25 psi; front camber −3.5…+1.5°. The solid rear axle has no camber to set
  coldPsiRange: [9, 25],
  frontCamberRange: [-3.5, 1.5],
  rearCamberRange: [0, 0],
  // 315° of rim lock each way on a 7.5:1 rack [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 7.5,
  // 0.7 mm of toe-out a side on a steering arm of about 0.1 m [spec TOE_OUT, derived]
  staticToeDeg: { front: -0.4, rear: 0 },
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // No wing to set
  aeroPackagesDeg: { low_downforce: [0, 0], balanced: [0, 0], high_downforce: [0, 0] },
  // Its grip on the flat per g of weight from 54 to 126 km/h: 1.04-1.12 (measure-ggv)
  padLateralMu: 1.08,
  // It brakes at 0.99 g from 54 km/h to 1.28 g from 198 km/h (measure-ggv); this meets both ends and stays under it
  // between
  braking: { lowG: 0.97, aeroG: 0.31, refMs: 55 },
  understeerRadPerMs2: 0.0025,
  speedProfile: LEGENDS_CAR_PROFILE_CAR,
  racingLine: 'road',
  // ≈ 0.0084 l/s flat out at 12 000 rpm [spec car.ini FUEL CONSUMPTION]
  fuelLPerS1000Rpm: 0.0007,
  // Levels index the electronics tables from the most intrusive (12). Pro: no aids, as the data has none
  assistDials: {
    pro: { tcLevel: 0, tc2Level: 6, absLevel: 0 },
    semi_pro: { tcLevel: 3, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 5, tc2Level: 9, absLevel: 6 },
  },
  autopilotTc: { semi_pro: 3, assisted: 5 },
  autopilotAbs: { semi_pro: 3, assisted: 6 },
  // A short wheelbase on quick steering: the key winds lock on gently at speed [est]
  keyboardSteer: { lowSpeedRate: 1.0, highSpeedRate: 0.7, returnRate: 1.0 },
};

export function createLegendsCarSim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, LEGENDS_CAR_SIM_PROFILE);
}
