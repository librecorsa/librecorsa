import type { CarSimProfile } from "@/lib/sim/f12026-car/F12026CarSim";
import { VEHICLE_MODELS } from "./vehicle-models";

const locks = new WeakMap<CarSimProfile, { deg: number | null }>();

/**
 * How far the steering wheel of a car with physics of its own (a mod's) turns lock to lock (deg): twice its front
 * wheels' lock by its steering ratio, which is what the game's cars turn too (`CAR_WHEEL_LOCKS_DEG`, the F1 cars' aside).
 * Null where the file changes neither, or gives the car no ratio: its model's wheel is its own then
 */
export function ownWheelLockDeg(own: CarSimProfile | null | undefined): number | null {
  if (!own) return null;
  let lock = locks.get(own);
  if (!lock) {
    const base = own.model === undefined ? undefined : VEHICLE_MODELS[own.model].simProfile;
    const max = own.config.chassis.maxRoadWheelDeg;
    const same = base !== undefined && own.steerRatio === base.steerRatio && max === base.config.chassis.maxRoadWheelDeg;
    lock = { deg: same || own.steerRatio === undefined ? null : 2 * max * own.steerRatio };
    locks.set(own, lock);
  }
  return lock.deg;
}
