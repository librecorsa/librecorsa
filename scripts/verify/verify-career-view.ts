/**
 * What the career screens show (src/components/career/career-view.ts), worked out from saves:
 *   - a round's score as it was stored: for every round of the version 1 saves (scripts/verify/fixtures/career-v1/)
 *     and for hand-built version 2 rounds, the shown multiplier and score are the stored ones, also after the season's
 *     race settings change; the parts are listed only where they add up to it;
 *   - each discipline's start and top, with and without the upcoming cars, and the path ahead of a series (a Club Cup
 *     career sees its next series, never a count of tiers);
 *   - the promotion fight, the player's season numbers (a dash, not 0, where old rounds lack a field), adaptive AI's
 *     state, the multiplier preview, the retry cost, the next race's briefing, the hub's tabs, keep-racing targets and
 *     a season car this build lacks.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-career-view.ts
 */
import { readFileSync } from "node:fs";
import { CAREER_SERIES, UPCOMING_CAR_NAMES, seriesById, startingSeries, upcomingCarName, type CareerContent, type CareerDisciplineId } from "../../src/lib/career/ladder";
import { anyCarById, type CarId } from "../../src/lib/cars/car-registry";
import {
  newCareer,
  parseCareerSave,
  promotionPlaces,
  racePlan,
  raceMultiplierParts,
  recordRound,
  startSeason,
  updateRaceSettings,
  updateSeasonSettings,
  seasonCalibration,
  driveBlockOf,
  type CareerRun,
  type RaceSettings,
  type RoundResult,
  type SeasonState,
} from "../../src/lib/career/career-state";
import { raceScoreFor } from "../../src/lib/career/score-v2";
import { adaptiveAiMultiplier, startingAdaptiveSkill } from "../../src/lib/career/adaptive-ai";
import {
  CAREER_HUB_TABS,
  careerHubTabs,
  careerLedger,
  disciplineOutline,
  keepRacingTarget,
  multiplierPreview,
  pathAhead,
  playerSeasonStats,
  promotionStatus,
  raceBriefing,
  roundScoreView,
  runProgress,
} from "../../src/components/career/career-view";

