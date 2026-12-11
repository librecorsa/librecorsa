/**
 * Careers a later build wrote (a series or a discipline this build does not have: a fourth Formula series, a rally
 * ladder, a road series to come) through this build's own writers, on the game's real load and store
 * (`loadCareerSave`, `storeCareerSave` over a stand-in localStorage):
 *   - the load settles adaptive AI an older build left half set, in memory only: the stored text is untouched until a
 *     career action, and the later careers are kept through it;
 *   - a test day and its adaptive calibration, a round recorded the way the game records it (`recordCareerOutcome`:
 *     adaptive AI stepped, the season filed after its last round), Retry on the race-done card (a round raced again,
 *     also the season's last round from the run as it was before the season was filed), a mulligan, an unfinished round
 *     settled as a retirement, race settings, a promotion: after each, stored and loaded again, every later career is
 *     there once, byte for byte;
 *   - the account sync: the save after all that combined both ways with the save as written;
 *   - the saves of version 1 (fixtures/career-v1/) load and store byte for byte, as before (the moved Scirocco career,
 *     which migrates, stores what the parse makes of it, as before).
 * The checks shared with the first released build's patch are in verify-career-keep-unread.ts.
 *
 *   npx tsx scripts/verify/verify-career-keep-unread-later.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CarId } from "../../src/lib/cars/car-registry";
import { CAREER_SERIES, type CareerContent } from "../../src/lib/career/ladder";
import {
  CAREER_STORAGE_KEY,
  calibrateFromTestLaps,
  careerSaveText,
  chooseSeries,
  loadCareerSave,
  markRoundStarted,
  newCareer,
  nextRound,
  parseCareerSave,
  racePlan,
  recordTestDay,
  spendMulligan,
  startSeason,
  storeCareerSave,
  updateRaceSettings,
  withRun,
  type CareerRun,
  type CareerSave,
  type RaceOutcome,
} from "../../src/lib/career/career-state";
import { recordCareerOutcome, retireCareerRound, retryCareerRound, type RecordedRound } from "../../src/components/career/career-record";
import { combineCareers } from "../../src/lib/account/save-model";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok " : "FAIL "} ${name}${!ok && detail ? ` — ${detail}` : ""}`);
};

/** The game's localStorage, in memory */
const store = new Map<string, string>();
(globalThis as unknown as { window: unknown }).window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
};

const content: CareerContent = {
  tracks: new Set(CAREER_SERIES.flatMap((s) => s.calendar)),
  cars: new Set(CAREER_SERIES.flatMap((s) => s.cars) as CarId[]),
};
const lapLen = () => 4000;
type Raw = Record<string, unknown> & { id: string };

// ---- The save: this build's careers, and three a later build wrote (made from them: their series or discipline to come)
const DIR = join(__dirname, "fixtures", "career-newer");
const mixed = (JSON.parse(readFileSync(join(DIR, "mixed.json"), "utf8")) as { runs: Raw[] }).runs;
const formula = mixed.find((r) => r.discipline === "formula")!;
const sports = mixed.find((r) => r.discipline === "sportsCar")!;
const stock = mixed.find((r) => (r.season as { seriesId: string }).seriesId === "stockCup")!;
const later: Raw[] = [
  { ...formula, id: "cfuturef4", season: { ...(formula.season as object), seriesId: "formula4" } },
  { ...sports, id: "cfuturerally", discipline: "rally" },
  { ...stock, id: "cfutureroad", season: { ...(stock.season as object), seriesId: "roadFuture" } },
];
const LATER = new Map(later.map((r) => [r.id, JSON.stringify(r)]));
// A season an older build started after an adaptive one: `adaptive` copied, no skill (settled on load)
const halfSet = startSeason(newCareer("road", "clubCup_europe", content, 601)!);
const { adaptiveSkill: _skill, ...olderSeason } = halfSet.season!;
void _skill;
const older: CareerRun = { ...halfSet, season: olderSeason };
const written = JSON.stringify({ v: 1, runs: [later[0], ...mixed.slice(0, 2), later[1], older, later[2], ...mixed.slice(2)], activeId: "cfuturef4" });

