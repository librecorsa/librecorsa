/**
 * The career (src/lib/career/): its ladders, rivals, seasons and save.
 *   - every series' cars and circuits exist (or the car is one still to come), its circuits have a pit lane and are no
 *     hill climbs, its next series exist up its own ladder, and every series can be reached from its discipline's start;
 *   - the four ladders: a discipline starts at its lowest tier this build can race, a promotion past a step it cannot
 *     race walks on to the next one (never skipping a tier), a discipline with nothing to race is not offered; the
 *     series that were there before keep their distance, field, skill, stops, promotion places, tier and top;
 *   - the rivals are made up: no real driver's code, each code and number once;
 *   - a season credits each rival with the place the race gave them (by the codes the race used), and the standings
 *     follow;
 *   - a career that wins its seasons climbs to the top and completes; one that loses them is over after three attempts;
 *   - mulligans are limited; a save reads back the same, and two devices' careers combine;
 *   - saves of version 1 (fixtures/career-v1/, written by the code before the new ladders) read back byte for byte,
 *     combine across devices, mean the same and race on to the same results, on version 1 scores.
 *
 *   npx tsx scripts/verify/verify-career.ts
 */
import { readFileSync } from "node:fs";
import { anyCarById, type CarId } from "../../src/lib/cars/car-registry";
import {
  AI_LEVELS,
  CAREER_DISCIPLINES,
  CAREER_SERIES,
  RACE_LENGTHS,
  UPCOMING_CIRCUITS,
  aiSkillFor,
  careerDisciplines,
  promotionChoices,
  roundsFor,
  seriesById,
  seriesContent,
  startingSeries,
  type CareerContent,
  type CareerDisciplineId,
} from "../../src/lib/career/ladder";
import { makeRivals } from "../../src/lib/career/rivals";
import {
  careerRoundSetup,
  chooseSeries,
  endSeason,
  newCareer,
  objectiveProgress,
  parseCareerSave,
  racePlan,
  recordRound,
  seasonStandings,
  settleAdaptive,
  startSeason,
  updateRaceSettings,
  updateSeasonSettings,
  spendMulligan,
  retireFromRound,
  withoutRun,
  withRun,
  nextRound,
  EMPTY_SAVE,
  type CareerRun,
  type CareerSave,
  type RoundResult,
  type SeasonState,
} from "../../src/lib/career/career-state";
import { combineCareers } from "../../src/lib/account/save-model";
import { DEFAULT_RACE_SETUP, raceMinutesOf } from "../../src/lib/sim/race-setup";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok " : "FAIL "} ${name}${!ok && detail ? ` — ${detail}` : ""}`);
};

const index = JSON.parse(readFileSync("public/tracks/index.json", "utf8")) as { id: string; type?: string; lengthM: number }[];
const NO_PIT = new Set(["borgloh", "goodwood", "dunsfold", "spielberg_inner", "okayama_drift", "speedvegas_kart"]);
/** The cars the ladders listed before the registry had them (once ladder.ts `UpcomingCarId`), pinned */
const UPCOMING = ["mx5-gt4", "copa-montana", "ligier-jsp4", "cat04", "lc-gt3", "oreca-07", "vanwall-680", "porsche-911-rsr", "ferrari-488-gte", "aston-vantage-gte", "nissan-gtr-gt1", "mx5-cup", "euronascar"];
/** Upcoming cars that are never a series' only car (not ported yet) */
const EXTRA_ONLY = ["lc-gt3"];
/**
 * A build without the upcoming cars (main's, when the new ladders came in): pinned, so these checks keep their meaning
 * as the cars land
 */
const allCars = [...new Set(CAREER_SERIES.flatMap((s) => s.cars))].filter((id) => !UPCOMING.includes(id));
const allContent: CareerContent = { tracks: new Set(index.map((t) => t.id)), cars: new Set(allCars) };
/** This build as it is: the cars its registry has */
const liveContent: CareerContent = { tracks: allContent.tracks, cars: new Set([...new Set(CAREER_SERIES.flatMap((s) => s.cars))].filter((id) => anyCarById(id as CarId))) };
/** A build with every car the ladders list */
const fullContent: CareerContent = { tracks: allContent.tracks, cars: new Set([...allCars, ...UPCOMING]) };
const without = (content: CareerContent, ...cars: string[]): CareerContent => ({ tracks: content.tracks, cars: new Set([...content.cars].filter((c) => !cars.includes(c))) });
const ids = (list: { id: string }[]) => list.map((s) => s.id).join();

// ---- Ladders
for (const s of CAREER_SERIES) {
  const badCars = s.cars.filter((c) => !anyCarById(c as CarId) && !UPCOMING.includes(c));
  const badTracks = s.calendar.filter((t) => (!allContent.tracks.has(t) && !UPCOMING_CIRCUITS.includes(t)) || NO_PIT.has(t) || index.find((x) => x.id === t)?.type === "hillclimb");
  const badNext = s.next.filter((n) => !seriesById(n) || seriesById(n)!.discipline !== s.discipline || seriesById(n)!.tier <= s.tier);
  check(`${s.id}: cars, circuits with a pit lane, next series up the ladder`, !badCars.length && !badTracks.length && !badNext.length, [...badCars, ...badTracks, ...badNext].join(","));
  check(`${s.id}: ends the ladder or leads on`, Boolean(s.final) !== s.next.length > 0);
  check(`${s.id}: a car still to be ported is never its only car`, s.cars.some((c) => !EXTRA_ONLY.includes(c)));
}
for (const d of CAREER_DISCIPLINES) {
  const reach = new Set<string>(CAREER_SERIES.filter((s) => s.discipline === d && s.tier === 0).map((s) => s.id));
  for (let pass = 0; pass < 10; pass++) for (const id of [...reach]) seriesById(id)!.next.forEach((n) => reach.add(n));
  const missing = CAREER_SERIES.filter((s) => s.discipline === d && !reach.has(s.id)).map((s) => s.id);
  check(`${d}: every series reachable from the start`, !missing.length, missing.join(","));
  check(`${d}: one top`, CAREER_SERIES.filter((s) => s.discipline === d && s.final).length === 1);
}
check("season lengths: 3 rounds at least, never more than the calendar", [3, 5, 7, 10].every((n) => (["short", "medium", "long", "full"] as const).every((l) => roundsFor(l, n) >= Math.min(3, n) && roundsFor(l, n) <= n)));

