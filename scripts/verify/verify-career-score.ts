/**
 * The career's race scoring version 2 (src/lib/career/score-v2.ts) and adaptive AI (src/lib/career/adaptive-ai.ts):
 *   - the worked maximum: a pole-to-flag win, every lap led and clean, scores 740 performance and 100 in bonuses;
 *   - each line is linear in what it counts and safe at its edges (a DNF, no qualifying, a lap short, a grid of two, a
 *     retirement's empty round, no laps at all), the lines add up to what is multiplied, and every score is whole;
 *   - the multiplier's parts, the retry factor and its floor;
 *   - version 1 through the dispatcher is `raceScore` exactly;
 *   - adaptive AI: its start and range, the +3 / -2 step, qualifying never lowering it, the fixed level kept for old
 *     builds always a legal old value, its multiplier under Expert's 26 and never falling as the skill rises, and the
 *     test day's calibration agreeing with `testTargetMs` (the game's own pace relation).
 *
 *   npx tsx scripts/verify/verify-career-score.ts
 */
import {
  AI_LEVELS,
  CAREER_SERIES,
  aiSkillFor,
  seriesById,
  type AiLevel,
  type CareerContent,
  type CareerSeries,
  type RaceLength,
} from "../../src/lib/career/ladder";
import {
  newCareer,
  promotionPlaces,
  raceScore,
  testTargetMs,
  updateRaceSettings,
  type CareerRun,
  type RaceSettings,
} from "../../src/lib/career/career-state";
import { rivalPace } from "../../src/lib/career/rivals";
import {
  incidentsMult,
  linePoints,
  raceMultiplierPartsV2,
  raceScoreFor,
  raceScoreV2,
  retryFactor,
  scoringVersionOf,
  type RaceScoreBreakdown,
  type ScoreContextV2,
  type ScoredRoundV2,
} from "../../src/lib/career/score-v2";
import {
  adaptiveAiMultiplier,
  adaptiveRange,
  ADAPTIVE_DEADBAND,
  calibrateFromRace,
  calibrateFromTestDay,
  withinDeadband,
  calibrationState,
  clampAdaptiveSkill,
  fieldPace,
  fieldSkillOf,
  fixedLevelFor,
  medianOf,
  promotionRivalPace,
  skillForFieldPace,
  startingAdaptiveSkill,
} from "../../src/lib/career/adaptive-ai";
import type { DamageLevel } from "../../src/lib/sim/car-damage";
import { LINE_CHECK_REF_BASE } from "../../src/lib/sim/qualifying";

