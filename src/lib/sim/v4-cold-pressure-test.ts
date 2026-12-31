/**
 * The cold pressures V4 gives a car's slicks (v4-cold-pressure.ts), headlessly:
 *
 *  1. The table is the Rust one's, inside each garage's range.
 *  2. An untouched car's garage shows them, and V4 gets them on every slick; its rain tyres keep their config's.
 *  3. A pressure the player sets is theirs, over a change of tyres too, until they set it back.
 *  4. A saved setup from before V4 had its own: four pressures that are all the config's give way to V4's, any other set
 *     stays; one saved since is read as it stands.
 *  5. The game's own physics, a converted car and every other car keep their config's.
 *
 * Run: npx tsx src/lib/sim/v4-cold-pressure-test.ts   (needs the dev circuit: npm run fetch-dev-content)
 */
import { readFileSync } from "node:fs";
import { VEHICLE_MODELS } from "@/lib/cars/vehicle-models";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "@/lib/track-data";
import { v4ColdPressures } from "@/lib/v4-aids-serializer";
import { newV4SessionState } from "@/lib/v4-session-inputs";
import { axlePressures, type VehicleModelId, type WheelPressures } from "@/types/f1";
import { missingCircuitFile } from "../../../scripts/lib/hosted-files";
import { compoundData, compoundForSlot } from "./f12026-car/F12026CarConfig";
import { defaultColdPressurePsi } from "./f12026-car/VehiclePhysics";
import type { SimulatorCar } from "./simulator-car";
import { loadTyreSetup, saveTyreSetup, TYRE_SETUP_LIMITS } from "./tyre-setup";
import { V4_COLD_PRESSURE_PSI } from "./v4-cold-pressure";

let failed = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};
const none = (name: string, bad: string[]) => check(name, bad.length === 0, bad.join("; "));
const same = (a: WheelPressures, b: WheelPressures) => (["fl", "fr", "rl", "rr"] as const).every((k) => Math.abs(a[k] - b[k]) < 1e-9);
const show = (p: WheelPressures) => `${p.fl}, ${p.fr}, ${p.rl}, ${p.rr}`;

const trackId = "rwanda_official_short";
const missing = missingCircuitFile(trackId);
if (missing) {
  console.log(`SKIP  ${trackId}: ${missing} isn't here (npm run fetch-dev-content)`);
  process.exit(0);
}
setActiveTrack(trackId, JSON.parse(readFileSync(`public/tracks/${trackId}/track_data.json`, "utf8")) as RawTrackJson);
const track = getActiveTrackData(1200);

const OWN = Object.entries(V4_COLD_PRESSURE_PSI) as [VehicleModelId, readonly [number, number]][];
const configOf = (id: VehicleModelId) => VEHICLE_MODELS[id].simProfile!.config;
/** The player's car as drive-session.ts makes it */
const make = (id: VehicleModelId, onV4 = true): SimulatorCar => {
  const car = VEHICLE_MODELS[id].createSim(track, null);
  if (onV4) car.useV4ColdPressures?.(v4ColdPressures(id));
  car.resetToStartGrid(false);
  return car;
};
const state = newV4SessionState();
const sent = (car: SimulatorCar): WheelPressures => {
  car.v4SessionState!(state);
  const [fl, fr, rl, rr] = state.coldPsi;
  return { fl, fr, rl, rr };
};
/** What a slot's tyre comes at in the config, front and rear */
const configs = (id: VehicleModelId, slot: SimulatorCar["tireCompound"]): WheelPressures => {
  const psi = defaultColdPressurePsi(compoundData(configOf(id), compoundForSlot(configOf(id).compoundSlots, slot)));
  return axlePressures(psi, psi);
};
const isRain = (id: VehicleModelId, slot: SimulatorCar["tireCompound"]) => compoundData(configOf(id), compoundForSlot(configOf(id).compoundSlots, slot)).wetTraits !== undefined;

