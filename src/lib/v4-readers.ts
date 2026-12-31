/**
 * Values the page's displays read that the TS car worked out in its own step, worked out for the car V4 runs instead.
 * Pure.
 */

interface Ground {
  readonly x: number;
  readonly z: number;
}

/**
 * `CarTelemetry.headingErrorRad`: the car's nose against the road's direction (rad, + toward the road's binormal), in
 * the ground plane, from its rotation `q` and the road where it is. The TS car's measure (F12026CarSim)
 */
export function headingErrorRad(
  q: { readonly x: number; readonly y: number; readonly z: number; readonly w: number },
  tangent: Ground,
  binormal: Ground
): number {
  // The ground parts of the car's forward (+Z turned by q)
  const fx = 2 * (q.x * q.z + q.w * q.y);
  const fz = 1 - 2 * (q.x * q.x + q.y * q.y);
  return Math.atan2(fx * binormal.x + fz * binormal.z, fx * tangent.x + fz * tangent.z);
}
