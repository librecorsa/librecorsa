/**
 * V4 is the game's physics, on every page: every car a player sees is driven, timed and judged by it, the AI field too.
 * Everything that asks which physics runs asks `v4PhysicsRequested` and `v4FieldRequested` here. No setting, address or
 * fallback puts a player on the TypeScript sim, which only keeps the books underneath (drive-session.ts).
 *
 * The realism under V4 is always full: the session's realism setting softens nothing (tyre wear, tyre heat and grip,
 * fuel, wet severity), the only easing is the driver's aids.
 *
 * No DOM, no three.js.
 */
import type { SimRealism } from "./sim-realism";

/**
 * `?sim=` values that pick how V4 runs (v4-drive-controller.ts): the best this page can (`v4`, the same as none), the
 * desktop app's own process, the threaded build or the single-threaded one
 */
export const V4_SIM_MODES: readonly string[] = ["v4", "sidecar", "wasm-mt", "wasm-st"];

/** Returns true only when launching the dedicated F1 Career Overhaul playable race (`?f1career=1`). */
export function f1CareerPhysicsRequested(search?: string | null): boolean {
  if (!search) return false;
  return new URLSearchParams(search).has("f1career");
}

/** V4 is the physics: on every page, whatever its address (`search`: `location.search`) says (except `?f1career=1`) */
export function v4PhysicsRequested(search?: string | null): boolean {
  if (f1CareerPhysicsRequested(search)) return false;
  return true;
}

/** V4 drives a race's AI cars (drive-session.ts `takeAiField`): in every race (except `?f1career=1`) */
export function v4FieldRequested(search?: string | null): boolean {
  return v4PhysicsRequested(search);
}

/**
 * What marks a lap V4 drove (`v4Drove`): `sim: "v4"` and the revision of the build that drove it. A board, the weekly
 * challenge and the account's board upload take no other lap of today's physics (`lapGoesOnBoards`,
 * cloudflare/api/lap-check.ts)
 */
export function v4LapMark(v4Drove: boolean): { sim: "v4"; simRev: number } | Record<string, never> {
  return v4Drove ? { sim: "v4", simRev: v4PhysicsRevision() } : {};
}

/**
 * A room's physics revision (the hello's and the lobby's `sim`, multiplayer-sync.ts) on a page that asked for V4: apart
 * from every revision of the game's own physics (those are small numbers), so a room never mixes the two
 */
export const V4_ROOM_SIM_BASE = 900_000;
/**
 * V4's physics revision until the sim reports its own (a build without `v4_physics_revision`, or not loaded yet), and
 * the race server's: `lc_sim::V4_PHYSICS_REVISION` (crates/lc-sim), which v4-online-guard-test.ts holds it to
 */
export const V4_PHYSICS_REVISION = 8;

/** The revision the loaded V4 build reported (`noteV4PhysicsRevision`); null before */
let reportedV4Revision: number | null = null;

/**
 * The loaded V4 build's own revision (`v4_physics_revision()`, the worker's ready): what this page says in a room from
 * now on. Ignored unless a whole number in range (a build without it reports null)
 */
export function noteV4PhysicsRevision(revision: unknown): void {
  if (typeof revision === "number" && Number.isInteger(revision) && revision > 0 && revision < V4_ROOM_SIM_BASE / 10) reportedV4Revision = revision;
}

/** V4's physics revision: the loaded build's, or `V4_PHYSICS_REVISION` until it has said */
export function v4PhysicsRevision(): number {
  return reportedV4Revision ?? V4_PHYSICS_REVISION;
}

/**
 * The physics revision a page says in a room: the game's own (`tsRevision`), or V4's on a page that asked for it (the
 * build's own once loaded: the lobby says it again with each update, so a late report is corrected there)
 */
