/**
 * Careers for the career board's checks (scripts/verify/verify-career-board-*.ts), raced through the game's own career
 * code (career-state.ts: newCareer, startSeason, recordRound, spendMulligan, retireFromRound, calibrateAfterRace,
 * endSeason, chooseSeries) with made-up race results, so every number in them is one the game worked out. A seed gives
 * the same career every run. Their seasons vary what the scoring reads: race settings changed between rounds, adaptive
 * AI on and off (its skill moving after each race), qualifying on and off, mulligans spent on a round (retries), rounds
 * given up (retirements), version 2 fields missing, every place from pole to last, three attempts in one series.
 *
 * Also the forgeries: one change each to a submitted career that the formula cannot produce, which the board must refuse.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CAREER_SERIES, AI_LEVELS, RACE_LENGTHS, startingSeries, type CareerContent, type CareerDisciplineId } from "../../src/lib/career/ladder";
import {
  calibrateAfterRace,
  chooseSeries,
  endSeason,
  newCareer,
  nextRound,
  parseCareerSave,
  racePlan,
  recordRound,
  retireFromRound,
  spendMulligan,
  startSeason,
  updateRaceSettings,
  updateSeasonSettings,
  type CareerRun,
  type RaceOutcome,
} from "../../src/lib/career/career-state";
import { careerRng } from "../../src/lib/career/rivals";
import type { CareerBoardPayload, CareerBoardSeasonV2 } from "../../src/lib/career/board-payload";
import type { DamageLevel } from "../../src/lib/sim/car-damage";
import type { SimRealism } from "../../src/lib/sim/sim-realism";

/** A build with every car and circuit the ladders name */
export const ALL_CONTENT: CareerContent = {
  tracks: new Set(CAREER_SERIES.flatMap((s) => s.calendar)),
  cars: new Set(CAREER_SERIES.flatMap((s) => s.cars as string[])) as CareerContent["cars"],
};

const LAP_M = (trackId: string) => 2500 + (trackId.length % 7) * 400;
const DAMAGES: readonly DamageLevel[] = ["off", "reduced", "full"];
const REALISMS: readonly SimRealism[] = ["casual", "standard", "full"];

/** What a played career saw, for the checks to say the fixtures cover what they should */
export interface PlayCoverage {
  rounds: number;
  adaptiveRounds: number;
  fixedRounds: number;
  retriedRounds: number;
  retirements: number;
  noQualifyingRounds: number;
  missingFields: number;
  settingsChanged: number;
  thirdAttempts: number;
}

export interface PlayOptions {
  /** Seasons at most */
  seasons?: number;
  /** How well the player drives: 0 always last, 1 always first */
  skill?: number;
  /** Start from this career instead of a new one (an old save's, raced on) */
  from?: CareerRun;
}

/** A round raced with made-up results: the player at `place`, version 2's fields drawn (some left out) */
function raceRound(run: CareerRun, rng: () => number, place: number, cov: PlayCoverage): CareerRun {
  const plan = racePlan(run, LAP_M, "ZZZ")!;
  const results: RaceOutcome["results"] = [];
  let pos = 1;
  const playerDnf = rng() < 0.08;
  const grid = plan.qualifying > 0 ? 1 + Math.floor(rng() * (plan.drivers.length + 1)) : plan.drivers.length + 1;
  const completed = playerDnf ? Math.floor(rng() * plan.laps) : plan.laps;
  const playerLine = () => ({
    code: "ZZZ",
    isPlayer: true,
    position: pos++,
    gridPosition: grid,
    lapsCompleted: completed,
    bestLapMs: 89_000 + Math.floor(rng() * 4000),
    penaltyS: rng() < 0.2 ? Math.floor(rng() * 6) : 0,
    ...(playerDnf ? { dnf: true } : {}),
  });
  for (const d of plan.drivers) {
    if (pos === place && !playerDnf) results.push(playerLine());
    results.push({ code: d.code, isPlayer: false, position: pos++, lapsCompleted: plan.laps, bestLapMs: 90_000 + Math.floor(rng() * 3000), ...(rng() < 0.05 ? { dnf: true } : {}) });
  }
  if (!results.some((r) => r.isPlayer)) results.push(playerLine());
  const v2: Partial<RaceOutcome> = {};
  const leave = rng() < 0.15;
  if (leave) cov.missingFields++;
  if (!leave || rng() < 0.5) v2.cleanLaps = Math.floor(rng() * (completed + 1));
  if (completed > 0 && (!leave || rng() < 0.5)) v2.avgPos = 1 + rng() * plan.drivers.length;
  if (!leave || rng() < 0.5) v2.incidents = rng() < 0.4 ? 0 : Math.floor(rng() * 7);
  if (!leave || rng() < 0.5) v2.realism = REALISMS[Math.floor(rng() * REALISMS.length)];
  const me = results.find((r) => r.isPlayer)!;
  const lapsLed = me.position === 1 ? Math.floor(rng() * (completed + 1)) : rng() < 0.2 ? Math.floor(rng() * Math.max(1, completed / 3)) : 0;
  let next = recordRound(run, plan, { results, laps: plan.laps, lapsLed, ...v2 });
  if (plan.adaptive) {
    cov.adaptiveRounds++;
    const field = 90_000;
    next = calibrateAfterRace(next, plan, { playerMedianMs: field * (0.97 + rng() * 0.06), fieldMedianMs: field, playerQualifyingMs: null, fieldQualifyingMedianMs: null });
  } else cov.fixedRounds++;
  if (plan.qualifying === 0) cov.noQualifyingRounds++;
  return next;
}

