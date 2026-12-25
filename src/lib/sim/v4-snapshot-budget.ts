/**
 * How many flashback snapshots V4 keeps in a race (`snapshot_set_capacity`, set before the race): as many as the
 * memory budget holds for the grid, at most 140 (60 of a second, then one every 15 s: 20 minutes), never fewer than
 * the 60 of a second. Wasm memory never shrinks (a cleared or smaller ring keeps the tab's high-water mark), so the
 * count is chosen from the grid and the device before the first save, never filled and cut back.
 *
 * Bytes per snapshot are V4's, measured on the st bundle (3073159fc): 260 KiB at 5 cars, 432 at 10, 737 at 20 (roughly
 * 86 KiB of world and 32.5 a car), taken between those and carried on past them along the nearest two.
 */

/** The memory flashback may take on a desktop (MiB); half that on a phone or a device with 4 GB or less */
export const V4_SNAPSHOT_BUDGET_MIB = 64;
/** The full ring: 60 one-second slots and 80 of 15 s (20 minutes) */
export const V4_SNAPSHOT_MAX_SLOTS = 140;
/** The one-second slots, always kept */
export const V4_SNAPSHOT_FINE_SLOTS = 60;

/** Measured: [cars, KiB per snapshot] */
const MEASURED_KIB: readonly (readonly [number, number])[] = [
  [5, 260],
  [10, 432],
  [20, 737],
];

/** One snapshot of a `cars`-car world (KiB) */
export function v4SnapshotKib(cars: number): number {
  const n = Math.max(1, Math.floor(cars));
  const k = n <= MEASURED_KIB[1][0] ? 0 : 1;
  const [c0, b0] = MEASURED_KIB[k];
  const [c1, b1] = MEASURED_KIB[k + 1];
  return b0 + ((b1 - b0) * (n - c0)) / (c1 - c0);
}

/** The device's budget (MiB): halved on a phone, or where the browser reports 4 GB of memory or less */
export function v4SnapshotBudgetMib(device: { deviceMemoryGb: number | null; phone: boolean }): number {
  const weak = device.phone || (device.deviceMemoryGb !== null && device.deviceMemoryGb <= 4);
  return weak ? V4_SNAPSHOT_BUDGET_MIB / 2 : V4_SNAPSHOT_BUDGET_MIB;
}

/** The slots for a `cars`-car race in `budgetMib`: the full ring where it fits, else the 15 s tier cut to fit */
export function v4SnapshotSlots(cars: number, budgetMib: number): number {
  const fit = Math.floor((budgetMib * 1024) / v4SnapshotKib(cars));
  return Math.max(V4_SNAPSHOT_FINE_SLOTS, Math.min(V4_SNAPSHOT_MAX_SLOTS, fit));
}

/** This browser's device, as the budget reads it */
export function snapshotDevice(): { deviceMemoryGb: number | null; phone: boolean } {
  if (typeof navigator === "undefined") return { deviceMemoryGb: null, phone: false };
  const nav = navigator as Navigator & { deviceMemory?: number; userAgentData?: { mobile?: boolean } };
  const mem = typeof nav.deviceMemory === "number" && nav.deviceMemory > 0 ? nav.deviceMemory : null;
  const phone = nav.userAgentData?.mobile === true || /Android.+Mobile|iPhone|iPod/i.test(nav.userAgent ?? "");
  return { deviceMemoryGb: mem, phone };
}
