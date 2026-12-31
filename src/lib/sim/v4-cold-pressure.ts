/**
 * The cold pressures a car's slicks come with on V4 where they aren't its config's (`cold_pressure_psi` in
 * crates/lc-ai/src/v4_calibration.rs, held to the table here by v4-cold-pressure-test.ts). The page keeps the garage on its
 * own copy of the car and sends V4 what that has, so the copy takes V4's too (`F12026CarSim.useV4ColdPressures`): the
 * garage shows them, starts from them, and V4 gets them until the player sets others. Rain tyres keep their config's.
 *
 * No DOM, no three.js.
 */
import { axlePressures, type VehicleModelId, type WheelPressures } from "@/types/f1";
import type { CarPhysicsConfig } from "./f12026-car/F12026CarConfig";

/** Front and rear, psi gauge at the tyres' `coldRefC` */
export const V4_COLD_PRESSURE_PSI: Readonly<Partial<Record<VehicleModelId, readonly [number, number]>>> = {
  "porsche-911-rsr": [17.5, 19],
  "ferrari-488-gte": [18, 18.5],
  "aston-vantage-gte": [18, 19],
  "bmw-m6-gt3": [18, 20],
};

/**
 * A saved setup's pressures, one saved before V4 had its own. A tyre setup is saved whole, cambers too, so four pressures
 * that are all the config's are none the player chose: V4's own stand in for them. Any other set is kept as it is
 */
export function savedColdPressures(vehicle: VehicleModelId, saved: WheelPressures, config: Pick<CarPhysicsConfig, "tyreCompounds">): WheelPressures {
  const own = V4_COLD_PRESSURE_PSI[vehicle];
  const was = Object.values(config.tyreCompounds).find((t) => t.pressureData.setPsi !== undefined)?.pressureData.setPsi;
  if (!own || was === undefined) return saved;
  return Object.values(saved).every((psi) => Math.abs(psi - was) < 0.05) ? axlePressures(...own) : saved;
}
