/**
 * Rules the page judges on the driven car while V4 draws it (drive-session.ts), not on the TS shadow that keeps stepping
 * beside it on the same inputs:
 *
 *  1. The cool-down after the flag (cool-down.ts) judges whether the car is getting round, or has left the road, on the
 *     car it is given: V4's speed and place across the road while V4 draws the car, with the autopilot it switches still
 *     the TS car's.
 *  2. The page: the cool-down is given V4's car while V4 draws it, the hill climb's run end V4's place and speed, and the
 *     rolling start's speeding V4's speed.
 *
 * Run: npx tsx src/lib/v4-driven-car-reads-test.ts
 */
import { readFileSync } from "node:fs";
import { CoolDown } from "./sim/cool-down";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

// 1. The cool-down on V4's car, the TS shadow elsewhere
{
  const ts = { aiAutopilot: false, vxMs: 0, lateralOffsetM: 60 };
  const v4 = {
    vxMs: 40,
    lateralOffsetM: 1,
    get aiAutopilot(): boolean {
      return ts.aiAutopilot;
    },
    set aiAutopilot(on: boolean) {
      ts.aiAutopilot = on;
    },
  };
  const cool = new CoolDown();
  const state = { finished: true, retired: false, roadHalfWidthM: 6 };
  for (let i = 0; i < 600; i++) cool.update(v4, state, 1 / 60);
  check("V4's car on the road at speed, the shadow parked off it: the cool-down drives", cool.mode === "drive", cool.mode);
  check("... and the autopilot it switches on is the TS car's", ts.aiAutopilot);
  v4.lateralOffsetM = 12;
  for (let i = 0; i < 300; i++) cool.update(v4, state, 1 / 60);
  check("V4's car 6 m past the edge for 5 s: the cool-down stops it", cool.mode === "stop", cool.mode);
  check("... and the TS car's autopilot is off", !ts.aiAutopilot);
  const cool2 = new CoolDown();
  const v4b = { ...v4, vxMs: 1, lateralOffsetM: 0, aiAutopilot: false };
  for (let i = 0; i < 420; i++) cool2.update(v4b, state, 1 / 60);
  check("V4's car crawling for 7 s: the cool-down stops it", cool2.mode === "stop", cool2.mode);
}

// 2. The page
{
  const page = readFileSync(new URL("./drive-session.ts", import.meta.url), "utf8");
  check(
    "the cool-down is given V4's car while V4 draws it",
    /const coolFromV4 = v4Reads\(\);\s*if \(coolFromV4\) \{\s*v4CoolCar\.vxMs = v4CarTel!\.speedMs;\s*v4CoolCar\.lateralOffsetM = v4OnLap\.lateralOffset;\s*\}\s*coolDown\.update\(\s*coolFromV4 \? v4CoolCar : physics,/.test(page) &&
      /roadHalfWidthM: \(coolFromV4 \? v4OnLap\.sample\.width : track\.getSampleAtDistance\(physics\.sMeters\)\.width\) \/ 2,/.test(page)
  );
  check("the cool-down's car switches the TS car's autopilot", /set aiAutopilot\(on: boolean\) \{\s*physics\.aiAutopilot = on;/.test(page));
  check(
    "the hill climb's run end judges V4's place and speed",
    /const s = v4Reads\(\) \? v4OnLap\.s : physics\.sMeters;\s*const pastFinish = s > p2p\.finishS && s <= p2p\.endS;\s*const speedMs = v4Reads\(\) \? Math\.abs\(v4CarTel!\.speedMs\) : Math\.abs\(physics\.vxMs\);\s*runEnd\.stoppedS = pastFinish && speedMs < 1/.test(page)
  );
  check(
    "the rolling start's speeding judges V4's speed",
    /rollingSpeedWatch\.update\(\s*dtSeconds,\s*Boolean\(rfNow\),\s*(\/\/[^\n]*\n\s*)?v4Reads\(\) \? Math\.abs\(v4CarTel!\.speedMs\) \* 3\.6 : physics\.telemetry\.speedKmh,/.test(page)
  );
}

console.log(`\n${checks - failures}/${checks} passed`);
if (failures > 0) process.exit(1);
