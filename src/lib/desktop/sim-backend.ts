import type { SimBackend } from "@/lib/sim/transport/select-transport";

/**
 * Where the last V4 session's physics ran (v4-drive-controller.ts notes it at each start): read by the desktop app's
 * status (Settings > Display > Desktop app). Null before the first drive of this page.
 */
let lastBackend: SimBackend | null = null;

export function noteSimBackend(backend: SimBackend): void {
  lastBackend = backend;
}

export const lastSimBackend = (): SimBackend | null => lastBackend;
