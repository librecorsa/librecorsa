/**
 * Careers this build cannot read are kept (career-state.ts `parseCareerSave`, `careerSaveText`).
 *
 * A later build adds disciplines and series. This build reads the careers it knows and keeps every other well-formed
 * career (an object with a string id, in a discipline or a season's series it does not know) aside, as it was read, and
 * writes it back after its own in `runs`, byte for byte, through every career action and every account sync merge. The
 * saves: fixtures/career-newer/ (written by the career code with the Formula and Sports Car ladders and the Stock Cup:
 * careers the first released career cannot read, every one of them read by a build that has those ladders), and saves
 * made here from them with careers in series and a discipline no build has yet (a fourth Formula series, a rally
 * ladder), which no build reads. Which careers a build cannot read follows its own ladder. Checked:
 *   - each newer save, read and put through every career action this build performs on the careers it reads (start a
 *     season, race settings, a test day, a round started and recorded, a mulligan, an unfinished round settled, a
 *     season ended, a promotion chosen, a new career, a career deleted, another career opened), stored and read back
 *     after every action: each career it cannot read is still there once, byte for byte, and the careers it reads
 *     changed as the action says, the others not at all;
 *   - the career shown (`activeId`) on a career this build cannot read stays there until the player opens another, and
 *     the screens open on the careers home;
 *   - the account sync: `combineCareers` both ways with another device's save, the three-way merge when only this
 *     device changed (it takes this device's text whole), `isEmptySave`;
 *   - what is still dropped as before: anything that is not an object with a string id, a career without a string
 *     discipline, one of a known discipline whose rivals or history are not lists or whose season is not an object with
 *     a string series id;
 *   - saves with nothing kept aside: the text this build writes is exactly what it wrote before.
 *
 *   npx tsx scripts/verify/verify-career-keep-unread.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CarId } from "../../src/lib/cars/car-registry";
import { CAREER_DISCIPLINES, CAREER_SERIES, seriesById, type CareerContent } from "../../src/lib/career/ladder";
import {
  careerSaveText,
  chooseSeries,
  endSeason,
  markRoundStarted,
  newCareer,
  nextRound,
  parseCareerSave,
  racePlan,
  recordRound,
  recordTestDay,
  retireFromRound,
  spendMulligan,
  startSeason,
  updateRaceSettings,
  updateSeasonSettings,
  withoutRun,
  withRun,
  EMPTY_SAVE,
  type CareerRun,
  type CareerSave,
  type RaceOutcome,
} from "../../src/lib/career/career-state";
import { combineCareers, combineSaves, emptySave, hashText, isEmptySave } from "../../src/lib/account/save-model";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok " : "FAIL "} ${name}${!ok && detail ? ` — ${detail}` : ""}`);
};

const KEY = "librecorsa.career";
const DIR = join(__dirname, "fixtures", "career-newer");
const NEWER = ["formula", "sports-car", "stock-cup", "mixed", "active-newer", "removed-newer"] as const;
/** This build has the Formula and Sports Car ladders: it reads every career of fixtures/career-newer/ */
const READS_NEWER = (CAREER_DISCIPLINES as readonly string[]).includes("formula") && (CAREER_DISCIPLINES as readonly string[]).includes("sportsCar") && Boolean(seriesById("stockCup"));

const content: CareerContent = {
  tracks: new Set(CAREER_SERIES.flatMap((s) => s.calendar)),
  cars: new Set(CAREER_SERIES.flatMap((s) => s.cars) as CarId[]),
};
const lapLen = () => 4000;

type Raw = Record<string, unknown> & { id: string };
const reread = (text: string): CareerSave => parseCareerSave(JSON.parse(text));

