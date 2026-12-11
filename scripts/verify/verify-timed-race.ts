/**
 * Timed races (#316, race-length.ts): when the time is up the leader finishes the lap they are on, then every other
 * car finishes the lap it is on. Checks the rule's helpers, a car's lap clock, the online race (each car's own count
 * at the time, and a count that comes in late), an AI race run to its end, the official result book, what goes over
 * the wire, and a private room's gate on builds from before timed races.
 *
 *   REALISM_REF=… NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-timed-race.ts
 */
import "../lib/use-procedural-track";
import * as THREE from "three";
import {
  finalLapsAt,
  isRaceMinutes,
  lapsToRun,
  raceClockLabel,
  raceTimeLimitS,
  TIMED_RACE_MAX_LAPS,
  timedCloseS,
  timedRaceLapEstimate,
} from "../../src/lib/sim/race-length";
import { LapClock, MultiplayerRace } from "../../src/lib/sim/race-session";
import { MultiplayerSyncManager, type InterpolatedPeerState, type RaceStartInfo } from "../../src/lib/sim/multiplayer-sync";
import { PROTOCOL_VERSION, sanitizeControl, sanitizeLobbySettings, sanitizeRace, sanitizeStart } from "../../src/lib/net/wire";
import { addFinish, finishProblem, newResultBook, RESULT_CLOSE_MS, resultCloseMs, resultDue, type FinishMessage } from "../../src/lib/net/official-result";
import { AiOpponentField, AI_DRIVERS } from "../../src/lib/sim/ai-opponents";
import { F1Physics2026 } from "../../src/lib/f1-physics-2026";
import { getActiveTrackData } from "../../src/lib/track-data";
import { FinalLapCue, finalLapState } from "../../src/lib/broadcast/final-lap";
import { carPhysicsVersion } from "../../src/lib/sim/lap-types";
import { DEFAULT_RACE_SETUP, pendingRaceSetupKeys, raceMinutesOf, type RaceSetup } from "../../src/lib/sim/race-setup";
import { raceSetupFor, weeklyRaceTerms } from "../../src/lib/sim/session-race-setup";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};
const section = (title: string) => console.log(`\n-- ${title}`);

section("the rule's helpers");
{
  check("a time is whole minutes from 5 to 90", isRaceMinutes(5) && isRaceMinutes(45) && isRaceMinutes(90) && !isRaceMinutes(4) && !isRaceMinutes(91) && !isRaceMinutes(30.5) && !isRaceMinutes("30"));
  check("a timed race's limit in seconds; none for a race over laps", raceTimeLimitS({ raceMinutes: 30 }) === 1800 && raceTimeLimitS({}) === null);
  check("the lap estimate: laps done at the time, plus the one under way", timedRaceLapEstimate(30, 100) === 19 && timedRaceLapEstimate(45, 90) === 31);
  check("the lap estimate stays inside 1..99", timedRaceLapEstimate(60, 10) === TIMED_RACE_MAX_LAPS && timedRaceLapEstimate(5, 0) === 1 && timedRaceLapEstimate(5, 900) === 1);
  check("the final count is one more than the most laps done at the time", finalLapsAt([7, 9, 8]) === 10 && finalLapsAt([]) === 1 && finalLapsAt([150]) === TIMED_RACE_MAX_LAPS);
  check(
    "a lap clock runs to the cap before the time, to the final count after",
    lapsToRun({ laps: 19, raceMinutes: 30 }, null) === TIMED_RACE_MAX_LAPS && lapsToRun({ laps: 19, raceMinutes: 30 }, 12) === 12 && lapsToRun({ laps: 7 }, 3) === 7,
  );
  check("the clock reads minutes and seconds, rounded up", raceClockLabel(2700) === "45:00" && raceClockLabel(599.2) === "10:00" && raceClockLabel(0.4) === "0:01" && raceClockLabel(-3) === "0:00");
  check("the close: 1.5 winner's best laps, at least 90 s", timedCloseS(90_000) === 135 && timedCloseS(40_000) === 90 && timedCloseS(null, 120) === 180 && timedCloseS(null) === 90);
}

