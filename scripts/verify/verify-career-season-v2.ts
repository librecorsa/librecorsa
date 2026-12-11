/**
 * Checks career v2 wired into the career's seasons (src/lib/career/career-state.ts, score-v2.ts, adaptive-ai.ts,
 * round-tally.ts, live-round.ts):
 *   - the scoring version is pinned per season: a season started on this build scores on version 2 from its first round
 *     to its last, one started before (a v1 save) stays on version 1 to its end and records rounds exactly as before;
 *   - a stored round's score and multiplier are never worked out again: its breakdown is read from what it stored,
 *     whatever the season's settings or adaptive AI do after it;
 *   - mulligans are counted on the round under way (each path that spends one) and stored with it, then cleared;
 *   - adaptive AI: on for a new career, the race-settings patch turns it on and off, its skill steps after each race
 *     within +3 / -2 and the series' range and holds within the deadband, the test day sets it before round 1 only,
 *     `aiLevel` always one an older build knows (the fixed level below the skill), seasons after inherit it;
 *   - the calibration state; why a career can't be driven;
 *   - the weather of rounds: unchanged for the series that existed, the new families by the table;
 *   - the round's tally (clean laps, running position, incidents, realism, pace) from race statuses, and from a headless
 *     AI race with a stand-in driver whose contacts race control judges; the pause menu's live panel;
 *   - saves with version 2 fields read back byte for byte;
 *   - rounds recorded on the game's path (components/career/career-record.ts) read back through the screens' view
 *     (career-view.ts `roundScoreView`, delegating to `roundBreakdown`): parts known, parts x retry factor = the stored
 *     multiplier, rounded lines x multiplier = the stored score; version 1 rounds keep version 1's lines;
 *   - Retry after a finished round (`retryRound`, version 2 only): the season as a restart in that race would have left
 *     it, the next result x0.85 a retry, adaptive AI back to the round's skill, the season's last round retried from
 *     the run before the season was filed, never on version 1, without a mulligan or for an older round;
 *   - adaptive AI's step from a race's statuses through the game's record path;
 *   - the clean-driving (incidents) part is 0 for a race without a clean lap.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-career-season-v2.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { AI_LEVELS, CAREER_SERIES, aiSkillFor, lapsFor, seriesById, type CareerContent } from "../../src/lib/career/ladder";
import {
  calibrateAfterRace,
  calibrateFromTestLaps,
  chooseSeries,
  driveBlockOf,
  endSeason,
  newCareer,
  nextRound,
  parseCareerSave,
  racePlan,
  recordRound,
  recordTestDay,
  retireFromRound,
  roundConditions,
  seasonCalibration,
  spendMulligan,
  startSeason,
  testTarget,
  updateRaceSettings,
  updateSeasonSettings,
  withRun,
  EMPTY_SAVE,
  type CareerRun,
  type RaceOutcome,
} from "../../src/lib/career/career-state";
import { raceScoreV2, retryFactor, roundBreakdown, scoringVersionOf } from "../../src/lib/career/score-v2";
import { calibrateFromRace, medianOf, withinDeadband } from "../../src/lib/career/adaptive-ai";
import { latestRecordedRound, markRoundStarted, retryRound, seasonStandings, type CareerRacePlan } from "../../src/lib/career/career-state";
import { outcomeOf, recordCareerOutcome, retryCareerRound, retryOfferOf } from "../../src/components/career/career-record";
import { roundScoreView } from "../../src/components/career/career-view";
import { combineCareers } from "../../src/lib/account/save-model";
import { rivalPace } from "../../src/lib/career/rivals";
import { ADAPTIVE_DEADBAND, fixedLevelFor, startingAdaptiveSkill } from "../../src/lib/career/adaptive-ai";
import { FIELD_SLOW_LAP, RoundTally } from "../../src/lib/career/round-tally";
import type { SimRealism } from "../../src/lib/sim/sim-realism";
import { liveRoundPanel } from "../../src/lib/career/live-round";
import { careerRng } from "../../src/lib/career/rivals";
import type { RaceStatus, RaceStandingEntry } from "../../src/types/f1";
import { runStandInRace } from "../ai/lib/stand-in-race";

let failures = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? "  ok  " : "FAIL  "}${name}${!ok && detail ? ` — ${detail}` : ""}`);
};
const section = (name: string) => console.log(`\n${name}`);

const allContent: CareerContent = {
  tracks: new Set(CAREER_SERIES.flatMap((s) => s.calendar)),
  cars: new Set(CAREER_SERIES.flatMap((s) => s.cars as string[])) as CareerContent["cars"],
};
const lapLen = () => 4000;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A round's outcome: the player at `place`, the field behind and ahead in grid order, with version 2's data */
function outcomeAt(run: CareerRun, place: number, v2: Partial<RaceOutcome> = {}, grid = place): { plan: CareerRacePlan; outcome: RaceOutcome } {
  const plan = racePlan(run, lapLen, "ZZZ")!;
  const results: RaceOutcome["results"] = [];
  let pos = 1;
  for (const d of plan.drivers) {
    if (pos === place) results.push({ code: "ZZZ", isPlayer: true, position: pos++, gridPosition: grid, lapsCompleted: plan.laps, bestLapMs: 90000 });
    results.push({ code: d.code, isPlayer: false, position: pos++, lapsCompleted: plan.laps, bestLapMs: 91000 + pos });
  }
  if (!results.some((r) => r.isPlayer)) results.push({ code: "ZZZ", isPlayer: true, position: pos, gridPosition: pos, lapsCompleted: plan.laps, bestLapMs: 95000 });
  return { plan, outcome: { results, laps: plan.laps, lapsLed: place === 1 ? plan.laps : 0, ...v2 } };
}

/** A round raced and recorded (career-state.ts `recordRound`) */
function race(run: CareerRun, place: number, v2: Partial<RaceOutcome> = {}, grid = place): CareerRun {
  const { plan, outcome } = outcomeAt(run, place, v2, grid);
  return recordRound(run, plan, outcome);
}

// ---- Version pinning
section("scoring version per season");
{
  let run = newCareer("road", "clubCup_europe", allContent, 11)!;
  check("pre-season: no version pinned yet", run.season!.scoring === undefined);
  run = startSeason(updateSeasonSettings(run, { length: "short" }, allContent));
  check("a season started on this build is on version 2", run.season!.scoring === 2 && scoringVersionOf(run.season) === 2);
  run = race(run, 2, { cleanLaps: 4, avgPos: 2.4, incidents: 1, realism: "standard" });
  const r0 = run.season!.rounds[0]!;
  check(
    "its round stores version 2's data, the multiplier's parts and the skill raced at (adaptive)",
    r0.cleanLaps === Math.min(4, r0.lapsCompleted) && r0.avgPos === 2.4 && r0.incidents === 1 && r0.realism === "standard" && r0.retries === 0 && typeof r0.aiSkill === "number" && r0.multParts !== undefined,
    JSON.stringify(r0)
  );
  const series = seriesById(run.season!.seriesId)!;
  const plan0Skill = r0.aiSkill!;
  const again = raceScoreV2(r0, { gridSize: run.season!.race.gridSize, race: run.season!.race, series, adaptiveSkill: plan0Skill });
  check("its score is version 2's", again.score === r0.score && again.mult === r0.mult, `${again.score} vs ${r0.score}`);
  while (nextRound(run.season!) !== null) run = race(run, 1, { cleanLaps: 3, incidents: 0 });
  const end = endSeason(run, allContent)!;
  check("every round of it on version 2, and its record says so", end.record.scoring === 2 && end.record.archive!.rounds.every((r) => r?.multParts !== undefined));
  check("the next season is pinned when it starts, not before", end.run.season === null || end.run.season.scoring === undefined);
}
{
  // The v1 fixture with a season under way: it finishes on version 1, rounds as an older build records them
  const save = parseCareerSave(JSON.parse(readFileSync("scripts/verify/fixtures/career-v1/midseason.json", "utf8")));
  let run = save.runs[0];
  check("a v1 season under way stays on version 1", scoringVersionOf(run.season) === 1);
  run = spendMulligan(run)!;
  check("…its mulligans are not counted on the round (version 1 has no retry factor)", run.season!.roundRetries === undefined);
  const before = JSON.stringify(run.season!.rounds.filter(Boolean));
  run = race(run, 1, { cleanLaps: 5, avgPos: 1, incidents: 0, realism: "full" });
  const r = run.season!.rounds.filter(Boolean).at(-1)!;
  check("…its new round keeps version 1's fields only", !("cleanLaps" in r) && !("multParts" in r) && !("retries" in r) && !("aiSkill" in r) && !("realism" in r));
  check("…and the rounds before are untouched", JSON.stringify(run.season!.rounds.filter(Boolean).slice(0, -1)) === before);
}

