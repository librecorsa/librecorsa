/**
 * An AI race the simulation worker runs with Fuel use on: the load its field puts in the player's car reaches the
 * page's twin of it, which is what V4 is told (`v4SessionState`: the race's need, its offset, burning). Without it V4
 * would race on the garage's load and burn nothing while the session says otherwise. Headless: the worker's side in
 * this process behind the same messages (`loopbackTransport`), as scripts/verify/verify-worker-race.ts runs it.
 *
 *  1. Fuel use on: the twin's need is the field's for the player (ownOffset true), burning, the same as a field on the
 *     page gives its player from the same start.
 *  2. The race ends (the session leaves it, as drive-session.ts does): the twin is back on the garage's load.
 *  3. Fuel use off: the twin has no race load and burns nothing.
 *
 * Run: npx tsx src/lib/sim/runtime/worker-race-fuel-test.ts   (needs the dev circuit: npm run fetch-dev-content)
 */
import { readFileSync } from "node:fs";
import { vehicleModelSpec } from "@/lib/cars/vehicle-models";
import { AiOpponentField, aiDriversFor } from "@/lib/sim/ai-opponents";
import { createSimHost, loopbackTransport } from "@/lib/sim/runtime/sim-host";
import { SIM_TICK_S } from "@/lib/sim/runtime/sim-protocol";
import { WorkerAiField } from "@/lib/sim/runtime/worker-ai-field";
import type { SimulatorCar } from "@/lib/sim/simulator-car";
import { TrackEnvironment } from "@/lib/sim/track-environment";
import { DEFAULT_SESSION_CONDITIONS } from "@/lib/sim/weather";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "@/lib/track-data";
import { newV4SessionState } from "@/lib/v4-session-inputs";
import type { VehicleModelId } from "@/types/f1";
import { loadGlbGeometry } from "../../../../scripts/lib/glb-geometry";
import { missingCircuitFile } from "../../../../scripts/lib/hosted-files";

let failed = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

const trackId = "rwanda_official_short";
const vehicle: VehicleModelId = "amg-gt3";
const OPPONENTS = 3;
const SKILL = 80;
const SEED = 4242;

const missing = missingCircuitFile(trackId);
if (missing) {
  console.log(`SKIP  ${trackId}: ${missing} isn't here (npm run fetch-dev-content)`);
  process.exit(0);
}
setActiveTrack(trackId, JSON.parse(readFileSync(`public/tracks/${trackId}/track_data.json`, "utf8")) as RawTrackJson);
const track = getActiveTrackData(1200);
const root = loadGlbGeometry(`public${track.meshUrl}`);
const conditions = { ...DEFAULT_SESSION_CONDITIONS, weather: "clear" as const };

function setUp(car: SimulatorCar): void {
  car.aiAutopilot = false;
  car.assistPreset = "semi_pro";
  car.autoGearbox = true;
  car.aeroPreset = "balanced";
  car.tireCompound = "medium";
  car.resetToStartGrid(false);
}
function setUpRace(field: { raceLaps: number; gridOrder: string; playerGrid: string; fuelUse: boolean }, fuelUse: boolean): void {
  field.raceLaps = 3;
  field.gridOrder = "qualifying";
  field.playerGrid = "middle";
  field.fuelUse = fuelUse;
}
const stateOf = (car: SimulatorCar) => {
  const s = newV4SessionState();
  car.v4SessionState?.(s);
  return s;
};

// The load a field on the page gives its player from the same start
const pagePlayer = vehicleModelSpec(vehicle).createSim(track, root);
setUp(pagePlayer);
const pageField = new AiOpponentField(track, pagePlayer, aiDriversFor(OPPONENTS), new TrackEnvironment(track, conditions), { skill: SKILL, seed: SEED });
setUpRace(pageField as never, true);
pageField.startRace(true);
const pageLoad = pageField.playerRaceFuel;
check("1. a field on the page fills its player for the race", pageLoad !== null && pageLoad.needKg > 0 && pageLoad.ownOffset, JSON.stringify(pageLoad));

/** A worker race from the grid: a few frames of the game after its start; the page's car (the stand-in) back */
function workerRace(fuelUse: boolean) {
  const loop = loopbackTransport();
  const host = createSimHost(loop.transport, loop.wallNowMs);
  const car = host.adopt(vehicleModelSpec(vehicle).createSim(track, root), vehicle, root);
  setUp(car);
  host.endFrame(true);
  const link = host.raceLink();
  if (!link) throw new Error("the worker has no car ready for a race");
  const race = new WorkerAiField(link, new TrackEnvironment(track, conditions), car, OPPONENTS, SKILL, () => car.groundQuery ?? null);
  race.seed = SEED;
  setUpRace(race as never, fuelUse);
  const before = stateOf(car);
  race.startRace(true);
  for (let t = 0; t < 10; t++) {
    car.step(SIM_TICK_S, {});
    loop.advance(SIM_TICK_S);
    host.endFrame(true);
    race.update();
  }
  const workerCar = loop.runtime.simulatedCar as SimulatorCar;
  return { car, race, before, during: stateOf(car), worker: stateOf(workerCar), field: loop.runtime.raceField };
}

// 1
{
  const r = workerRace(true);
  const load = r.field?.playerRaceFuel ?? null;
  check("1. before the start the twin has no race load", Number.isNaN(r.before.raceFuelNeedKg) && !r.before.burnsFuel);
  check("1. the worker's field fills the player", load !== null && load.ownOffset, JSON.stringify(load));
  check(
    "1. the twin (what V4 is told) has the worker's car's load",
    r.during.raceFuelNeedKg === r.worker.raceFuelNeedKg && r.during.raceFuelOwnOffset && r.worker.raceFuelOwnOffset,
    `twin ${r.during.raceFuelNeedKg} kg, worker ${r.worker.raceFuelNeedKg} kg`
  );
  check("1. … and burns, as the worker's car does", r.during.burnsFuel && r.worker.burnsFuel);
  check(
    "1. … the load the page's field gives its player",
    pageLoad !== null && Math.abs(r.during.raceFuelNeedKg - pageLoad.needKg) < 1e-9,
    `${r.during.raceFuelNeedKg} vs ${pageLoad?.needKg}`
  );

  // 2: the session leaves the race (drive-session.ts: the field disposed, the race's fuel taken out)
  r.race.dispose();
  r.car.setRaceFuel?.(null);
  const after = stateOf(r.car);
  check("2. the race over: the twin is back on the garage's load, burning none", Number.isNaN(after.raceFuelNeedKg) && !after.burnsFuel);
}

// 3
{
  const r = workerRace(false);
  check("3. Fuel use off: no race load in the worker's car", Number.isNaN(r.worker.raceFuelNeedKg) && !r.worker.burnsFuel);
  check("3. … nor in the twin", Number.isNaN(r.during.raceFuelNeedKg) && !r.during.burnsFuel);
  r.race.dispose();
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
