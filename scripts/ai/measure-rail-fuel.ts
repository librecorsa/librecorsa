/**
 * Each car's full-physics lap of fuel against its Tier 3 rail lap's (src/lib/sim/race-fuel.ts `RAIL_FUEL_TRIM`): the
 * fuel a copy of the car burns over a flying lap of its class's line on its own physics (the autopilot at the pace the
 * race measures at, `RACE_FUEL_PACE`, on the fastest plan an AI car builds there) and over the same lap on the rail as
 * the race measures it (`SimulatorCar.raceFuelLap`). Prints each lap and the trim to put in the table: the most over
 * the circuits, rounded up to 0.01. A full-physics lap more than 20 % slower than the rail's (the autopilot went off)
 * is left out.
 *
 *   npx tsx scripts/ai/measure-rail-fuel.ts [--cars amg-gt3,lc26,...|all]
 *     [--tracks spielberg,monaco,sebring,norisring,speedvegas_kart]
 *
 * Run it with the trims set to 1 (an empty table) to measure them afresh; with the table filled it prints how far each
 * trimmed rail lap is from the full-physics one.
 */
import { readFileSync } from "node:fs";
import { createVehicleSim, VEHICLE_MODELS } from "../../src/lib/cars/vehicle-models";
import { raceFuelPlanGrip } from "../../src/lib/sim/ai-opponents";
import { aiTrackFor } from "../../src/lib/sim/ai/ai-track";
import { driveLineOf, makeDrivePlan } from "../../src/lib/sim/ai/drive-plan";
import { carLimitsFor } from "../../src/lib/sim/ai/ggv";
import { F12026CarSim } from "../../src/lib/sim/f12026-car/F12026CarSim";
import { RACE_FUEL_PACE, railFuelTrim } from "../../src/lib/sim/race-fuel";
import { aiLineOffsetM } from "../../src/lib/sim/speed-profile";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "../../src/lib/track-data";
import type { VehicleModelId } from "../../src/types/f1";
import { loadGlbGeometry } from "../lib/glb-geometry";
import { missingCircuitFile } from "../lib/hosted-files";

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const carsArg = arg("cars") ?? "all";
const cars = (carsArg === "all" ? Object.keys(VEHICLE_MODELS) : carsArg.split(",")) as VehicleModelId[];
const tracks = (arg("tracks") ?? "spielberg,monaco,sebring,norisring,speedvegas_kart").split(",");

/** A full-physics lap this much slower than the rail's went off its line */
const SLOW_LAP = 1.2;
const DT = 1 / 120;

/** Fuel and time of the first whole lap after a flying start, on the car's own physics at the measured pace */
function physicsLap(host: F12026CarSim, plan: ReturnType<typeof makeDrivePlan>): { kg: number; lapS: number } | null {
  const car = host.createAiPeerCar();
  car.aiAutopilot = true;
  car.aiPaceScale = RACE_FUEL_PACE;
  car.aiPlan = plan;
  car.resetToStartGrid(true, 0, undefined, false, true);
  car.setRaceFuel({ needKg: 1e3, ownOffset: false });
  const lap0 = car.telemetry.lapCount;
  let fuel0 = -1;
  for (let t = 0; t < 900; t += DT) {
    car.step(DT, {});
    const laps = car.telemetry.lapCount - lap0;
    if (laps === 1 && fuel0 < 0) fuel0 = car.telemetry.fuelKg;
    if (laps >= 2) return { kg: fuel0 - car.telemetry.fuelKg, lapS: (car.telemetry.lastLapTimeMs ?? 0) / 1000 };
  }
  return null;
}

const ratios = new Map<VehicleModelId, number[]>();
for (const trackId of tracks) {
  const missing = missingCircuitFile(trackId);
  if (missing) {
    console.log(`SKIP  ${trackId}: ${missing} isn't here`);
    continue;
  }
  setActiveTrack(trackId, JSON.parse(readFileSync(`public/tracks/${trackId}/track_data.json`, "utf8")) as RawTrackJson);
  const track = getActiveTrackData(1200);
  const root = loadGlbGeometry(`public${track.meshUrl}`);
  const at = aiTrackFor(track);
  console.log(`== ${trackId}`);
  for (const id of cars) {
    const host = createVehicleSim(id, track, root);
    if (!(host instanceof F12026CarSim)) continue;
    const lineId = host.racingLineId ?? "f1";
    const offsets = new Float64Array(at.n);
    for (let i = 0; i < at.n; i++) offsets[i] = aiLineOffsetM(track.getSampleAtDistance(i * at.ds), lineId);
    const plan = makeDrivePlan(at, driveLineOf(at, offsets), carLimitsFor(id, raceFuelPlanGrip(id, lineId)));
    const rail = host.raceFuelLap(plan);
    const phys = physicsLap(host, plan);
    if (!rail || !phys || !(phys.kg > 0)) {
      console.log(`  ${id.padEnd(18)} no lap`);
      continue;
    }
    const untrimmed = rail.kgPerLap / railFuelTrim(id);
    const off = phys.lapS > rail.lapS * SLOW_LAP;
    if (!off) ratios.set(id, [...(ratios.get(id) ?? []), phys.kg / untrimmed]);
    console.log(
      `  ${id.padEnd(18)} physics ${phys.kg.toFixed(3)} kg ${phys.lapS.toFixed(1)} s   rail ${rail.kgPerLap.toFixed(3)} kg ` +
        `${rail.lapS.toFixed(1)} s   rail/physics ${(rail.kgPerLap / phys.kg).toFixed(3)}${off ? "   (off its line: left out)" : ""}`
    );
  }
}
console.log("\nRAIL_FUEL_TRIM (the most over the circuits, rounded up):");
for (const id of cars) {
  const r = ratios.get(id);
  if (!r?.length) continue;
  console.log(`  "${id}": ${(Math.ceil(Math.max(...r) * 100) / 100).toFixed(2)},`);
}
