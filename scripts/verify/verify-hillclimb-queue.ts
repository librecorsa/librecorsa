/**
 * The queue at the start of a shootout run: the car ahead stands on the line through its own count and goes, its run is
 * watched, and the player's car rolls up to its start spot. The queue never gives away that car's time, never holds the
 * player for good, and is left out where the road has no room for it.
 *
 *   npx tsx scripts/verify/verify-hillclimb-queue.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatLapClock } from "../../src/components/hud/hud-format";
import { CAR_META_BY_ID, type BuiltInCarId } from "../../src/lib/cars/car-names";
import { batchOfBuiltIn, HILL_BATCHES } from "../../src/lib/hillclimb/batches";
import { HillFilmRun, HillReel, QUEUE_CLIP_S, type HillFilmSource } from "../../src/lib/hillclimb/hill-film";
import { HillQueue, hillQueueShown, MOVE_UP_S, queueFits, QUEUE_GAP_M, queueLights, type HillQueuePhase, type QueueFilm } from "../../src/lib/hillclimb/hill-queue";
import { HillTimes } from "../../src/lib/hillclimb/hill-solver";
import type { HillRun } from "../../src/lib/hillclimb/pace";
import { airRunOf, shootoutSoFar, targetOf } from "../../src/lib/hillclimb/run-card";
import { beginRun, DEFAULT_HILL_SETTINGS, newWeekend, playerTurn, recordRun, runningOrder, SHOOTOUT_ENTRIES, startSaturday, startSunday, type HillContext, type HillWeekend } from "../../src/lib/hillclimb/weekend";
import { soloGantryReds, type SoloLights } from "../../src/lib/sim/solo-run";
import { setActiveTrack } from "../../src/lib/track-data";
import { makeTestHill, TEST_HILL } from "../lib/test-hill";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: unknown = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : `  (${detail})`}`);
  if (!ok) failures.push(name);
};

const times = new HillTimes(makeTestHill());
const FRAME = 1 / 60;

const source = (reach: 0 | 1 | 3, whole = true): HillFilmSource => {
  const car: BuiltInCarId = "amg-gt3";
  const physics = CAR_META_BY_ID[car].physics;
  const plan = times.plan(physics);
  return {
    car: { id: "r1", code: "ABC", color: "#fff", car, physics },
    ms: reach === 3 ? plan.timeS * 1000 : null,
    splits: [reach >= 1 ? plan.splitsS![0] * 1000 : null, reach === 3 ? plan.splitsS![1] * 1000 : null],
    plan,
    finishS: TEST_HILL.finishS,
    endS: TEST_HILL.endS,
    runUpM: TEST_HILL.runUpM,
    gates: [...TEST_HILL.sectors],
    offsetM: () => 0,
    applause: 1,
    whole,
    queue: true,
  };
};

/** The queue and the film of the car ahead, frame by frame as the session runs them */
function play(src: HillFilmSource, loadS: number) {
  const reel = new HillReel(new HillFilmRun(src));
  const q = new HillQueue();
  q.begin();
  const phases: (HillQueuePhase | null)[] = [q.phase];
  const lights: SoloLights[] = [];
  const at: Partial<Record<HillQueuePhase, number>> = {};
  let backJump = 0;
  let forwards = true;
  let rolled = 0;
  let back = q.backM;
  let t = 0;
  let launchS = 0;
  for (; q.active && t < 400; t += FRAME) {
    const loaded = t >= loadS;
    if (loaded && !reel.over) reel.advance(FRAME);
    const film: QueueFilm = { state: !loaded ? "loading" : reel.over ? "over" : "playing", fromCar: !loaded || reel.fromCar, out: src.ms === null };
    q.update(FRAME, film);
    if (q.phase !== phases[phases.length - 1]) phases.push(q.phase);
    if (q.phase !== null) at[q.phase] ??= t;
    if (q.phase === "ahead") {
      const now = queueLights(reel.ms, reel.run.fromMs);
      if (!lights.length || lights[lights.length - 1] !== now) lights.push(now);
      if (reel.ms < reel.run.fromMs) launchS = t;
    }
    backJump = Math.max(backJump, Math.abs(back - q.backM));
    if (q.backM > back + 1e-9) forwards = false;
    back = q.backM;
    rolled += q.speedMs * FRAME;
  }
  return { phases, lights, at, backJump, forwards, rolled, t, launchS: launchS - loadS, end: q.backM };
}

