/**
 * The kit page's career states (/kit/career?state=<id>), each built from the career's own functions
 * (src/lib/career/) as the game would build it: no hand-written saves except the version 1 ones, which are the real
 * saves kept in scripts/verify/fixtures/career-v1/. Rounds are recorded on the game's own path
 * (components/career/career-record.ts `recordCareerOutcome`: the round, adaptive AI's step, the summaries, the season
 * filed), mulligans spent on a round as a restart spends them, and the race-done summaries and Retry are the game's.
 */
import { anyCarById, type CarId } from "@/lib/cars/car-registry";
import { AI_LEVELS, CAREER_SERIES, startingSeries, seriesById, type AiLevel, type CareerContent, type CareerDisciplineId } from "@/lib/career/ladder";
import {
  EMPTY_SAVE,
  chooseSeries,
  endSeason,
  markRoundStarted,
  newCareer,
  nextRound,
  parseCareerSave,
  racePlan,
  spendMulligan,
  startSeason,
  updateRaceSettings,
  updateSeasonSettings,
  withRun,
  type CareerRun,
  type CareerSave,
  type RaceOutcome,
  type RacePace,
  type SeasonEnd,
  type TestDayResult,
} from "@/lib/career/career-state";
import { aiSkillFor } from "@/lib/career/ladder";
import { fixedLevelFor } from "@/lib/career/adaptive-ai";
import { recordCareerOutcome, type RecordedRound, type RetryBase } from "@/components/career/career-record";
import { getTrackInfo } from "@/lib/track-registry";
import type { CareerScreenProps, CareerSummary } from "@/components/career/career-screen-types";
import v1Preseason from "../../../../scripts/verify/fixtures/career-v1/preseason.json";
import v1Midseason from "../../../../scripts/verify/fixtures/career-v1/midseason.json";
import v1Choosing from "../../../../scripts/verify/fixtures/career-v1/choosing.json";
import v1Complete from "../../../../scripts/verify/fixtures/career-v1/complete.json";
import v1Over from "../../../../scripts/verify/fixtures/career-v1/over.json";
import v1Scirocco from "../../../../scripts/verify/fixtures/career-v1/scirocco-club-cup.json";
import v1Several from "../../../../scripts/verify/fixtures/career-v1/several.json";

export const PLAYER_CODE = "YAL";
export const PLAYER_NAME = "Alex Yalcin";

/** The cars the ladders listed before the game had them (once ladder.ts `UpcomingCarId`): the kit still shows a build without them */
const UPCOMING = new Set(["mx5-gt4", "copa-montana", "ligier-jsp4", "cat04", "lc-gt3", "oreca-07", "vanwall-680", "porsche-911-rsr", "ferrari-488-gte", "aston-vantage-gte", "nissan-gtr-gt1"]);

/** Every ladder circuit, and the ladder's cars: as a build before those cars had them, or all of them */
function kitContent(full: boolean): CareerContent {
  const tracks = new Set<string>();
  const cars = new Set<string>();
  for (const s of CAREER_SERIES) {
    for (const t of s.calendar) tracks.add(t);
    for (const c of s.cars) if (full || (!UPCOMING.has(c) && anyCarById(c as CarId))) cars.add(c);
  }
  return { tracks, cars };
}
export const BUILD = kitContent(false);
export const FULL = kitContent(true);

const lapLengthM = (trackId: string) => getTrackInfo(trackId)?.lengthM || 4000;

export interface KitState {
  save: CareerSave;
  content: CareerContent;
  summaries: CareerSummary[];
  unfinished: { runId: string } | null;
  view: NonNullable<CareerScreenProps["initialView"]>;
  /** After a season's last round: where its Retry starts from (the game keeps it in memory the same way) */
  retryBase?: RetryBase | null;
  /** The game just refused a drive of the open career (its car is not in this build) */
  refused?: true;
  /** What the state shows, for the kit's index */
  note: string;
}

// ---- Racing a season

