/**
 * The realism under V4: always full. With V4 as the physics (`?sim=v4`, `sidecar`, `wasm-mt`, `wasm-st`) the session's
 * realism setting softens nothing (tyre wear, tyre heat and grip, fuel, wet severity): the only easing is the driver's
 * aids. The game's own physics, without `?sim=`, keeps the player's choice.
 *
 * No DOM, no three.js.
 */
import type { SimRealism } from "./sim-realism";

/** `?sim=` values that make V4 the physics (drive-session.ts starts V4 for these) */
export const V4_SIM_MODES: readonly string[] = ["v4", "sidecar", "wasm-mt", "wasm-st"];

/** The page asks for V4 as the physics (`search`: `location.search`) */
export function v4PhysicsRequested(search: string | null | undefined): boolean {
  if (!search) return false;
  return V4_SIM_MODES.includes(new URLSearchParams(search).get("sim") ?? "");
}

/** The realism the session runs on: the player's choice, or full under V4 */
export function realismInForce(chosen: SimRealism, v4: boolean): SimRealism {
  return v4 ? "full" : chosen;
}