// ---- Stored rounds are never worked out again
section("objective targets fit the laps the season has");
{
  let found = false;
  for (let seed = 1; seed < 200 && !found; seed++) {
    const base = updateSeasonSettings(newCareer("road", "clubCup_europe", allContent, seed)!, { length: "short" }, allContent);
    const lead = (r: CareerRun) => r.season!.objectives.find((o) => o.kind === "leadTheCharge");
    const plain = startSeason(base);
    if (!lead(plain)) continue;
    found = true;
    const series = seriesById(base.season!.seriesId)!;
    const rounds = base.season!.settings.circuits.length;
    const fifth = (lapM: number) => Math.max(2, Math.round(rounds * lapsFor(series, base.season!.race.raceLength, lapM) * 0.2));
    const long = startSeason(base, () => 13600);
    const short = startSeason(base, () => 1400);
    check("without lap lengths: each round a mid-length lap, as before", lead(plain)!.target === fifth(4000));
    check("long laps: a fifth of the few laps they give", lead(long)!.target === fifth(13600) && lead(long)!.target <= lead(plain)!.target, `${lead(long)!.target} vs ${lead(plain)!.target}`);
    check("short laps: a fifth of the many", lead(short)!.target === fifth(1400) && lead(short)!.target >= lead(plain)!.target, `${lead(short)!.target} vs ${lead(plain)!.target}`);
    check("a lap that is not a length counts as mid-length", lead(startSeason(base, () => NaN))!.target === lead(plain)!.target && lead(startSeason(base, () => 0))!.target === lead(plain)!.target);
    const rest = (r: CareerRun) => JSON.stringify({ ...r.season, objectives: r.season!.objectives.map((o) => (o.kind === "leadTheCharge" ? o.kind : o)) });
    check("nothing else of the season moves with the lap lengths", rest(long) === rest(plain) && rest(short) === rest(plain));
  }
  check("a season that drew the laps-led objective was found", found);
}

section("a stored round's breakdown");
{
  let run = startSeason(updateSeasonSettings(newCareer("road", "touringCup_europe", allContent, 21) ?? newCareer("road", "clubCup_europe", allContent, 21)!, { length: "short" }, allContent));
  run = race(run, 3, { cleanLaps: 2, avgPos: 3.5, incidents: 3, realism: "casual" });
  const season = run.season!;
  const series = seriesById(season.seriesId)!;
  const r0 = season.rounds[0]!;
  const ctx = { version: 2, gridSize: season.race.gridSize, series, race: season.race };
  const b0 = roundBreakdown(r0, ctx);
  // The settings change and adaptive AI moves: the round's breakdown stays
  const plan = racePlan(run, lapLen, "ZZZ")!;
  let moved = updateRaceSettings(run, { damage: "full", raceLength: "long", qualifying: 0 });
  moved = calibrateAfterRace(moved, { ...plan, roundIndex: 0, aiSkill: r0.aiSkill!, adaptive: true }, { playerMedianMs: 85000, fieldMedianMs: 90000 });
  const b1 = roundBreakdown(moved.season!.rounds[0]!, { ...ctx, race: moved.season!.race });
  check("score and multiplier as stored, the parts it stored", b1.score === r0.score && b1.mult === r0.mult && same(b1.multParts, b0.multParts) && same(b1.lines, b0.lines));
  check("the stored parts add up to the multiplier (before mulligans)", Math.abs(b0.multBase - b0.multParts.reduce((a, p) => a + p.value, 0)) < 1e-9 && b0.mult === Math.round(b0.multBase * b0.retryFactor * 100) / 100);
  check("the round itself never changed", same(moved.season!.rounds[0], r0));
  check("the lines add up to what was multiplied", b0.total === b0.lines.reduce((a, l) => a + l.points, 0) && b0.score === Math.round(b0.total * b0.mult));
  // The grid line's qualifying flag is not stored: a round started from the back of the grid reads back the same
  // whether qualifying was on (qualified last) or off (the career's grid without it), whatever the settings now
  const gridSize = season.race.gridSize;
  for (const [was, now] of [[5, 0], [0, 5]] as const) {
    const before = updateRaceSettings(run, { qualifying: was });
    const raced = race(before, 3, { cleanLaps: 2, incidents: 0 }, gridSize);
    const r1 = raced.season!.rounds[1]!;
    const atRecord = roundBreakdown(r1, { ...ctx, race: before.season!.race });
    const later = roundBreakdown(r1, { ...ctx, race: { ...before.season!.race, qualifying: now } });
    check(
      `a round from the back of the grid, qualifying ${was ? "on" : "off"} then ${now ? "on" : "off"}: the same lines and total`,
      r1.grid === gridSize && same(later.lines, atRecord.lines) && later.total === atRecord.total && later.score === r1.score,
      `grid ${r1.grid} of ${gridSize}: ${JSON.stringify(atRecord.lines)} vs ${JSON.stringify(later.lines)}`
    );
  }
  // From further up (only with qualifying): read back with its grid line whatever the settings now
  const up = race(updateRaceSettings(run, { qualifying: 5 }), 3, { cleanLaps: 2, incidents: 0 }, 2);
  const r2 = up.season!.rounds[1]!;
  const upAt = roundBreakdown(r2, { ...ctx, race: { ...season.race, qualifying: 5 } });
  const upLater = roundBreakdown(r2, { ...ctx, race: { ...season.race, qualifying: 0 } });
  check("a round qualified P2, qualifying turned off after: the same lines and total", same(upLater.lines, upAt.lines) && upLater.total === upAt.total, `${JSON.stringify(upAt.lines)} vs ${JSON.stringify(upLater.lines)}`);
}

