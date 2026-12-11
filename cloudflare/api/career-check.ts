/**
 * The career board's check of a submitted career (src/lib/career/board-payload.ts), before it goes on the board.
 *
 * Scores are worked out in the browser, so anyone can send any number. This works out again everything the scoring
 * allows from what each round stored, with the game's own code (score-v2.ts `raceScoreV2`, career-state.ts
 * `seasonScore`, `seasonStandings`, `drawObjectives`, ladder.ts): there is one formula, run here and in the game, and
 * scripts/verify/verify-career-board-parity.ts runs the same seasons through both.
 *
 * - **A round**: its fields within what a race can give (places within the grid, laps led and laps completed within the
 *   race's laps, clean laps within the laps completed, championship points from the place); every multiplier part
 *   among the legal values (the AI part at a fixed level's, or adaptive AI's for a stored skill within the series'
 *   range, capped at 23); the score, the multiplier and its parts worked out again from those settings with
 *   `raceScoreV2` (each line rounded, then the multiplier to two decimals with the retry factor, then the score) and
 *   required to be the stored ones exactly.
 * - **A season**: the grid's size within the series', its circuits known and no more than its calendar, every finisher's
 *   line consistent, the standings, place and promotion worked out from the lines (`seasonStandings`,
 *   `promotionPlaces`), the three objectives drawn again from the career's seed (`drawObjectives`, for each race
 *   length and qualifying setting the season may have started with), the mulligans spent within those allowed and the
 *   round retries within those spent, and its score worked out with `seasonScore`.
 * - **The ladder**: every season's series in the career's discipline, attempts 1 to 3 in the same series, a promotion
 *   leading to a series its `next` reaches (a build missing a car walks on past it: `promotionChoices`), nothing after
 *   a career completes or ends.
 *
 * What it cannot know: that the races happened. A forger who sends rounds the formula can produce (a win from pole,
 * every lap led and clean, at the Expert level) is taken; the check only bounds what one season can score. See the
 * board's README section in cloudflare/README.md.
 *
 * Pure: no database, no network.
 */
import { MAX_ATTEMPTS, MAX_MULLIGANS, drawObjectives, promotionPlaces, seasonScore, seasonStandings, type RoundResult, type SeasonState } from "../../src/lib/career/career-state";
import { CAREER_DISCIPLINES, CAREER_SERIES, RACE_LENGTHS, lapsFor, pointsFor, seriesById, type AiLevel, type CareerDisciplineId, type CareerSeries, type RaceLength } from "../../src/lib/career/ladder";
import { raceScoreV2, type MultPartId } from "../../src/lib/career/score-v2";
import { adaptiveAiMultiplier, adaptiveRange } from "../../src/lib/career/adaptive-ai";
import {
  CAREER_BOARD_PAYLOAD_VERSION,
  type CareerBoardDetail,
  type CareerBoardDetailSeason,
  type CareerBoardRound,
  type CareerBoardSeasonV2,
  type CareerBoardStatus,
} from "../../src/lib/career/board-payload";
import { SIM_REALISM_LEVELS, type SimRealism } from "../../src/lib/sim/sim-realism";
import type { DamageLevel } from "../../src/lib/sim/car-damage";
import { SHIPPED_CIRCUITS } from "./lap-check";

/** Why a career was refused: a stable code the game words itself, never the server's English */
export type CareerCheckCode =
  | "malformed"
  | "version"
  | "series"
  | "ladder"
  | "round"
  | "lines"
  | "multiplier"
  | "roundScore"
  | "objectives"
  | "standings"
  | "seasonScore"
  | "noScoredSeason";

export interface CheckedCareer {
  id: string;
  discipline: CareerDisciplineId;
  /** The version 2 seasons' scores added up */
  score: number;
  /** Version 2 seasons */
  seasons: number;
  /** Seasons on version 1 (or kept without their rounds), not counted */
  oldSeasons: number;
  topSeries: string;
  status: CareerBoardStatus;
  detail: CareerBoardDetail;
}

export type CareerCheck = { ok: true; career: CheckedCareer } | { ok: false; code: CareerCheckCode; error: string };

