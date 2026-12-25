/**
 * The replay's television director (src/lib/broadcast/director.ts) on a made-up race: the whole recording is covered end
 * to end with no picture up for a blink, a pass and a crash are on air before they happen, the start and the finish are
 * seen, a fight is filmed with both its cars, the player gets more than their place would earn, nobody is left out of a
 * quiet race, joins keep clear of the trackside cameras' own cuts, and the same recording is always directed the same.
 *
 * Run: npx tsx scripts/verify/verify-replay-director.ts
 */
import { planCoverage, SHOT_MIN_S, shotOnAir, type CoverageOptions, type DirectorShot } from "../../src/lib/broadcast/director";
import { ReplayTiming } from "../../src/lib/broadcast/replay-timing";
import { findHighlights } from "../../src/lib/sim/replay-highlights";
import { MadeUpRace, type CarPlan } from "../lib/replay-race";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    passed++;
    console.log(`  ok  ${name}${detail ? ` (${detail})` : ""}`);
  } else {
    failed++;
    console.error(`FAIL ${name} ${detail}`);
  }
}

const LENGTH = 4300;
const LAPS = 8;
const LIGHTS_S = 6;
const END_S = 780;
/** A field of twelve that spreads out: the player seventh, two cars that fight for third, one that catches the player */
const PLANS: CarPlan[] = Array.from({ length: 12 }, (_, i): CarPlan => {
  const id = i === 6 ? "player" : `ai_${i}`;
  const base = 48.4 - i * 0.16;
  if (i === 3) return { id, grid: 8 + i * 8, speed: (t) => (t < 200 ? 47.95 : t < 430 ? 47.93 : 48.4) };
  if (i === 2) return { id, grid: 8 + i * 8, speed: (t) => (t < 200 ? 47.93 : 47.95) };
  if (i === 9) return { id, grid: 8 + i * 8, speed: (t) => (t > 300 && t < 325 ? 18 : base), pit: [300, 325] };
  if (i === 11) return { id, grid: 8 + i * 8, speed: (t) => (t < 400 ? base : 0) };
  return { id, grid: 8 + i * 8, speed: () => base };
});
const race = new MadeUpRace(PLANS, LENGTH, LIGHTS_S, END_S);
const buffer = race.record();
const CRASH_S = 523;
buffer.pushEvent(CRASH_S, "contact", "ai_8", "ai_7", 9);
const timing = new ReplayTiming(buffer, { lengthM: LENGTH, totalLaps: LAPS });
const cutsM = [0, 210, 620, 1050, 1420, 1900, 2210, 2700, 3100, 3560, 3980];
const options: CoverageOptions = { buffer, timing, highlights: findHighlights(buffer, 400), lengthM: LENGTH, cutsM, playerId: "player" };
const shots = planCoverage(options);
const at = (t: number) => shotOnAir(shots, t)!;
const length = (s: DirectorShot) => s.toS - s.fromS;
const list = (from: number, to: number) => shots.filter((s) => s.toS > from && s.fromS < to).map((s) => `${s.fromS.toFixed(1)} ${s.carId.replace("ai_", "")}${s.withId ? `+${s.withId.replace("ai_", "")}` : ""} ${s.camera}`).join(" | ");

console.log("The coverage");
check("it covers the whole recording, end to end", shots.length > 20 && Math.abs(shots[0].fromS - buffer.startS) < 1e-6 && Math.abs(shots.at(-1)!.toS - buffer.endS) < 1e-6 && shots.every((s, i) => i === 0 || Math.abs(s.fromS - shots[i - 1].toS) < 1e-6), `${shots.length} shots`);
const shortest = Math.min(...shots.map(length));
check("no picture is up for a blink", shortest >= SHOT_MIN_S * 0.7 - 1e-6, `the shortest ${shortest.toFixed(2)} s`);
const lengths = shots.map(length).sort((a, b) => a - b);
check("nor for ever", lengths[lengths.length >> 1] > 5 && lengths[lengths.length >> 1] < 14 && lengths.at(-1)! < 32, `half of them under ${lengths[lengths.length >> 1].toFixed(1)} s, the longest ${lengths.at(-1)!.toFixed(1)}`);
const share = shots.filter((s) => s.camera === "tv_side").reduce((sum, s) => sum + length(s), 0) / buffer.durationS;
check("most of it from the trackside, the rest from closer", share > 0.5 && share < 0.85 && new Set(shots.map((s) => s.camera)).size >= 5, `${(share * 100).toFixed(0)} %, ${[...new Set(shots.map((s) => s.camera))].join(", ")}`);
check("no two shots alike in a row", shots.every((s, i) => i === 0 || s.camera !== shots[i - 1].camera || s.carId !== shots[i - 1].carId));

