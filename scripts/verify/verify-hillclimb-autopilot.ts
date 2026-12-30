/**
 * The autopilot (key P) up Goodwood's hill climb: V4's driver takes the player's car from the start box over the finish to
 * the end of the road and touches nothing. At 1200-1320 m the road flicks from right to left between hay bales and a flint
 * wall on 5 m of asphalt, and the driver's plan had every car there faster than it can change direction: 30 of 33
 * touched there, most of them wide into the bales at about 1290 m and then thrown into the wall.
 *
 *  1. The plan holds back on that stretch (`V4_PLAN_GRIP_STRETCHES`), in the drivers' road alone, and on no other circuit's.
 *  2. On the real sim, from the start box as the page puts the car down: the LC-GT3 and cars of other classes, each of
 *     which hit the wall.
 *
 * Needs Goodwood's track file; part 2 its model and public/wasm/st too (bash scripts/build-wasm.sh). Skipped without them.
 *
 * Run: npm run verify hillclimb-autopilot
 */
import { existsSync, readFileSync } from "node:fs";
import { readPlayerLines } from "@/lib/sim/player-lines";
import { V4_PLAN_GRIP_STRETCHES, v4PlanGripAt } from "@/lib/sim/v4-plan-grip";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "@/lib/track-data";
import { aiTrackJson, fieldTrackJson, PLAYER_SKILL } from "@/lib/v4-field-link";
import type { VehicleModelId } from "@/types/f1";
import { missingCircuitFile, noteSkip } from "../lib/hosted-files";
import { loadCircuit, loadGlueFiles, startOf, V4Car } from "../physics/lib/v4-headless";

const TRACK = "goodwood";
/** The LC-GT3, and a GT3, a GTE, an F1 car of today and one of 1998: all of them hit the wall */
const CARS: readonly VehicleModelId[] = ["lc-gt3", "amg-gt3", "ferrari-488-gte", "lc26", "mclaren-mp4-13"];
/** A run takes 35 to 60 s */
const LONGEST_S = 90;
/** The car is read every 5 of the 500 Hz steps */
const STEPS = 5;

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${detail ? `: ${detail}` : ""}`);
}

interface Sample {
  planGrip?: number;
}
const samplesOf = (json: string): Sample[] => (JSON.parse(json) as { samples: Sample[] }).samples;

function plan(): void {
  console.log("The drivers' road");
  const stretches = Object.values(V4_PLAN_GRIP_STRETCHES).flat();
  check("every stretch runs forwards, on a share V4 takes", stretches.every((st) => st.from < st.to && st.grip >= 0.3 && st.grip < 1));
  check("a circuit with none is planned on all of it", v4PlanGripAt("spielberg", 1250) === 1 && v4PlanGripAt(undefined, 1250) === 1);

  const file = `public/tracks/${TRACK}/track_data.json`;
  if (!existsSync(file)) return noteSkip("Goodwood's road", file);
  setActiveTrack(TRACK, JSON.parse(readFileSync(file, "utf8")) as RawTrackJson);
  const track = getActiveTrackData(1200);
  const samples = samplesOf(fieldTrackJson(track));
  const at = (i: number) => (i * track.totalLengthM) / samples.length;
  const wrong = samples.flatMap((p, i) => ((p.planGrip ?? 1) === v4PlanGripAt(TRACK, at(i)) ? [] : [at(i).toFixed(0)]));
  const held = samples.flatMap((p, i) => (p.planGrip === undefined ? [] : [at(i)]));
  check("Goodwood's drivers hold back through the flick at 1290 m, and nowhere else", wrong.length === 0 && held.length > 0 && held[0] < 1250 && held.at(-1)! > 1300 && held.at(-1)! - held[0] < 200, `${held[0]?.toFixed(0)}-${held.at(-1)?.toFixed(0)} m`);
  check("the player's own road says nothing of it", samplesOf(aiTrackJson(track)).every((p) => p.planGrip === undefined));
}

async function runs(): Promise<void> {
  console.log("On the real sim");
  const missing = missingCircuitFile(TRACK);
  if (missing) return noteSkip("the runs", missing);
  if (!existsSync(loadGlueFiles.js) || !existsSync(loadGlueFiles.wasm)) return console.log("  SKIP  the runs need public/wasm/st (bash scripts/build-wasm.sh)");
  const circuit = loadCircuit(TRACK);
  if (!circuit) return check("Goodwood loads", false);
  const { finishS, endS } = circuit.track.pointToPoint!;
  const lines = readPlayerLines(JSON.parse(readFileSync(`public/racing-lines/${TRACK}.json`, "utf8")), circuit.track);
  for (const vehicle of CARS) {
    circuit.activate();
    const { car: own, start } = startOf(circuit, vehicle, false);
    const line = own.racingLineId ?? "f1";
    // The players' line where the autopilot takes it (v4-field-link.ts `playersLine`)
    const players = lines?.lineFor(vehicle, line) ?? null;
    const path = players && players.aiGrip !== null ? players : null;
    const car = await V4Car.create(vehicle, circuit, start, { driver: { skill: PLAYER_SKILL, aggression: 0.5 }, line, path, ...(path ? { planGrip: path.aiGrip! } : {}), asPlayer: true });
    let touchedS: number | null = null;
    let wallS = 0;
    let finishT: number | null = null;
    let s = 0;
    for (let t = 0; t < LONGEST_S; t += STEPS * 0.002) {
      const p = car.step(STEPS);
      s = p.s;
      // (the start box is at the end of the lap, before its line)
      const underWay = s < endS + 100;
      // (counted every step, so a touch between two reads isn't missed)
      if (p.wallS > 0) touchedS ??= s;
      wallS = p.wallS;
      if (underWay && finishT === null && s >= finishS) finishT = p.t;
      // Off the end of the road the page puts the car back at the start
      if (underWay && s >= endS) break;
    }
    car.free();
    check(`${vehicle}: over the finish and to the end of the road`, finishT !== null && s >= endS && s < endS + 100, finishT === null ? `at ${s.toFixed(0)} m after ${LONGEST_S} s` : `${finishT.toFixed(1)} s`);
    check(`${vehicle}: touches nothing on the way`, touchedS === null, touchedS === null ? "" : `${wallS.toFixed(2)} s against a barrier, first at ${touchedS.toFixed(0)} m`);
  }
}

async function main(): Promise<void> {
  plan();
  await runs();
  console.log(failures ? `${failures} of ${checks} checks failed` : `All ${checks} checks passed`);
  process.exit(failures ? 1 : 0);
}
void main();