/** Far past any ladder: six tiers, three attempts each */
export const MAX_SEASONS = 40;
const MAX_ROUNDS = 16;
const MAX_LINES = 16;
const CAREER_ID_RE = /^[A-Za-z0-9_-]{1,48}$/;
const WHO_RE = /^[A-Za-z0-9_-]{1,24}$/;
const TRACK_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MULT_PART_IDS: readonly MultPartId[] = ["ai", "length", "damage", "incidents", "realism"];

/** The fixed settings each stored multiplier part stands for (career-state.ts `raceMultiplierParts`) */
const AI_BY_PART: Readonly<Record<number, AiLevel>> = { 8: "low", 14: "medium", 20: "high", 26: "expert" };
const LENGTH_BY_PART: Readonly<Record<number, RaceLength>> = { 0: "short", 2: "medium", 4: "long", 6: "full" };
const DAMAGE_BY_PART: Readonly<Record<number, DamageLevel>> = { 0: "off", 1: "reduced", 3: "full" };

/** Every circuit a career season may list: the shipped ones and any a ladder names */
const KNOWN_CIRCUITS: ReadonlySet<string> = new Set([...SHIPPED_CIRCUITS, ...CAREER_SERIES.flatMap((s) => s.calendar)]);

class Refusal extends Error {
  constructor(readonly code: CareerCheckCode, message: string) {
    super(message);
  }
}
const refuse = (code: CareerCheckCode, message: string): never => {
  throw new Refusal(code, message);
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
const isNum = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

/** The series `from` leads to through `next`, at any depth (a build without a series' car walks on past it) */
function reachable(from: CareerSeries): Set<string> {
  const out = new Set<string>();
  let level = [...from.next];
  while (level.length) {
    const fresh = level.filter((id) => !out.has(id) && id !== from.id);
    for (const id of fresh) out.add(id);
    level = fresh.flatMap((id) => seriesById(id)?.next ?? []);
  }
  return out;
}

/** A round as sent, its fields checked for shape and range; the score is checked afterwards */
function roundShape(raw: unknown, gridSize: number, at: string): CareerBoardRound {
  if (!isRecord(raw)) return refuse("malformed", `${at}: not a round`);
  const r = raw;
  if (typeof r.trackId !== "string" || !TRACK_RE.test(r.trackId)) refuse("round", `${at}: circuit`);
  if (!isInt(r.laps, 3, 60)) refuse("round", `${at}: laps`);
  const laps = r.laps as number;
  if (!isInt(r.position, 1, gridSize)) refuse("round", `${at}: finishing place`);
  if (!isInt(r.grid, 1, gridSize)) refuse("round", `${at}: grid place`);
  if (!isInt(r.lapsCompleted, 0, laps)) refuse("round", `${at}: laps completed`);
  if (!isInt(r.lapsLed, 0, laps)) refuse("round", `${at}: laps led`);
  if (!isBool(r.fastestLap) || !isBool(r.dnf)) refuse("malformed", `${at}: flags`);
  if (!isNum(r.penaltyS, 0, 86_400)) refuse("round", `${at}: penalty`);
  if (!isInt(r.points, 0, 100)) refuse("round", `${at}: points`);
  if (!isInt(r.score, 0, 10_000_000)) refuse("round", `${at}: score`);
  if (!isNum(r.mult, 0, 1000)) refuse("round", `${at}: multiplier`);
  const completed = r.lapsCompleted as number;
  if (r.cleanLaps !== undefined && !isInt(r.cleanLaps, 0, completed)) refuse("round", `${at}: clean laps`);
  if (r.avgPos !== undefined && !(completed > 0 && isNum(r.avgPos, 1, gridSize))) refuse("round", `${at}: average place`);
  if (r.incidents !== undefined && !isInt(r.incidents, 0, 10_000)) refuse("round", `${at}: incidents`);
  if (r.realism !== undefined && !(SIM_REALISM_LEVELS as readonly unknown[]).includes(r.realism)) refuse("round", `${at}: realism`);
  if (r.retries !== undefined && !isInt(r.retries, 0, MAX_MULLIGANS)) refuse("round", `${at}: retries`);
  if (r.aiSkill !== undefined && !isInt(r.aiSkill, 0, 100)) refuse("round", `${at}: AI skill`);
  // The fastest lap goes to a finisher only (career-state.ts recordRound)
  if (r.fastestLap && r.dnf) refuse("round", `${at}: fastest lap without a finish`);
  // Points by the place, none out of the race
  if (r.points !== (r.dnf ? 0 : pointsFor(r.position as number))) refuse("round", `${at}: points for the place`);
  if (!isRecord(r.multParts)) refuse("malformed", `${at}: multiplier parts`);
  const parts = r.multParts as Record<string, unknown>;
  if (Object.keys(parts).length !== MULT_PART_IDS.length || !MULT_PART_IDS.every((id) => isNum(parts[id], 0, 100))) {
    refuse("multiplier", `${at}: multiplier parts`);
  }
  // Every car on the grid has its line, the player's included (career-state.ts recordRound, retireFromRound)
  if (!Array.isArray(r.lines) || r.lines.length !== gridSize || r.lines.length > MAX_LINES) refuse("lines", `${at}: lines`);
  const lines = (r.lines as unknown[]).map((l, i) => {
    if (!isRecord(l)) return refuse("lines", `${at}: line ${i + 1}`);
    if (typeof l.who !== "string" || !WHO_RE.test(l.who)) refuse("lines", `${at}: line ${i + 1} driver`);
    if (!isInt(l.position, 1, gridSize)) refuse("lines", `${at}: line ${i + 1} place`);
    if (l.dnf !== undefined && l.dnf !== true) refuse("lines", `${at}: line ${i + 1} out`);
    const out = l.dnf === true;
    if (l.points !== (out ? 0 : pointsFor(l.position as number))) refuse("lines", `${at}: line ${i + 1} points`);
    return { who: l.who as string, position: l.position as number, points: l.points as number, ...(out ? { dnf: true } : {}) };
  });
  if (new Set(lines.map((l) => l.position)).size !== lines.length) refuse("lines", `${at}: two drivers in one place`);
  if (new Set(lines.map((l) => l.who)).size !== lines.length) refuse("lines", `${at}: a driver twice`);
  const mine = lines.filter((l) => l.who === "me");
  if (mine.length !== 1) refuse("lines", `${at}: the player's line`);
  const me = mine[0];
  if (me.position !== r.position || me.points !== r.points || Boolean(me.dnf) !== r.dnf) refuse("lines", `${at}: the player's line and the round differ`);
  return {
    trackId: r.trackId as string,
    laps,
    position: r.position as number,
    grid: r.grid as number,
    points: r.points as number,
    lapsCompleted: completed,
    lapsLed: r.lapsLed as number,
    fastestLap: r.fastestLap as boolean,
    penaltyS: r.penaltyS as number,
    dnf: r.dnf as boolean,
    score: r.score as number,
    mult: r.mult as number,
    multParts: Object.fromEntries(MULT_PART_IDS.map((id) => [id, parts[id] as number])) as Record<MultPartId, number>,
    lines,
    ...(r.cleanLaps !== undefined ? { cleanLaps: r.cleanLaps as number } : {}),
    ...(r.avgPos !== undefined ? { avgPos: r.avgPos as number } : {}),
    ...(r.incidents !== undefined ? { incidents: r.incidents as number } : {}),
    ...(r.realism !== undefined ? { realism: r.realism as SimRealism } : {}),
    ...(r.retries !== undefined ? { retries: r.retries as number } : {}),
    ...(r.aiSkill !== undefined ? { aiSkill: r.aiSkill as number } : {}),
  };
}

/**
 * A round's score worked out again: the settings its stored multiplier parts stand for (a fixed AI level, or adaptive
 * AI's for the stored skill; the race length; damage), qualifying as the round's grid shows it (`roundBreakdown`: the
 * back of the grid scores no grid line either way), then `raceScoreV2` on the round. Its parts, multiplier and score must
 * be the stored ones exactly
 */
export function checkRoundScore(round: CareerBoardRound, series: CareerSeries, gridSize: number, at = "round"): void {
  const p = round.multParts;
  const adaptive = round.aiSkill !== undefined;
  let aiLevel: AiLevel = "high";
  if (adaptive) {
    const { min, max } = adaptiveRange(series);
    if (!isInt(round.aiSkill, min, max)) refuse("multiplier", `${at}: adaptive AI skill out of the series' range`);
    if (p.ai !== adaptiveAiMultiplier(series, round.aiSkill as number)) refuse("multiplier", `${at}: adaptive AI part`);
  } else {
    const level = AI_BY_PART[p.ai];
    if (!level) refuse("multiplier", `${at}: AI part`);
    aiLevel = level;
  }
  const raceLength = LENGTH_BY_PART[p.length];
  const damage = DAMAGE_BY_PART[p.damage];
  if (!raceLength) refuse("multiplier", `${at}: race length part`);
  if (!damage) refuse("multiplier", `${at}: damage part`);
  const b = raceScoreV2(round, {
    gridSize,
    race: { aiLevel, raceLength, damage, qualifying: round.grid < gridSize ? 1 : 0, ...(adaptive ? { adaptive: true as const } : {}) },
    series,
    ...(adaptive ? { adaptiveSkill: round.aiSkill } : {}),
  });
  for (const part of b.multParts) if (part.value !== p[part.id]) refuse("multiplier", `${at}: ${part.id} part`);
  if (b.mult !== round.mult) refuse("multiplier", `${at}: multiplier`);
  if (b.score !== round.score) refuse("roundScore", `${at}: score`);
}

/** The objectives a season of this shape may have drawn: one draw for each race length and qualifying setting it may have started with */
function objectiveDraws(seed: number, series: CareerSeries, gridSize: number, rounds: number): string[] {
  const out: string[] = [];
  for (const qualifying of [true, false]) {
    for (const length of RACE_LENGTHS) {
      const seasonLaps = rounds * lapsFor(series, length, 4000);
      out.push(JSON.stringify(drawObjectives(seed, gridSize, rounds, Boolean(series.final), { qualifying, seasonLaps })));
    }
  }
  return out;
}

/** The season state its score is worked out from, built from what was sent */
function seasonStateOf(s: CareerBoardSeasonV2, rivals: string[]): SeasonState {
  return {
    seriesId: s.seriesId,
    attempt: s.attempt,
    started: true,
    settings: { length: "medium", circuits: s.circuits, mulligans: s.mulligans, car: s.car as SeasonState["settings"]["car"] },
    // The grid's size is all `seasonScore` and the objectives read of the race settings
    race: { raceLength: "short", aiLevel: "high", damage: "reduced", gridSize: s.gridSize, qualifying: 0 },
    grid: rivals,
    rounds: s.rounds as RoundResult[],
    mulligansUsed: s.mulligansUsed,
    objectives: s.objectives,
    carried: [],
    scoring: 2,
  };
}

/** A version 2 season: shape, rounds, standings, objectives and its score */
function checkSeasonV2(raw: Record<string, unknown>, index: number, career: { discipline: CareerDisciplineId; seed: number }): CareerBoardSeasonV2 {
  const at = `season ${index + 1}`;
  const series = typeof raw.seriesId === "string" ? seriesById(raw.seriesId) : undefined;
  if (!series || series.discipline !== career.discipline) return refuse("series", `${at}: series`);
  if (!isInt(raw.attempt, 1, MAX_ATTEMPTS)) refuse("ladder", `${at}: attempt`);
  if (!isBool(raw.promoted)) refuse("malformed", `${at}: promoted`);
  if (!isInt(raw.gridSize, 4, Math.min(12, series.grid))) refuse("round", `${at}: grid size`);
  const gridSize = raw.gridSize as number;
  if (!isInt(raw.position, 1, gridSize)) refuse("standings", `${at}: place`);
  if (typeof raw.car !== "string" || !(series.cars as readonly string[]).includes(raw.car)) refuse("series", `${at}: car`);
  if (!isInt(raw.score, 0, 1_000_000_000)) refuse("seasonScore", `${at}: score`);
  if (!isInt(raw.mulligans, 0, MAX_MULLIGANS)) refuse("round", `${at}: mulligans`);
  if (!isInt(raw.mulligansUsed, 0, raw.mulligans as number)) refuse("round", `${at}: mulligans used`);
  const circuits = raw.circuits;
  if (!Array.isArray(circuits) || circuits.length < 3 || circuits.length > Math.min(MAX_ROUNDS, series.calendar.length)) {
    refuse("round", `${at}: circuits`);
  }
  const cs = circuits as unknown[];
  if (!cs.every((c) => typeof c === "string" && KNOWN_CIRCUITS.has(c)) || new Set(cs).size !== cs.length) refuse("round", `${at}: circuits`);
  if (!Array.isArray(raw.rounds) || raw.rounds.length !== cs.length) refuse("round", `${at}: rounds`);
  const rounds = (raw.rounds as unknown[]).map((r, i) => roundShape(r, gridSize, `${at} round ${i + 1}`));
  rounds.forEach((r, i) => {
    if (r.trackId !== cs[i]) refuse("round", `${at} round ${i + 1}: circuit`);
  });
  // The same field all season: the grid is drawn when the season starts
  const rivals = [...new Set(rounds.flatMap((r) => r.lines.map((l) => l.who)).filter((w) => w !== "me"))];
  if (rivals.length !== gridSize - 1) refuse("lines", `${at}: not the same field all season`);
  // Retries are mulligans spent on a round: never more than the season spent
  const retries = rounds.reduce((a, r) => a + (r.retries ?? 0), 0);
  if (retries > (raw.mulligansUsed as number)) refuse("round", `${at}: retries`);
  if (!Array.isArray(raw.objectives) || raw.objectives.length > 3) refuse("objectives", `${at}: objectives`);
  const objectives = (raw.objectives as unknown[]).map((o) => {
    if (!isRecord(o) || typeof o.kind !== "string" || !isNum(o.target, 0, 10_000)) return refuse("objectives", `${at}: objective`);
    return { kind: o.kind, target: o.target } as CareerBoardSeasonV2["objectives"][number];
  });
  const season: CareerBoardSeasonV2 = {
    scoring: 2,
    seriesId: series.id,
    attempt: raw.attempt as number,
    promoted: raw.promoted as boolean,
    position: raw.position as number,
    car: raw.car as string,
    score: raw.score as number,
    gridSize,
    mulligans: raw.mulligans as number,
    mulligansUsed: raw.mulligansUsed as number,
    circuits: cs as string[],
    objectives,
    rounds,
  };

  rounds.forEach((r, i) => checkRoundScore(r, series, gridSize, `${at} round ${i + 1}`));

  // The objectives the season drew when it started (career-state.ts startSeason): from the seed, the seasons before it
  // and the attempt, fitted to the grid, the rounds and the race length it started with
  const drawSeed = career.seed ^ (index * 31) ^ season.attempt;
  if (!objectiveDraws(drawSeed, series, gridSize, cs.length).includes(JSON.stringify(objectives))) refuse("objectives", `${at}: objectives`);

  const state = seasonStateOf(season, rivals);
  const rows = seasonStandings(state);
  const place = rows.findIndex((row) => row.who === "me") + 1;
  const promoted = place <= promotionPlaces(series, gridSize);
  if (place !== season.position || promoted !== season.promoted) refuse("standings", `${at}: place or promotion`);
  if (seasonScore(state, series, promoted).score !== season.score) refuse("seasonScore", `${at}: score`);
  return season;
}

/** A season's summary (version 1, or kept without its rounds): its place on the ladder only */
function summaryOf(raw: Record<string, unknown>, index: number, discipline: CareerDisciplineId): { seriesId: string; attempt: number; promoted: boolean } {
  const at = `season ${index + 1}`;
  const series = typeof raw.seriesId === "string" ? seriesById(raw.seriesId) : undefined;
  if (!series || series.discipline !== discipline) return refuse("series", `${at}: series`);
  if (!isInt(raw.attempt, 1, MAX_ATTEMPTS)) refuse("ladder", `${at}: attempt`);
  if (!isBool(raw.promoted)) refuse("malformed", `${at}: promoted`);
  return { seriesId: series.id, attempt: raw.attempt as number, promoted: raw.promoted as boolean };
}

/**
 * The seasons in ladder order: the first a first attempt; after a promotion a first attempt in a series the one before
 * leads to; after a season missed the next attempt in the same series; nothing after the top of a ladder or a third miss
 */
function checkLadder(seasons: readonly { seriesId: string; attempt: number; promoted: boolean }[]): CareerBoardStatus {
  seasons.forEach((s, i) => {
    const at = `season ${i + 1}`;
    if (i === 0) {
      if (s.attempt !== 1) refuse("ladder", `${at}: a career starts on its first attempt`);
      return;
    }
    const prev = seasons[i - 1];
    const prevSeries = seriesById(prev.seriesId)!;
    if (prev.promoted) {
      if (prevSeries.final) refuse("ladder", `${at}: a season after the top of the ladder`);
      if (s.attempt !== 1 || !reachable(prevSeries).has(s.seriesId)) refuse("ladder", `${at}: not a series the promotion opens`);
    } else {
      if (prev.attempt >= MAX_ATTEMPTS) refuse("ladder", `${at}: a season after the last attempt`);
      if (s.seriesId !== prev.seriesId || s.attempt !== prev.attempt + 1) refuse("ladder", `${at}: not the next attempt`);
    }
  });
  const last = seasons[seasons.length - 1];
  if (!last) return "active";
  if (last.promoted && seriesById(last.seriesId)?.final) return "complete";
  if (!last.promoted && last.attempt >= MAX_ATTEMPTS) return "over";
  return "active";
}

/** The career a payload describes, checked; or why it was refused */
export function checkCareer(raw: unknown): CareerCheck {
  try {
    return { ok: true, career: checkCareerOrThrow(raw) };
  } catch (err) {
    if (err instanceof Refusal) return { ok: false, code: err.code, error: err.message };
    throw err;
  }
}

function checkCareerOrThrow(raw: unknown): CheckedCareer {
  if (!isRecord(raw)) return refuse("malformed", "career");
  if (raw.v !== CAREER_BOARD_PAYLOAD_VERSION) refuse("version", "payload version");
  if (typeof raw.id !== "string" || !CAREER_ID_RE.test(raw.id)) refuse("malformed", "career id");
  if (!(CAREER_DISCIPLINES as readonly unknown[]).includes(raw.discipline)) refuse("series", "discipline");
  const discipline = raw.discipline as CareerDisciplineId;
  if (!isInt(raw.seed, -(2 ** 31), 2 ** 32 - 1)) refuse("malformed", "seed");
  if (!Array.isArray(raw.seasons) || raw.seasons.length < 1 || raw.seasons.length > MAX_SEASONS) refuse("malformed", "seasons");
  const career = { discipline, seed: raw.seed as number };
  const seasons = raw.seasons as unknown[];
  // The ladder first, from every season (version 1 ones too): then each version 2 season in full
  const ladder = seasons.map((s, i) => {
    if (!isRecord(s) || (s.scoring !== 1 && s.scoring !== 2)) return refuse("malformed", `season ${i + 1}`);
    return summaryOf(s, i, discipline);
  });
  const status = checkLadder(ladder);
  const scored: CareerBoardSeasonV2[] = [];
  seasons.forEach((s, i) => {
    if ((s as Record<string, unknown>).scoring === 2) scored.push(checkSeasonV2(s as Record<string, unknown>, i, career));
  });
  if (!scored.length) refuse("noScoredSeason", "no season scored on version 2");
  // Where the career got to: the highest tier raced, its latest season there
  let top = ladder[0].seriesId;
  for (const s of ladder) if (seriesById(s.seriesId)!.tier >= seriesById(top)!.tier) top = s.seriesId;
  const detail: CareerBoardDetail = {
    seasons: scored.map(
      (s): CareerBoardDetailSeason => ({
        seriesId: s.seriesId,
        attempt: s.attempt,
        position: s.position,
        gridSize: s.gridSize,
        promoted: s.promoted,
        car: s.car,
        score: s.score,
        rounds: s.rounds.map((r) => ({
          trackId: r.trackId,
          grid: r.grid,
          position: r.position,
          dnf: r.dnf,
          laps: r.laps,
          lapsCompleted: r.lapsCompleted,
          cleanLaps: r.cleanLaps ?? null,
          incidents: r.incidents ?? null,
          mult: r.mult,
          score: r.score,
        })),
      })
    ),
  };
  return {
    id: raw.id as string,
    discipline,
    score: scored.reduce((a, s) => a + s.score, 0),
    seasons: scored.length,
    oldSeasons: ladder.length - scored.length,
    topSeries: top,
    status,
    detail,
  };
}