// 1. The table
{
  const rust = /pub fn cold_pressure_psi\([\s\S]*?\n}/.exec(readFileSync("crates/lc-ai/src/v4_calibration.rs", "utf8"))?.[0] ?? "";
  const rows = Object.fromEntries([...rust.matchAll(/"([\w-]+)" => Some\(\[([\d.]+), ([\d.]+)\]\)/g)].map((m) => [m[1]!, [Number(m[2]), Number(m[3])]]));
  const sorted = (o: object) => JSON.stringify(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
  check("1. the table is the Rust one's", OWN.length > 0 && sorted(rows) === sorted(V4_COLD_PRESSURE_PSI), JSON.stringify(rows));
  none("1. inside each garage's range", OWN.filter(([id, psi]) => psi.some((p) => p < TYRE_SETUP_LIMITS[id].pressurePsi.min || p > TYRE_SETUP_LIMITS[id].pressurePsi.max)).map(([id]) => id));
}

// 2. Untouched
for (const [id, own] of OWN) {
  const car = make(id);
  const bad: string[] = [];
  let slicks = 0;
  for (const slot of car.tyreCompounds ?? []) {
    car.tireCompound = slot;
    const due = isRain(id, slot) ? configs(id, slot) : axlePressures(...own);
    if (!isRain(id, slot)) slicks++;
    if (!same(car.getTyreSetup().coldPressurePsi, due)) bad.push(`the garage shows ${slot} at ${show(car.getTyreSetup().coldPressurePsi)}`);
    if (!same(sent(car), due)) bad.push(`V4 gets ${slot} at ${show(sent(car))}`);
  }
  none(`2. ${id}: ${own.join(" / ")} psi on ${slicks} slicks`, slicks > 0 ? bad : ["no slick"]);
}

// 3. The player's own
for (const [id, own] of OWN) {
  const car = make(id);
  const setup = car.getTyreSetup();
  car.setTyreSetup({ ...setup, coldPressurePsi: { ...setup.coldPressurePsi, rl: own[1] + 1.5 } });
  const due = { ...axlePressures(...own), rl: Math.round((own[1] + 1.5) * 10) / 10 };
  const dry = (car.tyreCompounds ?? []).filter((s) => !isRain(id, s));
  car.tireCompound = dry.at(-1)!;
  const after = sent(car);
  car.setTyreSetup(setup);
  check(`3. ${id}: a rear left set 1.5 psi higher stays over a change of tyres, and goes back`, same(after, due) && same(sent(car), axlePressures(...own)), show(after));
}

// 4. Saved setups
{
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  const camberDeg = { front: -3, rear: -2 };
  const old = (id: VehicleModelId, coldPressurePsi: WheelPressures) => store.set(`bugesera.tyreSetup.${id}`, JSON.stringify({ coldPressurePsi, camberDeg }));
  for (const [id, own] of OWN) {
    const was = configs(id, "medium");
    old(id, was);
    const untouched = loadTyreSetup(id, true);
    check(`4. ${id}: a setup saved with the config's ${was.fl} all round has V4's own, and its cambers`, !!untouched && same(untouched.coldPressurePsi, axlePressures(...own)) && untouched.camberDeg.front === -3, untouched ? show(untouched.coldPressurePsi) : "none");
    check(`4. ${id}: … and the config's in the game's own physics`, same(loadTyreSetup(id)!.coldPressurePsi, was));
    const changed = { ...was, rr: was.rr + 1 };
    old(id, changed);
    check(`4. ${id}: one with a pressure the player set stays whole`, same(loadTyreSetup(id, true)!.coldPressurePsi, changed));
    saveTyreSetup(id, { coldPressurePsi: was, camberDeg });
    check(`4. ${id}: one saved since at the config's pressure is the player's`, same(loadTyreSetup(id, true)!.coldPressurePsi, was));
  }
}

// 5. Everything else
{
  const bad: string[] = [];
  for (const id of Object.keys(VEHICLE_MODELS) as VehicleModelId[]) {
    const [game, v4] = [make(id, false), make(id)];
    if (!game.v4SessionState) continue;
    for (const slot of game.tyreCompounds ?? []) {
      game.tireCompound = v4.tireCompound = slot;
      if (Math.abs(sent(game).fl - configs(id, slot).fl) > 1e-9) bad.push(`${id} ${slot} without V4: ${show(sent(game))}`);
      if (!V4_COLD_PRESSURE_PSI[id] && !same(sent(game), sent(v4))) bad.push(`${id} ${slot} on V4: ${show(sent(v4))}`);
    }
  }
  none("5. the game's own physics and every other car keep their config's", bad);
  const [id] = OWN[0]!;
  check("5. a converted car on such a model keeps its own", v4ColdPressures(id, VEHICLE_MODELS[id].simProfile) === undefined);
}

console.log(`\nV4 cold pressures: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
