/**
 * The temperature a tyre's grip curve is read at, and the two numbers of the tyre's thermal layers it rests on, in one
 * place for the TS car (VehiclePhysics.ts) and the V4 HUD (sab-hud-source.ts). V4's lc-sim has the same two numbers
 * (`GRIP_TEMP_SURFACE_SHARE` and `tyre_layers`' default in crates/lc-sim/src/vehicle/helpers.rs);
 * src/components/hud/v4-tyre-grip-temp-test.ts checks that they agree.
 *
 * Worker-safe: no DOM, no three.js.
 */

/** Share of the tread surface's temperature in the temperature a brush tyre's grip curve is read at (the rest: its carcass) */
export const GRIP_TEMP_SURFACE_SHARE = 0.3;

/** The tread bulk's heat capacity, as a share of the carcass liner's, where a compound's thermal data gives none */
export const TYRE_SUBSURFACE_CAPACITY_SHARE = 0.62;

/**
 * The temperature (°C) a strip's grip is read at, from its carcass (the tread bulk under it) and its surface: a brush
 * tyre's mostly the carcass, any other tyre's the surface alone
 */
export function gripTempC(carcassC: number, surfaceC: number, brush = true): number {
  return carcassC + (brush ? GRIP_TEMP_SURFACE_SHARE : 1) * (surfaceC - carcassC);
}

/**
 * The tread bulk's mean temperature (°C) across a wheel's three strips, from what V4's HUD frame carries of it: the
 * wheel's carcass (`tyre_carcass_temp_c`, the bulk's mean and the liner weighted by their heat capacities) and the
 * liner under it (`tyre_bulk_temp_c`, the same on every strip). Exact for V4's thermal model, whose write-back mixes
 * them so (lc-sim thermal.rs), for a compound without its own bulk capacity; `subShare` is the bulk's capacity over the
 * liner's. Until the HUD frame carries the bulk per strip (V4's `band_carcass_temps_c`), the HUD reads each strip's
 * grip on this mean.
 */
export function v4TreadBulkMeanC(wheelCarcassC: number, linerC: number, subShare = TYRE_SUBSURFACE_CAPACITY_SHARE): number {
  return ((1 + subShare) * wheelCarcassC - linerC) / subShare;
}

/** What the grip temperature needs of a compound: whether it is a brush tyre, and its tread bulk's heat capacity share */
export interface TyreGripLayers {
  brush: boolean;
  subShare: number;
}

/** A compound's `TyreGripLayers`, from its data as the car's config has it (and V4 reads it) */
export function tyreGripLayers(compound: {
  modelData?: { curve?: string };
  thermalData: { subsurfaceHeatCapacity?: number; coreHeatCapacity: number };
}): TyreGripLayers {
  const th = compound.thermalData;
  return {
    brush: compound.modelData?.curve === "brush",
    subShare: th.subsurfaceHeatCapacity !== undefined ? th.subsurfaceHeatCapacity / th.coreHeatCapacity : TYRE_SUBSURFACE_CAPACITY_SHARE,
  };
}