// ---- Mulligans on the round
section("mulligans counted on the round");
{
  let run = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", allContent, 31)!, { length: "short", mulligans: 4 }, allContent));
  run = spendMulligan(run)!;
  run = spendMulligan(run)!;
  check("two mulligans on the round under way: counted", run.season!.roundRetries === 2 && run.season!.mulligansUsed === 2);
  const plain = race(startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", allContent, 31)!, { length: "short", mulligans: 4 }, allContent)), 1, { cleanLaps: 4, incidents: 0 });
  run = race(run, 1, { cleanLaps: 4, incidents: 0 });
  const r = run.season!.rounds[0]!;
  check("stored as the round's retries, cleared from the season", r.retries === 2 && run.season!.roundRetries === undefined && !("roundRetries" in run.season!));
  check("…each one taking the multiplier x0.85", r.mult === Math.round(plain.season!.rounds[0]!.mult * 0.85 ** 2 * 100) / 100, `${r.mult} vs ${plain.season!.rounds[0]!.mult}`);
  check("the next round starts with none", run.season!.roundRetries === undefined && race(run, 1).season!.rounds[1]!.retries === 0);
  // A round left early: a mulligan (counted) or a retirement (stored with the ones spent before)
  let left = spendMulligan(run)!;
  const plan = racePlan(left, lapLen, "ZZZ")!;
  left = retireFromRound(left, plan);
  check("a retirement after a mulligan: the round stores it", left.season!.rounds[1]!.retries === 1 && left.season!.rounds[1]!.dnf && left.season!.roundRetries === undefined);
  // Six mulligans in a row: the floor
  let many = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", allContent, 32)!, { length: "short", mulligans: 6 }, allContent));
  for (let i = 0; i < 6; i++) many = spendMulligan(many)!;
  const floor = race(many, 1, { cleanLaps: 4, incidents: 0 }).season!.rounds[0]!;
  check("…down to 0.55 of the multiplier at most", floor.retries === 6 && floor.mult === Math.round(plain.season!.rounds[0]!.mult * 0.55 * 100) / 100);
}

// ---- Adaptive AI
section("adaptive AI");
{
  const club = seriesById("clubCup_europe")!;
  let run = newCareer("road", "clubCup_europe", allContent, 41)!;
  const legal = (r: CareerRun) => AI_LEVELS.includes(r.season!.race.aiLevel) && (!r.season!.race.adaptive || r.season!.race.aiLevel === fixedLevelFor(seriesById(r.season!.seriesId)!, r.season!.adaptiveSkill!));
  check("a new career: adaptive, at Medium's skill, aiLevel the fixed level below it", run.season!.race.adaptive === true && run.season!.adaptiveSkill === startingAdaptiveSkill(club) && legal(run));
  // The patch: a fixed level turns it off, adaptive on starts from the fixed level's skill or the season's own
  const fixed = updateRaceSettings(run, { aiLevel: "high" });
  check("picking a fixed level: adaptive off (the key gone), that level", !("adaptive" in fixed.season!.race) && fixed.season!.race.aiLevel === "high");
  const back = updateRaceSettings(fixed, { adaptive: true });
  check("adaptive on again: from the season's adaptive skill", back.season!.race.adaptive === true && back.season!.adaptiveSkill === run.season!.adaptiveSkill && legal(back));
  const { adaptiveSkill: _drop, ...noSkill } = fixed.season!;
  void _drop;
  const fresh = updateRaceSettings({ ...fixed, season: noSkill }, { adaptive: true });
  check("adaptive on with no skill yet: from the fixed level's (High)", fresh.season!.adaptiveSkill === aiSkillFor(club, "high") && fresh.season!.race.aiLevel === "high");
  const off = updateRaceSettings(run, { adaptive: false, aiLevel: "low" });
  check("adaptive off with a level named: that level", !off.season!.race.adaptive && off.season!.race.aiLevel === "low");
  check("another setting changed: adaptive stays", updateRaceSettings(run, { damage: "full" }).season!.race.adaptive === true);
  check("an aiLevel beside adaptive on is ignored", updateRaceSettings(run, { adaptive: true, aiLevel: "expert" }).season!.race.aiLevel === fixedLevelFor(club, run.season!.adaptiveSkill!));

  // The test day: before round 1, on round 1's circuit in the season's car
  const first = run.season!.settings.circuits[0];
  const car = run.season!.settings.car;
  const t = testTarget(run, 100000, 1)!;
  check("the test day's target is worked out at the field's skill", t.skill === run.season!.adaptiveSkill);
  const used = { trackId: first, car, targetMs: t.ms, targetSkill: t.skill, refBase: 1 };
  check("calibration state: no lap → start", seasonCalibration(run.season!)!.state === "start");
  const quick = recordTestDay(run, { trackId: first, car, laps: 1, bestMs: Math.round(t.ms * 0.97), targetMs: t.ms, cleanLaps: 1 });
  check("one clean lap → almost", seasonCalibration(quick.season!)!.state === "almost");
  const set = calibrateFromTestLaps(quick, used);
  check("a test day 3 % quicker than the target: the field's skill set higher, outright", set.season!.adaptiveSkill! > t.skill && legal(set), `${set.season!.adaptiveSkill} from ${t.skill}`);
  const onTarget = calibrateFromTestLaps(recordTestDay(run, { trackId: first, car, laps: 1, bestMs: Math.round(t.ms * (1 + ADAPTIVE_DEADBAND / 2)), targetMs: t.ms, cleanLaps: 1 }), used);
  check("…within the deadband of the target: its own skill", onTarget.season!.adaptiveSkill === t.skill);
  const three = recordTestDay(recordTestDay(quick, { trackId: first, car, laps: 1, bestMs: null, targetMs: t.ms, cleanLaps: 1 }), { trackId: first, car, laps: 1, bestMs: null, targetMs: t.ms, cleanLaps: 1 });
  check("three clean laps → ready", seasonCalibration(three.season!)!.state === "ready" && three.season!.tests![0].cleanLaps === 3);
  check("another circuit's test day moves nothing", calibrateFromTestLaps(quick, { ...used, trackId: "elsewhere" }) === quick);
  check("off adaptive AI it moves nothing", calibrateFromTestLaps(updateRaceSettings(quick, { aiLevel: "medium" }), used).season!.adaptiveSkill === quick.season!.adaptiveSkill);

  // A whole season: the skill follows a player a little quicker each round, never more than +3 / -2 a round
  // (from Medium: the test day above set it near the top of the range)
  run = startSeason(updateSeasonSettings(run, { length: "long" }, allContent));
  check("after a round is raced, the test day moves nothing", (() => {
    const raced = race(run, 2);
    return calibrateFromTestLaps(raced, used) === raced;
  })());
  const rng = careerRng(5);
  let steps = true;
  let deadband = true;
  let alwaysLegal = legal(run);
  const skills: number[] = [run.season!.adaptiveSkill!];
  const range = { min: aiSkillFor(club, "low"), max: aiSkillFor(club, "expert") };
  while (nextRound(run.season!) !== null) {
    const plan = racePlan(run, lapLen, "ZZZ")!;
    check(`round ${plan.roundIndex + 1}: planned at the season's adaptive skill`, plan.aiSkill === run.season!.adaptiveSkill && plan.adaptive === true);
    run = race(run, 1 + Math.floor(rng() * 4), { cleanLaps: 3, incidents: 0 });
    // The player 1 % quicker than the field, but within the deadband on every third round
    const within = plan.roundIndex % 3 === 2;
    const ratio = within ? 1 - ADAPTIVE_DEADBAND * 0.6 : 0.99;
    const was = run.season!.adaptiveSkill!;
    run = calibrateAfterRace(run, plan, { playerMedianMs: 90000 * ratio, fieldMedianMs: 90000 });
    const now = run.season!.adaptiveSkill!;
    if (now - was > 3 || was - now > 2 || now < range.min || now > range.max) steps = false;
    if (within && now !== was) deadband = false;
    if (!legal(run)) alwaysLegal = false;
    skills.push(now);
  }
  check("a season: +3 / -2 a round at most, within the series' range", steps, skills.join(" "));
  check("…nothing within the deadband", deadband, skills.join(" "));
  check("…aiLevel always a level an older build knows, the one below the skill", alwaysLegal);
  check("…the skill climbed for a player 1 % quicker", skills.at(-1)! > skills[0], skills.join(" "));
  check("…stored with each round raced", run.season!.rounds.every((r, i) => r!.aiSkill === skills[i]));
  // The next seasons: the same series again keeps the skill; a promotion starts the next series at its own start
  const end = endSeason(run, allContent)!;
  if (end.outcome === "retry") check("a season raced again keeps its adaptive skill", end.run.season!.adaptiveSkill === skills.at(-1) && legal(end.run));
  const promoted = end.outcome === "promoted" ? end.run : null;
  if (promoted && promoted.choices.length) {
    const nextRun = promoted.season ?? null;
    void nextRun;
    const chosen = (chooseFirst(promoted));
    const ns = seriesById(chosen.season!.seriesId)!;
    check("the next series: adaptive inherited, from its own start", chosen.season!.race.adaptive === true && chosen.season!.adaptiveSkill === startingAdaptiveSkill(ns) && legal(chosen));
  }
  // An existing career on fixed levels stays fixed through its seasons
  let fixedRun = startSeason(updateSeasonSettings(updateRaceSettings(newCareer("road", "clubCup_europe", allContent, 43)!, { aiLevel: "expert" }), { length: "short" }, allContent));
  while (nextRound(fixedRun.season!) !== null) fixedRun = race(fixedRun, 1);
  const fixedEnd = endSeason(fixedRun, allContent)!;
  const fixedNext = fixedEnd.run.season ?? chooseFirst(fixedEnd.run).season!;
  check("a career on a fixed level: its next season stays fixed", !fixedNext.race.adaptive && fixedNext.race.aiLevel === "expert" && fixedNext.adaptiveSkill === undefined);
}

function chooseFirst(run: CareerRun): CareerRun {
  return chooseSeries(run, run.choices[0], allContent);
}

// ---- Why a career can't be driven
section("a career this build can't drive");
{
  const run = newCareer("road", "clubCup_europe", allContent, 51)!;
  check("its car is in the build: nothing in the way", driveBlockOf(run, allContent) === null);
  const without: CareerContent = { tracks: allContent.tracks, cars: new Set([...allContent.cars].filter((c) => c !== run.season!.settings.car)) as CareerContent["cars"] };
  const block = driveBlockOf(run, without);
  check("its car missing: the reason and the car", block?.reason === "carMissing" && block.car === run.season!.settings.car);
}

// ---- Weather
section("round conditions");
{
  // The rule before career v2, for the series that existed then: their rounds' weather must not move
  const OLD_WET = new Set(["gt3", "endurance", "grandPrix", "touringCup"]);
  const oldConditions = (seed: number, history: number, seriesId: string, i: number) => {
    const rng = careerRng(seed ^ (history * 7349) ^ ((i + 1) * 1597) ^ (seriesId.length * 31));
    const all = OLD_WET.has(seriesById(seriesId)!.family);
    const w = rng();
    return all && w < 0.12 ? "light_rain" : w < (all ? 0.3 : 0.15) ? "overcast" : "clear";
  };
  const OLD_FAMILIES = new Set(["clubCup", "coupeCup", "touringCup", "classicGt", "protoCup", "gt3", "endurance", "grandPrix", "procar", "group4", "canAm"]);
  let unchanged = true;
  const wetSeen = new Map<string, boolean>();
  for (const s of CAREER_SERIES) {
    for (let seed = 1; seed < 120; seed++)
      for (let i = 0; i < 6; i++) {
        const c = roundConditions({ seed, history: [] }, s.id, i, false);
        if (OLD_FAMILIES.has(s.family) && c.weather !== oldConditions(seed, 0, s.id, i)) unchanged = false;
        if (c.weather === "light_rain") wetSeen.set(s.family, true);
      }
  }
  check("the series that existed: the same weather in every round as before", unchanged);
  const WET = ["formulaClassic", "formula25", "formula26", "gtChallenge", "gt4Cup", "gte", "hypercar", "lmp2", "protoSprint", "stockCup"];
  const DRY = ["formulaStudent", "gt1Legends"];
  check("new all-weather families get wet rounds", WET.every((f) => wetSeen.get(f)), WET.filter((f) => !wetSeen.get(f)).join(", "));
  check("new dry families never do", DRY.every((f) => !wetSeen.get(f)), DRY.filter((f) => wetSeen.get(f)).join(", "));
}

// ---- The round's tally from race statuses
section("the round's tally");
const row = (code: string, isPlayer: boolean, lap: number, lastLapMs: number | null, extra: Partial<RaceStandingEntry> = {}): RaceStandingEntry =>
  ({ driverCode: code, teamColorHex: "#fff", isPlayer, lap, gapToLeaderS: 0, bestLapMs: null, lastLapMs, ...extra }) as RaceStandingEntry;
{
  const tally = new RoundTally();
  const laps = 5;
  const status = (phase: RaceStatus["phase"], lap: number, position: number, rows: RaceStandingEntry[], extra: Partial<RaceStatus> = {}): RaceStatus =>
    ({ phase, lightsOn: 0, position, fieldSize: 3, lap, totalLaps: laps, standings: rows, ...extra }) as RaceStatus;
  tally.observe(status("lights", 1, 3, [row("", true, 1, null), row("AAA", false, 1, null), row("BBB", false, 1, null)]), "full", laps);
  // Lap 1 → 2: P2; lap 2 → 3: P1 (led), AAA in the pits on lap 3; realism lowered to standard on lap 3; VSC on lap 4
  tally.observe(status("racing", 1, 3, [row("", true, 1, null), row("AAA", false, 1, null), row("BBB", false, 1, null)]), "full", laps);
  tally.observe(status("racing", 2, 2, [row("AAA", false, 2, 95000), row("", true, 2, 96000), row("BBB", false, 2, 97000)]), "full", laps);
  tally.observe(status("racing", 3, 1, [row("", true, 3, 90000), row("AAA", false, 3, 91000, { inPit: true }), row("BBB", false, 3, 92000)]), "standard", laps);
  tally.observe(status("racing", 4, 1, [row("", true, 4, 89000), row("AAA", false, 4, 99000), row("BBB", false, 4, 93000)], { vsc: { phase: "deployed", deltaS: 0, graceS: 0, speedKmh: 80 } }), "full", laps);
  tally.observe(status("racing", 5, 2, [row("AAA", false, 5, 94000), row("", true, 5, 120000), row("BBB", false, 5, 94500, { retired: true })]), "full", laps);
  const final = status("finished", 5, 2, [row("AAA", false, 5, 93500, { finished: true }), row("", true, 5, 91500, { finished: true }), row("BBB", false, 5, 94500, { retired: true })], {
    results: [
      { position: 1, driverCode: "AAA", isPlayer: false, lapsCompleted: 5, bestLapMs: 91000, dnf: false } as never,
      { position: 2, driverCode: "ZZZ", isPlayer: true, lapsCompleted: 5, bestLapMs: 89000, dnf: false } as never,
      { position: 3, driverCode: "BBB", isPlayer: false, lapsCompleted: 4, bestLapMs: 92000, dnf: true } as never,
    ],
    resultsFinal: true,
    playerCalls: [
      { lap: 2, reason: "contact_warning" },
      { lap: 5, reason: "yellow_overtake" },
      { lap: 5, reason: "pit_stop_missed" },
    ],
    qualifying: [
      { code: "AAA", isPlayer: false, lapMs: 88000 },
      { code: "ZZZ", isPlayer: true, lapMs: 87500 },
      { code: "BBB", isPlayer: false, lapMs: 89000 },
    ],
  });
  tally.observe(final, "full", laps);
  const res = tally.result(final, { strikes: [4], offs: [4, 3] }, 0.995);
  check("laps led: the laps the player led as they ended", res.lapsLed === 2, String(res.lapsLed));
  check("running position: the mean of each lap's end (2, 1, 1, 2, 2)", Math.abs((res.avgPos ?? 0) - 1.6) < 1e-9, String(res.avgPos));
  check("clean laps: lap 1 and 5 (2 a contact warning, 3 an excursion, 4 a strike)", res.cleanLaps === 2, String(res.cleanLaps));
  check("incidents: the strike, the warning, the pass under yellow (not the stop missed)", res.incidents === 3, String(res.incidents));
  check("realism: the lowest in force", res.realism === "standard");
  // Player laps 2..5: 90000 (lap 2, its lap 2 spoiled? no: dirty by the warning), 89000 (3: an excursion), 120000 (4: a strike + VSC), 91500 (5): only lap 5 is clean
  check("the player's pace: clean laps from lap 2 only (lap 5's)", res.pace.playerMedianMs === 91500, String(res.pace.playerMedianMs));
  // AAA: 91000 (lap 2), 99000 (3: pits), 94000 (4: VSC), 93500 (5); BBB retired: out
  check("the field's pace: laps out of the pits, off the VSC, cars still racing", res.pace.fieldMedianMs === (91000 + 93500) / 2, String(res.pace.fieldMedianMs));
  const auto = tally.result(final, { strikes: [4], offs: [4, 3], autopilot: [5] }, 0.995);
  check("a lap the autopilot drove some of: not clean, not the player's pace, no incident", auto.cleanLaps === 1 && auto.incidents === 3 && auto.pace.playerMedianMs === null, JSON.stringify(auto));
  const so = tally.live(final, { strikes: [4], offs: [4, 3] });
  check("the pause menu's count: the same clean laps and incidents as the result", so.cleanLaps === res.cleanLaps && so.incidents === res.incidents && so.lapsDone === 5, JSON.stringify(so));
  check("qualifying's laps and base passed on", res.pace.playerQualifyingMs === 87500 && res.pace.fieldQualifyingMedianMs === 88500 && res.pace.qualifyingRefBase === 0.995);
  // The same race recorded: version 2's fields as the tally gave them
  let run = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", allContent, 61)!, { length: "short" }, allContent));
  run = race(run, 2, { cleanLaps: res.cleanLaps, avgPos: res.avgPos!, incidents: res.incidents, realism: res.realism! });
  const r = run.season!.rounds[0]!;
  check("recorded with the round", r.cleanLaps === 2 && r.avgPos === 1.6 && r.incidents === 3 && r.realism === "standard");
  // A restart: a new tally starts from nothing
  const restart = new RoundTally();
  check("a restart's tally starts over", restart.lapsLed === 0 && restart.lapsDone === 0 && restart.result(undefined, { strikes: [], offs: [] }).incidents === 0);
  // A status of the race before a restart, seen after the tally started over, is put back by the lights
  const stale = new RoundTally();
  stale.observe(status("racing", 4, 1, [row("", true, 4, 90000)]), "full", laps);
  stale.observe(status("lights", 1, 3, [row("", true, 1, null)]), "full", laps);
  stale.observe(status("racing", 1, 1, [row("", true, 1, null)]), "full", laps);
  stale.observe(status("racing", 2, 1, [row("", true, 2, 90000)]), "full", laps);
  check("the lights put a stale race's laps back: lap 1 of the new race is counted", stale.lapsLed === 1 && stale.lapsDone === 1, `${stale.lapsLed} led, ${stale.lapsDone} done`);
  // A DNF: no place for the lap not finished
  const dnf = new RoundTally();
  dnf.observe(status("racing", 1, 1, [row("", true, 1, null)]), "full", laps);
  dnf.observe(status("racing", 2, 1, [row("", true, 2, 90000)]), "full", laps);
  const out = status("finished", 2, 3, [row("", true, 2, 90000, { retired: true })], { results: [{ position: 3, driverCode: "ZZZ", isPlayer: true, lapsCompleted: 1, bestLapMs: 90000, dnf: true } as never] });
  dnf.observe(out, "full", laps);
  const dres = dnf.result(out, { strikes: [], offs: [] });
  check("a retirement: places and clean laps of the laps completed only", dres.avgPos === 1 && dres.cleanLaps === 1 && dres.lapsCompleted === 1);
  // Lapped on the autopilot (3 laps, the player's 2): the flag shows the player on lap 3 with lap 2's time again, then
  // finished; no lap of the player's own, so no pace (seen in the game: a lapped all-autopilot round moved the skill)
  const lapped = new RoundTally();
  const lap3 = 3;
  const lst = (phase: RaceStatus["phase"], lap: number, rows: RaceStandingEntry[], extra: Partial<RaceStatus> = {}): RaceStatus =>
    ({ phase, lightsOn: 0, position: 2, fieldSize: 2, lap, totalLaps: lap3, standings: rows, ...extra }) as RaceStatus;
  lapped.observe(lst("racing", 1, [row("AAA", false, 1, null), row("", true, 1, null)]), "full", lap3);
  lapped.observe(lst("racing", 1, [row("AAA", false, 2, 90000), row("", true, 1, null)]), "full", lap3);
  lapped.observe(lst("racing", 2, [row("AAA", false, 3, 90500), row("", true, 2, 110000)]), "full", lap3);
  const lappedResults = {
    results: [
      { position: 1, driverCode: "AAA", isPlayer: false, lapsCompleted: 3, bestLapMs: 90000, dnf: false } as never,
      { position: 2, driverCode: "ZZZ", isPlayer: true, lapsCompleted: 2, bestLapMs: 110000, dnf: false } as never,
    ],
  };
  lapped.observe(lst("racing", 2, [row("AAA", false, 3, 91000, { finished: true }), row("", true, 2, 110000)]), "full", lap3);
  lapped.observe(lst("finished", 3, [row("AAA", false, 3, 91000, { finished: true }), row("", true, 3, 111000)], lappedResults), "full", lap3);
  const lappedEnd = lst("finished", 3, [row("AAA", false, 3, 91000, { finished: true }), row("", true, 3, 111000, { finished: true })], { ...lappedResults, resultsFinal: true });
  lapped.observe(lappedEnd, "full", lap3);
  const lres = lapped.result(lappedEnd, { strikes: [], offs: [], autopilot: [1, 2] });
  check(
    "lapped on the autopilot: no clean lap, no pace of the player's (the flag's lap past the classified ones left out)",
    lres.lapsCompleted === 2 && lres.cleanLaps === 0 && lres.pace.playerMedianMs === null && lres.pace.fieldMedianMs !== null,
    JSON.stringify(lres.pace)
  );
}

// ---- The pause menu's panel
section("the live panel");
{
  let run = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", allContent, 71)!, { length: "short", mulligans: 3 }, allContent));
  run = race(run, 5);
  const plan = racePlan(run, lapLen, "ZZZ")!;
  const order = [{ code: "ZZZ", isPlayer: true }, ...plan.drivers.map((d) => ({ code: d.code, isPlayer: false }))];
  const live = { order, grid: 4, position: 1, laps: plan.laps, lapsDone: 2, lapsLed: 2, fastestLap: true, penaltyS: 0, stopsRequired: 1, stopsMade: 0, cleanLaps: 1, incidents: 2 };
  const panel = liveRoundPanel(run, plan, live)!;
  check("its round and the season's rounds", panel.roundIndex === 1 && panel.rounds === run.season!.rounds.length);
  check("three objectives, each with this race's number and the season's", panel.objectives.length === 3 && panel.objectives.every((o) => o.season !== undefined));
  // P5 then leading now: 10 + 25 = 35 points; anyone else at most 25 + 18
  check("the championship as it stands with this race's order", panel.promotion.standing >= 1 && panel.promotion.points === 10 + 25 && panel.promotion.places >= 1, JSON.stringify(panel.promotion));
  check("the stops", panel.stops?.required === 1 && panel.stops.made === 0);
  check("the season itself is untouched", run.season!.rounds[1] === null);
  check("version 2: clean laps of the laps done and incidents so far", panel.driving?.cleanLaps === 1 && panel.driving.lapsDone === 2 && panel.driving.incidents === 2);
  const { scoring: _v, ...v1Season } = run.season!;
  void _v;
  check("version 1: no clean-driving row (it scores by penalties)", liveRoundPanel({ ...run, season: v1Season }, plan, live)?.driving === null);
}

// ---- Saves with version 2's fields read back byte for byte
section("saves");
{
  let run = startSeason(updateSeasonSettings(newCareer("formula", "formulaStudent", allContent, 81)!, { length: "short" }, allContent));
  run = spendMulligan(run)!;
  run = race(run, 1, { cleanLaps: 3, avgPos: 1.33, incidents: 0, realism: "full" });
  run = spendMulligan(run)!;
  const text = JSON.stringify(withRun(EMPTY_SAVE, run));
  check("a version 2 save (adaptive, rounds with their fields, a mulligan on the round) reads back byte for byte", JSON.stringify(parseCareerSave(JSON.parse(text))) === text);
  // Every v1 fixture still reads back as it is (no field added on load)
  for (const name of ["preseason", "midseason", "choosing", "complete", "over", "several"]) {
    const t = readFileSync(`scripts/verify/fixtures/career-v1/${name}.json`, "utf8");
    check(`v1 ${name}: no version 2 field added on load`, JSON.stringify(parseCareerSave(JSON.parse(t))) === t);
  }
}

// ---- Rounds recorded on the game's path, read back as the screens read them
section("a recorded round through the screens' view");
const r2 = (x: number) => Math.round(x * 100) / 100;
/** The screens' view of a stored round: parts known, parts x retry factor = the stored multiplier, rounded lines x multiplier = the stored score */
function readsBack(name: string, run: CareerRun, idx: number) {
  const season = run.season!;
  const round = season.rounds[idx]!;
  const v = roundScoreView(round, { scoring: season.scoring, gridSize: season.race.gridSize, race: season.race, series: seriesById(season.seriesId)! });
  const b = v.breakdown;
  const sum = r2(b.multParts.reduce((a, p) => a + p.value, 0));
  const lines = b.lines.reduce((a, l) => a + l.points, 0);
  check(`${name}: parts known, all five`, v.partsKnown && b.multParts.length === 5, JSON.stringify(b.multParts));
  check(`${name}: parts x retry factor = the stored multiplier`, r2(sum * retryFactor(round.retries)) === round.mult && b.mult === round.mult, `${sum} x ${retryFactor(round.retries)} vs ${round.mult}`);
  check(`${name}: rounded lines x multiplier = the stored score`, Math.round(lines * round.mult) === round.score && b.score === round.score, `${lines} x ${round.mult} vs ${round.score}`);
  return v;
}
{
  const content = allContent;
  // Adaptive (a new career's default), its skill stepped after the round, the settings changed after it
  let run = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", content, 91)!, { length: "medium", mulligans: 3 }, content));
  check("the season: version 2, adaptive", run.season!.scoring === 2 && run.season!.race.adaptive === true);
  let o = outcomeAt(run, 2, { cleanLaps: 3, avgPos: 2.5, incidents: 1, realism: "full" }, 3);
  const a = recordCareerOutcome(run, o.plan, o.outcome, { playerMedianMs: 90000, fieldMedianMs: 92000 }, content)!;
  run = a.run;
  const ra = run.season!.rounds[0]!;
  check("adaptive round: stores its skill, and adaptive AI stepped after it", typeof ra.aiSkill === "number" && run.season!.adaptiveSkill !== ra.aiSkill, `${ra.aiSkill} -> ${run.season!.adaptiveSkill}`);
  const summary = a.summaries[0];
  check("its summary tells the step", summary.kind === "race" && summary.adaptive?.from === ra.aiSkill && summary.adaptive?.to === run.season!.adaptiveSkill);
  run = updateRaceSettings(run, { aiLevel: "low", damage: "off", raceLength: "full" });
  const va = readsBack("adaptive round, settings changed after", run, 0);
  check("…its AI part is its own skill's, flagged adaptive", va.breakdown.adaptive && va.breakdown.multParts[0].value === ra.multParts!.ai);
  // A round with a retry: a restart during the race, as the game spends one
  run = updateRaceSettings(run, { adaptive: true, damage: "reduced", raceLength: "short" });
  run = spendMulligan(markRoundStarted(run, 1))!;
  o = outcomeAt(run, 4, { cleanLaps: 2, avgPos: 4.2, incidents: 3, realism: "standard" }, 5);
  run = recordCareerOutcome(run, o.plan, o.outcome, null, content)!.run;
  check("a round with a retry stores it", run.season!.rounds[1]!.retries === 1);
  readsBack("a round with a retry", run, 1);
  // A round without qualifying: the career's grid is the back of it
  run = updateRaceSettings(run, { qualifying: 0 });
  const gridSize = run.season!.race.gridSize;
  o = outcomeAt(run, 3, { cleanLaps: 4, avgPos: 3.1, incidents: 0, realism: "full" }, gridSize);
  run = recordCareerOutcome(run, o.plan, o.outcome, null, content)!.run;
  const vq = readsBack("a round without qualifying", run, 2);
  check("…its grid line scores 0", vq.breakdown.lines.find((l) => l.id === "grid")?.points === 0);
  run = updateRaceSettings(run, { qualifying: 10 });
  readsBack("a round without qualifying, qualifying turned on after", run, 2);
  // Version 1 rounds keep version 1's lines
  const v1 = parseCareerSave(JSON.parse(readFileSync("scripts/verify/fixtures/career-v1/midseason.json", "utf8"))).runs[0];
  const used = spendMulligan(v1)!;
  const o1 = outcomeAt(used, 2, { cleanLaps: 5, incidents: 0, realism: "full" });
  const v1run = recordCareerOutcome(used, o1.plan, o1.outcome, null, content)!.run;
  const i1 = o1.plan.roundIndex;
  const r1 = v1run.season!.rounds[i1]!;
  const v1v = roundScoreView(r1, { scoring: v1run.season!.scoring, gridSize: v1run.season!.race.gridSize, race: v1run.season!.race, series: seriesById(v1run.season!.seriesId)! });
  check("a version 1 round: version 1's six lines, its stored multiplier and score", v1v.version === 1 && v1v.breakdown.lines.length === 6 && v1v.breakdown.lines.some((l) => l.id === "clean") && v1v.breakdown.mult === r1.mult && v1v.breakdown.score === r1.score);
  check("…parts known while the settings stand, lines x multiplier = score", v1v.partsKnown && v1v.breakdown.lines.reduce((x, l) => x + l.points, 0) * r1.mult === r1.score);
}

// ---- Clean driving (incidents) part
section("the clean-driving part");
{
  let run = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", allContent, 95)!, { length: "short" }, allContent));
  const plain = race(run, 3, { cleanLaps: 3, incidents: 0, realism: "full" }).season!.rounds[0]!;
  const none = race(run, 3, { cleanLaps: 0, incidents: 0, realism: "full" }).season!.rounds[0]!;
  check("no incident with clean laps: the part is 3", plain.multParts!.incidents === 3);
  check("no clean lap (an autopilot race): the part is 0, whatever the incidents", none.multParts!.incidents === 0 && none.mult === r2(plain.mult - 3), `${none.multParts!.incidents}, ${none.mult} vs ${plain.mult}`);
  const unknown = race(run, 3, { incidents: 0, realism: "full" }).season!.rounds[0]!;
  check("clean laps not recorded: the part by the incidents (as before)", unknown.multParts!.incidents === 3);
  run = race(run, 3, { cleanLaps: 0, incidents: 0, realism: "full" });
  readsBack("a race without a clean lap", run, 0);
}

// ---- Retry after a finished round
section("retry after a finished round");
const canon = (x: unknown): string =>
  JSON.stringify(x, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([p], [q]) => p.localeCompare(q))) : v));
{
  const content = allContent;
  let run = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", content, 101)!, { length: "medium", mulligans: 3 }, content));
  // Round 1 raced, then round 2 under way, raced and recorded with adaptive AI stepping after it
  run = recordCareerOutcome(run, outcomeAt(run, 2).plan, outcomeAt(run, 2, { cleanLaps: 4, incidents: 0, realism: "full" }).outcome, null, content)!.run;
  const pre = markRoundStarted(run, 1);
  const o = outcomeAt(pre, 3, { cleanLaps: 3, avgPos: 3.4, incidents: 1, realism: "full" }, 4);
  const done = recordCareerOutcome(pre, o.plan, o.outcome, { playerMedianMs: 90000, fieldMedianMs: 93000 }, content)!;
  const recorded = done.run;
  const round = recorded.season!.rounds[1]!;
  check("the round recorded, adaptive AI stepped after it", round.retries === 0 && recorded.season!.adaptiveSkill !== round.aiSkill);
  const offer = retryOfferOf(done.summaries[0], recorded, done.retryBase);
  check("offered on the race-done card: 3 mulligans left, x0.85", offer !== null && offer.left === 3 && offer.retries === 0 && offer.factorAfter === 0.85, JSON.stringify(offer));
  const retried = retryCareerRound(done.summaries[0], recorded, done.retryBase)!;
  check("retried: the round gone, a mulligan spent, counted on the round", retried.season!.rounds[1] === null && retried.season!.mulligansUsed === 1 && retried.season!.roundRetries === 1);
  check("…the same season as a restart in that race would have left (a state every build writes)", canon(retried.season) === canon(spendMulligan(pre)!.season), `${canon(retried.season)}\n${canon(spendMulligan(pre)!.season)}`);
  check("…standings and points as if the round was never raced", same(seasonStandings(retried.season!), seasonStandings(run.season!)) && retried.score === run.score);
  check("…adaptive AI back to the skill the round was raced at, aiLevel the level below it", retried.season!.adaptiveSkill === round.aiSkill && retried.season!.race.aiLevel === fixedLevelFor(seriesById(retried.season!.seriesId)!, round.aiSkill!));
  check("…later than the copy it replaces (the cloud merge keeps it)", retried.updatedAt > recorded.updatedAt);
  const merged = (a: CareerRun, b: CareerRun) => JSON.parse(combineCareers(JSON.stringify(withRun(EMPTY_SAVE, a)), JSON.stringify(withRun(EMPTY_SAVE, b)))).runs[0] as CareerRun;
  check("…the cloud merge keeps the retried copy, both orders", same(merged(recorded, retried), retried) && same(merged(retried, recorded), retried));
  const text = JSON.stringify(withRun(EMPTY_SAVE, retried));
  check("…its save reads back byte for byte", JSON.stringify(parseCareerSave(JSON.parse(text))) === text);
  // Raced again: the next result stores the retry, its multiplier x0.85
  const again = recordCareerOutcome(retried, outcomeAt(retried, 3).plan, outcomeAt(retried, 3, { cleanLaps: 3, avgPos: 3.4, incidents: 1, realism: "full" }, 4).outcome, null, content)!;
  const r1 = again.run.season!.rounds[1]!;
  const base = r2(Object.values(round.multParts!).reduce((x, y) => x + y, 0));
  check("the next result stores retries 1 and its multiplier x0.85", r1.retries === 1 && r1.mult === r2(base * 0.85) && same(r1.multParts, round.multParts), `${r1.mult} vs ${base}`);
  const twice = retryCareerRound(again.summaries[0], again.run, again.retryBase)!;
  const third = recordCareerOutcome(twice, outcomeAt(twice, 3).plan, outcomeAt(twice, 3, { cleanLaps: 3, avgPos: 3.4, incidents: 1, realism: "full" }, 4).outcome, null, content)!;
  const r2nd = third.run.season!.rounds[1]!;
  check("two retries: x0.7225", r2nd.retries === 2 && r2nd.mult === r2(base * 0.7225) && third.run.season!.mulligansUsed === 2, `${r2nd.mult}`);
  readsBack("a round retried twice", third.run, 1);
  // Not for an older round
  const next = recordCareerOutcome(third.run, outcomeAt(third.run, 1).plan, outcomeAt(third.run, 1, { cleanLaps: 4, incidents: 0 }).outcome, null, content)!;
  check("not for an older round", retryOfferOf(third.summaries[0], next.run, null) === null && retryCareerRound(third.summaries[0], next.run, null) === null);
  check("…the latest is offered", retryOfferOf(next.summaries[0], next.run, next.retryBase)?.roundIndex === latestRecordedRound(next.run.season!));
  // No mulligan left
  const spent = { ...next.run, season: { ...next.run.season!, mulligansUsed: next.run.season!.settings.mulligans } };
  check("no mulligan left: shown, not allowed", retryOfferOf(next.summaries[0], spent, null)?.left === 0 && retryRound(spent) === null && retryCareerRound(next.summaries[0], spent, null) === null);
  // A round under way: no retry of the round before it
  check("a round under way: no retry", retryRound(markRoundStarted(next.run, nextRound(next.run.season!) ?? 0)) === null || nextRound(next.run.season!) === null);
}
{
  // Version 1: never retried after the flag
  const v1 = parseCareerSave(JSON.parse(readFileSync("scripts/verify/fixtures/career-v1/midseason.json", "utf8"))).runs[0];
  const used = spendMulligan(v1)!;
  const o = outcomeAt(used, 2);
  const done = recordCareerOutcome(used, o.plan, o.outcome, null, allContent)!;
  check("version 1 season: no retry offered, none done", retryOfferOf(done.summaries[0], done.run, done.retryBase) === null && retryRound(done.run) === null);
  for (const name of ["preseason", "midseason", "choosing", "complete", "over", "several"]) {
    const t = readFileSync(`scripts/verify/fixtures/career-v1/${name}.json`, "utf8");
    const save = parseCareerSave(JSON.parse(t));
    check(`v1 ${name}: retry refused on every career, the save byte for byte`, save.runs.every((r) => retryRound(r) === null) && JSON.stringify(save) === t);
  }
}
{
  // The season's last round: the season is filed at once, as before; its retry comes from the run before that
  const content = allContent;
  let run = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", content, 111)!, { length: "short", mulligans: 2 }, content));
  while (run.season!.rounds.filter((r) => r === null).length > 1) run = race(run, 2, { cleanLaps: 4, incidents: 0, realism: "full" });
  const pre = markRoundStarted(run, nextRound(run.season!)!);
  const o = outcomeAt(pre, 1, { cleanLaps: 4, incidents: 0, realism: "full" });
  const done = recordCareerOutcome(pre, o.plan, o.outcome, { playerMedianMs: 90000, fieldMedianMs: 91000 }, content)!;
  check("the last round files the season at once (as before)", done.run.season === null || done.run.season.attempt > 1 || done.run.history.length === pre.history.length + 1);
  check("…race and season summaries, a retry base kept", done.summaries.map((x) => x.kind).join() === "race,season" && done.retryBase !== null);
  check("…the saved run never holds a season with every round recorded and no end", !done.run.season || nextRound(done.run.season) !== null || !done.run.season.started);
  const offer = retryOfferOf(done.summaries[0], done.run, done.retryBase);
  check("offered on its race-done card", offer?.left === 2 && offer.roundIndex === o.plan.roundIndex);
  const back = retryCareerRound(done.summaries[0], done.run, done.retryBase)!;
  check("retried: the season under way again, the round not recorded, history and score as before", back.season?.seriesId === pre.season!.seriesId && back.season!.rounds[o.plan.roundIndex] === null && back.history.length === pre.history.length && back.score === pre.score);
  check("…as a restart in that race would have left it", canon(back.season) === canon(spendMulligan(pre)!.season));
  check("…later than the filed copy", back.updatedAt > done.run.updatedAt);
  const merged = JSON.parse(combineCareers(JSON.stringify(withRun(EMPTY_SAVE, done.run)), JSON.stringify(withRun(EMPTY_SAVE, back)))).runs[0];
  check("…the cloud merge keeps it over the filed copy", same(merged, back));
  // The saved run moved on (another device, a change): the base no longer stands
  const moved = { ...done.run, updatedAt: done.run.updatedAt + 5 };
  check("the saved run changed since: no retry from the base", retryOfferOf(done.summaries[0], moved, done.retryBase) === null && retryCareerRound(done.summaries[0], moved, done.retryBase) === null);
}

