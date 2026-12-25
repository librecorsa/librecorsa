/**
 * V4's race fuel before a race (node --import tsx src/lib/sim/v4-race-fuel-test.ts): every car V4 races has a row in
 * its table of fuel per km, the need and the laps a tank covers agree, and a race set up longer than a tank is told
 * the laps, or the time, that fit.
 */
import type { VehicleModelId } from "@/types/f1";
import { CARS_ON_HOLD } from "@/lib/cars/cars-on-hold";
import { FUEL_LOAD } from "./car-setup";
import { raceFuelLaps, raceFuelLapsPossible, raceFuelNeedKg, shownKg } from "./race-fuel";
import { v4RaceFuelShort, v4TableFuelLap } from "./v4-race-fuel";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

// (a car on hold is not raced on V4: the kart, and those without a calibration)
const cars = (Object.keys(FUEL_LOAD) as VehicleModelId[]).filter((v) => !CARS_ON_HOLD.has(v));
// Le Mans 1982, the longest lap here
const LONG_M = 13_626;

{
  const without = cars.filter((v) => !v4TableFuelLap(v, 5000));
  check("1. every car V4 races is in the table", without.length === 0, without.join());
  check("1. a car it doesn't have, or none, has no lap", v4TableFuelLap("ka100", 5000) === null && v4TableFuelLap(undefined, 5000) === null && v4TableFuelLap("toString", 5000) === null);
  const lap = v4TableFuelLap("amg-gt3", 5000)!;
  check("1. a lap is its length's share, with the table's 10 %", Math.abs(v4TableFuelLap("amg-gt3", 10_000)!.kgPerLap - 2 * lap.kgPerLap) < 1e-12 && lap.margin === 1.1 && v4TableFuelLap("amg-gt3", 5000, 99)!.lapS === 99);
}
{
  const wrong: string[] = [];
  for (const v of cars)
    for (const lapM of [932, 1200, 3309.26, 5895, LONG_M])
      for (const lead of [0, 0.03, 0.07]) {
        const lap = v4TableFuelLap(v, lapM)!;
        const most = raceFuelLapsPossible(lap, lead);
        if (!(raceFuelNeedKg(lap, most, lead) <= lap.tankKg + 1e-6 || most === 0) || !(raceFuelNeedKg(lap, most + 1, lead) > lap.tankKg)) wrong.push(`${v} ${lapM} ${lead}: ${most}`);
      }
  check("2. the laps a tank covers fit it, and one more does not", wrong.length === 0, wrong.join("; "));
}
{
  const base = { fuelUse: true, length: "laps", laps: 5, minutes: 15 } as const;
  const lapM = 5895;
  check("3. a sprint fits: nothing said", v4RaceFuelShort(base, "amg-gt3", lapM) === null);
  const long = v4RaceFuelShort({ ...base, laps: 50 }, "amg-gt3", lapM);
  check("3. 50 laps don't: the laps that fit, and the setup for them", long !== null && long.reason === "tank" && long.lapsPossible > 5 && long.lapsPossible < 50 && long.shorten?.laps === long.lapsPossible && long.needKg > long.tankKg, JSON.stringify(long));
  check("3. set to those laps, it fits; one more doesn't", v4RaceFuelShort({ ...base, laps: long!.lapsPossible }, "amg-gt3", lapM) === null && v4RaceFuelShort({ ...base, laps: long!.lapsPossible + 1 }, "amg-gt3", lapM) !== null);
  check("3. not with Fuel use off, nor for a circuit or car not known", v4RaceFuelShort({ ...base, laps: 50, fuelUse: false }, "amg-gt3", lapM) === null && v4RaceFuelShort({ ...base, laps: 50 }, "amg-gt3", undefined) === null && v4RaceFuelShort({ ...base, laps: 50 }, "ka100", lapM) === null);
  const hour = v4RaceFuelShort({ ...base, length: "time", minutes: 60 }, "amg-gt3", lapM);
  const minutes = hour?.shorten?.minutes ?? 0;
  const lap = v4TableFuelLap("amg-gt3", lapM)!;
  check("3. an hour doesn't fit: the longest time on offer that does", hour !== null && minutes >= 10 && minutes < 60 && v4RaceFuelShort({ ...base, length: "time", minutes }, "amg-gt3", lapM) === null, `${JSON.stringify(hour)} ${raceFuelLaps(0, 60, lap.lapS)}`);
}
check("4. a need over its tank reads so", shownKg(74.02, "up") === 75 && shownKg(74, "down") === 74 && shownKg(5.71, "up") === 5.8 && shownKg(5.7, "down") === 5.7);
{
  // Spielberg's inner layout (932 m): V4's AMG burns 0.639 kg a lap there (measure_lap), half as much again as its row
  const lapM = 931.91;
  const lap = v4TableFuelLap("amg-gt3", lapM)!;
  const need = (laps: number) => raceFuelNeedKg(lap, laps, 250 / lapM);
  check("5. a layout under a kilometre: the load covers what V4 burnt there, over any distance", [1, 3, 10, 40].every((n) => need(n) > 0.639 * (n + 250 / lapM)), [1, 3, 10, 40].map((n) => `${n}: ${need(n)}`).join());
  const long = v4RaceFuelShort({ fuelUse: true, length: "laps", laps: 500, minutes: 15 }, "amg-gt3", lapM)!;
  check("5. the menu's tank check is on the same margin as the grid's loads", long.needKg === need(500) && need(long.lapsPossible) <= lap.tankKg && need(long.lapsPossible + 1) > lap.tankKg, JSON.stringify(long));
}

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 race fuel checks passed.`);
process.exit(failures ? 1 : 0);