// ---- The road ladder's start: a one-make series per car, per region
{
  const starts = startingSeries("road", allContent);
  const club = starts.filter((s) => s.family === "clubCup");
  const coupe = starts.filter((s) => s.family === "coupeCup");
  check("road starts: Club Cup in the Liana alone, Coupé Cup in the Scirocco alone", starts.length === 6 && club.every((s) => s.cars.join() === "liana") && coupe.every((s) => s.cars.join() === "vw-scirocco-gtx"));
  check("each region has both, and both lead to its Touring Cup or the Stock Cup", (["americas", "europe", "asiaPacific"] as const).every((r) => [club, coupe].every((f) => f.some((s) => s.region === r && s.next.join() === `touringCup_${r},stockCup`))));
  const r = newCareer("road", "coupeCup_americas", allContent, 77)!;
  check("a career can start in the Coupé Cup, in the Scirocco", r.season?.seriesId === "coupeCup_americas" && r.season.settings.car === "vw-scirocco-gtx" && r.choices.length === 6);
}

// ---- Rivals
const REAL = ["VER", "HAM", "LEC", "NOR", "PIA", "RUS", "SAI", "ALO", "GAS", "OCO", "ALB", "STR", "HUL", "TSU", "BOT", "ANT", "HAD", "BOR"];
const rivals = makeRivals(1234);
check("48 rivals", rivals.length === 48, String(rivals.length));
check("no real driver's code", !rivals.some((r) => REAL.includes(r.code) || REAL.includes(r.altCode)));
check("codes and numbers each once", new Set(rivals.map((r) => r.code)).size === rivals.length && new Set(rivals.map((r) => r.number)).size === rivals.length);
check("a rival's second code differs from its first", rivals.every((r) => r.altCode !== r.code && r.altCode.length === 3));
check("the same seed makes the same drivers", JSON.stringify(makeRivals(1234)) === JSON.stringify(rivals));

// ---- Seasons
const lapLen = (id: string) => index.find((t) => t.id === id)?.lengthM ?? 4000;

/** Race the next round: `playerPlace` for the player, the rivals in their grid order around them */
function raceRound(run: CareerRun, playerPlace: number, playerCode = "ZZZ"): CareerRun {
  const plan = racePlan(run, lapLen, playerCode)!;
  const order = [...plan.drivers];
  // A different winner every round: rotate the field
  const k = run.season!.rounds.filter(Boolean).length % order.length;
  const rotated = [...order.slice(k), ...order.slice(0, k)];
  const results: { code: string; isPlayer: boolean; position: number; gridPosition?: number; lapsCompleted?: number; bestLapMs?: number }[] = [];
  let pos = 1;
  for (const d of rotated) {
    if (pos === playerPlace) results.push({ code: playerCode, isPlayer: true, position: pos++, gridPosition: playerPlace, lapsCompleted: plan.laps, bestLapMs: 90000 });
    results.push({ code: d.code, isPlayer: false, position: pos++, lapsCompleted: plan.laps, bestLapMs: 91000 + pos });
  }
  if (!results.some((r) => r.isPlayer)) results.push({ code: playerCode, isPlayer: true, position: pos, gridPosition: pos, lapsCompleted: plan.laps, bestLapMs: 95000 });
  return recordRound(run, plan, { results, laps: plan.laps, lapsLed: playerPlace === 1 ? plan.laps : 0 });
}

{
  let run = newCareer("road", "clubCup_europe", allContent, 42)!;
  check(
    "a new career starts in pre-season on adaptive AI, at the series' Medium (aiLevel medium for an older build)",
    Boolean(run) &&
      run.season?.started === false &&
      run.season.seriesId === "clubCup_europe" &&
      run.season.race.adaptive === true &&
      run.season.adaptiveSkill === aiSkillFor(seriesById("clubCup_europe")!, "medium") &&
      run.season.race.aiLevel === "medium"
  );
  run = updateSeasonSettings(run, { length: "short" }, allContent);
  run = updateRaceSettings(run, { gridSize: 6 });
  run = startSeason(run);
  const s = run.season!;
  check("a started season has its rounds, three objectives and a grid of rivals", s.started && s.rounds.length === roundsFor("short", seriesById(s.seriesId)!.calendar.length) && s.objectives.length === 3 && s.grid.length === 5);
  // One round: check the rivals are credited by code
  const plan = racePlan(run, lapLen, "ZZZ")!;
  const winner = plan.drivers[0];
  run = raceRound(run, 3);
  const round = run.season!.rounds[0]!;
  const winnerLine = round.lines.find((l) => l.who === winner.id);
  check("the race's winner is credited with the win (by its code)", winnerLine?.position === 1 && winnerLine.points === 25, JSON.stringify(winnerLine));
  check("the player's place and points are recorded", round.position === 3 && round.points === 15);
  const rows = seasonStandings(run.season!);
  check("standings follow the round", rows[0].who === winner.id && rows[0].points === 25 && rows.find((r) => r.who === "me")?.points === 15);
  // Code clash: a player under a rival's code races against its second code
  const clashRun = newCareer("road", "clubCup_europe", allContent, 42)!;
  const started = startSeason(clashRun);
  const rival = started.rivals.find((r) => r.id === started.season!.grid[0])!;
  const clashPlan = racePlan(started, lapLen, rival.code)!;
  check("a rival whose code is the player's races under its second code", clashPlan.drivers[0].code === rival.altCode);
}