/** The careers of a stored save this build cannot read, by its own rule written out here: id → their stored text */
function unreadableIn(text: string): Map<string, string> {
  const s = JSON.parse(text) as { runs: Raw[]; removed?: string[] };
  const out = new Map<string, string>();
  for (const r of s.runs) {
    const known = (CAREER_DISCIPLINES as readonly unknown[]).includes(r.discipline);
    const season = r.season as { seriesId?: unknown } | null;
    const later = !known || (season !== null && typeof season?.seriesId === "string" && !seriesById(season.seriesId));
    if (later && !(s.removed ?? []).includes(r.id)) out.set(r.id, JSON.stringify(r));
  }
  return out;
}

/** The round of `run`'s plan with the player at `place` */
function outcomeAt(run: CareerRun, place: number) {
  const plan = racePlan(run, lapLen, "ZZZ")!;
  const results: RaceOutcome["results"] = [];
  let pos = 1;
  for (const d of plan.drivers) {
    if (pos === place) results.push({ code: "ZZZ", isPlayer: true, position: pos++, gridPosition: place, lapsCompleted: plan.laps, bestLapMs: 90000 });
    results.push({ code: d.code, isPlayer: false, position: pos++, gridPosition: pos, lapsCompleted: plan.laps, bestLapMs: 91000 + pos });
  }
  if (place >= pos) results.push({ code: "ZZZ", isPlayer: true, position: pos, gridPosition: pos, lapsCompleted: plan.laps, bestLapMs: 90000 });
  return { plan, outcome: { results, laps: plan.laps, lapsLed: place === 1 ? 2 : 0 } as RaceOutcome };
}

/** What the screens make of the career shown: the career it opens on (null: the careers home), the title menu's line */
const shown = (save: CareerSave) => ({
  opens: save.activeId && save.runs.some((r) => r.id === save.activeId) ? save.activeId : null,
  title: save.runs.find((r) => r.id === save.activeId && r.status === "active")?.season ?? null,
});

/**
 * A device on this build working through a save: every action stored and read back as the game does (useCareerDrive's
 * `commit` stores what `withRun`/`withoutRun` give; the next load parses it), each step checked against the careers it
 * cannot read and against what the action did to the careers it reads
 */
class Device {
  save: CareerSave;
  /** The careers this build reads, as they should be now: id → their text */
  readable = new Map<string, string>();
  constructor(
    readonly label: string,
    readonly raw: Map<string, string>,
    text: string
  ) {
    this.save = reread(text);
    for (const r of this.save.runs) this.readable.set(r.id, JSON.stringify(r));
    this.store("read and stored, no action");
  }
  /** Store the save, check it, read it back */
  store(step: string): string {
    const text = careerSaveText(this.save);
    const stored = (JSON.parse(text) as { runs: Raw[] }).runs;
    const problems: string[] = [];
    for (const [id, t] of this.raw) {
      const copies = stored.filter((r) => r?.id === id);
      if (copies.length !== 1) problems.push(`${id}: ${copies.length} copies`);
      else if (JSON.stringify(copies[0]) !== t) problems.push(`${id}: changed`);
    }
    if (stored.length !== this.readable.size + this.raw.size) problems.push(`${stored.length} stored, ${this.readable.size} + ${this.raw.size} expected`);
    const back = reread(text);
    if (careerSaveText(back) !== text) problems.push("read back and stored again: not the same text");
    if (JSON.stringify((back.unread ?? []).map((r) => r.id)) !== JSON.stringify([...this.raw.keys()])) problems.push(`kept aside ${(back.unread ?? []).map((r) => r.id)}`);
    if (back.runs.length !== this.readable.size) problems.push(`${back.runs.length} careers read, ${this.readable.size} expected`);
    for (const r of back.runs) if (this.readable.get(r.id) !== JSON.stringify(r)) problems.push(`career ${r.id} is not what the action made`);
    if (back.activeId !== null && !back.runs.some((r) => r.id === back.activeId) && !this.raw.has(back.activeId)) problems.push(`career shown ${back.activeId} is nowhere`);
    check(`${this.label}: ${step}: newer careers kept byte for byte, ours as the action made them`, problems.length === 0, problems.join("; "));
    this.save = back;
    return text;
  }
  /** A career action: the run it gives replaces the save's copy and is the one shown (`withRun`, as the screens and the hook do) */
  act(step: string, run: CareerRun): CareerRun {
    this.save = withRun(this.save, run);
    this.readable.set(run.id, JSON.stringify(run));
    this.store(step);
    check(`${this.label}: ${step}: the career acted on is the one shown`, this.save.activeId === run.id);
    return this.save.runs.find((r) => r.id === run.id)!;
  }
  run(id: string): CareerRun {
    return this.save.runs.find((r) => r.id === id)!;
  }
}

