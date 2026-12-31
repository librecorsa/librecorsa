/**
 * The cars whose wheelbase V4 takes from the real car's sheet instead of their config: the page's side of
 * `wheelbase_m` in crates/lc-ai/src/v4_calibration.rs, which moves the axles, the wings, the plank, the tank and the
 * contact outline. The drawn body is measured for the config's wheelbase, so on V4 it is drawn longer or shorter by the
 * same share (`stretchPortedCar`, render/body-stretch.ts). The game's own physics keeps the config's.
 *
 * No DOM, no three.js.
 */
import type { VehicleModelId } from "@/types/f1";
import type { CarPhysicsConfig } from "./f12026-car/F12026CarConfig";

/** V4's own wheelbase (m), as the Rust table has it (render/body-stretch-test.ts holds the two together) */
export const V4_WHEELBASE_M: Readonly<Partial<Record<VehicleModelId, number>>> = {
  // Nissan's 2010 GT1 sheet; the config has 2.590
  "nissan-gtr-gt1": 2.78,
  // Ultimate Car Page's 1976 934; the config has 2.296
  "porsche-934-rsr": 2.27,
};

/** V4's car over the config's along its length (1: V4 runs the config's own wheelbase) */
export function v4BodyLength(vehicle: VehicleModelId | undefined, chassis: { wheelbase: number }): number {
  const wheelbase = vehicle && V4_WHEELBASE_M[vehicle];
  return wheelbase ? wheelbase / chassis.wheelbase : 1;
}

/** `config` with V4's own wheelbase, for placing the drawn car's body and wheels; the same object for every other car */
export function v4RigConfig<T extends Pick<CarPhysicsConfig, "chassis">>(vehicle: VehicleModelId | undefined, config: T): T {
  const wheelbase = vehicle && V4_WHEELBASE_M[vehicle];
  return wheelbase ? { ...config, chassis: { ...config.chassis, wheelbase } } : config;
}
