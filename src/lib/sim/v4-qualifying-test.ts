/**
 * A qualifying grid under V4 is set by V4's laps (npx tsx src/lib/sim/v4-qualifying-test.ts): solo and career
 * qualifying (qualifying.ts `QualifyingSession`) is fed the driven car's lap readings, V4's while it drives
 * (drive-session.ts, as the room's qualifying already is), and the player's grid place comes from that session's best
 * lap (`finishQualifying` → `field.qualifying.playerMs`). The TS shadow, which soon leaves V4's line, times nothing. A
 * hand-over between the two cars (V4 drawn a frame after a reset, or the TS car back when V4 stops) counts no lap: the
 * two lap counters differ, and a lap is never timed across two cars.
 */
import { readFileSync } from "node:fs";
import { QualifyingSession, qualifyingOrder, type QualifyingFrame } from "./qualifying";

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

const DT = 1 / 60;

/** A car's lap readings: laps of `lapMs` each from a standing start, `lapCount` from `lap0` */
function laps(lapMs: number, lap0 = 0) {
  let n = lap0;
  let cur = 0;
  let last: number | null = null;
  return {
    step(): QualifyingFrame {
      cur += DT * 1000;
      if (cur >= lapMs) {
        n++;
        last = lapMs;
        cur -= lapMs;
      }
      return { lapCount: n, lastLapTimeMs: last, lastLapValid: true, currentLapTimeMs: cur, lapInvalid: false, autopilot: false };
    },
  };
}

// 1. The session fed V4's laps has V4's best, and the grid places the player by it
{
  const v4 = laps(98_400);
  const shadow = laps(91_000);
  const session = new QualifyingSession(5 * 60);
  for (let i = 0; i < Math.round(300 / DT) && session.state !== "done"; i++) {
    shadow.step();
    session.update(DT, v4.step());
  }
  check("1. the session's best is V4's lap, not the TS shadow's", session.bestMs === 98_400, String(session.bestMs));
  const grid = qualifyingOrder([
    { id: "AI1", lapMs: 95_000 },
    { id: "AI2", lapMs: 97_000 },
    { id: "PLAYER", lapMs: session.bestMs },
    { id: "AI3", lapMs: 99_000 },
  ]);
  check("1. the grid has the player where V4's lap puts them (3rd, not the shadow's pole)", grid.map((e) => e.id).join(",") === "AI1,AI2,PLAYER,AI3", grid.map((e) => e.id).join(","));
}

// 2. A hand-over counts no lap: the TS counter (lap 0) then V4's (lap 3, its last lap long ago) is no lap completed
{
  const session = new QualifyingSession(10 * 60);
  const ts = laps(90_000);
  for (let i = 0; i < 120; i++) session.update(DT, ts.step());
  session.handOver();
  const v4 = laps(99_000, 3);
  const f = v4.step();
  session.update(DT, { ...f, lastLapTimeMs: 61_000 });
  check("2. the frame after a hand-over: no lap counted (V4's counter is ahead of the TS one)", session.laps.length === 0 && session.bestMs === null, JSON.stringify(session.laps));
  for (let i = 0; i < Math.round(99 / DT) + 2; i++) session.update(DT, v4.step());
  check("2. the lap under way at the hand-over is not timed (driven partly by the other car)", session.laps.length === 1 && session.laps[0].valid === false && session.bestMs === null, JSON.stringify(session.laps));
  for (let i = 0; i < Math.round(99 / DT) + 2; i++) session.update(DT, v4.step());
  check("2. V4's next whole lap counts", session.bestMs === 99_000, `${session.bestMs} ${JSON.stringify(session.laps)}`);
}

// 3. The wiring: solo qualifying reads the driven car, a hand-over is told to the session, the room's lap flag too
{
  const src = readFileSync(new URL("../drive-session.ts", import.meta.url), "utf8");
  const at = src.indexOf("if (quali && driving && !quali.ending) {");
  const block = at > 0 ? src.slice(at, src.indexOf("if (state === \"done\") finishQualifying();", at)) : "";
  check("3. solo qualifying is fed V4's telemetry while V4 drives", /const fromV4 = v4Reads\(\);\s*const t = fromV4 \? v4CarTel! : physics\.telemetry;/.test(block), block.slice(0, 300));
  check("3. a hand-over between the two cars is told to the session", block.includes("quali.fromV4 !== undefined && quali.fromV4 !== fromV4") && block.includes("quali.session.handOver();"));
  check("3. the session's frame is the driven car's", ["lapCount: t.lapCount", "lastLapTimeMs: t.lastLapTimeMs", "lastLapValid: t.lastLapValid", "currentLapTimeMs: t.currentLapTimeMs", "lapInvalid: t.lapInvalid"].every((k) => block.includes(k)));
  check("3. the grid takes the session's best", /playerMs: q\.session\.bestMs/.test(src));
  check("3. a room's qualifying lap flag is the driven car's", src.includes("lapCounts: (v4Reads() ? v4CarTel!.lapInvalid : physics.telemetry.lapInvalid) !== true"));
}

console.log(failures === 0 ? `All ${checks} V4 qualifying checks passed.` : `${failures} of ${checks} checks failed.`);
if (failures > 0) process.exitCode = 1;
