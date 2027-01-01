/**
 * Fuel load and lap time (verify-fuel-lap-time*.ts): a flying lap of RISE Motordrome on the autopilot, light, on the
 * default load and full, on Casual (the load and its mass kept, nothing burnt). More fuel is a slower lap, by a
 * believable amount per 10 kg. The modern and road cars drive the full lap (`rwanda_official`), the classics the short
 * one. Three laps a car take most of the time, so the cars are split into groups of about equal
 * driving time, one suite each, which the verify runner runs side by side.
 */
import { readFileSync } from "node:fs";
import { getActiveTrackData, setActiveTrack } from "../../src/lib/track-data";
import { FUEL_LOAD } from "../../src/lib/sim/car-setup";
import { SIM_REALISM_FLAGS } from "../../src/lib/sim/sim-realism";
import type { SimulatorCar } from "../../src/lib/sim/simulator-car";
import type { VehicleModelId } from "../../src/types/f1";
import { DT, track, withSetup, type TestTrack } from "./setup-cars";

export type FuelLapGroup = "modern" | "classic" | "road";

/** Every vehicle model in exactly one group: typed over VehicleModelId, so a new car fails to compile until it has one */
export const FUEL_LAP_GROUP: Record<VehicleModelId, FuelLapGroup> = {
  lc26: "modern",
  lc25: "modern",
  "f1-2007": "modern",
  "f12026-car": "modern",
  "amg-gt3": "modern",
  "lc-gt3": "modern",
  "bmw-m6-gt3": "modern",
  "mx5-gt4": "modern",
  "mx5-cup": "modern",
  "aston-vantage-gte": "modern",
  "porsche-911-rsr": "modern",
  "ferrari-488-gte": "modern",
  "nissan-gtr-gt1": "modern",
  "mtr-496r": "modern",
  "zonda-c12r": "modern",
  "ligier-jsp4": "modern",
  "audi-r8-hit": "modern",
  "oreca-07": "modern",
  "vanwall-680": "modern",
  "lc-lmdh": "modern",
  "nissan-r33-jgtc": "classic",
  "nissan-r32-jtcc": "classic",
  "bmw-m1-procar": "classic",
  "porsche-934-rsr": "classic",
  "mclaren-mp4-13": "classic",
  "fr35-2014": "modern",
  "copa-montana": "modern",
  euronascar: "modern",
  "legends-car": "modern",
  liana: "road",
  "vw-scirocco-gtx": "road",
  "lamborghini-diablo-se30-jota": "road",
  "amg-gt63-safety-car": "road",
  "chaparral-2d": "road",
  "chaparral-2d-67": "road",
  ka100: "road",
  cat04: "road",
};

/**
 * Cars of the modern and road groups that stay on the short lap. Measured 2026-12-30: the Liana and the KA100 need more
 * than the 240 s limit for a full lap.
 */
const SHORT_LAP: readonly VehicleModelId[] = ["liana", "ka100"];

type Massy = SimulatorCar & { setSimRealism?: (f: (typeof SIM_REALISM_FLAGS)["full"]) => void };

const lapS = (v: VehicleModelId, fuelKg: number, lap: TestTrack) => {
  const car = withSetup(v, { fuelDeltaKg: fuelKg - FUEL_LOAD[v].defaultKg }, lap);
  (car as Massy).setSimRealism?.(SIM_REALISM_FLAGS.casual);
  car.resetToStartGrid(true);
  car.aiAutopilot = true;
  const lap0 = car.telemetry.lapCount;
  for (let t = 0; t < 240 && car.telemetry.lapCount < lap0 + 1; t += DT) car.step(DT, {});
  return car.telemetry.lapCount === lap0 + 1 && car.telemetry.lastLapTimeMs !== null ? car.telemetry.lastLapTimeMs / 1000 : Number.NaN;
};

/** Runs the checks for one group's cars; exits 1 on the first failure */
export function runFuelLapChecks(group: FuelLapGroup): void {
  let passed = 0;
  const check = (name: string, cond: boolean, detail = "") => {
    if (!cond) {
      console.error(`FAIL ${name} ${detail}`);
      process.exit(1);
    }
    passed++;
    console.log(`  ok  ${name}${detail ? `  (${detail})` : ""}`);
  };
  console.log(`Fuel load: lap time (${group} cars)`);
  // The short lap's new link (RISE 0.5) has fewer and lighter stops, and on it the fuel's cost got lost in the
  // autopilot's scatter. Measured 2026-12-30: BMW M6 GT3 138.83 / 138.75 / 139.25 s and Diablo 0.0499 s per 10 kg on
  // the short lap; 158.75 / 158.88 / 159.47 s and 0.062 on the full one
  const onFull = group !== "classic";
  const full = () => {
    setActiveTrack("rwanda_official", JSON.parse(readFileSync("public/tracks/rwanda_official/track_data.json", "utf8")));
    return getActiveTrackData();
  };
  // Short-lap cars first: `track` is the short lap, which is active until `full` switches
  const cars = (Object.keys(FUEL_LAP_GROUP) as VehicleModelId[]).filter((id) => FUEL_LAP_GROUP[id] === group);
  const isShort = (v: VehicleModelId) => !onFull || SHORT_LAP.includes(v);
  let fullLap: TestTrack | null = null;
  for (const v of [...cars.filter(isShort), ...cars.filter((id) => !isShort(id))]) {
    const lap = isShort(v) ? track : (fullLap ??= full());
    const f = FUEL_LOAD[v];
    const light = lapS(v, f.minKg, lap);
    const base = lapS(v, f.defaultKg, lap);
    const heavy = lapS(v, f.maxKg, lap);
    const per10 = ((heavy - light) / (f.maxKg - f.minKg)) * 10;
    check(
      `${v}: more fuel, slower lap`,
      // The LC26's autopilot drives the track's fixed speed profile, so a light car can't corner faster on it and
      // only gains on the exits: there it has to be no slower than the default, not strictly quicker
      // A car whose default load is its full tank drives one load for both, so there the two laps are equal
      (v === "lc26" ? light <= base + 0.1 : light < base) && (f.defaultKg === f.maxKg ? base === heavy : base < heavy) && per10 > 0.05 && per10 < 1,
      `${light.toFixed(3)} / ${base.toFixed(3)} / ${heavy.toFixed(3)} s at ${f.minKg} / ${f.defaultKg} / ${f.maxKg} kg, ${per10.toFixed(3)} s per 10 kg`
    );
  }
  console.log(`\nAll ${passed} fuel lap time checks (${group} cars) passed.`);
}