/** Every career action this build performs, on the save's first readable career under way (a new one when it has none) */
function workThrough(label: string, text: string): { device: Device; text: string } {
  const raw = unreadableIn(text);
  const d = new Device(label, raw, text);
  const before = JSON.parse(text) as { activeId: string | null };
  if (before.activeId && raw.has(before.activeId)) {
    check(`${label}: the career shown is a newer one: kept`, d.save.activeId === before.activeId);
    const s = shown(d.save);
    check(`${label}: …the screens open on the careers home, no career on the title menu`, s.opens === null && s.title === null);
  }

  let run = d.save.runs.find((r) => r.status === "active" && r.season);
  if (!run) run = d.act("a new career started (road)", newCareer("road", "clubCup_europe", content, 77)!);
  if (!run.season!.started) {
    run = d.act("pre-season: season settings changed", updateSeasonSettings(run, { length: "short", mulligans: 2 }, content));
    run = d.act("pre-season: race settings changed", updateRaceSettings(run, { damage: "full" }));
    run = d.act("season started", startSeason(run));
  } else run = d.act("race settings changed between rounds", updateRaceSettings(run, { aiLevel: "high" }));
  const circuit = run.season!.settings.circuits[nextRound(run.season!) ?? 0];
  run = d.act("a test day recorded", recordTestDay(run, { trackId: circuit, car: run.season!.settings.car, laps: 4, bestMs: 91000, targetMs: 90500 }));

  // A round started and recorded
  let o = outcomeAt(run, 2);
  run = d.act("a round started", markRoundStarted(run, o.plan.roundIndex));
  run = d.act("the round recorded", recordRound(run, o.plan, o.outcome));
  // A restart: a mulligan
  o = outcomeAt(run, 1);
  run = d.act("a round started again", markRoundStarted(run, o.plan.roundIndex));
  const used = spendMulligan(run);
  check(`${label}: a mulligan left to spend`, used !== null);
  if (used) run = d.act("a mulligan spent", used);
  // A round left before the flag (the tab closed), settled on the next load as a retirement
  if (nextRound(run.season!) !== null) {
    o = outcomeAt(run, 1);
    run = d.act("a round started and left before the flag", markRoundStarted(run, o.plan.roundIndex));
    check(`${label}: …read back with the round under way`, d.run(run.id).season!.racing === o.plan.roundIndex);
    // As the hook settles it (useCareerDrive `resolveUnfinished`): the season ended when that was its last round
    let settled = retireFromRound(run, o.plan);
    const end = nextRound(settled.season!) === null ? endSeason(settled, content) : null;
    if (end) settled = end.run;
    run = d.act(end ? "the unfinished round settled (a retirement), the season ended" : "the unfinished round settled (a retirement)", settled);
  }
  // The rest of the season won, and the season ended (missed the promotion places: the season again, all won)
  for (let season = 0; season < 2 && run.season && !run.choices.length; season++) {
    if (!run.season.started) run = d.act("the season raced again, started", startSeason(run));
    while (run.season && nextRound(run.season) !== null) {
    o = outcomeAt(run, 1);
    const started = markRoundStarted(run, o.plan.roundIndex);
    let next = recordRound(started, o.plan, o.outcome);
    const last = nextRound(next.season!) === null;
    if (last) {
      const end = endSeason(next, content);
      check(`${label}: the season ends`, end !== null);
      if (end) next = end.run;
    }
    run = d.act(last ? "the last round recorded and the season ended" : "a round raced", next);
    }
  }
  if (run.choices.length && !run.season) {
    run = d.act("a promotion chosen", chooseSeries(run, run.choices[0], content));
    run = d.act("the next season started", startSeason(run));
  } else check(`${label}: a promotion to choose`, false, `status ${run.status}, choices ${run.choices.join(",")}`);

  // A new career, another opened, a career deleted
  const historic = d.act("a new career started (historic)", newCareer("historic", "procar", content, 78)!);
  d.act("another career opened", d.run(run.id));
  d.save = withoutRun(d.save, historic.id);
  d.readable.delete(historic.id);
  const after = d.store("a career deleted");
  check(`${label}: …deleted, the career shown unchanged`, d.save.activeId === run.id && (d.save.removed ?? []).includes(historic.id));
  return { device: d, text: after };
}

