/**
 * The broadcast's timing and programme over a replay (src/lib/broadcast/{replay-timing,programme}.ts), on a made-up race
 * whose every distance is known: the running order, gaps against the exact answer, laps and their times, a pass, the pit
 * lane, a retirement, lapped cars, the finish in the order they cross the line, fastest laps; the same answers whichever
 * way the moment is reached; a practice run without race distances; the clock of a run's first lap and of a race's,
 * recorded from the game's own lap clocks; which look suits which cars; and which lower third is up when. Then the three
 * looks drawn on a stand-in canvas at every moment of it, at three picture sizes.
 *
 * Run: npx tsx scripts/verify/verify-replay-broadcast.ts
 */
import { ReplayBuffer } from "../../src/lib/sim/replay-buffer";
import { ReplayTiming } from "../../src/lib/broadcast/replay-timing";
import { DRIVER_S, gapMode, HoldClock, lowerThirdAt, packageFor, rowsAround, type BroadcastCar, type BroadcastEvent } from "../../src/lib/broadcast/programme";
import { BroadcastPainter } from "../../src/components/hud/broadcast/painter";
import type { BroadcastWords } from "../../src/components/hud/broadcast/scene";
import { LapClock } from "../../src/lib/sim/race-session";
import { V4LapClock } from "../../src/lib/sim/v4-lap-clock";
import { MadeUpRace, type CarPlan } from "../lib/replay-race";
import { MadeUpRun } from "../lib/replay-run";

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
const near = (a: number | null | undefined, b: number, tol: number) => a !== null && a !== undefined && Math.abs(a - b) <= tol;

const LENGTH = 2000;
const LAPS = 5;
const LIGHTS_S = 5;
const PLANS: CarPlan[] = [
  { id: "player", grid: 8, speed: () => 50 },
  // Starts second, is 0.4 s behind for a while, passes the player at about 100 s and pulls away
  { id: "ai_B", grid: 28, speed: (t) => (t < 60 ? 50 : t < 130 ? 50.6 : 51) },
  // In the pit lane on its third lap
  { id: "ai_C", grid: 58, speed: (t) => (t > 90 && t < 100 ? 20 : 49.5), pit: [90, 100] },
  // Stops for good after 70 s
  { id: "ai_D", grid: 88, speed: (t) => (t < 70 ? 49 : 0) },
  // Slow enough to be lapped
  { id: "ai_E", grid: 118, speed: () => 38 },
];
const END_S = 240;
const race = new MadeUpRace(PLANS, LENGTH, LIGHTS_S, END_S);
const { ids } = race;
const distOf = (id: string, t: number) => race.distOf(id, t);
const timeAt = (id: string, m: number) => race.timeAt(id, m);
const buffer = race.record();
buffer.pushEvent(timeAt("ai_B", 2 * LENGTH), "best", "ai_B", undefined, 40000);
const timing = new ReplayTiming(buffer, { lengthM: LENGTH, totalLaps: LAPS });

