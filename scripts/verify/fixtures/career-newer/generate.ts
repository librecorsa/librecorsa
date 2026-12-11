/**
 * Career saves written by the career code with the Formula and Sports Car ladders (and the Stock Cup), for the suites
 * of builds that cannot read every career in them (verify-career-keep-unread.ts on main). Each JSON file is exactly the
 * text the game stores. The clock is fixed, so a run gives the same files.
 *
 *   npx tsx scripts/verify/fixtures/career-newer/generate.ts
 *
 * Generated once on feat/career-v2 and copied to the branches that read them. Never regenerate them on a build that
 * cannot write these careers.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CarId } from "../../../../src/lib/cars/car-registry";
import { CAREER_SERIES, startingSeries, type CareerContent } from "../../../../src/lib/career/ladder";
import {
  chooseSeries,
  markRoundStarted,
  newCareer,
  nextRound,
  racePlan,
  recordTestDay,
  startSeason,
  updateRaceSettings,
  updateSeasonSettings,
  withRun,
  EMPTY_SAVE,
  type CareerRun,
  type CareerSave,
  type RaceOutcome,
} from "../../../../src/lib/career/career-state";
import { recordCareerOutcome } from "../../../../src/components/career/career-record";

// A fixed clock: one second a step from 1 Dec 2026
let clock = Date.UTC(2026, 11, 1);
Date.now = () => (clock += 1000);

const content: CareerContent = {
  tracks: new Set(CAREER_SERIES.flatMap((s) => s.calendar)),
  cars: new Set(CAREER_SERIES.flatMap((s) => s.cars) as CarId[]),
};
const lapLen = () => 4000;

/** The next round raced with the player at `place` in a full field, recorded as the game records it */
function race(run: CareerRun, place: number): CareerRun {
  const plan = racePlan(run, lapLen, "ZZZ");
  if (!plan) throw new Error(`no round to race in ${run.season?.seriesId}`);
  const started = markRoundStarted(run, plan.roundIndex);
  const results: RaceOutcome["results"] = [];
  let pos = 1;
  for (const d of plan.drivers) {
    if (pos === place) results.push({ code: "ZZZ", isPlayer: true, position: pos++, gridPosition: place, lapsCompleted: plan.laps, bestLapMs: 90000 });
    results.push({ code: d.code, isPlayer: false, position: pos++, gridPosition: pos, lapsCompleted: plan.laps, bestLapMs: 91000 + pos * 10 });
  }
  if (place >= pos) results.push({ code: "ZZZ", isPlayer: true, position: pos, gridPosition: pos, lapsCompleted: plan.laps, bestLapMs: 90000 });
  const outcome: RaceOutcome = { results, laps: plan.laps, lapsLed: place === 1 ? 3 : 0, cleanLaps: plan.laps - 1, avgPos: place + 0.4, incidents: 1, realism: "full" };
  const done = recordCareerOutcome(started, plan, outcome, { playerMedianMs: 90000, fieldMedianMs: 90400 }, content);
  if (!done) throw new Error("round not recorded");
  return done.run;
}

/** Every round of the season raced at `place` (the season filed after its last) */
function raceSeason(run: CareerRun, place: number): CareerRun {
  let r = run;
  while (r.season && r.season.started && nextRound(r.season) !== null) r = race(r, place);
  return r;
}

const first = (d: "road" | "historic" | "formula" | "sportsCar") => startingSeries(d, content)[0].id;

// A Formula career: a test day, two rounds raced
let formula = newCareer("formula", first("formula"), content, 1101)!;
formula = startSeason(updateSeasonSettings(formula, { length: "medium", mulligans: 2 }, content));
formula = recordTestDay(formula, { trackId: formula.season!.settings.circuits[0], car: formula.season!.settings.car, laps: 6, bestMs: 92500, targetMs: 92000 });
formula = race(race(formula, 2), 1);

// A Sports Car career: race settings changed, one round raced
let sports = newCareer("sportsCar", first("sportsCar"), content, 2202)!;
sports = updateRaceSettings(sports, { raceLength: "medium", damage: "full" });
sports = race(startSeason(sports), 4);

// A road career promoted from the Club Cup into the Stock Cup, its first round there raced
let stock = newCareer("road", "clubCup_europe", content, 3303)!;
stock = updateSeasonSettings(stock, { length: "short" }, content);
stock = raceSeason(startSeason(stock), 1);
if (!stock.choices.includes("stockCup")) throw new Error(`Stock Cup not offered: ${stock.choices.join(",")}`);
stock = chooseSeries(stock, "stockCup", content);
if (stock.season?.seriesId !== "stockCup") throw new Error("Stock Cup not chosen");
stock = race(startSeason(stock), 3);

// An ordinary road career mid-season and a historic one in pre-season, written by the same code
let road = newCareer("road", "coupeCup_americas", content, 4404)!;
road = race(race(startSeason(road), 5), 2);
const historic = newCareer("historic", first("historic"), content, 5505)!;

const save = (runs: CareerRun[], activeId: string | null, removed?: string[]): CareerSave => {
  let s: CareerSave = EMPTY_SAVE;
  for (const r of runs) s = withRun(s, r);
  return { ...s, activeId, ...(removed ? { removed } : {}) };
};

const files: Record<string, CareerSave> = {
  "formula.json": save([formula], formula.id),
  "sports-car.json": save([sports], sports.id),
  "stock-cup.json": save([stock], stock.id),
  // Interleaved: a newer career first, readable ones between
  "mixed.json": save([formula, road, stock, historic, sports], road.id),
  "active-newer.json": save([road, sports, historic], sports.id),
  // The Formula career deleted on another device while this copy still held it
  "removed-newer.json": save([formula, road, sports], road.id, [formula.id]),
};

const dir = __dirname;
for (const [name, s] of Object.entries(files)) {
  writeFileSync(join(dir, name), JSON.stringify(s));
  console.log(`${name}: ${s.runs.map((r) => `${r.discipline}:${r.season?.seriesId ?? "-"}`).join(" ")} active ${s.activeId}`);
}