// ---- Adaptive AI's step from a race's statuses, through the game's record path
section("adaptive AI from a race, through the record path");
{
  const content = allContent;
  const LAPS = 8;
  /** A race of statuses: the player laps at `playerMs`, the field at its own (a spread around `fieldMs`); P3 throughout */
  const raceOf = (run: CareerRun, playerMs: number, fieldMs: number) => {
    const plan = racePlan(run, lapLen, "ZZZ")!;
    const codes = plan.drivers.map((d) => d.code);
    const tally = new RoundTally();
    const rowsAt = (lap: number, finished: boolean) => [
      ...codes.slice(0, 2).map((c, i) => row(c, false, lap, lap > 1 ? fieldMs + i * 150 : null, finished ? { finished: true } : {})),
      row("", true, lap, lap > 1 ? playerMs : null, finished ? { finished: true } : {}),
      ...codes.slice(2).map((c, i) => row(c, false, lap, lap > 1 ? fieldMs + (i + 2) * 150 : null, finished ? { finished: true } : {})),
    ];
    const st = (phase: RaceStatus["phase"], lap: number, extra: Partial<RaceStatus> = {}): RaceStatus =>
      ({ phase, lightsOn: 0, position: 3, fieldSize: codes.length + 1, lap, totalLaps: LAPS, standings: rowsAt(lap, phase === "finished"), ...extra }) as RaceStatus;
    tally.observe(st("lights", 1), "full", LAPS);
    for (let lap = 1; lap <= LAPS; lap++) tally.observe(st("racing", lap), "full", LAPS);
    const order = [codes[0], codes[1], "ZZZ", ...codes.slice(2)];
    const final = st("finished", LAPS, {
      resultsFinal: true,
      results: order.map((c, i) => ({ position: i + 1, driverCode: c, isPlayer: c === "ZZZ", lapsCompleted: LAPS, gridPosition: i + 1, bestLapMs: c === "ZZZ" ? playerMs : fieldMs, dnf: false })) as never,
    });
    tally.observe(final, "full", LAPS);
    const res = tally.result(final, { strikes: [], offs: [] });
    return { plan, final, res };
  };
  const fieldOwn = (run: CareerRun) => medianOf(run.season!.grid.map((id) => rivalPace(run.rivals.find((r) => r.id === id)!)))!;
  let run = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", content, 121)!, { length: "medium" }, content));
  const series = seriesById(run.season!.seriesId)!;
  for (const [name, playerMs, fieldMs, want] of [
    ["the player 2 % quicker than the field: +3", 88200, 90000, 3],
    ["the player 1.5 % slower: -2", 91350, 90000, -2],
    ["within the deadband (0.2 %): no step", 90180, 90000, 0],
  ] as const) {
    const skill = run.season!.adaptiveSkill!;
    const { plan, final, res } = raceOf(run, playerMs, fieldMs);
    const done = recordCareerOutcome(run, plan, outcomeOf(plan, final, res, "full"), res.pace, content)!;
    const expect = calibrateFromRace(series, { skill, fieldOwnPace: fieldOwn(run), ...res.pace }).skill;
    const now = done.run.season!.adaptiveSkill!;
    check(`${name} (saved ${skill} -> ${now})`, now - skill === want && now === expect && res.pace.playerMedianMs === playerMs, `${skill} -> ${now}, expected ${expect}, pace ${JSON.stringify(res.pace)}`);
    check(`…the round stores the skill it was raced at, the summary the step`, done.run.season!.rounds[plan.roundIndex]!.aiSkill === skill && done.summaries[0].kind === "race" && done.summaries[0].adaptive?.to === now);
    run = done.run;
  }
  // The autopilot drove every lap: no lap of the player's to compare, no step and no step said
  {
    const fresh = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", content, 131)!, { length: "medium" }, content));
    const skill = fresh.season!.adaptiveSkill!;
    run = fresh;
    const { plan, final, res } = raceOf(run, 88200, 90000);
    const done = recordCareerOutcome(run, plan, outcomeOf(plan, final, res, "full"), { ...res.pace, playerMedianMs: null }, content)!;
    check("a race with no lap of the player's: the skill stays, the race-done card says nothing of it", done.run.season!.adaptiveSkill === skill && done.summaries[0].kind === "race" && done.summaries[0].adaptive === undefined);
  }
}