console.log("The race's timing");
{
  check("it is a race, from the lights", timing.isRace && near(timing.raceStartS, LIGHTS_S, 0.3), `${timing.raceStartS.toFixed(2)} s`);
  const order = (t: number) => timing.boardAt(t)!.rows.map((r) => r.id.replace("ai_", "").replace("player", "A")).join("");
  check("the grid's order at the lights", order(2) === "ABCDE", order(2));
  check("a pass turns two places round", order(60) === "ABCDE" && order(200).startsWith("BA"), `${order(60)}, ${order(200)}`);
  let worst = 0;
  let where = "";
  for (let t = 20; t < 190; t += 3.7) {
    const { tS: at, rows } = timing.boardAt(t)!;
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].out || rows[i].intervalS === null) continue;
      const off = Math.abs(rows[i].intervalS! - (at - timeAt(rows[i - 1].id, distOf(rows[i].id, at))));
      if (off > worst) where = `${rows[i].id} at ${at}: ${rows[i].intervalS} to ${rows[i - 1].id}, ${at - timeAt(rows[i - 1].id, distOf(rows[i].id, at))}`;
      worst = Math.max(worst, off);
    }
  }
  check("the gaps are what the road says", worst < 0.02, `at most ${(worst * 1000).toFixed(0)} ms off, ${where}`);
  const exact = 80 - timeAt("player", distOf("ai_B", 80));
  check("and between two cars to the frame", near(timing.gapBetween("player", "ai_B", 80), exact, 0.02), `${timing.gapBetween("player", "ai_B", 80)?.toFixed(3)} s, ${exact.toFixed(3)}`);
  check("no gap to a car that is behind", timing.gapBetween("ai_B", "player", 60) === null);
  const lapped = timing.boardAt(200)!.rows.find((r) => r.id === "ai_E")!;
  check("a lapped car is laps down, not seconds", lapped.lapsDown === 1 && timing.boardAt(60)!.rows.find((r) => r.id === "ai_E")!.lapsDown === 0, `+${lapped.lapsDown}`);
}
{
  const lap2 = timing.boardAt(95)!.rows.find((r) => r.id === "player")!;
  check("a lap is timed to the thousandth or so", near(lap2.lastLapMs, 40000, 3), `${lap2.lastLapMs?.toFixed(1)} ms, 40000`);
  check("the first lap runs from the lights", near(timing.boardAt(50)!.rows.find((r) => r.id === "player")!.lastLapMs, 40160, 80), `${timing.boardAt(50)!.rows.find((r) => r.id === "player")!.lastLapMs?.toFixed(0)} ms`);
  check("the lap counts with the leader", timing.boardAt(30)!.lap === 1 && timing.boardAt(100)!.lap === 3);
  const clock = timing.lapClock("player", 60)!;
  check("the lap being driven runs on", clock.lap === 2 && near(clock.currentMs, (60 - timeAt("player", LENGTH)) * 1000, 15), `${clock.currentMs?.toFixed(0)} ms into lap ${clock.lap}`);
  check("each new fastest lap is news once", timing.fastestLaps.length >= 1 && timing.fastestLaps.every((f, i, all) => i === 0 || (f.ms < all[i - 1].ms && f.tS >= all[i - 1].tS)));
}
{
  const row = (id: string, t: number) => timing.boardAt(t)!.rows.find((r) => r.id === id)!;
  check("the pit lane shows, and only then", row("ai_C", LIGHTS_S + 95).pit && !row("ai_C", LIGHTS_S + 85).pit && !row("ai_C", LIGHTS_S + 105).pit);
  check("and since when", near(timing.pitSince("ai_C", LIGHTS_S + 95), LIGHTS_S + 90, 0.11) && timing.pitSince("ai_C", 60) === null);
  check("a car that stops for good is out, last", row("ai_D", 100).out && row("ai_D", 100).position === 5 && !row("ai_D", 60).out);
  check("arrows for a place won and lost", timing.boardAt(timeAtPass() + 1)!.rows.some((r) => r.moved > 0) && timing.boardAt(timeAtPass() + 1)!.rows.some((r) => r.moved < 0) && timing.boardAt(50)!.rows.every((r) => r.moved === 0));
}
function timeAtPass(): number {
  for (let t = LIGHTS_S; t < END_S; t += 0.05) if (distOf("ai_B", t) > distOf("player", t)) return t;
  return Number.NaN;
}
{
  const won = timeAt("ai_B", LAPS * LENGTH);
  check("the winner is the first over the line", near(timing.wonS, won, 0.02), `${timing.wonS.toFixed(3)} s, ${won.toFixed(3)}`);
  const after = timing.boardAt(END_S - 1)!.rows;
  check("the rest finish as they cross it", after[0].id === "ai_B" && after[1].id === "player" && after[0].finished && after[1].finished);
  check("by the time between them at the line", near(after[1].gapS, timeAt("player", LAPS * LENGTH) - won, 0.03), `+${after[1].gapS?.toFixed(3)}`);
  const e = after.find((r) => r.id === "ai_E")!;
  check("a lapped car finishes on its next crossing", e.finished && e.lapsDown >= 1, `+${e.lapsDown}`);
}
{
  const battle = timing.battles().find((b) => [b.ahead, b.behind].includes("player") && [b.ahead, b.behind].includes("ai_B"));
  check("two cars close together are a fight, through the pass", !!battle && battle.fromS < 30 && battle.toS > timeAtPass(), battle ? `${battle.fromS.toFixed(0)} to ${battle.toS.toFixed(0)} s, for P${battle.position}` : "");
  // The same moment, from a fresh reading and after others were asked for
  const fresh = new ReplayTiming(buffer, { lengthM: LENGTH, totalLaps: LAPS });
  check("the same answer however the moment is reached", JSON.stringify(fresh.boardAt(123.4)) === JSON.stringify(timing.boardAt(123.4)));
}
{
  const solo = new ReplayTiming(race.record(false, ["player"], 130), { lengthM: LENGTH });
  check("a run alone has no order", !solo.isRace && solo.boardAt(60) === null);
  const clock = solo.lapClock("player", 100)!;
  check("but its laps are timed", clock.lap === 3 && near(clock.lastMs, 40000, 5) && near(clock.bestMs, 40000, 5), `lap ${clock.lap}, last ${clock.lastMs?.toFixed(1)}`);
  const empty = new ReplayTiming(new ReplayBuffer(), { lengthM: LENGTH });
  check("nothing recorded, nothing shown", !empty.isRace && empty.boardAt(0) === null && empty.battles().length === 0);
}
{
  // A hill climb of 1,800 m on a loop of 4,800: 60 m of waiting for the start, 200 m of road past the finish, and back to
  // the wait by hand. Two runs, 50 m/s and then 60
  const climb = new ReplayBuffer();
  const runs = [{ at: 5, v: 50 }, { at: 60, v: 60 }];
  for (let t = 0; t < 110; t += 1 / 20) {
    const run = runs[t < 55 ? 0 : 1];
    const s = -60 + Math.min(2060, Math.max(0, t - run.at) * run.v);
    climb.push(t, [{ id: "player", x: s, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, speedKmh: run.v * 3.6, steer: 0, throttle: 1, brake: 0, gear: 5, rpm: 9000, s: (s + 4800) % 4800, lap: 1, pit: false }]);
  }
  const timed = new ReplayTiming(climb, { lengthM: 4800, finishM: 1800 });
  const [waiting, up, over, again, end] = [3, 16.2, 50, 70, 105].map((t) => timed.lapClock("player", t)!);
  check("a hill climb's clock starts at its start line", waiting.currentMs === null && near(up.currentMs, 10000, 2) && up.lastMs === null, `${up.currentMs?.toFixed(1)}`);
  check("and stops at its finish", near(over.currentMs, 36000, 2) && near(over.lastMs, 36000, 2) && near(over.lastAtS, 42.2, 0.01), `${over.lastMs?.toFixed(1)}`);
  check("the next run starts it again", again.lap === 2 && near(again.currentMs, 9000, 2) && again.lastLap === 1 && near(end.lastMs, 30000, 2) && near(end.bestMs, 30000, 2) && end.lastLap === 2);
}
{
  // An online race: the others' distances come over the network, a metre and a half off either way from frame to frame
  const rough = new ReplayTiming(race.record(true, ids, END_S, 1.5), { lengthM: LENGTH, totalLaps: LAPS });
  let gapOff = 0;
  let orders = 0;
  for (let t = 20; t < 190; t += 3.7) {
    const a = timing.boardAt(t)!.rows;
    const b = rough.boardAt(t)!.rows;
    if (a.map((r) => r.id).join() !== b.map((r) => r.id).join() && Math.abs(t - timeAtPass()) > 6) orders++;
    for (const r of a) {
      const g = b.find((x) => x.id === r.id)!;
      if (r.gapS !== null && g.gapS !== null && !r.out && !g.out) gapOff = Math.max(gapOff, Math.abs(r.gapS - g.gapS));
    }
  }
  const laps = (t: ReplayTiming) => t.boardAt(END_S - 1)!.rows.map((r) => `${r.id}+${r.lapsDown}${r.finished ? "f" : ""}`).join(" ");
  check("the same race over a rough connection", orders === 0 && gapOff < 0.12 && laps(rough) === laps(timing) && near(rough.wonS, timing.wonS, 0.06), `gaps at most ${(gapOff * 1000).toFixed(0)} ms off, won ${((rough.wonS - timing.wonS) * 1000).toFixed(0)} ms off`);
}