/**
 * A career raced from its first season (or from `opts.from`) through the game's code, up to `seasons` seasons or its
 * end; with what it saw
 */
export function playCareer(discipline: CareerDisciplineId, seed: number, opts: PlayOptions = {}): { run: CareerRun; coverage: PlayCoverage } {
  const rng = careerRng(seed ^ 0x2545f491);
  const cov: PlayCoverage = { rounds: 0, adaptiveRounds: 0, fixedRounds: 0, retriedRounds: 0, retirements: 0, noQualifyingRounds: 0, missingFields: 0, settingsChanged: 0, thirdAttempts: 0 };
  const skill = opts.skill ?? 0.6;
  let run: CareerRun;
  if (opts.from) run = opts.from;
  else {
    const starters = startingSeries(discipline, ALL_CONTENT);
    run = newCareer(discipline, starters[Math.floor(rng() * starters.length)].id, ALL_CONTENT, seed)!;
  }
  const maxSeasons = opts.seasons ?? 4;
  for (let s = 0; s < maxSeasons && run.status === "active"; s++) {
    if (!run.season) {
      if (!run.choices.length) break;
      run = chooseSeries(run, run.choices[Math.floor(rng() * run.choices.length)], ALL_CONTENT);
    }
    if (!run.season) break;
    // Pre-season: a short season, a mulligan count, race settings
    run = updateSeasonSettings(run, { length: rng() < 0.7 ? "short" : "medium", mulligans: Math.floor(rng() * 7) }, ALL_CONTENT);
    run = updateRaceSettings(run, {
      gridSize: 4 + Math.floor(rng() * 9),
      qualifying: rng() < 0.3 ? 0 : 5,
      damage: DAMAGES[Math.floor(rng() * DAMAGES.length)],
      raceLength: RACE_LENGTHS[Math.floor(rng() * 2)],
      ...(rng() < 0.6 ? { adaptive: true } : { aiLevel: AI_LEVELS[Math.floor(rng() * AI_LEVELS.length)] }),
    });
    run = startSeason(run);
    if (run.season!.attempt === 3) cov.thirdAttempts++;
    for (let guard = 0; guard < 40 && run.season && nextRound(run.season) !== null; guard++) {
      // Race settings changed between rounds
      if (rng() < 0.3) {
        cov.settingsChanged++;
        run = updateRaceSettings(run, {
          damage: DAMAGES[Math.floor(rng() * DAMAGES.length)],
          raceLength: RACE_LENGTHS[Math.floor(rng() * 2)],
          qualifying: rng() < 0.3 ? 0 : 5,
          ...(rng() < 0.5 ? { adaptive: rng() < 0.5 } : { aiLevel: AI_LEVELS[Math.floor(rng() * AI_LEVELS.length)] }),
        });
      }
      // A mulligan or two spent on the round before the run that counts
      let retried = false;
      while (rng() < 0.2) {
        const spent = spendMulligan(run);
        if (!spent) break;
        run = spent;
        retried = true;
      }
      if (retried) cov.retriedRounds++;
      cov.rounds++;
      if (rng() < 0.06) {
        cov.retirements++;
        run = retireFromRound(run, racePlan(run, LAP_M, "ZZZ")!);
        continue;
      }
      const grid = run.season!.race.gridSize;
      const place = Math.max(1, Math.min(grid, Math.round(1 + (1 - skill) * (grid - 1) + (rng() - 0.5) * grid * 0.5)));
      run = raceRound(run, rng, place, cov);
    }
    const end = endSeason(run, ALL_CONTENT);
    if (!end) break;
    run = end.run;
  }
  return { run, coverage: cov };
}