// ---- Realism over qualifying and the race (review 1, finding 6)
section("realism: the lowest from the start of qualifying to the flag");
{
  const LAPS = 4;
  let run = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", allContent, 141)!, { length: "short" }, allContent));
  const plan = racePlan(run, lapLen, "ZZZ")!;
  const codes = plan.drivers.map((d) => d.code);
  const rowsAt = (lap: number, finished: boolean) => [
    row("", true, lap, lap > 1 ? 90000 : null, finished ? { finished: true } : {}),
    ...codes.map((c, i) => row(c, false, lap, lap > 1 ? 91000 + i * 100 : null, finished ? { finished: true } : {})),
  ];
  const st = (phase: RaceStatus["phase"], lap: number, extra: Partial<RaceStatus> = {}): RaceStatus =>
    ({ phase, lightsOn: 0, position: 1, fieldSize: codes.length + 1, lap, totalLaps: LAPS, standings: rowsAt(lap, phase === "finished"), ...extra }) as RaceStatus;
  const final = st("finished", LAPS, {
    resultsFinal: true,
    results: ["ZZZ", ...codes].map((c, i) => ({ position: i + 1, driverCode: c, isPlayer: c === "ZZZ", lapsCompleted: LAPS, gridPosition: i + 1, bestLapMs: 90000, dnf: false })) as never,
  });
  /**
   * The round as the career hook (useCareerDrive.ts) drives its tally: the level at the round's start, each session
   * update with it (qualifying is a practice session: no race status yet), the race's statuses once it runs
   */
  const drive = (qualifying: SimRealism[], racing: SimRealism, tally = new RoundTally()) => {
    tally.noteRealism(qualifying[0]);
    for (const level of qualifying) tally.update(undefined, level, LAPS);
    tally.update(st("lights", 1), racing, LAPS);
    for (let lap = 1; lap <= LAPS; lap++) tally.update(st("racing", lap), racing, LAPS);
    tally.update(final, racing, LAPS);
    return tally;
  };
  const casualQuali = drive(["casual", "casual", "full"], "full").result(final, { strikes: [], offs: [] });
  check("qualified on Casual, raced on Full: the round's realism is Casual", casualQuali.realism === "casual", String(casualQuali.realism));
  const allFull = drive(["full", "full"], "full").result(final, { strikes: [], offs: [] });
  check("Full from qualifying to the flag: Full", allFull.realism === "full", String(allFull.realism));
  const lowered = drive(["full"], "full");
  lowered.noteRealism("casual");
  check("lowered after the flag: not counted", lowered.result(final, { strikes: [], offs: [] }).realism === "full");
  // A restart (a mulligan) keeps qualifying's grid: the level noted since qualifying stays with the new tally
  const before = new RoundTally();
  before.noteRealism("casual");
  before.update(undefined, "full", LAPS);
  const restarted = RoundTally.restartedFrom(before);
  check("a restart's tally starts over but keeps the realism noted since qualifying", restarted.lapsLed === 0 && restarted.lapsDone === 0 && restarted.realism === "casual");
  // The same round through the game's record path: stored Casual, the realism part of the multiplier 0
  const tally = drive(["casual", "full"], "full");
  const res = tally.result(final, { strikes: [], offs: [] });
  const done = recordCareerOutcome(run, plan, outcomeOf(plan, final, res, "full"), res.pace, allContent)!;
  run = done.run;
  const r = run.season!.rounds[0]!;
  check("recorded through the record path: realism Casual, its multiplier part 0", r.realism === "casual" && r.multParts?.realism === 0, JSON.stringify({ realism: r.realism, parts: r.multParts }));
}

