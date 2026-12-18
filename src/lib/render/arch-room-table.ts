/**
 * Each car's arch limits (arch-room.ts), measured from its drawn model by scripts/render/arch-room-table.mjs.
 * Generated: run the script again after a model changes. Numbers only (no model data): hosted models included.
 */
import type { VehicleModelId } from "@/types/f1";
import type { ArchRoom } from "./arch-room";

// BEGIN GENERATED
export const ARCH_ROOM: Readonly<Partial<Record<VehicleModelId, ArchRoom>>> = {};
// END GENERATED

/** A car's arch limits, or null for a car not measured (its wheels go where the physics or the road puts them) */
export function archRoomOf(vehicle: VehicleModelId): ArchRoom | null {
  return ARCH_ROOM[vehicle] ?? null;
}
