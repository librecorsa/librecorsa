/**
 * Checks a private room's league race control: what goes over the wire (spectators, race directors, flags, the new
 * calls), drive-throughs and stop-gos served or not (penalty-serving.ts), the race director's flags and each car's
 * own judging under them (race-flags.ts), penalties taken back, an early chequered flag in the result book, a
 * spectator's view of the race (no car of its own in the field), and a car back in the race after its page was
 * reloaded (the host's record of it, where it goes back on, what it still owes), and the room's mandatory pit stops.
 * Run: npx tsx scripts/verify/verify-league-control.ts
 */
import * as THREE from "three";
import { DIRECTOR_CALL_BASE, MultiplayerRace } from "../../src/lib/sim/race-session";
import type { InterpolatedPeerState, RaceStartInfo } from "../../src/lib/sim/multiplayer-sync";
import { sanitizeControl, sanitizeLobby, type ControlMessage, type StewardCall } from "../../src/lib/net/wire";
import { PenaltyServing, UNSERVED_DT_S, type ServingCar } from "../../src/lib/net/steward/penalty-serving";
import { FlagJudge, flagNow, FlagPassJudge, FLAG_GRACE_S, FLAG_PENALTY_S, GIVE_BACK_S, GREEN_DELAY_S, nextFlag, PASS_GRACE_S, type PassCar } from "../../src/lib/net/steward/race-flags";
import { chequerBook, finishProblem, newResultBook } from "../../src/lib/net/official-result";
import { StewardClient } from "../../src/lib/net/steward/steward-client";
import { MandatoryStops, MIN_STOP_S, MISSED_STOP_S, stopsRequiredFor } from "../../src/lib/net/steward/mandatory-stops";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}`);
}

console.log("Wire");
{
  const lobby = sanitizeLobby({
    hostId: "host",
    roomKind: "private",
    settings: {},
    players: [
      { peerId: "host", name: "Host", code: "HST", color: "#f00", ready: true, isHost: true, spectator: true, director: true },
      { peerId: "fan", name: "Fan", code: "FAN", color: "#0f0", ready: false, isHost: false, spectator: true },
      { peerId: "rd", name: "Steward", code: "STW", color: "#00f", ready: true, isHost: false, director: true },
    ],
    race: null,
    raceFlag: { id: "r1", kind: "fcy", n: 2, atS: 120, limitKmh: 9999, laps: 4 },
  });
  check("a lobby keeps its spectators and race directors", lobby?.players[1].spectator === true && lobby.players[2].director === true && lobby.players[1].director === undefined);
  check("and its flag, a yellow's limit held in range, laps only on a chequered flag", lobby?.raceFlag?.kind === "fcy" && lobby.raceFlag.limitKmh === 200 && lobby.raceFlag.laps === undefined);
  const pub = sanitizeLobby({ hostId: "srv", roomKind: "public", settings: {}, players: [], race: null, raceFlag: { id: "r1", kind: "red", n: 1, atS: 1 } });
  check("a public race carries no director's flag", pub !== null && pub.raceFlag === undefined);
  const hello = sanitizeControl({ type: "hello", name: "Fan", code: "FAN", color: "#0f0", proto: 6, sim: 1, watch: true });
  check("a hello says it watches", hello?.type === "hello" && hello.watch === true);
  const dt = sanitizeControl({ type: "director", id: "r1", peer: "me", action: { kind: "stop_go", seconds: 999 } });
  check("a director's stop-go is held to a minute", dt?.type === "director" && dt.action.kind === "stop_go" && dt.action.seconds === 60);
  const msg = sanitizeControl({ type: "director", id: "r1", peer: "me", action: { kind: "message", text: "  Box\u0000 now\n\n please   " + "x".repeat(200) } });
  check("a message is cleaned and cut", msg?.type === "director" && msg.action.kind === "message" && msg.action.text.startsWith("Box now please") && msg.action.text.length === 80, JSON.stringify(msg));
  check("an empty message is none", sanitizeControl({ type: "director", id: "r1", peer: "me", action: { kind: "message", text: " ​ " } }) === null);
  check("a bad peer id is refused", sanitizeControl({ type: "director", id: "r1", peer: "a b", action: { kind: "dq" } }) === null);
  const flag = sanitizeControl({ type: "race_flag", id: "r1", flag: { kind: "fcy" } });
  check("a yellow asked without a limit takes 80 km/h", flag?.type === "race_flag" && flag.flag.kind === "fcy" && flag.flag.limitKmh === 80);
  const served = sanitizeControl({ type: "steward", id: "r1", call: { n: 100_003, kind: "served", reason: "race_director", peer: "me", atS: 50, clears: 100_001 } });
  check("a served call names the call it settles", served?.type === "steward" && served.call.clears === 100_001);
  const fp = sanitizeControl({ type: "flag_penalty", id: "r1", n: 3, why: "pass" });
  check("a car's own flag penalty goes on the wire", fp?.type === "flag_penalty" && fp.n === 3 && fp.why === "pass");
  check("one for no flag kind is refused", sanitizeControl({ type: "flag_penalty", id: "r1", n: 3, why: "dq" }) === null && sanitizeControl({ type: "flag_penalty", id: "r1", n: 1.5, why: "fcy" }) === null);
  check("a message call with nothing to say is dropped", sanitizeControl({ type: "steward", id: "r1", call: { n: 100_004, kind: "message", reason: "race_director", peer: "me", atS: 1 } }) === null);
}

console.log("Drive-throughs and stop-gos");
{
  const s = new PenaltyServing();
  const car = (o: Partial<ServingCar> = {}): ServingCar => ({ id: "a", laps: 2, speedMs: 40, inPit: false, finished: false, out: false, ...o });
  s.tick([car()], 0.1);
  s.issue("a", 1, "drive_through", 0, 2);
  check("nothing served on the road", s.tick([car()], 0.1).length === 0);
  s.tick([car({ inPit: true, speedMs: 22 })], 0.1);
  const out = s.tick([car({ speedMs: 30 })], 0.1);
  check("a drive-through is served in and out of the pit lane", out.length === 1 && out[0].kind === "served" && out[0].n === 1 && s.of("a").length === 0);

  s.tick([car({ inPit: true, speedMs: 20 })], 0.1);
  s.issue("a", 2, "drive_through", 0, 2);
  s.tick([car({ speedMs: 30 })], 0.1);
  check("a car in the pit lane at the call has to come in again", s.of("a").length === 1);
  s.tick([car({ inPit: true })], 0.1);
  check("then it serves it", s.tick([car()], 0.1)[0]?.kind === "served");

  s.issue("a", 3, "stop_go", 10, 2);
  s.tick([car({ inPit: true, speedMs: 0 })], 6);
  s.tick([car({ inPit: true, speedMs: 20 })], 0.1);
  check("a stop-go cut short isn't served", s.tick([car()], 0.1).length === 0 && s.of("a").length === 1);
  s.tick([car({ inPit: true, speedMs: 0 })], 5);
  s.tick([car({ inPit: true, speedMs: 0 })], 5.1);
  s.tick([car({ inPit: true, speedMs: 20 })], 0.1);
  check("ten seconds stood still serve a 10 s stop-go", s.tick([car()], 0.1)[0]?.kind === "served");

  s.issue("a", 4, "drive_through", 0, 2);
  check("not missed before its laps are up", s.tick([car({ laps: 4 })], 0.1).length === 0);
  const missed = s.tick([car({ laps: 5 })], 0.1);
  check("missed after three laps", missed[0]?.kind === "missed" && missed[0].n === 4);

  s.issue("a", 5, "stop_go", 20, 5);
  const conv = s.tick([car({ laps: 6, finished: true })], 0.1);
  check("one left at the flag turns into time", conv[0]?.kind === "converted" && conv[0].kind === "converted" && conv[0].seconds === UNSERVED_DT_S + 20);
  s.issue("a", 6, "drive_through", 0, 5);
  check("taken back", s.clear("a", 6).join() === "6" && s.of("a").length === 0);
}

console.log("Flags");
{
  const fcy = nextFlag(null, { kind: "fcy", limitKmh: 80 }, "r1", 100, 3);
  check("a full-course yellow from green", fcy?.kind === "fcy" && fcy.n === 1 && fcy.limitKmh === 80);
  check("green from green changes nothing", nextFlag(null, { kind: "green" }, "r1", 100, 3) === null);
  const ending = nextFlag(fcy, { kind: "green" }, "r1", 150, 3);
  check("green comes later, the yellow's rules until then", ending?.greenAtS === 150 + GREEN_DELAY_S && flagNow(ending, 155).ending && flagNow(ending, 161).kind === "green");
  const cheq = nextFlag(ending, { kind: "chequered" }, "r1", 200, 7);
  check("the chequered flag ends the race after the leader's lap", cheq?.kind === "chequered" && cheq.laps === 8);
  check("nothing after it", nextFlag(cheq, { kind: "red" }, "r1", 210, 7) === null);

  const judge = new FlagJudge();
  judge.set(fcy);
  let pen = 0;
  for (let t = 100; t < 100 + FLAG_GRACE_S - 0.5; t += 0.1) pen += judge.tick({ dtS: 0.1, raceTimeS: t, speedMs: 60, ownKmh: 250, inPit: false, judged: true });
  check("no penalty in the grace", pen === 0);
  for (let t = 100 + FLAG_GRACE_S; t < 100 + FLAG_GRACE_S + 3; t += 0.1) pen += judge.tick({ dtS: 0.1, raceTimeS: t, speedMs: 60, ownKmh: 250, inPit: false, judged: true });
  check("too fast for long enough: one penalty", pen === FLAG_PENALTY_S);
  check("the HUD sees the car speeding", judge.view().speeding && judge.view().targetKmh === 80);
  let inPit = 0;
  for (let t = 120; t < 140; t += 0.1) inPit += judge.tick({ dtS: 0.1, raceTimeS: t, speedMs: 60, ownKmh: 250, inPit: true, judged: true });
  check("the pit lane has its own limiter", inPit === 0);

  const vsc = new FlagJudge();
  vsc.set({ id: "r1", kind: "vsc", n: 1, atS: 0 });
  let slow = 0;
  for (let t = 0; t < 30; t += 0.1) slow += vsc.tick({ dtS: 0.1, raceTimeS: t, speedMs: 30, ownKmh: 250, inPit: false, judged: true });
  check("at the safety car's pace the delta holds", slow === 0 && (vsc.view().deltaS ?? 0) > 0);
  let fast = 0;
  for (let t = 30; t < 45; t += 0.1) fast += vsc.tick({ dtS: 0.1, raceTimeS: t, speedMs: 70, ownKmh: 250, inPit: false, judged: true });
  check("racing on under it is a penalty", fast >= FLAG_PENALTY_S && (vsc.view().deltaS ?? 0) < 0);
}

console.log("Places taken under the flag");
{
  const fcy = { id: "r1", kind: "fcy" as const, n: 1, atS: 100, limitKmh: 80 };
  const pace = 80 / 3.6;
  const car = (id: string, distM: number, o: Partial<PassCar> = {}): PassCar => ({ id, code: id.toUpperCase(), distM, speedMs: 20, inPit: false, out: false, ...o });
  const run = (j: FlagPassJudge, t: number, own: number, cars: PassCar[], flag: typeof fcy | null = fcy) =>
    j.tick({ raceTimeS: t, now: flagNow(flag, t), paceMs: pace, ownDistM: own, ownInPit: false, judged: true, cars });
  let j = new FlagPassJudge();
  run(j, 110, 1000, [car("a", 1010)]);
  run(j, 111, 1020, [car("a", 1012)]);
  check("a car passed under the yellow is owed back", j.first()?.id === "a");
  run(j, 112, 1030, [car("a", 1040)]);
  check("given back: nothing owed", j.first() === null);
  j = new FlagPassJudge();
  run(j, 110, 1000, [car("a", 1010)]);
  run(j, 111, 1020, [car("a", 1012)]);
  let due = run(j, 111 + GIVE_BACK_S - 1, 1200, [car("a", 1100)]);
  check("not given back: nothing yet before its time", due.length === 0);
  due = run(j, 111 + GIVE_BACK_S + 0.1, 1220, [car("a", 1120)]);
  check("then a penalty, once", due.length === 1 && due[0].code === "A" && j.first() === null);
  j = new FlagPassJudge();
  run(j, 110, 1000, [car("a", 1010, { speedMs: 3 }), car("b", 1010, { inPit: true })]);
  run(j, 111, 1020, [car("a", 1012, { speedMs: 3 }), car("b", 1012, { inPit: true })]);
  check("passing a crawling car or one in the pit lane is fine", j.first() === null);
  j = new FlagPassJudge();
  run(j, 100 + PASS_GRACE_S - 1, 1000, [car("a", 1010)]);
  run(j, 100 + PASS_GRACE_S - 0.5, 1020, [car("a", 1012)]);
  check("nor in the flag's first seconds", j.first() === null);
  j = new FlagPassJudge();
  run(j, 110, 1000, [car("a", 1003)]);
  run(j, 111, 1004, [car("a", 1002)]);
  check("side by side is no pass", j.first() === null);
  j = new FlagPassJudge();
  run(j, 110, 1000, [car("a", 1010)], null);
  run(j, 111, 1020, [car("a", 1012)], null);
  check("on green, racing", j.first() === null);
}

console.log("Early chequered flag in the result book");
{
  const book = newResultBook({ id: "r1", grid: ["a", "b"], laps: 10 });
  const finish = (laps: number) => ({ type: "finish" as const, id: "r1", timeS: laps * 90, penaltyS: 0, laps, bestLapMs: null });
  check("short of the distance without a flag", finishProblem(book, "a", finish(6), { minLapS: 20, raceTimeS: 1000, sentState: true }) !== null);
  chequerBook(book, 6);
  check("the flag's laps are the race's", finishProblem(book, "a", finish(6), { minLapS: 20, raceTimeS: 1000, sentState: true }) === null && book.laps === 6);
  const timed = newResultBook({ id: "r2", grid: ["a"], laps: 3, raceMinutes: 20 });
  chequerBook(timed, 5);
  check("a timed race ends at the flag before its time", finishProblem(timed, "a", { ...finish(5), id: "r2" }, { minLapS: 20, raceTimeS: 500, sentState: true }) === null);
}

console.log("Race director: pit penalties, rescinds, messages, flags");
{
  const L = 4000;
  const start: RaceStartInfo = {
    id: "race-1",
    lightsStartHostMs: 10_000,
    holdMs: 500,
    laps: 10,
    collisions: "ghost_lap1",
    carClass: "any",
    trackId: "rwanda_official_short",
    grid: ["me", "other"],
  };
  const roster = [
    { peerId: "host", name: "Host", code: "HST", color: "#f00" },
    { peerId: "me", name: "Me", code: "MEE", color: "#0f0" },
    { peerId: "other", name: "Other", code: "OTH", color: "#00f" },
    { peerId: "fan", name: "Fan", code: "FAN", color: "#fff" },
  ];
  const lightsOut = start.lightsStartHostMs + 5000 + start.holdMs;
  const peer = (id: string, dist: number, o: Partial<InterpolatedPeerState> = {}): InterpolatedPeerState =>
    ({ peerId: id, driverCode: id.toUpperCase().slice(0, 3), teamColorHex: "#000", speedKmh: 100, position: new THREE.Vector3(), name: id, race: { id: "race-1", dist, fin: null, best: null }, ...o }) as unknown as InterpolatedPeerState;
  // The host runs the race from outside it: not on the grid
  const host = new MultiplayerRace(start, L, "host", { name: "Host", code: "HST", color: "#f00" }, roster, { spectating: true });
  const guest = new MultiplayerRace(start, L, "me", { name: "Me", code: "MEE", color: "#0f0" }, roster);
  const fan = new MultiplayerRace(start, L, "fan", { name: "Fan", code: "FAN", color: "#fff" }, roster, { spectating: true });
  const results: Extract<ControlMessage, { type: "result" }>[] = [];
  host.collectResults((r) => results.push(r));
  const sent: StewardCall[] = [];
  host.runDirector((call) => {
    const m = sanitizeControl({ type: "steward", id: "race-1", call });
    if (m?.type !== "steward") throw new Error(`dropped ${JSON.stringify(call)}`);
    sent.push(m.call);
    guest.applyStewardCall(m.call);
    fan.applyStewardCall(m.call);
  });
  host.setPresent(["host", "me", "other", "fan"]);
  let ms = lightsOut + 60_000;
  host.frame(ms);
  guest.frame(ms);
  fan.frame(ms);
  host.ingestPeers([peer("me", 2 * L + 100), peer("other", 2 * L + 50)], 60);
  const st = host.status(host.frame(ms), 0);
  check("the host outside the race isn't in its field", st.standings.length === 2 && !st.standings.some((s) => s.isPlayer) && st.spectating === true);
  check("each car's peer id is on the tower", st.standings.map((s) => s.peerId).join() === "me,other");

  const dt = host.directorCall("me", { kind: "drive_through" });
  check("a drive-through, to serve within 3 laps", dt?.kind === "drive_through" && dt.withinLaps === 3 && dt.n === DIRECTOR_CALL_BASE + 1);
  check("the guest is told to serve it", guest.status(guest.frame(ms + 100), 50).toServe?.kind === "drive_through");
  check("everyone watching sees it", fan.status(fan.frame(ms + 100), 0).raceControl?.some((m) => m.kind === "penalty") === true);
  // Into the pit lane and out again
  ms += 5_000;
  host.ingestPeers([peer("me", 2 * L + 300, { inPit: true }), peer("other", 2 * L + 400)], 65);
  host.directorTick(ms);
  ms += 5_000;
  host.ingestPeers([peer("me", 2 * L + 500, { inPit: false }), peer("other", 2 * L + 800)], 70);
  host.directorTick(ms);
  check("served, and everyone told", sent.some((c) => c.kind === "served" && c.clears === dt?.n));
  check("the guest has nothing left to serve", guest.status(guest.frame(ms), 50).toServe === undefined);

  host.directorCall("other", { kind: "time_penalty", seconds: 10 });
  const tp = host.directorCall("other", { kind: "time_penalty", seconds: 5 });
  check("both penalties can be taken back", host.clearable("other").length === 2);
  host.directorCall("other", { kind: "clear", n: tp?.n });
  check("one taken back", host.clearable("other").length === 1 && guest.clearable("other").length === 1);
  check("nothing to take back is refused", host.directorCall("other", { kind: "clear", n: 42 }) === null);

  const all = host.directorCall("host", { kind: "message", text: "Track limits at T4", all: true });
  check("a message to everyone", all?.kind === "message" && all.all === true);
  check("every driver reads it", guest.status(guest.frame(ms + 200), 50).raceControl?.some((m) => m.detail === "Track limits at T4") === true);

  host.directorCall("other", { kind: "stop_go", seconds: 10 });
  ms += 1_000;
  const cheq = host.showFlag({ kind: "chequered" });
  check("the chequered flag after the leader's lap", cheq?.kind === "chequered" && cheq.laps === 3);
  guest.setRaceFlag(cheq);
  check("the guest races to it", guest.lapsToRun(80) === 3);
  // The other car comes home with its stop-go not served: time instead
  ms = lightsOut + 261_000;
  host.frame(ms);
  host.takeFinish("other", { type: "finish", id: "race-1", timeS: 260, penaltyS: 0, laps: 3, bestLapMs: null });
  check("the first car home at the flag is classified", results.length > 0, String(results.length));
  ms += 1_000;
  host.frame(ms);
  host.ingestPeers([peer("me", 3 * L - 50), peer("other", 3 * L + 10, { race: { id: "race-1", dist: 3 * L + 10, fin: 260, best: null, laps: 3 } })], 262);
  host.directorTick(ms);
  const converted = sent.find((c) => c.reason === "unserved" && c.kind === "time_penalty");
  check("an unserved stop-go turns into 30 s", converted?.seconds === 30, JSON.stringify(converted));
  const row = results[results.length - 1]?.rows.find((r) => r.peer === "other");
  check("in the result: 10 s kept, 5 s taken back, 30 s for the stop-go", row?.penaltyS === 40, JSON.stringify(row));
}

console.log("A car's own penalties under the flag: race control's calls");
{
  const L = 4000;
  const start: RaceStartInfo = { id: "race-2", lightsStartHostMs: 10_000, holdMs: 500, laps: 10, collisions: "ghost_lap1", carClass: "any", trackId: "rwanda_official_short", grid: ["host", "me"] };
  const roster = [
    { peerId: "host", name: "Host", code: "HST", color: "#f00" },
    { peerId: "me", name: "Me", code: "MEE", color: "#0f0" },
  ];
  const lightsOut = start.lightsStartHostMs + 5000 + start.holdMs;
  const host = new MultiplayerRace(start, L, "host", { name: "Host", code: "HST", color: "#f00" }, roster);
  const guest = new MultiplayerRace(start, L, "me", { name: "Me", code: "MEE", color: "#0f0" }, roster);
  host.collectResults(() => {});
  const sent: StewardCall[] = [];
  host.runDirector((call) => {
    sent.push(call);
    guest.applyStewardCall(call);
  });
  const reports: { n: number; why: string }[] = [];
  guest.onFlagPenalty = (p) => reports.push(p);
  let ms = lightsOut + 60_000;
  host.frame(ms);
  guest.frame(ms);
  const flag = host.showFlag({ kind: "fcy", limitKmh: 60 });
  guest.setRaceFlag(flag);
  // The guest at racing speed long past the grace: its own judging reports it, and adds nothing to its own time
  for (let k = 0; k < 200; k++) {
    ms += 100;
    guest.frame(ms);
    guest.flagTick(0.1, 60, 250, true);
  }
  check("the car reports its own penalty under the flag", reports.length >= 1 && reports[0].why === "fcy" && reports[0].n === flag?.n, JSON.stringify(reports));
  check("and adds nothing to its own time (the call does)", guest.totalPenaltyS === 0);
  host.frame(ms);
  const call = host.flagCall("me", "fcy", reports[0].n);
  check("the host makes it race control's call", call?.kind === "time_penalty" && call.reason === "fcy" && call.seconds === FLAG_PENALTY_S && sent.includes(call));
  check("which the race director can take back", host.clearable("me").some((c) => c.n === call?.n));
  check("a report for a flag that was never out is refused", host.flagCall("me", "fcy", 99) === null);
  check("a pass kept under the yellow is one; a red-flag report under a yellow is not", host.flagCall("me", "pass", flag?.n ?? 0) !== null && host.flagCall("me", "red", flag?.n ?? 0) === null);
  check("nor for a car not in the race", host.flagCall("fan", "fcy", flag?.n ?? 0) === null);
}

console.log("Back in the race after a reload");
{
  const rj = sanitizeControl({ type: "rejoin", id: "race-3" });
  check("a rejoin goes on the wire", rj?.type === "rejoin" && rj.id === "race-3");
  const rec = { dist: 9000.5, laps: [61000, null], best: 59000, pen: 5, serve: [{ n: 100_001, laps: 2 }] };
  const ok = sanitizeControl({ type: "resume", id: "race-3", car: rec });
  check("and the host's record of the car", ok?.type === "resume" && ok.car?.dist === 9000.5 && ok.car.laps[1] === null && ok.car.serve[0].laps === 2);
  const none = sanitizeControl({ type: "resume", id: "race-3" });
  check("no record: it can't come back", none?.type === "resume" && none.car === undefined);
  check("a bad record is dropped", sanitizeControl({ type: "resume", id: "race-3", car: { ...rec, laps: ["fast"] } }) === null && sanitizeControl({ type: "resume", id: "race-3", car: { ...rec, serve: [{ n: 1.5, laps: 1 }] } }) === null);
  const call = { n: 100_002, kind: "pits", reason: "race_director", peer: "me", atS: 30 };
  const replay = sanitizeControl({ type: "steward", id: "race-3", call, replay: true });
  check("a call sent again says so", replay?.type === "steward" && replay.replay === true && sanitizeControl({ type: "steward", id: "race-3", call, replay: "yes" })?.type === "steward" && !("replay" in (sanitizeControl({ type: "steward", id: "race-3", call, replay: "yes" }) ?? {})));
  const sc = new StewardClient("me");
  sc.apply(call as StewardCall, 30, true);
  check("a back-to-the-pits sent again doesn't send the car anywhere", !sc.takePitsOrder());
  const sc2 = new StewardClient("me");
  sc2.apply(call as StewardCall, 30);
  check("the call itself does", sc2.takePitsOrder());

  const L = 4000;
  const start: RaceStartInfo = { id: "race-3", lightsStartHostMs: 10_000, holdMs: 500, laps: 10, collisions: "ghost_lap1", carClass: "any", trackId: "rwanda_official_short", grid: ["host", "me", "other"] };
  const roster = [
    { peerId: "host", name: "Host", code: "HST", color: "#f00" },
    { peerId: "me", name: "Me", code: "MEE", color: "#0f0" },
    { peerId: "other", name: "Other", code: "OTH", color: "#00f" },
    { peerId: "fan", name: "Fan", code: "FAN", color: "#fff" },
  ];
  const lightsOut = start.lightsStartHostMs + 5000 + start.holdMs;
  const peer = (id: string, dist: number, o: { last?: number; best?: number; pen?: number; inPit?: boolean; fin?: number; laps?: number } = {}): InterpolatedPeerState =>
    ({
      peerId: id,
      driverCode: id.toUpperCase().slice(0, 3),
      teamColorHex: "#000",
      speedKmh: 100,
      position: new THREE.Vector3(),
      name: id,
      inPit: o.inPit,
      race: { id: "race-3", dist, fin: o.fin ?? null, best: o.best ?? null, last: o.last ?? null, pen: o.pen, laps: o.laps },
    }) as unknown as InterpolatedPeerState;
  const host = new MultiplayerRace(start, L, "host", { name: "Host", code: "HST", color: "#f00" }, roster);
  host.collectResults(() => {});
  const sent: StewardCall[] = [];
  host.runDirector((c) => sent.push(c));
  host.setPresent(["host", "me", "other", "fan"]);
  let ms = lightsOut + 10_000;
  host.frame(ms);
  host.ingestPeers([peer("me", 100), peer("other", 90)], 10);
  ms = lightsOut + 62_000;
  host.frame(ms);
  host.ingestPeers([peer("me", L + 10, { last: 61000, best: 61000 }), peer("other", L + 5, { last: 61500, best: 61500 })], 62);
  ms = lightsOut + 121_000;
  host.frame(ms);
  host.ingestPeers([peer("me", 2 * L + 10, { last: 59000, best: 59000, pen: 5 }), peer("other", 2 * L + 5, { last: 59500, best: 59500 })], 121);
  const dt = host.directorCall("me", { kind: "drive_through" });
  ms = lightsOut + 160_000;
  host.frame(ms);
  host.ingestPeers([peer("me", 2 * L + 3000, { last: 59000, best: 59000, pen: 5 }), peer("other", 2 * L + 2900, { last: 59500, best: 59500 })], 160);
  host.directorTick(ms);
  // Its page reloads: gone from the room for a while, its drive-through still owed
  host.setPresent(["host", "other", "fan"]);
  for (let k = 0; k < 10; k++) {
    ms += 1000;
    host.frame(ms);
    host.directorTick(ms);
  }
  check("a car gone from the room still owes its drive-through", host.toServe().get("me")?.length === 1 && !sent.some((c) => c.kind === "dq"));
  host.setPresent(["host", "me", "other", "fan"]);
  const car = host.rejoinRecord("me");
  check("the host's record: where it had got to", car !== null && car.dist === 2 * L + 3000, JSON.stringify(car));
  check("its laps, best lap and own penalties", car?.laps.join() === "61000,59000" && car.best === 59000 && car.pen === 5, JSON.stringify(car));
  check("and the laps left for its drive-through", car?.serve.length === 1 && car.serve[0].n === dt?.n && car.serve[0].laps === 3, JSON.stringify(car?.serve));
  check("no record for a car not on the grid, or the host's own", host.rejoinRecord("fan") === null && host.rejoinRecord("host") === null);

  // The reloaded page: the same driver, the race taken up after its start
  const back = (): MultiplayerRace => {
    const r = new MultiplayerRace(start, L, "me", { name: "Me", code: "MEE", color: "#0f0" }, roster);
    r.frame(ms);
    return r;
  };
  const b1 = back();
  check("the race is under way", b1.underWay(ms) && !b1.underWay(lightsOut - 1));
  b1.beginRejoin();
  check("the car waits for the host's record", b1.rejoinWaiting && b1.takeRejoin() === null);
  for (const c of sent) b1.applyStewardCall(c, true);
  b1.takeRejoinRecord(car!);
  check("then has it", b1.takeRejoin()?.dist === car!.dist);
  // A pit box behind where it had got to on the lap: the same lap, back to the box
  b1.resumeAt(200, 160, car!);
  check("back on the same lap at a box behind it", b1.lapClock.distM === 2 * L + 200 && b1.lapClock.lapsDone === 2 && !b1.rejoinWaiting, String(b1.lapClock.distM));
  check("its laps and best lap kept", b1.lapClock.completed().map((l) => l.ms).join() === "61000,59000" && b1.lapClock.bestLapMs === 59000);
  check("its own penalties go with it", b1.totalPenaltyS === 5 && b1.progress().pen === 5 && b1.progress().dist === 2 * L + 200);
  const owed = b1.status(b1.frame(ms + 100), 0).toServe;
  check("the drive-through still to serve, with the host's laps left", owed?.kind === "drive_through" && owed.lapsLeft === 3, JSON.stringify(owed));
  check("race control says it's back", b1.status(b1.frame(ms + 200), 0).raceControl?.some((m) => m.kind === "info") === true);
  // A pit box further round the lap than it had got: never ahead of where it was, so a lap back
  const b2 = back();
  b2.beginRejoin();
  b2.takeRejoinRecord(car!);
  b2.resumeAt(3500, 160, car!);
  check("a box further round is a lap back: never ahead of where it was", b2.lapClock.distM === L + 3500 && b2.lapClock.lapsDone === 1 && b2.lapClock.completed().length === 1, String(b2.lapClock.distM));
  // Gone before the line on the opening lap: from the pit lane
  const fresh = { dist: 0, laps: [], best: null, pen: 0, serve: [] };
  const b3 = back();
  b3.beginRejoin();
  b3.takeRejoinRecord(fresh);
  b3.resumeAt(200, 160, fresh);
  const b4 = back();
  b4.beginRejoin();
  b4.takeRejoinRecord(fresh);
  b4.resumeAt(3900, 160, fresh);
  check("from the grid: a pit lane start, either side of the line", b3.lapClock.distM === 200 && b3.lapClock.lapsDone === 0 && b4.lapClock.distM === -100, `${b3.lapClock.distM} ${b4.lapClock.distM}`);

  // On the host: driving out of the box it was put in serves nothing; coming round and through the pit lane does
  const step = (dist: number, inPit: boolean) => {
    ms += 2000;
    host.frame(ms);
    host.ingestPeers([peer("me", dist, { inPit, pen: 5 }), peer("other", dist + 500)], (ms - lightsOut) / 1000);
    host.directorTick(ms);
  };
  step(2 * L + 200, true);
  step(2 * L + 400, false);
  check("out of the pit box: not a drive-through", !sent.some((c) => c.kind === "served"));
  step(3 * L + 100, true);
  step(3 * L + 300, false);
  check("in and out of the pit lane: served", sent.some((c) => c.kind === "served" && c.clears === dt?.n));

  // A car that finished can't come back
  host.ingestPeers([peer("other", 10 * L + 5, { fin: 600, laps: 10 })], 600);
  check("a car that took the flag can't come back", host.rejoinRecord("other") === null);
}

console.log("Mandatory pit stops");
{
  check("none without a pit lane, none asked, never more than the laps leave room for", stopsRequiredFor(1, 10, false) === 0 && stopsRequiredFor(undefined, 10, true) === 0 && stopsRequiredFor(2, 3, true) === 1 && stopsRequiredFor(9, 30, true) === 2);
  const wireLobby = (rules: unknown, roomKind = "private") =>
    sanitizeLobby({ hostId: "h", roomKind, settings: { trackId: "x", laps: 10, collisions: "on", carClass: "any", rules }, players: [], race: null })?.settings.rules?.pitStops;
  check("the rule goes over the wire: 1 or 2, nothing else", wireLobby({ preset: "classic", pitStops: 2 }) === 2 && wireLobby({ preset: "classic", pitStops: 7 }) === undefined && wireLobby({ preset: "classic", pitStops: 0 }) === undefined);
  check("an open race has none", wireLobby({ preset: "classic", pitStops: 1 }, "public") === undefined);
  const rec = sanitizeControl({ type: "resume", id: "r", car: { dist: 10, laps: [], best: null, pen: 0, serve: [], stops: 1 } });
  check("a car back after a reload keeps its stops", rec?.type === "resume" && rec.car?.stops === 1);

  const m = new MandatoryStops(1);
  const car = (id: string, o: Partial<ServingCar> = {}): ServingCar => ({ id, laps: 3, speedMs: 30, inPit: false, finished: false, out: false, ...o });
  const run = (id: string, stillS: number, o: Partial<ServingCar> = {}) => {
    const ev = [...m.tick([car(id, { inPit: true, ...o })], 0.1)];
    for (let t = 0; t < stillS; t += 0.1) ev.push(...m.tick([car(id, { inPit: true, speedMs: 0, ...o })], 0.1));
    ev.push(...m.tick([car(id, { inPit: true, speedMs: 10, ...o })], 0.1));
    ev.push(...m.tick([car(id, o)], 0.1));
    return ev;
  };
  check(`a standstill of ${MIN_STOP_S} s in the pit lane is a stop`, run("a", MIN_STOP_S + 0.5).some((e) => e.kind === "stop" && e.made === 1) && m.stopsOf("a") === 1);
  check("a shorter one isn't", run("b", 1).length === 0 && m.stopsOf("b") === 0);
  m.tick([car("c", { inPit: true })], 0.1);
  for (let t = 0; t < 5; t += 0.1) m.tick([car("c", { inPit: true, speedMs: 0 })], 0.1);
  m.servedPenalty("c");
  m.tick([car("c")], 0.1);
  check("a visit that served a penalty isn't a stop", m.stopsOf("c") === 0);
  m.placeInPit("d");
  check("standing in the box a car was put in isn't a stop", run("d", 5).length === 0 && m.stopsOf("d") === 0);
  check("the next visit is", run("d", 3).some((e) => e.kind === "stop") && m.stopsOf("d") === 1);
  const flag = m.tick([car("a", { finished: true }), car("b", { finished: true }), car("e", { out: true })], 0.1);
  check(`at the flag a stop not made is ${MISSED_STOP_S} s; a car out owes nothing`, flag.length === 1 && flag[0].kind === "missed" && flag[0].peer === "b" && flag[0].seconds === MISSED_STOP_S);
  check("judged once", m.tick([car("b", { finished: true })], 0.1).length === 0);

  // On the host: one car stops, one doesn't, one serves a drive-through
  const L = 4000;
  const start: RaceStartInfo = {
    id: "race-4",
    lightsStartHostMs: 10_000,
    holdMs: 500,
    laps: 5,
    collisions: "ghost_lap1",
    carClass: "any",
    trackId: "rwanda_official_short",
    grid: ["me", "other", "dt"],
    rules: { preset: "classic", trackLimits: "auto", pitStops: 1 },
  };
  const roster = [
    { peerId: "host", name: "Host", code: "HST", color: "#f00" },
    { peerId: "me", name: "Me", code: "MEE", color: "#0f0" },
    { peerId: "other", name: "Other", code: "OTH", color: "#00f" },
    { peerId: "dt", name: "Dee", code: "DEE", color: "#0ff" },
  ];
  const lightsOut = start.lightsStartHostMs + 5000 + start.holdMs;
  const peer = (id: string, dist: number, o: { inPit?: boolean; kmh?: number; fin?: number; laps?: number } = {}): InterpolatedPeerState =>
    ({
      peerId: id,
      driverCode: id.toUpperCase().slice(0, 3),
      teamColorHex: "#000",
      speedKmh: o.kmh ?? 100,
      position: new THREE.Vector3(),
      name: id,
      inPit: o.inPit,
      race: { id: "race-4", dist, fin: o.fin ?? null, best: null, laps: o.laps },
    }) as unknown as InterpolatedPeerState;
  check("no pit lane, no stops asked", new MultiplayerRace(start, L, "host", roster[0], roster, { spectating: true }).pitStopsRequired === 0);
  const host = new MultiplayerRace(start, L, "host", roster[0], roster, { spectating: true, pitLane: true });
  check("the room's stop, asked of every car", host.pitStopsRequired === 1);
  const results: Extract<ControlMessage, { type: "result" }>[] = [];
  host.collectResults((r) => results.push(r));
  const sent: StewardCall[] = [];
  const driver = new MultiplayerRace(start, L, "other", roster[2], roster, { pitLane: true });
  let ms = lightsOut + 60_000;
  host.runDirector((c) => {
    sent.push(c);
    // The driver's own clock runs as the host's
    driver.frame(ms);
    driver.applyStewardCall(c);
  });
  host.setPresent(["host", "me", "other", "dt"]);
  host.frame(ms);
  host.ingestPeers([peer("me", L + 100), peer("other", L + 50), peer("dt", L)], 60);
  host.directorTick(ms);
  const dt = host.directorCall("dt", { kind: "drive_through" });
  // "me" stops for 4 s; "dt" stands still 4 s on its drive-through visit; "other" never comes in
  const frameAt = (cars: InterpolatedPeerState[]) => {
    ms += 500;
    host.frame(ms);
    host.ingestPeers(cars, (ms - lightsOut) / 1000);
    host.directorTick(ms);
  };
  frameAt([peer("me", 2 * L, { inPit: true, kmh: 60 }), peer("other", 2 * L), peer("dt", 2 * L, { inPit: true, kmh: 60 })]);
  for (let k = 0; k < 8; k++) frameAt([peer("me", 2 * L + 50, { inPit: true, kmh: 0 }), peer("other", 2 * L + 100 + k * 20), peer("dt", 2 * L + 50, { inPit: true, kmh: 0 })]);
  frameAt([peer("me", 2 * L + 300, { inPit: false }), peer("other", 2 * L + 400), peer("dt", 2 * L + 300, { inPit: false })]);
  check("the drive-through was served on that visit", sent.some((c) => c.kind === "served" && c.clears === dt?.n));
  // The flag for all three
  ms = lightsOut + 300_000;
  host.frame(ms);
  for (const [id, t] of [["me", 290], ["other", 292], ["dt", 294]] as const) host.takeFinish(id, { type: "finish", id: "race-4", timeS: t, penaltyS: 0, laps: 5, bestLapMs: null });
  host.ingestPeers([peer("me", 5 * L + 10, { fin: 290, laps: 5 }), peer("other", 5 * L + 5, { fin: 292, laps: 5 }), peer("dt", 5 * L + 1, { fin: 294, laps: 5 })], 300);
  host.directorTick(ms);
  const missed = sent.filter((c) => c.reason === "mandatory_stop");
  check("the cars that made no stop get 30 s; the stop that served a penalty isn't one", missed.length === 2 && missed.every((c) => c.kind === "time_penalty" && c.seconds === MISSED_STOP_S) && missed.map((c) => c.peer).sort().join() === "dt,other", JSON.stringify(missed));
  check("a race director can take it back", host.clearable("other").some((c) => c.reason === "mandatory_stop"));
  const told = driver.status(driver.frame(ms + 200), 0).raceControl?.find((f) => f.kind === "penalty");
  check("the driver is told why", told !== undefined && /pit stop/i.test(told.detail ?? ""), JSON.stringify(told));
  ms += 100_000;
  host.frame(ms);
  host.directorTick(ms);
  const row = results[results.length - 1]?.rows.find((r) => r.peer === "other");
  check("in the result", row?.penaltyS === MISSED_STOP_S, JSON.stringify(row));
  const last = results.find((r) => r.final)?.rows.find((r) => r.peer === "dt");
  check("the last car home is judged before its finish closes the result", last?.penaltyS === MISSED_STOP_S, JSON.stringify(last));

  // Penalties off: a warning, no time
  const soft = new MultiplayerRace({ ...start, id: "race-5", rules: { ...start.rules!, penalties: false } }, L, "host", roster[0], roster, { spectating: true, pitLane: true });
  soft.collectResults(() => {});
  const softSent: StewardCall[] = [];
  soft.runDirector((c) => softSent.push(c));
  soft.setPresent(["host", "me", "other", "dt"]);
  soft.frame(lightsOut + 300_000);
  soft.takeFinish("other", { type: "finish", id: "race-5", timeS: 292, penaltyS: 0, laps: 5, bestLapMs: null });
  soft.ingestPeers([{ ...peer("other", 5 * L + 5, { fin: 292, laps: 5 }), race: { id: "race-5", dist: 5 * L + 5, fin: 292, best: null, laps: 5 } } as InterpolatedPeerState], 300);
  soft.directorTick(lightsOut + 300_000);
  check("with the room's penalties off, a warning instead", softSent.some((c) => c.kind === "warning" && c.reason === "mandatory_stop") && !softSent.some((c) => c.kind === "time_penalty"), JSON.stringify(softSent));
}

console.log(`\n${passed} checks passed`);
