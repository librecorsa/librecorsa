/**
 * The `vehicle_code` each car goes by on the V4 wire (`spawnCar`, `registerCarConfigJson`), and its config as the JSON
 * the Rust sim reads (`CarPhysicsConfig::from_json_str`).
 *
 * Codes 0 and 1 are the cars built into the sim (`crates/lc-sim/src/config/builtin.rs`): 0 the LC26, 1 the
 * Mercedes-AMG GT3 Evo. Every other car is registered from its JSON at run time before it is spawned, under the code
 * here. The table is append-only: a code, once given, is never moved or reused (the native sidecar and saved replays
 * may hold it), and a new car takes the next free code. It is a literal `Record` over `VehicleModelId`, so a car added
 * to the type does not compile until it has a code. A car with physics of its own (a mod's) has no place in it: it gets
 * a code of its own while the page runs, from `MOD_VEHICLE_CODES_FROM` up (`modVehicleCodeOf`).
 *
 * `carConfigToJson` writes a config exactly as the exporter that made `crates/lc-sim/data/*.json` does
 * (`crates/lc-sim/tests/oracle/gen_sim.mts`): keys in the object's order, numbers as JavaScript prints them (they
 * read back to the same double), −0 as `-0.0`, a lap-energy cap of +Infinity as the string `"Infinity"`, `undefined`
 * fields left out. Anything else JSON cannot hold stops it.
 *
 * Worker-safe: no DOM, no three.js, and no car config is imported here (the page's session adapter looks them up).
 */
import type { VehicleModelId } from "@/types/f1";

/** `VEHICLE_CODE_LC26` in builtin.rs */
export const VEHICLE_CODE_LC26 = 0;
/** `VEHICLE_CODE_AMG_GT3` in builtin.rs */
export const VEHICLE_CODE_AMG_GT3 = 1;

/** Every car's code: append-only (see above) */
export const VEHICLE_CODES: Readonly<Record<VehicleModelId, number>> = Object.freeze({
  lc26: VEHICLE_CODE_LC26,
  "amg-gt3": VEHICLE_CODE_AMG_GT3,
  lc25: 2,
  "f12026-car": 3,
  liana: 4,
  "mtr-496r": 5,
  "lc-lmdh": 6,
  "nissan-r33-jgtc": 7,
  "nissan-r32-jtcc": 8,
  "bmw-m1-procar": 9,
  "vw-scirocco-gtx": 10,
  "chaparral-2d": 11,
  "chaparral-2d-67": 12,
  "porsche-934-rsr": 13,
  "copa-montana": 14,
  "f1-2007": 15,
  cat04: 16,
  "bmw-m6-gt3": 17,
  "mx5-gt4": 18,
  "aston-vantage-gte": 19,
  "porsche-911-rsr": 20,
  "ferrari-488-gte": 21,
  "nissan-gtr-gt1": 22,
  "lc-gt3": 23,
  "zonda-c12r": 24,
  "ligier-jsp4": 25,
  "audi-r8-hit": 26,
  "oreca-07": 27,
  "vanwall-680": 28,
  ka100: 29,
  "mclaren-mp4-13": 30,
  "fr35-2014": 31,
  "mx5-cup": 32,
  euronascar: 33,
  "lamborghini-diablo-se30-jota": 34,
  "koenigsegg-agera-rs": 38,
  "legends-car": 35,
});

/**
 * The first code of the range for cars with physics of their own (a mod car's physics file, a converted car): given out
 * while the page runs, one to each such physics (`modVehicleCodeOf`), never kept anywhere. The table above grows by the
 * next free number from 36 and can never come near it
 */
export const MOD_VEHICLE_CODES_FROM = 0x4000_0000;

const modCodes = new WeakMap<object, number>();
let nextModCode = MOD_VEHICLE_CODES_FROM;

/**
 * The code the physics `own` goes by: its own as long as the page runs, never another's before or after it. So a mod and
 * the car it is made on, or two mods on one car, are different cars to the sim, in one race too
 */
