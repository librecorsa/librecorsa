/**
 * What is kept of hill climb weekends: reading a save back, trophies and records, and two devices' saves made one.
 *
 *   npx tsx scripts/verify/verify-hillclimb-save.ts
 */
import assert from "node:assert/strict";
import { CAR_META_BY_ID } from "../../src/lib/cars/car-names";
import { emptySave, isEmptySave } from "../../src/lib/account/save-model";
import { batchOfBuiltIn, HILL_BATCHES } from "../../src/lib/hillclimb/batches";
import { roadOf } from "../../src/lib/hillclimb/forecast";
import { EMPTY_HILL_SAVE, HILL_STORAGE_KEY, loadHillSave, parseHillSave, storeHillSave, withoutWeekend, withWeekend, type HillSave } from "../../src/lib/hillclimb/hill-save";
import { combineHillclimb, hasHillclimb, HILL_KEPT } from "../../src/lib/hillclimb/hill-save-merge";
import { HillTimes } from "../../src/lib/hillclimb/hill-solver";
import { paceFrom } from "../../src/lib/hillclimb/hill-context";
import { beginRun, closeBatch, DEFAULT_HILL_SETTINGS, newWeekend, nextSession, qualified, recordRun, settleLive, startSaturday, startSunday, type HillContext, type HillWeekend } from "../../src/lib/hillclimb/weekend";
import { makeTestHill } from "../lib/test-hill";

let passed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  assert.ok(ok, `${name} ${detail}`);
  passed++;
};

const times = new HillTimes(makeTestHill());
const pace = paceFrom(times, {});
let clock = 1000;
const ctx: HillContext = { pace, recordMs: () => null, cars: (b) => [...HILL_BATCHES[b]], now: () => ++clock };

const cars = ["vw-scirocco-gtx", "porsche-934-rsr", "lc-gt3", "f1-2007"] as const;
const start = (id: string, seed: number): HillWeekend =>
  newWeekend({ id, seed, trackId: "goodwood", format: "festival", settings: { ...DEFAULT_HILL_SETTINGS, weather: "dry" }, playerCode: "ABC", picks: cars.map((car) => ({ car, batch: batchOfBuiltIn(car)!, physics: CAR_META_BY_ID[car].physics })), now: ++clock });
const run = (w: HillWeekend, i: number, off: number) => {
  const e = w.entries[i];
  const ms = Math.round(pace.referenceMs(e.physics) * (1 + off) * pace.roadFactor(e.physics, roadOf(w.forecast[nextSession(w, i)!])));
  return recordRun(beginRun(w, i, ctx), i, { status: "clean", ms, splits: [Math.round(ms / 3), Math.round(ms / 1.5)] }, ctx);
};
const finish = (w: HillWeekend, off: number) => {
  w = startSaturday(run(w, 0, 0.05), ctx);
  w.entries.forEach((_, i) => (w = run(run(w, i, 0.05), i, 0.05)));
  w = startSunday(w, ctx);
  w.entries.forEach((_, i) => (w = closeBatch(qualified(w, i) ? run(w, i, off) : w, i, ctx)));
  return w;
};

// ── One device ─────────────────────────────────────────────────────────────────────────────────────────────────────
const over = finish(start("a", 5), 0);
let save = withWeekend(EMPTY_HILL_SAVE, over);
check("a festival won gives four batch trophies and the driver's", save.trophies.length === 5 && save.trophies.every((t) => t.place === 1), JSON.stringify(save.trophies.map((t) => [t.kind, t.place])));
check("the finished weekend is filed once", save.past.length === 1 && withWeekend(save, over).past.length === 1 && withWeekend(save, over).trophies.length === 5);
check("a record per batch entered", Object.keys(save.records.goodwood).length === 4);
const rec = save.records.goodwood.gt!.ms;
check("a slower weekend leaves the record", withWeekend(save, finish(start("b", 6), 0.04)).records.goodwood.gt!.ms === rec);
save = withoutWeekend(save);
check("put away, it is over", save.weekend === null && save.ended.includes("a") && save.past.length === 1);
check("it reads back as it was", JSON.stringify(parseHillSave(JSON.parse(JSON.stringify(save)))) === JSON.stringify(save));
const underway = withWeekend(save, startSaturday(start("c", 7), ctx));
check("one under way reads back", parseHillSave(JSON.parse(JSON.stringify(underway)))?.weekend?.day === "saturday");
check("a broken weekend is dropped, not the trophies", (() => { const r = parseHillSave({ ...underway, weekend: { v: 1, id: "x" } }); return r?.weekend === null && r.trophies.length === 5; })());
check("a later build's save is left alone", parseHillSave({ v: 2 }) === null && parseHillSave(null) === EMPTY_HILL_SAVE && parseHillSave("x") === EMPTY_HILL_SAVE);

