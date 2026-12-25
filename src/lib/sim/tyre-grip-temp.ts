/**
 * The temperature a tyre's grip curve is read at, for the TS car (VehiclePhysics.ts) and the V4 HUD (sab-hud-source.ts),
 * and the tread bulk's default heat capacity share the TS car's thermal layers rest on. V4's lc-sim has the same two numbers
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

/** What the grip temperature needs of a compound: whether it is a brush tyre */
export interface TyreGripLayers {
  brush: boolean;
}

/** A compound's `TyreGripLayers`, from its data as the car's config has it (and V4 reads it) */
export function tyreGripLayers(compound: {
  modelData?: { curve?: string };
}): TyreGripLayers {
  return { brush: compound.modelData?.curve === "brush" };
}