let failures = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? "  ok " : "FAIL "} ${name}${!ok && detail ? `: ${detail}` : ""}`);
};

const index = JSON.parse(readFileSync("public/tracks/index.json", "utf8")) as { id: string; lengthM: number }[];
/** The cars the ladders listed before the registry had them (pinned: the checks of a build without them keep their meaning) */
const UPCOMING = ["mx5-gt4", "copa-montana", "ligier-jsp4", "cat04", "lc-gt3", "oreca-07", "vanwall-680", "porsche-911-rsr", "ferrari-488-gte", "aston-vantage-gte", "nissan-gtr-gt1", "mx5-cup", "euronascar"];
const tracks = new Set(index.map((t) => t.id));
const ladderCars = [...new Set(CAREER_SERIES.flatMap((s) => s.cars))];
/** This build without the upcoming cars (pinned, so the checks keep their meaning as the cars land) */
const build: CareerContent = { tracks, cars: new Set(ladderCars.filter((c) => !UPCOMING.includes(c))) };
/** A build with every car the ladders list */
const full: CareerContent = { tracks, cars: new Set(ladderCars) };
const lapLength = (id: string) => index.find((t) => t.id === id)?.lengthM ?? 4000;

// ---- Disciplines
console.log("disciplines: start and top");
{
  const name = (d: CareerDisciplineId, c: CareerContent) => {
    const o = disciplineOutline(d, c);
    return o ? `${o.starters.map((s) => s.id).join("|")} -> ${o.top.map((s) => s.id).join("|")}` : "none";
  };
  check("road starts at the Club / Coupé Cups and tops out at Grand Prix", name("road", build) === "clubCup_americas|clubCup_europe|clubCup_asiaPacific|coupeCup_americas|coupeCup_europe|coupeCup_asiaPacific -> grandPrix", name("road", build));
  check("historic: Procar to Can-Am", name("historic", build) === "procar -> canAm", name("historic", build));
  check("formula on this build starts at Formula Classic", name("formula", build) === "formulaClassic -> formula26", name("formula", build));
  check("sports car on this build starts at the GT Challenge", disciplineOutline("sportsCar", build)!.starters.every((s) => s.family === "gtChallenge"), name("sportsCar", build));
  check("sports car tops out at Hypercar", disciplineOutline("sportsCar", build)!.top.map((s) => s.id).join() === "hypercar");
  check("with every car, formula starts at Formula Student", name("formula", full) === "formulaStudent -> formula26", name("formula", full));
  check("with every car, sports car starts at GT4 Cup / Prototype Sprint", name("sportsCar", full).startsWith("gt4Cup|protoSprint ->"), name("sportsCar", full));
  check("this build: formula and sports car name the tier still to come", disciplineOutline("formula", build)!.lowerMissing.map((s) => s.id).join() === "formulaStudent" && disciplineOutline("sportsCar", build)!.lowerMissing.length === 2);
  check("full build: nothing missing below the start", disciplineOutline("formula", full)!.lowerMissing.length === 0);
  check("steps: formula on this build has 3, with every car 4", disciplineOutline("formula", build)!.steps === 3 && disciplineOutline("formula", full)!.steps === 4);
  check("a build without the 2007 car or later still races formula from Formula 25", startingSeries("formula", { tracks, cars: new Set(["lc25", "lc26"]) })[0].id === "formula25");
  check("no car of a discipline: not offered", disciplineOutline("historic", { tracks, cars: new Set(["liana"]) }) === null);
}

// ---- Cars still to come: named by the ladder until they land (every car the ladders list has landed now)
console.log("upcoming car names");
{
  const landed = UPCOMING.filter((id) => !anyCarById(id as CarId) || upcomingCarName(id) !== undefined);
  check("the cars the ladders listed before they landed are named by their own entries", landed.length === 0, landed.join(", "));
  check("no car still to come", Object.keys(UPCOMING_CAR_NAMES).length === 0);
  check("a car of this build is no upcoming one (its own name wins)", upcomingCarName("bmw-m4-gt3") === undefined && upcomingCarName("toString") === undefined);
  // Every car the ladder lists has a name: its own entry (which wins once an upcoming car lands), else the ladder's
  const unnamed = CAREER_SERIES.flatMap((s) => s.cars.filter((car) => !anyCarById(car as CarId) && upcomingCarName(car) === undefined).map((car) => `${s.id}:${car}`));
  check("every car a series lists has a name", unnamed.length === 0, unnamed.join(", "));
}

// ---- The path ahead
console.log("the path ahead");
{
  const run = newCareer("road", "clubCup_americas", build, 7)!;
  const p = pathAhead(run, seriesById("clubCup_americas")!, build);
  check("Club Cup on this build: next is the region's Touring Cup (no Stock Cup without its car)", p.next.map((s) => s.id).join() === "touringCup_americas", p.next.map((s) => s.id).join());
  check("Club Cup: the top is Grand Prix, 3 tiers between", p.top.map((s) => s.id).join() === "grandPrix" && p.between === 3, `${p.top.map((s) => s.id)} ${p.between}`);
  const pf = pathAhead(run, seriesById("clubCup_americas")!, full);
  check("Club Cup with every car: Touring Cup or Stock Cup ahead", pf.next.map((s) => s.id).join() === "touringCup_americas,stockCup", pf.next.map((s) => s.id).join());
  const gp = pathAhead(run, seriesById("grandPrix")!, build);
  check("at the top: nothing ahead", gp.next.length === 0 && gp.top.length === 0);
  const end = pathAhead(run, seriesById("endurance")!, build);
  check("one step before the top: the top is the next, not repeated", end.next.map((s) => s.id).join() === "grandPrix" && end.top.length === 0);
  const sc = newCareer("sportsCar", startingSeries("sportsCar", build)[0].id, build, 9)!;
  const ps = pathAhead(sc, seriesById(sc.season!.seriesId)!, build);
  check("GT Challenge on this build: GT1 Legends (the GTEs and the Oreca still to come), then Hypercar", ps.next.map((s) => s.id).join() === "gt1Legends" && ps.top.map((s) => s.id).join() === "hypercar" && ps.between === 0, ps.next.map((s) => s.id).join());
  const psf = pathAhead(sc, seriesById(sc.season!.seriesId)!, full);
  check("GT Challenge with every car: GTE, LMP2 or GT1 Legends, then Hypercar", psf.next.map((s) => s.id).join() === "gte,lmp2,gt1Legends" && psf.top.map((s) => s.id).join() === "hypercar" && psf.between === 0, psf.next.map((s) => s.id).join());
}

// ---- Fixtures: the stored round scores
console.log("v1 saves: each round's score as stored");
const fixtures = ["preseason", "midseason", "choosing", "complete", "over", "scirocco-club-cup", "several"];
const runs: CareerRun[] = [];
for (const f of fixtures) {
  const save = parseCareerSave(JSON.parse(readFileSync(`scripts/verify/fixtures/career-v1/${f}.json`, "utf8")));
  check(`${f}: loads`, save.runs.length > 0);
  runs.push(...save.runs);
}
{
  let rounds = 0;
  let same = 0;
  let known = 0;
  let afterChange = 0;
  let unknownAfterChange = 0;
  const view = (r: RoundResult, race: RaceSettings, seriesId: string, scoring?: number) =>
    roundScoreView(r, { scoring, gridSize: race.gridSize, race, series: seriesById(seriesId)! });
  const visit = (r: RoundResult | null, race: RaceSettings, seriesId: string, scoring?: number) => {
    if (!r) return;
    rounds++;
    const v = view(r, race, seriesId, scoring);
    if (v.breakdown.mult === r.mult && v.breakdown.score === r.score && v.version === 1) same++;
    if (v.partsKnown && v.breakdown.multParts.reduce((a, p) => a + p.value, 0) === r.mult) known++;
    // The season's settings changed since: the stored numbers stand, the parts are no longer claimed
    const other: RaceSettings = { ...race, aiLevel: race.aiLevel === "low" ? "expert" : "low" };
    const w = view(r, other, seriesId, scoring);
    if (w.breakdown.mult === r.mult && w.breakdown.score === r.score) afterChange++;
    if (!w.partsKnown && w.breakdown.multParts.length === 0) unknownAfterChange++;
  };
  for (const run of runs) {
    if (run.season?.started) for (const r of run.season.rounds) visit(r, run.season.race, run.season.seriesId, run.season.scoring);
    for (const h of run.history) if (h.archive) for (const r of h.archive.rounds) visit(r, h.archive.race, h.seriesId, h.scoring);
  }
  check(`fixture rounds found (${rounds})`, rounds > 20, `${rounds}`);
  check("every round: version 1, the stored multiplier and score", same === rounds, `${same}/${rounds}`);
  check("rounds whose season settings stand: parts add up to the stored multiplier", known > 0 && known <= rounds, `${known}/${rounds}`);
  check("after the settings change: still the stored multiplier and score", afterChange === rounds, `${afterChange}/${rounds}`);
  check("after the settings change: no parts claimed", unknownAfterChange === rounds, `${unknownAfterChange}/${rounds}`);
  const sample = runs.find((r) => r.season?.started && r.season.rounds[0])!;
  const v = view(sample.season!.rounds[0]!, sample.season!.race, sample.season!.seriesId);
  check("version 1: six lines, max of laps completed 100", v.breakdown.lines.length === 6 && v.breakdown.lines.find((l) => l.id === "completed")?.max === 100);
  check("version 1: lines add up to what is multiplied", v.breakdown.lines.reduce((a, l) => a + l.points, 0) * v.breakdown.mult === v.breakdown.score, `${v.breakdown.total} x ${v.breakdown.mult} vs ${v.breakdown.score}`);
}

// ---- Version 2 rounds, built by hand
console.log("version 2 rounds");
const gt3 = seriesById("gt3_europe")!;
const raceV2: RaceSettings = { raceLength: "medium", aiLevel: "high", damage: "full", gridSize: 10, qualifying: 5 };
const v2Round = (p: Partial<RoundResult>, race: RaceSettings = raceV2, adaptiveSkill?: number): RoundResult => {
  const base: RoundResult = {
    trackId: "spielberg",
    laps: 20,
    position: 1,
    grid: 1,
    points: 25,
    lapsCompleted: 20,
    lapsLed: 18,
    fastestLap: true,
    penaltyS: 0,
    dnf: false,
    score: 0,
    mult: 0,
    lines: [],
    cleanLaps: 19,
    avgPos: 1.1,
    incidents: 0,
    realism: "full",
    retries: 0,
    ...p,
  };
  const b = raceScoreFor(2, base, { gridSize: race.gridSize, race: adaptiveSkill !== undefined ? { ...race, adaptive: true } : race, series: gt3, adaptiveSkill });
  return { ...base, score: b.score, mult: b.mult, ...(adaptiveSkill !== undefined ? { aiSkill: adaptiveSkill } : {}) };
};
{
  const ctx = (race: RaceSettings) => ({ scoring: 2, gridSize: race.gridSize, race, series: gt3 });
  const win = v2Round({});
  const vw = roundScoreView(win, ctx(raceV2));
  check("clean win: stored multiplier and score, parts known", vw.breakdown.mult === win.mult && vw.breakdown.score === win.score && vw.partsKnown && vw.version === 2);
  check("clean win: ten lines, four bonuses", vw.breakdown.lines.length === 10 && vw.breakdown.lines.filter((l) => l.kind === "bonus").length === 4);
  check("clean win: parts ai 20, length 2, damage 3, incidents 3, realism 2", vw.breakdown.multParts.map((p) => p.value).join() === "20,2,3,3,2", vw.breakdown.multParts.map((p) => p.value).join());
  const messy = v2Round({ position: 6, grid: 4, lapsLed: 0, fastestLap: false, cleanLaps: 11, avgPos: 5.4, incidents: 5, realism: "standard", retries: 2 });
  const vm = roundScoreView(messy, ctx(raceV2));
  check("messy race with 2 retries: retry factor 0.7225 shown, stored mult", vm.breakdown.retries === 2 && Math.abs(vm.breakdown.retryFactor - 0.7225) < 1e-9 && vm.breakdown.mult === messy.mult);
  check("messy race: incidents part 0, realism 1", vm.breakdown.multParts.find((p) => p.id === "incidents")?.value === 0 && vm.breakdown.multParts.find((p) => p.id === "realism")?.value === 1);
  const changed: RaceSettings = { ...raceV2, aiLevel: "low", damage: "off" };
  const vc = roundScoreView(messy, ctx(changed));
  check("settings changed after the round: stored mult and score stand", vc.breakdown.mult === messy.mult && vc.breakdown.score === messy.score);
  check("settings changed: only the round's own parts listed (incidents, realism)", !vc.partsKnown && vc.breakdown.multParts.map((p) => p.id).join() === "incidents,realism", vc.breakdown.multParts.map((p) => p.id).join());
  const adaptive = v2Round({ position: 3, grid: 2 }, raceV2, 91);
  const va = roundScoreView(adaptive, ctx({ ...raceV2, adaptive: true }));
  check("adaptive round: AI part from its own skill", va.partsKnown && va.breakdown.multParts.find((p) => p.id === "ai")?.value === adaptiveAiMultiplier(gt3, 91) && va.breakdown.adaptive);
  const va2 = roundScoreView(adaptive, ctx({ ...raceV2, aiLevel: "low", damage: "off" }));
  check("adaptive round, settings changed: its AI part still listed", !va2.partsKnown && va2.breakdown.multParts.some((p) => p.id === "ai") && va2.breakdown.mult === adaptive.mult);
  const dnf = v2Round({ dnf: true, position: 10, lapsCompleted: 7, lapsLed: 0, fastestLap: false, cleanLaps: 6, avgPos: 7, incidents: 2 });
  const vd = roundScoreView(dnf, ctx(raceV2));
  check("DNF: no finish line, no bonuses", vd.breakdown.lines.find((l) => l.id === "finish")?.points === 0 && vd.breakdown.bonuses === 0 && vd.breakdown.score === dnf.score);
  const noQuali = v2Round({ grid: 10 }, { ...raceV2, qualifying: 0 });
  const vq = roundScoreView(noQuali, ctx({ ...raceV2, qualifying: 0 }));
  check("no qualifying: the back of the grid scores 0 on the grid line, stored score stands", vq.breakdown.lines.find((l) => l.id === "grid")?.points === 0 && vq.breakdown.score === noQuali.score && vq.partsKnown);
  const stored = { ...v2Round({}), multParts: { ai: 20, length: 2, damage: 3, incidents: 3, realism: 2 } } as RoundResult;
  const vs = roundScoreView(stored, ctx({ ...raceV2, aiLevel: "low" }));
  check("a round that stores its parts: they are shown whatever the settings now", vs.partsKnown && vs.breakdown.multParts.length === 5);
}

// ---- The promotion fight and the player's numbers
console.log("promotion fight and season numbers");
{
  let run = newCareer("road", "clubCup_europe", build, 99)!;
  run = updateSeasonSettings(run, { length: "short" }, build);
  run = startSeason(run);
  const series = seriesById(run.season!.seriesId)!;
  check("before any round: not started, no place", promotionStatus(run.season!, series).state === "notStarted" && promotionStatus(run.season!, series).place === null);
  const race = (pos: number, grid: number) => {
    const plan = racePlan(run, lapLength, "YOU")!;
    const others = plan.drivers.map((d) => d.code);
    const results = [] as { code: string; isPlayer: boolean; position: number; gridPosition?: number; lapsCompleted: number }[];
    let k = 0;
    for (let p = 1; p <= others.length + 1; p++) results.push(p === pos ? { code: "YOU", isPlayer: true, position: p, gridPosition: grid, lapsCompleted: plan.laps } : { code: others[k++], isPlayer: false, position: p, lapsCompleted: plan.laps });
    run = recordRound(run, plan, { results, laps: plan.laps, lapsLed: pos === 1 ? 2 : 0 });
  };
  race(1, 2);
  const s1 = promotionStatus(run.season!, series);
  check("after a win: P1, on pace, a lead over P4 (25 - 12)", s1.state === "onPace" && s1.place === 1 && s1.gap === 25 - 12, JSON.stringify(s1));
  race(8, 7);
  const s2 = promotionStatus(run.season!, series);
  check("cut is the series' promotion places", s2.cut === promotionPlaces(series, run.season!.race.gridSize));
  const stats = playerSeasonStats(run.season!.rounds, run.season!.race.gridSize);
  check("avg start and finish", stats.avgStart === 4.5 && stats.avgFinish === 4.5, JSON.stringify(stats));
  check("laps led summed", stats.lapsLed === 2);
  check("v1 rounds: incidents and clean laps a dash (null), not 0", stats.incidents === null && stats.cleanLaps === null);
  const mixed = playerSeasonStats([v2Round({ incidents: 2, cleanLaps: 18 }), ...run.season!.rounds], 8);
  check("mixed rounds: incidents over the rounds that recorded them", mixed.incidents === 2 && mixed.incidentRounds === 1 && mixed.cleanLaps?.clean === 18);
  check("no rounds: averages null", playerSeasonStats([null, null], 8).avgStart === null);
}

// ---- Adaptive AI, multiplier preview, retries
console.log("adaptive AI, multiplier, retries");
{
  let run = newCareer("road", "clubCup_europe", build, 5)!;
  const series = seriesById(run.season!.seriesId)!;
  // The screens show the lib's own calibration (career-state.ts `seasonCalibration`, the hook's too)
  const cal = (s: SeasonState) => seasonCalibration(s)!;
  check("a new career has adaptive AI on", cal(run.season!).adaptive === true);
  const pre: SeasonState = { ...run.season!, race: { ...run.season!.race, adaptive: undefined } };
  check("a fixed level: calibration says off", cal(pre).adaptive === false);
  const { adaptiveSkill: _skill, ...preNoSkill } = pre;
  void _skill;
  const ad: SeasonState = { ...preNoSkill, race: { ...pre.race, adaptive: true, aiLevel: "medium" } };
  const a0 = cal(ad);
  check("no test day: start, at the series' Medium", a0.state === "start" && a0.skill === startingAdaptiveSkill(series) && a0.level === "medium", JSON.stringify(a0));
  const withBest: SeasonState = { ...ad, tests: [{ trackId: ad.settings.circuits[0], car: ad.settings.car, laps: 4, bestMs: 90000, targetMs: 89000 }] };
  check("a clean best lap (no count kept): almost", cal(withBest).state === "almost");
  const elsewhere: SeasonState = { ...ad, tests: [{ trackId: ad.settings.circuits[1], car: ad.settings.car, laps: 6, bestMs: 90000, targetMs: 89000, cleanLaps: 3 }] };
  check("clean laps on another circuit than round 1's: not counted (they don't calibrate)", cal(elsewhere).state === "start");
  const counted: SeasonState = { ...ad, tests: [{ trackId: ad.settings.circuits[0], car: ad.settings.car, laps: 6, bestMs: 90000, targetMs: 89000, cleanLaps: 3 }] };
  check("3 clean laps counted: ready", cal(counted).state === "ready");
  check("set skill read back", cal({ ...ad, adaptiveSkill: 84 }).skill === 84);
  const mpFixed = multiplierPreview(pre, series);
  check("pre-season, fixed: version 2 preview, ai from the level, up to +5", mpFixed.version === 2 && mpFixed.ai === raceMultiplierParts(pre.race).ai && mpFixed.upTo === 5);
  const mpAd = multiplierPreview({ ...ad, adaptiveSkill: series.skill + 7 }, series);
  check("adaptive at Expert's skill: capped at 23, under Expert's 26", mpAd.adaptive && mpAd.ai === 23 && mpAd.expertAi === 26);
  run = startSeason(updateRaceSettings(run, { adaptive: true }));
  check("a season started now is on version 2", run.season!.scoring === 2);
  // A season from before the version was stored
  const started: SeasonState = { ...run.season!, scoring: undefined };
  const mpV1 = multiplierPreview(started, series);
  check("a started season without a version: version 1, the fixed level scores even with adaptive on", mpV1.version === 1 && !mpV1.adaptive && mpV1.ai === raceMultiplierParts(started.race).ai && mpV1.upTo === 0);
}

// ---- The next race
console.log("the next race");
{
  let run = newCareer("road", "clubCup_americas", build, 1234)!;
  run = startSeason(run);
  const b = raceBriefing(run.season!, run, lapLength, () => false)!;
  const plan = racePlan(run, lapLength, "YOU")!;
  check("briefing: the race plan's circuit, laps and stops", b.trackId === plan.trackId && b.laps === plan.laps && b.stops === plan.pitStops, `${b.laps}/${plan.laps}`);
  check("briefing: standing start, the round's rounds", b.start === "standing" && b.rounds === run.season!.rounds.length && b.roundIndex === 0);
  check("briefing: the same weather every time", JSON.stringify(raceBriefing(run.season!, run, lapLength, () => false)) === JSON.stringify(b));
  check("briefing: a night circuit at night", raceBriefing(run.season!, run, lapLength, () => true)!.timeOfDay === "night");
  check("pre-season: no briefing", raceBriefing(newCareer("road", "clubCup_americas", build, 1)!.season!, run, lapLength, () => false) === null);
}

// ---- The hub, progress, ledger, keep racing, missing cars
console.log("hub, progress, ledger, keep racing");
{
  check("hub tabs: Careers then Past careers", careerHubTabs({ pastCount: 0 }).map((t) => t.id).join() === "careers,past");
  check("hub tabs are data (one list)", CAREER_HUB_TABS.length === 2);
  const complete = runs.find((r) => r.status === "complete")!;
  const over = runs.find((r) => r.status === "over")!;
  check("complete career: finished progress", runProgress(complete).phase === "finished");
  const ledger = careerLedger(complete.history);
  check("ledger: running total ends at the career score", ledger[ledger.length - 1].running === complete.score, `${ledger[ledger.length - 1].running} vs ${complete.score}`);
  const kr = keepRacingTarget(complete, build);
  const last = complete.history[complete.history.length - 1];
  check("keep racing: the last season's car on its last circuit raced", kr !== null && kr.car === last.car && kr.trackId === [...last.archive!.rounds].reverse().find(Boolean)!.trackId, JSON.stringify(kr));
  check("keep racing: none when the build lacks the car", keepRacingTarget(complete, { tracks, cars: new Set(["liana"]) }) === null);
  check("over career: finished progress", runProgress(over).phase === "finished");
  const mid = runs.find((r) => r.season?.started && r.season.rounds.some(Boolean))!;
  check("mid-season: racing progress with rounds raced", runProgress(mid).phase === "racing" && runProgress(mid).raced > 0);
  const choosing = runs.find((r) => r.status === "active" && !r.season && r.choices.length)!;
  check("between seasons: choosing", runProgress(choosing).phase === "choosing");
  check("season car in the build: drivable", driveBlockOf(mid, build) === null);
  check("season car this build lacks: named", driveBlockOf(mid, { tracks, cars: new Set(["bmw-m4-gt3"]) })?.car === mid.season!.settings.car);
}

console.log(failures ? `\n${failures} check(s) failed, ${passed} passed` : `\nall ${passed} checks passed`);
if (failures) process.exit(1);
