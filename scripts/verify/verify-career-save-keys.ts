/**
 * Careers an older build cannot read, kept under a second storage key (`librecorsa.career2`): what the released build
 * (fixtures/career-released/, a frozen copy of the career and account sync code players run today) does with that key.
 *
 *   Premise: the released account sync never collects, applies, removes or tombstones a key it does not know, and
 *   carries the cloud's copy of it through every merge (combine, cloud, local), `apply` and `dropsOf`; a device on the
 *   released build syncing with a newer or an older copy of the key in its storage regresses neither copy. Checked
 *   with a fresh sync state and with one the released build wrote: it holds. Checked with one the new build would
 *   have written on the same device (its `librecorsa.syncState` is shared by every build and tab of the device): it
 *   does NOT hold. The released collect tombstones a key that state lists, and the cloud's copy goes. Those checks
 *   ("UNSAFE") pin the released behaviour: they pass because the hazard is real, and they are the reason careers are
 *   NOT kept under a second key. Passing here never means a second key is safe.
 *
 *   An older build on a season the new build started (review 1, findings 3 and 4), with the released functions:
 *   - a mulligan counted on one round never discounts another (the released `recordRound` leaves the count behind);
 *   - adaptive AI an older build left half set: a season it started (adaptive copied, no skill) starts adaptive AI the
 *     first time the new code plans a race; a fixed level it picked (it keeps `adaptive` beside it) stays fixed.
 *   - `released.ts`, the series the released build knows, is exactly the frozen ladder's.
 *   A build without the keep-unread patch (the frozen code, "UNPATCHED"): it drops a Formula career and, after one
 *   career action, the new build finds it gone. Recorded as the reason the patch ships first, never as acceptable.
 *
 *   npx tsx scripts/verify/verify-career-save-keys.ts
 */
import type { SaveDoc } from "../../src/lib/account/api-types";
import type { CarId } from "../../src/lib/cars/car-registry";
import { CAREER_SERIES, aiSkillFor, seriesById, startingSeries, type CareerContent } from "../../src/lib/career/ladder";
import {
  parseCareerSave,
  chooseSeries,
  markRoundStarted,
  nextRound,
  newCareer,
  racePlan,
  recordRound,
  settleAdaptive,
  spendMulligan,
  startSeason,
  updateRaceSettings,
  updateSeasonSettings,
  type CareerRacePlan,
  type CareerRun,
  type CareerSave,
  type RaceOutcome,
} from "../../src/lib/career/career-state";
import { fixedLevelFor } from "../../src/lib/career/adaptive-ai";
import { RELEASED_DISCIPLINES, RELEASED_SERIES_IDS } from "../../src/lib/career/released";
import { recordCareerOutcome } from "../../src/components/career/career-record";
import * as released from "./fixtures/career-released/save-model";
import * as releasedCareer from "./fixtures/career-released/career-state";
import * as releasedLadder from "./fixtures/career-released/ladder";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok " : "FAIL "} ${name}${!ok && detail ? ` — ${detail}` : ""}`);
};

const K1 = "librecorsa.career";
const K2 = "librecorsa.career2";