{
  // A career won all the way up
  let run = newCareer("road", "clubCup_americas", allContent, 7)!;
  let seasons = 0;
  let path: string[] = [];
  while (run.status === "active" && seasons < 12) {
    if (!run.season) {
      // Promoted: take the first choice
      run = chooseSeries(run, run.choices[0], allContent);
    }
    run = updateSeasonSettings(run, { length: "short" }, allContent);
    run = startSeason(run);
    while (run.season!.rounds.some((r) => r === null)) run = raceRound(run, 1);
    const end = endSeason(run, allContent)!;
    path.push(`${end.record.seriesId}:${end.outcome}`);
    run = end.run;
    seasons++;
  }
  check("winning every season climbs to the top and completes the career", run.status === "complete" && path[path.length - 1].startsWith("grandPrix"), path.join(" > "));
  check("the career score adds up its seasons", run.score === run.history.reduce((a, h) => a + h.score, 0) && run.score > 0);
}

{
  // A career lost: three attempts, then over
  let run = newCareer("historic", "procar", allContent, 9)!;
  const outcomes: string[] = [];
  const grids: string[] = [];
  for (let i = 0; i < 4 && run.status === "active"; i++) {
    run = updateSeasonSettings(run, { length: "short" }, allContent);
    run = startSeason(run);
    grids.push([...run.season!.grid].sort().join(","));
    while (run.season!.rounds.some((r) => r === null)) run = raceRound(run, 99);
    const end = endSeason(run, allContent)!;
    outcomes.push(end.outcome);
    run = end.run;
  }
  check("three seasons missed: retry, retry, over", outcomes.join(",") === "retry,retry,over" && run.status === "over", outcomes.join(","));
  check("a retried season keeps its rivals", grids.length === 3 && grids[0] === grids[1] && grids[1] === grids[2], grids.join(" | "));
}

{
  let run = startSeason(updateSeasonSettings(newCareer("road", "clubCup_asiaPacific", allContent, 3)!, { mulligans: 1 }, allContent));
  const once = spendMulligan(run);
  check("a mulligan within the allowance", once !== null && once.season!.mulligansUsed === 1);
  check("none past it", once !== null && spendMulligan(once) === null);
  run = once ?? run;
  const save = withRun(EMPTY_SAVE, run);
  check("a save reads back the same", JSON.stringify(parseCareerSave(JSON.parse(JSON.stringify(save)))) === JSON.stringify(save));
  const other = withRun(EMPTY_SAVE, { ...newCareer("historic", "procar", allContent, 5)! });
  const older = withRun(EMPTY_SAVE, { ...run, updatedAt: run.updatedAt - 1000, score: -1 });
  const merged = JSON.parse(combineCareers(JSON.stringify(older), JSON.stringify(withRun(other, run)))) as typeof save;
  check("two devices' careers combine, the newer copy of one winning", merged.runs.length === 2 && merged.runs.find((r) => r.id === run.id)?.score === run.score);
}

{
  // The grid grows with the ladder; a player's smaller grid stays as many short
  let run = newCareer("road", "clubCup_europe", allContent, 11)!;
  const grids: string[] = [];
  for (let i = 0; i < 4; i++) {
    if (!run.season) run = chooseSeries(run, run.choices[0], allContent);
    run = startSeason(updateSeasonSettings(run, { length: "short" }, allContent));
    grids.push(`${run.season!.seriesId}:${run.season!.race.gridSize}`);
    while (run.season!.rounds.some((r) => r === null)) run = raceRound(run, 1);
    run = endSeason(run, allContent)!.run;
  }
  const sizes = grids.map((g) => Number(g.split(":")[1]));
  check("each series races its own grid (it grows up the ladder)", sizes[2] > sizes[0], grids.join(" > "));
}
{
  // Objectives: never a grid objective without qualifying, never two of one kind
  const kinds = { q: ["poleThreat", "qualifyPro"], f: ["podiumThreat", "consistent"], p: ["fastestLap", "leadTheCharge"], c: ["cleanRacer", "putInTheWork"] };
  let ok = true;
  let noQual = true;
  for (let seed = 1; seed < 60; seed++) {
    let run = newCareer("road", "clubCup_europe", allContent, seed)!;
    run = updateRaceSettings(run, { qualifying: seed % 2 ? 0 : 5 });
    run = startSeason(run);
    const objs = run.season!.objectives.map((o) => o.kind);
    for (const list of Object.values(kinds)) if (objs.filter((k) => list.includes(k)).length > 1) ok = false;
    if (seed % 2 && objs.some((k) => kinds.q.includes(k))) noQual = false;
  }
  check("a season's objectives are each of another kind", ok);
  check("no grid objective in a season without qualifying", noQual);
}
{
  // The series of a level can be swapped until the season starts
  let run = newCareer("road", "clubCup_europe", allContent, 21)!;
  run = chooseSeries(run, "clubCup_americas", allContent);
  check("before the first season starts, the other starting series can be chosen", run.season?.seriesId === "clubCup_americas" && run.choices.length === 6);
  run = startSeason(run);
  check("once it starts, the choice is made", run.choices.length === 0 && chooseSeries(run, "clubCup_europe", allContent) === run);
}
{
  // A season missed has nobody "promoted alongside"; a retirement is not always a win for the same rival
  let run = startSeason(updateSeasonSettings(newCareer("historic", "procar", allContent, 31)!, { length: "short" }, allContent));
  while (run.season!.rounds.some((r) => r === null)) run = raceRound(run, 99);
  const end = endSeason(run, allContent)!;
  check("nobody moves up alongside a player who did not", end.outcome === "retry" && end.alongside.length === 0);
  check("a season's record keeps its rounds and standings for the history", Boolean(end.record.archive?.rounds.length && end.record.archive.standings.length));
  const winners = new Set<string>();
  for (let seed = 1; seed < 12; seed++) {
    const r = startSeason(newCareer("road", "clubCup_europe", allContent, seed * 7)!);
    const plan = racePlan(r, lapLen, "ZZZ")!;
    const after = retireFromRound(r, plan);
    winners.add(after.season!.rounds[0]!.lines.find((l) => l.position === 1)!.who === plan.drivers[0].id ? "first" : "other");
  }
  check("a retirement credits the field by pace and luck, not always the first on the grid", winners.has("other"));
}
{
  const codes = makeRivals(99).flatMap((r) => [r.code, r.altCode]);
  check("every first and second code is a different one", new Set(codes).size === codes.length);
  const a = withRun(EMPTY_SAVE, newCareer("road", "clubCup_europe", allContent, 1)!);
  const deleted = withoutRun(a, a.runs[0].id);
  const merged = JSON.parse(combineCareers(JSON.stringify(a), JSON.stringify(deleted))) as typeof a;
  check("a career deleted on one device stays deleted when the saves combine", merged.runs.length === 0);
}

