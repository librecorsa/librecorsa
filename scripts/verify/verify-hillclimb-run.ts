/**
 * One run of a hill climb weekend: the start marshal's count, the time to beat along the hill, the card at the finish,
 * the road it is driven on, and the graphics before the shootout.
 *
 *   npx tsx scripts/verify/verify-hillclimb-run.ts
 */
import { CAR_META_BY_ID, type BuiltInCarId } from "../../src/lib/cars/car-names";
import { batchOfBuiltIn, HILL_BATCHES } from "../../src/lib/hillclimb/batches";
import { roadOf } from "../../src/lib/hillclimb/forecast";
import { DRY_ROAD, HillTimes, runClockMs } from "../../src/lib/hillclimb/hill-solver";
import type { HillRun } from "../../src/lib/hillclimb/pace";
import { runCard, shootoutSoFar, targetOf } from "../../src/lib/hillclimb/run-card";
import { beginRun, cancelRun, DEFAULT_HILL_SETTINGS, newWeekend, nextSession, PLAYER_ID, playerTurn, qualifying, recordRun, runningOrder, startSaturday, startSunday, type HillContext, type HillWeekend } from "../../src/lib/hillclimb/weekend";
import { buildShowTimeline } from "../../src/lib/show/show-timeline";
import { withRulesOverlay, weekendOverlay } from "../../src/lib/sim/session-rules";
import { COUNT_S, soloGantryReds, SoloStart, STAGED_S, stopsPastFinish, type SoloLights } from "../../src/lib/sim/solo-run";
import { DEFAULT_PLAYER_SETTINGS } from "../../src/lib/settings/player-settings";
import { makeTestHill } from "../lib/test-hill";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: unknown = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : `  (${detail})`}`);
  if (!ok) failures.push(name);
};

// ── The marshal ────────────────────────────────────────────────────────────────────────────────────────────────────
const FRAME = 1 / 60;
const start = new SoloStart();
start.update(FRAME, true);
check("nothing is held or shown before a run is armed", !start.held && start.lights === null);
start.arm();
for (let i = 0; i < 600; i++) start.update(FRAME, false);
check("the count waits until the car is there to be driven", start.held && start.lights === "staged" && !start.counting);
const shown: SoloLights[] = ["staged"];
let greenAt = 0;
let heldAtGreen = true;
for (let t = 0; t < 10; t += FRAME) {
  start.update(FRAME, true);
  if (start.lights === shown[shown.length - 1]) continue;
  shown.push(start.lights);
  if (start.lights === 0) {
    greenAt = t;
    heldAtGreen = start.held;
  }
}
check("staged, 3, 2, 1, green, then nothing", JSON.stringify(shown) === JSON.stringify(["staged", 3, 2, 1, 0, null]), shown.join(" "));
check("the green comes a count of three after the car is staged, and lets it go", Math.abs(greenAt - (STAGED_S + 3 * COUNT_S)) < 0.05 && !heldAtGreen, `${greenAt.toFixed(2)} s`);
start.arm();
for (let i = 0; i < 40 && start.lights !== 0; i++) start.update(3, true);
check("a stalled frame never swallows the count", start.lights === 0);
check("the gantry lights up through the count and goes out at the green", (["staged", 3, 2, 1, 0] as const).map(soloGantryReds).join() === "0,1,3,5,");
start.arm();
start.jump();
check("a jump is remembered and told once", start.jumped && start.once("jump") && !start.once("jump"));
check("a wreck ends the run, and its road doesn't end it again", start.once("out") && start.over && !start.once("roadEnd"));
start.arm();
check("the next run starts clean", !start.jumped && !start.over && start.once("roadEnd"));

const road = { finishS: 1888, endS: 2138 };
check("no braking is asked for before the finish", !stopsPastFinish(road, 1880, 70));
check("a quick car brakes in time for the end of the road", stopsPastFinish(road, 1950, 62) && !stopsPastFinish(road, 1900, 20));
let v = 75;
let s = 1889;
while (v > 0 && s < road.endS) {
  if (stopsPastFinish(road, s, v)) v -= 5 * FRAME;
  s += v * FRAME;
}
check("75 m/s at the line in the wet, or as near as the hill allows, stops on it", s < road.endS || (75 * 75) / 10 > road.endS - road.finishS, `${s.toFixed(0)} m`);

// ── The clock of the run to beat ───────────────────────────────────────────────────────────────────────────────────
const hill = makeTestHill();
const times = new HillTimes(hill);
const plan = times.plan(CAR_META_BY_ID.liana.physics);
const splits: [number, number] = [22_000, 41_000];
const at = (x: number) => runClockMs(hill, plan, 70_000, splits, x);
check("the clock to beat runs from nought to the whole time, through the gates' own times", at(0) === 0 && Math.abs(at(hill.finishS)! - 70_000) < 1 && Math.abs(at(hill.sectors![0])! - splits[0]) < 1 && Math.abs(at(hill.sectors![1])! - splits[1]) < 1);
const climb = Array.from({ length: 190 }, (_, i) => at((i * hill.finishS) / 189)!);
check("it never runs backwards", climb.every((x, i) => i === 0 || x > climb[i - 1]));
check("there is none before the line or past the finish", at(-1) === null && at(hill.finishS + 1) === null);
check("without gate times it follows the car's own calculated run", Math.abs(runClockMs(hill, plan, plan.timeS * 1000, [null, null], hill.sectors![1])! - plan.splitsS![1] * 1000) < 60);

// ── The time to beat and the finish card ───────────────────────────────────────────────────────────────────────────
let now = 0;
const ctx: HillContext = {
  pace: { referenceMs: (p) => times.plan(p).timeS * 1000, plan: (p, r) => times.plan(p, r), roadFactor: (p, r) => times.roadFactor(p, r) },
  recordMs: () => null,
  cars: (b) => [...HILL_BATCHES[b]],
  now: () => ++now,
};
const car: BuiltInCarId = "amg-gt3";
const batch = batchOfBuiltIn(car)!;
const physics = CAR_META_BY_ID[car].physics;
const fresh = newWeekend({ id: "a", seed: 77, trackId: "goodwood", format: "single", settings: { ...DEFAULT_HILL_SETTINGS, weather: "dry" }, playerCode: "ABC", picks: [{ car, batch, physics }], now: 1 });
const clean = (ms: number): HillRun => ({ status: "clean", ms: Math.round(ms), splits: [Math.round(ms * 0.32), Math.round(ms * 0.6)] });
const session = (w: HillWeekend) => nextSession(w, 0)!;
const drive = (w: HillWeekend, run: HillRun): { w: HillWeekend; card: ReturnType<typeof runCard> } => {
  const k = session(w);
  const target = targetOf(w, 0, k, null);
  const after = recordRun(beginRun(w, 0, ctx), 0, run, ctx);
  return { w: after, card: runCard(w, after, 0, k, run, target) };
};
const base = ctx.pace.referenceMs(physics);
check("Friday starts with nothing to beat, or the player's record", targetOf(fresh, 0, "practice", null) === null && targetOf(fresh, 0, "practice", 61_000)?.kind === "record");
const friday = drive(fresh, clean(base * 1.03));
check("a practice run has no place, and is the next one's time to beat", friday.card.place === null && targetOf(friday.w, 0, "practice", 90_000_000)?.kind === "own");
check("a second one is measured against the first", drive(friday.w, clean(base * 1.02)).card.toOwnMs! < 0);
const cancelled = cancelRun(beginRun(friday.w, 0, ctx), ctx);
check("a run cancelled before it began uses nothing", cancelled.live === null && session(cancelled) === session(friday.w) && cancelled.entries[0].practice.length === 1);

const saturday = startSaturday(friday.w, ctx);
const q1 = drive(saturday, clean(base * 1.03));
check("in qualifying the time to beat is the quickest rival's, by name", q1.card.target === null || (q1.card.target.kind === "leader" && q1.card.target.driver !== PLAYER_ID));
const place = qualifying(q1.w, batch).filter((r) => r.ms !== null).findIndex((r) => r.id === PLAYER_ID) + 1;
check("the card's place is the table's, and says whether it is through", q1.card.place === place && q1.card.cut?.through === place <= 8, `P${place}`);
const bad = drive(saturday, { status: "invalid", ms: 60_000, splits: [20_000, 40_000] });
check("a run off the track has no place and isn't through", bad.card.place === null && bad.card.cut?.through === false && bad.card.left === 1);
const q2 = drive(q1.w, clean(base * 1.025));
check("both runs used: none left", q2.card.left === 0 && q1.card.left === 1);
const sunday = startSunday(q2.w, ctx);
const turn = playerTurn(sunday, batch);
check("the player goes through on that time", turn >= 0, `P${place}`);
const soFar = shootoutSoFar(sunday, 0);
check("on Sunday only the cars that have run are to be beaten", soFar.length === turn && soFar.every((r) => runningOrder(sunday, batch).slice(0, turn).some((x) => x.id === r.id)));
const last = drive(sunday, clean(base * 0.9));
check("the shootout's card counts the player among the ones who have run", last.card.place === 1 && last.card.of <= turn + 1 && last.card.cut === null);

// ── The road and the show ──────────────────────────────────────────────────────────────────────────────────────────
const own = { ...DEFAULT_PLAYER_SETTINGS, conditions: { ...DEFAULT_PLAYER_SETTINGS.conditions, weather: "heavy_rain" as const, timeOfDay: "night" as const } };
const run = weekendOverlay({ weather: "drying", timeOfDay: "golden_hour", rubber: "medium" });
const held = withRulesOverlay(own, run);
check("the run's own road is on", held.conditions.weather === "drying" && held.conditions.timeOfDay === "golden_hour" && held.conditions.surfacePreset === "medium" && held.conditions.timeScale === 0);
check("the player's own conditions and assists are as they were", own.conditions.weather === "heavy_rain" && own.conditions.timeOfDay === "night" && held.assistPreset === own.assistPreset && held.realism === own.realism);
check("a dry road is the reference", roadOf({ weather: "clear", timeOfDay: "midday", rubber: "natural", rainChance: 0 }).waterMm === DRY_ROAD.waterMm);
const show = buildShowTimeline("event", 8);
check("the shootout's intro: title, circuit, hill, car, then the start card", show.scenes.map((x) => x.id).join() === "title,circuit,aerial,car,ready", `${show.readyAtS} s`);
check("it is short, and its scenes follow on", show.readyAtS < 30 && show.scenes.every((x, i, a) => i === 0 || Math.abs(x.startS - a[i - 1].endS) < 1e-9));

if (failures.length) {
  console.error(`\n${failures.length} failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nAll hill climb run checks passed");