interface Finish {
  pos: number;
  grid?: number;
  led?: number;
  fastest?: boolean;
  penaltyS?: number;
  dnf?: boolean;
  /** Version 2 fields (the round becomes a version 2 round with them); `clean`: the share of laps completed clean */
  v2?: { clean?: number; avgPos?: number; incidents?: number; realism?: "casual" | "standard" | "full"; retries?: number };
}

function outcomeFor(plan: NonNullable<ReturnType<typeof racePlan>>, f: Finish): RaceOutcome {
  const others = plan.drivers.map((d) => d.code);
  const pos = Math.max(1, Math.min(others.length + 1, f.dnf ? others.length + 1 : f.pos));
  const order: { code: string; isPlayer: boolean }[] = [];
  let ai = 0;
  for (let p = 1; p <= others.length + 1; p++) order.push(p === pos ? { code: PLAYER_CODE, isPlayer: true } : { code: others[ai++], isPlayer: false });
  return {
    laps: plan.laps,
    lapsLed: Math.min(plan.laps, f.led ?? 0),
    results: order.map((e, i) => ({
      code: e.code,
      isPlayer: e.isPlayer,
      position: i + 1,
      gridPosition: e.isPlayer ? (f.grid ?? pos) : ((i + 2) % (others.length + 1)) + 1,
      lapsCompleted: e.isPlayer && f.dnf ? Math.floor(plan.laps / 2) : plan.laps,
      bestLapMs: e.isPlayer && f.fastest ? 88_420 : 89_100 + i * 310,
      penaltyS: e.isPlayer ? (f.penaltyS ?? 0) : 0,
      dnf: e.isPlayer && f.dnf ? true : undefined,
    })),
  };
}

/**
 * Records the next round as the game does (`recordCareerOutcome`), with the version 2 fields of `v2` in its outcome (a
 * version 1 season stores none of them). Its `retries` are spent as restarts during the race; `pace`, adaptive AI's step
 */
function record(run: CareerRun, f: Finish, pace: RacePace | null = null, content = BUILD): RecordedRound | null {
  const plan = racePlan(run, lapLengthM, PLAYER_CODE);
  if (!plan) return null;
  let r = run;
  for (let i = 0; i < (f.v2?.retries ?? 0); i++) r = spendMulligan(markRoundStarted(r, plan.roundIndex)) ?? r;
  const outcome = outcomeFor(plan, f);
  if (f.v2) {
    const me = outcome.results.find((x) => x.isPlayer);
    const done = me?.lapsCompleted ?? plan.laps;
    outcome.cleanLaps = Math.round((f.v2.clean ?? 1) * done);
    outcome.avgPos = f.v2.avgPos ?? me?.position;
    outcome.incidents = f.v2.incidents ?? 0;
    outcome.realism = f.v2.realism ?? "standard";
  }
  return recordCareerOutcome(r, plan, outcome, pace, content);
}

const race = (run: CareerRun, f: Finish, content = BUILD): CareerRun => record(run, f, null, content)?.run ?? run;

/** Races every round left (positions in turn); the last one files the season, as the game files it (career-record.ts) */
function finish(run: CareerRun, content: CareerContent, positions: readonly number[], v2 = false): SeasonEnd {
  let cur = run;
  let i = 0;
  while (cur.season && nextRound(cur.season) !== null) {
    const pos = positions[i % positions.length];
    const done = record(cur, { pos, grid: pos, led: pos === 1 ? 6 : 0, fastest: pos === 1, v2: v2 ? { incidents: pos > 3 ? 2 : 0 } : undefined }, null, content);
    if (!done) break;
    cur = done.run;
    i++;
    const filed = done.summaries.find((x) => x.kind === "season");
    if (filed?.kind === "season") return { ...filed.end, run: cur };
  }
  return endSeason(cur, content)!;
}