// ---------------------------------------------------------------------------------------------------------------
console.log("Newer saves through every career action");
const texts = new Map<string, string>(NEWER.map((f) => [f, readFileSync(join(DIR, `${f}.json`), "utf8")]));
{
  // Careers no build has yet, made from the newer ones: a Formula career in a fourth series, a Sports Car career on a
  // rally ladder, a road career in a road series to come (their history and everything else as written)
  const runsOf = (f: string) => (JSON.parse(texts.get(f)!) as { runs: Raw[] }).runs;
  const [formula] = runsOf("formula");
  const [sports] = runsOf("sports-car");
  const [stock] = runsOf("stock-cup");
  const mixed = runsOf("mixed");
  const road = mixed.find((r) => r.discipline === "road" && (r.season as { seriesId: string }).seriesId !== "stockCup")!;
  const historic = mixed.find((r) => r.discipline === "historic")!;
  const f4: Raw = { ...formula, id: "cfuturef4", season: { ...(formula.season as object), seriesId: "formula4" } };
  const rally: Raw = { ...sports, id: "cfuturerally", discipline: "rally" };
  const roadLater: Raw = { ...stock, id: "cfutureroad", season: { ...(stock.season as object), seriesId: "roadFuture" } };
  const save = (runs: Raw[], activeId: string, removed?: string[]) => JSON.stringify({ v: 1, runs, activeId, ...(removed ? { removed } : {}) });
  texts.set("later", save([f4, road, rally, historic, roadLater, formula], road.id));
  texts.set("later-active", save([road, f4, historic], f4.id));
  texts.set("later-only", save([f4, rally], rally.id));
  texts.set("later-removed", save([rally, road, f4], road.id, [f4.id]));
}
const FIXTURES = [...NEWER, "later", "later-active", "later-only", "later-removed"] as const;
const worked = new Map<string, string>();
for (const f of FIXTURES) {
  const text = texts.get(f)!;
  const raw = unreadableIn(text);
  const newer = (NEWER as readonly string[]).includes(f);
  if (newer && READS_NEWER) check(`${f}: this build reads every career in it`, raw.size === 0);
  else check(`${f}: holds careers this build cannot read`, raw.size > 0);
  worked.set(f, workThrough(f, text).text);
}
if (!READS_NEWER) {
  // What each fixture holds, so the checks above cover what the task names
  const kinds = (f: string) => [...unreadableIn(texts.get(f)!).values()].map((t) => JSON.parse(t) as Raw).map((r) => `${r.discipline}:${(r.season as { seriesId: string } | null)?.seriesId}`);
  check("formula: a Formula career kept aside", kinds("formula").some((k) => k.startsWith("formula:")));
  check("sports-car: a Sports Car career kept aside", kinds("sports-car").some((k) => k.startsWith("sportsCar:")));
  check("stock-cup: a road career in the Stock Cup kept aside", kinds("stock-cup").includes("road:stockCup"));
  const mixed = reread(texts.get("mixed")!);
  check(
    "mixed: a road and a historic career read, three newer ones kept aside in their order",
    mixed.runs.map((r) => r.discipline).join(",") === "road,historic" && (mixed.unread ?? []).map((r) => r.discipline).join(",") === "formula,road,sportsCar"
  );
}
for (const f of ["removed-newer", "later-removed"]) {
  // A career deleted on another device while this copy still held it: dropped, read or not, the others kept
  const text = texts.get(f)!;
  const removed = reread(text);
  const removedId = (JSON.parse(text) as { removed: string[] }).removed[0];
  const all = (JSON.parse(text) as { runs: Raw[] }).runs.length;
  check(
    `${f}: the career deleted on another device is dropped, the others kept`,
    !removed.runs.some((r) => r.id === removedId) &&
      !(removed.unread ?? []).some((r) => r.id === removedId) &&
      removed.runs.length + (removed.unread ?? []).length === all - 1 &&
      !careerSaveText(removed).includes(`"id":"${removedId}","discipline"`)
  );
}
{
  const later = reread(texts.get("later")!);
  check(
    "later: the careers no build has yet kept aside in their order",
    (later.unread ?? [])
      .map((r) => r.id)
      .filter((id) => id.startsWith("cfuture"))
      .join(",") === "cfuturef4,cfuturerally,cfutureroad"
  );
}