let failures = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? "  ok " : "FAIL "} ${name}${!ok && detail ? `: ${detail}` : ""}`);
};

// A seeded source for the sweeps (the same cases every run)
let seed = 12345;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));

const gt3 = seriesById("gt3_europe")!;
const race = (p: Partial<ScoreContextV2["race"]> = {}): ScoreContextV2["race"] => ({
  aiLevel: "expert",
  damage: "full",
  raceLength: "full",
  qualifying: 5,
  ...p,
});
const ctx = (p: Partial<ScoreContextV2> = {}): ScoreContextV2 => ({ gridSize: 10, race: race(), series: gt3, ...p });
const perfect: ScoredRoundV2 = {
  position: 1,
  grid: 1,
  laps: 10,
  lapsCompleted: 10,
  lapsLed: 10,
  fastestLap: true,
  dnf: false,
  cleanLaps: 10,
  avgPos: 1,
  incidents: 0,
  realism: "full",
  retries: 0,
};
const sumLines = (b: RaceScoreBreakdown) => b.lines.reduce((a, l) => a + l.points, 0);

// ---- The worked maximum
console.log("worked maximum");
{
  const b = raceScoreV2(perfect, ctx());
  check("perfect race: 100 + 200 + 300 + 40 + 40 + 60 = 740 performance", b.performance === 740, `${b.performance}`);
  check("its lines: completed 100, clean 200, led 300, average place 40, grid 40, finish 60", [
    ["completed", 100],
    ["cleanLaps", 200],
    ["led", 300],
    ["avgPos", 40],
    ["grid", 40],
    ["finish", 60],
  ].every(([id, v]) => linePoints(b, id as never) === v));
  check("bonuses: win 50 + fastest lap 20 + clean race 30, no podium on top of the win", b.bonuses === 100 && linePoints(b, "win") === 50 && linePoints(b, "fastestLap") === 20 && linePoints(b, "cleanRace") === 30 && linePoints(b, "podium") === 0);
  check("total 840", b.total === 840);
  check("multiplier: Expert 26 + full length 6 + full damage 3 + no incidents 3 + full realism 2 = 40", b.multBase === 40 && b.mult === 40 && b.retryFactor === 1, `${b.multBase} ${b.mult}`);
  check("score 840 x 40 = 33600", b.score === 33600, `${b.score}`);
  check("version 2, fixed AI", b.version === 2 && !b.adaptive);
}

// ---- Lines
console.log("lines");
{
  const at = (p: Partial<ScoredRoundV2>, c: Partial<ScoreContextV2> = {}) => raceScoreV2({ ...perfect, ...p }, ctx(c));
  check("laps completed: 10 a lap of 10", [0, 3, 7, 10].every((k) => linePoints(at({ lapsCompleted: k, cleanLaps: 0, lapsLed: 0 }), "completed") === 10 * k));
  check("clean laps: 20 a lap of 10", [0, 3, 7, 10].every((k) => linePoints(at({ cleanLaps: k }), "cleanLaps") === 20 * k));
  check("laps led: 30 a lap of 10", [0, 3, 7, 10].every((k) => linePoints(at({ lapsLed: k }), "led") === 30 * k));
  check("clean laps never more than the laps completed", linePoints(at({ lapsCompleted: 4, cleanLaps: 10 }), "cleanLaps") === 80);
  check("laps led never more than the race's laps", linePoints(at({ lapsLed: 14 }), "led") === 300);
  check("average place: linear from first (40) to last (0)", [1, 4, 5.5, 10].every((p) => linePoints(at({ avgPos: p }), "avgPos") === Math.round((40 * (10 - p)) / 9)));
  check("average place beyond the grid scores 0, never below", linePoints(at({ avgPos: 14 }), "avgPos") === 0);
  check("grid: linear from pole (40) to last (0)", [1, 2, 4, 10].every((g) => linePoints(at({ grid: g }), "grid") === Math.round((40 * (10 - g)) / 9)));
  check("finish: linear from first (60) to last (0)", [1, 2, 4, 10].every((p) => linePoints(at({ position: p }), "finish") === Math.round((60 * (10 - p)) / 9)));
  check("no qualifying: no grid points, even from the front", linePoints(at({ grid: 1 }, { race: race({ qualifying: 0 }) }), "grid") === 0);
  // A DNF
  const dnf = at({ dnf: true, position: 1, lapsCompleted: 6, cleanLaps: 6, lapsLed: 6, avgPos: 1, fastestLap: true, incidents: 0 });
  check("DNF: no finish points, no win, podium, fastest lap or clean-race bonus", linePoints(dnf, "finish") === 0 && dnf.bonuses === 0);
  check("DNF: the laps run before still count", linePoints(dnf, "completed") === 60 && linePoints(dnf, "cleanLaps") === 120 && linePoints(dnf, "led") === 180 && linePoints(dnf, "avgPos") === 40);
  // A lap short (lapped)
  const short = at({ position: 4, lapsCompleted: 9, cleanLaps: 9, lapsLed: 0, avgPos: 4 });
  check("a lap short: 90 for laps, 180 clean, still classified", linePoints(short, "completed") === 90 && linePoints(short, "cleanLaps") === 180 && linePoints(short, "finish") === 40);
  // Podium
  check("P2 and P3: podium 25, no win", [2, 3].every((p) => linePoints(at({ position: p }), "podium") === 25 && linePoints(at({ position: p }), "win") === 0));
  check("P4: no podium", linePoints(at({ position: 4 }), "podium") === 0);
  // A grid of two
  const two = (p: Partial<ScoredRoundV2>) => raceScoreV2({ ...perfect, ...p }, ctx({ gridSize: 2 }));
  check("grid of 2: first 60 / last 0 to finish, pole 40 / last 0", linePoints(two({}), "finish") === 60 && linePoints(two({ position: 2 }), "finish") === 0 && linePoints(two({ grid: 2 }), "grid") === 0);
  check("grid of 2: average place 1.5 is half (20)", linePoints(two({ avgPos: 1.5 }), "avgPos") === 20);
  check("grid of 1: alone is first", linePoints(raceScoreV2(perfect, ctx({ gridSize: 1 })), "finish") === 60);
  // A retirement's round (retireFromRound: last, DNF, nothing run) and other empty ones
  const retired = raceScoreV2({ position: 10, grid: 10, laps: 12, lapsCompleted: 0, lapsLed: 0, fastestLap: false, dnf: true }, ctx());
  check("a retirement scores 0 (no NaN)", retired.score === 0 && retired.total === 0 && Number.isFinite(retired.mult));
  const noLaps = raceScoreV2({ ...perfect, laps: 0, lapsCompleted: 0, cleanLaps: 0, lapsLed: 0 }, ctx());
  check("a race of 0 laps: no NaN anywhere", Number.isFinite(noLaps.score) && noLaps.lines.every((l) => Number.isFinite(l.points)));
  check("no average place without a completed lap", linePoints(at({ lapsCompleted: 0, cleanLaps: 0, lapsLed: 0, avgPos: 1, dnf: true }), "avgPos") === 0);
  // Fields an older round lacks
  const bare = raceScoreV2({ position: 1, grid: 1, laps: 10, lapsCompleted: 10, lapsLed: 10, fastestLap: true, dnf: false }, ctx());
  check("without the new fields: no clean laps, no average place, no clean-race bonus", linePoints(bare, "cleanLaps") === 0 && linePoints(bare, "avgPos") === 0 && linePoints(bare, "cleanRace") === 0);
  check("without the new fields: no incidents or realism part", bare.multParts.find((p) => p.id === "incidents")!.value === 0 && bare.multParts.find((p) => p.id === "realism")!.value === 0);
  check("an incident loses the clean-race bonus", linePoints(at({ incidents: 1 }), "cleanRace") === 0);
  check("no clean lap (the autopilot drove them all): no clean-race bonus, with one it is paid", linePoints(at({ incidents: 0, cleanLaps: 0 }), "cleanRace") === 0 && linePoints(at({ incidents: 0, cleanLaps: 1 }), "cleanRace") === 30);
}

// ---- Multiplier
console.log("multiplier");
{
  check("incidents: 0 → 3, 1-2 → 2, 3-4 → 1, more → 0, unknown → 0", [3, 2, 2, 1, 1, 0, 0].every((v, i) => incidentsMult(i) === v) && incidentsMult(undefined) === 0);
  const noClean = raceMultiplierPartsV2({ race: race(), series: gt3 }, { incidents: 0, cleanLaps: 0 });
  check("incidents part: 0 for a race without a clean lap (an autopilot race), whatever the count", noClean.incidents === 0 && raceMultiplierPartsV2({ race: race(), series: gt3 }, { incidents: 0, cleanLaps: 1 }).incidents === 3);
  check("…clean laps not recorded: by the count alone", raceMultiplierPartsV2({ race: race(), series: gt3 }, { incidents: 0 }).incidents === 3);
  const realism = (r: "casual" | "standard" | "full") => raceMultiplierPartsV2({ race: race(), series: gt3 }, { realism: r }).realism;
  check("realism: casual 0, standard 1, full 2", realism("casual") === 0 && realism("standard") === 1 && realism("full") === 2);
  const ai = (l: AiLevel) => raceMultiplierPartsV2({ race: race({ aiLevel: l }), series: gt3 }).ai;
  check("fixed AI: low 8, medium 14, high 20, expert 26", ai("low") === 8 && ai("medium") === 14 && ai("high") === 20 && ai("expert") === 26);
  const len = (l: RaceLength) => raceMultiplierPartsV2({ race: race({ raceLength: l }), series: gt3 }).length;
  check("length: 0 / 2 / 4 / 6", len("short") === 0 && len("medium") === 2 && len("long") === 4 && len("full") === 6);
  const dmg = (d: DamageLevel) => raceMultiplierPartsV2({ race: race({ damage: d }), series: gt3 }).damage;
  check("damage: 0 / 1 / 3", dmg("off") === 0 && dmg("reduced") === 1 && dmg("full") === 3);
  check("retry factor: 1, 0.85, 0.7225, 0.614125", retryFactor(0) === 1 && retryFactor(1) === 0.85 && Math.abs(retryFactor(2) - 0.7225) < 1e-12 && Math.abs(retryFactor(3) - 0.614125) < 1e-12);
  check("retry factor's floor: 0.55 from the fourth mulligan", retryFactor(4) === 0.55 && retryFactor(6) === 0.55 && retryFactor(99) === 0.55);
  check("retry factor: none, negative or unknown counts as none", retryFactor(undefined) === 1 && retryFactor(-2) === 1 && retryFactor(NaN) === 1);
  const r2 = raceScoreV2({ ...perfect, retries: 2 }, ctx());
  check("two mulligans: 40 x 0.7225 = 28.9, score 840 x 28.9 = 24276", r2.mult === 28.9 && r2.score === 24276 && r2.retries === 2, `${r2.mult} ${r2.score}`);
  const adaptiveCtx = ctx({ race: race({ adaptive: true, aiLevel: "high" }), adaptiveSkill: gt3.skill });
  const ad = raceScoreV2(perfect, adaptiveCtx);
  check("adaptive at the series' own skill: AI part 20 (High's), adaptive marked", ad.multParts[0].value === 20 && ad.adaptive);
  check("adaptive without a skill falls back to the fixed level", raceScoreV2(perfect, ctx({ race: race({ adaptive: true, aiLevel: "medium" }) })).multParts[0].value === 14);
}

// ---- Sweeps: whole scores, lines that add up
console.log("sweeps");
{
  let whole = true;
  let adds = true;
  let product = true;
  let bounded = true;
  for (let k = 0; k < 3000; k++) {
    const gridSize = int(2, 12);
    const laps = int(3, 60);
    const done = int(0, laps);
    const dnf = rnd() < 0.2 || done < laps - 1;
    const c = ctx({
      gridSize,
      race: race({ aiLevel: pick(AI_LEVELS), damage: pick(["off", "reduced", "full"] as const), raceLength: pick(["short", "medium", "long", "full"] as const), qualifying: pick([0, 5, 10]), adaptive: rnd() < 0.5 ? true : undefined }),
      series: pick(CAREER_SERIES),
      adaptiveSkill: int(50, 100),
    });
    const r: ScoredRoundV2 = {
      position: int(1, gridSize),
      grid: int(1, gridSize),
      laps,
      lapsCompleted: done,
      lapsLed: int(0, done),
      fastestLap: rnd() < 0.2,
      dnf,
      cleanLaps: rnd() < 0.9 ? int(0, done) : undefined,
      avgPos: rnd() < 0.9 ? 1 + rnd() * (gridSize - 1) : undefined,
      incidents: rnd() < 0.9 ? int(0, 8) : undefined,
      realism: rnd() < 0.9 ? pick(["casual", "standard", "full"] as const) : undefined,
      retries: int(0, 6),
    };
    const b = raceScoreV2(r, c);
    if (!Number.isInteger(b.score) || !b.lines.every((l) => Number.isInteger(l.points))) whole = false;
    if (sumLines(b) !== b.total || b.performance + b.bonuses !== b.total) adds = false;
    if (b.score !== Math.round(b.total * b.mult) || Math.abs(b.mult - Math.round(b.multBase * b.retryFactor * 100) / 100) > 1e-9) product = false;
    if (b.performance < 0 || b.performance > 740 || b.bonuses < 0 || b.bonuses > 100 || b.multBase > 40) bounded = false;
  }
  check("3000 races: every score and line a whole number", whole);
  check("3000 races: the lines add up to the total multiplied", adds);
  check("3000 races: score = round(total x mult), mult = base x retry factor to 2 decimals", product);
  check("3000 races: performance 0..740, bonuses 0..100, multiplier at most 40", bounded);
  // The same inputs give the same score
  const a = raceScoreV2(perfect, ctx({ race: race({ adaptive: true }), adaptiveSkill: 91 }));
  const b = raceScoreV2(perfect, ctx({ race: race({ adaptive: true }), adaptiveSkill: 91 }));
  check("deterministic", JSON.stringify(a) === JSON.stringify(b));
}

// ---- Version 1 through the dispatcher
console.log("version 1 unchanged");
{
  let same = true;
  let detail = "";
  for (let k = 0; k < 2000; k++) {
    const gridSize = int(4, 12);
    const laps = int(3, 40);
    const raceSettings: RaceSettings = {
      raceLength: pick(["short", "medium", "long", "full"] as const),
      aiLevel: pick(AI_LEVELS),
      damage: pick(["off", "reduced", "full"] as const),
      gridSize,
      qualifying: pick([0, 5, 10]) as RaceSettings["qualifying"],
    };
    const r = {
      position: int(1, gridSize),
      grid: int(1, gridSize),
      lapsLed: int(0, laps),
      lapsCompleted: int(0, laps),
      laps,
      penaltyS: pick([0, 0, 2, 3, 5, 30]),
      dnf: rnd() < 0.15,
      fastestLap: rnd() < 0.2,
      cleanLaps: int(0, laps),
      incidents: int(0, 5),
      retries: int(0, 3),
    };
    const v1 = raceScore(r, gridSize, raceSettings);
    for (const version of [undefined, 1] as const) {
      const b = raceScoreFor(version, r, { gridSize, race: raceSettings, series: gt3 });
      const p = b.v1!;
      const ok =
        b.version === 1 &&
        b.score === v1.score &&
        b.mult === v1.mult &&
        b.total === v1.total &&
        p.finish === v1.finish && p.grid === v1.grid && p.led === v1.led && p.completed === v1.completed && p.clean === v1.clean && p.podium === v1.podium &&
        linePoints(b, "finish") === v1.finish && linePoints(b, "grid") === v1.grid && linePoints(b, "led") === v1.led &&
        linePoints(b, "completed") === v1.completed && linePoints(b, "clean") === v1.clean && linePoints(b, "podium") === v1.podium &&
        sumLines(b) === v1.total &&
        b.multParts.reduce((a, m) => a + m.value, 0) === v1.mult;
      if (!ok && same) {
        same = false;
        detail = JSON.stringify({ r, raceSettings, v1, b });
      }
    }
  }
  check("2000 races: version absent or 1 gives raceScore's score, multiplier and every part", same, detail);
  const r = { ...perfect, penaltyS: 0 };
  const settings: RaceSettings = { raceLength: "full", aiLevel: "expert", damage: "full", gridSize: 10, qualifying: 5 };
  check("version 2 through the dispatcher is raceScoreV2", JSON.stringify(raceScoreFor(2, r, { gridSize: 10, race: settings, series: gt3 })) === JSON.stringify(raceScoreV2(r, { gridSize: 10, race: settings, series: gt3 })));
  check("scoring version: absent or 1 → 1, 2 → 2", scoringVersionOf({}) === 1 && scoringVersionOf({ scoring: 1 }) === 1 && scoringVersionOf({ scoring: 2 }) === 2 && scoringVersionOf(null) === 1);
}

// ---- Adaptive AI
console.log("adaptive AI");
{
  const series: readonly CareerSeries[] = CAREER_SERIES;
  check("starts at the series' Medium", series.every((s) => startingAdaptiveSkill(s) === aiSkillFor(s, "medium")));
  check("range: the series' Low to its Expert", series.every((s) => adaptiveRange(s).min === aiSkillFor(s, "low") && adaptiveRange(s).max === aiSkillFor(s, "expert")));
  check("clamped to the range, whole numbers", series.every((s) => clampAdaptiveSkill(s, 0) === aiSkillFor(s, "low") && clampAdaptiveSkill(s, 200) === aiSkillFor(s, "expert") && Number.isInteger(clampAdaptiveSkill(s, s.skill + 0.4))));
  check("field skill: fixed level unless adaptive with a skill", fieldSkillOf(gt3, { aiLevel: "low" }, 95) === aiSkillFor(gt3, "low") && fieldSkillOf(gt3, { aiLevel: "low", adaptive: true }, 91) === 91 && fieldSkillOf(gt3, { aiLevel: "high", adaptive: true }) === aiSkillFor(gt3, "high"));

  // Fixed level for old builds
  let legal = true;
  let nearestBelow = true;
  for (const s of series)
    for (let k = 0; k <= 100; k++) {
      const l = fixedLevelFor(s, k);
      if (!(["low", "medium", "high", "expert"] as const).includes(l)) legal = false;
      const i = AI_LEVELS.indexOf(l);
      const higher = AI_LEVELS[i + 1];
      if (l !== "low" && aiSkillFor(s, l) > k) nearestBelow = false;
      if (higher && aiSkillFor(s, higher) <= k) nearestBelow = false;
    }
  check("fixed level for old builds: always low / medium / high / expert", legal);
  check("fixed level: the highest at or below the skill (Low below Low's)", nearestBelow);
  check("fixed level at each level's own skill is that level", series.every((s) => AI_LEVELS.every((l) => fixedLevelFor(s, aiSkillFor(s, l)) === l)));

  // Multiplier
  check("multiplier at -16 / -8 / 0: 8 / 14 / 20", adaptiveAiMultiplier(gt3, gt3.skill - 16) === 8 && adaptiveAiMultiplier(gt3, gt3.skill - 8) === 14 && adaptiveAiMultiplier(gt3, gt3.skill) === 20);
  check("multiplier capped at 23 (Expert's skill gives 23, not 26)", adaptiveAiMultiplier(gt3, gt3.skill + 7) === 23);
  let under = true;
  let rising = true;
  for (const s of series) {
    let prev = -Infinity;
    for (let k = 0; k <= 100; k++) {
      const m = adaptiveAiMultiplier(s, k);
      if (!(m <= 23 && m < 26)) under = false;
      if (m < prev) rising = false;
      prev = m;
    }
  }
  check("multiplier always under Expert's 26 (at most 23)", under);
  check("multiplier never falls as the skill rises", rising);
  check("multiplier between anchors interpolates (-12 → 11, +3 → 22.6)", adaptiveAiMultiplier(gt3, gt3.skill - 12) === 11 && adaptiveAiMultiplier(gt3, gt3.skill + 3) === 22.6);

  // Calibration state
  check("calibration: start / almost / ready", calibrationState(0) === "start" && calibrationState(1) === "almost" && calibrationState(2) === "almost" && calibrationState(3) === "ready" && calibrationState(0, 1) === "ready");

  // Pace and skill
  let inverse = true;
  for (const own of [0.934, 0.95, 0.976])
    for (let s = 0; s <= 100; s += 5) {
      const p = fieldPace(s, own);
      if (p >= 0.999) continue;
      if (Math.abs(skillForFieldPace(p, own) - s) > 1e-3) inverse = false;
    }
  check("skillForFieldPace inverts fieldPace", inverse);
  check("field pace never falls as the skill rises", [0.934, 0.976].every((own) => Array.from({ length: 100 }, (_, s) => fieldPace(s + 1, own) >= fieldPace(s, own)).every(Boolean)));
  check("median: odd, even, none", medianOf([3, 1, 2]) === 2 && medianOf([4, 1, 3, 2]) === 2.5 && medianOf([]) === null);
  check("promotion rival: the place's pace, quickest first", promotionRivalPace([0.95, 0.97, 0.96, 0.94], 2) === 0.96 && promotionRivalPace([0.95], 4) === 0.95 && promotionRivalPace([], 3) === null);

  // A race: the step
  const own = 0.955;
  const mid = gt3.skill - 4;
  const raceCal = (player: number, quali?: number, skill = mid) =>
    calibrateFromRace(gt3, { skill, playerMedianMs: player, fieldMedianMs: 90000, fieldOwnPace: own, playerQualifyingMs: quali ?? null, fieldQualifyingMedianMs: quali ? 88000 : null });
  check("race on the field's median: skill unchanged", raceCal(90000).skill === mid);
  check("much quicker: +3 at most", raceCal(85000).skill === mid + 3);
  check("much slower: -2 at most", raceCal(96000).skill === mid - 2);
  // The deadband: within 0.3 % of the field's median nothing moves (89.8 s against 90.0 s is 0.22 %)
  check("within the deadband (0.22 % quicker, 0.28 % slower): unchanged", raceCal(89800).skill === mid && raceCal(90250).skill === mid);
  check("just outside it: up by less than the cap, or down", raceCal(89650).skill > mid && raceCal(89650).skill <= mid + 3 && raceCal(90350).skill < mid);
  check("withinDeadband: 0.3 % either way, of the reference", withinDeadband(90270, 90000) && withinDeadband(89730, 90000) && !withinDeadband(90280, 90000) && ADAPTIVE_DEADBAND === 0.003);
  check(
    "a qualifying lap within the deadband of the field's changes nothing",
    calibrateFromRace(gt3, { skill: mid, playerMedianMs: null, fieldMedianMs: 90000, fieldOwnPace: own, playerQualifyingMs: 87800, fieldQualifyingMedianMs: 88000 }).skill === mid
  );
  check("never above Expert's skill, never below Low's", raceCal(80000, undefined, aiSkillFor(gt3, "expert")).skill === aiSkillFor(gt3, "expert") && raceCal(99000, undefined, aiSkillFor(gt3, "low")).skill === aiSkillFor(gt3, "low"));
  check("no clean race lap: unchanged", calibrateFromRace(gt3, { skill: mid, playerMedianMs: null, fieldMedianMs: 90000, fieldOwnPace: own }).skill === mid);
  let qualiNeverLowers = true;
  let slowQualiNoChange = true;
  for (let k = 0; k < 500; k++) {
    const player = 86000 + rnd() * 8000;
    const skill = int(aiSkillFor(gt3, "low"), aiSkillFor(gt3, "expert"));
    const q = 84000 + rnd() * 8000;
    const without = raceCal(player, undefined, skill);
    const withQ = raceCal(player, q, skill);
    if (withQ.skill < without.skill) qualiNeverLowers = false;
    // A qualifying lap slower than the race pace stands for (in the same ratio to its field) changes nothing
    const slowQ = (player / 90000) * 88000 + 500;
    if (raceCal(player, slowQ, skill).skill !== without.skill) slowQualiNoChange = false;
  }
  check("qualifying never lowers the skill (500 cases)", qualiNeverLowers);
  check("a slow qualifying lap changes nothing (500 cases)", slowQualiNoChange);
  check("qualifying alone (no clean race lap) can raise it, never lower it", calibrateFromRace(gt3, { skill: mid, playerMedianMs: null, fieldMedianMs: 90000, fieldOwnPace: own, playerQualifyingMs: 80000, fieldQualifyingMedianMs: 88000 }).skill === mid + 3 && calibrateFromRace(gt3, { skill: mid, playerMedianMs: null, fieldMedianMs: 90000, fieldOwnPace: own, playerQualifyingMs: 95000, fieldQualifyingMedianMs: 88000 }).skill === mid);
  let stepped = true;
  for (let k = 0; k < 500; k++) {
    const skill = int(aiSkillFor(gt3, "low"), aiSkillFor(gt3, "expert"));
    const next = raceCal(80000 + rnd() * 20000, rnd() < 0.5 ? 80000 + rnd() * 20000 : undefined, skill).skill;
    if (next - skill > 3 || skill - next > 2 || next < aiSkillFor(gt3, "low") || next > aiSkillFor(gt3, "expert") || !Number.isInteger(next)) stepped = false;
  }
  check("500 races: always within +3 / -2 and the range, a whole number", stepped);

  // The test day, against the game's own target (testTargetMs)
  const club = seriesById("clubCup_europe")!;
  const content: CareerContent = { tracks: new Set(club.calendar), cars: new Set(club.cars) };
  const run0 = newCareer("road", club.id, content, 4242) as CareerRun;
  // The fixed-level path, whatever a new career defaults to (adaptive AI, once wired, sets the field's skill otherwise)
  const at = (level: AiLevel): CareerRun => {
    const r = updateRaceSettings(run0, { aiLevel: level });
    const { adaptiveSkill: _skill, ...season } = r.season as unknown as Record<string, unknown>;
    const { adaptive: _adaptive, ...race } = season.race as Record<string, unknown>;
    void _skill;
    void _adaptive;
    return { ...r, season: { ...season, race } } as unknown as CareerRun;
  };
  const refLap = 100000;
  const target = (level: AiLevel) => testTargetMs(at(level), refLap, LINE_CHECK_REF_BASE)!;
  const season = run0.season!;
  const paces = season.grid.map((id) => rivalPace(run0.rivals.find((r) => r.id === id)!));
  const targetOwn = promotionRivalPace(paces, promotionPlaces(club, season.race.gridSize))!;
  const medium = aiSkillFor(club, "medium");
  const fromTest = (bestMs: number | null, limit: { up: number; down: number } | null = null) =>
    calibrateFromTestDay(club, { skill: startingAdaptiveSkill(club), bestMs, targetMs: target("medium"), targetSkill: medium, targetOwnPace: targetOwn, refBase: LINE_CHECK_REF_BASE }, limit);
  check("test day: on the Medium target → Medium's skill", Math.abs(fromTest(target("medium")).skill - medium) <= 1, `${fromTest(target("medium")).skill} vs ${medium}`);
  check("test day: on the High target → High's skill (testTargetMs's own relation)", Math.abs(fromTest(target("high")).skill - aiSkillFor(club, "high")) <= 1, `${fromTest(target("high")).skill} vs ${aiSkillFor(club, "high")}`);
  check("test day: on the Low target → Low's skill", Math.abs(fromTest(target("low")).skill - aiSkillFor(club, "low")) <= 1, `${fromTest(target("low")).skill} vs ${aiSkillFor(club, "low")}`);
  check("test day: far quicker → Expert's skill (the top), far slower → Low's", fromTest(target("medium") * 0.9).skill === aiSkillFor(club, "expert") && fromTest(target("medium") * 1.1).skill === aiSkillFor(club, "low"));
  check("test day: no clean lap → the start stays", fromTest(null).skill === medium && fromTest(null).target === null);
  check("test day: within the deadband of the target → the target's own skill", fromTest(target("medium") * 0.998).skill === medium && fromTest(target("medium") * 1.002).skill === medium);
  check("test day: just outside it → moved", fromTest(target("medium") * 0.995).skill > medium && fromTest(target("medium") * 1.005).skill < medium);
  check("test day: held to a race's step when asked", fromTest(target("medium") * 0.9, { up: 3, down: 2 }).skill === medium + 3);
  let monotonic = true;
  let prev = Infinity;
  for (let ms = target("medium") * 0.95; ms <= target("medium") * 1.05; ms += 50) {
    const s = fromTest(ms).skill;
    if (s > prev) monotonic = false;
    prev = s;
  }
  check("test day: a slower best never gives a higher skill", monotonic);
}

console.log(failures ? `\n${failures} check(s) failed, ${passed} passed` : `\nall ${passed} checks passed`);
if (failures) process.exit(1);
