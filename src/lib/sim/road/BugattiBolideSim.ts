/**
 * The Bugatti Bolide in the simulator: the f12026-car adapter (`F12026CarSim`) on the Skyline R32's four-wheel drive, with the
 * values in `BugattiBolide.physics.json` laid over it. The figures there are estimated from the maker's published ones.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { modSimProfile } from '@/lib/mods/mod-physics';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { NISSAN_R32_SIM_PROFILE } from '../classic/NissanR32Sim';
import type { CarSoundSource } from '../CarAudio';
import file from './BugattiBolide.physics.json';

const made = modSimProfile(NISSAN_R32_SIM_PROFILE, file, 'bugatti-bolide', [[0, 2.37], [0.21, 2.37], [0.93, 1.99], [1.05, 1.76], [1.07, -0.99], [1.01, -1.87], [0.18, -2.19], [0, -2.19]]);
if (!made.ok) throw new Error(`bugatti-bolide: ${made.errors.join('; ')}`);

/** The wheel torque full force feedback stands for: its downforce would clip the R32's */
const FFB_REFERENCE_NM = 900;

export const BUGATTI_BOLIDE_CONFIG = { ...made.profile.config, chassis: { ...made.profile.config.chassis, ffbReferenceNm: FFB_REFERENCE_NM } };
export const BUGATTI_BOLIDE_SIM_PROFILE: CarSimProfile = { ...made.profile, config: BUGATTI_BOLIDE_CONFIG, model: 'bugatti-bolide', racingLine: 'road' };

export const BUGATTI_BOLIDE_SOUND: CarSoundSource = {
  id: 'bugatti-bolide',
  assetDir: '/cars/bugatti-bolide/audio/',
  limiterRpm: 7300,
};

export function createBugattiBolideSim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, BUGATTI_BOLIDE_SIM_PROFILE);
}