const FIXTURES = join(__dirname, "../verify/fixtures/career-v1");

/** An old save's careers as the game reads them (scripts/verify/fixtures/career-v1) */
export function oldSaveRuns(name: string): CareerRun[] {
  return parseCareerSave(JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"))).runs;
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const scoredSeasons = (p: CareerBoardPayload) => p.seasons.filter((s): s is CareerBoardSeasonV2 => s.scoring === 2);

/** One forged change each to a career's payload, with the refusal code it must get */
export interface Forgery {
  name: string;
  code: string;
  forge: (p: CareerBoardPayload) => CareerBoardPayload | null;
}

/** Applies `fn` to the first scored season's first finished round (null when the career has none) */
function onRound(p: CareerBoardPayload, fn: (r: CareerBoardSeasonV2["rounds"][number], s: CareerBoardSeasonV2) => boolean | void): CareerBoardPayload | null {
  const out = clone(p);
  for (const s of scoredSeasons(out)) {
    for (const r of s.rounds) {
      if (r.dnf) continue;
      if (fn(r, s) === false) continue;
      return out;
    }
  }
  return null;
}

function onSeason(p: CareerBoardPayload, fn: (s: CareerBoardSeasonV2, i: number) => boolean | void): CareerBoardPayload | null {
  const out = clone(p);
  const seasons = out.seasons;
  for (let i = 0; i < seasons.length; i++) {
    const s = seasons[i];
    if (s.scoring !== 2) continue;
    if (fn(s, i) === false) continue;
    return out;
  }
  return null;
}

export const FORGERIES: readonly Forgery[] = [
  { name: "a round's score raised by one", code: "roundScore", forge: (p) => onRound(p, (r) => void (r.score += 1)) },
  { name: "a round's score doubled with its season's", code: "roundScore", forge: (p) => onRound(p, (r, s) => void ((s.score += r.score), (r.score *= 2))) },
  { name: "a round's multiplier raised", code: "multiplier", forge: (p) => onRound(p, (r) => void (r.mult = Math.round((r.mult + 1) * 100) / 100)) },
  { name: "the AI part at a level that doesn't exist", code: "multiplier", forge: (p) => onRound(p, (r) => (r.aiSkill === undefined ? void (r.multParts.ai = 30) : false)) },
  { name: "adaptive AI's part over its cap of 23", code: "multiplier", forge: (p) => onRound(p, (r) => (r.aiSkill !== undefined ? void (r.multParts.ai = 26) : false)) },
  { name: "adaptive AI's skill out of the series' range", code: "multiplier", forge: (p) => onRound(p, (r) => (r.aiSkill !== undefined ? void (r.aiSkill = 100) : false)) },
  { name: "the race length part at 8", code: "multiplier", forge: (p) => onRound(p, (r) => void (r.multParts.length = 8)) },
  { name: "the damage part at 2", code: "multiplier", forge: (p) => onRound(p, (r) => void (r.multParts.damage = 2)) },
  {
    name: "the incidents part not the incidents' (clean race claimed)",
    code: "multiplier",
    forge: (p) => onRound(p, (r) => (r.incidents !== undefined && r.incidents > 2 ? void (r.multParts.incidents = 3) : false)),
  },
  { name: "the realism part without a level", code: "multiplier", forge: (p) => onRound(p, (r) => (r.realism === undefined ? void (r.multParts.realism = 2) : false)) },
  { name: "retries left off a retried round (no x0.85)", code: "multiplier", forge: (p) => onRound(p, (r) => (r.retries ? void (r.retries = 0) : false)) },
  { name: "more clean laps than laps completed", code: "round", forge: (p) => onRound(p, (r) => void (r.cleanLaps = r.lapsCompleted + 1)) },
  { name: "more laps led than the race's laps", code: "round", forge: (p) => onRound(p, (r) => void (r.lapsLed = r.laps + 1)) },
  { name: "more laps completed than the race's laps", code: "round", forge: (p) => onRound(p, (r) => void (r.lapsCompleted = r.laps + 3)) },
  { name: "a finishing place outside the grid", code: "round", forge: (p) => onRound(p, (r, s) => void (r.position = s.gridSize + 1)) },
  { name: "points that aren't the place's", code: "round", forge: (p) => onRound(p, (r) => void (r.points += 1)) },
  {
    name: "a win claimed in the round, the lines left as they were",
    code: "lines",
    forge: (p) => onRound(p, (r) => (r.position > 1 ? void ((r.position = 1), (r.points = 25)) : false)),
  },
  {
    name: "a rival's points raised in a line",
    code: "lines",
    forge: (p) => onRound(p, (r) => (r.lines.some((l) => l.who !== "me" && !l.dnf) ? void (r.lines.find((l) => l.who !== "me" && !l.dnf)!.points += 7) : false)),
  },
  {
    name: "a rival left off a round so the player moves up",
    code: "lines",
    forge: (p) => onRound(p, (r) => (r.position > 1 && r.lines.length > 2 ? void (r.lines = r.lines.filter((l) => l.who === "me" || l.position !== 1)) : false)),
  },
  {
    name: "the championship place improved",
    code: "standings",
    forge: (p) => onSeason(p, (s) => (s.position > 1 ? void (s.position -= 1) : false)),
  },
  {
    name: "promoted claimed for the last season, missed",
    code: "standings",
    forge: (p) => {
      const out = clone(p);
      const last = out.seasons[out.seasons.length - 1];
      if (last.scoring !== 2 || last.promoted) return null;
      last.promoted = true;
      return out;
    },
  },
  { name: "a season's score raised", code: "seasonScore", forge: (p) => onSeason(p, (s) => void (s.score += 1000)) },
  { name: "more mulligans allowed than the most", code: "round", forge: (p) => onSeason(p, (s) => void (s.mulligans = 9)) },
  { name: "fewer mulligans allowed (a bigger bonus)", code: "seasonScore", forge: (p) => onSeason(p, (s) => (s.mulligans > 0 && s.mulligansUsed < s.mulligans ? void (s.mulligans -= 1) : false)) },
  { name: "more mulligans used than allowed", code: "round", forge: (p) => onSeason(p, (s) => void (s.mulligansUsed = s.mulligans + 1)) },
  {
    // A place target (the lower the easier) moved by five: no race length or qualifying setting draws it
    name: "an objective's place target eased",
    code: "objectives",
    forge: (p) =>
      onSeason(p, (s) => {
        const o = s.objectives.find((x) => x.kind === "poleThreat" || x.kind === "qualifyPro" || x.kind === "podiumThreat" || x.kind === "consistent");
        if (!o) return false;
        o.target += 5;
      }),
  },
  { name: "an objective swapped for another kind", code: "objectives", forge: (p) => onSeason(p, (s) => (s.objectives.length ? void (s.objectives[0] = { kind: s.objectives[0].kind === "fastestLap" ? "cleanRacer" : "fastestLap", target: 1 }) : false)) },
  { name: "a grid bigger than the series'", code: "round", forge: (p) => onSeason(p, (s) => void (s.gridSize = 40)) },
  { name: "an extra round", code: "round", forge: (p) => onSeason(p, (s) => void (s.rounds = [...s.rounds, clone(s.rounds[0])])) },
  { name: "a round on another circuit than the season's", code: "round", forge: (p) => onSeason(p, (s) => void (s.rounds[0].trackId = s.circuits[1])) },
  { name: "a series from another discipline", code: "series", forge: (p) => onSeason(p, (s) => void (s.seriesId = p.discipline === "road" ? "procar" : "clubCup_europe")) },
  { name: "a series that doesn't exist", code: "series", forge: (p) => onSeason(p, (s) => void (s.seriesId = "rocketLeague")) },
  { name: "a fourth attempt", code: "ladder", forge: (p) => onSeason(p, (s) => void (s.attempt = 4)) },
  {
    name: "a season jumped up the ladder after a miss",
    code: "ladder",
    forge: (p) => {
      const out = clone(p);
      const i = out.seasons.findIndex((s, k) => k > 0 && !out.seasons[k - 1].promoted);
      if (i < 0) return null;
      // The same season, claimed as a first attempt
      out.seasons[i].attempt = 1;
      return out;
    },
  },
  {
    name: "a season copied twice",
    code: "ladder",
    forge: (p) => {
      const out = clone(p);
      const last = out.seasons[out.seasons.length - 1];
      if (last.scoring !== 2 || !last.promoted) return null;
      out.seasons.push(clone(last));
      return out;
    },
  },
  { name: "a payload of another version", code: "version", forge: (p) => ({ ...clone(p), v: 9 as 1 }) },
  { name: "a career with only version 1 seasons", code: "noScoredSeason", forge: (p) => ({ ...clone(p), seasons: p.seasons.map((s) => ({ scoring: 1 as const, seriesId: s.seriesId, attempt: s.attempt, promoted: s.promoted })) }) },
];