section("the setup a race runs on, with Time picked for AI races");
{
  const timed = { ...DEFAULT_RACE_SETUP, length: "time" as const, minutes: 30 };
  check("the player's own AI race runs the time picked", raceMinutesOf(raceSetupFor(timed, { kind: "ai" })) === 30);
  check("…and over laps when Laps is picked (the saved minutes ignored)", raceMinutesOf({ ...timed, length: "laps" }) === undefined);
  const lapsRace = raceSetupFor(timed, { kind: "ai", setup: weeklyRaceTerms({ laps: 7, vehicle: "amg-gt3" }) });
  check("a scheduled race over laps against the AI (nobody else entered) runs its laps, not the saved time", lapsRace.length === "laps" && lapsRace.laps === 7 && raceMinutesOf(lapsRace) === undefined, JSON.stringify({ length: lapsRace.length, laps: lapsRace.laps }));
  const longRace = raceSetupFor({ ...DEFAULT_RACE_SETUP, pitStops: 2 }, { kind: "ai", setup: weeklyRaceTerms({ laps: 27, raceMinutes: 45, vehicle: "lc25" }) });
  check("the long race against the AI runs its own time, whatever the player saved", raceMinutesOf(longRace) === 45 && longRace.laps === 27);
  check("…and asks for no stop, as the long race online (its stops are free), whatever stops the player saved", longRace.pitStops === 0 && lapsRace.pitStops === 0);
  // The pause menu's "applies on restart": a length row the race doesn't run to waits for a switch, not a restart
  const lapsSetup: RaceSetup = { ...DEFAULT_RACE_SETUP, length: "laps", laps: 5, minutes: 20 };
  const timedSetup: RaceSetup = { ...DEFAULT_RACE_SETUP, length: "time", minutes: 30 };
  const pend = (a: RaceSetup, b: RaceSetup) => pendingRaceSetupKeys(a, b).join(",");
  check("a lap race whose saved minutes changed has nothing pending", pend(lapsSetup, { ...lapsSetup, minutes: 30 }) === "", pend(lapsSetup, { ...lapsSetup, minutes: 30 }));
  check("…its laps changed is pending", pend(lapsSetup, { ...lapsSetup, laps: 8 }) === "laps");
  check("a timed race whose saved laps changed has nothing pending", pend(timedSetup, { ...timedSetup, laps: 12 }) === "", pend(timedSetup, { ...timedSetup, laps: 12 }));
  check("…its minutes changed is pending", pend(timedSetup, { ...timedSetup, minutes: 45 }) === "minutes");
  check("switching laps to time is pending, with the minutes it will run", pend(lapsSetup, { ...lapsSetup, length: "time", minutes: 30 }) === "length,minutes");
}

section("a car's lap clock");
{
  const L = 1000;
  const clock = new LapClock(L);
  clock.reset(L - 5);
  // 10 m/s from 5 m behind the line: laps done at 100.5, 200.5, 300.5 s
  let t = 0;
  let s = L - 5;
  for (; t < 310; t += 0.1) {
    s = (s + 1) % L;
    clock.update(s, t + 0.1, TIMED_RACE_MAX_LAPS);
  }
  check("laps done by a time come from the crossings", clock.lapsDoneAt(300) === 2 && clock.lapsDoneAt(150) === 1 && clock.lapsDoneAt(50) === 0, `${clock.lapsDoneAt(300)} ${clock.lapsDoneAt(150)}`);
  check("not finished while the lap clock runs to the cap", clock.finishTimeS === null && clock.lapsDone === 3, String(clock.lapsDone));
  check("a count lower than the laps run finishes the car where it should have", clock.finishAtLap(2) && clock.finishLaps === 2 && Math.abs((clock.finishTimeS ?? 0) - 200.5) < 0.2, String(clock.finishTimeS));
  check("a finish stands: no second one", !clock.finishAtLap(1) && clock.finishLaps === 2);
  const short = new LapClock(L);
  short.reset(0);
  check("a car short of the count is not finished by it", !short.finishAtLap(1) && short.finishTimeS === null);
}