// ---- The field's pace leaves out each car's slow laps (review 1, finding 8)
section("adaptive AI: the field's pace without its slow laps");
{
  const LAPS = 12;
  let run = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", allContent, 151)!, { length: "medium" }, allContent));
  const series = seriesById(run.season!.seriesId)!;
  const plan = racePlan(run, lapLen, "ZZZ")!;
  const codes = plan.drivers.map((d) => d.code);
  // Each AI car: eight laps spread around its pace and three spins (laps 3/6/9, one lap later per car), out of laps 2-12
  const NORMAL = [89100, 89400, 89700, 90000, 90300, 90600, 90900, 91200];
  const lapOf = (car: number, lap: number): number => {
    const spins = [3, 6, 9].map((l) => l + (car % 3));
    if (spins.includes(lap)) return 110000;
    const normalLaps = Array.from({ length: LAPS - 1 }, (_, k) => k + 2).filter((l) => !spins.includes(l));
    return NORMAL[normalLaps.indexOf(lap)];
  };
  // The steady player: every lap at the field's median of its own laps
  const PLAYER = (NORMAL[3] + NORMAL[4]) / 2;
  const rowsAt = (lap: number, finished: boolean) => [
    row("", true, lap, lap > 1 ? PLAYER : null, finished ? { finished: true } : {}),
    ...codes.map((c, i) => row(c, false, lap, lap > 1 ? lapOf(i, lap - 1) : null, finished ? { finished: true } : {})),
  ];
  const st = (phase: RaceStatus["phase"], lap: number, rows: RaceStandingEntry[], extra: Partial<RaceStatus> = {}): RaceStatus =>
    ({ phase, lightsOn: 0, position: 1, fieldSize: codes.length + 1, lap, totalLaps: LAPS, standings: rows, ...extra }) as RaceStatus;
  const tally = new RoundTally();
  tally.observe(st("lights", 1, rowsAt(1, false)), "full", LAPS);
  for (let lap = 1; lap <= LAPS; lap++) tally.observe(st("racing", lap, rowsAt(lap, false)), "full", LAPS);
  const finishRows = [row("", true, LAPS, PLAYER, { finished: true }), ...codes.map((c, i) => row(c, false, LAPS, lapOf(i, LAPS), { finished: true }))];
  const final = st("finished", LAPS, finishRows, {
    resultsFinal: true,
    results: ["ZZZ", ...codes].map((c, i) => ({ position: i + 1, driverCode: c, isPlayer: c === "ZZZ", lapsCompleted: LAPS, gridPosition: i + 1, bestLapMs: 89100, dnf: false })) as never,
  });
  tally.observe(final, "full", LAPS);
  const res = tally.result(final, { strikes: [], offs: [] });
  // Every lap the field ran (laps 2-12), spins and all: the median the rule before took
  const allLaps = codes.flatMap((_, i) => Array.from({ length: LAPS - 1 }, (_, k) => lapOf(i, k + 2)));
  const withSpins = medianOf(allLaps)!;
  check("the field's pace leaves the spins out (each car's laps over 107 % of its own median)", res.pace.fieldMedianMs === PLAYER && FIELD_SLOW_LAP === 1.07, `${res.pace.fieldMedianMs} vs ${PLAYER}`);
  check("…with them in, the field would read slower than the steady player beyond the deadband", !withinDeadband(PLAYER, withSpins) && withSpins > PLAYER, `${withSpins} vs ${PLAYER}`);
  const skill = run.season!.adaptiveSkill!;
  const done = recordCareerOutcome(run, plan, outcomeOf(plan, final, res, "full"), res.pace, allContent)!;
  run = done.run;
  check("a field with spins no longer raises a steady player's skill", run.season!.adaptiveSkill === skill, `${skill} -> ${run.season!.adaptiveSkill}`);
  const fieldOwnPace = medianOf(done.run.season!.grid.map((id) => rivalPace(done.run.rivals.find((r) => r.id === id)!)))!;
  const before = calibrateFromRace(series, { skill, fieldOwnPace, ...res.pace, fieldMedianMs: withSpins }).skill;
  check("…where the rule before would have raised it", before > skill, `${skill} -> ${before}`);
}

