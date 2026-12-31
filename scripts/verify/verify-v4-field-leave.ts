/**
 * Leaving a V4 race during the lights leaves nothing of it on the player's car: the grid's speed cap V4's driver holds
 * it with is released (#149), so the Autopilot drives away, and the race's fuel is out of it, in the page's car and in
 * V4's, which burns none.
 *
 * The page's V4 session, field link and field run on the real st build behind the sim worker's core, the player's car on
 * the Autopilot with Fuel use on. The race is left as drive-session.ts leaves one (`setRace`), and the car then drives on
 * by a link of its own to V4's driver (`v4PlayerDriver`).
 *
 * Skipped without `public/wasm/st` (scripts/build-wasm.sh).
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-v4-field-leave.ts
 */
import "../lib/needs-rise";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { newV4SessionState } from "../../src/lib/v4-session-inputs";
import { V4FieldLink } from "../../src/lib/v4-field-link";
import { hasV4Wasm, startV4PageRace, V4_WASM_DIR } from "../lib/v4-page-race";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

const HZ = 60;
/** Race seconds into the lights when the race is left, and the Autopilot's time to drive away after */
const LEFT_AT_S = 2.5;
const AWAY_S = 6;

async function main(): Promise<void> {
  if (!hasV4Wasm()) {
    console.log(`SKIP: needs ${V4_WASM_DIR} (scripts/build-wasm.sh)`);
    return;
  }
  const race = await startV4PageRace({ aiCars: 3 });
  const { play, track, car, vehicle, quiet, turn, field } = race;
  let { link } = race;
  field.gridOrder = "pace";
  field.playerGrid = "back";
  field.fuelUse = true;
  field.raceLaps = 3;
  await race.ready();
  field.startRace(true);
  play.respawn();
  car.aiAutopilot = true;
  await turn();

  const dt = 1 / HZ;
  for (let t = 0; t < LEFT_AT_S; t += dt) await race.frame(dt);
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const told = newV4SessionState();
  car.v4SessionState?.(told);
  const held = play.controller.sabHud?.getSnapshot()?.speedKmh ?? NaN;
  const gridFuel = play.hudReadings()?.fuelKg ?? NaN;
  check("in the lights the race's grid holds the car on the Autopilot", field.phase === "lights" && held < 3, `${field.phase}, ${held.toFixed(1)} km/h`);
  check(
    "… on the race's fuel in V4's car, with the garage's offset, burning it",
    told.raceFuelNeedKg > 0 && told.raceFuelOwnOffset && told.burnsFuel && Math.abs(gridFuel - told.raceFuelNeedKg) < 0.5,
    `told ${told.raceFuelNeedKg.toFixed(2)} kg, own offset ${told.raceFuelOwnOffset}, burns ${told.burnsFuel}; V4's car ${gridFuel.toFixed(2)} kg`
  );

  // As drive-session.ts leaves a race (`setRace`)
  field.dispose();
  car.aiSpeedCapMs = Infinity;
  car.aiLineBiasM = 0;
  car.setRaceFuel?.(null);
  car.inRace = false;

  const from = new THREE.Vector3();
  play.drawnPose(from, quat);
  let movedM = 0;
  let fuelFirst = NaN;
  for (let t = 0; t < AWAY_S; t += dt) {
    race.send({}, dt, dt);
    // (`v4PlayerDriver`: the race's link is over, so one of the car's own)
    if (link.over) link = new V4FieldLink(() => play, track, quiet);
    link.drivePlayer({ vehicle, line: car.racingLineId ?? "f1", coolDownCapMs: null }, play.stats.spawns);
    if (play.drawnPose(pos, quat)) movedM += pos.distanceTo(from);
    from.copy(pos);
    await turn();
    if (Number.isNaN(fuelFirst) && t > 0.5) fuelFirst = play.hudReadings()?.fuelKg ?? NaN;
  }
  const speed = play.controller.sabHud?.getSnapshot()?.speedKmh ?? NaN;
  check("the race left in the lights: the Autopilot drives away (#149)", movedM > 35 && speed > 80, `${movedM.toFixed(0)} m, ${speed.toFixed(0)} km/h`);
  const after = newV4SessionState();
  car.v4SessionState?.(after);
  const fuelLast = play.hudReadings()?.fuelKg ?? NaN;
  check("… the race's fuel is out of the page's car, burning none", Number.isNaN(after.raceFuelNeedKg) && !after.burnsFuel, `${after.raceFuelNeedKg}, burns ${after.burnsFuel}`);
  check("… and V4's car burns none", Math.abs(fuelLast - fuelFirst) < 1e-3, `${fuelFirst.toFixed(3)} → ${fuelLast.toFixed(3)} kg`);

  // The page leaves a race that way, and takes a link of its own for V4's driver after
  const page = readFileSync("src/lib/drive-session.ts", "utf8");
  check(
    "drive-session.ts leaves a race as this check does",
    /prev\.field\.dispose\?\.\(\);\s*physics\.aiSpeedCapMs = Infinity;\s*physics\.aiLineBiasM = 0;[^}]*?physics\.setRaceFuel\?\.\(null\);/.test(page) &&
      page.includes("if (v4DriverLink === null || v4DriverLink.over) v4DriverLink = new V4FieldLink(() => v4Play, track, console, playerLinesFile);")
  );

  await race.close();
  if (failures.length) {
    console.log(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log("\nNothing of a race left in the lights stays on the car.");
  process.exit(0);
}
void main();