/** A season set up and started: short, the given mulligans; version 2 unless `v1` (with adaptive AI at `adaptive`) */
function begin(run: CareerRun, content: CareerContent, o: { mulligans?: number; v1?: boolean; adaptive?: number | false; aiLevel?: AiLevel; length?: "short" | "medium" } = {}): CareerRun {
  let r = updateSeasonSettings(run, { length: o.length ?? "short", mulligans: o.mulligans ?? 2 }, content);
  r = updateRaceSettings(r, { aiLevel: o.aiLevel ?? "high", raceLength: "medium", damage: "reduced", qualifying: 10, adaptive: o.adaptive !== undefined && o.adaptive !== false ? true : undefined });
  r = startSeason(r);
  if (!r.season) return r;
  // A season started before scoring version 2 (as a version 1 save has it): no `scoring`
  if (o.v1) {
    const { scoring: _v2, ...season } = r.season;
    void _v2;
    return { ...r, season };
  }
  if (typeof o.adaptive !== "number") return r;
  // Adaptive AI calibrated at this skill (the fixed level below it in `aiLevel`, as the game keeps it)
  const series = seriesById(r.season.seriesId)!;
  return { ...r, season: { ...r.season, adaptiveSkill: o.adaptive, race: { ...r.season.race, aiLevel: fixedLevelFor(series, o.adaptive) } } };
}

const seasonSummary = (end: SeasonEnd): CareerSummary => ({
  kind: "season",
  runId: end.run.id,
  end: { record: end.record, outcome: end.outcome, alongside: end.alongside, parts: end.parts },
});

function withTests(run: CareerRun, laps: number, cleanLaps: number): CareerRun {
  const s = run.season!;
  const trackId = s.settings.circuits[0];
  const test = { trackId, car: s.settings.car, laps, bestMs: cleanLaps ? 92_310 : null, targetMs: 91_840, cleanLaps } as TestDayResult;
  return { ...run, season: { ...s, tests: [test] } };
}

// ---- Careers

/** Road, through the Club Cup, Touring Cup and Classic GT into GT3 Europe, two rounds raced there (version 2) */
function roadCareer(content = BUILD, v1 = false): CareerRun {
  let r = newCareer("road", "clubCup_europe", content, 104729)!;
  r = begin(r, content, { v1: true });
  r = finish(r, content, [1, 2, 1]).run;
  r = chooseSeries(r, "touringCup_europe", content);
  r = begin(r, content, { v1: true });
  r = finish(r, content, [2, 1, 3]).run;
  r = chooseSeries(r, "classicGt", content);
  r = begin(r, content, { v1: true, mulligans: 1 });
  r = finish(r, content, [3, 2, 1]).run;
  r = chooseSeries(r, "gt3_europe", content);
  r = begin(r, content, { v1, adaptive: v1 ? false : 64, mulligans: 3, length: "medium" });
  r = race(r, { pos: 4, grid: 6, v2: { clean: 0.9, avgPos: 4.6, incidents: 1, realism: "standard" } });
  r = race(r, { pos: 2, grid: 3, led: 4, fastest: true, v2: { clean: 1, avgPos: 2.4, incidents: 0, realism: "full" } });
  r = race(r, { pos: 6, grid: 2, v2: { clean: 0.55, avgPos: 4.9, incidents: 4, realism: "standard", retries: 1 } });
  return r;
}

/** Historic, cleared to the top through Can-Am (the last season's end) */
function historicCompleteEnd(content = BUILD): SeasonEnd {
  let r = newCareer("historic", "procar", content, 314159)!;
  r = begin(r, content, { v1: true, mulligans: 1 });
  r = finish(r, content, [1, 1, 2]).run;
  r = chooseSeries(r, "group4", content);
  r = begin(r, content, { v1: true, mulligans: 1 });
  r = finish(r, content, [2, 1, 1]).run;
  r = chooseSeries(r, "canAm", content);
  r = begin(r, content, { mulligans: 0, adaptive: 70 });
  return finish(r, content, [1, 2, 1], true);
}
const historicComplete = (content = BUILD): CareerRun => historicCompleteEnd(content).run;

