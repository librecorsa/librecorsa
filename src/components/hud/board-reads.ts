import { driverNameKey, type BoardPage, type CircuitTotals } from "@/lib/net/board-client";
import type { VehicleModelId } from "@/types/f1";
import type { SimRealism } from "@/lib/sim/sim-realism";

/**
 * What the HUD last read of a board, kept across remounts (the HUD hides and comes back). The lap board's reads are
 * the hot lap target's too, so a screen with both asks once
 */
export interface BoardRead {
  at: number;
  page: BoardPage | null;
  totals: CircuitTotals | null;
}

const reads = new Map<string, BoardRead>();
const listeners = new Set<() => void>();

/** The key of the open board as the lap board reads it: the circuit, car, revision, realism and the player's own row */
export const boardReadKey = (trackId: string, vehicle: VehicleModelId, physics: number, realism: SimRealism, name: string): string =>
  `${trackId}|${vehicle}|${physics}|${realism}|${driverNameKey(name)}`;

export const boardRead = (key: string): BoardRead | null => reads.get(key) ?? null;

export function keepBoardRead(key: string, read: BoardRead): void {
  reads.set(key, read);
  for (const listener of listeners) listener();
}

export function subscribeBoardReads(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