// ---- A headless AI race: race control's calls on the stand-in by lap, read by the tally
section("a headless race");
(() => {
  const TRACK = "vir_patriot";
  if (!existsSync(`public/tracks/${TRACK}/track_data.json`)) {
    console.log(`SKIP: the headless race needs public/tracks/${TRACK} (hosted content)`);
    return;
  }
  const tally = new RoundTally();
  let last: RaceStatus | undefined;
  let sampleS = 0;
  let collisions = 0;
  let warnings = 0;
  let calls: { lap: number; reason: string }[] = [];
  const LAPS = 3;
  // Stand-in races rarely make contact (a few in two dozen races), so race control's calls are also made on purpose:
  // a pit-lane speeding call on lap 2, a pass under yellow on lap 3, through the path a page's own calls take
  const made = new Set<number>();
  const result = runStandInRace({ trackId: TRACK, car: "liana", seed: 7, laps: LAPS, aiCars: 5, standIn: "weave", playerGrid: "middle" }, (field, t) => {
    if (t - sampleS < 0.2 && field.phase !== "finished") return;
    sampleS = t;
    last = field.status();
    if (last.phase === "racing" && last.lap >= 2 && !made.has(2)) {
      made.add(2);
      field.penalisePlayer(5, "pit_speeding", "verify");
    }
    if (last.phase === "racing" && last.lap >= 3 && !made.has(3)) {
      made.add(3);
      field.penalisePlayer(5, "yellow_overtake", "verify");
    }
    tally.observe(last, "full", LAPS);
    collisions = field.raceControl.playerCollisions;
    warnings = field.raceControl.playerContactWarnings;
    calls = field.raceControl.playerCalls.map((c) => ({ ...c }));
  });
  const res = tally.result(last, { strikes: [], offs: [] });
  console.log(`  (race: finished ${result.finished}, ${result.vsStandIn.events} contacts with the stand-in, calls ${JSON.stringify(calls)})`);
  check("race control's calls on the player come with the status, by lap", same(last?.playerCalls ?? [], calls));
  check("…every contact charged to the player is one", calls.filter((c) => c.reason === "collision").length === collisions && calls.filter((c) => c.reason === "contact_warning").length === warnings);
  check("…each on a lap of the race", calls.every((c) => c.lap >= 1 && c.lap <= LAPS));
  check(
    "the calls made on purpose, on the laps they were made",
    calls.some((c) => c.reason === "pit_speeding" && c.lap === 2) && calls.some((c) => c.reason === "yellow_overtake" && c.lap === 3),
    JSON.stringify(calls)
  );
  check("a speeding call spoils its lap, a pass under yellow does not", res.cleanLaps <= res.lapsCompleted - 1 && (res.lapsCompleted < 3 || res.cleanLaps >= res.lapsCompleted - 1 - collisions - warnings), `${res.cleanLaps} of ${res.lapsCompleted}`);
  check("the tally's incidents count them", res.incidents === calls.filter((c) => c.reason !== "pit_stop_missed" && c.reason !== "compound_rule_missed").length);
  const me = last?.results?.find((r) => r.isPlayer);
  check("laps completed as classified, clean laps no more than those", res.lapsCompleted === (me?.lapsCompleted ?? 0) && res.cleanLaps <= res.lapsCompleted);
  check("the running position within the field", res.avgPos === null || (res.avgPos >= 1 && res.avgPos <= (last?.fieldSize ?? 6)), String(res.avgPos));
  check("the field's pace from its race laps", res.pace.fieldMedianMs !== null && res.pace.fieldMedianMs > 20000 && res.pace.fieldMedianMs < 400000, String(res.pace.fieldMedianMs));
})();

console.log(failures ? `\n${failures} check(s) failed, ${passed} passed` : `\nall ${passed} checks passed`);
if (failures) process.exit(1);
