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

/** A race whose AI cars V4 drives (`?sim=v4&v4field=1`, drive-session.ts `takeAiField`) */
export function v4FieldRequested(search: string | null | undefined): boolean {
  return v4PhysicsRequested(search) && new URLSearchParams(search ?? "").has("v4field");
}

/**
 * What marks a lap driven on a page that asked for V4 (`v4`: `v4PhysicsRequested`): `sim: "v4"`, whichever car drew it
 * (V4's, or the TS car while V4 is not up yet or hands back), so no lap of such a page ever goes to a board, the weekly
 * challenge or the account as one of the game's own physics (`lapGoesOnBoards`, cloudflare/api/lap-check.ts)
 */
export function v4LapMark(v4: boolean): { sim: "v4" } | Record<string, never> {
  return v4 ? { sim: "v4" } : {};
}

/**
 * A room's physics revision (the hello's and the lobby's `sim`, multiplayer-sync.ts) on a page that asked for V4: apart
 * from every revision of the game's own physics (those are small numbers), so a room never mixes the two
 */
export const V4_ROOM_SIM_BASE = 900_000;
/** V4's physics revision, until the sim reports its own */
export const V4_PHYSICS_REVISION = 1;

/** The physics revision a page says in a room: the game's own (`tsRevision`), or V4's on a page that asked for it */
export function roomSimRevision(tsRevision: number, v4: boolean): number {
  return v4 ? V4_ROOM_SIM_BASE + V4_PHYSICS_REVISION : tsRevision;
}

/** Two pages' revisions are on different physics: one V4 and the other not, or two V4 revisions (absent: an older page) */
export function physicsApart(theirs: number | undefined, ours: number): boolean {
  if (theirs === undefined || theirs === ours) return false;
  return theirs >= V4_ROOM_SIM_BASE || ours >= V4_ROOM_SIM_BASE;
}

/** The realism the session runs on: the player's choice, or full under V4 */
export function realismInForce(chosen: SimRealism, v4: boolean): SimRealism {
  return v4 ? "full" : chosen;
}
