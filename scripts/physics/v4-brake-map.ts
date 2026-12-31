/**
 * Measures where each car's wheels lock on V4 and writes the table the controller's brake curve is made from
 * (src/lib/input/v4-brake-map.ts). Run it again whenever a V4 change moves the brakes, the tyres or a car:
 * `verify-v4-brake-table` fails until the table is of the physics it ships with.
 *
 *   npx tsx scripts/physics/v4-brake-map.ts            measure every car (about 15 minutes) and write both files
 *     --cars <a,b>      measure these cars only (a new car is added) and keep every other car's rows as they are
 *     --engine <dir>    the checkout whose crates are measured (default: this one)
 *     --test <name>     the measuring test's name there (default: v4_brake_window)
 *     --raw <file>      take a finished measurement (the JSON the test writes) instead of running it
 *
 * The car configs are this checkout's (`serializeCarConfigEnvelopeJson`), so an `--engine` from another commit is
 * measured on the cars of this one. The measuring is `crates/lc-ai/tests/v4_brake_window.rs`; what its numbers mean is
 * at its top. Writes:
 *   scripts/physics/v4-brake-windows.json    every measured row, for the checks and for a look at a car
 *   src/lib/input/v4-brake-map-table.ts      the few numbers per car the game reads
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { VehicleModelId } from "../../src/types/f1";
import { VEHICLE_CODES } from "../../src/lib/sim/transport/vehicle-codes";
import { serializeCarConfigEnvelopeJson, v4BrakeFrontShare } from "../../src/lib/v4-aids-serializer";
import { biasPct } from "../../src/lib/sim/v4-brake-bias";
import { clampTunerToCarSheet } from "../../src/lib/sim/setup-sheet";
import { TABLE_FILE, WINDOWS_FILE, tableSource, windowsSource, type MeasuredCar, type MeasuredFleet } from "../lib/v4-brake-windows";

/**
 * Dry at every speed, at the default bias and 10 points either way of it (so both axles are seen to lock), or as far as
 * the car's own dial goes: no player can set more, and V4 holds the bias inside it. Wet to check on
 */
const DRY_KMH = [70, 100, 120, 160, 200, 250];
const WET_KMH = [70, 120, 200];
const casesOf = (car: VehicleModelId) => [
  ...[0, biasMove(car, -0.1), biasMove(car, 0.1)].flatMap((bias) => DRY_KMH.map((kmh) => ({ car, kmh, bias }))),
  ...WET_KMH.map((kmh) => ({ car, kmh, water: 1 })),
];

/** `move` (a share of the brake, + forward) from the car's own bias on V4, cut to what its garage lets a player dial */
function biasMove(car: VehicleModelId, move: number): number {
  const own = biasPct(v4BrakeFrontShare(car));
  const dialled = clampTunerToCarSheet(car, { brakeBiasPct: own + 100 * move }, true).brakeBiasPct;
  // (a car with no dial is moved all the same: that is how its other axle is seen to lock)
  return dialled === undefined ? move : Math.round((dialled - own) * 10) / 1000;
}

/** The measuring test's own JSON */
interface Raw {
  physicsRevision: number;
  cars: MeasuredCar[];
}

const root = path.resolve(__dirname, "../..");
const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? undefined : args[i + 1];
};

const chosen = opt("cars")?.split(",");
const unknown = chosen?.filter((id) => !(id in VEHICLE_CODES));
if (unknown?.length) throw new Error(`no such car: ${unknown.join(", ")}`);

function measure(): Raw {
  const engine = path.resolve(opt("engine") ?? root);
  // (left in the system's temporary folder: the raw JSON is what `--raw` takes)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v4-brake-map-"));
  const fleet = path.join(dir, "fleet");
  fs.mkdirSync(fleet);
  for (const id of Object.keys(VEHICLE_CODES) as VehicleModelId[]) {
    fs.writeFileSync(path.join(fleet, `${id}.json`), serializeCarConfigEnvelopeJson(id));
  }
  const out = path.join(dir, "windows.json");
  const run = spawnSync("cargo", ["test", "-j", "4", "--release", "-p", "lc-ai", "--test", opt("test") ?? "v4_brake_window", "--", "--nocapture"], {
    cwd: engine,
    stdio: "inherit",
    env: {
      ...process.env,
      LC_BRAKE_WINDOW_FLEET: fleet,
      LC_BRAKE_WINDOW_CASES: JSON.stringify((Object.keys(VEHICLE_CODES) as VehicleModelId[]).flatMap(casesOf)),
      LC_BRAKE_WINDOW_OUT: out,
      ...(chosen && { LC_BRAKE_WINDOW_CARS: chosen.join(",") }),
    },
  });
  if (run.status !== 0) throw new Error(`the measurement failed (exit ${run.status ?? run.signal})`);
  console.log(`raw measurement: ${out}`);
  return JSON.parse(fs.readFileSync(out, "utf8")) as Raw;
}

/** The measurement as it is kept: pedals to the 0.001 they were read to, and the tyre each car is on */
function kept(raw: Raw): MeasuredFleet {
  const r3 = <T extends null | undefined>(v: number | T) => (typeof v === "number" ? Math.round(v * 1000) / 1000 : v);
  return {
    physicsRevision: raw.physicsRevision,
    cars: raw.cars.map((c) => ({
      id: c.id,
      key: c.key,
      bias: c.bias,
      windows: c.windows.map((w) => ({
        kmh: w.kmh,
        water: w.water,
        bias: w.bias,
        gear: w.gear,
        g: r3(w.g),
        best: r3(w.best),
        from: r3(w.from),
        lock: r3(w.lock),
        wheel: w.wheel,
        free: r3(w.free),
        catch: r3(w.catch),
      })),
    })),
  };
}

/** The measured rows of the cars `ids`, among the rows kept of every other car, by id */
function merged(now: MeasuredFleet, ids: string[]): MeasuredFleet {
  const was = JSON.parse(fs.readFileSync(path.join(root, WINDOWS_FILE), "utf8")) as MeasuredFleet;
  if (was.physicsRevision !== now.physicsRevision) {
    throw new Error(`the other cars were measured on V4 revision ${was.physicsRevision}, these on ${now.physicsRevision}: measure every car`);
  }
  const cars = Object.keys(VEHICLE_CODES).sort().map((id) => (ids.includes(id) ? now : was).cars.find((c) => c.id === id));
  return { ...was, cars: cars.filter((c) => c !== undefined) };
}

const rawFile = opt("raw");
const measured = kept(rawFile ? (JSON.parse(fs.readFileSync(rawFile, "utf8")) as Raw) : measure());
const notMeasured = chosen?.filter((id) => !measured.cars.some((c) => c.id === id));
if (notMeasured?.length) throw new Error(`not measured: ${notMeasured.join(", ")}`);
const fleet = chosen ? merged(measured, chosen) : measured;
const missing = Object.keys(VEHICLE_CODES).filter((id) => !fleet.cars.some((c) => c.id === id));
if (missing.length) throw new Error(`not measured: ${missing.join(", ")}`);
fs.writeFileSync(path.join(root, WINDOWS_FILE), windowsSource(fleet));
fs.writeFileSync(path.join(root, TABLE_FILE), tableSource(fleet));
console.log(`${fleet.cars.length} cars on V4 revision ${fleet.physicsRevision}: ${WINDOWS_FILE}, ${TABLE_FILE}`);