/** Three seasons missed in the Procar Series: over */
function historicOver(content = BUILD): SeasonEnd {
  let r = newCareer("historic", "procar", content, 271828)!;
  let end: SeasonEnd | null = null;
  for (let a = 0; a < 3; a++) {
    r = begin(r, content, { v1: a < 2, mulligans: 1 });
    end = finish(r, content, [9, 8, 10], a === 2);
    r = end.run;
  }
  return end!;
}

function starter(d: CareerDisciplineId, content: CareerContent, seed: number): CareerRun {
  return newCareer(d, startingSeries(d, content)[0].id, content, seed)!;
}

/** Sports Car, its first season won, the next series to choose */
function sportsChoosing(content = BUILD): SeasonEnd {
  let r = starter("sportsCar", content, 524287);
  r = begin(r, content, { adaptive: 58 });
  return finish(r, content, [1, 2, 1], true);
}

function saveOf(runs: CareerRun[], activeId: string | null = null): CareerSave {
  let save: CareerSave = EMPTY_SAVE;
  for (const r of runs) save = withRun(save, r);
  return { ...save, activeId };
}

const state = (save: CareerSave, view: KitState["view"], note: string, extra: Partial<KitState> = {}): KitState => ({
  save,
  content: BUILD,
  summaries: [],
  unfinished: null,
  view,
  note,
  ...extra,
});

function hubSave(): CareerSave {
  const road = roadCareer();
  const formula = starter("formula", BUILD, 418879);
  const sports = sportsChoosing().run;
  const complete = historicComplete();
  const over = historicOver().run;
  return saveOf([over, complete, sports, formula, road]);
}

function ladderState(d: CareerDisciplineId, full: boolean): KitState {
  const content = full ? FULL : BUILD;
  let run = starter(d, content, 600_000 + d.length);
  if (d === "road") run = roadCareer(content);
  else if (d === "historic") run = historicComplete(content);
  else {
    run = begin(run, content, { adaptive: 60 });
    run = finish(run, content, [1, 2, 1], true).run;
  }
  return state(saveOf([run], run.id), { runId: run.id, tab: "ladder" }, `${d} ladder, ${full ? "every upcoming car present" : "this build"}`, { content });
}

function raceWeekAdaptive(cal: "start" | "almost" | "ready"): KitState {
  let run = starter("road", BUILD, 700_001);
  run = begin(run, BUILD, { adaptive: aiSkillFor(seriesById(run.season!.seriesId)!, "medium") });
  if (cal === "almost") run = withTests(run, 6, 1);
  if (cal === "ready") run = withTests(run, 12, 3);
  return state(saveOf([run], run.id), { runId: run.id }, `race week, adaptive AI, calibration ${cal}`);
}

function raceWeekFixed(level: AiLevel): KitState {
  let run = starter("road", BUILD, 710_000 + AI_LEVELS.indexOf(level));
  run = begin(run, BUILD, { aiLevel: level, adaptive: false });
  run = race(run, { pos: 3, grid: 4, v2: { clean: 0.85, avgPos: 3.4, incidents: 1 } });
  return state(saveOf([run], run.id), { runId: run.id }, `race week, fixed AI ${level}, one round raced`);
}

type RaceDoneKind = "v1" | "win" | "messy" | "dnf" | "nomulligan" | "last";