console.log("The first lap's clock");
{
  // 2,000 m at 50 m/s: a lap is 40 s
  const circuit = { lapLengthM: LENGTH, sectorStartsM: [700, 1400] as const };
  /**
   * The replay's clock against the game's, at every frame recorded: the clock on a lap, none on an out lap; and each
   * lap's time. `standInMs`: recorded after a flashback before V4 had its car again, which the game's clock leaves out
   */
  const same = (name: string, run: MadeUpRun, want: { laps: number[]; clocked: number; standInMs?: number }) => {
    const read = new ReplayTiming(run.buffer, { lengthM: run.lengthM, finishM: run.finishM });
    let off = 0;
    let wrong = "";
    let clocked = 0;
    for (const f of run.shown) {
      const c = read.lapClock("player", f.tS)!;
      if (f.ms !== null) clocked++;
      if ((c.currentMs === null) !== (f.ms === null) || c.lap !== f.lap) wrong ||= `at ${f.tS.toFixed(2)} s: lap ${c.lap} ${c.currentMs?.toFixed(0)}, the game's ${f.lap} ${f.ms?.toFixed(0)}`;
      else if (f.ms !== null) off = Math.max(off, Math.abs(c.currentMs! - f.ms));
    }
    const times = run.ended.map((e) => ({ ...e, read: read.lapClock("player", e.tS + 0.3)! }));
    const lapsRight = times.every((e) => e.read.lastMs === e.ms && near(e.read.lastAtS, e.tS, 0.1)) && JSON.stringify(run.ended.map((e) => Math.round(e.ms / 1000))) === JSON.stringify(want.laps);
    check(name, wrong === "" && off < 5 + (want.standInMs ?? 0) && lapsRight && near(clocked / 20, want.clocked, 0.3), wrong || `${(clocked / 20).toFixed(1)} s with a clock, at most ${off.toFixed(1)} ms off, laps ${times.map((e) => e.read.lastMs?.toFixed(1)).join(", ")}`);
    return read;
  };
  const flying = new MadeUpRun(new V4LapClock(circuit));
  flying.start(1500.4);
  flying.drive(50, 95);
  const read = same("a flying lap has its clock and its time, from the line on", flying, { laps: [40, 40], clocked: 85 });
  check("none on the lead-in", read.lapClock("player", 5)!.currentMs === null && read.lapClock("player", 5)!.lap === 0);
  check("and the first is the fastest so far", near(read.fastestLaps[0]?.tS, 50, 0.1) && near(read.lapClock("player", 60)!.bestMs, 40000, 1e-6));

  const standing = new MadeUpRun(new V4LapClock(circuit));
  standing.start(1990.4);
  standing.drive(0, 3);
  standing.drive(25, 100);
  same("a standing start", standing, { laps: [80], clocked: 99.6 });

  // The lap count and the best lap are kept over a restart: the first lap here is no best, and has its time
  const again = new MadeUpRun(new V4LapClock(circuit));
  again.start(1800.4);
  again.drive(50, 130);
  again.start(1800.4);
  again.drive(40, 115);
  const restarted = same("a restart, on lap 4 and slower than before it", again, { laps: [50, 50], clocked: 110 });
  check("counted on from the laps before", restarted.lapClock("player", 20)!.lap === 4 && again.buffer.events().every((e) => e.kind !== "best"));

  // A flashback of 10 s on the first lap; the stand-in car is recorded, on a count of its own, until V4 has its car again
  const back = new MadeUpRun(new V4LapClock(circuit));
  back.start(1800.4);
  back.drive(50, 30);
  back.flashback(20, [{ lap: 7 }, { lap: 1, outLap: true }]);
  back.drive(50, 40);
  same("a flashback on the first lap: the clock goes on from then", back, { laps: [40], clocked: 56, standInMs: 150 });
  const over = new MadeUpRun(new V4LapClock(circuit));
  over.start(1800.4);
  over.drive(50, 47);
  over.flashback(38, [{ lap: 2 }]);
  over.drive(50, 40);
  same("one back over the line, to the lap before", over, { laps: [40], clocked: 74, standInMs: 100 });
  const out = new MadeUpRun(new V4LapClock(circuit));
  out.start(1500.4);
  out.drive(50, 14);
  out.flashback(6, []);
  out.drive(50, 50);
  same("and one to the out lap: the clock starts at the line again", out, { laps: [40], clocked: 46 });

  // Backed over the line: that lap has no time, and the next has its clock from the line
  const reversed = new MadeUpRun(new V4LapClock(circuit));
  reversed.start(1800.4);
  reversed.drive(50, 6);
  reversed.drive(-25, 10);
  reversed.drive(50, 50);
  same("backed over the line, a lap starts afresh", reversed, { laps: [40], clocked: 53 });

  // A recording that begins on a lap (the window's older end gone): no clock on it. Its time is known where the game gave one
  const late = new MadeUpRun(new V4LapClock(circuit));
  late.start(1800.4);
  late.drive(50, 20);
  late.forget();
  late.drive(50, 80);
  const mid = new ReplayTiming(late.buffer, { lengthM: LENGTH });
  const [on, next] = [30, 50].map((t) => mid.lapClock("player", t)!);
  check("a lap begun before the recording has no clock, but the time the game gave it", on.lap === 1 && on.currentMs === null && near(next.lastMs, 40000, 1e-6) && next.lap === 2 && near(next.currentMs, 6008, 5), `lap ${on.lap} ${on.currentMs}, then ${next.lastMs}`);

  const hill = new MadeUpRun(new V4LapClock({ lapLengthM: 4800, sectorStartsM: [600, 1200], pointToPoint: { finishS: 1800, startBoxM: 12 } }), 4800, 1800);
  hill.start(4790);
  hill.drive(0, 3);
  hill.drive(50, 45);
  hill.start(4790);
  hill.drive(0, 3);
  hill.drive(45, 48);
  const climbed = new ReplayTiming(hill.buffer, { lengthM: 4800, finishM: 1800 });
  const [wait, half, top] = [2, 13.2222, 47].map((t) => climbed.lapClock("player", t)!);
  check("a hill climb's run after a restart", wait.currentMs === null && near(half.currentMs, 10000, 5) && near(top.lastMs, 40000, 1e-6) && top.currentMs === top.lastMs, `${half.currentMs?.toFixed(1)}, ${top.lastMs?.toFixed(1)}`);
}
{
  // A race whose cars answer the lights 0.31 s late and more; each car's laps from the game's own lap clock, best laps recorded as it has them
  const slow = (after: number, v: number) => (t: number) => (t < after ? 0 : v);
  const grid: CarPlan[] = [
    { id: "player", grid: 8, speed: slow(0.35, 50) },
    { id: "ai_B", grid: 24, speed: slow(0.31, 49) },
    { id: "ai_C", grid: 40, speed: slow(0.4, 48) },
  ];
  const lit = new MadeUpRace(grid, LENGTH, LIGHTS_S, 130);
  const clocks = (from: MadeUpRace, each: (id: string, clock: LapClock, tS: number, raceS: number) => void) => {
    for (const { id } of from.plans) {
      const clock = new LapClock(LENGTH, { interpolate: true });
      const s = (t: number) => ((from.distOf(id, t) % LENGTH) + LENGTH) % LENGTH;
      clock.reset(s(0));
      for (let i = Math.round(LIGHTS_S * 100); i < 130 * 100; i++) {
        clock.update(s(i / 100), i / 100 - LIGHTS_S, 99);
        each(id, clock, i / 100, i / 100 - LIGHTS_S);
      }
    }
  };
  const truth = new Map<string, { tS: number; ms: number }[]>();
  const given = lit.record();
  const plain = lit.record();
  clocks(lit, (id, clock, tS) => {
    const laps = truth.get(id) ?? truth.set(id, []).get(id)!;
    if (clock.lapsDone === laps.length) return;
    const best = laps.length === 0 || clock.bestLapMs! < Math.min(...laps.map((l) => l.ms));
    laps.push({ tS, ms: clock.lastLapMs! });
    if (best) given.pushEvent(tS, "best", id, undefined, clock.bestLapMs!);
  });
  const read = new ReplayTiming(given, { lengthM: LENGTH });
  const first = truth.get("player")![0];
  check("a race's first lap runs from the lights, as the game's does", near(read.raceStartS, LIGHTS_S, 0.012) && near(read.lapClock("player", 25)!.currentMs, 20000, 12) && read.lapClock("player", 25)!.lap === 1, `${read.lapClock("player", 25)!.currentMs?.toFixed(0)} ms at 20 s`);
  check("before the car is over the line too", near(read.lapClock("ai_C", 5.6)!.currentMs, 600, 12) && read.lapClock("ai_C", 5.6)!.lap === 1);
  check("and not before the lights", read.lapClock("player", 4.9)!.currentMs === null && read.lapClock("player", 4.9)!.lap === 0);
  check("its time is the game's", lit.ids.every((id) => read.lapClock(id, truth.get(id)![0].tS + 0.3)!.lastMs === truth.get(id)![0].ms) && read.boardAt(first.tS + 0.3)!.rows.find((r) => r.id === "player")!.lastLapMs === first.ms, `${first.ms} ms`);
  const without = new ReplayTiming(plain, { lengthM: LENGTH });
  check("without one, from the first car away", near(without.lapClock("player", 25)!.currentMs, 19690, 60) && near(without.lapClock("player", first.tS + 0.3)!.lastMs, first.ms - 310, 60), `${without.lapClock("player", 25)!.currentMs?.toFixed(0)} ms at 20 s`);
  const joined = new ReplayBuffer();
  for (let t = 20; t < 100; t += 1 / 20) joined.push(t, given.frameAt(t)!.cars.map((c) => ({ ...c })));
  const half = new ReplayTiming(joined, { lengthM: LENGTH });
  check("a race recorded from its middle has no clock on that lap", half.lapClock("player", 25)!.currentMs === null && half.lapClock("player", 25)!.lap === 1 && half.lapClock("player", 50)!.lastMs === null && near(half.lapClock("player", 60)!.currentMs, (60 - first.tS) * 1000, 15) && near(half.lapClock("player", 95)!.lastMs, 40000, 5), `then lap ${half.lapClock("player", 60)!.lap} at ${half.lapClock("player", 60)!.currentMs?.toFixed(0)} ms`);
}

