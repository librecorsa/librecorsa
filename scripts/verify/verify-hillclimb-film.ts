/**
 * A rival's filmed run on the Sunday of a hill climb weekend: the car goes over every gate and the finish at the times
 * the board gives it, never backwards or in a jump, from standing in its box to standing on the road past the finish,
 * and the clips shown of it are in order and hold every gate.
 *
 *   npx tsx scripts/verify/verify-hillclimb-film.ts
 */
import { HILL_BATCH_IDS, HILL_BATCHES } from "../../src/lib/hillclimb/batches";
import { clipsOf, engineAt, HillFilmRun, HillReel, staysFrom, THREAT_MS, type HillEngine, type HillFilmSource, type HillFilmState } from "../../src/lib/hillclimb/hill-film";
import { drivelineOf } from "../../src/lib/hillclimb/hill-film-player";
import { HillTimes } from "../../src/lib/hillclimb/hill-solver";
import { CAR_META_BY_ID } from "../../src/lib/cars/car-names";
import { makeTestHill, TEST_HILL } from "../lib/test-hill";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: unknown = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : `  (${detail})`}`);
  if (!ok) failures.push(name);
};

const course = makeTestHill();
const times = new HillTimes(course);
const cars = HILL_BATCH_IDS.map((id) => HILL_BATCHES[id][Math.floor(HILL_BATCHES[id].length / 2)]);

const source = (car: (typeof cars)[number], pace: number, reach: 0 | 1 | 2 | 3): HillFilmSource => {
  const physics = CAR_META_BY_ID[car].physics;
  const plan = times.plan(physics);
  // The gates' times a little off the plan's own shares, as a rival's are
  const ms = plan.timeS * 1000 * pace;
  const splits = plan.splitsS!.map((s, i) => s * 1000 * pace * (i ? 1.006 : 0.992));
  return {
    car: { id: "r1", code: "ABC", color: "#fff", car, physics },
    ms: reach === 3 ? ms : null,
    splits: [reach >= 1 ? splits[0] : null, reach >= 2 ? splits[1] : null],
    plan,
    finishS: TEST_HILL.finishS,
    endS: TEST_HILL.endS,
    runUpM: TEST_HILL.runUpM,
    gates: [...TEST_HILL.sectors],
    offsetM: () => 0,
    applause: 1,
  };
};

let gateOff = 0;
let backwards = 0;
let jump = 0;
let hard = 0;
let past = -Infinity;
let startOff = 0;
let clipsBad = 0;
let marksOut = 0;
const lengths: number[] = [];
for (const car of cars) {
  for (const [pace, reach] of [[1, 3], [1.12, 3], [1.05, 0], [1.05, 1], [1.05, 2]] as const) {
    const src = source(car, pace, reach);
    const run = new HillFilmRun(src);
    const marks = [src.gates[0], src.gates[1], src.finishS];
    run.marksMs.forEach((m, i) => {
      if (m === null) return;
      const board = [...src.splits, src.ms][i];
      gateOff = Math.max(gateOff, Math.abs(run.msAt(marks[i]) - m), Math.abs(m - (board ?? Infinity)));
    });
    const a: HillFilmState = { s: 0, speedMs: 0, accelMs2: 0 };
    let was = { ...run.at(run.fromMs - 500, a) };
    startOff = Math.max(startOff, Math.abs(was.s + TEST_HILL.runUpM), was.speedMs);
    for (let t = run.fromMs - 500; t < run.toMs + 500; t += 1000 / 60) {
      const now = run.at(t, a);
      if (now.s < was.s - 1e-6) backwards++;
      // Where it goes from frame to frame against the speed it says
      jump = Math.max(jump, Math.abs((now.s - was.s) * 60 - 0.5 * (now.speedMs + was.speedMs)));
      hard = Math.max(hard, Math.abs(now.speedMs - was.speedMs) * 60);
      was = { ...now };
    }
    past = Math.max(past, was.s - TEST_HILL.endS);
    if (was.speedMs !== 0) past = Infinity;
    const clips = clipsOf(run);
    clips.forEach((c, i) => {
      if (!(c.toMs > c.fromMs) || (i && c.fromMs <= clips[i - 1].toMs)) clipsBad++;
    });
    for (const m of run.marksMs) if (m !== null && !clips.some((c) => m > c.fromMs && m < c.toMs)) marksOut++;
    const len = clips.reduce((sum, c) => sum + (c.toMs - c.fromMs) / 1000, 0);
    if (reach === 3) lengths.push(len);
    const reel = new HillReel(run, clips);
    let shownS = 0;
    let passed = 0;
    let order = true;
    while (!reel.over && shownS < 200) {
      reel.advance(1 / 30);
      if (reel.passed < passed) order = false;
      passed = reel.passed;
      shownS += 1 / 30;
    }
    if (!order || passed !== reach || Math.abs(shownS - len) > 0.5) clipsBad++;
  }
}
check("over each gate and the finish at the board's time", gateOff < 1, `${gateOff.toFixed(3)} ms off at most`);
check("standing in its box before the run", startOff < 0.01);
check("never backwards", backwards === 0);
check("its place moves at the speed it has", jump < 2.5, `${jump.toFixed(2)} m/s apart at most`);
check("no speed appears from nowhere", hard < 45, `${hard.toFixed(0)} m/s² at most`);
check("it stands again before the road ends", past < 0, `${past.toFixed(0)} m`);
check("clips in order, every gate the car got to in one, played to their end", clipsBad === 0 && marksOut === 0, `${clipsBad} ${marksOut}`);
check("a run is shown in a quarter of a minute or so", Math.min(...lengths) > 12 && Math.max(...lengths) < 26, `${Math.min(...lengths).toFixed(1)}–${Math.max(...lengths).toFixed(1)} s`);

// ── A car that may take the lead, and the run right before the player's ──
{
  const base = source("lc-gt3", 1, 3);
  const [g1, g2] = new HillFilmRun(base).marksMs as [number, number, number];
  const ms = base.ms!;
  const lead = (a: number, b: number) => ({ ms, splits: [g1 + a, g2 + b] });
  const onCourse = (THREAT_MS * g2) / ms;
  const stays = (a: number, b: number) => staysFrom([g1, g2, ms], lead(a, b)).join();
  check("the first car up is shown in clips", staysFrom([g1, g2, ms], null).join() === "false,false");
  check("ahead at the first gate: the cameras stay; level or behind there, they cut", stays(1, -2000) === "true,false" && stays(0, -2000) === "false,false" && stays(-60, -2000) === "false,false");
  check(`from the second gate they stay with a car on course for the lead within ${THREAT_MS} ms`, stays(-60, 300) === "false,true" && stays(-60, -onCourse + 10) === "false,true" && stays(-60, -onCourse - 10) === "false,false", `${onCourse.toFixed(0)} ms at the gate`);
  const film = (o: Partial<HillFilmSource>) => {
    const run = new HillFilmRun({ ...base, ...o });
    const clips = clipsOf(run);
    return { run, clips, s: clips.reduce((sum, c) => sum + (c.toMs - c.fromMs) / 1000, 0) };
  };
  const plain = film({});
  const second = film({ lead: lead(-60, 300) });
  const both = film({ lead: lead(60, 300) });
  const whole = film({ whole: true });
  const shows = (f: typeof plain, from: number, to: number) => f.clips.some((c) => c.fromMs <= from && c.toMs >= to);
  check("stayed with from the second gate: no cut before the finish, one before the gate", shows(second, g2, ms) && !shows(second, g1, g2) && second.s > plain.s + 5);
  check("stayed with from the first gate on: no cut after it", shows(both, g1, ms) && !shows(both, 0, g1), `${plain.s.toFixed(0)}, ${second.s.toFixed(0)}, ${both.s.toFixed(0)} s`);
  check("the run before the player's is one shot from its box to its stop", whole.clips.length === 1 && whole.clips[0].fromMs < whole.run.fromMs && shows(whole, whole.run.fromMs, ms), `${whole.s.toFixed(0)} s`);
  // Out after the second gate, ahead of the lead there: the film goes on until it stands, without a hint before
  const out = { ...source("lc-gt3", 1, 2) };
  const outRun = new HillFilmRun({ ...out, lead: lead(60, 300) });
  const outClips = clipsOf(outRun);
  check("a car in the lead that goes out is shown to its stop, stayed with as any other", outClips[outClips.length - 1].toMs >= outRun.toMs - 1 && outClips.some((c) => c.fromMs <= g1 && c.toMs >= outRun.toMs - 1));
  // A hill of many minutes keeps to clips
  const long = new HillFilmRun({ ...base, ms: ms * 8, splits: [g1 * 8, g2 * 8], whole: true, lead: { ms: ms * 8, splits: [g1 * 8 + 100, g2 * 8 + 100] } });
  check("a run of many minutes is never shown whole", clipsOf(long).length > 2, `${clipsOf(long).length} clips of ${((ms * 8) / 60000).toFixed(0)} min`);
}

const e: HillEngine = { gear: 1, rpm: 0, throttle: 0, brake: 0 };
let engineOk = true;
let top = 0;
for (const car of cars) {
  const line = drivelineOf(CAR_META_BY_ID[car].physics);
  let gear = 0;
  for (let v = 0; v <= 95; v += 0.5) {
    engineAt({ s: 0, speedMs: v, accelMs2: 4 }, line, e);
    if (e.gear < gear || e.rpm < line.idleRpm * 0.99 || e.rpm > line.limiterRpm || e.throttle <= 0 || e.brake) engineOk = false;
    gear = e.gear;
  }
  top = Math.max(top, gear);
  engineAt({ s: 0, speedMs: 40, accelMs2: -9 }, line, e);
  if (!(e.brake > 0.4) || e.throttle) engineOk = false;
  if (!line.topsMs.every((x, i) => x > 5 && x < 140 && (!i || x > line.topsMs[i - 1]))) engineOk = false;
}
check("the engine goes up through its own gears and stays in its range", engineOk, `gear ${top}`);

if (failures.length) {
  console.error(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nAll hill climb film checks passed");
