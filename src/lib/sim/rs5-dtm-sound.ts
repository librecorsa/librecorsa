import type { CarSoundSource } from './CarAudio';

/**
 * The Audi RS 5 DTM's sound bank, cut from recordings of the real 2019 car (`scripts/audio/build_rs5_dtm_bank.py`). The
 * bank is not in the repository: the recordings belong to whoever made them, so it may not be handed on without their
 * permission (CONTRIBUTING.md). Without it the car stays silent rather than playing another car's engine.
 *
 * The recordings are of the car's own engine, so the bank plays at the physics' revs unscaled: 8800 rpm is where the
 * limiter holds it in first gear, heard as the car leaves the pits at Zolder
 */
export const AUDI_RS5_DTM_SOUND: CarSoundSource = {
  id: 'audi-rs5-dtm',
  assetDir: '/cars/audi-rs5-dtm/audio/',
  limiterRpm: 8800,
  noFallback: true,
};