section("an online race: each car's own count at the time");
{
  const L = 1000;
  const start: RaceStartInfo = {
    id: "race-t",
    lightsStartHostMs: 10_000,
    holdMs: 500,
    laps: timedRaceLapEstimate(5, 100),
    raceMinutes: 5,
    collisions: "on",
    carClass: "any",
    trackId: "rwanda_official_short",
    grid: ["host", "me", "other"],
  };
  const roster = [
    { peerId: "host", name: "Host", code: "HST", color: "#ff0000" },
    { peerId: "me", name: "Me", code: "MEE", color: "#00ff00" },
    { peerId: "other", name: "Other", code: "OTH", color: "#0000ff" },
  ];
  const lightsOut = 10_000 + 5_000 + 500;
  const pkt = (id: string, dist: number, fin: number | null, extra: { laps?: number; tu?: number } = {}): InterpolatedPeerState =>
    ({ peerId: id, driverCode: id.toUpperCase(), teamColorHex: "#000", speedKmh: 100, position: new THREE.Vector3(), race: { id: "race-t", dist, fin, best: null, ...extra } }) as unknown as InterpolatedPeerState;

  /** Me at 10 m/s from 5 m behind the line (laps done at 100.5, 200.5, 300.5 s), the host `hostAheadM` ahead, other 150 m behind */
  const run = (race: MultiplayerRace, untilS: number, hostAheadM: number) => {
    race.lapClock.reset(L - 5);
    let s = L - 5;
    for (let t = 0.1; t <= untilS + 1e-9; t += 0.1) {
      const f = race.frame(lightsOut + t * 1000);
      s = (s + 1) % L;
      const meDist = t * 10 - 5;
      race.ingestPeers([pkt("host", meDist + hostAheadM, null), pkt("other", meDist - 150, null)], f.raceTimeS);
      const laps = race.lapsToRun(f.raceTimeS);
      race.lapClock.update(s, f.raceTimeS, laps, race.flagOut);
    }
  };

  const race = new MultiplayerRace(start, L, "me", { name: "Me", code: "MEE", color: "#00ff00" }, roster);
  run(race, 290, 40);
  const before = race.status(race.frame(lightsOut + 290_000), 50);
  check("before the time: no lap count, the time left", before.totalLaps === undefined && Math.abs((before.timeLeftS ?? 0) - 10) < 0.2 && before.timeLimitS === 300, JSON.stringify({ t: before.totalLaps, left: before.timeLeftS }));
  check("before the time: the lap clock runs to the cap", race.lapsToRun(290) === TIMED_RACE_MAX_LAPS);
  check("before the time: no time-up count in the progress", race.progress().tu === undefined);

  // On to 305 s: I had done 2 laps at the time; the screen's look at the host (3.04 laps drawn) says 3, so 4 to run
  const race2 = new MultiplayerRace(start, L, "me", { name: "Me", code: "MEE", color: "#00ff00" }, roster);
  run(race2, 305, 40);
  check("after the time: my progress says the laps I had done then", race2.progress().tu === 2, String(race2.progress().tu));
  check("the screen's own look stands in until the cars' counts come", race2.lapsToRun(305) === 4, String(race2.lapsToRun(305)));
  const after = race2.status(race2.frame(lightsOut + 305_000), 50);
  check("after the time: the lap count, no time left", after.totalLaps === 4 && after.timeLeftS === 0, JSON.stringify({ t: after.totalLaps, left: after.timeLeftS }));
  check("I am not finished: my lap 3 ended at 300.5 s, lap 4 is under way", race2.lapClock.finishTimeS === null && race2.lapClock.lapsDone === 3);

  // The cars' own counts come in (host 3, other 2): the count stays 4. The host takes the flag at 396.5 s; I am on my
  // lap 4 then, and finish it at 400.5 s
  const race3 = new MultiplayerRace(start, L, "me", { name: "Me", code: "MEE", color: "#00ff00" }, roster);
  let hostFin: number | null = null;
  // The final-lap notice, fed the HUD's status each frame as FinalLapNotice does, and the player's own last lap
  const cue3 = new FinalLapCue();
  let noticeAt3: number | null = null;
  let playerFinalAt3: number | null = null;
  race3.lapClock.reset(L - 5);
  {
    let s = L - 5;
    for (let t = 0.1; t <= 420 + 1e-9; t += 0.1) {
      const f = race3.frame(lightsOut + t * 1000);
      s = (s + 1) % L;
      const meDist = t * 10 - 5;
      const hostDist = meDist + 40;
      if (hostFin === null && hostDist >= 4 * L) hostFin = f.raceTimeS;
      race3.ingestPeers(
        [
          hostFin !== null ? pkt("host", hostDist, hostFin, { laps: 4, tu: 3 }) : pkt("host", hostDist, null, f.raceTimeS >= 300 ? { tu: 3 } : {}),
          pkt("other", meDist - 150, null, f.raceTimeS >= 300 ? { tu: 2 } : {}),
        ],
        f.raceTimeS,
      );
      race3.lapClock.update(s, f.raceTimeS, race3.lapsToRun(f.raceTimeS), race3.flagOut);
      const st = race3.status(f, 50);
      if (noticeAt3 === null && cue3.update(st, f.raceTimeS * 1000)) noticeAt3 = f.raceTimeS;
      if (playerFinalAt3 === null && race3.lapClock.finishTimeS === null && finalLapState(st).player) playerFinalAt3 = f.raceTimeS;
    }
  }
  check("the final-lap notice comes up as the time runs out (the leader is on the last lap then)", noticeAt3 !== null && noticeAt3 >= 300 && noticeAt3 < 300.2, String(noticeAt3));
  // I was on lap 3 at the time (2 done), the host on its 4th: the race is 4 laps, and my last one starts as I cross the line
  check("my lap counter says my last lap as I cross into it after the time (lap 4 of 4 from 300.5 s)", playerFinalAt3 !== null && Math.abs(playerFinalAt3 - 300.5) < 0.15, String(playerFinalAt3));
  check("the leader finishes the lap it was on at the time", hostFin !== null && hostFin > 300 && hostFin < 400, String(hostFin));
  check("then I finish the lap I was on when the leader took the flag", race3.lapClock.finishLaps === 4 && Math.abs((race3.lapClock.finishTimeS ?? 0) - 400.5) < 0.2, JSON.stringify({ laps: race3.lapClock.finishLaps, at: race3.lapClock.finishTimeS }));

  // A late count: the screen drew the host just over the line at the time (3.01 laps), but by its own clock it crossed
  // after it (2 done). I run 10 m further back (laps done at 101.5, 201.5, 301.5 s): 2 done at the time, so with the
  // screen's 3 for the host my clock runs to 4 and goes on past 301.5 s. The host's count comes at 320 s: the race
  // was 3 laps, and I finished at 301.5 s
  const race4 = new MultiplayerRace(start, L, "me", { name: "Me", code: "MEE", color: "#00ff00" }, roster);
  race4.lapClock.reset(L - 5);
  {
    let s = L - 5;
    for (let t = 0.1; t <= 330 + 1e-9; t += 0.1) {
      const f = race4.frame(lightsOut + t * 1000);
      s = (s + 1) % L;
      const meDist = t * 10 - 5;
      const report = f.raceTimeS >= 320 ? { tu: 2 } : {};
      race4.ingestPeers([pkt("host", meDist + 15, null, report), pkt("other", meDist - 150, null, f.raceTimeS >= 300 ? { tu: 2 } : {})], f.raceTimeS);
      race4.lapClock.update((s - 10 + L) % L, f.raceTimeS, race4.lapsToRun(f.raceTimeS), race4.flagOut);
    }
  }
  check(
    "a lower count that comes in late finishes me at the crossing it says (retroactive)",
    race4.lapClock.finishLaps === 3 && Math.abs((race4.lapClock.finishTimeS ?? 0) - 301.5) < 0.3,
    JSON.stringify({ laps: race4.lapClock.finishLaps, at: race4.lapClock.finishTimeS, done: race4.lapClock.lapsDone }),
  );
}