console.log("What it shows");
check("the lights, from the trackside", at(LIGHTS_S).camera === "tv_side" && at(LIGHTS_S).carId === "ai_0", list(0, 20));
check("the pack to the first corner, from the air", at(LIGHTS_S + 8).camera === "helicopter");
const winner = timing.boardAt(END_S)!.rows[0].id;
check("the winner over the line", at(timing.wonS).carId === winner && at(timing.wonS - 4).carId === winner && at(timing.wonS).camera === "tv_side", list(timing.wonS - 12, timing.wonS + 12));
const mine = timing.finishOf("player")!;
check("and the player", at(mine).carId === "player" && at(mine).camera === "tv_side");
check("a crash is on air before it happens, from outside the cars", ["ai_7", "ai_8"].includes(at(CRASH_S - 3).carId) && at(CRASH_S - 3) === at(CRASH_S + 2) && ["tv_side", "helicopter"].includes(at(CRASH_S).camera), list(CRASH_S - 8, CRASH_S + 8));
const pass = options.highlights.find((h) => h.kind === "overtake" && h.carId === "ai_3")!;
check("a pass for a place too, whole", !!pass && at(pass.tS).carId === "ai_3" && at(pass.tS - 4) === at(pass.tS + 1), pass ? list(pass.tS - 8, pass.tS + 6) : "no pass");
const fight = shots.filter((s) => (s.carId === "ai_3" && s.withId === "ai_2") || (s.carId === "ai_2" && s.withId === "ai_3"));
check("a fight is filmed with both its cars", fight.length >= 3, `${fight.length} shots`);
const time = new Map<string, number>();
for (const s of shots) time.set(s.carId, (time.get(s.carId) ?? 0) + length(s));
check("the player gets more than seventh would", (time.get("player") ?? 0) > 60 && [...time].filter(([id]) => id === "ai_5" || id === "ai_7" || id === "ai_4").every(([, v]) => v < time.get("player")!), [...time].sort((a, b) => b[1] - a[1]).map(([id, v]) => `${id.replace("ai_", "")} ${v.toFixed(0)}`).join(", "));
check("nobody has it all", Math.max(...time.values()) < buffer.durationS * 0.4 && time.size >= 7, `${time.size} cars seen`);
check("a car out of the race is left alone", shots.every((s) => s.carId !== "ai_11" || s.fromS < LIGHTS_S + 412));

console.log("Its cuts");
{
  let blinks = 0;
  for (const s of shots) {
    if (s.camera !== "tv_side") continue;
    for (let t = s.fromS; t < s.toS; t += 0.02) {
      const a = race.distOf(s.carId, t) % LENGTH;
      const b = race.distOf(s.carId, t + 0.02) % LENGTH;
      const cut = cutsM.some((c) => a < c && b >= c) || b < a;
      if (cut && ((t - s.fromS > 0.1 && t - s.fromS < 1.2) || (s.toS - t > 0.1 && s.toS - t < 1.2))) blinks++;
    }
  }
  const trackside = shots.filter((s) => s.camera === "tv_side").length;
  check("they keep clear of the trackside cameras' own", blinks <= trackside * 0.06, `${blinks} close in ${trackside} shots`);
}
{
  const again = planCoverage({ ...options, timing: new ReplayTiming(buffer, { lengthM: LENGTH, totalLaps: LAPS }) });
  check("the same recording is directed the same way", JSON.stringify(again) === JSON.stringify(shots));
  check("a moment has its shot, before the first and after the last too", shotOnAir(shots, -5) === shots[0] && shotOnAir(shots, 1e6) === shots.at(-1) && shotOnAir([], 3) === null && shots.every((s) => shotOnAir(shots, s.fromS + 0.01) === s));
}
{
  const solo = race.record(false, ["player"], 200);
  const run = planCoverage({ buffer: solo, timing: new ReplayTiming(solo, { lengthM: LENGTH }), highlights: findHighlights(solo, 400), lengthM: LENGTH, cutsM, playerId: "player" });
  check("a run alone is filmed as well", run.length > 8 && run.every((s) => s.carId === "player" && s.withId === null), `${run.length} shots`);
  const bare = planCoverage({ ...options, cutsM: [] });
  check("and a circuit with no cameras of its own", bare.length > 20 && bare.every((s) => length(s) > 0));
  // (the work itself, however busy the machine is: this process's own time, the best of three)
  const work = Math.min(...[0, 1, 2].map(() => {
    const before = process.cpuUsage();
    planCoverage({ ...options, timing: new ReplayTiming(buffer, { lengthM: LENGTH, totalLaps: LAPS }) });
    const used = process.cpuUsage(before);
    return (used.user + used.system) / 1000;
  }));
  check("in no time", work < 400, `${work.toFixed(0)} ms for ${(END_S / 60).toFixed(0)} min of ${PLANS.length} cars`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
