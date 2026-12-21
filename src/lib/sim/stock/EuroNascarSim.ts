/**
 * The Euro NASCAR in the simulator: the f12026-car adapter (`F12026CarSim`) driving `EURO_NASCAR_CONFIG`. No ERS, DRS
 * or push mode. The data has no ABS and no traction control, so pro drives without either; semi-pro adds a light TC and
 * ABS, as the Copa Montana's, and assisted tightens both.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { EURO_NASCAR_CONFIG, EURO_NASCAR_ELECTRONICS as E } from './EuroNascarConfig';
import type { CarSoundSource } from '../CarAudio';
import type { SpeedProfileCarModel } from '../speed-profile';

/** Its own engine, gearbox and tyre sounds, ported from the mod's sound bank (one bank for all four bodies) */
export const EURO_NASCAR_SOUND: CarSoundSource = {
  id: 'euronascar',
  assetDir: '/cars/euronascar/audio/',
  limiterRpm: EURO_NASCAR_CONFIG.gearbox.gears.redline_rpm,
};

const C = EURO_NASCAR_CONFIG;
const tyreRadius = (axle: 'front' | 'rear') => C.tyreCompounds[C.compoundSlots.soft][axle].radius;

/**
 * The Euro NASCAR's planning model for its lap-time line, braking zones, braking urgency and HUD target speed. Its aero
 * at ρ 1.06, as the closed-wheel cars' plans are: CL·A 0.27 m² (downforce 0.14 v², about half of it on the rear axle)
 * and CD·A 0.70 m² (drag 0.37 v²), as the car measures on the flat; brake force and power at the wheels from the car's
 * data. Its grip per g of weight and downforce on the flat at sea level comes from measure-ggv (below).
 */
export const EURO_NASCAR_PROFILE_CAR: SpeedProfileCarModel = {
  massKg: C.chassis.totalMassKg,
  downforceCoef: 0.14,
  dragCoef: 0.37,
  rearDownforceShare: 0.5,
  rearWeightFraction: 1 - C.chassis.frontWeightFraction,
  muLat: 1.0,
  muLong: 0.95,
  muLoadExp: 0,
  maxBrakeForceN:
    2 *
    C.brakes.maxTorqueNm *
    (C.brakes.front_bias / tyreRadius('front') + (1 - C.brakes.front_bias) / tyreRadius('rear')),
  // Peak crank power (the curve is kW) through the driveline: ≈ 251 kW at the wheels
  maxDrivePowerW: Math.max(...C.engine.powerCurve.map(([, kw]) => kw)) * 1000 * C.gearbox.efficiency,
  // Fourth reaches ≈ 68 m/s at the 6000 rpm limiter
  vMaxMs: 68,
};

export const EURO_NASCAR_SIM_PROFILE: CarSimProfile = {
  id: 'euronascar',
  config: EURO_NASCAR_CONFIG,
  hasErs: false,
  hasDrs: false,
  turbo: false,
  // [spec setup.ini]: pressures 15–35 psi; front camber −3.5…−0.2°; the rear axle's camber is its housing's, 0°
  coldPsiRange: [15, 35],
  frontCamberRange: [-3.5, -0.2],
  rearCamberRange: [0, 0],
  // 270° of rim lock each way on a 14:1 rack [spec car.ini STEER_LOCK, STEER_RATIO]
  steerRatio: 14,
  tcMinSpeedMs: E.tcMinSpeedKmh / 3.6,
  electronics: E,
  // Nothing in the setup moves the aero [spec setup.ini]
  aeroPackagesDeg: { low_downforce: [0, 0], balanced: [0, 0], high_downforce: [0, 0] },
  padLateralMu: 1.0,
  braking: { lowG: 0.95, aeroG: 0.1, refMs: 60 },
  // The steer the autopilot puts in ahead of its yaw loop [est]
  understeerRadPerMs2: 0.004,
  speedProfile: EURO_NASCAR_PROFILE_CAR,
  // The road cars' line where a circuit has one for it, else the GT3's: grip well short of a GT3's
  racingLine: 'road',
  // Fuel flow with the engine's speed: 0.0073 l/s per 1000 rpm flat out, ≈ 0.044 l/s at 6000 rpm [spec car.ini FUEL
  // CONSUMPTION]
  fuelLPerS1000Rpm: 0.0073,
  // Levels index the electronics tables from the most intrusive (12). Pro: no aids, as the data has none. TC + ABS takes
  // TC 3 and ABS 3, Full ABS a tighter TC and ABS 6 (abs-levels.ts)
  assistDials: {
    pro: { tcLevel: 0, tc2Level: 6, absLevel: 0 },
    semi_pro: { tcLevel: 3, tc2Level: 6, absLevel: 3 },
    assisted: { tcLevel: 5, tc2Level: 9, absLevel: 6 },
  },
  // The autopilot's tables are the driver's (EURO_NASCAR_ELECTRONICS): the AI drives on the presets' own levels
  autopilotTc: { semi_pro: 3, assisted: 5 },
  autopilotAbs: { semi_pro: 3, assisted: 6 },
  // Planted keyboard steer-in, as the Copa Montana's [est]
  keyboardSteer: { lowSpeedRate: 1.18, highSpeedRate: 0.78, returnRate: 1.0 },
};

export function createEuroNascarSim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, EURO_NASCAR_SIM_PROFILE);
}