{
  // Saves from when Club Cup was the Liana or the Scirocco: a career in the Scirocco moves to the Coupé Cup, as it was
  const asOld = (run: CareerRun): CareerRun => JSON.parse(JSON.stringify(run).replaceAll("coupeCup_", "clubCup_")) as CareerRun;
  const parsed = (run: CareerRun) => parseCareerSave(JSON.parse(JSON.stringify(withRun(EMPTY_SAVE, run)))).runs[0];
  // Under way: one season done (promoted), the next one, its first round raced
  let sci = newCareer("road", "coupeCup_europe", allContent, 404)!;
  sci = startSeason(updateSeasonSettings(sci, { length: "short" }, allContent));
  while (sci.season!.rounds.some((r) => r === null)) sci = raceRound(sci, 1);
  sci = endSeason(sci, allContent)!.run;
  sci = chooseSeries(sci, sci.choices[0], allContent);
  sci = startSeason(sci);
  sci = raceRound(sci, 2);
  const old = asOld(sci);
  check("(an old save: the Scirocco's season recorded in the Club Cup)", old.history[0].seriesId === "clubCup_europe" && old.history[0].car === "vw-scirocco-gtx");
  const moved = parsed(old);
  check("an old Scirocco season's record moves to the Coupé Cup, its result kept", moved?.history[0].seriesId === "coupeCup_europe" && JSON.stringify(moved.history) === JSON.stringify(sci.history));
  check("...and the career carries on where it was", JSON.stringify(moved?.season) === JSON.stringify(sci.season) && moved?.score === sci.score);
  // A season under way in the Scirocco
  let mid = startSeason(updateSeasonSettings(newCareer("road", "coupeCup_americas", allContent, 405)!, { length: "medium" }, allContent));
  mid = raceRound(mid, 4);
  const midMoved = parsed(asOld(mid));
  check("an old Scirocco season under way moves with its rounds, circuits and objectives", JSON.stringify(midMoved?.season) === JSON.stringify(mid.season));
  // A first season still in pre-season, the Scirocco picked: the new series, and every starting series to choose from
  const pre = newCareer("road", "coupeCup_asiaPacific", allContent, 406)!;
  const preOld = { ...asOld(pre), choices: ["clubCup_americas", "clubCup_europe", "clubCup_asiaPacific"] };
  const preMoved = parsed(preOld);
  check("an old pre-season in the Scirocco is the Coupé Cup's, on its calendar", preMoved?.season?.seriesId === "coupeCup_asiaPacific" && preMoved.season.settings.circuits.every((c) => seriesById("coupeCup_asiaPacific")!.calendar.includes(c)));
  check("...with every starting series open", preMoved?.choices.join() === startingSeries("road", allContent).map((s) => s.id).join(), preMoved?.choices.join());
  // The Liana's careers are untouched, and moving is done once
  const liana = raceRound(startSeason(newCareer("road", "clubCup_europe", allContent, 407)!), 1);
  check("a Liana career reads back as it was", JSON.stringify(parsed(liana)) === JSON.stringify(liana));
  check("a moved career reads back the same again", JSON.stringify(parsed(moved!)) === JSON.stringify(moved));
}

{
  // An average objective is judged at one decimal both ways: never "failed" while the rounds left can still bring it in
  const base = startSeason(updateRaceSettings(newCareer("road", "clubCup_europe", allContent, 5)!, { gridSize: 10 })).season!;
  const finishes = (places: number[]): SeasonState => ({
    ...base,
    objectives: [{ kind: "consistent", target: 4.8 }],
    rounds: Array.from({ length: 6 }, (_, i) => (i < places.length ? ({ position: places[i], grid: places[i], dnf: false } as unknown as RoundResult) : null)),
  });
  const five = objectiveProgress({ kind: "consistent", target: 4.8 }, finishes([5, 5, 6, 6, 6]));
  check("an average a win in the last round still brings in is not failed", !five.failed, JSON.stringify(five));
  const six = objectiveProgress({ kind: "consistent", target: 4.8 }, finishes([5, 5, 6, 6, 6, 1]));
  check("...and that win completes it, not failed", six.done && !six.failed, JSON.stringify(six));
  const out = objectiveProgress({ kind: "consistent", target: 4.8 }, finishes([6, 6, 6, 6, 6]));
  check("an average out of reach is failed before the last round", out.failed && !out.done, JSON.stringify(out));
}