// ── Two devices ────────────────────────────────────────────────────────────────────────────────────────────────────
const merge = (a: HillSave, b: HillSave) => parseHillSave(JSON.parse(combineHillclimb(JSON.stringify(a), JSON.stringify(b))))!;
const later = { ...underway, weekend: { ...underway.weekend!, updatedAt: underway.weekend!.updatedAt + 5, day: "saturday" as const, mulligansLeft: 3 } };
check("the copy last changed goes on", merge(underway, later).weekend?.mulligansLeft === 3 && merge(later, underway).weekend?.mulligansLeft === 3);
check("a weekend ended on one device stays ended", merge(withoutWeekend(underway), later).weekend === null);
const other = withoutWeekend(withWeekend(EMPTY_HILL_SAVE, finish(start("d", 8), -0.01)));
const both = merge(save, other);
check("finished weekends and trophies of both", both.past.length === 2 && both.trophies.length === save.trophies.length + other.trophies.length && merge(both, save).trophies.length === both.trophies.length);
check("the quicker record of the two", both.records.goodwood.gt!.ms === Math.min(rec, other.records.goodwood.gt!.ms) && merge(other, save).records.goodwood.gt!.ms === both.records.goodwood.gt!.ms);
assert.equal(combineHillclimb(JSON.stringify(save), JSON.stringify(other)), combineHillclimb(JSON.stringify(other), JSON.stringify(save)), "either way round it is the same");
check("text that isn't a save loses to one that is", combineHillclimb("{", JSON.stringify(save)) === JSON.stringify(save) && combineHillclimb(JSON.stringify(save), "") === JSON.stringify(save));
check("a later format stays whole", combineHillclimb('{"v":2,"x":1}', JSON.stringify(save)) === '{"v":2,"x":1}');
const many = { ...save, trophies: Array.from({ length: 150 }, (_, i) => ({ ...save.trophies[0], id: `m${i}`, at: i })) };
const more = { ...save, trophies: Array.from({ length: 150 }, (_, i) => ({ ...save.trophies[0], id: `n${i}`, at: 1000 + i })) };
// A run driven on one device while the other, opening the weekend, wrote it off as left
const atStart = withWeekend(EMPTY_HILL_SAVE, beginRun(underway.weekend!, 0, ctx));
const driven = withWeekend(atStart, recordRun(atStart.weekend!, 0, { status: "clean", ms: 44_000, splits: [14_000, 29_000] }, ctx));
const writtenOff = withWeekend(atStart, settleLive(atStart.weekend!, ctx));
check("a run written off elsewhere while it was driven stands", [merge(driven, writtenOff), merge(writtenOff, driven)].every((s) => s.weekend?.entries[0].quali[0].status === "clean"));
check("... and one nobody finished stays written off", [merge(atStart, writtenOff), merge(writtenOff, atStart)].every((s) => s.weekend?.entries[0].quali[0].status === "quit" && s.weekend.live === null));
check("... also once the weekend has gone on from there", (() => { const on = withWeekend(writtenOff, run(writtenOff.weekend!, 0, 0.02)); return merge(on, driven).weekend?.entries[0].quali.length === 2; })());

// ── Two tabs of one browser ────────────────────────────────────────────────────────────────────────────────────────
const held = new Map<string, string>();
(globalThis as { window?: unknown }).window = { localStorage: { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v) } };
held.set(HILL_STORAGE_KEY, JSON.stringify(EMPTY_HILL_SAVE));
const mine = loadHillSave();
held.set(HILL_STORAGE_KEY, JSON.stringify(save));
const kept = storeHillSave(withWeekend(mine, start("e", 9)));
check("a tab that writes later keeps the trophies another one won", kept.trophies.length === save.trophies.length && kept.past.length === 1 && kept.weekend?.id === "e" && loadHillSave().trophies.length === save.trophies.length);
check("nothing written elsewhere, a save is kept as it is", (() => { const next = withoutWeekend(kept); return storeHillSave(next) === next; })());
held.set(HILL_STORAGE_KEY, '{"v":2}');
storeHillSave(kept);
check("a later build's save, written meanwhile, is not written over", held.get(HILL_STORAGE_KEY) === '{"v":2}');
delete (globalThis as { window?: unknown }).window;

check("the newest trophies are kept when there are too many", merge(many, more).trophies.length === HILL_KEPT.trophies && merge(many, more).trophies[0].id === "n149");

// ── The account ────────────────────────────────────────────────────────────────────────────────────────────────────
const doc = (value: string) => ({ ...emptySave(), keys: { [HILL_STORAGE_KEY]: { value, t: 1 } } });
check("a device with only a hill climb weekend has something to keep", !isEmptySave(doc(JSON.stringify(underway))) && !isEmptySave(doc(JSON.stringify(save))));
check("an untouched save counts for nothing", isEmptySave(doc(JSON.stringify(EMPTY_HILL_SAVE))) && !hasHillclimb("nonsense"));

// ── The boards' times ──────────────────────────────────────────────────────────────────────────────────────────────
const solver = (p: "amg-gt3" | "liana" | "lc26") => times.plan(p).timeS * 1000;
const board = paceFrom(times, { "amg-gt3": solver("amg-gt3") * 0.96, liana: solver("liana") * 0.98 });
check("a car with laps on the boards takes their time", board.referenceMs("amg-gt3") === solver("amg-gt3") * 0.96);
check("one without is moved by as much as the others", Math.abs(board.referenceMs("lc26") / solver("lc26") - 0.97) < 1e-9);

console.log(`${passed} checks passed`);
