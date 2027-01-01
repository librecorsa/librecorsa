/**
 * The Koenigsegg Agera RS in the simulator: the f12026-car adapter (`F12026CarSim`) on the Zonda C12R's rear-wheel drive, with the
 * values in `KoenigseggAgeraRs.physics.json` laid over it. The figures there are estimated from the maker's published ones.
 */
import type { BuiltTrackData } from '@/lib/track-data';
import type * as THREE from 'three';
import { modSimProfile } from '@/lib/mods/mod-physics';
import { tcLevelsForPeak } from '../tc-levels';
import { type CarSimProfile, F12026CarSim } from '../f12026-car/F12026CarSim';
import { ZONDA_C12R_SIM_PROFILE } from '../proto/ZondaC12rSim';
import type { CarSoundSource } from '../CarAudio';
import file from './KoenigseggAgeraRs.physics.json';

const made = modSimProfile(ZONDA_C12R_SIM_PROFILE, file, 'koenigsegg-agera-rs', [[0, 2.19], [0.54, 2.12], [0.77, 2.03], [0.95, 1.89], [1.12, 0.36], [0.97, -1.83], [0.89, -1.97], [0, -2.1]]);
if (!made.ok) throw new Error(`koenigsegg-agera-rs: ${made.errors.join('; ')}`);

/** The wheel torque full force feedback stands for: the base car's figure doesn't fit this one */
const FFB_REFERENCE_NM = 600;

export const KOENIGSEGG_AGERA_RS_CONFIG = { ...made.profile.config, chassis: { ...made.profile.config.chassis, ffbReferenceNm: FFB_REFERENCE_NM } };
export const KOENIGSEGG_AGERA_RS_SIM_PROFILE: CarSimProfile = { ...made.profile, config: KOENIGSEGG_AGERA_RS_CONFIG, electronics: { ...made.profile.electronics!, tcStyle: 'road', tcLevels: tcLevelsForPeak(0.114) }, assistDials: { ...made.profile.assistDials, pro: { ...made.profile.assistDials.pro, tcLevel: 0 } }, model: 'koenigsegg-agera-rs', racingLine: 'road' };

export const KOENIGSEGG_AGERA_RS_SOUND: CarSoundSource = {
  id: 'koenigsegg-agera-rs',
  assetDir: '/cars/koenigsegg-agera-rs/audio/',
  limiterRpm: 8250,
};

export function createKoenigseggAgeraRsSim(track: BuiltTrackData, root?: THREE.Object3D | null): F12026CarSim {
  return new F12026CarSim(track, root, KOENIGSEGG_AGERA_RS_SIM_PROFILE);
}