// ---- The four ladders: where a career starts, where a promotion leads, what is offered
{
  check("four disciplines", CAREER_DISCIPLINES.join() === "road,historic,formula,sportsCar");
  // Without the upcoming cars (this build when they came in): Formula from Formula Classic, Sports Car from the GT Challenge
  check("this build: Formula starts at Formula Classic", ids(startingSeries("formula", allContent)) === "formulaClassic", ids(startingSeries("formula", allContent)));
  check("this build: Sports Car starts at the GT Challenge, in three regions", ids(startingSeries("sportsCar", allContent)) === "gtChallenge_americas,gtChallenge_europe,gtChallenge_asiaPacific", ids(startingSeries("sportsCar", allContent)));
  check("this build: road and historic start where they did", startingSeries("road", allContent).length === 6 && ids(startingSeries("historic", allContent)) === "procar");
  check("this build: all four disciplines offered", careerDisciplines(allContent).join() === "road,historic,formula,sportsCar");
  // Every car: every ladder starts at tier 0
  check("every car: Formula starts at Formula Student", ids(startingSeries("formula", fullContent)) === "formulaStudent");
  check("every car: Sports Car starts at the GT4 Cup or the Prototype Sprint", ids(startingSeries("sportsCar", fullContent)) === "gt4Cup,protoSprint");
  check("every car: every start is tier 0", CAREER_DISCIPLINES.every((d) => startingSeries(d, fullContent).every((s) => s.tier === 0)));
  check("one of the two starters missing: the other alone", ids(startingSeries("sportsCar", without(fullContent, "mx5-gt4", "mx5-cup"))) === "protoSprint");
  check("a ladder with its first two steps missing starts at the third", ids(startingSeries("formula", without(fullContent, "cat04", "f1-2007"))) === "formula25");
  const noFormula = without(fullContent, "cat04", "f1-2007", "lc25", "lc26");
  check("a discipline with nothing to race is not offered", startingSeries("formula", noFormula).length === 0 && !careerDisciplines(noFormula).includes("formula"));
  check("...and no career can be started in it", newCareer("formula", "formulaStudent", noFormula, 1) === null);
  // New careers in the new ladders, on this build
  check("a Formula career cannot start in Formula Student without its car", newCareer("formula", "formulaStudent", allContent, 1) === null);
  check("a career cannot start above the lowest tier this build has", newCareer("road", "touringCup_europe", allContent, 1) === null && newCareer("sportsCar", "gt1Legends", allContent, 1) === null);
  const f = newCareer("formula", "formulaClassic", allContent, 61)!;
  check(
    "a Formula career starts in Formula Classic, in the 2007 car, on its calendar",
    f?.season?.seriesId === "formulaClassic" && f.season.settings.car === "f1-2007" && f.season.settings.circuits.every((c) => seriesById("formulaClassic")!.calendar.includes(c)) && f.choices.join() === "formulaClassic",
    JSON.stringify(f?.season?.settings)
  );
  const sc = newCareer("sportsCar", "gtChallenge_europe", allContent, 62)!;
  check(
    "a Sports Car career starts in the GT Challenge, in the first car the build has, the other regions open",
    sc?.season?.seriesId === "gtChallenge_europe" && sc.season.settings.car === "amg-gt3" && sc.choices.join() === "gtChallenge_americas,gtChallenge_europe,gtChallenge_asiaPacific",
    JSON.stringify(sc?.season?.settings)
  );
  const full = newCareer("formula", "formulaStudent", fullContent, 63)!;
  check("with every car, a Formula career starts in Formula Student", full?.season?.seriesId === "formulaStudent" && (full.season.settings.car as string) === "cat04");
  // No car the build lacks leaves the career
  let leaks = 0;
  for (const s of CAREER_SERIES) for (const c of seriesContent(s, liveContent).cars) if (!anyCarById(c)) leaks++;
  check("a series' cars in this build are only cars it has", leaks === 0);
  check("the GT Challenge in this build: its GT3 cars without the one still to come", seriesContent(seriesById("gtChallenge_americas")!, allContent).cars.join() === "amg-gt3,bmw-m4-gt3,bmw-m6-gt3");
  check("new careers race on settings an old build understands", [f, sc].every((r) => AI_LEVELS.includes(r.season!.race.aiLevel) && RACE_LENGTHS.includes(r.season!.race.raceLength) && ["off", "reduced", "full"].includes(r.season!.race.damage)));

  // Promotion: an unavailable next series is left out; only when none is available, walk on (tier by tier)
  const club = seriesById("clubCup_europe")!;
  check("a Club Cup graduate without the Copa Montana: the Touring Cup only", ids(promotionChoices(club, allContent)) === "touringCup_europe", ids(promotionChoices(club, allContent)));
  check("...never a tier-2 series", promotionChoices(club, allContent).every((s) => s.tier === 1));
  check("with the Copa Montana: the Touring Cup or the Stock Cup", ids(promotionChoices(club, fullContent)) === "touringCup_europe,stockCup");
  check("without the Touring Cup's car but with the Copa Montana: the Stock Cup", ids(promotionChoices(club, without(fullContent, "nissan-r32-jtcc"))) === "stockCup");
  check("without either tier-1 car: on to tier 2", ids(promotionChoices(club, without(allContent, "nissan-r32-jtcc"))) === "classicGt,protoCup");
  check("a GT4 Cup graduate goes to the GT Challenge", ids(promotionChoices(seriesById("gt4Cup")!, fullContent)) === "gtChallenge_americas,gtChallenge_europe,gtChallenge_asiaPacific");
  check("...and past it when no GT3 car is there", ids(promotionChoices(seriesById("gt4Cup")!, without(fullContent, "amg-gt3", "bmw-m4-gt3", "bmw-m6-gt3", "lc-gt3"))) === "gte,lmp2,gt1Legends");
  check("Formula Student without the 2007 car: on to Formula 25", ids(promotionChoices(seriesById("formulaStudent")!, without(fullContent, "f1-2007"))) === "formula25");
  check("a walk takes the lowest tier it finds", ids(promotionChoices(seriesById("protoCup")!, without(allContent, "lc-lmdh", "bmw-m4-gt3", "amg-gt3", "bmw-m6-gt3"))) === "grandPrix");
  check("the Prototype Cup still offers both its steps", ids(promotionChoices(seriesById("protoCup")!, allContent)) === "endurance,gt3_americas,gt3_europe,gt3_asiaPacific");
  check("nothing left to race: no choice (the career completes)", promotionChoices(seriesById("formula25")!, without(allContent, "lc26")).length === 0);

  // The same through a season's end
  let r = startSeason(updateSeasonSettings(newCareer("road", "clubCup_americas", allContent, 64)!, { length: "short" }, allContent));
  while (r.season!.rounds.some((x) => x === null)) r = raceRound(r, 1);
  const end = endSeason(r, allContent)!;
  check("a season won in the Club Cup opens the Touring Cup alone in this build", end.outcome === "promoted" && end.run.choices.join() === "touringCup_americas", end.run.choices.join());
  let g = startSeason(updateSeasonSettings(newCareer("formula", "formulaStudent", fullContent, 65)!, { length: "short" }, fullContent));
  while (g.season!.rounds.some((x) => x === null)) g = raceRound(g, 1);
  const gEnd = endSeason(g, without(fullContent, "f1-2007"))!;
  check("a season's end walks on past a series the build cannot race", gEnd.outcome === "promoted" && gEnd.run.choices.join() === "formula25", gEnd.run.choices.join());
  let last = startSeason(updateSeasonSettings(newCareer("formula", "formulaClassic", allContent, 66)!, { length: "short" }, allContent));
  while (last.season!.rounds.some((x) => x === null)) last = raceRound(last, 1);
  const lastEnd = endSeason(last, without(allContent, "lc25", "lc26"))!;
  check("a promotion with nothing left to race completes the career", lastEnd.outcome === "complete" && lastEnd.run.status === "complete");

  // Each new ladder climbed to its top in this build
  const climb = (d: CareerDisciplineId, start: string, content: CareerContent): string[] => {
    let run = newCareer(d, start, content, 67)!;
    const path: string[] = [];
    for (let i = 0; i < 10 && run.status === "active"; i++) {
      if (!run.season) run = chooseSeries(run, run.choices[0], content);
      run = startSeason(updateSeasonSettings(run, { length: "short" }, content));
      while (run.season!.rounds.some((x) => x === null)) run = raceRound(run, 1);
      const e = endSeason(run, content)!;
      path.push(`${e.record.seriesId}:${e.outcome}`);
      run = e.run;
    }
    return run.status === "complete" ? path : [...path, "not complete"];
  };
  const fp = climb("formula", "formulaClassic", allContent).join(" > ");
  check("Formula climbed in this build: Formula Classic, 25, 26", fp === "formulaClassic:promoted > formula25:promoted > formula26:complete", fp);
  const sp = climb("sportsCar", "gtChallenge_asiaPacific", allContent).join(" > ");
  check("Sports Car climbed in this build: GT Challenge, GT1 Legends, Hypercar", sp === "gtChallenge_asiaPacific:promoted > gt1Legends:promoted > hypercar:complete", sp);
  const ffp = climb("formula", "formulaStudent", fullContent).join(" > ");
  check("Formula climbed with every car: from Formula Student", ffp.startsWith("formulaStudent:promoted > formulaClassic") && ffp.endsWith("formula26:complete"), ffp);
}