/** Stored now: every later career once, byte for byte, and the stored text stable through a load and a store */
function keptLater(step: string): CareerSave {
  const text = store.get(CAREER_STORAGE_KEY) ?? "";
  const runs = (JSON.parse(text) as { runs: Raw[] }).runs;
  const problems: string[] = [];
  for (const [id, t] of LATER) {
    const copies = runs.filter((r) => r.id === id);
    if (copies.length !== 1) problems.push(`${id}: ${copies.length} copies`);
    else if (JSON.stringify(copies[0]) !== t) problems.push(`${id}: changed`);
  }
  const loaded = loadCareerSave();
  if ((loaded.unread ?? []).map((r) => r.id).join(",") !== [...LATER.keys()].join(",")) problems.push(`kept aside: ${(loaded.unread ?? []).map((r) => r.id)}`);
  if (loaded.runs.some((r) => LATER.has(r.id))) problems.push("a later career read as one of ours");
  check(`${step}: later careers kept byte for byte`, problems.length === 0, problems.join("; "));
  return loaded;
}

/** A career action as the hook commits it: `withRun` on the save loaded, stored */
let save: CareerSave;
function commit(step: string, run: CareerRun | null | undefined): CareerRun {
  check(`${step}: the action gives a career`, Boolean(run));
  if (!run) return save.runs[0];
  storeCareerSave(withRun(save, run));
  save = keptLater(step);
  const back = save.runs.find((r) => r.id === run.id)!;
  check(`${step}: our career stored as the action made it`, JSON.stringify(back) === JSON.stringify(run));
  return back;
}

/** The round of `run`'s plan with the player at `place`, version 2's data and a pace */
function outcome(run: CareerRun, place: number) {
  const plan = racePlan(run, lapLen, "ZZZ")!;
  const results: RaceOutcome["results"] = [];
  let pos = 1;
  for (const d of plan.drivers) {
    if (pos === place) results.push({ code: "ZZZ", isPlayer: true, position: pos++, gridPosition: place, lapsCompleted: plan.laps, bestLapMs: 90000 });
    results.push({ code: d.code, isPlayer: false, position: pos++, gridPosition: pos, lapsCompleted: plan.laps, bestLapMs: 91000 + pos });
  }
  const o: RaceOutcome = { results, laps: plan.laps, lapsLed: place === 1 ? 2 : 0, cleanLaps: plan.laps, avgPos: place, incidents: 0, realism: "full" };
  return { plan, o };
}
const PACE = { playerMedianMs: 90000, fieldMedianMs: 90300 };

console.log("A later build's careers through this build's writers");
store.set(CAREER_STORAGE_KEY, written);
save = loadCareerSave();
check("loaded: the later careers kept aside, the career shown kept on one", (save.unread ?? []).length === 3 && save.activeId === "cfuturef4");
const settled = save.runs.find((r) => r.id === older.id)!;
check("loaded: the season an older build left half set is settled in memory", typeof settled.season!.adaptiveSkill === "number");
check("…and the stored text is untouched by the load", store.get(CAREER_STORAGE_KEY) === written);
storeCareerSave(save);
save = keptLater("stored after the load, no action");