// ---------------------------------------------------------------------------------------------------------------
console.log("\nThe career shown on a newer career");
{
  const text = texts.get("later-active")!;
  const save = reread(text);
  const active = save.activeId!;
  check("read: the career shown stays the newer one", (save.unread ?? []).some((r) => r.id === active));
  check("stored without an action: the same career shown", reread(careerSaveText(save)).activeId === active);
  const other = save.runs.find((r) => r.discipline === "historic")!;
  const deleted = withoutRun(save, other.id);
  check("a career deleted (not the one shown): still the newer one shown", reread(careerSaveText(deleted)).activeId === active);
  const opened = withRun(save, save.runs[0]);
  check("another career opened: it is the one shown, the newer one kept", opened.activeId === save.runs[0].id && careerSaveText(opened).includes(`"id":"${active}"`));
  const gone = reread(careerSaveText(withoutRun(opened, save.runs[0].id)));
  check("the career shown deleted: the next shown is one this build reads, never a newer one", gone.runs.some((r) => r.id === gone.activeId));
  // Deleting the only readable career while a newer one is shown: still nothing chosen among the newer ones
  const lone = reread(careerSaveText(withoutRun(withoutRun(save, other.id), save.runs[0].id)));
  check("…the last career this build reads deleted: the newer one still shown", lone.activeId === active && lone.runs.length === 0);
  check("…its id kept aside unread, never counted as a career", (lone.unread ?? []).length === 1 && shown(lone).opens === null);
  // A newer career deleted (its id in `removed`) while shown: falls back to a career this build reads
  const removedShown = reread(JSON.stringify({ ...JSON.parse(text), removed: [active] }));
  check("the career shown deleted on another device: a career this build reads is shown", removedShown.activeId === removedShown.runs[0].id && !removedShown.unread);
}