/** A race just run, its race-done card up: recorded and summarised as the game does it (its Retry the game's too) */
function raceDone(kind: RaceDoneKind): KitState {
  let run = starter("road", BUILD, 720_000 + kind.length);
  run = begin(run, BUILD, { v1: kind === "v1", adaptive: kind === "v1" ? false : 62, mulligans: kind === "nomulligan" ? 0 : 4 });
  run = race(run, { pos: 5, grid: 7, v2: { clean: 0.8, avgPos: 5.8, incidents: 1 } });
  if (kind === "last") while (run.season && run.season.rounds.filter((r) => r === null).length > 1) run = race(run, { pos: 3, grid: 4, v2: { clean: 0.9, incidents: 1 } });
  // A race lapping 1 % under the field's median: adaptive AI steps up after it
  const quicker: RacePace = { playerMedianMs: 99_000, fieldMedianMs: 100_000 };
  const finish: Record<RaceDoneKind, [Finish, RacePace | null]> = {
    v1: [{ pos: 2, grid: 3, led: 3, fastest: true, penaltyS: 2 }, null],
    win: [{ pos: 1, grid: 1, led: 12, fastest: true, v2: { clean: 0.9, avgPos: 1.2, incidents: 0, realism: "full" } }, quicker],
    messy: [{ pos: 7, grid: 3, v2: { clean: 0.35, avgPos: 6.1, incidents: 6, realism: "casual", retries: 2 } }, null],
    dnf: [{ pos: 12, grid: 5, dnf: true, v2: { clean: 0.4, avgPos: 6.5, incidents: 3 } }, null],
    nomulligan: [{ pos: 4, grid: 5, v2: { clean: 1, avgPos: 4.2, incidents: 0 } }, null],
    last: [{ pos: 2, grid: 2, v2: { clean: 1, avgPos: 2.1, incidents: 0, realism: "full" } }, quicker],
  };
  const done = record(run, ...finish[kind])!;
  const note = { v1: "version 1 scoring", win: "a win, adaptive AI steps up", messy: "two restarts, six incidents", dnf: "a retirement", nomulligan: "no mulligan left", last: "the season's last round (Retry before the season's end)" }[kind];
  return state(saveOf([done.run], done.run.id), { runId: done.run.id }, `race done, ${note}`, { summaries: done.summaries, retryBase: done.retryBase });
}

function seasonEnd(kind: "promoted" | "retry" | "over" | "complete"): KitState {
  let end: SeasonEnd;
  if (kind === "over") end = historicOver();
  else if (kind === "complete") end = historicCompleteEnd();
  else {
    let r = starter("road", BUILD, 800_000 + kind.length);
    r = begin(r, BUILD, { adaptive: 60 });
    end = finish(r, BUILD, kind === "promoted" ? [1, 2, 1] : [9, 8, 10], true);
  }
  return state(saveOf([end.run], end.run.id), { runId: end.run.id }, `season end: ${kind}`, { summaries: [seasonSummary(end)] });
}

/** A season whose car this build lacks: raced in a build with every car, opened in this one */
function missingCar(preseason: boolean, refused = false): KitState {
  let run = starter("sportsCar", FULL, 900_001);
  if (!preseason) {
    run = begin(run, FULL, { adaptive: 55 });
    run = race(run, { pos: 4, grid: 4, v2: { clean: 0.9 } });
  }
  const note = `the season's car (${run.season?.settings.car}) is not in this build${preseason ? ", pre-season" : ""}${refused ? ", a drive just refused" : ""}`;
  return { ...state(saveOf([run], run.id), { runId: run.id }, note), ...(refused ? { refused: true as const } : {}) };
}

function v1Fixture(raw: unknown, note: string, opts: { hub?: boolean } = {}): () => KitState {
  return () => {
    const save = parseCareerSave(raw);
    const id = opts.hub ? null : (save.activeId ?? save.runs[0]?.id ?? null);
    const run = save.runs.find((r) => r.id === id);
    const unfinished = run?.season && run.season.racing !== undefined ? { runId: run.id } : null;
    return state(save, { runId: id }, `version 1 save: ${note}`, { unfinished });
  };
}