const run = play(source(3), 0.5);
check("loading, the car ahead, its run, moving up, the line", JSON.stringify(run.phases) === JSON.stringify(["loading", "ahead", "away", "up", null]), run.phases.join(" → "));
check("the car ahead gets the marshal's own count", JSON.stringify(run.lights) === JSON.stringify(["staged", 3, 2, 1, 0, null]), run.lights.join(" "));
check("the gantry counts it away", run.lights.map(soloGantryReds).join() === "0,1,3,5,,");
check("it stands long enough to be looked at, and is watched as it goes", run.launchS > 3.5 && run.launchS < 6 && run.at.away! - run.at.ahead! > QUEUE_CLIP_S.staged + 4, `${run.launchS.toFixed(1)} s to the green, ${(run.at.away! - run.at.ahead!).toFixed(1)} s from the car`);
check("the player's car is a length and a half behind it until then, and never goes back", run.forwards && run.end === 0);
check("it rolls up without a jump, its wheels turning just as far as it goes", run.backJump < 0.08 && Math.abs(run.rolled - QUEUE_GAP_M) < 0.05, `${(run.backJump * 100).toFixed(1)} cm a frame at most, ${run.rolled.toFixed(2)} m rolled`);
check("moving up takes its few seconds", Math.abs(run.t - run.at.up! - MOVE_UP_S) < 0.1);

const out = play(source(1), 0);
check("a car that goes out is cleared away first, then the player moves up", out.phases[out.phases.length - 1] === null && out.phases.includes("up"));
const clips = play(source(3, false), 0);
check("a run shown in clips ends the same way, and sooner", clips.phases.join() === run.phases.join() && clips.t < run.t, `${clips.t.toFixed(0)} s, whole ${run.t.toFixed(0)} s`);

const gone = new HillQueue();
gone.begin();
gone.update(FRAME, { state: "none", fromCar: true, out: false });
check("a car that can't be shown leaves the player on the line at once", !gone.active && gone.backM === 0);
gone.begin();
for (let i = 0; i < 600; i++) gone.update(0, { state: "playing", fromCar: true, out: false });
check("nothing moves while the drive waits", gone.phase === "ahead" && gone.backM === QUEUE_GAP_M && gone.speedMs === 0);
gone.moveUp();
check("called up early, it rolls from where it stands", gone.phase === "up" && Math.abs(gone.backM - QUEUE_GAP_M) < 1e-9);
gone.end();
gone.moveUp();
check("a queue that is over stays over", !gone.active);

// ── The road ───────────────────────────────────────────────────────────────────────────────────────────────────────
check("Goodwood's road has room behind its start line", queueFits({ startS: 4853.74, lengthM: 4913.74, runUpM: 6 }));
check("a road that begins just behind the car has none", !queueFits({ startS: 4900, lengthM: 4913.74, runUpM: 6 }) && !queueFits({ startS: 0, lengthM: 0, runUpM: 6 }));

