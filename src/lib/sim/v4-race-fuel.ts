/**
 * Race fuel on V4: what each car burns a kilometre there (v4-fuel-per-km.json, written by
 * crates/lc-ai/tests/v4_fuel_per_km.rs: the most of three circuits' flying laps by V4's own AI driver), and whether a
 * race set up in the menu fits in the car's tank.
 *
 * V4's own lap of the race's circuit (`measure_lap`) is not asked for: it holds up the race (v4-ai-field.ts). The TS
 * car's lap is never used: it is another engine's burn.
 *
 * No three.js and no DOM.
 */
import { getActiveTimedLengthM, planCheckFor } from "@/lib/track-data";
import type { VehicleModelId } from "@/types/f1";
import { FUEL_LOAD } from "./car-setup";
import { raceFuelLaps, raceFuelLapsPossible, raceFuelNeedKg, type RaceFuelLap, type RaceFuelOff } from "./race-fuel";
import { RACE_MINUTE_OPTIONS } from "./race-length";
import type { RaceSetup } from "./race-setup";
import table from "./v4-fuel-per-km.json";

/** On top of the table's burn: another circuit may ask more of the car than the three it was measured on */
export const V4_FUEL_TABLE_MARGIN = 1.1;
/**
 * The margin on a lap under `TIGHT_LAP_M`, slow corners one after another: at Spielberg's inner layout (0.9 km) the AMG
 * burns 1.46 times its row a kilometre and the Liana 1.28, a prototype under one
 */
export const V4_FUEL_TIGHT_MARGIN = 1.5;
const TIGHT_LAP_M = 1000;
/** The run from the back of a full grid to the line (m), for a check made before the grid is drawn */
const GRID_RUN_M = 250;

interface V4FuelRow {
  /** Fuel burnt a kilometre on the circuit that asked the most (kg) */
  kgPerKm: number;
  /** The mean speed of the fastest of its measured laps (km/h) */
  kmh: number;
}

const rows: Readonly<Record<string, V4FuelRow>> = table.cars;

/** The most fuel a car carries (kg); null for a car without a garage of its own */
export const tankKgOf = (vehicle: string | undefined): number | null =>
  vehicle !== undefined && Object.hasOwn(FUEL_LOAD, vehicle) ? FUEL_LOAD[vehicle as VehicleModelId].maxKg : null;

/**
 * A car's lap of fuel on a circuit `lapM` long as the table has it. `lapS`: a lap time known for the car there, for a
 * timed race's laps; without one, the car's fastest measured speed (more laps than it can do, never fewer). Null for a
 * car the table does not have
 */
export function v4TableFuelLap(vehicle: string | undefined, lapM: number, lapS?: number): RaceFuelLap | null {
  const row = vehicle !== undefined && Object.hasOwn(rows, vehicle) ? rows[vehicle] : undefined;
  const tankKg = tankKgOf(vehicle);
  if (!row || tankKg === null || !(lapM > 0)) return null;
  return {
    kgPerLap: (row.kgPerKm * lapM) / 1000,
    lapS: lapS !== undefined && lapS > 0 ? lapS : lapM / (row.kmh / 3.6),
    tankKg,
    margin: lapM < TIGHT_LAP_M ? V4_FUEL_TIGHT_MARGIN : V4_FUEL_TABLE_MARGIN,
  };
}

/**
 * The lap time the circuit's file has for a car (s, its drive-plan check), for a timed race's laps; undefined without
 * one, or when the circuit loaded is not the one `lapM` long
 */
export function checkedLapS(vehicle: string | undefined, lapM: number): number | undefined {
  if (vehicle === undefined || Math.abs(getActiveTimedLengthM() - lapM) > 0.01 * lapM) return undefined;
  const check = planCheckFor(vehicle, "gt3") ?? planCheckFor(vehicle, "f1");
  return check?.ok && check.physicsLapS > 0 ? check.physicsLapS : undefined;
}

/** A race that needs more fuel than a tank holds, and the longest that does not */
export interface V4RaceFuelShort extends RaceFuelOff {
  reason: "tank";
  needKg: number;
  tankKg: number;
  lapsPossible: number;
  /** What to set to race on fuel: the laps, or a timed race's longest time that fits. Absent: none does */
  shorten?: Partial<Pick<RaceSetup, "laps" | "minutes">>;
}

/** A race setup whose Fuel use V4 cannot run on one tank; null where it fits, is off, or the car is not in the table */
export function v4RaceFuelShort(
  setup: Pick<RaceSetup, "fuelUse" | "length" | "laps" | "minutes">,
  vehicle: string | undefined,
  lapM: number | undefined
): V4RaceFuelShort | null {
  if (!setup.fuelUse || !lapM) return null;
  const lap = v4TableFuelLap(vehicle, lapM, checkedLapS(vehicle, lapM));
  if (!lap) return null;
  const lead = GRID_RUN_M / lapM;
  const lapsFor = (minutes: number | undefined) => raceFuelLaps(setup.laps, minutes, lap.lapS);
  const timed = setup.length === "time";
  const needKg = raceFuelNeedKg(lap, lapsFor(timed ? setup.minutes : undefined), lead);
  if (needKg <= lap.tankKg) return null;
  const lapsPossible = raceFuelLapsPossible(lap, lead);
  const minutes = RACE_MINUTE_OPTIONS.filter((m) => m < setup.minutes && lapsFor(m) <= lapsPossible).at(-1);
  const shorten = timed ? (minutes !== undefined ? { minutes } : undefined) : lapsPossible >= 1 ? { laps: lapsPossible } : undefined;
  return { reason: "tank", vehicle, needKg, tankKg: lap.tankKg, lapsPossible, ...(shorten ? { shorten } : {}) };
}
