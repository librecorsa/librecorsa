/**
 * Checks the low-fuel warning's logic (`src/lib/sim/low-fuel.ts`): called once as the fuel falls under 1.5 laps of the
 * measured use and once more under 0.5, each for a few seconds and not again while the fuel stays there; never without
 * a measured use (fuel use off, the first lap), never when the fuel covers a race's laps to go; armed again by a
 * refuel or a restart; and that the HUD mounts it for every layout with the shared fuel-per-lap estimate.
 * Run: npx tsx scripts/verify/verify-low-fuel.ts
 */
import { readFileSync } from "node:fs";
import {
  CRITICAL_FUEL_LAPS,
  LOW_FUEL_LAPS,
  LOW_FUEL_NOTICE_MS,
  LowFuelWatch,
  fuelLapsOnBoard,
  lowFuelLevel,
  raceLapsToGo,
} from "../../src/lib/sim/low-fuel";
import { fuelLapsLeft } from "../../src/components/hud/third-party-data";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}`);
}

console.log("how low");
{
  check("laps on board from the measured use", fuelLapsOnBoard(6, 2) === 3 && fuelLapsOnBoard(6, null) === null && fuelLapsOnBoard(6, 0) === null);
  check("…the same figure the layouts' fuel readouts show", [[6, 2], [0.4, 1.7], [5, null], [5, 0.005]].every(([kg, use]) => fuelLapsOnBoard(kg as number, use as number | null) === fuelLapsLeft(kg as number, use as number | null)));
  check("1.5 laps or more: not low", lowFuelLevel(LOW_FUEL_LAPS) === null && lowFuelLevel(4) === null);
  check("under 1.5: low", lowFuelLevel(1.49) === "low" && lowFuelLevel(CRITICAL_FUEL_LAPS) === "low");
  check("under 0.5: critical", lowFuelLevel(0.49) === "critical" && lowFuelLevel(0) === "critical");
  check("no measured use: never", lowFuelLevel(null) === null);
  check("enough for the race's laps to go: not low", lowFuelLevel(1.2, 1.0) === null && lowFuelLevel(0.3, 0.2) === null);
  check("…short of them: low", lowFuelLevel(1.2, 1.4) === "low" && lowFuelLevel(0.3, 0.6) === "critical");
  check("laps to go: the rest of this lap and the laps after it", raceLapsToGo({ phase: "racing", lap: 8, totalLaps: 10 }, 0.25) === 2.75);
  check("…none outside a race with a lap count", raceLapsToGo(undefined, 0.5) === null && raceLapsToGo({ phase: "racing", lap: 3 }, 0.5) === null && raceLapsToGo({ phase: "finished", lap: 10, totalLaps: 10 }, 0.5) === null);
}

console.log("called once per crossing");
{
  const w = new LowFuelWatch();
  const USE = 2;
  let now = 0;
  /** A frame with `laps` laps of fuel on board, `ms` after the last */
  const at = (laps: number, ms = 16, f: { perLapKg?: number | null; lapsToGo?: number | null; runId?: number; active?: boolean } = {}) =>
    w.update({ nowMs: (now += ms), fuelKg: laps * USE, perLapKg: USE, runId: 1, ...f });
  check("plenty of fuel: nothing", at(5) === null && at(1.6) === null);
  check("no use measured yet (the first lap, fuel use off): nothing however little", at(0.2, 16, { perLapKg: null }) === null && at(0.2, 16, { perLapKg: 0 }) === null);
  at(1.6);
  const low = at(1.49);
  check("under 1.5 laps: Low fuel, with the laps left", low?.level === "low" && Math.abs((low?.lapsLeft ?? 0) - 1.49) < 1e-9);
  check("…still up a few seconds on", at(1.45, LOW_FUEL_NOTICE_MS - 100)?.level === "low");
  check("…then gone", at(1.44, 200) === null);
  let again = false;
  for (let laps = 1.43; laps > 0.51; laps -= 0.001) again = at(laps) !== null || again;
  check("not called again while the fuel stays under it", !again);
  const crit = at(0.49);
  check("under 0.5 laps: Fuel critical", crit?.level === "critical");
  check("…for its few seconds, once", at(0.48, LOW_FUEL_NOTICE_MS + 1) === null && at(0.3, 5000) === null && at(0.05, 5000) === null);

  check("a refuel: nothing by itself", at(8, 1000) === null);
  check("…and both are armed again", at(1.4, 60_000)?.level === "low" && at(0.4, 60_000)?.level === "critical");

  check("a restart with the fuel already low: called on the new run", at(1.2, 60_000, { runId: 2 })?.level === "low");
  check("straight to critical (a first measured lap on fumes): critical, not low", (() => {
    const z = new LowFuelWatch();
    return z.update({ nowMs: 0, fuelKg: 0.4, perLapKg: 2, runId: 1 })?.level === "critical";
  })());
}

console.log("a race");
{
  const w = new LowFuelWatch();
  // The last lap of a sprint, fuel for 1.2 laps: enough
  check("fuel that covers the laps to go: nothing", w.update({ nowMs: 0, fuelKg: 2.4, perLapKg: 2, lapsToGo: 0.9, runId: 1 }) === null);
  check("…and nothing as it runs down to the flag", w.update({ nowMs: 1000, fuelKg: 0.5, perLapKg: 2, lapsToGo: 0.1, runId: 1 }) === null);
  const s = new LowFuelWatch();
  check("fuel short of the laps to go: called", s.update({ nowMs: 0, fuelKg: 2.4, perLapKg: 2, lapsToGo: 3, runId: 1 })?.level === "low");
  const q = new LowFuelWatch();
  check("not the driver's HUD (the lights, a replay): nothing, and nothing used up", q.update({ nowMs: 0, fuelKg: 2, perLapKg: 2, runId: 1, active: false }) === null && q.update({ nowMs: 16, fuelKg: 2, perLapKg: 2, runId: 1 })?.level === "low");
}

console.log("every layout");
{
  const hud = readFileSync("src/components/F1TelemetryHud.tsx", "utf8");
  const notice = readFileSync("src/components/hud/LowFuelNotice.tsx", "utf8");
  check("the shared HUD observes live fuel without rendering on each reading",
    /<LowFuelNotice\s+t=\{telemetry\}/.test(hud) && notice.includes("useHudCue(t,"));
  check("it reads the shared fuel-per-lap estimate", notice.includes("useFuelPerLap()"));
}

console.log(`\n${passed} checks passed`);