// ── What the player knows ──────────────────────────────────────────────────────────────────────────────────────────
let clock = 0;
const ctx: HillContext = {
  pace: { referenceMs: (p) => times.plan(p).timeS * 1000, plan: (p, r) => times.plan(p, r), roadFactor: (p, r) => times.roadFactor(p, r) },
  recordMs: () => null,
  cars: (b) => [...HILL_BATCHES[b]],
  now: () => ++clock,
};
const car: BuiltInCarId = "amg-gt3";
const batch = batchOfBuiltIn(car)!;
const physics = CAR_META_BY_ID[car].physics;
const base = ctx.pace.referenceMs(physics);
const clean = (ms: number): HillRun => ({ status: "clean", ms: Math.round(ms), splits: [Math.round(ms * 0.32), Math.round(ms * 0.6)] });
let sundays = 0;
let ledByAhead = 0;
let leaks = 0;
let wholes = 0;
let applauseOk = true;
for (let seed = 1; seed <= 60; seed++) {
  let w: HillWeekend = newWeekend({ id: `q${seed}`, seed: seed * 131, trackId: "goodwood", format: "single", settings: { ...DEFAULT_HILL_SETTINGS, weather: "dry" }, playerCode: "ABC", picks: [{ car, batch, physics }], now: 1 });
  for (const pace of [1.03, 1.01, 1.005]) {
    if (pace === 1.01) w = startSaturday(w, ctx);
    w = recordRun(beginRun(w, 0, ctx), 0, clean(base * pace), ctx);
  }
  w = recordRun(beginRun(w, 0, ctx), 0, clean(base * 1.02), ctx);
  w = startSunday(w, ctx);
  const turn = playerTurn(w, batch);
  if (turn <= 0) continue;
  sundays++;
  const order = runningOrder(w, batch);
  const ahead = order[turn - 1];
  const hidden = shootoutSoFar(w, 0, 1);
  const told = shootoutSoFar(w, 0);
  if (hidden.some((r) => r.id === ahead.id) || hidden.length !== turn - 1 || !told.some((r) => r.id === ahead.id)) leaks++;
  if (targetOf(w, 0, "final", null, 1)?.driver === ahead.id) leaks++;
  if (targetOf(w, 0, "final", null)?.driver === ahead.id) ledByAhead++;
  const air = order.map((r) => airRunOf(w, batch, r.id));
  wholes += air.filter((a, i) => a?.whole && i === turn - 1).length;
  if (air.some((a, i) => a?.whole && i !== turn - 1) || air[turn] !== null) wholes = NaN;
  for (let i = 0; i < order.length; i++) {
    const a = air[i];
    if (a && a.run.ms !== null && a.run.status === "clean" && (a.applause === 1) !== (a.lead === null || a.run.ms < a.lead.ms)) applauseOk = false;
  }
}
check("while the car ahead is on the line, neither the board nor the time to beat knows how it does", sundays > 20 && leaks === 0, `${sundays} shootouts of ${SHOOTOUT_ENTRIES}`);
check("... and its time is the one to beat afterwards when it leads", ledByAhead > 3, `${ledByAhead} times`);
check("the run before the player's is shown whole, no other by that rule", wholes === sundays);
check("only a run that takes the lead brings the hill to its feet", applauseOk);

// ── What the HUD is told ───────────────────────────────────────────────────────────────────────────────────────────
let told = 0;
const stop = hillQueueShown.subscribe(() => told++);
hillQueueShown.set("ahead");
hillQueueShown.set("ahead");
hillQueueShown.set("away");
stop();
hillQueueShown.set(null);
check("the HUD hears of each change once", told === 2 && hillQueueShown.get() === null);

// ── What the drive makes of it ─────────────────────────────────────────────────────────────────────────────────────
const drive = readFileSync(join(__dirname, "../../src/lib/drive-session.ts"), "utf8");
check("the player's car is drawn back whichever physics has it so far", /queuePose\.apply\(renderCarPos, leadInQuat, queue\.backM/.test(drive) && /const queueDrawn = v4Drives && !leadDrawn && queue\.backM > 0;/.test(drive));
check("and the last look at V4's pose before the draw doesn't pull it up to the line", /v4LateNudge && v4Play && [^\n]*!\(queue\.backM > 0\)\) \{/.test(drive));
const samples = Array.from({ length: 1300 }, (_, i) => ({ s: i * 2, p: [0, 0, i * 2], t: [0, 0, 1], k: 0 }));
setActiveTrack("test-hill", {
  metadata: { lengthMeters: TEST_HILL.lengthM, baseAltitudeM: 0, pointToPoint: { startS: TEST_HILL.lengthM - 60, finishS: TEST_HILL.finishS, endS: TEST_HILL.endS } },
  samples, turns: [], drsZones: [], cameras: [], spawnGrid: [],
} as unknown as Parameters<typeof setActiveTrack>[1]);
const shownClock = (trackDistanceM: number) => formatLapClock({ currentLapTimeMs: 4321, trackDistanceM, outLap: false });
check("no seconds tick on the HUD until the car is over the start line", shownClock(TEST_HILL.lengthM - TEST_HILL.runUpM) === "0:00.000" && shownClock(3) === "0:04.321", `${shownClock(TEST_HILL.lengthM - TEST_HILL.runUpM)} then ${shownClock(3)}`);

if (failures.length) {
  console.error(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nAll hill climb queue checks passed");
