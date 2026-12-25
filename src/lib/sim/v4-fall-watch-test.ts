/**
 * The player's car put back on the road after a fall through a gap in the ground under V4 (v4-fall-watch.ts), and the
 * drive session's use of it:
 *   npx tsx src/lib/sim/v4-fall-watch-test.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { V4FallWatch } from "./v4-fall-watch";

let failures = 0;
let checks = 0;
const check = (name: string, ok: boolean, detail = "") => {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `: ${detail}`}`);
};
const DOWN = [3000, 3100, 3500, 3600];
const AIR = [0, 0, 0, 0];

// 1. The count
{
  const w = new V4FallWatch();
  check("1. the first count read is only noted", !w.step(true, 1, 3));
  check("1. ... nor does it tell while it stays", !w.step(true, 1, 3) && !w.step(true, 1, 3));
  check("1. one more: a fall", w.step(true, 1, 4));
  check("1. ... told once", !w.step(true, 1, 4));
  check("1. ... and the next one again", w.step(true, 1, 5));
  check("1. two in one frame: one fall to put right", w.step(true, 1, 7) && !w.step(true, 1, 7));
}

// 2. A new car, a restart, a flashback, another session: no fall of theirs
{
  const w = new V4FallWatch();
  w.step(true, 1, 0);
  check("2. a new car with a higher count", !w.step(true, 2, 1));
  check("2. ... whose own fall tells", w.step(true, 2, 2));
  check("2. a new car from 0 again", !w.step(true, 3, 0));
  check("2. ... whose first fall tells", w.step(true, 3, 1));
  // A restart asked for while the car fell: V4 counts it as the new car is on its way
  w.step(true, 3, 1);
  check("2. a spawn on its way: a fall of the car before it is not told", !w.step(false, 3, 2));
  check("2. ... nor by a stale count once the new car is there", !w.step(true, 4, 2) && !w.step(true, 4, 0));
  check("2. ... and its own fall is", w.step(true, 4, 1));
  check("2. no sim yet, or none any more (no count): nothing", !w.step(true, 4, NaN) && !w.step(true, 4, 9));
}

// 3. Where it goes back
{
  const w = new V4FallWatch();
  w.step(true, 1, 0);
  check("3. it never stood: where it is now", w.placeS(77) === 77);
  w.drawn(100, DOWN, 0);
  w.drawn(101, DOWN, 0);
  w.drawn(102, [0, 3100, 3500, 3600], 0);
  w.drawn(110, AIR, 0);
  // The projection of a falling car comes onto another part of the circuit
  w.drawn(640, AIR, 0);
  check("3. in the air it is no place: the last with all four wheels down", w.placeS(640) === 101, String(w.placeS(640)));
  // V4 has it standing at the hole's edge again, the pose and the wheels' loads of that in before step() has told
  w.drawn(642, DOWN, 1);
  check("3. nor is where V4 put it, read before the fall is told", w.placeS(642) === 101, String(w.placeS(642)));
  check("3. the fall", w.step(true, 1, 1) && w.placeS(642) === 101);
  w.drawn(101.4, DOWN, 1);
  w.drawn(150, DOWN, 1);
  check("3. driven on from there, the place moves on", w.placeS(0) === 150);
  w.drawn(NaN, DOWN, 1);
  check("3. a place that is no number is not taken", w.placeS(0) === 150);
  w.step(true, 2, 0);
  check("3. a new car has none of the old one's", w.placeS(5) === 5);
}

// 4. The session: who is put back, how, and what of the lap
{
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(path.join(here, "../drive-session.ts"), "utf8");
  const at = src.indexOf("const v4Fell = v4Falls.step(");
  const block = src.slice(at, src.indexOf("console.info(`[sim] V4: the car fell through the ground", at));
  const has = (s: string) => block.includes(s);
  check("4. asked once, in the driving frame, after V4's command", at > src.indexOf("v4Play.frame(v4Inputs, dtSeconds, nowMs);") && src.indexOf("v4Falls.step(", at + 40) < 0);
  check("4. of the car V4 last spawned alone", has("v4Falls.step(v4Play.carPoseLive, v4Play.stats.spawns, v4Play.lostRecoveries())"));
  check("4. not in a race against AI cars, on the grid, in the pit lane or after the flag", has("if (v4Fell && !aiField && carStepped && !gridHeld && !coolDown.active && !playerPitLane())"));
  check("4. to its place before the fall", has("const s = v4Falls.placeS(playerLapS());") && has("physics.teleportToDistance(s, 0, 0, true);"));
  check("4. V4's own car moved, not a new one put there (its tyres, fuel and damage stay)", has("v4Play.moveCar({") && has("v4CarMoved = true;") && !has("respawn()") && src.includes("() => v4WorldRestoring || v4CarMoved"));
  check("4. the lap can't count, online's neither", has("v4Lap?.invalidate();") && has("lapRecorder.invalidateCurrentLap();") && has("if (mpRace) mpRace.lapClock.invalidateCurrentLap();"));
  check("4. online the others pass through it for a moment, as after any rescue", has("if (online) localContactSafety.armSpawnProtection(nowMs);"));
}

console.log(failures ? `\n${failures} of ${checks} failed.` : `\nAll ${checks} fall watch checks passed.`);
if (failures) process.exit(1);
