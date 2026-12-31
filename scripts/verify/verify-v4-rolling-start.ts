/**
 * A V4 rolling start holds the pack at the formation's pace to the green, and lets it go there: the field's caps reach
 * V4's drivers (the player's on the Autopilot as much as the AI cars'), its countdown follows the leader V4 drives to
 * the line, and nobody is left standing or touches.
 *
 * The page's V4 session, field link and field run on the real st build behind the sim worker's core, five AI cars and the
 * player's car at the back on the Autopilot.
 *
 * Skipped without `public/wasm/st` (scripts/build-wasm.sh).
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-v4-rolling-start.ts
 */
import "../lib/needs-rise";
import { ROLLING_START_MAX_LEAD_M } from "../../src/lib/sim/simulator-car";
import { hasV4Wasm, startV4PageRace, V4_WASM_DIR } from "../lib/v4-page-race";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

const HZ = 60;
const AI_CARS = 5;
/** The formation is over by then, however far back the grid began */
const FORMATION_LIMIT_S = 30;
/** And this long after the green the field is well over the pace */
const AFTER_GREEN_S = 4;

async function main(): Promise<void> {
  if (!hasV4Wasm()) {
    console.log(`SKIP: needs ${V4_WASM_DIR} (scripts/build-wasm.sh)`);
    return;
  }
  const race = await startV4PageRace({ aiCars: AI_CARS });
  const { play, car, field, turn } = race;
  field.gridOrder = "pace";
  field.playerGrid = "back";
  field.damageLevel = "full";
  field.raceLaps = 2;
  await race.ready();
  field.startRace(false);
  play.respawn();
  car.aiAutopilot = true;
  await turn();

  const dt = 1 / HZ;
  const mine = () => play.controller.sabHud?.getSnapshot()?.speedKmh ?? NaN;
  const theirs = () => field.peers().map((p) => p.linearVelocity.length() * 3.6);
  const first = field.status().rollingFormation;
  const paceKmh = (first?.paceMs ?? 0) * 3.6;
  check(
    "the grid starts rolling, at the pit lane's pace",
    first?.stage === "formation" && paceKmh >= 56 && paceKmh <= 64 && first.distanceToLineM <= ROLLING_START_MAX_LEAD_M + 2,
    `${first?.stage}, ${paceKmh.toFixed(1)} km/h, ${first?.distanceToLineM.toFixed(0)} m to the line`
  );

  const stages: string[] = [];
  let fastestAi = 0;
  let slowestAi = Infinity;
  let fastestMine = 0;
  let slowestMine = Infinity;
  let greenS = NaN;
  let leaderAtGreenM = NaN;
  for (let t = 0; t < FORMATION_LIMIT_S; t += dt) {
    await race.frame(dt);
    const rf = field.status().rollingFormation;
    if (!rf) {
      greenS = t;
      leaderAtGreenM = field.status().standings[0]?.raceDistM ?? NaN;
      break;
    }
    const tag = rf.stage === "countdown" ? String(rf.countdown) : rf.stage;
    if (stages[stages.length - 1] !== tag) stages.push(tag);
    // (the start's cars are let down onto their springs first)
    if (field.startWaitS > 0 || t < 2) continue;
    const v = theirs();
    fastestAi = Math.max(fastestAi, ...v);
    slowestAi = Math.min(slowestAi, ...v);
    fastestMine = Math.max(fastestMine, mine());
    slowestMine = Math.min(slowestMine, mine());
  }
  check("… the countdown runs to the line: ready, 3, 2, 1", stages.join("->") === "formation->ready->3->2->1", stages.join("->"));
  check("… the green comes as the leader crosses it", greenS > 2 && leaderAtGreenM >= -1 && leaderAtGreenM < 15, `after ${greenS.toFixed(1)} s, ${leaderAtGreenM.toFixed(1)} m past`);
  check("… every AI car rolls, at no more than the pace", fastestAi <= paceKmh + 7 && slowestAi > 25, `${slowestAi.toFixed(1)} to ${fastestAi.toFixed(1)} km/h`);
  check("… and the player's on the Autopilot with them", fastestMine <= paceKmh + 5 && slowestMine > 25, `${slowestMine.toFixed(1)} to ${fastestMine.toFixed(1)} km/h`);
  const cars = field.report().cars;
  check("… all six still in it, none touched", cars.length === AI_CARS + 1 && cars.every((c) => !c.retired && c.stats.contacts === 0), cars.map((c) => c.stats.contacts).join(","));

  for (let t = 0; t < AFTER_GREEN_S; t += dt) await race.frame(dt);
  const gone = theirs();
  check("after the green the field and the Autopilot are away", Math.min(...gone) > paceKmh + 15 && mine() > paceKmh + 15, `AI ${gone.map((v) => v.toFixed(0)).join(",")}, player ${mine().toFixed(0)} km/h`);

  await race.close();
  if (failures.length) {
    console.log(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log("\nA V4 rolling start holds the pack to the green and lets it go there.");
  process.exit(0);
}
void main();
