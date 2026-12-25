/**
 * Which cars' rear tyres limit a controller's stick on V4 (`V4_PAD_REAR_LIMIT_CARS`, v4-pad-steer.ts), as the driver-aids
 * JSON sends it, for every car on every assist preset and pad steering:
 *
 *  1. No GT3 and no GTE has it: a stick held in one steers as it did before the rear limit was made.
 *  2. The measured cars have it, and nobody else does: a new car is added here and there once it has been measured.
 *  3. The JSON always says which, as true or false (V4 takes one that does not as true).
 *  4. A car asked for by its garage id has its model's.
 *
 * Run: npm run verify v4-pad-rear-limit
 */
import { CARS } from "@/lib/cars/car-registry";
import { VEHICLE_MODELS } from "@/lib/cars/vehicle-models";
import { DEFAULT_PLAYER_SETTINGS } from "@/lib/settings/player-settings";
import { driverAids, serializeDriverAidsJson, type DriverAidsJson } from "@/lib/v4-aids-serializer";
import { V4_PAD_REAR_LIMIT_CARS, V4_PAD_REAR_LIMIT_FIELD, type V4PadSteerVariant } from "@/lib/input/v4-pad-steer";
import type { AssistPreset, VehicleModelId } from "@/types/f1";

let failures = 0;
let checks = 0;
function check(name: string, bad: readonly string[]): void {
  checks++;
  if (bad.length > 0) failures++;
  console.log(`${bad.length === 0 ? "PASS " : "FAIL "} ${name}${bad.length === 0 ? "" : `: ${bad.slice(0, 5).join("; ")}`}`);
}

const GT3_AND_GTE: readonly VehicleModelId[] = ["amg-gt3", "lc-gt3", "bmw-m6-gt3", "aston-vantage-gte", "porsche-911-rsr", "ferrari-488-gte"];
const MEASURED: readonly VehicleModelId[] = [
  "cat04",
  "chaparral-2d",
  "chaparral-2d-67",
  "fr35-2014",
  "lamborghini-diablo-se30-jota",
  "legends-car",
  "liana",
  "mclaren-mp4-13",
  "nissan-r33-jgtc",
  "porsche-934-rsr",
  "zonda-c12r",
];

const vehicles = Object.keys(VEHICLE_MODELS) as VehicleModelId[];
const presets: readonly AssistPreset[] = ["assisted", "semi_pro", "pro"];
const variants: readonly (V4PadSteerVariant | null)[] = [null, "a", "b", "c", "d", "e", "f"];
const levels = { tcLevel: 3, tc2Level: 4, tcSlipAngleLevel: 0, absLevel: 2 };

/** The rear limit as sent, over every preset and pad steering: one value, or "mixed" */
function sent(id: Parameters<typeof driverAids>[0]): unknown {
  const all = new Set<unknown>();
  for (const assistPreset of presets)
    for (const variant of variants) {
      const j = JSON.parse(serializeDriverAidsJson(id, { ...DEFAULT_PLAYER_SETTINGS, assistPreset }, levels, true, false, variant)) as DriverAidsJson;
      all.add((j.car as Record<string, unknown>)[V4_PAD_REAR_LIMIT_FIELD]);
    }
  return all.size === 1 ? [...all][0] : "mixed";
}

const limit = new Map(vehicles.map((v) => [v, sent(v)]));
check(`the JSON says true or false for every car (${vehicles.length} cars × ${presets.length} presets × ${variants.length} pad steerings)`, vehicles.filter((v) => typeof limit.get(v) !== "boolean").map((v) => `${v} ${String(limit.get(v))}`));
check("every GT3 and GTE steers without it", GT3_AND_GTE.filter((v) => limit.get(v) !== false));
// (by its name too, so a GT3 or GTE that joins the game later is caught)
check("nor has any car with GT3 or GTE in its id", [...V4_PAD_REAR_LIMIT_CARS].filter((v) => /gt3|gte/.test(v)));
check(`the ${MEASURED.length} cars a held stick swung or spun have it`, MEASURED.filter((v) => limit.get(v) !== true));
check("and no other car", vehicles.filter((v) => limit.get(v) === true && !MEASURED.includes(v)));
check(`a car by its garage id has its model's (${CARS.length} cars)`, CARS.filter((c) => sent(c.id) !== V4_PAD_REAR_LIMIT_CARS.has(c.physics)).map((c) => c.id));

console.log(`\n${checks - failures}/${checks} passed`);
if (failures > 0) process.exit(1);
