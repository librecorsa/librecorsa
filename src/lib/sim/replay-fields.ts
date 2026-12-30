/**
 * The layout of one car in one recorded replay frame, shared by the ring (replay-buffer.ts) and the replay file
 * (replay-file.ts). No Three.js: the file's worker reads it too
 */

/** Float32 fields per car: x, y, z, qx, qy, qz, qw, speedKmh, steer, throttle, brake, gear, rpm, s, lap, distM, flags */
export const REPLAY_CAR_STRIDE = 17;

/** Where each value sits in a car's recorded fields (`ReplayBuffer.field`) */
export const REPLAY_FIELD = {
  x: 0,
  y: 1,
  z: 2,
  qx: 3,
  qy: 4,
  qz: 5,
  qw: 6,
  speedKmh: 7,
  steer: 8,
  throttle: 9,
  brake: 10,
  gear: 11,
  rpm: 12,
  s: 13,
  lap: 14,
  distM: 15,
  flags: 16,
} as const;

/** Frames per chunk of a recording (the ring allocates them lazily) */
export const REPLAY_CHUNK_SHIFT = 9;
export const REPLAY_CHUNK_SIZE = 1 << REPLAY_CHUNK_SHIFT;

/** A run of frames of a recording: `data` is `times.length` × `cols` × `REPLAY_CAR_STRIDE`, NaN where not recorded */
export interface ReplayPart {
  times: Float64Array;
  data: Float32Array;
  cols: number;
}