section("an AI race of 5 minutes, run to its end");
{
  const track = getActiveTrackData(1200);
  const player = new F1Physics2026(track);
  const field = new AiOpponentField(track, player, AI_DRIVERS.slice(0, 3), undefined, { seed: 5, learning: false, spectate: true, skill: 80 });
  field.raceMinutes = 5;
  field.startRace(true);
  const LIMIT_S = 300;
  const DT = 1 / 120;
  const codes = field.report().cars.map((c) => c.code);
  const crossings = new Map<string, number[]>(codes.map((c) => [c, []]));
  const finishAt = new Map<string, number>();
  let raceS = 0;
  let racing = false;
  let finishedEarly = false;
  let totalAtUp: number | undefined;
  let leftBefore: number | undefined;
  let estimate = 0;
  const cue = new FinalLapCue();
  let noticeAt: number | null = null;
  for (let i = 0; i < 120 * 900 && field.phase !== "finished"; i++) {
    field.update(DT);
    if (noticeAt === null && cue.update(field.status(), (racing ? raceS + DT : 0) * 1000) && racing) noticeAt = raceS + DT;
    if (field.phase === "racing" && !racing) {
      racing = true;
      estimate = field.raceLaps;
    }
    if (!racing) continue;
    raceS += DT;
    for (const c of field.report().cars) {
      const laps = c.stats.lapTimesMs.length;
      const list = crossings.get(c.code)!;
      // (the laps up to the flag: a car runs on after it)
      if (laps > list.length && (c.finishTimeS === null || !finishAt.has(c.code))) list.push(raceS);
      if (c.finishTimeS !== null && !finishAt.has(c.code)) {
        finishAt.set(c.code, c.finishTimeS);
        if (c.finishTimeS < LIMIT_S) finishedEarly = true;
      }
    }
    if (leftBefore === undefined && raceS >= 200) leftBefore = field.status().timeLeftS;
    if (totalAtUp === undefined && raceS >= LIMIT_S + 1) totalAtUp = field.status().totalLaps;
  }
  const doneAt = (code: string) => crossings.get(code)!.filter((x) => x <= LIMIT_S).length;
  const running = codes.filter((c) => !field.carInfo(c)?.retired);
  const expected = finalLapsAt(running.map(doneAt));
  const order = [...finishAt.entries()].sort((a, b) => a[1] - b[1]);
  const [winner, winS] = order[0] ?? ["", 0];
  const winCross = crossings.get(winner) ?? [];
  console.log(`      laps at the time ${running.map((c) => `${c} ${doneAt(c)}`).join(", ")}; estimate ${estimate}; finishes ${order.map(([c, s]) => `${c} ${s.toFixed(1)}`).join(", ")}`);
  check("the race ends", field.phase === "finished");
  check("the start's lap count is an estimate near the laps run", estimate >= expected - 1 && estimate <= expected + 1, `${estimate} vs ${expected}`);
  check("the time left counts down", leftBefore !== undefined && Math.abs(leftBefore - 100) < 1, String(leftBefore));
  check("nobody takes the flag before the time is up", !finishedEarly && winS > LIMIT_S);
  check("the lap count is fixed when the time is up", totalAtUp === expected, `${totalAtUp} vs ${expected}`);
  check("the final-lap notice comes up as the time runs out, not before", noticeAt !== null && noticeAt >= LIMIT_S && noticeAt < LIMIT_S + 0.1, String(noticeAt));
  check("the leader finishes the lap it was on: its first crossing after the time", winCross.length === expected && winCross[expected - 2] <= LIMIT_S && Math.abs(winCross[expected - 1] - winS) < 0.1, JSON.stringify(winCross.map((x) => Math.round(x))));
  const others = order.slice(1);
  check(
    "every other car finishes the lap it was on: its first crossing after the leader's flag",
    others.length === running.length - 1 &&
      others.every(([c, s]) => {
        const xs = crossings.get(c)!;
        const k = xs.findIndex((x) => x >= winS - 0.05);
        return k >= 0 && Math.abs(xs[k] - s) < 0.1 && xs.length === k + 1;
      }),
    others.map(([c, s]) => `${c} ${s.toFixed(1)} after ${crossings.get(c)!.filter((x) => x < winS).length} laps`).join(", "),
  );
}

