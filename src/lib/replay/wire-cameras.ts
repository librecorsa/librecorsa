/**
 * Cameras that run along a wire beside the road, at the events whose broadcast has one. The rest of a circuit's cameras
 * come with it (track data `cameras`); this is where the real coverage goes further.
 */
import type { TvSource } from "./circuit-cameras";

/** The wire cameras are numbered from here: past the circuit's own, before the game's stations */
export const WIRE_ID = 500;

interface WireCamera {
  name: string;
  /** The stretch of the lap it films (m) */
  fromM: number;
  toM: number;
  /** The trolley's run while the car is on it, along a straight wire (world, y up) */
  run: readonly [readonly [number, number, number], readonly [number, number, number]];
  minFovDeg: number;
  maxFovDeg: number;
  /** As TvSource has it */
  loose: number;
}

const WIRES: Readonly<Record<string, readonly WireCamera[]>> = {
  // The Festival of Speed's, strung past Goodwood House since 2022: over the verge on the paddock side, so the house is
  // behind the car as it comes by. The trolley sets off as the car appears, is caught, and follows it up the hill
  goodwood: [{ name: "Wire", fromM: 390, toM: 721, run: [[-203, 17.8, 693], [-111.2, 20.6, 615.5]], minFovDeg: 6, maxFovDeg: 42, loose: 2 }],
};

/** Places along the run its dolly is keyframed at */
const POINTS = 5;

export function wireCameras(trackId: string | undefined): TvSource[] {
  return (WIRES[trackId ?? ""] ?? []).map(({ name, fromM, toM, run: [a, b], minFovDeg, maxFovDeg, loose }, i) => ({
    id: WIRE_ID + i,
    name,
    authored: true,
    fromM,
    toM,
    stand: Array.from({ length: POINTS }, (_, k) => {
      const w = k / (POINTS - 1);
      return { x: a[0] + (b[0] - a[0]) * w, y: a[1] + (b[1] - a[1]) * w, z: a[2] + (b[2] - a[2]) * w };
    }),
    minFovDeg,
    maxFovDeg,
    loose,
  }));
}
