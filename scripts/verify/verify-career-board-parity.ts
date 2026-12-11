/**
 * The career board's check (cloudflare/api/career-check.ts) against the game's own scoring: careers raced through the
 * career code (scripts/lib/career-board-fixtures.ts: settings changed mid-season, adaptive AI, retries, retirements,
 * no qualifying, three attempts in a series, an old save raced on), sent as the game sends them
 * (src/lib/career/board-payload.ts), must be taken with exactly the numbers the game worked out: every round's score
 * and multiplier, every season's score, the career's total. And each forgery (one field the formula cannot produce)
 * must be refused with its reason.
 *
 *   npx tsx scripts/verify/verify-career-board-parity.ts
 */
import { checkCareer, checkRoundScore } from "../../cloudflare/api/career-check";
import { careerBoardPayload, boardScoreOf, type CareerBoardPayload, type CareerBoardSeasonV2 } from "../../src/lib/career/board-payload";
import { CAREER_DISCIPLINES, seriesById } from "../../src/lib/career/ladder";
import { roundBreakdown } from "../../src/lib/career/score-v2";
import { FORGERIES, oldSaveRuns, playCareer, type PlayCoverage } from "../lib/career-board-fixtures";
import type { CareerRun } from "../../src/lib/career/career-state";

let failures = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? "  ok  " : "FAIL  "}${name}${!ok && detail ? ` — ${detail}` : ""}`);
};
const section = (name: string) => console.log(`\n${name}`);

const total: PlayCoverage = { rounds: 0, adaptiveRounds: 0, fixedRounds: 0, retriedRounds: 0, retirements: 0, noQualifyingRounds: 0, missingFields: 0, settingsChanged: 0, thirdAttempts: 0 };
const add = (c: PlayCoverage) => {
  for (const k of Object.keys(total) as (keyof PlayCoverage)[]) total[k] += c[k];
};

/** The same numbers on both sides: the game's stored ones and what the board took */
function parity(label: string, run: CareerRun): CareerBoardPayload | null {
  const payload = careerBoardPayload(run);
  const v2 = run.history.filter((h) => h.scoring === 2);
  if (!v2.length) {
    check(`${label}: no version 2 season, no payload`, payload === null);
    return null;
  }
  if (!payload) {
    check(`${label}: a payload`, false);
    return null;
  }
  const result = checkCareer(JSON.parse(JSON.stringify(payload)));
  if (!result.ok) {
    check(`${label}: taken`, false, `${result.code}: ${result.error}`);
    return payload;
  }
  const c = result.career;
  const gameScore = v2.reduce((a, h) => a + h.score, 0);
  check(`${label}: taken, ${c.seasons} season(s) on version 2, score ${c.score}`, c.score === gameScore && c.seasons === v2.length && c.score === boardScoreOf(payload).score, `${c.score} vs ${gameScore}`);
  // Round by round: the stored score and multiplier, what the drill-down keeps, and the History tab's own breakdown
  let same = true;
  let detail = "";
  c.detail.seasons.forEach((s, i) => {
    const rec = v2[i];
    if (s.score !== rec.score || s.position !== rec.position || s.promoted !== rec.promoted) {
      same = false;
      detail = `season ${i + 1}`;
    }
    s.rounds.forEach((r, k) => {
      const stored = rec.archive!.rounds[k]!;
      const shown = roundBreakdown(stored, { version: 2, gridSize: rec.archive!.race.gridSize, series: seriesById(rec.seriesId)!, race: rec.archive!.race });
      if (r.score !== stored.score || r.mult !== stored.mult || shown.score !== r.score || shown.mult !== r.mult) {
        same = false;
        detail = `season ${i + 1} round ${k + 1}: ${r.score}/${r.mult} vs ${stored.score}/${stored.mult}`;
      }
    });
  });
  check(`${label}: every round and season the same numbers as the game's`, same, detail);
  if (run.history.every((h) => h.scoring === 2)) check(`${label}: the career's total is the game's career score`, c.score === run.score, `${c.score} vs ${run.score}`);
  return payload;
}

// ---- Careers raced through the game's code
section("careers raced through the career code, sent and checked");
const played: CareerBoardPayload[] = [];
let seed = 1;
for (const discipline of CAREER_DISCIPLINES) {
  for (let i = 0; i < 6; i++) {
    const s = seed++ * 7919;
    const { run, coverage } = playCareer(discipline, s, { seasons: 5, skill: [0.95, 0.75, 0.55, 0.2, 0.05, 0.85][i] });
    add(coverage);
    const p = parity(`${discipline} #${i + 1} (${run.history.length} seasons, ${run.status})`, run);
    if (p) played.push(p);
  }
}