// ---------------------------------------------------------------------------------------------------------------
console.log("\nThe account sync");
{
  const mine = withRun(EMPTY_SAVE, newCareer("road", "coupeCup_asiaPacific", content, 91)!);
  const mineText = careerSaveText(mine);
  for (const f of FIXTURES) {
    for (const [label, text] of [
      ["as written", texts.get(f)!],
      ["after every action", worked.get(f)!],
    ] as const) {
      const raw = unreadableIn(texts.get(f)!);
      for (const [order, combined] of [
        ["cloud first", combineCareers(text, mineText)],
        ["this device first", combineCareers(mineText, text)],
      ] as const) {
        const runs = (JSON.parse(combined) as { runs: Raw[] }).runs;
        const back = reread(combined);
        const ok = [...raw].every(([id, t]) => runs.filter((r) => r.id === id).length === 1 && JSON.stringify(runs.find((r) => r.id === id)) === t);
        const again = (JSON.parse(careerSaveText(back)) as { runs: Raw[] }).runs;
        const kept = [...raw].every(([id, t]) => again.filter((r) => r.id === id).length === 1 && JSON.stringify(again.find((r) => r.id === id)) === t);
        check(`${f} ${label}, combined with another device's save (${order}): newer careers once, byte for byte, and after a read and store`, ok && kept && back.runs.some((r) => r.id === mine.runs[0].id));
      }
    }
    // The other device still holds the save as written; this one changed it: the later copy of each career wins
    const a = reread(combineCareers(texts.get(f)!, worked.get(f)!));
    const b = reread(combineCareers(worked.get(f)!, texts.get(f)!));
    check(`${f}: the worked save combined with the save as written, both ways: the same careers`, careerSaveText(a) === careerSaveText(b), `${careerSaveText(a).length} vs ${careerSaveText(b).length}`);
  }

  // A combine whose career shown lands on a newer career (it is the one changed last)
  const older = withRun(EMPTY_SAVE, { ...newCareer("road", "clubCup_americas", content, 92)!, updatedAt: 1 });
  const only = texts.get("later-only")!;
  const combined = combineCareers(only, careerSaveText(older));
  const latest = (JSON.parse(only) as { runs: Raw[] }).runs.reduce((a, b) => ((b.updatedAt as number) > (a.updatedAt as number) ? b : a)).id;
  const back = reread(combined);
  check("a combine that shows a newer career (changed last): kept shown, the screens on the careers home", (JSON.parse(combined) as CareerSave).activeId === latest && back.activeId === latest && shown(back).opens === null);

  // The three-way merge: only this device changed since the last agreed copy, so the cloud takes its text whole (the
  // path that lost the newer careers before: save-model.ts combineValues `res = l`)
  for (const f of FIXTURES) {
    const local = emptySave(2000, "this device");
    local.keys[KEY] = { value: worked.get(f)!, t: 2000 };
    const cloud = emptySave(1000, "other device");
    cloud.keys[KEY] = { value: texts.get(f)!, t: 1000 };
    const result = combineSaves(local, cloud, "combine", { base: { keys: { [KEY]: hashText(texts.get(f)!) }, settings: {} } });
    const value = result.keys[KEY]?.value ?? "";
    const runs = (JSON.parse(value || "{\"runs\":[]}") as { runs: Raw[] }).runs;
    check(
      `${f}: the sync with only this device changed uploads its text, newer careers in it byte for byte`,
      value === worked.get(f)! && [...unreadableIn(texts.get(f)!)].every(([id, t]) => JSON.stringify(runs.find((r) => r.id === id)) === t)
    );
  }

  // isEmptySave: a save holding only newer careers is the player's work
  for (const [label, text] of [
    ["as written", texts.get("later-only")!],
    ["read and stored by this build", careerSaveText(reread(texts.get("later-only")!))],
  ] as const) {
    const doc = emptySave(1, "d");
    doc.keys[KEY] = { value: text, t: 1 };
    check(`isEmptySave: a save with only a newer career (${label}) is not empty`, !isEmptySave(doc));
  }
  const empty = emptySave(1, "d");
  empty.keys[KEY] = { value: careerSaveText(EMPTY_SAVE), t: 1 };
  check("isEmptySave: a save with no career is empty", isEmptySave(empty));
}