// ── The programme ──
console.log("What is on when");
const carOf = (id: string, i: number, classId: BroadcastCar["classId"] = "f1"): BroadcastCar => ({
  id,
  code: id === "player" ? "YOU" : id.replace("ai_", "CA"),
  first: i % 2 ? "Jean-Baptiste" : "",
  last: i === 1 ? "van der Westhuizen-Montgomery" : `Driver ${id}`,
  number: i === 0 ? null : 10 + i,
  color: ["#ccff00", "#101010", "#ffffff", "#ff0000", "#1e41ff"][i % 5],
  isPlayer: id === "player",
  classId,
  className: classId.toUpperCase(),
  classColor: "#00e5ff",
  car: "Prototype",
});
const eventOf = (t: ReplayTiming, cars: BroadcastCar[], fromTheStart = true): BroadcastEvent => ({
  timing: t,
  cars: new Map(cars.map((c) => [c.id, c])),
  venue: "Autódromo José Carlos Pace",
  lengthM: LENGTH,
  totalLaps: LAPS,
  outline: Array.from({ length: 120 }, (_, i) => ({ x: Math.cos(i / 19) * 400, z: Math.sin(i / 19) * 150 })),
  startS: 0,
  fromTheStart,
});
const event = eventOf(timing, ids.map((id, i) => carOf(id, i)));
{
  const kind = (t: number, focus = "player", focusS = 100) => lowerThirdAt(event, t, focus, focusS)?.kind ?? null;
  check("the title opens the recording", kind(2) === "title" && lowerThirdAt(eventOf(timing, [], false), 2, "player", 100)?.kind !== "title");
  check("another car's card comes up when the picture goes to it", kind(60, "ai_E", 1) === "driver" && kind(60, "ai_E", DRIVER_S + 1) === null);
  check("then the fight it is in", kind(30) === "battle");
  check("the pit lane while it is there", kind(LIGHTS_S + 95, "ai_C") === "pit");
  check("the winner at the flag", kind(timing.wonS + 2) === "winner" && kind(timing.wonS + 12) !== "winner");
  const third = lowerThirdAt(event, timing.wonS + 2, "player", 100);
  check("by name", third?.kind === "winner" && third.id === "ai_B");
  const fast = timing.fastestLaps[0];
  check("a fastest lap when it is set", kind(fast.tS + 1) === "fastest");
}
{
  /** The card after `pausedS` on a replay paused at `atS`, played up to there and on for `thenS` */
  const pausedAt = (atS: number, pausedS: number, thenS = 0) => {
    const hold = new HoldClock();
    let clock = 0;
    let card: ReturnType<HoldClock["settle"]> = null;
    let least = Infinity;
    const look = (t: number, dt: number) => {
      clock += dt;
      card = hold.settle(event, lowerThirdAt(event, t, "player", 100), t, clock);
      if (t >= atS) least = Math.min(least, card?.inS ?? -1);
    };
    for (let t = Math.max(0, atS - 1); t < atS; t += 1 / 60) look(t, 1 / 60);
    for (let s = 0; s < pausedS; s += 1 / 60) look(atS, 1 / 60);
    for (let t = atS + 1 / 60; t < atS + thenS; t += 1 / 60) look(t, 1 / 60);
    return { card: card as ReturnType<HoldClock["settle"]>, hold, least };
  };
  const opening = pausedAt(0.8, 3);
  check("paused with the title half in, it comes in whole and stays", opening.card?.kind === "title" && opening.card.inS > 2 && opening.card.inS < 3 && opening.card.leftS > 5, `${opening.card?.inS.toFixed(1)} s in`);
  const step = opening.hold.step;
  opening.hold.settle(event, lowerThirdAt(event, 0.8, "player", 100), 0.8, 99);
  check("then nothing on it moves", opening.hold.step === step);
  check("half out, it leaves", pausedAt(6.8, 1).card === null);
  check("whole, it stays as it is", pausedAt(4, 3).card?.inS === lowerThirdAt(event, 4, "player", 100)?.inS);
  check("played on, it doesn't come in a second time", pausedAt(0.8, 3, 2).least > 0.15 && pausedAt(0.8, 3, 2).card!.inS > 3);
  const timed = pausedAt(6.4, 4);
  check("the timing slides all the way in too", timed.hold.introS > 2, `${timed.hold.introS.toFixed(1)} s ahead`);
  timed.hold.settle(event, lowerThirdAt(event, 30, "player", 100), 30, 50);
  check("a seek starts from the replay's own time", timed.hold.introS === 0);
}
check("single-seaters get the Grand Prix look", packageFor([carOf("a", 0, "f1")]) === "grandPrix" && packageFor([carOf("a", 0, "fs")]) === "grandPrix");
check("prototypes and mixed grids the Endurance one", packageFor([carOf("a", 0, "hypercar")]) === "endurance" && packageFor([carOf("a", 0, "gt3"), carOf("b", 1, "road")]) === "endurance");
check("everything else the Sprint one", packageFor([carOf("a", 0, "gt3")]) === "sprint" && packageFor([carOf("a", 0, "stock")]) === "sprint");
check("the last column turns between the gap ahead and to the leader", gapMode(1).mode === "interval" && gapMode(30).mode === "gap" && gapMode(-1).mode === "gap");
check("a short list keeps the leader and the followed car", JSON.stringify(rowsAround(20, 5, 10)) === "[0,8,9,10,11]" && JSON.stringify(rowsAround(20, 5, 19)) === "[0,16,17,18,19]" && JSON.stringify(rowsAround(20, 5, 0)) === "[0,1,2,3,4]" && rowsAround(4, 9, 2).length === 4);