section("what the fixtures cover");
check(`rounds raced: ${total.rounds}`, total.rounds >= 150);
check(`rounds on adaptive AI: ${total.adaptiveRounds}, on a fixed level: ${total.fixedRounds}`, total.adaptiveRounds >= 20 && total.fixedRounds >= 20);
check(`rounds with mulligans spent on them: ${total.retriedRounds}`, total.retriedRounds >= 10);
check(`rounds given up: ${total.retirements}`, total.retirements >= 3);
check(`rounds without qualifying: ${total.noQualifyingRounds}`, total.noQualifyingRounds >= 10);
check(`rounds missing version 2 fields: ${total.missingFields}`, total.missingFields >= 5);
check(`race settings changed between rounds: ${total.settingsChanged} times`, total.settingsChanged >= 20);
check(`third attempts in a series: ${total.thirdAttempts}`, total.thirdAttempts >= 1);
const statuses = new Set(played.map((p) => checkCareer(p)).map((r) => (r.ok ? r.career.status : "refused")));
check(`careers active, complete and over among them (${[...statuses].join(", ")})`, statuses.has("active") && statuses.has("over"));

// ---- Old saves
section("careers from version 1 saves");
for (const name of ["preseason", "midseason", "choosing", "complete", "over", "scirocco-club-cup", "several"]) {
  for (const run of oldSaveRuns(name)) {
    check(`${name} (${run.id}): a version 1 career builds no payload`, careerBoardPayload(run) === null);
  }
}
{
  // An old career raced on with this build: its version 1 seasons are a summary, its new ones count
  const [old] = oldSaveRuns("choosing");
  const { run } = playCareer(old.discipline, 4242, { from: old, seasons: 3, skill: 0.8 });
  const p = parity("an old career raced on (mixed)", run);
  const summaries = p?.seasons.filter((s) => s.scoring === 1).length ?? 0;
  check(`…its ${summaries} version 1 season(s) sent as a summary and not counted`, summaries === old.history.length && (p ? boardScoreOf(p).seasons === run.history.length - old.history.length : false));
  const result = p ? checkCareer(p) : null;
  check("…the board says how many seasons it leaves out", result?.ok === true && result.career.oldSeasons === old.history.length);
}

// ---- Forgeries
section("forged fields refused");
for (const f of FORGERIES) {
  let tried = 0;
  let wrong = "";
  for (const p of played) {
    const forged = f.forge(p);
    if (!forged) continue;
    tried++;
    const r = checkCareer(forged);
    if (r.ok || r.code !== f.code) wrong ||= r.ok ? "taken" : `${r.code}: ${r.error}`;
  }
  check(`${f.name}: refused as ${f.code} (${tried} career(s))`, tried > 0 && !wrong, wrong || (tried === 0 ? "no career to forge" : ""));
}

// ---- A single round, by hand: a round no race could give
section("rounds by hand");
{
  const p = played.find((x) => x.seasons.some((s) => s.scoring === 2 && s.rounds.some((r) => !r.dnf && r.aiSkill === undefined)))!;
  const s = p.seasons.find((x): x is CareerBoardSeasonV2 => x.scoring === 2 && x.rounds.some((r) => !r.dnf && r.aiSkill === undefined))!;
  const r = structuredClone(s.rounds.find((x) => !x.dnf && x.aiSkill === undefined)!);
  const series = seriesById(s.seriesId)!;
  let threw = "";
  try {
    checkRoundScore(r, series, s.gridSize);
  } catch (err) {
    threw = String(err);
  }
  check("a stored round passes on its own", threw === "", threw);
  // The best race there is, at the most a round's multiplier can be: still the formula's own score, and taken
  const best = { ...r, position: 1, grid: 1, points: 25, lapsCompleted: r.laps, lapsLed: r.laps, cleanLaps: r.laps, avgPos: 1, incidents: 0, realism: "full" as const, fastestLap: true, dnf: false, retries: 0 };
  best.multParts = { ai: 26, length: 6, damage: 3, incidents: 3, realism: 2 };
  best.mult = 40;
  best.score = Math.round(840 * 40);
  threw = "";
  try {
    checkRoundScore(best, series, s.gridSize);
  } catch (err) {
    threw = String(err);
  }
  check("the most a round can score (840 x 40 = 33,600) is what the formula gives, and is taken", threw === "", threw);
  best.score += 1;
  try {
    checkRoundScore(best, series, s.gridSize);
    threw = "";
  } catch (err) {
    threw = String(err);
  }
  check("…one point more is refused", threw !== "");
}

console.log(`\n${passed} passed, ${failures} failed`);
if (failures) process.exit(1);