section("the official result book");
{
  const fin = (timeS: number, laps: number, bestLapMs: number | null): FinishMessage => ({ type: "finish", id: "r", timeS, laps, bestLapMs, penaltyS: 0 }) as FinishMessage;
  const chk = { minLapS: 20, raceTimeS: 2800, sentState: true };
  const timed = newResultBook({ id: "r", grid: ["a", "b", "c"], laps: 31, raceMinutes: 45 });
  check("a timed book: up to 99 laps, the time from the start", timed.laps === TIMED_RACE_MAX_LAPS && timed.timeS === 2700);
  check("a finish more than 10 s before the time is refused", finishProblem(timed, "a", fin(2689, 30, 88_000), chk) === "before the time was up");
  check("a finish on any lap count after the time goes in (the first sets the race's)", finishProblem(timed, "a", fin(2760, 31, 88_000), chk) === null);
  addFinish(timed, "a", fin(2760, 31, 88_000), 1_000_000);
  check("the close: 1.5 of the winner's best laps", timed.closeMs === 132_000 && resultCloseMs(timed) === 1_132_000, String(timed.closeMs));
  addFinish(timed, "b", fin(2840, 30, 90_000), 1_080_000);
  check("open while a car is still on its last lap", !resultDue(timed, 1_100_000));
  check("closed after the close", resultDue(timed, 1_132_000));
  const fast = newResultBook({ id: "r", grid: ["a", "b"], laps: 50, raceMinutes: 30 });
  addFinish(fast, "a", fin(1830, 50, 36_000), 0);
  check("never shorter than 90 s", fast.closeMs === 90_000);
  const laps = newResultBook({ id: "r", grid: ["a", "b"], laps: 7 });
  check("a race over laps: no time, laps as set, the 90 s close", laps.timeS === undefined && laps.laps === 7);
  addFinish(laps, "a", fin(700, 7, 99_000), 0);
  check("(and its close is RESULT_CLOSE_MS)", laps.closeMs === undefined && resultCloseMs(laps) === RESULT_CLOSE_MS);
  check("a race over laps still refuses a short first finish", finishProblem(newResultBook({ id: "r", grid: ["a"], laps: 7 }), "a", fin(700, 6, 99_000), chk) === "short of the race distance");
}

