/**
 * The Mercedes-AMG GT 63 F1 Safety Car in the simulator: the f12026-car adapter (`F12026CarSim`) on the Skyline R32's four-wheel drive, with the
 * values in `AmgGt63SafetyCar.physics.json` laid over it. The figures there are estimated from the maker's published ones.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { modSimProfile } from '@/lib/mods/mod-physics';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { NISSAN_R32_SIM_PROFILE } from '../classic/NissanR32Sim';
import type { CarSoundSource } from '../CarAudio';
import file from './AmgGt63SafetyCar.physics.json';

const made = modSimProfile(NISSAN_R32_SIM_PROFILE, file, 'amg-gt63-safety-car', [[0, 2.32], [0.35, 2.29], [0.61, 2.17], [0.93, 1.94], [1.01, 1.8], [0.97, -1.67], [0.83, -2.09], [0.72, -2.21], [0.44, -2.29], [0, -2.32]]);
if (!made.ok) throw new Error(`amg-gt63-safety-car: ${made.errors.join('; ')}`);

/** The wheel torque full force feedback stands for: the base car's figure doesn't fit this one */
const FFB_REFERENCE_NM = 750;

export const AMG_GT63_SAFETY_CAR_CONFIG = { ...made.profile.config, chassis: { ...made.profile.config.chassis, ffbReferenceNm: FFB_REFERENCE_NM } };
export const AMG_GT63_SAFETY_CAR_SIM_PROFILE: CarSimProfile = { ...made.profile, config: AMG_GT63_SAFETY_CAR_CONFIG, electronics: { ...made.profile.electronics!, tcStyle: 'road' }, model: 'amg-gt63-safety-car', racingLine: 'road' };

export const AMG_GT63_SAFETY_CAR_SOUND: CarSoundSource = {
  id: 'amg-gt63-safety-car',
  assetDir: '/cars/amg-gt63-safety-car/audio/',
  limiterRpm: 7000,
};

export function createAmgGt63SafetyCarSim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, AMG_GT63_SAFETY_CAR_SIM_PROFILE);
}
