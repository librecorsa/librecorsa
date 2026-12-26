/**
 * The dry compound a car starts on when V4 drives it (`v4StartCompoundSlot`): a GT or prototype car whose medium is
 * another compound than its softest starts on the medium; every other car on its softest dry slot, as without V4. The
 * page uses it only behind `?sim=` (drive-session.ts), and the TS car's own start is unchanged.
 *
 * Run: npx tsx src/lib/sim/v4-start-compound-test.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { VEHICLE_MODELS } from "@/lib/cars/vehicle-models";
import { F12026CarSim } from "@/lib/sim/f12026-car/F12026CarSim";
import { V4FieldCar, type V4FieldPort } from "@/lib/sim/v4-field-car";
import { getActiveTrackData } from "@/lib/track-data";
import { carCompoundSlots, compoundForSlot, v4StartCompoundSlot, type CarPhysicsConfig } from "@/lib/sim/f12026-car/F12026CarConfig";
import { serializeCarConfigJson } from "@/lib/v4-session-adapter";
import type { VehicleModelId } from "@/types/f1";

const here = path.dirname(new URL(import.meta.url).pathname);

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}

type Slots = CarPhysicsConfig["compoundSlots"];
const slotsOf = (id: VehicleModelId): Slots => (JSON.parse(serializeCarConfigJson(id)) as { compoundSlots: Slots }).compoundSlots;

const ids = Object.keys(VEHICLE_MODELS) as VehicleModelId[];
const moved: string[] = [];
for (const id of ids) {
  const slots = slotsOf(id);
  const softest = carCompoundSlots(slots)[0];
  const start = v4StartCompoundSlot(slots);
  const family = /^PhysicsTyreCompound_(GT3|Proto)_/.test(slots.medium);
  const differs = slots.medium !== compoundForSlot(slots, softest);
  if (start !== softest) moved.push(`${id} (${compoundForSlot(slots, softest).replace("PhysicsTyreCompound_", "")} -> ${slots.medium.replace("PhysicsTyreCompound_", "")})`);
  check(`${id}: on its medium only on GT or prototype slicks where the medium is another compound, else its softest`, start === (family && differs ? "medium" : softest), `${start} ${softest} ${slots.medium}`);
  if (VEHICLE_MODELS[id].classId === "f1") check(`${id}: an F1-type car keeps today's start (its softest dry slot)`, start === softest, start);
}
console.log(`      on the medium under V4: ${moved.join(", ")}`);
for (const id of ["amg-gt3", "lc-gt3", "aston-vantage-gte", "porsche-911-rsr", "lc-lmdh"] as VehicleModelId[]) {
  check(`${id} starts on its medium under V4`, v4StartCompoundSlot(slotsOf(id)) === "medium");
}
check("lc26 and the 2007 F1 car keep the soft and the super soft", v4StartCompoundSlot(slotsOf("lc26")) === "soft" && v4StartCompoundSlot(slotsOf("f1-2007")) === "supersoft");

// The page: only behind `?sim=`, the TS physics' start and the path without V4 unchanged
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const session = strip(readFileSync(path.join(here, "../drive-session.ts"), "utf8"));
// What the page does with a car before V4 takes it is here (`fitSessionCar`), the headless lap tools' too
const fit = strip(readFileSync(path.join(here, "../v4-page-session.ts"), "utf8"));
const carSim = strip(readFileSync(path.join(here, "f12026-car/F12026CarSim.ts"), "utf8"));
const remote = readFileSync(path.join(here, "runtime/remote-car.ts"), "utf8");
check(
  "drive-session: a new car starts on V4's start only when V4 is asked for, the switch between cars keeps it, without V4 as before",
  /fitSessionCar\(car, \{\s*vehicle,\s*prev,\s*settings,\s*playerAids,\s*v4: v4Requested,\s*lineWaterMm: \(\) => getTrackEnv\(\)\.weather\.lineWaterMm,?\s*\}\)/.test(session) &&
    /car\.tireCompound = o\.v4\s*\? switchedCarCompound\(prev\.tireCompound, \[startOn\(prev\)\], \[startOn\(car\)\]\)\s*: switchedCarCompound\(prev\.tireCompound, prev\.tyreCompounds, car\.tyreCompounds\);/.test(fit) &&
    /if \(o\.v4\) car\.tireCompound = startOn\(car\);\s*car\.tireCompound = autoCompoundFor\(o\.lineWaterMm\(\), car\.tireCompound\);/.test(fit)
);
check(
  "drive-session: `v4Requested` is set before the first car is made",
  session.indexOf("const v4Requested = v4PhysicsRequested(") >= 0 && session.indexOf("const v4Requested = v4PhysicsRequested(") < session.indexOf("let physics = createCar(")
);
check("the TS car still starts on its softest dry slot", /this\.compound = carCompoundSlots\(this\.config\.compoundSlots\)\[0\];/.test(carSim) && /get v4StartCompound\(\): TireCompound \{\s*return v4StartCompoundSlot\(this\.config\.compoundSlots\);/.test(carSim));
check("a car the sim worker drives answers it from its page-side twin", /v4StartCompound: "local",/.test(remote));

// The AI's car starts on the same one: the page's stand-in for every car, and V4's own default (Rust), whose table is held here
const RUST = readFileSync(path.join(here, "../../../crates/lc-ai/tests/v4_start_compound.rs"), "utf8");
const rust = new Map([...RUST.matchAll(/^ {4}\("([a-z0-9-]+)", "([a-z]+)", \w+\),$/gm)].map((m) => [m[1], m[2]]));
check("the Rust table is read", rust.size >= 30, String(rust.size));
const line = getActiveTrackData(1200);
const port = { capMs: new Float64Array(20), biasM: new Float64Array(20), leadS: 0, pose: () => null, place: () => undefined } as unknown as V4FieldPort;
for (const id of ids) {
  const player = VEHICLE_MODELS[id].createSim(line, null) as F12026CarSim;
  if (!(player instanceof F12026CarSim)) continue;
  const start = player.v4StartCompound;
  const ai = V4FieldCar.of(player, 1, port);
  check(`${id}: the AI's car starts on the player's ${start}`, ai.tireCompound === start, ai.tireCompound);
  check(`${id}: V4 starts it on ${start} too`, !rust.has(id) || rust.get(id) === start, rust.get(id));
  // A second race, after a stop for the hards: the start's tyres again; rain tyres stay on
  ai.tireCompound = "hard";
  ai.resetToStartGrid(false, 3, 20, true);
  check(`${id}: a race run again starts on the ${start}`, ai.tireCompound === start, ai.tireCompound);
  ai.tireCompound = "wet";
  const rain = ai.tireCompound;
  ai.resetToStartGrid(false, 3, 20, true);
  check(`${id}: rain tyres stay on`, ai.tireCompound === rain, ai.tireCompound);
}

console.log(failures === 0 ? `All ${checks} V4 start compound checks passed.` : `${failures} of ${checks} checks failed.`);
process.exit(failures === 0 ? 0 : 1);