section("the wire");
{
  const race = (over: Record<string, unknown>) => sanitizeRace({ id: "r", dist: 100, fin: null, best: null, ...over });
  check("a car's count at the time goes through", race({ tu: 7 })?.tu === 7 && race({ tu: 0 })?.tu === 0);
  check("a bad count is dropped", race({ tu: 100 })?.tu === undefined && race({ tu: -1 })?.tu === undefined && race({ tu: 2.5 })?.tu === undefined && race({ tu: "3" })?.tu === undefined);
  const base = { id: "s", lightsStartHostMs: 1000, holdMs: 500, laps: 31, collisions: "on", carClass: "any", trackId: "spielberg", grid: ["a", "b"] };
  check("a start keeps its time", sanitizeStart({ ...base, raceMinutes: 45 })?.raceMinutes === 45);
  check("a start drops a time out of range", sanitizeStart({ ...base, raceMinutes: 4 })?.raceMinutes === undefined && sanitizeStart({ ...base, raceMinutes: 91 })?.raceMinutes === undefined);
  check("a start without a time is a race over laps", sanitizeStart(base)?.raceMinutes === undefined && sanitizeStart(base)?.laps === 31);
  const settings = { trackId: "spielberg", carClass: "any", laps: 5, raceMinutes: 30 };
  check("a private room's settings keep the time", sanitizeLobbySettings(settings, "private").raceMinutes === 30);
  check("an open room's settings drop it (the server sets the length)", sanitizeLobbySettings(settings, "public").raceMinutes === undefined);
  const hello = (over: Record<string, unknown>) => sanitizeControl({ type: "hello", name: "A", code: "AAA", color: "#123456", ...over });
  const h1 = hello({ timed: true });
  const h0 = hello({ timed: "yes" });
  check("a hello says whether its build knows timed races", h1?.type === "hello" && h1.timed === true && h0?.type === "hello" && h0.timed === undefined);
}

