/**
 * Unit tests for Criterion 5: per-device / worker grid cap and `parseRaceSetup` fallback clamping.
 *
 *   node --import tsx src/lib/sim/race-setup-grid-cap-test.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { raceDriversFor, type AiDriverDef } from "./ai-drivers";
import {
  DEFAULT_RACE_SETUP,
  MAX_RACE_OPPONENTS,
  MAX_V4_FIELD_OPPONENTS,
  parseRaceSetup,
  raceOpponentCap,
} from "./race-setup";
import {
  activeGridCap,
  estimateDeviceGridCap,
  noteV4GridCap,
  v4ReportedGridCap,
} from "./v4-realism";
import { parsePlayerSettings } from "../settings/player-settings";

const here = path.dirname(new URL(import.meta.url).pathname);

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) {
    console.log(`PASS  ${name}`);
  } else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}

// 1. parseRaceSetup fallback clamp bug (maxOpponents = 4 => 5-car total grid)
{
  check("default opponents is 5", DEFAULT_RACE_SETUP.opponents === 5);
  check("maxOpponents=4: absent opponents clamps fallback to 4", parseRaceSetup({}, 4).opponents === 4);
  check("maxOpponents=4: undefined opponents clamps fallback to 4", parseRaceSetup({ opponents: undefined }, 4).opponents === 4);
  check("maxOpponents=4: non-numeric string clamps fallback to 4", parseRaceSetup({ opponents: "five" }, 4).opponents === 4);
  check("maxOpponents=4: null clamps fallback to 4", parseRaceSetup({ opponents: null }, 4).opponents === 4);
  check("maxOpponents=4: NaN clamps fallback to 4", parseRaceSetup({ opponents: Number.NaN }, 4).opponents === 4);
  check("maxOpponents=4: Infinity clamps fallback to 4", parseRaceSetup({ opponents: Number.POSITIVE_INFINITY }, 4).opponents === 4);
  check("maxOpponents=4: -Infinity clamps fallback to 4", parseRaceSetup({ opponents: Number.NEGATIVE_INFINITY }, 4).opponents === 4);
  check("maxOpponents=4: saved 15 clamps to 4", parseRaceSetup({ opponents: 15 }, 4).opponents === 4);
  check("maxOpponents=4: saved 0 clamps to 1", parseRaceSetup({ opponents: 0 }, 4).opponents === 1);
  check("maxOpponents=4: saved -3 clamps to 1", parseRaceSetup({ opponents: -3 }, 4).opponents === 1);
  check("maxOpponents=4: valid 3 stays 3", parseRaceSetup({ opponents: 3 }, 4).opponents === 3);
  check("maxOpponents=4: float 2.6 rounds to 3", parseRaceSetup({ opponents: 2.6 }, 4).opponents === 3);
  check("maxOpponents=11: absent opponents stays default 5", parseRaceSetup({}, 11).opponents === 5);
  check("maxOpponents=19: absent opponents stays default 5", parseRaceSetup({}, 19).opponents === 5);
  check("maxOpponents=19: saved 15 stays 15", parseRaceSetup({ opponents: 15 }, 19).opponents === 15);
  check("maxOpponents=19: saved 25 clamps to 19", parseRaceSetup({ opponents: 25 }, 19).opponents === 19);
  check("maxOpponents=NaN: falls back to MAX_RACE_OPPONENTS (11)", parseRaceSetup({ opponents: 15 }, Number.NaN).opponents === MAX_RACE_OPPONENTS);
  check("maxOpponents=0: clamps floor to 1", parseRaceSetup({ opponents: 5 }, 0).opponents === 1);
  check("maxOpponents=0: absent clamps fallback to 1", parseRaceSetup({}, 0).opponents === 1);
}

// 2. raceOpponentCap matrix
{
  check("omitted deviceGridCap: TS=11, V4=19", raceOpponentCap(false) === 11 && raceOpponentCap(true) === 19);
  check("undefined deviceGridCap: TS=11, V4=19", raceOpponentCap(false, undefined) === 11 && raceOpponentCap(true, undefined) === 19);
  check("null deviceGridCap: TS=11, V4=19", raceOpponentCap(false, null) === 11 && raceOpponentCap(true, null) === 19);
  check("deviceGridCap=5: TS=4, V4=4", raceOpponentCap(false, 5) === 4 && raceOpponentCap(true, 5) === 4);
  check("deviceGridCap=10: TS=9, V4=9", raceOpponentCap(false, 10) === 9 && raceOpponentCap(true, 10) === 9);
  check("deviceGridCap=12: TS=11, V4=11", raceOpponentCap(false, 12) === 11 && raceOpponentCap(true, 12) === 11);
  check("deviceGridCap=20: TS=11, V4=19", raceOpponentCap(false, 20) === MAX_RACE_OPPONENTS && raceOpponentCap(true, 20) === MAX_V4_FIELD_OPPONENTS);
  check("deviceGridCap=2: TS=1, V4=1", raceOpponentCap(false, 2) === 1 && raceOpponentCap(true, 2) === 1);
  check("deviceGridCap=5.9: floors to 5 -> 4 opponents", raceOpponentCap(true, 5.9) === 4);
  check(
    "invalid deviceGridCap values ignored",
    raceOpponentCap(true, 1) === 19 &&
      raceOpponentCap(true, 0) === 19 &&
      raceOpponentCap(true, -5) === 19 &&
      raceOpponentCap(true, Number.NaN) === 19 &&
      raceOpponentCap(true, Number.POSITIVE_INFINITY) === 19,
  );
}

// 3. estimateDeviceGridCap & noteV4GridCap / activeGridCap
{
  noteV4GridCap(null);
  check("v4ReportedGridCap starts null when cleared", v4ReportedGridCap() === null);

  const cap = (mobileClass: boolean, cores: number | null, deviceMemoryGb: number | null, crossOriginIsolated: boolean) =>
    estimateDeviceGridCap({ mobileClass, cores, deviceMemoryGb, crossOriginIsolated });
  check("desktop threaded, 6 cores or more, or unknown -> 20", cap(false, 6, 8, true) === 20 && cap(false, 8, null, true) === 20 && cap(false, null, null, true) === 20);
  check("desktop single-thread over 4 cores, or unknown -> 12", cap(false, 16, 8, false) === 12 && cap(false, null, null, false) === 12);
  check("desktop of 4 cores -> 10, single-thread 8", cap(false, 4, null, true) === 10 && cap(false, 4, 8, false) === 8);
  check("desktop low RAM (<4 GB) -> 10, single-thread 8", cap(false, 8, 2, true) === 10 && cap(false, 8, 2, false) === 8);
  check("desktop of 2 cores -> 10", cap(false, 2, 8, true) === 10);
  check("iPhone (4 cores reported, no deviceMemory) -> 10", cap(true, 4, null, true) === 10);
  check("phone threaded, 8 GB -> 10", cap(true, 8, 8, true) === 10);
  check("phone single-thread (in-app browser) -> 6", cap(true, 8, 8, false) === 6 && cap(true, 4, null, false) === 6);
  check("phone of 4 GB or less -> 5, single-thread 4", cap(true, 8, 4, true) === 5 && cap(true, 4, 2, false) === 4);

  noteV4GridCap(12.8);
  check("noteV4GridCap floors valid value to 12", v4ReportedGridCap() === 12);
  noteV4GridCap(1);
  noteV4GridCap(0);
  noteV4GridCap(-4);
  noteV4GridCap(Number.NaN);
  noteV4GridCap("20");
  check("noteV4GridCap ignores invalid values", v4ReportedGridCap() === 12);

  // From here the cap reads this runtime: its own cores must not decide the outcome (CI's runners have 4)
  const cores = (n: number) => Object.defineProperty(navigator, "hardwareConcurrency", { value: n, configurable: true });
  cores(8);

  // Worker fallback cap (12) beats desktop estimate (20)
  check("activeGridCap uses tighter worker fallback cap (12)", activeGridCap(false, 12) === 12);
  // The mobile estimate beats the worker's cap (Node is not cross-origin isolated: the single-thread figure, 6)
  check("activeGridCap uses tighter mobile cap (6) over worker 20", activeGridCap(true, 20) === 6);

  // parsePlayerSettings honours location.search + noteV4GridCap
  const prevLocation = (globalThis as { location?: unknown }).location;
  try {
    (globalThis as { location?: { search: string } }).location = { search: "?sim=v4&v4field=1" };
    noteV4GridCap(5);
    check("parsePlayerSettings clamps absent opponents to 4 when gridCap=5", parsePlayerSettings({ race: {} }).race.opponents === 4);
    check("parsePlayerSettings clamps saved 15 opponents to 4 when gridCap=5", parsePlayerSettings({ race: { opponents: 15 } }).race.opponents === 4);
    check("parsePlayerSettings preserves valid 3 opponents when gridCap=5", parsePlayerSettings({ race: { opponents: 3 } }).race.opponents === 3);

    noteV4GridCap(12);
    check("parsePlayerSettings clamps saved 19 opponents to 11 on wasm-st gridCap=12", parsePlayerSettings({ race: { opponents: 19 } }).race.opponents === 11);
    check("parsePlayerSettings keeps absent default 5 on gridCap=12", parsePlayerSettings({ race: {} }).race.opponents === 5);

    // A race saved with a full grid, opened on a desktop of 4 cores (Node is not isolated: the single-thread figure)
    noteV4GridCap(20);
    cores(4);
    check("parsePlayerSettings clamps saved 19 opponents to 7 on 4 cores, single-thread", parsePlayerSettings({ race: { opponents: 19 } }).race.opponents === 7);
    (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated = true;
    check("parsePlayerSettings clamps saved 19 opponents to 9 on 4 cores, threaded", parsePlayerSettings({ race: { opponents: 19 } }).race.opponents === 9);
    delete (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated;
  } finally {
    delete (navigator as unknown as { hardwareConcurrency?: number }).hardwareConcurrency;
    noteV4GridCap(null);
    if (prevLocation === undefined) delete (globalThis as { location?: unknown }).location;
    else (globalThis as { location?: unknown }).location = prevLocation;
  }
}

// 4. Quick-race cap vs career `raceOverride.drivers` preservation (drive-session.ts wiring check + logic)
{
  const careerRoster: AiDriverDef[] = [
    { code: "CAR1", teamColorHex: "#112233", pace: 0.99, name: "Career One" },
    { code: "CAR2", teamColorHex: "#445566", pace: 0.98, name: "Career Two" },
    { code: "CAR3", teamColorHex: "#778899", pace: 0.97, name: "Career Three" },
    { code: "CAR4", teamColorHex: "#998877", pace: 0.96, name: "Career Four" },
    { code: "CAR5", teamColorHex: "#665544", pace: 0.95, name: "Career Five" },
    { code: "CAR6", teamColorHex: "#332211", pace: 0.94, name: "Career Six" },
  ];

  // Mirror drive-session.ts logic: quick race clamps, career override passes through verbatim
  const capFor = (v4Field: boolean, workerCap: number | null) => raceOpponentCap(v4Field, workerCap);
  const driversNow = (override: { drivers?: AiDriverDef[] } | null, opponents: number, v4Field: boolean, workerCap: number | null) =>
    override?.drivers ?? raceDriversFor(Math.max(1, Math.min(opponents, capFor(v4Field, workerCap))));

  const quickCapped = driversNow(null, 19, true, 12);
  check("quick race on wasm-st gridCap=12 caps 19 -> 11 drivers", quickCapped.length === 11, String(quickCapped.length));
  const quickMobile = driversNow(null, 11, true, 5);
  check("quick race on gridCap=5 caps 11 -> 4 drivers", quickMobile.length === 4, String(quickMobile.length));
  const careerKept = driversNow({ drivers: careerRoster }, 2, true, 5);
  check(
    "career roster bypasses cap and preserves identity verbatim",
    careerKept === careerRoster &&
      careerKept.length === 6 &&
      careerKept[0].code === "CAR1" &&
      careerKept[5].name === "Career Six",
  );

  // Confirm drive-session.ts actually wires driversNow, the V4 grid's builder and applySettingsNow through the cap
  const driveSrc = readFileSync(path.join(here, "../drive-session.ts"), "utf8");
  check(
    "drive-session.ts preserves raceOverride?.drivers before quickRaceOpponentsNow",
    driveSrc.includes("raceOverride?.drivers ?? raceDriversFor(quickRaceOpponentsNow(opponents))"),
  );
  check(
    "drive-session.ts passes v4Play?.gridCap ?? v4ReportedGridCap() into activeGridCap",
    driveSrc.includes("activeGridCap(mobileClassGpu(), v4Play?.gridCap ?? v4ReportedGridCap())"),
  );
  // The settings' opponents to the V4 grid: the race setup, the cap, the builder, the one way a race takes its field
  // (a private room's AI cars take the same builder, `v4FieldOf`)
  const builder = driveSrc.slice(driveSrc.indexOf("const buildV4Field ="), driveSrc.indexOf("this.takeAiField ="));
  const fieldOf = driveSrc.slice(driveSrc.indexOf("const v4FieldOf ="), driveSrc.indexOf("const buildV4Field ="));
  check(
    "drive-session.ts builds the V4 grid of the race setup's opponents, capped",
    driveSrc.includes("raceSetupFor(raceOverride?.setup ?? settings.race, this.currentRace)") &&
      driveSrc.includes("Math.max(1, Math.min(opponents, quickRaceCapNow()))") &&
      builder.includes("const drivers = driversNow(raceSetupNow().opponents, aiCars);") &&
      builder.includes("return v4FieldOf(car, drivers, ") &&
      fieldOf.includes("new V4AiField(link, track, player, drivers, ") &&
      driveSrc.includes("this.takeAiField = () => buildV4Field(physics);"),
  );
  check(
    "drive-session.ts checks capped opponents in applySettingsNow's restart",
    driveSrc.includes("quickRaceOpponentsNow(next.race.opponents) !== quickRaceOpponentsNow(prev.race.opponents)"),
  );
  const rulesSrc = readFileSync(path.join(here, "../../components/menu/RaceRules.tsx"), "utf8");
  check(
    "RaceRules.tsx applies activeGridCap and clamps displayed value",
    rulesSrc.includes("activeGridCap(mobileClassGpu())") && rulesSrc.includes("String(effectiveOpponents)"),
  );
}

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} race-setup grid cap checks passed.`);
process.exit(failures ? 1 : 0);
