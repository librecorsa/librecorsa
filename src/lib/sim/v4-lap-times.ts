/**
 * V4's own flying lap (s) of a circuit and car, where the figure the game would otherwise use (the drive plan's lap, or
 * the weekly calendar's estimate) is more than 1 % off it: V4's AI driver at full skill, measured and written by
 * scripts/physics (v4-lap-check.ts `--pairs`, then v4-lap-table.ts). The career's targets, reference laps and the weekly
 * race's length read it
 */
import table from "./v4-lap-times.json";

const LAPS: Partial<Record<string, Partial<Record<string, number>>>> = table;

/** The table's lap, or null where the plan's or the calendar's figure stands */
export const v4LapS = (trackId: string | undefined, vehicle: string): number | null => LAPS[trackId ?? ""]?.[vehicle] ?? null;