// ── The three looks, on a canvas that notes what is drawn ──
console.log("The looks");
{
  let bad = "";
  let cut = "";
  let texts: { text: string; x: number; y: number }[] = [];
  let depth = 0;
  let scale = 1;
  const finite = (what: string, ...v: number[]) => {
    if (!v.every(Number.isFinite)) bad ||= `${what}(${v.join(", ")})`;
  };
  const ink = {
    font: "",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "",
    lineJoin: "",
    textAlign: "",
    textBaseline: "",
    direction: "",
    globalAlpha: 1,
    save: () => void depth++,
    restore: () => void depth--,
    scale: (x: number) => void (scale = x),
    translate: (x: number, y: number) => finite("translate", x, y),
    beginPath() {},
    closePath() {},
    clip() {},
    fill() {},
    stroke() {},
    rect: (...a: number[]) => finite("rect", ...a),
    fillRect: (...a: number[]) => finite("fillRect", ...a),
    moveTo: (...a: number[]) => finite("moveTo", ...a),
    lineTo: (...a: number[]) => finite("lineTo", ...a),
    arc: (x: number, y: number, r: number, a: number, b: number) => finite("arc", x, y, r, a, b),
    // Wide letters, and a width that doesn't quite go with the size, as in some browsers
    measureText: (t: string) => ({ width: t.length * Number(/([\d.]+)px/.exec(ink.font)?.[1] ?? 10) * 0.68 + 0.3 }),
    fillText: (text: string, x: number, y: number) => {
      finite("fillText", x, y);
      if (/undefined|NaN|null|Infinity/.test(text)) bad ||= `text "${text}"`;
      if (/^.{0,3}…$/.test(text)) cut ||= text;
      texts.push({ text, x, y });
    },
    createLinearGradient: (...a: number[]) => (finite("gradient", ...a), { addColorStop() {} }),
    createRadialGradient: (...a: number[]) => (finite("gradient", ...a), { addColorStop() {} }),
  };
  const words: BroadcastWords = {
    lap: "Lap", finalLap: "Final lap", interval: "Interval", gap: "Gap", leader: "Leader", pit: "Pit", out: "Out", finished: "Finished", winner: "Winner", fastestLap: "Fastest lap",
    pitLane: "Pit lane", best: "Best", last: "Last", race: "Race", practice: "Practice",
    battleFor: (p) => `Battle for P${p}`, laps: (n) => `${n} laps`, lapsDown: (n) => `+${n} laps`, upper: (t) => t.toUpperCase(),
  };
  const painter = new BroadcastPainter(ink as unknown as CanvasRenderingContext2D, { display: "D", body: "B", mono: "M" }, words);
  const solo = eventOf(new ReplayTiming(race.record(false, ["player"], 130), { lengthM: LENGTH }), [carOf("player", 0)]);
  let drawn = 0;
  let outside = "";
  for (const look of ["grandPrix", "endurance", "sprint"] as const) {
    for (const [w, h] of [[1920, 1080], [3440, 1440], [844, 390]] as const) {
      for (const race of [event, solo]) {
        for (let t = 0; t < (race === solo ? 130 : END_S); t += 1.9) {
          for (const focus of race === solo ? ["player"] : ["player", "ai_B", "ai_D"]) {
            texts = [];
            ink.globalAlpha = 1;
            const gauge = { speed: 212, unit: "km/h", gear: focus === "ai_B" ? null : "6", revs: focus === "ai_B" ? null : 0.8, throttle: 1, brake: 0 };
            painter.draw(w, h, look, race, { tS: t, focusId: focus, focusForS: t % 20, gauge: focus === "ai_D" ? null : gauge, places: ids.map((id) => ({ id, x: distOf(id, t) % 300, z: 0 })), bottom: 0, card: lowerThirdAt(race, t, focus, t % 20), introS: 0 });
            drawn++;
            if (depth !== 0) bad ||= `${look}: save and restore don't pair up at ${t}`;
            if (ink.globalAlpha !== 1) bad ||= `${look}: left half see-through at ${t}`;
            for (const x of texts) if (x.y * scale > h + 1 || x.x * scale > w + 1) outside ||= `${look} ${w}x${h} at ${t.toFixed(1)}: "${x.text}" at ${(x.x * scale).toFixed(0)}, ${(x.y * scale).toFixed(0)}`;
          }
        }
      }
    }
  }
  check("every moment of the race draws in every look", bad === "", bad || `${drawn} pictures`);

  // A full grid, close together and lapping its last cars
  const grid: CarPlan[] = Array.from({ length: 20 }, (_, i) => ({ id: i === 9 ? "player" : `ai_${i}`, grid: 8 + 8 * i, speed: (t) => 50 - 0.55 * i + Math.sin(t / 9 + i * 2) }));
  const full = new MadeUpRace(grid, LENGTH, LIGHTS_S, 220);
  const fullTiming = new ReplayTiming(full.record(), { lengthM: LENGTH, totalLaps: LAPS });
  const fullEvent = eventOf(fullTiming, grid.map((c, i) => carOf(c.id, i)));
  let missing = "";
  let unplaced = "";
  const began = performance.now();
  let pictures = 0;
  for (const look of ["grandPrix", "endurance", "sprint"] as const) {
    for (const [w, h] of [[1920, 1080], [844, 390]] as const) {
      for (let t = 15; t < 220; t += 2.3) {
        texts = [];
        const focus = pictures % 2 ? "player" : "ai_19";
        painter.draw(w, h, look, fullEvent, { tS: t, focusId: focus, focusForS: 100, gauge: null, places: [], bottom: 0, card: null, introS: 0 });
        pictures++;
        const rows = fullTiming.boardAt(t)!.rows;
        if (rows.length !== 20 || rows.some((x, i) => x.position !== i + 1)) unplaced ||= `${rows.length} at ${t}`;
        // (the Endurance list goes by the cars' numbers)
        const { code, number } = fullEvent.cars.get(focus)!;
        if (!texts.some((x) => x.text === code || x.text === String(number))) missing ||= `${look} ${w}x${h} at ${t.toFixed(1)}: ${code}`;
        for (const x of texts) if (x.y * scale > h + 1 || x.x * scale > w + 1) outside ||= `20 cars, ${look} ${w}x${h} at ${t.toFixed(1)}: "${x.text}" at ${(x.x * scale).toFixed(0)}, ${(x.y * scale).toFixed(0)}`;
      }
    }
  }
  check("twenty cars all have their place", unplaced === "" && bad === "", unplaced || bad || `${pictures} pictures, ${((performance.now() - began) / pictures).toFixed(2)} ms each`);
  check("and the followed one is always on the list", missing === "", missing);
  check("and nothing is written off the picture", outside === "", outside);
  check("nor is a driver's code cut short", cut === "", cut);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
