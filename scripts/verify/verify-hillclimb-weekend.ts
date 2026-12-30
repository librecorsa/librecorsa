/**
 * The hill climb weekend's engine: the batches, the times worked out for the rivals, how they follow the player's pace,
 * and the three days' rules from Friday to the trophies.
 *
 *   npx tsx scripts/verify/verify-hillclimb-weekend.ts
 */
import assert from "node:assert/strict";
import { BUILT_IN_CAR_META, CAR_META_BY_ID, type BuiltInCarId } from "../../src/lib/cars/car-names";
import { batchOfBuiltIn, batchOfPhysics, curatedGrid, HILL_BATCH_IDS, HILL_BATCHES, HILL_SLOT_BATCHES, HILL_SLOT_IDS, slotOfBatch, unbatchedCars, type HillBatchId } from "../../src/lib/hillclimb/batches";
import { HILL_SESSIONS, HILL_WEATHERS, isWet, makeForecast, roadOf } from "../../src/lib/hillclimb/forecast";
import { DRY_ROAD, HillTimes } from "../../src/lib/hillclimb/hill-solver";
import { ADAPTIVE_LEAD, dryBest, GUESS_SLACK, paceRatio, skillGap, type HillPace, type HillRun, type PlayerTime } from "../../src/lib/hillclimb/pace";
import {
  beginRun,
  bestOf,
  BATCH_ENTRIES,
  canMulligan,
  closeBatch,
  cutMs,
  DEFAULT_HILL_SETTINGS,
  driveOf,
  festivalBoard,
  festivalTally,
  newWeekend,
  nextSession,
  PLAYER_ID,
  playerTurn,
  qualified,
  qualifiers,
  qualifying,
  qualiOrder,
  recordRun,
  runningOrder,
  settleLive,
  SHOOTOUT_ENTRIES,
  shootout,
  startSaturday,
  startSunday,
  takeMulligan,
  type HillContext,
  type HillSettings,
  type HillWeekend,
} from "../../src/lib/hillclimb/weekend";
import { makeTestHill, TEST_HILL } from "../lib/test-hill";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: unknown = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : `  (${detail})`}`);
  if (!ok) failures.push(name);
};

// ── Batches ────────────────────────────────────────────────────────────────────────────────────────────────────────
check("every released car is in a batch", unbatchedCars().length === 0, unbatchedCars().join(", "));
const everyCar = HILL_BATCH_IDS.flatMap((b) => HILL_BATCHES[b]);
check("no car is in two batches", new Set(everyCar).size === everyCar.length);
check("a car's physics model leads to the car's own batch", BUILT_IN_CAR_META.every((c) => c.preview || batchOfPhysics(c.physics) === batchOfBuiltIn(c.id)));
check("a mod on the rigid-body F1 runs with the formula cars", batchOfPhysics("f12026-car") === "formula");
check("a preview car runs nowhere", batchOfPhysics("ka100") === null);
check("each batch belongs to one slot", HILL_BATCH_IDS.every((b) => HILL_SLOT_IDS.filter((s) => HILL_SLOT_BATCHES[s].includes(b)).length === 1));
const all = () => true;
const grid = curatedGrid(undefined, all);
check("the curated grid fills the four slots with four batches", grid.length === 4 && new Set(grid.map((g) => g.batch)).size === 4);
const own = curatedGrid({ car: "nissan-r33-jgtc", batch: "gt" }, all);
check("the player's car takes its own slot of it", own.find((g) => g.slot === "gt")?.car === "nissan-r33-jgtc" && own.length === 4);

// ── Times up the hill ──────────────────────────────────────────────────────────────────────────────────────────────
const hill = makeTestHill();
const times = new HillTimes(hill);
const t = (id: BuiltInCarId) => times.plan(CAR_META_BY_ID[id].physics).timeS;
console.log(HILL_BATCH_IDS.map((b) => `      ${b}: ${HILL_BATCHES[b].map((c) => `${c} ${t(c).toFixed(1)}`).join("  ")}`).join("\n"));
check("every car gets up in 25 to 95 s", everyCar.every((c) => t(c) > 25 && t(c) < 95));
check("splits come in order inside the run", everyCar.every((c) => {
  const p = times.plan(CAR_META_BY_ID[c].physics);
  return p.splitsS !== null && 0 < p.splitsS[0] && p.splitsS[0] < p.splitsS[1] && p.splitsS[1] < p.timeS;
}));
const still = new HillTimes({ ...hill, runUpM: 0 }).plan("liana").timeS;
check("standing short of the line saves the time it takes to get to it", still - t("liana") > 0.8 && still - t("liana") < 2.5, `${(still - t("liana")).toFixed(2)} s in a Liana`);
const flat = new HillTimes({ ...hill, track: { ...hill.track, slope: new Float64Array(hill.track.n) } });
check("the climb costs a small car more than a quick one", t("liana") / flat.plan("liana").timeS > t("lc26") / flat.plan("lc26").timeS && t("liana") > flat.plan("liana").timeS);
const wet = roadOf({ weather: "light_rain", timeOfDay: "midday", rubber: "medium", rainChance: 80 });
const soaked = roadOf({ weather: "heavy_rain", timeOfDay: "midday", rubber: "medium", rainChance: 100 });
const green = roadOf({ weather: "clear", timeOfDay: "morning", rubber: "green", rainChance: 0 });
const factor = (r: typeof wet) => times.roadFactor("amg-gt3", r);
check("green, wet and soaked roads are slower in that order", 1 < factor(green) && factor(green) < factor(wet) && factor(wet) < factor(soaked), [green, wet, soaked].map((r) => factor(r).toFixed(3)).join(" "));

const pace: HillPace = {
  referenceMs: (p) => times.plan(p).timeS * 1000,
  plan: (p, r) => times.plan(p, r),
  roadFactor: (p, r) => times.roadFactor(p, r),
};

// ── Weather ────────────────────────────────────────────────────────────────────────────────────────────────────────
const seeds = Array.from({ length: 300 }, (_, i) => (i + 1) * 7919);
const wetShare = (id: (typeof HILL_WEATHERS)[number]) => seeds.flatMap((s) => HILL_SESSIONS.map((q) => makeForecast(s, id)[q])).filter((x) => isWet(x.weather)).length / (seeds.length * 4);
check("a dry festival is dry", wetShare("dry") === 0);
check("Classic Sussex is mostly dry, a British summer mostly isn't", wetShare("classic") > 0.12 && wetShare("classic") < 0.35 && wetShare("british") > 0.45 && wetShare("british") < 0.75, `${wetShare("classic").toFixed(2)} ${wetShare("british").toFixed(2)}`);
const dryF = makeForecast(5, "dry");
check("the road rubbers in over a dry weekend", HILL_SESSIONS.map((s) => dryF[s].rubber).join() === "green,medium,natural,heavy");
assert.deepEqual(makeForecast(42, "british"), makeForecast(42, "british"));

// ── A weekend ──────────────────────────────────────────────────────────────────────────────────────────────────────
let clock = 1_000_000;
const ctx = (records: Partial<Record<string, number>> = {}, withPace = pace): HillContext => ({
  pace: withPace,
  recordMs: (car) => records[car] ?? null,
  cars: (b) => [...HILL_BATCHES[b]],
  now: () => ++clock,
});
const start = (seed: number, picks: BuiltInCarId[], settings: Partial<HillSettings> = {}): HillWeekend =>
  newWeekend({
    id: `w${seed}`,
    seed,
    trackId: "goodwood",
    format: picks.length > 1 ? "festival" : "single",
    settings: { ...DEFAULT_HILL_SETTINGS, weather: "dry", ...settings },
    playerCode: "ABC",
    picks: picks.map((car) => ({ car, batch: batchOfBuiltIn(car)!, physics: CAR_META_BY_ID[car].physics })),
    now: ++clock,
  });
const clean = (ms: number): HillRun => ({ status: "clean", ms: Math.round(ms), splits: [Math.round(ms * 0.32), Math.round(ms * 0.6)] });
const lost = (status: HillRun["status"]): HillRun => ({ status, ms: status === "dnf" ? null : 50_000, splits: [null, null] });
/** The player drives at `off` over the quickest in the car, on the road of each session */
const drive = (w: HillWeekend, i: number, c: HillContext, off: number, run?: HillRun) => {
  const session = nextSession(w, i)!;
  const e = w.entries[i];
  const ms = c.pace.referenceMs(e.physics) * (1 + off) * c.pace.roadFactor(e.physics, roadOf(w.forecast[session]));
  return recordRun(beginRun(w, i, c), i, run ?? clean(ms), c);
};

const c0 = ctx();
let w = start(11, ["amg-gt3"]);
check("a batch has twelve entries", HILL_BATCH_IDS.every((b) => w.rivals[b].length + (b === "gt" ? 1 : 0) === BATCH_ENTRIES));
check("five of the rivals in the player's batch are the regulars", w.rivals.gt.filter((r) => r.regular).length === 5 && w.rivals.road.every((r) => !r.regular));
check("nobody is in a batch twice", HILL_BATCH_IDS.every((b) => new Set(w.rivals[b].map((r) => r.id)).size === w.rivals[b].length));
check("Friday is open practice", nextSession(w, 0) === "practice" && driveOf(w, 0)!.flashbacks && driveOf(w, 0)!.ghosts);
for (const off of [0.06, 0.05, 0.05, 0.055, 0.07, 0.06, 0.08, 0.09, 0.052]) w = drive(w, 0, c0, off);
check("practice keeps the best run and a few of the last", w.entries[0].practice.length <= 6 && Math.abs(bestOf(w.entries[0].practice)! / (pace.referenceMs("amg-gt3") * 1.05 * pace.roadFactor("amg-gt3", roadOf(w.forecast.practice))) - 1) < 1e-4);
check("no rival has a time on Friday", qualifying(w, "gt").every((r) => r.ms === null));
w = startSaturday(w, c0);
check("Saturday allows no flashback", !driveOf(w, 0)!.flashbacks && driveOf(w, 0)!.ghosts);
const ahead = qualifying(beginRun(w, 0, c0), "gt").filter((r) => r.run).length;
check("some rivals have set a time before the player's first run", ahead >= 5 && ahead <= 8 && ahead === qualiOrder(w, "gt").indexOf(PLAYER_ID), ahead);
w = drive(w, 0, c0, 0.05);
check("everyone has a run after the player's first", qualifying(w, "gt").filter((r) => r.run).length >= BATCH_ENTRIES);
const firstRuns = JSON.stringify(w.rivals.gt.map((r) => r.quali[0]));
assert.equal(startSunday(w, c0), w, "Sunday waits for the second run");
w = drive(w, 0, c0, 0.02);
check("a rival's time never changes once it is set", JSON.stringify(w.rivals.gt.map((r) => r.quali[0])) === firstRuns);
check("no third run", nextSession(w, 0) === null && recordRun(w, 0, clean(1), c0) === w);
w = startSunday(w, c0);
check("eight go through, in reverse order of qualifying", qualifiers(w, "gt").length === SHOOTOUT_ENTRIES && runningOrder(w, "gt")[0].id === qualifiers(w, "gt")[7].id && cutMs(w, "gt") === qualifiers(w, "gt")[7].ms);
check("the player is through", qualified(w, 0) && playerTurn(w, "gt") >= 0);
check("the shootout allows no flashback and no ghost", !driveOf(w, 0)!.flashbacks && !driveOf(w, 0)!.ghosts);
const finals = JSON.stringify(w.rivals);
check("the board keeps the shootout to itself until it is over", festivalBoard(w).filter((r) => r.batch === "gt").every((r) => r.ms === qualifying(w, "gt").find((q) => q.id === r.id)!.ms));
w = drive(w, 0, c0, -0.05);
check("Sunday's times were set before the first car ran", JSON.stringify(w.rivals) === finals);
check("one shot only", nextSession(w, 0) === null);
w = closeBatch(w, 0, c0);
check("a run well under the field wins", w.day === "done" && shootout(w, "gt")[0].id === PLAYER_ID);
check("the board has every batch at the end", new Set(festivalBoard(w).map((r) => r.batch)).size === 6);
check("the board is by time", festivalBoard(w).every((r, i, a) => i === 0 || a[i - 1].ms! <= r.ms!));

// ── The rivals follow the player's best, whatever else they drove ──────────────────────────────────────────────────
const soakedTime = (off: number): PlayerTime => ({ physics: "amg-gt3", ms: pace.referenceMs("amg-gt3") * (1 + off) * pace.roadFactor("amg-gt3", soaked), road: soaked });
const dryTime = (off: number, physics: PlayerTime["physics"] = "amg-gt3"): PlayerTime => ({ physics, ms: pace.referenceMs(physics) * (1 + off), road: DRY_ROAD });
const target = (times: PlayerTime[], road: typeof soaked) => dryBest(pace, times, "amg-gt3", road)! / pace.referenceMs("amg-gt3") - 1;
check("a slow run in the rain doesn't replace a quick dry one", Math.abs(target([dryTime(0.01), soakedTime(0.25)], soaked) - (1.01 * (1 + GUESS_SLACK) - 1)) < 1e-6);
check("a quick run in the rain counts for a dry road", Math.abs(target([dryTime(0.25), soakedTime(0.03)], DRY_ROAD) - (1.03 * (1 + GUESS_SLACK) - 1)) < 1e-6);
check("another run never makes the rivals slower", [soaked, green].every((road) => [0.01, 0.1, 0.25].every((off) => target([dryTime(0.02), soakedTime(off)], road) <= target([dryTime(0.02)], road) + 1e-9)));
const slowElsewhere = paceRatio(pace, [dryTime(0.02), dryTime(0.4, "lc-lmdh")], green)!;
check("a slow run in one car doesn't slow the rivals in another", Math.abs(slowElsewhere - paceRatio(pace, [dryTime(0.02)], green)!) < 1e-9 && paceRatio(pace, [dryTime(-0.1)], DRY_ROAD) === 1);

// ── Runs that don't count ──────────────────────────────────────────────────────────────────────────────────────────
let bad = startSaturday(drive(start(12, ["amg-gt3"], { mulligans: 1 }), 0, c0, 0.04), c0);
bad = drive(bad, 0, c0, 0, lost("invalid"));
check("an invalid run gives no time", bestOf(bad.entries[0].quali) === null);
check("a mulligan gives the run back, once", canMulligan(bad, 0) && takeMulligan(bad, 0, c0).entries[0].quali.length === 0 && !canMulligan(takeMulligan(bad, 0, c0), 0));
const left = settleLive(beginRun(bad, 0, c0), c0);
check("a run walked away from is used up", left.entries[0].quali.length === 2 && left.entries[0].quali[1].status === "quit" && left.live === null);
const out = startSunday(left, c0);
check("without a time there is no shootout, but there is one to watch", !qualified(out, 0) && nextSession(out, 0) === null && runningOrder(out, "gt").length === SHOOTOUT_ENTRIES);
check("… and the weekend can end", closeBatch(out, 0, c0).day === "done");
let dnf = start(13, ["amg-gt3"]);
dnf = startSaturday(drive(dnf, 0, c0, 0.03), c0);
dnf = startSunday(drive(drive(dnf, 0, c0, 0.0), 0, c0, 0.0), c0);
dnf = closeBatch(drive(dnf, 0, c0, 0, lost("dnf")), 0, c0);
const dnfRow = shootout(dnf, "gt").find((r) => r.id === PLAYER_ID)!;
check("a shootout run into the bales comes behind everyone with a time", dnfRow.ms === null && shootout(dnf, "gt").every((r) => r.ms === null || r.place < dnfRow.place));

// ── Adaptive pace ──────────────────────────────────────────────────────────────────────────────────────────────────
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
/** Many weekends of a player who is always `off` the quickest in the car, and `better` than that in the shootout */
function season(car: BuiltInCarId, off: number, settings: Partial<HillSettings> = {}, better = 0, n = 80) {
  const lead: number[] = [];
  const eighth: number[] = [];
  let through = 0;
  let wins = 0;
  let podiums = 0;
  let dnfs = 0;
  let runs = 0;
  for (let k = 0; k < n; k++) {
    let x = startSaturday(drive(start(1000 + k * 37, [car], settings), 0, c0, off), c0);
    x = drive(drive(x, 0, c0, off + 0.004), 0, c0, off);
    x = startSunday(x, c0);
    if (!qualified(x, 0)) continue;
    through++;
    x = closeBatch(drive(x, 0, c0, off - better * (1 + off)), 0, c0);
    const res = shootout(x, x.entries[0].batch);
    const me = res.find((r) => r.id === PLAYER_ID)!;
    const others = res.filter((r) => r.id !== PLAYER_ID && r.ms !== null);
    lead.push(1 - others[0].ms! / me.ms!);
    eighth.push(others[others.length - 1].ms! / me.ms! - 1);
    wins += me.place === 1 ? 1 : 0;
    podiums += me.place <= 3 ? 1 : 0;
    const f = x.rivals[x.entries[0].batch].map((r) => r.final).filter(Boolean) as HillRun[];
    dnfs += f.filter((r) => r.status === "dnf").length;
    runs += f.length;
  }
  return { lead: mean(lead), eighth: mean(eighth), through: through / n, wins: wins / n, podiums: podiums / n, dnfs: dnfs / runs };
}
for (const [car, off] of [["amg-gt3", 0.02], ["amg-gt3", 0.18], ["liana", 0.08], ["lc25", 0.03], ["mx5-cup", 0.12]] as const) {
  const r = season(car, off);
  const best = season(car, off, {}, 0.006);
  const say = `best rival ${(r.lead * 100).toFixed(2)} % ahead, last through ${(r.eighth * 100).toFixed(2)} % behind, wins ${(r.wins * 100).toFixed(0)} % (${(best.wins * 100).toFixed(0)} % on a run 0.6 % better), podiums ${(r.podiums * 100).toFixed(0)} %, DNF ${(r.dnfs * 100).toFixed(1)} %`;
  check(`${car} at ${off * 100} % off: the best rival is about ${ADAPTIVE_LEAD * 100} % quicker`, r.lead > 0.002 && r.lead < 0.008 && r.eighth > 0.012 && r.eighth < 0.035 && r.through > 0.95, say);
  check("… beaten by the player's usual run now and then, by a better one often", r.wins >= 0.03 && r.wins < 0.3 && best.wins > 0.3 && best.wins < 0.85 && r.podiums > 0.4);
}
const quick = season("amg-gt3", 0.02, { weather: "british" });
check("a changeable weekend keeps the rivals in reach", Math.abs(quick.lead) < 0.03 && quick.through > 0.9, `${(quick.lead * 100).toFixed(2)} %`);

// Holding back on Friday: a record in the car, or a quicker Saturday, brings the rivals along
const bestFinal = (x: HillWeekend, b: HillBatchId) => Math.min(...x.rivals[b].map((r) => (r.final?.status === "clean" ? r.final.ms! : Infinity)));
const weekendAt = (fri: number, sat: number, c: HillContext, seed = 77) => startSunday(drive(drive(startSaturday(drive(start(seed, ["amg-gt3"]), 0, c, fri), c), 0, c, sat), 0, c, sat), c);
check("a slow Friday is made up by the pace of Saturday", Math.abs(bestFinal(weekendAt(0.2, 0.02, c0), "gt") / bestFinal(weekendAt(0.02, 0.02, c0), "gt") - 1) < 1e-3);
check("a slow Saturday doesn't slow the rivals down", Math.abs(bestFinal(weekendAt(0.02, 0.2, c0), "gt") / bestFinal(weekendAt(0.02, 0.02, c0), "gt") - 1) < 1e-3);
const withRecord = ctx({ "amg-gt3": pace.referenceMs("amg-gt3") * 1.02 });
check("neither does holding back all weekend with a quick record", Math.abs(bestFinal(weekendAt(0.2, 0.2, withRecord), "gt") / bestFinal(weekendAt(0.02, 0.02, c0), "gt") - 1) < 1e-3);
// No practice at all: the first qualifying run sets the pace, whatever it is
let cold = startSaturday(start(78, ["amg-gt3"]), c0);
check("without practice or a record nobody has a time before the player", qualifying(beginRun(cold, 0, c0), "gt").every((r) => r.run === null));
cold = drive(cold, 0, c0, 0.15);
const p1 = qualifying(cold, "gt");
check("… and the rivals then run at the player's pace", p1.every((r) => r.run !== null) && Math.abs(p1[0].ms! / p1.find((r) => r.id === PLAYER_ID)!.ms! - 1) < 0.02);
// Practice in one car only: the others' rivals go by it
let two = drive(start(79, ["vw-scirocco-gtx", "amg-gt3"]), 1, c0, 0.1);
two = startSaturday(two, c0);
const road = Math.min(...two.rivals.road.map((r) => r.quali[0]?.ms ?? Infinity)) / (pace.referenceMs("vw-scirocco-gtx") * pace.roadFactor("vw-scirocco-gtx", roadOf(two.forecast.quali1)));
check("a car nobody practised has rivals at the pace shown in the other", road > 1.08 && road < 1.14, road.toFixed(3));

// ── Fixed skill ────────────────────────────────────────────────────────────────────────────────────────────────────
const fixedBest = (skill: number) => {
  const xs: number[] = [];
  for (let k = 0; k < 40; k++) xs.push(bestFinal(weekendFixed(skill, 500 + k), "gt"));
  return mean(xs) / Math.min(...HILL_BATCHES.gt.map((c) => pace.referenceMs(CAR_META_BY_ID[c].physics) * pace.roadFactor(CAR_META_BY_ID[c].physics, roadOf(dryF.final))));
};
const weekendFixed = (skill: number, seed: number) => {
  const s = startSaturday(start(seed, ["amg-gt3"], { adaptive: false, skill }), c0);
  return startSunday(drive(drive(s, 0, c0, 0), 0, c0, 0), c0);
};
const levels = [0, 35, 70, 100].map(fixedBest);
check("fixed rivals go from Rookie to the quickest laps there are", levels[0] > levels[1] && levels[1] > levels[2] && levels[2] > levels[3] && Math.abs(levels[3] - 1) < 0.006, levels.map((x) => x.toFixed(3)).join(" "));
check("the skill gap ends at nothing", skillGap(100) === 0 && skillGap(0) > 0.1);

// ── A full festival ────────────────────────────────────────────────────────────────────────────────────────────────
let fest = start(21, grid.map((g) => g.car as BuiltInCarId));
check("entries run slowest batch first", fest.entries.every((e, i, a) => i === 0 || HILL_BATCH_IDS.indexOf(a[i - 1].batch) < HILL_BATCH_IDS.indexOf(e.batch)));
fest = startSaturday(drive(fest, 0, c0, 0.03), c0);
fest.entries.forEach((_, i) => (fest = drive(drive(fest, i, c0, 0.03), i, c0, 0.03)));
fest = startSunday(fest, c0);
check("Sunday's last batch runs in the evening light", driveOf(fest, 0)?.timeOfDay === "afternoon" && driveOf(fest, 3)?.timeOfDay === "golden_hour");
check("the tally starts at nothing for the player and the regulars", festivalTally(fest).length === 6 && festivalTally(fest).every((r) => r.points === 0));
fest.entries.forEach((_, i) => (fest = closeBatch(qualified(fest, i) ? drive(fest, i, c0, 0.02) : fest, i, c0)));
const tally = festivalTally(fest);
check("Driver of the Festival counts four shootouts", fest.day === "done" && tally.find((r) => r.id === PLAYER_ID)!.byBatch.length === 4 && tally[0].points > 0 && tally.every((r, i, a) => i === 0 || a[i - 1].points >= r.points), tally.slice(0, 4).map((r) => `${r.id} ${r.points}`).join(", "));
check("the regulars score in more than one batch", tally.filter((r) => r.id !== PLAYER_ID && r.byBatch.filter((p) => p !== null).length > 1).length >= 4);
const strongest = fest.entries.map((e) => fest.rivals[e.batch].filter((r) => r.regular).sort((a, b) => a.form - b.form)[0].id);
check("no regular is the best of them everywhere", new Set(strongest).size > 1);
check("the slot of a batch is found", slotOfBatch("formula") === "prototype" && slotOfBatch("touring") === "road");
check("a run ends at the finish line", TEST_HILL.finishS === hill.finishS && DRY_ROAD.waterMm === 0);

const size = JSON.stringify(fest).length;
check("a whole festival fits in a save", size < 60_000, `${(size / 1000).toFixed(1)} kB`);

if (failures.length) {
  console.error(`\n${failures.length} failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nAll hill climb weekend checks passed");