let run = commit("race settings changed", updateRaceSettings(settled, { damage: "full" }));
const first = run.season!.settings.circuits[0];
run = commit("a test day lap", recordTestDay(run, { trackId: first, car: run.season!.settings.car, laps: 3, bestMs: 89000, targetMs: 90000, cleanLaps: 3 }));
run = commit("adaptive AI calibrated from the test day", calibrateFromTestLaps(run, { trackId: first, car: run.season!.settings.car, targetMs: 90000, targetSkill: run.season!.adaptiveSkill!, refBase: 1 }));
let { plan, o } = outcome(run, 2);
run = commit("round 1 started", markRoundStarted(run, plan.roundIndex));
let done: RecordedRound | null = recordCareerOutcome(run, plan, o, PACE, content);
run = commit("round 1 recorded (adaptive AI stepped)", done?.run);
run = commit("round 1 raced again from the race-done card (Retry)", retryCareerRound(done?.summaries[0], run, done?.retryBase ?? null));
({ plan, o } = outcome(run, 1));
done = recordCareerOutcome(markRoundStarted(run, plan.roundIndex), plan, o, PACE, content);
run = commit("round 1 recorded again", done?.run);
({ plan } = outcome(run, 1));
run = commit("round 2 started and restarted (a mulligan)", spendMulligan(markRoundStarted(run, plan.roundIndex)));
run = commit("round 2 started and left before the flag", markRoundStarted(run, plan.roundIndex));
run = commit("the unfinished round settled (a retirement)", retireCareerRound(run, plan, content)?.run);
while (run.season && nextRound(run.season) !== null) {
  ({ plan, o } = outcome(run, 1));
  done = recordCareerOutcome(markRoundStarted(run, plan.roundIndex), plan, o, PACE, content);
  run = commit(nextRound(done!.run.season ?? run.season!) === null || done!.summaries.length > 1 ? "the last round recorded, the season filed" : "a round recorded", done?.run);
}
if (done?.retryBase) {
  const retried = retryCareerRound(done.summaries[0], run, done.retryBase);
  check("the season's last round can be raced again (Retry from the run before the season was filed)", retried !== null);
  if (retried) {
    run = commit("the season's last round raced again (Retry)", retried);
    ({ plan, o } = outcome(run, 1));
    done = recordCareerOutcome(markRoundStarted(run, plan.roundIndex), plan, o, PACE, content);
    run = commit("the last round recorded again, the season filed", done?.run);
  }
} else check("the season's last round can be raced again (Retry)", false, "no retry base");
if (!run.season && run.choices.length) {
  run = commit("a promotion chosen", chooseSeries(run, run.choices[0], content));
  run = commit("the next season started", startSeason(run));
} else check("a promotion to choose", false, `status ${run.status} choices ${run.choices}`);

console.log("\nThe account sync");
{
  const now = store.get(CAREER_STORAGE_KEY)!;
  for (const [label, text] of [
    ["this device's first", combineCareers(written, now)],
    ["the cloud's first", combineCareers(now, written)],
  ] as const) {
    const runs = (JSON.parse(text) as { runs: Raw[] }).runs;
    const ok = [...LATER].every(([id, t]) => runs.filter((r) => r.id === id).length === 1 && JSON.stringify(runs.find((r) => r.id === id)) === t);
    const ours = parseCareerSave(JSON.parse(text)).runs.find((r) => r.id === run.id);
    check(`combined with the save as written (${label}): later careers byte for byte, ours the later copy`, ok && JSON.stringify(ours) === JSON.stringify(run));
    store.set(CAREER_STORAGE_KEY, text);
    storeCareerSave(loadCareerSave());
    keptLater(`…loaded and stored on this build (${label})`);
  }
}

console.log("\nSaves of version 1 through the real load and store");
{
  const dir = join(__dirname, "fixtures", "career-v1");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json") && n !== "expect.json")) {
    const text = readFileSync(join(dir, f), "utf8");
    store.set(CAREER_STORAGE_KEY, text);
    const loaded = loadCareerSave();
    storeCareerSave(loaded);
    const after = store.get(CAREER_STORAGE_KEY)!;
    const migrates = f.startsWith("scirocco");
    check(
      `${f}: loaded and stored ${migrates ? "as the parse makes it (it migrates)" : "byte for byte"}`,
      !("unread" in loaded) && (migrates ? after === JSON.stringify(parseCareerSave(JSON.parse(text))) && after !== text : after === text)
    );
    check(`${f}: careerSaveText of the parse is the parse's own text`, careerSaveText(parseCareerSave(JSON.parse(text))) === JSON.stringify(parseCareerSave(JSON.parse(text))));
  }
}

console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