export const KIT_STATES: Record<string, () => KitState> = {
  empty: () => state(EMPTY_SAVE, { runId: null }, "no career yet"),
  hub: () => state(hubSave(), { runId: null }, "hub with active, complete and over careers"),
  "hub-past": () => state(hubSave(), { runId: null, hub: "past" }, "hub, past careers"),
  "ladder-road": () => ladderState("road", false),
  "ladder-road-full": () => ladderState("road", true),
  "ladder-historic": () => ladderState("historic", false),
  "ladder-historic-full": () => ladderState("historic", true),
  "ladder-formula": () => ladderState("formula", false),
  "ladder-formula-full": () => ladderState("formula", true),
  "ladder-sportscar": () => ladderState("sportsCar", false),
  "ladder-sportscar-full": () => ladderState("sportsCar", true),
  preseason: () => {
    const run = starter("road", BUILD, 1_000_001);
    const r = updateRaceSettings(run, { adaptive: true });
    return state(saveOf([r], r.id), { runId: r.id }, "pre-season, adaptive AI, not calibrated");
  },
  "preseason-fixed": () => {
    let run = starter("formula", BUILD, 1_000_002);
    run = updateRaceSettings(run, { adaptive: undefined, aiLevel: "expert" });
    run = withTests(run, 9, 2);
    return state(saveOf([run], run.id), { runId: run.id }, "pre-season, fixed Expert AI, a test day run");
  },
  "raceweek-adaptive-start": () => raceWeekAdaptive("start"),
  "raceweek-adaptive-almost": () => raceWeekAdaptive("almost"),
  "raceweek-adaptive-ready": () => raceWeekAdaptive("ready"),
  "raceweek-fixed-low": () => raceWeekFixed("low"),
  "raceweek-fixed-medium": () => raceWeekFixed("medium"),
  "raceweek-fixed-high": () => raceWeekFixed("high"),
  "raceweek-fixed-expert": () => raceWeekFixed("expert"),
  "racedone-v1": () => raceDone("v1"),
  "racedone-v2-win": () => raceDone("win"),
  "racedone-v2-messy": () => raceDone("messy"),
  "racedone-v2-dnf": () => raceDone("dnf"),
  "racedone-v2-nomulligan": () => raceDone("nomulligan"),
  "racedone-v2-last": () => raceDone("last"),
  "seasonend-promoted": () => seasonEnd("promoted"),
  "seasonend-retry": () => seasonEnd("retry"),
  "seasonend-over": () => seasonEnd("over"),
  "seasonend-complete": () => seasonEnd("complete"),
  schedule: () => {
    const r = roadCareer();
    return state(saveOf([r], r.id), { runId: r.id, season: "schedule" }, "season schedule, three rounds raced");
  },
  standings: () => {
    const r = roadCareer();
    return state(saveOf([r], r.id), { runId: r.id, season: "standings" }, "standings with the player's numbers");
  },
  scoring: () => {
    const r = roadCareer();
    return state(saveOf([r], r.id), { runId: r.id, season: "scoring" }, "scoring, version 2 rounds");
  },
  "scoring-v1": () => {
    const r = roadCareer(BUILD, true);
    return state(saveOf([r], r.id), { runId: r.id, season: "scoring" }, "scoring, version 1 rounds");
  },
  history: () => {
    const r = roadCareer();
    return state(saveOf([r], r.id), { runId: r.id, tab: "history" }, "history with several seasons");
  },
  choose: () => {
    const r = sportsChoosing().run;
    return state(saveOf([r], r.id), { runId: r.id }, "between seasons, choosing the next series");
  },
  "careerend-complete": () => {
    const r = historicComplete();
    return state(saveOf([r], r.id), { runId: r.id }, "career complete");
  },
  "careerend-over": () => {
    const r = historicOver().run;
    return state(saveOf([r], r.id), { runId: r.id }, "career over");
  },
  missingcar: () => missingCar(false),
  "missingcar-preseason": () => missingCar(true),
  "missingcar-refused": () => missingCar(false, true),
  "v1-preseason": v1Fixture(v1Preseason, "pre-season"),
  "v1-midseason": v1Fixture(v1Midseason, "mid-season, a round left unfinished"),
  "v1-choosing": v1Fixture(v1Choosing, "choosing the next series"),
  "v1-complete": v1Fixture(v1Complete, "complete"),
  "v1-over": v1Fixture(v1Over, "over"),
  "v1-scirocco": v1Fixture(v1Scirocco, "Scirocco from before the Coupé Cup"),
  "v1-several": v1Fixture(v1Several, "five careers", { hub: true }),
};
