/**
 * Checks the wrong-way test and the player's own warning (`src/lib/sim/wrong-way.ts`): the test the online steward
 * runs each second (back by more than 2 m over a second, on the road, above 20 km/h), and the detector the HUD feeds
 * the car's telemetry: "Wrong way" after two seconds of it, gone as soon as the car makes ground the right way, never
 * for crossing the line, a spin, the pit lane, the gravel, a restart or a car placed elsewhere, and never where it is
 * not the player's to judge (the lights, the autopilot, online). The steward's own behaviour is in
 * verify-online-steward.ts.
 * Run: npx tsx scripts/verify/verify-wrong-way.ts
 */
import { readFileSync } from "node:fs";
import { wrongWayJudged, goingWrongWay, WRONG_WAY_BACK_M, WRONG_WAY_MIN_SPEED_KPH, WRONG_WAY_NOTICE_S, WrongWayDetector, type WrongWayFrame } from "../../src/lib/sim/wrong-way";
import { WRONG_WAY_RULE } from "../../src/lib/net/steward/auto-moderation";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}`);
}

console.log("the test");
{
  const fast = 30;
  check("back 15 m in a second, on the road, at speed: wrong way", goingWrongWay({ distDeltaM: -15, onRoad: true, speedMs: fast }));
  check("back by the threshold or less: not yet", !goingWrongWay({ distDeltaM: -WRONG_WAY_BACK_M, onRoad: true, speedMs: fast }) && goingWrongWay({ distDeltaM: -WRONG_WAY_BACK_M - 0.01, onRoad: true, speedMs: fast }));
  check("forwards: no", !goingWrongWay({ distDeltaM: 40, onRoad: true, speedMs: fast }));
  check("off the road or in the pit lane: no", !goingWrongWay({ distDeltaM: -15, onRoad: false, speedMs: fast }));
  check("at 20 km/h or under: no", !goingWrongWay({ distDeltaM: -5, onRoad: true, speedMs: WRONG_WAY_MIN_SPEED_KPH / 3.6 }) && goingWrongWay({ distDeltaM: -5, onRoad: true, speedMs: WRONG_WAY_MIN_SPEED_KPH / 3.6 + 0.1 }));
  check("without a reading a second back: no", !goingWrongWay({ distDeltaM: undefined, onRoad: true, speedMs: fast }));
  check("the steward's speed is the same one", WRONG_WAY_RULE.minSpeedKph === WRONG_WAY_MIN_SPEED_KPH);
  const steward = readFileSync("src/lib/net/steward/race-steward.ts", "utf8");
  check("the steward runs this test", steward.includes("goingWrongWay(") && !steward.includes("backwards = s.dist - prev.dist < -2"));
}

const L = 4000;
const DT = 1 / 60;
/** Drives `d` for `seconds` at `speedMs` (− = backwards round the lap) from `fromM`; the notice at each frame, and where it ended */
function drive(d: WrongWayDetector, clock: { ms: number; dist: number }, seconds: number, speedMs: number, f: Partial<WrongWayFrame> = {}): boolean[] {
  const out: boolean[] = [];
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    clock.ms += DT * 1000;
    clock.dist = (((clock.dist + speedMs * DT) % L) + L) % L;
    out.push(d.update({ nowMs: clock.ms, lapDistM: clock.dist, lapLengthM: L, speedMs: Math.abs(speedMs), onRoad: true, active: true, runId: 1, ...f }));
  }
  return out;
}
const firstAt = (shown: boolean[]) => (shown.indexOf(true) < 0 ? null : (shown.indexOf(true) + 1) * DT);

console.log("the player's warning");
{
  const d = new WrongWayDetector();
  const c = { ms: 0, dist: 3900 };
  check("driving the right way, over the line: nothing", drive(d, c, 10, 50).every((s) => !s));
  const wrong = drive(d, c, 6, -20);
  const at = firstAt(wrong);
  // A second for the test to have its reading, then the two seconds it must hold
  check("turned round: the notice after two seconds of it (about 3 s from the turn)", at !== null && at >= WRONG_WAY_NOTICE_S && at <= WRONG_WAY_NOTICE_S + 1.3, `${at}`);
  check("…and it stays while the car carries on", wrong[wrong.length - 1]);
  const right = drive(d, c, 1, 20);
  check("the right way again: gone within a quarter of a second", firstAt(right.map((s) => !s))! <= 0.25, `${firstAt(right.map((s) => !s))}`);
  check("…and it stays gone", drive(d, c, 5, 40).every((s) => !s));

  const line = new WrongWayDetector();
  const lc = { ms: 0, dist: 30 };
  check("the wrong way back over the line: still read as backwards", drive(line, lc, 5, -20).some((s) => s));
}

console.log("what is not driving the wrong way");
{
  const quiet = (name: string, seconds: number, speedMs: number, f: Partial<WrongWayFrame>) => {
    const d = new WrongWayDetector();
    check(name, drive(d, { ms: 0, dist: 2000 }, seconds, speedMs, f).every((s) => !s));
  };
  quiet("rolling back at a walking pace", 8, -4, {});
  quiet("backwards through the gravel or the pit lane", 8, -20, { onRoad: false });
  quiet("under the lights, on the autopilot, online (not the player's to judge)", 8, -20, { active: false });

  // A spin: a second and a half backwards, then away again
  const spin = new WrongWayDetector();
  const sc = { ms: 0, dist: 2000 };
  drive(spin, sc, 3, 50);
  const spun = [...drive(spin, sc, 1.5, -15), ...drive(spin, sc, 3, 30)];
  check("a spin of a second and a half", spun.every((s) => !s));

  // Shown, then a restart: gone, and not back for the new run's first metres
  const run = new WrongWayDetector();
  const rc = { ms: 0, dist: 2000 };
  check("(shown before the restart)", drive(run, rc, 5, -20).some((s) => s));
  rc.dist = 100;
  check("a restart: gone at once, nothing on the new run", drive(run, rc, 4, 40, { runId: 2 }).every((s) => !s));

  // Placed 600 m back with no new run (a flashback): no notice from the jump
  const placed = new WrongWayDetector();
  const pc = { ms: 0, dist: 2000 };
  drive(placed, pc, 3, 50);
  pc.dist -= 600;
  check("placed back down the road: no notice", drive(placed, pc, 5, 50).every((s) => !s));

  // A pause: the clock runs on, the car does not
  const paused = new WrongWayDetector();
  const zc = { ms: 0, dist: 2000 };
  drive(paused, zc, 2.5, -20);
  zc.ms += 30_000;
  const after = drive(paused, zc, 1.5, -20);
  check("a long gap in the readings starts it over", after.every((s) => !s));
}

console.log("whose warning it is");
{
  check("practice, and an offline race under way: the player's", wrongWayJudged({}) && wrongWayJudged({ race: { phase: "racing" } }));
  check("online: the steward's", !wrongWayJudged({ race: { phase: "racing", multiplayer: true } }));
  check("the lights, after the flag, watching, the autopilot: nobody's", !wrongWayJudged({ race: { phase: "lights" } }) && !wrongWayJudged({ race: { phase: "finished" } }) && !wrongWayJudged({ race: { phase: "racing", spectating: true } }) && !wrongWayJudged({ aiAutopilot: true }));
  const hud = readFileSync("src/components/F1TelemetryHud.tsx", "utf8");
  const notice = readFileSync("src/components/hud/WrongWayNotice.tsx", "utf8");
  check("the HUD observes wrong-way samples except in a replay, watching and point to point",
    /<WrongWayNotice\s+t=\{telemetry\}/.test(hud) && notice.includes("useHudCue(t,") &&
    hud.includes("active={!props.replay && !props.watch && !getActivePointToPoint()}"));
}

console.log(`\n${passed} checks passed`);