export function roomSimRevision(tsRevision: number, v4: boolean): number {
  return v4 ? V4_ROOM_SIM_BASE + v4PhysicsRevision() : tsRevision;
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

/** The grid cap (total cars including player) the loaded V4 build reported (`noteV4GridCap`); null before */
let reportedV4GridCap: number | null = null;

/**
 * The loaded V4 build's grid cap (`ready.gridCap` from the WASM worker, or `MAX_GRID_CARS` from the native sidecar).
 * Ignored unless a finite number >= 2; passing `null` clears it.
 */
export function noteV4GridCap(gridCap: unknown): void {
  if (gridCap === null) {
    reportedV4GridCap = null;
    return;
  }
  if (typeof gridCap === "number" && Number.isFinite(gridCap) && gridCap >= 2) {
    reportedV4GridCap = Math.floor(gridCap);
  }
}

/** The grid cap (total cars including player) reported by the loaded V4 build, or null before it has said */
export function v4ReportedGridCap(): number | null {
  return reportedV4GridCap;
}

/** Device signals used to estimate the grid cap before the WASM worker reports `ready.gridCap` */
export interface DeviceGridCapEnv {
  /** Touch-primary device (phone/tablet) or standalone headset */
  mobileClass?: boolean;
  /** `navigator.hardwareConcurrency` when reported */
  cores?: number | null;
  /** `navigator.deviceMemory` in GB when reported */
  deviceMemoryGb?: number | null;
  /** Whether the page is cross-origin isolated (can run the threaded WASM build) */
  crossOriginIsolated?: boolean;
}

/**
 * Total cars (including player) a device allows before the worker reports its own `gridCap`. From V4's measured cost on
 * 22 Dec 2026: the player's car and each AI car are about 7 % and 4 % of a fast laptop core on the single-thread build;
 * the threaded build carries a field 2 to 2.5 times cheaper. A phone's core is slower and throttles when hot.
 * `crossOriginIsolated` says whether the threaded build runs here.
 *
 * `cores` is no sign of a weak phone: WebKit reports 4 for every iPhone (any machine under 8 cores). `deviceMemoryGb` is
 * Chromium's only.
 *
 * A desktop of 4 logical cores or fewer has too few for the page, the graphics, V4's worker and its threads at once, so
 * it gets the small grid (decided 17 Dec 2026: 5 to 10 cars on such laptops). WebKit's 4 there is a Mac under 8 cores.
 */
export function estimateDeviceGridCap(env: DeviceGridCapEnv): number {
  const mem =
    typeof env.deviceMemoryGb === "number" && Number.isFinite(env.deviceMemoryGb) && env.deviceMemoryGb > 0
      ? env.deviceMemoryGb
      : undefined;
  const cores = typeof env.cores === "number" && Number.isFinite(env.cores) && env.cores > 0 ? env.cores : undefined;
  const threaded = env.crossOriginIsolated === true;
  if (env.mobileClass) {
    // A phone of 4 GB or less
    if (mem !== undefined && mem <= 4) return threaded ? 5 : 4;
    return threaded ? 10 : 6;
  }
  if ((mem !== undefined && mem < 4) || (cores !== undefined && cores <= 4)) return threaded ? 10 : 8;
  return threaded ? 20 : 12;
}

/** Reads `DeviceGridCapEnv` from the current runtime (`globalThis` / `navigator`) */
export function readDeviceGridCapEnv(mobileClass = false): DeviceGridCapEnv {
  const g = globalThis as { crossOriginIsolated?: unknown };
  const nav = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { deviceMemory?: number });
  const cores =
    typeof nav?.hardwareConcurrency === "number" && Number.isFinite(nav.hardwareConcurrency) && nav.hardwareConcurrency > 0
      ? nav.hardwareConcurrency
      : null;
  const mem =
    typeof nav?.deviceMemory === "number" && Number.isFinite(nav.deviceMemory) && nav.deviceMemory > 0
      ? nav.deviceMemory
      : null;
  return {
    mobileClass,
    cores,
    deviceMemoryGb: mem,
    crossOriginIsolated: g.crossOriginIsolated === true,
  };
}

/**
 * Active grid cap (total cars including player): the tighter of the estimated device cap and the cap reported by the
 * loaded V4 worker/sidecar (`noteV4GridCap`). A lower worker cap (e.g. 12 on `wasm-st` fallback) always wins.
 */
export function activeGridCap(mobileClass = false, workerGridCap: number | null = reportedV4GridCap): number {
  const deviceCap = estimateDeviceGridCap(readDeviceGridCapEnv(mobileClass));
  if (typeof workerGridCap === "number" && Number.isFinite(workerGridCap) && workerGridCap >= 2) {
    return Math.min(deviceCap, Math.floor(workerGridCap));
  }
  return deviceCap;
}
