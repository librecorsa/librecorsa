/**
 * V4SimClock (node --import tsx src/lib/sim/v4-sim-clock-test.ts): a page frame stands for V4's own time while V4 runs
 * the cars, so a starved V4 shows as slow motion and not as slower laps; the page's time otherwise.
 */
import { readFileSync } from "node:fs";
import { V4SimClock } from "./v4-sim-clock";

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
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;

// 1. No V4 running the cars: the page's time
{
  const c = new V4SimClock(0.25);
  check("1. no V4 reading: the page's frame time", c.frameDt(NaN, 1 / 60) === 1 / 60 && c.frameDt(NaN, 0.1) === 0.1);
}

// 2. V4's clock: the first reading stands for nothing, then each frame for what V4 simulated since the last
{
  const c = new V4SimClock(0.25);
  check("2. the first reading: nothing", c.frameDt(10, 1 / 60) === 0);
  check("2. V4 at 0.76× the page: the frame stands for V4's 12.67 ms, not the page's 16.67", near(c.frameDt(10 + 0.76 / 60, 1 / 60), 0.76 / 60));
  check("2. V4 paused: nothing", c.frameDt(10 + 0.76 / 60, 1 / 60) === 0);
  check("2. V4 set back (a flashback, a new world): nothing", c.frameDt(3, 1 / 60) === 0);
  check("2. ...and on from there", near(c.frameDt(3.01, 1 / 60), 0.01));
}

// 3. A long catch-up in V4 is handed out over the next frames, capped per frame, and adds up exactly
{
  const c = new V4SimClock(0.25);
  c.frameDt(0, 1 / 60);
  const a = c.frameDt(0.6, 1 / 60);
  const b = c.frameDt(0.6, 1 / 60);
  const d = c.frameDt(0.61, 1 / 60);
  check("3. 0.6 s in one frame: 0.25, then 0.25, then the 0.1 left with the next frame's 0.01", near(a, 0.25) && near(b, 0.25) && near(d, 0.11), `${a} ${b} ${d}`);
}

// 4. V4 gone (handed back to the game's physics): the page's time again, and a fresh start when it comes back
{
  const c = new V4SimClock(0.25);
  c.frameDt(5, 1 / 60);
  check("4. V4 gone: the page's time", c.frameDt(NaN, 0.02) === 0.02);
  check("4. back: its first reading stands for nothing (not the gap since)", c.frameDt(9, 1 / 60) === 0);
}

// 5. The same race at 1× and with a starved V4 adds up to the same simulated time (slow motion, not slower laps)
{
  const run = (rate: number, simS: number) => {
    const c = new V4SimClock(0.25);
    let sim = 0;
    let sum = 0;
    let frames = 0;
    c.frameDt(sim, 1 / 60);
    while (sim < simS - 1e-12) {
      // (a starved worker also lurches: every 7th frame it steps three frames' worth at once)
      const step = frames % 7 === 6 ? (3 * rate) / 60 : rate / 60;
      sim = Math.min(simS, sim + step);
      sum += c.frameDt(sim, 1 / 60);
      frames++;
    }
    for (let i = 0; i < 10; i++) sum += c.frameDt(sim, 1 / 60);
    return { sum, frames };
  };
  const full = run(1, 120);
  const slow = run(0.76, 120);
  check("5. 120 s of V4 at 1× and at 0.76×: both 120 s of frame time", near(full.sum, 120, 1e-9) && near(slow.sum, 120, 1e-9), `${full.sum} ${slow.sum}`);
  check("5. ...the starved one over more page frames (slow motion)", slow.frames > full.frames * 1.2, `${slow.frames} vs ${full.frames}`);
}

// 5b. Held (V4 has no pose of the player's car yet): no time passes, whichever clock runs, and none is owed after
{
  const c = new V4SimClock(0.25);
  c.held = true;
  const held = [c.frameDt(NaN, 0.016), c.frameDt(1, 0.016), c.frameDt(1.9, 0.016)];
  c.held = false;
  const after = c.frameDt(1.916, 0.016);
  check("5b. a held clock gives no time, and owes none", held.every((d) => d === 0) && Math.abs(after - 0.016) < 1e-9, `${held} ${after}`);
}

// 6. The page's race clocks take the frame's race time (drive-session.ts): the field, the pit stop, the tow, the stuck
// car's wait, the start and reaction watches, track-limits judging, qualifying's clock, the track's evolution, the replay
{
  const src = readFileSync(new URL("../drive-session.ts", import.meta.url), "utf8");
  check("6. the frame's race time is V4's clock's while V4 runs the cars", src.includes("const simDtS = v4SimClock.frameDt(v4Play?.simTimeS() ?? NaN, dtSeconds);"));
  const uses = [
    "aiField?.update(simDtS);",
    "const step = pitStop.update({\n            dtS: simDtS,",
    "const towStep = tow.update({\n          dtS: simDtS,",
    "immobileNow = immobile.update({\n          dtS: simDtS,",
    "const startCall = jumpWatch.update(\n          simDtS,",
    "? rollingSpeedWatch.update(\n                simDtS,",
    "reactionWatch.update(\n          driving ? simDtS : 0,",
    "trackLimitsWaitS = driving ? trackLimitsWaitS + simDtS : 0;",
    "dtS: simDtS + waitedS,",
    "const state = quali.session.update(simDtS, {",
    "trackEnv.update(simDtS, aiField ? aiField.sims()",
    "replayClockS += simDtS;",
  ];
  const missing = uses.filter((u) => !src.includes(u));
  check("6. every race clock on it", missing.length === 0, missing.join(" | "));
  check("6. none of them left on the page's time", !/aiField\?\.update\(dtSeconds\)|replayClockS \+= dtSeconds|quali\.session\.update\(dtSeconds/.test(src));
}

// 7. A race's start waits for its cars (V4AiField.startWaits, asked with the page's time on driven frames only, so not
// paused or in a menu): V4's frames stand for no time, the race's clocks stand with it, and neither the slow-motion watch
// nor the automatic quality takes that for a device that can't keep up
{
  const src = readFileSync(new URL("../drive-session.ts", import.meta.url), "utf8");
  const parts = [
    "const aiGrid = driving && v4Play?.ready ? aiFieldOf(raceNow()) : null;",
    "const v4Grid = aiGrid instanceof V4AiField ? aiGrid : null;",
    "const placeWaits = v4Grid !== null && v4Grid.startWaits(dtSeconds);",
    // (nor while the models of a field of several cars are loading)
    "const gridWaits = (v4Grid !== null && fieldModelsWait(dtSeconds)) || placeWaits;",
    "const v4Hold = driving && v4Requested && (gridWaits || !v4Reads());\n      v4SimClock.held = v4Hold || leadHolds();",
    // (the frame's own time but for a flying lap's lead-in, which holds the car until GO)
    "const carDtS = leadHeld ? 0 : leadGo ? leadIn.driverDtS : dtSeconds;",
    "v4Play.frame(v4Inputs, gridWaits ? 0 : carDtS, nowMs);",
    "if (driving && v4Reads() && !pageAway && !gridWaits && !leadIn.active) paceWatch.frame(",
    "if (driving && !gridWaits && settingsNow.graphics.autoQuality && !inVr) {",
    "if (driving && !gridWaits && draw && !inVr) {",
  ];
  const missing = parts.filter((p) => !src.includes(p));
  check("7. a start that waits for its cars: no V4 time, no race time, no word of a slow device", missing.length === 0, missing.join(" | "));
}

console.log(`\n${checks - failures}/${checks} passed`);
if (failures > 0) process.exit(1);