// ---------------------------------------------------------------------------------------------------------------
console.log("\nStill dropped, as before");
{
  const good = newCareer("road", "clubCup_europe", content, 93)!;
  const base = JSON.parse(JSON.stringify(good)) as Raw;
  const bad: [string, unknown][] = [
    ["null", null],
    ["a number", 5],
    ["a string", "c1"],
    ["a list", [base]],
    ["no id", { ...base, id: undefined }],
    ["an id that is not a string", { ...base, id: 7 }],
    ["no discipline", { ...base, id: "x1", discipline: undefined }],
    ["a discipline that is not a string", { ...base, id: "x2", discipline: 3 }],
    ["rivals not a list", { ...base, id: "x3", rivals: {} }],
    ["history not a list", { ...base, id: "x4", history: null }],
    ["no season", { ...base, id: "x5", season: undefined }],
    ["a season that is a string", { ...base, id: "x6", season: "clubCup_europe" }],
    ["a season without a series", { ...base, id: "x7", season: { ...(base.season as object), seriesId: undefined } }],
    ["a season whose series is not a string", { ...base, id: "x8", season: { ...(base.season as object), seriesId: 12 } }],
    ["an unknown series, rivals not a list", { ...base, id: "x9", rivals: null, season: { ...(base.season as object), seriesId: "formula4" } }],
    ["a newer discipline, deleted", { ...base, id: "x10", discipline: "rally" }],
  ];
  for (const [label, entry] of bad) {
    const text = JSON.stringify({ v: 1, runs: [entry, base], activeId: base.id, ...(label.endsWith("deleted") ? { removed: ["x10"] } : {}) });
    const save = reread(text);
    const out = JSON.parse(careerSaveText(save)) as { runs: unknown[] };
    check(`dropped: ${label}`, save.runs.length === 1 && !save.unread && out.runs.length === 1 && JSON.stringify(out.runs[0]) === JSON.stringify(base));
  }
  const kept: [string, unknown][] = [
    ["a newer discipline", { ...base, id: "k1", discipline: "rally" }],
    ["a newer discipline, nothing else a career has", { id: "k2", discipline: "rally" }],
    ["a known discipline in a newer series", { ...base, id: "k3", season: { ...(base.season as object), seriesId: "formula4" } }],
  ];
  for (const [label, entry] of kept) {
    const text = JSON.stringify({ v: 1, runs: [base, entry], activeId: base.id });
    const save = reread(text);
    check(`kept aside: ${label}, written back as it was`, save.runs.length === 1 && save.unread?.length === 1 && careerSaveText(save) === text);
  }
  check("a save that is not version 1 or has no list of careers: empty, as before", reread(JSON.stringify({ v: 2, runs: [base] })).runs.length === 0 && !reread(JSON.stringify({ v: 1, runs: {} })).unread);
}

// ---------------------------------------------------------------------------------------------------------------
console.log("\nSaves with nothing kept aside: the same text as before");
{
  const states: [string, CareerSave][] = [];
  const pre = newCareer("road", "clubCup_europe", content, 101)!;
  states.push(["pre-season", withRun(EMPTY_SAVE, updateSeasonSettings(pre, { mulligans: 4 }, content))]);
  let mid = startSeason(newCareer("road", "coupeCup_europe", content, 102)!);
  let o = outcomeAt(mid, 3);
  mid = recordRound(markRoundStarted(mid, 0), o.plan, o.outcome);
  mid = recordTestDay(mid, { trackId: mid.season!.settings.circuits[1], car: mid.season!.settings.car, laps: 3, bestMs: null, targetMs: 88000 });
  mid = markRoundStarted(mid, 1);
  states.push(["mid-season, a round under way, a test day", withRun(EMPTY_SAVE, mid)]);
  let won = startSeason(newCareer("historic", "procar", content, 103)!);
  while (won.season && nextRound(won.season) !== null) {
    o = outcomeAt(won, 1);
    won = recordRound(won, o.plan, o.outcome);
  }
  won = endSeason(won, content)!.run;
  states.push(["between seasons, a series to choose", withRun(EMPTY_SAVE, won)]);
  const several = withoutRun(withRun(withRun(withRun(EMPTY_SAVE, pre), mid), won), pre.id);
  states.push(["several careers, one deleted", several]);
  states.push(["no career", EMPTY_SAVE]);
  for (const [label, save] of states) {
    const before = JSON.stringify(save);
    const text = careerSaveText(save);
    check(`${label}: stored text as before`, text === before);
    const back = reread(text);
    check(`${label}: read and stored again: byte-identical`, careerSaveText(back) === text && JSON.stringify(back) === text && !("unread" in back));
  }
}

console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