// ---- The series that were there before: never changed but for cars, circuits and next series appended
{
  type Row = [number, number, Record<string, number> | undefined, number, number, number, string, string, boolean, string[], string[], string[]];
  // On main before the new ladders: raceKm, skill, stops, grid, promoteTop, tier, discipline, family, final, cars, calendar, next
  const MAIN: Record<string, Row> = {
  clubCup_americas: [40, 78, undefined, 8, 3, 0, "road", "clubCup", false, ["liana"], ["vir_patriot","watkins_glen_short","riverside_short","speedvegas","vir_south","bridgehampton","vir_north"], ["touringCup_americas"]],
  clubCup_europe: [40, 78, undefined, 8, 3, 0, "road", "clubCup", false, ["liana"], ["sachsenring_short","spielberg_south","oschersleben","norisring","grobnik","sachsenring"], ["touringCup_europe"]],
  clubCup_asiaPacific: [40, 78, undefined, 8, 3, 0, "road", "clubCup", false, ["liana"], ["rwanda_official_short","okayama_piper","barbagallo","okayama","chang"], ["touringCup_asiaPacific"]],
  coupeCup_americas: [40, 78, undefined, 8, 3, 0, "road", "coupeCup", false, ["vw-scirocco-gtx"], ["willow_springs","vir_south","speedvegas","riverside","vir_north","vir_patriot_reverse"], ["touringCup_americas"]],
  coupeCup_europe: [40, 78, undefined, 8, 3, 0, "road", "coupeCup", false, ["vw-scirocco-gtx"], ["sachsenring_short","spielberg","sachsenring","istanbul_park"], ["touringCup_europe"]],
  coupeCup_asiaPacific: [40, 78, undefined, 8, 3, 0, "road", "coupeCup", false, ["vw-scirocco-gtx"], ["barbagallo","rwanda_official","qiddiya"], ["touringCup_asiaPacific"]],
  touringCup_americas: [60, 80, undefined, 8, 3, 1, "road", "touringCup", false, ["nissan-r32-jtcc"], ["vir_north","watkins_glen_short","riverside","bridgehampton","speedvegas","vir_patriot_reverse","vir_south"], ["classicGt","protoCup"]],
  touringCup_europe: [60, 80, undefined, 8, 3, 1, "road", "touringCup", false, ["nissan-r32-jtcc"], ["sachsenring","spielberg_south","oschersleben","norisring","grobnik","sachsenring_short"], ["classicGt","protoCup"]],
  touringCup_asiaPacific: [60, 80, undefined, 8, 3, 1, "road", "touringCup", false, ["nissan-r32-jtcc"], ["okayama","barbagallo","rwanda_official_short","chang","okayama_piper"], ["classicGt","protoCup"]],
  classicGt: [90, 80, { long: 1, full: 1 }, 10, 4, 2, "road", "classicGt", false, ["nissan-r33-jgtc"], ["okayama","chang","sachsenring","riverside","barbagallo","watkins_glen","norisring","le_mans_82"], ["gt3_americas","gt3_europe","gt3_asiaPacific"]],
  protoCup: [80, 80, { long: 1, full: 1 }, 10, 4, 2, "road", "protoCup", false, ["mtr-496r"], ["vir","oschersleben","spielberg_south","okayama","rwanda_official_short","watkins_glen_short","grobnik"], ["endurance","gt3_americas","gt3_europe","gt3_asiaPacific"]],
  gt3_americas: [120, 88, { medium: 1, long: 1, full: 1 }, 10, 4, 3, "road", "gt3", false, ["bmw-m4-gt3","amg-gt3"], ["vir","watkins_glen","riverside","vir_grand_east","bridgehampton","vir_grand_west"], ["endurance"]],
  gt3_europe: [120, 88, { medium: 1, long: 1, full: 1 }, 10, 4, 3, "road", "gt3", false, ["bmw-m4-gt3","amg-gt3"], ["spielberg","sachsenring","istanbul_park","norisring","grobnik","le_mans_82","oschersleben"], ["endurance"]],
  gt3_asiaPacific: [120, 88, { medium: 1, long: 1, full: 1 }, 10, 4, 3, "road", "gt3", false, ["bmw-m4-gt3","amg-gt3"], ["chang","okayama","rwanda_official","barbagallo","qiddiya"], ["endurance"]],
  endurance: [240, 90, { short: 1, medium: 1, long: 2, full: 2 }, 10, 4, 4, "road", "endurance", false, ["lc-lmdh"], ["le_mans_82","spielberg","watkins_glen","chang","istanbul_park","vir_grand_west","rwanda_official","qiddiya"], ["grandPrix"]],
  grandPrix: [305, 90, { medium: 1, long: 1, full: 1 }, 12, 3, 5, "road", "grandPrix", true, ["lc26"], ["rwanda_official","spielberg","istanbul_park","monaco","chang","qiddiya","watkins_glen","sachsenring","vir_grand_east","okayama"], []],
  procar: [60, 74, undefined, 8, 3, 0, "historic", "procar", false, ["bmw-m1-procar"], ["norisring","spielberg","watkins_glen","riverside","oschersleben","okayama","le_mans_82"], ["group4"]],
  group4: [100, 80, { long: 1, full: 1 }, 10, 4, 1, "historic", "group4", false, ["porsche-934-rsr"], ["le_mans_82","watkins_glen","riverside","norisring","spielberg","sachsenring","bridgehampton"], ["canAm"]],
  canAm: [150, 86, { long: 1, full: 1 }, 10, 3, 2, "historic", "canAm", true, ["chaparral-2d","chaparral-2d-67"], ["riverside","bridgehampton","watkins_glen","vir","willow_springs","riverside_short"], []],
  };
  const prefix = (a: readonly string[], b: readonly string[]) => a.every((x, i) => b[i] === x);
  for (const [id, [raceKm, skill, stops, grid, promoteTop, tier, discipline, family, final, cars, calendar, next]] of Object.entries(MAIN)) {
    const s = seriesById(id);
    const same =
      s !== undefined &&
      s.raceKm === raceKm &&
      s.skill === skill &&
      JSON.stringify(s.stops ?? null) === JSON.stringify(stops ?? null) &&
      s.grid === grid &&
      s.promoteTop === promoteTop &&
      s.tier === tier &&
      s.discipline === discipline &&
      s.family === family &&
      Boolean(s.final) === final;
    check(`${id}: distance, skill, stops, grid, promotion, tier, discipline, family and top as before`, same, JSON.stringify(s));
    check(`${id}: its cars, circuits and next series only added to`, Boolean(s && prefix(cars, s.cars) && prefix(calendar, s.calendar) && prefix(next, s.next)));
  }
}