section("a private room: the time, and builds from before timed races");
{
  const VERSIONS = { proto: PROTOCOL_VERSION, sim: carPhysicsVersion("lc26") };
  interface FakeChannel {
    label: string;
    readyState: "open";
    sent: (string | ArrayBuffer)[];
    send(s: string | ArrayBuffer): void;
    close(): void;
    onopen: (() => void) | null;
    onclose: (() => void) | null;
    onmessage: ((ev: { data: unknown }) => void) | null;
  }
  const channel = (label: string): FakeChannel => ({
    label,
    readyState: "open",
    sent: [],
    send(s) {
      this.sent.push(s);
    },
    close() {},
    onopen: null,
    onclose: null,
    onmessage: null,
  });
  interface Entry {
    remoteId: string;
    pc: { close(): void; onconnectionstatechange: null };
    dc: FakeChannel;
    ctl: FakeChannel;
  }
  interface Internals {
    rtcPeers: Map<string, Entry>;
    members: Map<string, { name: string }>;
    bindControlChannel(entry: Entry, ctl: FakeChannel): void;
    bindDataChannel(remoteId: string, dc: FakeChannel): void;
  }
  const internals = (m: MultiplayerSyncManager) => m as unknown as Internals;
  const attach = (m: MultiplayerSyncManager, remoteId: string): Entry => {
    const entry: Entry = { remoteId, pc: { close() {}, onconnectionstatechange: null }, dc: channel("f1-telemetry"), ctl: channel("f1-control") };
    internals(m).rtcPeers.set(remoteId, entry);
    internals(m).bindDataChannel(remoteId, entry.dc);
    internals(m).bindControlChannel(entry, entry.ctl);
    return entry;
  };
  const sendCtl = (entry: Entry, from: string, ctl: unknown) => entry.ctl.onmessage?.({ data: JSON.stringify({ ctl, from }) });
  const refused = (entry: Entry) =>
    entry.ctl.sent.some((d) => typeof d === "string" && (() => {
      const c = sanitizeControl(JSON.parse(d).ctl);
      return c?.type === "refuse" && c.reason === "version";
    })());
  const helloFrom = (name: string, timed: boolean) => ({ type: "hello", name, code: name.slice(0, 3).toUpperCase(), color: "#123456", vehicle: "lc26", trackId: "rwanda_official_short", ...VERSIONS, ai: true, ...(timed ? { timed: true } : {}) });

  const host = new MultiplayerSyncManager();
  host.hostLocal();
  host.setIdentity({ name: "Host", code: "HST", color: "#ffffff" }, "lc26", "rwanda_official_short");
  host.setLobbySettings({ raceMinutes: 30 });
  check("the host's room takes a time", host.lobby?.settings.raceMinutes === 30, String(host.lobby?.settings.raceMinutes));
  const old = attach(host, "room_guest_old");
  sendCtl(old, "peer_old", helloFrom("Old", false));
  check("a build from before timed races is refused while the room runs a time", refused(old) && !internals(host).members.has("peer_old"));
  const fresh = attach(host, "room_guest_new");
  sendCtl(fresh, "peer_new", helloFrom("New", true));
  check("a build that knows them joins", internals(host).members.has("peer_new"));

  host.setLobbySettings({ raceMinutes: undefined });
  check("back to laps: no time", host.lobby?.settings.raceMinutes === undefined);
  const old2 = attach(host, "room_guest_old2");
  sendCtl(old2, "peer_old2", helloFrom("Old", false));
  check("an older build joins a room over laps", internals(host).members.has("peer_old2"));
  host.setLobbySettings({ raceMinutes: 20 });
  check("switching to a time refuses the older build already in, keeps the new one", refused(old2) && !internals(host).members.has("peer_old2") && internals(host).members.has("peer_new"));

  const start = host.startRace();
  check("the start carries the time", start?.raceMinutes === 20, String(start?.raceMinutes));
  check("and a lap estimate for a build that knows laps only", start?.laps === timedRaceLapEstimate(20, 100), String(start?.laps));
  check("the start goes over the wire with its time", sanitizeStart(JSON.parse(JSON.stringify(start)))?.raceMinutes === 20);

  const lapsHost = new MultiplayerSyncManager();
  lapsHost.hostLocal();
  lapsHost.setIdentity({ name: "Host", code: "HST", color: "#ffffff" }, "lc26", "rwanda_official_short");
  lapsHost.setLobbySettings({ laps: 6 });
  const lapsStart = lapsHost.startRace();
  check("a room over laps starts with no time", lapsStart?.raceMinutes === undefined && lapsStart?.laps === 6, JSON.stringify({ m: lapsStart?.raceMinutes, l: lapsStart?.laps }));
}

if (failures.length) {
  console.log(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nAll timed race checks passed.");
