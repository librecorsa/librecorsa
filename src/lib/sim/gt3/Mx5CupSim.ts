/**
 * The Global Mazda MX-5 Cup in the simulator: the f12026-car adapter (`F12026CarSim`) driving `MX5_CUP_CONFIG`. No ERS,
 * DRS or push mode. ABS as the data has it and no traction control (see `MX5_CUP_ELECTRONICS`): Pro races on the data's
 * ABS alone; the assisted preset adds TC.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { MX5_CUP_CONFIG, MX5_CUP_ELECTRONICS as E } from './Mx5CupConfig';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, gearbox and tyre sounds, ported from the mod's sound bank */
export const MX5_CUP_SOUND: CarSoundSource = {
  id: 'mx5-cup',
  assetDir: '/cars/mx5-cup/audio/',
  limiterRpm: MX5_CUP_CONFIG.gearbox.gears.redline_rpm,
};

const C = MX5_CUP_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The MX-5 Cup's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its aero at ρ
 * 1.06, as the GT cars' plans are: next to no downforce and CD·A 0.85 m² (drag 0.45 v²); brake force and power at the
 * wheels from the car's data. With no downforce its grip per g stays near flat, warm on the flat at sea level
 * (measure-ggv): 1.07 lateral at 54 km/h, 1.12-1.13 from 126 to 234 km/h; it brakes at 1.21 g from 54 km/h. The plan
 * corners on the slowest corner's grip, so it never asks more than the car holds (95-100 % of it up to its top speed)
 */
export const MX5_CUP_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: 0.005,
  dragCoef: 0.45,
  rearDownforceShare: 0.5,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.074,
  muLong: 1.21,
  muLoadExp: 0.25,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power through the driveline: ≈ 135 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // 223 km/h in fifth, short of its limiter (flat-ground rig at sea level)
  vMaxMs: 62,
};

export const MX5_CUP_SIM_PROFILE: CarSimProfile = {
  id: 'mx5-cup',
  config: MX5_CUP_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  // [spec setup.ini]: pressures 15–40 psi; front camber −3.5…+0.5°, rear −2.2…+1.5°. The rear's static −3.0° [spec
  // suspensions.ini STATIC_CAMBER] sits under that floor, so the rear range starts there and the car as delivered stays
  // settable
  coldPsiRange: [15, 40],
  frontCamberRange: [-3.5, 0.5],
  rearCamberRange: [-3.0, 1.5],
  // 486° of rim lock each way on a 15.5:1 rack [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 15.5,
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // No aero to adjust: every package is the car as it is
  aeroPackagesDeg: { low_downforce: [0, 0], balanced: [0, 0], high_downforce: [0, 0] },
  // Its grip on the flat per g of weight, warm, from 54 to 126 km/h: 1.07-1.12 (measure-ggv)
  padLateralMu: 1.1,
  // The autopilot plans on 85 % of this and corners on 1.1 × that. It brakes at 1.21 g from 54 km/h to 1.45 g from
  // 234 km/h at sea level, the rise nearly all its drag (measure-ggv); this follows it within ≈2.5 %, under it, its
  // drag part at ρ 1.06
  braking: { lowG: 1.2, aeroG: 0.205, refMs: 65 },
  // The GT cars' [est]
  understeerRadPerMs2: 0.0007,
  speedProfile: MX5_CUP_PROFILE_CAR,
  racingLine: 'gt3',
  // Fuel flow with the engine's speed: 0.0027 l/s per 1000 rpm flat out, ≈ 0.02 l/s at 7500 rpm [spec car.ini FUEL
  // CONSUMPTION]
  fuelLPerS1000Rpm: 0.0027,
  // Levels index the electronics tables from the most intrusive (12). No TC in the data: Pro and semi-pro race without
  // it, on the loosest ABS level at or under the data's 10.5 % (9.2 %); the assisted preset adds TC 3, the least the
  // assisted presets run, and the tighter ABS of a damp track. Not the GT cars' TC 5: under power the ramp diff locks
  // (0.85 x the torque), so through a tight turn the inside rear scrubs faster than the ground, and the TC reads that as
  // wheelspin and cuts; under 20 km/h in first the cut also takes the revs below the auto clutch's 1800 rpm lock, and
  // the clutch opens with them. Out of a hairpin the car bogs: 0-50 km/h on a 0.3 steer takes 8.0 s on TC 5, 6.7 s on
  // TC 3 and 4.3 s with TC off
  assistDials: {
    pro: { tcLevel: 0, tc2Level: 6, absLevel: 3 },
    semi_pro: { tcLevel: 0, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 3, tc2Level: 9, absLevel: 6 },
  },
  autopilotTc: { semi_pro: 0, assisted: 3 },
  autopilotAbs: { semi_pro: 3, assisted: 6 },
  // Planted keyboard steer-in, as the GT cars' [est]
  keyboardSteer: { lowSpeedRate: 1.18, highSpeedRate: 0.78, returnRate: 1.0 },
};

/** A Global Mazda MX-5 Cup; `bodyPlan`, the plan of another body it wears (`CarDefinition.bodyPlan`) */
export function createMx5CupSim(
  track: BuiltTrackData,
  root?: THREE.Object3D | null,
  bodyPlan?: readonly (readonly [number, number])[]
): F12026CarSim {
  return new F12026CarSim(track, root, bodyPlan ? { ...MX5_CUP_SIM_PROFILE, bodyPlan } : MX5_CUP_SIM_PROFILE);
}
