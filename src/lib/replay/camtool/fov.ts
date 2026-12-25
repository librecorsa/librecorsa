/**
 * How CamTool 2 stores a field of view: 1 / (degrees + 15), roughly a focal length, which is also the space zooms are
 * interpolated in. Ported from CamTool 3's core/fov.lua (GPL v3, see types.ts).
 */

const OFFSET = 15;
/** Zero is answered with this in both directions, as in CamTool 2 */
const ZERO_RESULT = 0.00001;

/** Degrees to the stored value */
export function encodeFov(fovDeg: number): number {
  return fovDeg === 0 ? ZERO_RESULT : 1 / (fovDeg + OFFSET);
}

/** The stored value to degrees */
export function decodeFov(stored: number): number {
  return stored === 0 ? ZERO_RESULT : (1 - OFFSET * stored) / stored;
}
