/**
 * The coast ramp and preload a car's differential has on V4 where they aren't its config's, as the garage shows them
 * (`diff_coast_preload` in crates/lc-ai/src/v4_calibration.rs, held to the table here by v4-diff-test.ts). The garage's
 * dials are changes from the car's own, so a saved setup moves with them.
 */
import type { VehicleModelId } from "@/types/f1";

/** `coast` (0..1) as the config writes it, `preload` in N·m */
export const V4_DIFF_COAST_PRELOAD: Readonly<Partial<Record<VehicleModelId, { coast: number; preload: number }>>> = {
  "amg-gt3": { coast: 0.45, preload: 98 },
  "lc-gt3": { coast: 0.45, preload: 98 },
  "aston-vantage-gte": { coast: 0.6, preload: 100 },
};