/** An in-memory localStorage */
class MemStorage implements released.StorageLike {
  readonly data = new Map<string, string>();
  constructor(init: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(init)) this.data.set(k, v);
  }
  get length() {
    return this.data.size;
  }
  key(i: number) {
    return [...this.data.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

const saveText = (runs: { id: string; updatedAt: number; tag: string }[]) => JSON.stringify({ v: 1, runs, activeId: runs[0]?.id ?? null });
const OLDER2 = saveText([{ id: "f1", updatedAt: 100, tag: "older" }]);
const NEWER2 = saveText([{ id: "f1", updatedAt: 200, tag: "newer" }]);
const ROAD1 = saveText([{ id: "r1", updatedAt: 50, tag: "road" }]);

/** A cloud save holding both career keys (and a race history, so it is not empty) */
function cloudDoc(k2: string, t2: number): SaveDoc {
  const doc = released.emptySave(1000, "other device");
  doc.keys[K1] = { value: ROAD1, t: 10 };
  doc.keys[K2] = { value: k2, t: t2 };
  doc.keys["librecorsa.raceHistory"] = { value: "[]", t: 10 };
  return doc;
}

/**
 * One sync of a device on the released build, as its sync engine runs it (sync-engine.ts): collect, combine with the
 * cloud's save (`choice`, `base`), apply the result with `dropsOf`, read back, the new base
 */
function releasedSync(storage: MemStorage, state: released.SyncState, cloud: SaveDoc, choice: "combine" | "cloud" | "local", base: released.SyncBase | null, now: number) {
  const mine = released.collect(storage, state, { now, savedBy: "released device" });
  const result = released.combineSaves(mine.doc, cloud, choice, { base });
  const done = released.apply(storage, result, mine.state, released.dropsOf(mine.doc, result));
  const after = released.collect(storage, done.state, { now, savedBy: "released device" });
  const nextBase = released.nextBase(result, mine.doc, after.doc, base);
  return { local: mine.doc, result, state: after.state, base: nextBase };
}

// ---------------------------------------------------------------------------------------------------------------
console.log("Premise: the released account sync and a second career key");

check("released classifyKey does not know librecorsa.career2", released.classifyKey(K2) === null && !released.isSyncedKey(K2));

{
  // A device that ran only the released build: a fresh sync state
  const storage = new MemStorage({ [K1]: ROAD1, [K2]: OLDER2 });
  const got = released.collect(storage, released.emptySyncState(), { now: 5000, savedBy: "d" });
  check("released collect leaves career2 out of the save", got.doc.keys[K2] === undefined);
  check("released collect does not tombstone career2 (fresh sync state)", got.doc.removed[K2] === undefined && got.state.removed[K2] === undefined);
  // Collected again later, by a sync state it wrote itself
  const again = released.collect(storage, got.state, { now: 6000, savedBy: "d" });
  check("released collect does not tombstone career2 (a sync state the released build wrote)", again.doc.removed[K2] === undefined);

  const doc = cloudDoc(NEWER2, 300);
  const applied = released.apply(storage, doc, got.state);
  check("released apply does not write career2", storage.getItem(K2) === OLDER2 && applied.state.keys[K2] === undefined);
  const gone = released.emptySave(1, "x");
  gone.removed[K2] = 9999;
  released.apply(storage, gone, got.state, { [K2]: OLDER2 });
  check("released apply does not remove career2 (a cloud tombstone, a drop)", storage.getItem(K2) === OLDER2);

  for (const choice of ["combine", "cloud", "local"] as const) {
    const res = released.combineSaves(got.doc, doc, choice, {});
    check(`released combineSaves (${choice}) keeps the cloud's career2`, res.keys[K2]?.value === NEWER2 && res.removed[K2] === undefined);
    check(`released dropsOf (${choice}) never names career2`, released.dropsOf(got.doc, res)[K2] === undefined);
  }
}

// The worst cases: the cloud's copy newer than the device's, and the device's newer than the cloud's
for (const [label, local2, cloud2] of [
  ["cloud newer, device older", OLDER2, NEWER2],
  ["device newer, cloud older", NEWER2, OLDER2],
] as const) {
  for (const choice of ["combine", "cloud", "local"] as const) {
    const storage = new MemStorage({ [K1]: ROAD1, [K2]: local2 });
    const first = released.collect(storage, released.emptySyncState(), { now: 5000, savedBy: "d" });
    const s = releasedSync(storage, first.state, cloudDoc(cloud2, 300), choice, null, 6000);
    check(
      `released sync (${choice}), ${label}: neither copy regressed`,
      s.result.keys[K2]?.value === cloud2 && s.result.removed[K2] === undefined && storage.getItem(K2) === local2,
      `cloud ${s.result.keys[K2]?.value ?? "removed"}, device ${storage.getItem(K2)}`
    );
  }
}

{
  // The same device ran the new build before (a cached tab of the released build beside it, or a rollback): the
  // new build's sync registers career2 as a synced key, so the shared sync state it leaves holds career2 among the
  // keys it saw and in the account's base, exactly as its collect and nextBase record any synced key
  const storage = new MemStorage({ [K1]: ROAD1, [K2]: NEWER2 });
  const fresh = released.collect(storage, released.emptySyncState(), { now: 5000, savedBy: "d" });
  const h2 = released.hashText(NEWER2);
  const newBuildState: released.SyncState = { ...fresh.state, keys: { ...fresh.state.keys, [K2]: { h: h2, t: 4000 } } };
  const newBuildBase: released.SyncBase = { keys: { [K1]: released.hashText(ROAD1), [K2]: h2 }, settings: {} };
  const got = released.collect(storage, newBuildState, { now: 7000, savedBy: "released tab" });
  // FOUND 9 Dec 2026: this is where the premise fails. The released collect tombstones every key the shared sync state
  // lists in `keys` that it did not collect itself, known or not; `carryUnknown` then lets that tombstone (stamped now)
  // beat the cloud's value. These checks hold the released code's behaviour as a fact: whatever design syncs a second
  // career key must never let the new build list it in `SyncState.keys` (or the cloud loses it)
  check(
    "UNSAFE, why there is no second career key: released collect tombstones career2 when the new build's sync state lists it in keys",
    got.doc.removed[K2] === 7000 && got.state.keys[K2] === undefined,
    `removed[career2] = ${got.doc.removed[K2]}`
  );
  const cloud = cloudDoc(NEWER2, 4000);
  const res = released.combineSaves(got.doc, cloud, "combine", { base: newBuildBase });
  check(
    "UNSAFE, why there is no second career key: that released sync drops the cloud's career2 (the tombstone wins: newer than the value)",
    res.keys[K2] === undefined && res.removed[K2] === 7000,
    `cloud keys[career2] ${res.keys[K2] ? "kept" : "gone"}, removed[career2] = ${res.removed[K2]}`
  );
  // The device's own copy stays (the released apply never removes an unknown key), but every other device whose copy
  // is still its base takes the cloud's removal at its next sync (save-model.ts combineValues: a side at the base
  // takes the other side) and its apply deletes the key there
  released.apply(storage, res, got.state, released.dropsOf(got.doc, res));
  check("for the record: the released device itself keeps its storage copy", storage.getItem(K2) === NEWER2);
}

// ---------------------------------------------------------------------------------------------------------------
console.log("\nA build WITHOUT the keep-unread patch (the frozen released code): why the patch ships first");
{
  // NOT ACCEPTABLE BEHAVIOUR, RECORDED: the frozen copy is the released build before the patch that keeps careers it
  // cannot read (verify-career-keep-unread.ts). These checks pass because that build loses the newer careers: the
  // reason the patch must be released, and cached builds must carry it, before the new ladders ship
  const content: CareerContent = {
    tracks: new Set(CAREER_SERIES.flatMap((s) => s.calendar)),
    cars: new Set(CAREER_SERIES.flatMap((s) => s.cars) as CarId[]),
  };
  const formula = newCareer("formula", startingSeries("formula", content)[0].id, content, 11);
  const road = newCareer("road", startingSeries("road", content)[0].id, content, 12);
  const save: CareerSave = { v: 1, runs: [formula!, road!], activeId: formula!.id };
  const parsed = releasedCareer.parseCareerSave(JSON.parse(JSON.stringify(save)));
  check(
    "UNPATCHED, why the patch ships first: the released parse drops a Formula career (keeps the road one, shows it)",
    parsed.runs.length === 1 && parsed.runs[0].id === road!.id && parsed.activeId === road!.id,
    `${parsed.runs.map((r) => r.discipline).join(",")} active ${parsed.activeId}`
  );
  // The chain: the new build's save, any career action on the unpatched build (it stores what it parsed), the new build
  // again: the Formula career is gone from the text the account sync then uploads whole
  const acted = releasedCareer.withRun(parsed, releasedCareer.updateRaceSettings(parsed.runs[0], { damage: "full" }));
  const text = JSON.stringify(acted);
  const back = parseCareerSave(JSON.parse(text));
  check(
    "UNPATCHED, why the patch ships first: after one career action there, the new build finds the Formula career gone",
    !text.includes(formula!.id) && back.runs.length === 1 && !back.unread,
    text.slice(0, 80)
  );
  const missing = releasedLadder.CAREER_SERIES.filter((s) => !seriesById(s.id));
  check("every released series id is still in the ladder", missing.length === 0, missing.map((s) => s.id).join(","));
}

// ---------------------------------------------------------------------------------------------------------------
console.log("\nThe series the released build knows (src/lib/career/released.ts)");
{
  const frozen = releasedLadder.CAREER_SERIES.map((s) => s.id);
  check(
    "RELEASED_SERIES_IDS is exactly the frozen ladder's, in both directions",
    frozen.length === RELEASED_SERIES_IDS.length && frozen.every((id) => RELEASED_SERIES_IDS.includes(id)) && RELEASED_SERIES_IDS.every((id) => frozen.includes(id)),
    `${frozen.join(",")} vs ${RELEASED_SERIES_IDS.join(",")}`
  );
  check("RELEASED_DISCIPLINES is exactly the frozen ladder's", JSON.stringify(releasedLadder.CAREER_DISCIPLINES) === JSON.stringify(RELEASED_DISCIPLINES));
  const skills = RELEASED_SERIES_IDS.every((id) => {
    const now = seriesById(id)!;
    const then = releasedLadder.seriesById(id)!;
    return (["low", "medium", "high", "expert"] as const).every((l) => aiSkillFor(now, l) === releasedLadder.aiSkillFor(then, l));
  });
  check("each released series' skill table is the same on both builds", skills);
}

// ---------------------------------------------------------------------------------------------------------------
console.log("\nAn older build on a season the new build started");
const content: CareerContent = {
  tracks: new Set(CAREER_SERIES.flatMap((s) => s.calendar)),
  cars: new Set(CAREER_SERIES.flatMap((s) => s.cars) as CarId[]),
};
const lapLen = () => 4000;
/** The round's outcome: the player at `place` in a full field, with version 2's data */
function outcomeAt(run: CareerRun, place: number): { plan: CareerRacePlan; outcome: RaceOutcome } {
  const plan = racePlan(run, lapLen, "ZZZ")!;
  const results: RaceOutcome["results"] = [];
  let pos = 1;
  for (const d of plan.drivers) {
    if (pos === place) results.push({ code: "ZZZ", isPlayer: true, position: pos++, gridPosition: place, lapsCompleted: plan.laps, bestLapMs: 90000 });
    results.push({ code: d.code, isPlayer: false, position: pos++, lapsCompleted: plan.laps, bestLapMs: 91000 + pos });
  }
  return { plan, outcome: { results, laps: plan.laps, lapsLed: 0, cleanLaps: plan.laps, avgPos: place, incidents: 0, realism: "full" } };
}
const raceNew = (run: CareerRun, place: number) => {
  const { plan, outcome } = outcomeAt(run, place);
  return recordRound(markRoundStarted(run, plan.roundIndex), plan, outcome);
};
/** The released code's own functions on a run (its types are the released ones: the same shapes) */
const asReleased = (run: CareerRun) => run as unknown as releasedCareer.CareerRun;
const fromReleased = (run: releasedCareer.CareerRun) => run as unknown as CareerRun;

{
  // Finding 3: round 3 restarted once on the new build, recorded by the released recordRound, round 4 on the new build
  let run = startSeason(updateSeasonSettings(newCareer("road", "clubCup_europe", content, 301)!, { length: "long", mulligans: 3 }, content));
  check("a version 2 season with four rounds or more", run.season!.scoring === 2 && run.season!.rounds.length >= 4);
  run = raceNew(raceNew(run, 3), 2);
  run = markRoundStarted(run, 2);
  run = markRoundStarted(spendMulligan(run)!, 2);
  check("one mulligan on round 3: counted on it", run.season!.roundRetries === 1 && run.season!.roundRetriesFor === 2);
  const control = raceNew(raceNew(run, 4), 4);
  const { plan, outcome } = outcomeAt(run, 4);
  run = fromReleased(releasedCareer.recordRound(asReleased(run), plan as unknown as releasedCareer.CareerRacePlan, outcome as unknown as releasedCareer.RaceOutcome));
  check("the released recordRound leaves the count behind", run.season!.roundRetries === 1 && run.season!.roundRetriesFor === 2 && run.season!.rounds[2] !== null);
  const r4 = raceNew(run, 4).season!.rounds[3]!;
  const parts = Object.values(r4.multParts!).reduce((a, b) => a + b, 0);
  check("round 4 on the new build: no retries, the full multiplier", r4.retries === 0 && Math.abs(r4.mult - parts) < 1e-9, `retries ${r4.retries}, mult ${r4.mult} of parts ${parts}`);
  check("…the same multiplier as round 4 after a round 3 the new build recorded", r4.mult === control.season!.rounds[3]!.mult);
  // Recorded without a start first (a round settled as left early): still not round 3's mulligan
  const direct = outcomeAt(run, 4);
  const r4b = recordRound(run, direct.plan, direct.outcome).season!.rounds[3]!;
  check("…recorded without a start first: no retries either", r4b.retries === 0, String(r4b.retries));
  check("…round 4's start drops the count", markRoundStarted(run, 3).season!.roundRetries === undefined && markRoundStarted(run, 3).season!.roundRetriesFor === undefined);
  // A mulligan on round 4 then counts from zero, on round 4
  const used = spendMulligan(markRoundStarted(run, 3))!;
  check("a mulligan on round 4: counted from zero on round 4", used.season!.roundRetries === 1 && used.season!.roundRetriesFor === 3);
  const kept = spendMulligan(run)!;
  check("a mulligan on round 4 with round 3's count still there: counted from zero", kept.season!.roundRetries === 1 && kept.season!.roundRetriesFor === 3);
  // Version 1 seasons gain nothing
  const v1 = { ...run, season: { ...run.season!, scoring: undefined, roundRetries: undefined, roundRetriesFor: undefined } } as CareerRun;
  const v1used = spendMulligan(markRoundStarted(v1, 3))!;
  check("version 1: a mulligan writes no count", !("roundRetries" in v1used.season!) || v1used.season!.roundRetries === undefined);
}

{
  // Finding 4a: the released build starts a season after an adaptive one (its newSeason copies `adaptive`, not the skill)
  const first = startSeason(newCareer("road", "clubCup_europe", content, 401)!);
  const series = seriesById("clubCup_europe")!;
  check("a new career is on adaptive AI", first.season!.race.adaptive === true && typeof first.season!.adaptiveSkill === "number");
  const again = releasedCareer.newSeason(asReleased(first), "clubCup_europe", content as unknown as releasedLadder.CareerContent, 2, asReleased(first).season!)!;
  let run = fromReleased(releasedCareer.startSeason({ ...asReleased(first), season: again }));
  check("the released build's new season: adaptive, no skill", run.season!.race.adaptive === true && run.season!.adaptiveSkill === undefined);
  const level = run.season!.race.aiLevel;
  const plan = racePlan(run, lapLen, "ZZZ")!;
  check("the new code plans it on adaptive AI, at the series' skill for its fixed level", plan.adaptive === true && plan.aiSkill === aiSkillFor(series, level), JSON.stringify({ adaptive: plan.adaptive, aiSkill: plan.aiSkill, level }));
  run = markRoundStarted(run, plan.roundIndex);
  check("…the start stores that skill", run.season!.adaptiveSkill === aiSkillFor(series, level) && run.season!.race.aiLevel === level && run.season!.race.adaptive === true);
  const o = outcomeAt(run, 3);
  const done = recordCareerOutcome(run, o.plan, o.outcome, { playerMedianMs: 88200, fieldMedianMs: 90000 }, content)!;
  check("…and the race steps it toward the player's pace", done.run.season!.adaptiveSkill === aiSkillFor(series, level) + 3, String(done.run.season!.adaptiveSkill));

  // Finding 4b: a fixed level picked on the released build (its updateRaceSettings keeps `adaptive` beside it)
  const fresh = startSeason(newCareer("road", "clubCup_europe", content, 402)!);
  const auto = fixedLevelFor(series, fresh.season!.adaptiveSkill!);
  const pick = auto === "expert" ? "low" : "expert";
  const picked = fromReleased(releasedCareer.updateRaceSettings(asReleased(fresh), { aiLevel: pick }));
  check("the released pick keeps adaptive beside the fixed level", picked.season!.race.adaptive === true && picked.season!.race.aiLevel === pick);
  const p2 = racePlan(picked, lapLen, "ZZZ")!;
  check("the new code plans it at the picked fixed level", p2.adaptive === undefined && p2.aiSkill === aiSkillFor(series, pick), JSON.stringify({ adaptive: p2.adaptive, aiSkill: p2.aiSkill }));
  const started = markRoundStarted(picked, p2.roundIndex);
  check("…the start stores it fixed (the adaptive skill kept for a turn back on)", started.season!.race.adaptive === undefined && started.season!.race.aiLevel === pick && started.season!.adaptiveSkill === fresh.season!.adaptiveSkill);
  const changed = updateRaceSettings(picked, { damage: "full" });
  check("…another settings change keeps the picked level", changed.season!.race.adaptive === undefined && changed.season!.race.aiLevel === pick && changed.season!.race.damage === "full");
  const o2 = outcomeAt(picked, 2);
  const after = recordCareerOutcome(picked, o2.plan, o2.outcome, { playerMedianMs: 88200, fieldMedianMs: 90000 }, content)!;
  check("…a race on it does not move the adaptive skill", after.run.season!.adaptiveSkill === fresh.season!.adaptiveSkill && after.run.season!.rounds[0]!.aiSkill === undefined);

  // The pick made and the season then won on the released build: the pick sits in `lastSeason`, and the new build's
  // next season (another series) keeps it fixed instead of turning adaptive AI back on
  let won = picked;
  while (nextRound(won.season!) !== null) {
    const o = outcomeAt(won, 1);
    won = fromReleased(releasedCareer.recordRound(asReleased(won), o.plan as unknown as releasedCareer.CareerRacePlan, o.outcome as unknown as releasedCareer.RaceOutcome));
  }
  const end = releasedCareer.endSeason(asReleased(won), content as unknown as releasedLadder.CareerContent)!;
  const promotedRun = fromReleased(end.run);
  check("won on the released build: promoted, the pick kept beside adaptive in lastSeason", end.outcome === "promoted" && promotedRun.lastSeason?.race.adaptive === true && promotedRun.lastSeason?.race.aiLevel === pick);
  const next = chooseSeries(promotedRun, promotedRun.choices[0], content);
  check("the new build's next season stays at the picked fixed level", next.season !== promotedRun.season && next.season!.race.adaptive === undefined && next.season!.race.aiLevel === pick, JSON.stringify(next.season?.race));

  // What the released build does with the new states: it keeps them and writes them back byte for byte
  for (const [name, r] of [
    ["a mulligan counted on a round (roundRetries, roundRetriesFor)", spendMulligan(markRoundStarted(startSeason(newCareer("road", "clubCup_europe", content, 404)!), 0))!],
    ["a fixed pick settled (adaptive gone, its skill kept)", started],
    ["an older build's season with adaptive AI started", markRoundStarted(fromReleased(releasedCareer.startSeason({ ...asReleased(first), season: again })), 0)],
  ] as const) {
    const text = JSON.stringify({ v: 1, runs: [r], activeId: r.id });
    const back = releasedCareer.parseCareerSave(JSON.parse(text));
    check(`the released parse keeps ${name}, byte for byte`, back.runs.length === 1 && JSON.stringify(back) === text);
  }
  check("…the mulligan's round is there to keep", spendMulligan(markRoundStarted(startSeason(newCareer("road", "clubCup_europe", content, 404)!), 0))!.season!.roundRetriesFor === 0);

  // Nothing to settle: what the new build wrote, and a series the released build never knew
  check("a season the new build wrote: settled as it is (the same object)", settleAdaptive(fresh) === fresh);
  const formula = startSeason(newCareer("formula", startingSeries("formula", content)[0].id, content, 403)!);
  const odd = { ...formula, season: { ...formula.season!, race: { ...formula.season!.race, aiLevel: "low" as const }, adaptiveSkill: aiSkillFor(seriesById(formula.season!.seriesId)!, "expert") } };
  check("a series the released build never knew: no fixed pick read into it", settleAdaptive(odd) === odd);
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nAll checks passed (the UNSAFE ones show what the released build does to a second career key: there is none)");