export function modVehicleCodeOf(own: object): number {
  let code = modCodes.get(own);
  if (code === undefined) {
    code = nextModCode++;
    modCodes.set(own, code);
  }
  return code;
}

/** `code` is of the range for cars with physics of their own */
export const isModVehicleCode = (code: number): boolean => code >= MOD_VEHICLE_CODES_FROM;

const MODEL_OF_CODE: ReadonlyMap<number, VehicleModelId> = new Map(
  (Object.keys(VEHICLE_CODES) as VehicleModelId[]).map((id) => [VEHICLE_CODES[id], id] as const)
);

/** The code a car goes by on the wire (undefined for an id that is not a car) */
export function vehicleCodeOf(vehicle: VehicleModelId): number {
  return VEHICLE_CODES[vehicle];
}

/** The car a code names, or null */
export function vehicleModelOfCode(code: number): VehicleModelId | null {
  return MODEL_OF_CODE.get(code) ?? null;
}

/** The sim has this car built in: no `registerCarConfigJson` is needed before its spawn */
export function isBuiltinVehicleCode(code: number): boolean {
  return code === VEHICLE_CODE_LC26 || code === VEHICLE_CODE_AMG_GT3;
}

/** JSON pointers where +Infinity means "no lap-energy cap" and is written as the string "Infinity" */
const INFINITY_OK: ReadonlySet<string> = new Set(["/ers/deployPerLapJ", "/ers/harvestPerLapJ", "/electricDrive/deployPerLapJ"]);
/** The parts of a tyre compound a `rearOverride` may override */
const RIGHT_PARTS = ["modelData", "camberData", "pressureData", "thermalData"] as const;

function numText(v: number, ptr: string): string {
  if (Object.is(v, -0)) return "-0.0";
  if (Number.isFinite(v)) return String(v);
  if (v === Infinity && INFINITY_OK.has(ptr)) return '"Infinity"';
  throw new Error(`carConfigToJson: ${ptr}: ${v} has no JSON form here`);
}

/** An explicit `undefined` in a rear override would hide the base value when the axles are merged: refused */
function checkRearOverride(compound: Record<string, unknown>, ptr: string): void {
  const o = compound.rearOverride as Record<string, Record<string, unknown> | undefined> | undefined;
  if (!o) return;
  for (const part of RIGHT_PARTS) {
    const p = o[part];
    if (!p) continue;
    const base = compound[part] as Record<string, unknown> | undefined;
    for (const k of Object.keys(p)) {
      if (p[k] === undefined && base?.[k] !== undefined) throw new Error(`carConfigToJson: ${ptr}/rearOverride/${part}/${k}: undefined hides the base value`);
    }
  }
}

function toJson(v: unknown, ptr: string, indent: string): string {
  if (typeof v === "number") return numText(v, ptr);
  if (typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
  if (v === null || v === undefined || typeof v === "function" || typeof v === "bigint" || typeof v === "symbol") {
    throw new Error(`carConfigToJson: ${ptr}: ${String(v)} has no JSON form`);
  }
  const inner = indent + "  ";
  if (Array.isArray(v)) {
    if (v.length === 0) return "[]";
    if (v.every((x) => typeof x === "number")) return `[${v.map((x: number, i) => numText(x, `${ptr}/${i}`)).join(", ")}]`;
    return `[\n${v.map((x, i) => inner + toJson(x, `${ptr}/${i}`, inner)).join(",\n")}\n${indent}]`;
  }
  const obj = v as Record<string, unknown>;
  if (/^\/tyreCompounds\/[^/]+$/.test(ptr)) checkRearOverride(obj, ptr);
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined);
  if (keys.length === 0) return "{}";
  return `{\n${keys.map((k) => `${inner}${JSON.stringify(k)}: ${toJson(obj[k], `${ptr}/${k}`, inner)}`).join(",\n")}\n${indent}}`;
}

/**
 * A `CarPhysicsConfig` as the JSON `register_car_config_json` reads, byte for byte what the exporter writes (without
 * its trailing newline). Throws on a value JSON cannot hold
 */
export function carConfigToJson(config: object): string {
  return toJson(config, "", "");
}