// ---- Saves of version 1: fixtures written by the career code before the new ladders
{
  const FIX = "scripts/verify/fixtures/career-v1/";
  const expected = JSON.parse(readFileSync(`${FIX}expect.json`, "utf8")) as Record<string, Record<string, unknown>> & { _content: { cars: string[] } };
  // The build the fixtures were made with (not this one's registry: a car that comes in later must not change them)
  const v1Content: CareerContent = { tracks: allContent.tracks, cars: new Set(expected._content.cars) };
  const fixLap = () => 4000;
  const emptyText = JSON.stringify(EMPTY_SAVE);
  // Their replay, as the fixtures' generator raced them: grid one behind, a small penalty at P2, all but a lap led at P1
  const replayRound = (run: CareerRun, playerPlace: number, playerCode = "ZZZ"): CareerRun => {
    const plan = racePlan(run, fixLap, playerCode)!;
    const order = [...plan.drivers];
    const k = run.season!.rounds.filter(Boolean).length % order.length;
    const rotated = [...order.slice(k), ...order.slice(0, k)];
    const results: { code: string; isPlayer: boolean; position: number; gridPosition?: number; lapsCompleted?: number; bestLapMs?: number; penaltyS?: number }[] = [];
    let pos = 1;
    for (const d of rotated) {
      if (pos === playerPlace) results.push({ code: playerCode, isPlayer: true, position: pos++, gridPosition: playerPlace + 1, lapsCompleted: plan.laps, bestLapMs: 90000, penaltyS: playerPlace === 2 ? 2 : 0 });
      results.push({ code: d.code, isPlayer: false, position: pos++, lapsCompleted: plan.laps, bestLapMs: 91000 + pos });
    }
    if (!results.some((x) => x.isPlayer)) results.push({ code: playerCode, isPlayer: true, position: pos, gridPosition: pos, lapsCompleted: plan.laps - 1, bestLapMs: 95000 });
    return recordRound(run, plan, { results, laps: plan.laps, lapsLed: playerPlace === 1 ? plan.laps - 1 : 0 });
  };
  const strip = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (key, x) => (key === "endedAt" || key === "updatedAt" ? undefined : x)));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  // Another device's save: a career this build started (a new ladder), to combine with
  const otherDevice = JSON.stringify(withRun(EMPTY_SAVE, newCareer("formula", "formulaClassic", allContent, 808)!));
  const runTexts = (text: string) => new Map((JSON.parse(text) as CareerSave).runs.map((r) => [r.id, JSON.stringify(r)]));

  for (const name of ["preseason", "midseason", "choosing", "complete", "over", "scirocco-club-cup", "several"]) {
    const text = readFileSync(`${FIX}${name}.json`, "utf8");
    const raw = JSON.parse(text) as CareerSave;
    const save = parseCareerSave(JSON.parse(text));
    const migrates = name === "scirocco-club-cup";
    // What loading does on top of the parse (loadCareerSave): nothing, for a save from before adaptive AI
    check(`v1 ${name}: loading settles nothing (every run the same object, the text unchanged)`, save.runs.every((r) => settleAdaptive(r) === r) && JSON.stringify({ ...save, runs: save.runs.map(settleAdaptive) }) === JSON.stringify(save));
    check(`v1 ${name}: loads, every career kept, still version 1`, save.v === 1 && save.runs.length === raw.runs.length && save.activeId === raw.activeId);
    if (!migrates) check(`v1 ${name}: reads back byte for byte`, JSON.stringify(save) === text);
    else check(`v1 ${name}: moves to the Coupé Cup, its season under way untouched`, save.runs[0].history[0].seriesId === "coupeCup_europe" && same(save.runs[0].season, raw.runs[0].season));
    // Combined with an empty save and with another device's, both ways round: its careers come through unchanged
    const own = runTexts(JSON.stringify(save));
    const keeps = (merged: string) => [...own].every(([id, t]) => runTexts(merged).get(id) === t);
    const saveText = JSON.stringify(save);
    check(
      `v1 ${name}: combines with an empty save both ways`,
      raw.runs.length === 1 ? combineCareers(saveText, emptyText) === saveText && combineCareers(emptyText, saveText) === saveText : keeps(combineCareers(saveText, emptyText)) && keeps(combineCareers(emptyText, saveText))
    );
    const ab = combineCareers(saveText, otherDevice);
    const ba = combineCareers(otherDevice, saveText);
    check(`v1 ${name}: combines with another device's careers both ways, unchanged`, keeps(ab) && keeps(ba) && runTexts(ab).size === raw.runs.length + 1 && same(JSON.parse(ab).runs, JSON.parse(ba).runs));
    check(`v1 ${name}: the combined save reads back the same`, JSON.stringify(parseCareerSave(JSON.parse(ab))) === ab);

    const exp = expected[name];
    if (!exp) continue;
    let run = save.runs[0];
    // The same meaning: status, score, choices, standings, the next round's plan
    check(
      `v1 ${name}: means the same (status, score, choices, standings, next round)`,
      run.status === exp.status && run.score === exp.score && same(run.choices, exp.choices) && (run.season ? nextRound(run.season) : null) === exp.nextRound && same(run.season ? seasonStandings(run.season) : null, exp.standings)
    );
    check(`v1 ${name}: its next round is the same race`, same(run.season?.started ? racePlan(run, fixLap, "ZZZ") : null, exp.plan));
    const racedOn = exp.racedOn as { rounds: unknown[]; outcome: string; record: unknown; parts: unknown; alongside: unknown; choices: string[]; status: string; score: number } | undefined;
    if (!racedOn) continue;
    // Raced on as the generator did: a round under way settled by a mulligan, the series picked, the season started
    if (run.season?.racing !== undefined) run = spendMulligan(run)!;
    if (!run.season) run = chooseSeries(run, run.choices[0], v1Content);
    if (!run.season!.started) run = startSeason(run);
    const rounds: unknown[] = [];
    let place = 1;
    while (run.season!.rounds.some((x) => x === null)) {
      run = replayRound(run, place);
      const i = nextRound(run.season!);
      rounds.push(run.season!.rounds[i === null ? run.season!.rounds.length - 1 : i - 1]);
      place = place === 1 ? 2 : 1;
    }
    const end = endSeason(run, v1Content)!;
    const got = strip({ rounds, outcome: end.outcome, record: end.record, parts: end.parts, alongside: end.alongside, choices: end.run.choices, status: end.run.status, score: end.run.score }) as typeof racedOn;
    // A season started before this build (midseason, scirocco) keeps version 1 scores whatever the build scores new ones on;
    // preseason and choosing start theirs here, so their rounds score on version 2: their places, points, choices and
    // outcome stay those of the fixtures, only the race scores (and so the season's) move
    const startedBefore = Boolean(save.runs[0].season?.started);
    check(`v1 ${name}: its season ${startedBefore ? "stays on version 1" : "starts on version 2"}`, startedBefore ? end.run.history.at(-1)?.scoring === undefined : end.run.history.at(-1)?.scoring === 2);
    if (startedBefore) {
      check(`v1 ${name}: its rounds race on to the same results and version 1 scores`, same(got.rounds, racedOn.rounds), JSON.stringify(got.rounds).slice(0, 300));
      check(`v1 ${name}: the season's record and score are the same`, same(got.record, racedOn.record) && same(got.parts, racedOn.parts) && got.score === racedOn.score);
    } else {
      // Version 2's own fields and the scores aside, the rounds and the record are the fixtures'
      const V2_KEYS = new Set(["score", "mult", "cleanLaps", "avgPos", "incidents", "realism", "retries", "aiSkill", "multParts", "races", "scoring"]);
      const bare = (v: unknown) => JSON.parse(JSON.stringify(v, (key, x) => (V2_KEYS.has(key) ? undefined : x)));
      check(`v1 ${name}: its rounds race on to the same places and points (scored on version 2)`, same(bare(got.rounds), bare(racedOn.rounds)), JSON.stringify(bare(got.rounds)).slice(0, 300));
      const gotRounds = got.rounds as { multParts?: unknown; retries?: number; score: number }[];
      check(`v1 ${name}: …each with version 2's parts stored and no mulligan counted`, gotRounds.every((r) => r.multParts !== undefined && r.retries === 0 && Number.isInteger(r.score)));
      check(`v1 ${name}: the season's record is the same but for its score`, same(bare(got.record), bare(racedOn.record)) && same(bare(got.parts), bare(racedOn.parts)));
    }
    check(`v1 ${name}: the season ends the same (outcome, the series it opens, place)`, got.outcome === racedOn.outcome && same(got.choices, racedOn.choices) && got.status === racedOn.status && same(got.alongside, racedOn.alongside), `${got.outcome} ${got.choices}`);
  }
}

// ---- A round runs over its laps, whatever the player picked for AI races (#316: a timed race saved in the race setup)
{
  const timed = { ...DEFAULT_RACE_SETUP, length: "time" as const, minutes: 30, laps: 3 };
  const setup = careerRoundSetup(timed, { laps: 12, drivers: [{ id: "a", code: "AAA" }, { id: "b", code: "BBB" }], damage: "off", qualifying: 0, pitStops: 1 });
  check("a saved timed race never reaches a career round: over the round's laps", setup.length === "laps" && setup.laps === 12 && raceMinutesOf(setup) === undefined, JSON.stringify({ length: setup.length, laps: setup.laps }));
  check("…with the round's field and stops", setup.opponents === 2 && setup.pitStops === 1 && setup.grid === "back");
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\ncareer: all checks passed");
