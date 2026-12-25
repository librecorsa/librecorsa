import type { TrafficCar } from "./car";

/** Something hit a car of the traffic: for what flies off it and what is heard. The same object every time: read it, do not keep it */
export interface TrafficCrash {
  car: TrafficCar;
  /** The car of the traffic it met, or null: the player's, or a wall */
  other: TrafficCar | null;
  /** The player's car did it */
  own: boolean;
  /** Where (m), y on the road */
  x: number;
  y: number;
  z: number;
  /** The way it pushed `car` (unit, across the ground) */
  nx: number;
  nz: number;
  /** How fast they met (m/s) */
  ms: number;
}

/** Slower than this two only lean on each other (m/s) */
export const CRASH_LEAST_MS = 0.8;
