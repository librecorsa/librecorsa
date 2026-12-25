import type { SimBackend } from "@/lib/sim/transport/select-transport";

/** A V4 backend, or "page": the game's own physics in the page (no `?sim=`, or V4 couldn't start) */
export type SimEngine = SimBackend | "page";

/**
 * Where the last drive's physics ran: v4-drive-controller.ts notes the V4 backend at each start, drive-session.ts the
 * game's own physics when V4 isn't asked for or couldn't start. Read by the desktop app's status (Settings > Display >
 * Desktop app, the title screen's line). Null before the first drive of this page.
 */
let lastEngine: SimEngine | null = null;

export function noteSimBackend(engine: SimEngine): void {
  lastEngine = engine;
}

export const lastSimBackend = (): SimEngine | null => lastEngine;
