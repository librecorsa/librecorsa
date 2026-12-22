/**
 * V4LapClock (node --expose-gc --import tsx src/lib/sim/v4-lap-clock-test.ts): a car driven round a 3,000 m lap at a
 * steady speed, read once a frame (1/60 s), against the times worked out by hand; and a reading allocates nothing
 */
import { RunStartWatch, runStartBoxM } from "./run-start";
import { V4LapClock, sectorStartsOf } from "./v4-lap-clock";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}
const near = (a: number | null, b: number, tol = 1e-6): boolean => a !== null && Math.abs(a - b) <= tol;

const L = 3000;
const track = { lapLengthM: L, sectorStartsM: [1000, 2000] as const };
const FRAME = 1 / 60;

/** Drives from `s0` at `v` m/s for `seconds`, reading the clock each frame from sim time `t0`; returns the end time */
function drive(c: V4LapClock, t0: number, s0: number, v: number, seconds: number, each?: (t: number, s: number) => void): number {
  let t = t0;
  const n = Math.round(seconds / FRAME);
  for (let i = 0; i <= n; i++) {
    t = t0 + i * FRAME;
    const s = (((s0 + v * (t - t0)) % L) + L) % L;
    c.update(t, s);
    each?.(t, s);
  }
  return t;
}

// 1. An out lap, then laps at 60 m/s: 50 s a lap, 16.667 s a sector, timed to the crossing between frames
{
  const c = new V4LapClock(track);
  // Starts 500 m before the line at sim time 3.0007 s: crosses at 3.0007 + 500 / 60 (the 500th frame; the 499th the
  // out lap's last)
  const t0 = 3.0007;
  let outLapMs = 0;
  let afterLineMs = Infinity;
  drive(c, t0, 2500, 60, 9, () => {
    if (c.outLap) outLapMs = c.currentLapTimeMs;
    else afterLineMs = Math.min(afterLineMs, c.currentLapTimeMs);
  });
  check("1. an out lap until the line, its time from the start; it drops at the line", c.lapCount === 1 && near(outLapMs, (499 / 60) * 1000, 1e-6) && afterLineMs < 20, `${outLapMs} ${afterLineMs}`);
  drive(c, t0 + 9 + FRAME, (2500 + 60 * (9 + FRAME)) % L, 60, 120);
  check("1. two laps done, the first crossing started the first", c.lapCount === 3, String(c.lapCount));
  check("1. each lap 50,000 ms (to the crossing between frames, not the frame)", near(c.lastLapTimeMs, 50_000, 1e-6) && near(c.bestLapTimeMs, 50_000, 1e-6), `${c.lastLapTimeMs}`);
  check("1. sectors 16,666.67 ms each", c.sectorTimesMs.every((x) => near(x, 50_000 / 3, 1e-6)), c.sectorTimesMs.join());
  check("1. best sectors kept", c.bestSectorTimesMs.every((x) => near(x, 50_000 / 3, 1e-6)));
  check("1. valid, the lap under way running", c.lastLapValid && !c.lapInvalid && c.currentLapTimeMs > 0 && c.currentLapTimeMs < 50_000);
}

// 2. Out of the limits: the lap ends timed, not valid, no best; the next lap counts again
{
  const c = new V4LapClock(track);
  let t = drive(c, 0, 2900, 60, 2);
  // On a timed lap now; out of the limits half way round
  t = drive(c, t + FRAME, (2900 + 60 * (2 + FRAME)) % L, 60, 25);
  c.invalidate();
  check("2. invalidated: the lap under way says so", c.lapInvalid);
  t = drive(c, t + FRAME, (2900 + 60 * (27 + 2 * FRAME)) % L, 60, 30);
  check("2. the cut lap timed, not valid, no best lap from it", c.lapCount === 2 && c.lastLapTimeMs !== null && !c.lastLapValid && c.bestLapTimeMs === null, `${c.lapCount} ${c.lastLapTimeMs} ${c.lastLapValid} ${c.bestLapTimeMs}`);
  // (as the TS car: a sector is a best if the lap still counted when it ended; sector 1 ended before the lap was cut)
  check("2. no best sector after the cut (sectors 2 and 3); sector 1, done before it, kept", c.bestSectorTimesMs[0] !== null && c.bestSectorTimesMs[1] === null && c.bestSectorTimesMs[2] === null, c.bestSectorTimesMs.join());
  check("2. the next lap under way valid", !c.lapInvalid);
}

// 3. A jump ahead along the lap that stands (a cut through another layout's road) cuts the lap
{
  const c = new V4LapClock(track);
  let t = drive(c, 0, 2950, 60, 1.5);
  const sNow = (2950 + 60 * 1.5) % L;
  // 300 m ahead in one frame, then on from there for 2 s
  t += FRAME;
  c.update(t, sNow + 300);
  drive(c, t + FRAME, sNow + 300 + 60 * FRAME, 60, 2);
  check("3. a hop ahead that stands cuts the lap", c.lapInvalid);
}

// 4. Backing over the line ends the lap untimed; the next forward crossing starts a lap, never ends one
{
  const c = new V4LapClock(track);
  let t = drive(c, 0, 2900, 60, 3);
  const before = c.lapCount;
  // Backs from 80 m past the line to 40 m before it
  t = drive(c, t + FRAME, 80, -20, 6);
  check("4. backing over the line: an out lap again, no lap counted", c.outLap && c.lapCount === before, `${c.outLap} ${c.lapCount}`);
  drive(c, t + FRAME, 2985, 60, 1);
  check("4. forward over the line again: a lap starts, none ends", c.lapCount === before && !c.outLap);
}

// 5. A gap in the readings (the sim paused or restarted): the lap under way is over, untimed
{
  const c = new V4LapClock(track);
  let t = drive(c, 0, 2900, 60, 3);
  c.update(t + 2.5, 500);
  check("5. a gap past V4_LAP_GAP_S: an out lap again, its time from there", c.outLap && c.currentLapTimeMs === 0);
  t = drive(c, t + 2.5 + FRAME, 500 + 60 * FRAME, 60, 50);
  check("5. a lap starts at the next crossing only", c.lapCount === 1 && !c.outLap);
  c.update(t - 5, 100);
  check("5. the sim's clock going back: an out lap again", c.outLap);
}

// 5b. A page that stalls 1 s while the sim steps on: the lap goes on, timed across it
{
  const c = new V4LapClock(track);
  let t = drive(c, 0, 2900, 60, 10);
  const s1 = (2900 + 60 * (t + 1)) % L;
  t += 1;
  c.update(t, s1);
  drive(c, t + FRAME, s1 + 60 * FRAME, 60, 50);
  check("5b. a 1 s stall: the lap still timed (50,000 ms)", c.lapCount === 2 && near(c.lastLapTimeMs, 50_000, 1e-6), `${c.lapCount} ${c.lastLapTimeMs}`);
}

// 6. Too quick to be a lap: a short course's lap below minLapMs leaves the last lap alone
{
  const c = new V4LapClock({ lapLengthM: 900, sectorStartsM: [300, 600] });
  check("6. minLapMs: 10 s for 900 m (90 m/s), never above 45 s", near(c.minLapMs, 10_000) && near(new V4LapClock(track).minLapMs, 3000 / 90 * 1000) && near(new V4LapClock({ lapLengthM: 9000, sectorStartsM: [1, 2] }).minLapMs, 45_000));
  let t = 0;
  for (let i = 0; i < 450; i++) {
    // 150 m/s: a 6 s lap
    t = i * FRAME;
    c.update(t, (850 + 150 * t) % 900);
  }
  check("6. a 6 s lap of 900 m counted, not timed", c.lapCount === 2 && c.lastLapTimeMs === null, `${c.lapCount} ${c.lastLapTimeMs}`);
}

// 7. restart(): an out lap again, the lap count and bests kept
{
  const c = new V4LapClock(track);
  const t = drive(c, 0, 2900, 60, 55);
  const best = c.bestLapTimeMs;
  c.restart();
  check("7. restart: out lap, bests and count kept", c.outLap && c.currentLapTimeMs === 0 && c.bestLapTimeMs === best && c.lapCount === 2 && t > 0);
}

// 8. Sector starts from the circuit's samples
check("8. sectorStartsOf: the first sample of sectors 2 and 3", sectorStartsOf([{ s: 0, sector: 1 }, { s: 10, sector: 1 }, { s: 20, sector: 2 }, { s: 30, sector: 2 }, { s: 40, sector: 3 }])?.join() === "20,40");
check("8. sectorStartsOf: none without three sectors", sectorStartsOf([{ s: 0, sector: 1 }, { s: 10, sector: 2 }]) === null);

// 9. Nothing allocated a reading (--expose-gc), through `reading` and `step()` as the HUD runtime gives them
const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) console.log("SKIP  9. allocation (run with --expose-gc)");
else {
  const c = new V4LapClock(track);
  const N = 5000;
  let i = 0;
  const batch = (run: boolean): number => {
    gc();
    const h0 = process.memoryUsage().heapUsed;
    for (let k = 0; k < N; k++) {
      i++;
      // (60 m/s, a frame each 1/60 s: laps, sectors and their bests as driven)
      const t = i / 60 + 0.0003;
      const s = (2900.25 + i) % L;
      if (!run) continue;
      c.reading[0] = t;
      c.reading[1] = s;
      c.step();
    }
    return process.memoryUsage().heapUsed - h0;
  };
  for (let w = 0; w < 20; w++) batch(true);
  let best = Infinity;
  let none = Infinity;
  for (let r = 0; r < 9; r++) {
    best = Math.min(best, batch(true));
    none = Math.min(none, batch(false));
  }
  const per = (best - none) / N;
  console.log(`      9. ${per.toFixed(2)} B a reading over ${c.lapCount} laps`);
  check("9. a reading allocates < 2 B on the heap", per < 2 && c.lapCount > 20, per.toFixed(2));
}

// 10. A hill climb (point to point): 2,000 m loop, the finish 1,500 m from the start line. A standing start 5 m behind
// the line, then 30 m/s: the run is 50 s to the finish, timed from the line, sectors 16.667 s; the clock runs from the
// spawn before the run and from the finish after it
{
  const PL = 2000;
  const p2p = { lapLengthM: PL, sectorStartsM: [500, 1000] as const, pointToPoint: { finishS: 1500, startBoxM: runStartBoxM({ totalLengthM: PL, spawnGrid: [{ s: 1995 }] }) } };
  /** Reads the clock each frame from `t0` for `seconds`, the car from `s0` at `v` m/s (speed read as `v`) */
  const run = (c: V4LapClock, t0: number, s0: number, v: number, seconds: number, each?: () => void): number => {
    let t = t0;
    const n = Math.round(seconds / FRAME);
    for (let i = 0; i <= n; i++) {
      t = t0 + i * FRAME;
      c.update(t, (((s0 + v * (t - t0)) % PL) + PL) % PL, v);
      each?.();
    }
    return t;
  };
  const c = new V4LapClock(p2p);
  let t = run(c, 2, 1995, 0, 1);
  check("10. hill climb: no out lap, no run yet, the clock running from the spawn (not 0:00.000)", !c.outLap && c.lapCount === 1 && near(c.currentLapTimeMs, 1000, 1e-6), `${c.currentLapTimeMs}`);
  let inRunMax = 0;
  t = run(c, t + FRAME, 1995, 30, 52, () => {
    if (c.lapCount === 1) inRunMax = Math.max(inRunMax, c.currentLapTimeMs);
  });
  check("10. one run, 50,000 ms from the line to the finish (crossings between frames)", c.lapCount === 2 && near(c.lastLapTimeMs, 50_000, 1e-6) && near(c.bestLapTimeMs, 50_000, 1e-6), `${c.lapCount} ${c.lastLapTimeMs}`);
  check("10. the run's clock counted up to the finish", inRunMax > 49_900 && inRunMax <= 50_000 + 1e-6, String(inRunMax));
  check("10. sectors 16,666.67 ms, the last ending at the finish", c.sectorTimesMs.every((x) => near(x, 50_000 / 3, 1e-6)), c.sectorTimesMs.join());
  check("10. valid from a standing start", c.lastLapValid && !c.lapInvalid);
  check("10. after the finish the clock runs from it", c.currentLapTimeMs > 1000 && c.currentLapTimeMs < 3000, String(c.currentLapTimeMs));
  // A rolling start: put back behind the line, never at rest. Timed, not valid, no best
  c.restart();
  t = run(c, t + 1, 1990, 33, 50);
  check("10. a rolling start: timed, not valid, the best kept", c.lapCount === 3 && near(c.lastLapTimeMs, (1500 / 33) * 1000, 1e-6) && !c.lastLapValid && near(c.bestLapTimeMs, 50_000, 1e-6), `${c.lastLapTimeMs} ${c.lastLapValid}`);
  // Backed up 3 m behind the start spot from rest, then launched: a longer run-up, timed, not valid
  c.restart();
  t = run(c, t + 1, 1995, 0, 1);
  t = run(c, t + FRAME, 1995, -1.5, 2);
  t = run(c, t + FRAME, 1992, 0, 1);
  t = run(c, t + FRAME, 1992, 30, 52);
  check("10. backed up 3 m behind the start spot first: timed, not valid, the best kept", c.lapCount === 4 && near(c.lastLapTimeMs, 50_000, 1e-6) && !c.lastLapValid && near(c.bestLapTimeMs, 50_000, 1e-6), `${c.lapCount} ${c.lastLapTimeMs} ${c.lastLapValid}`);
  // Backed up, then driven back to the start spot and stopped there: valid again
  c.restart();
  t = run(c, t + 1, 1995, -1.5, 2);
  t = run(c, t + FRAME, 1992, 1.5, 2);
  t = run(c, t + FRAME, 1995, 0, 1);
  t = run(c, t + FRAME, 1995, 30, 52);
  check("10. stopped at the start spot again after backing up: valid", c.lapCount === 5 && c.lastLapValid, `${c.lapCount} ${c.lastLapValid}`);
  // No sectors on the course: the run is timed all the same
  const ns = new V4LapClock({ ...p2p, sectorStartsM: null });
  t = run(ns, 0, 1995, 0, 1);
  run(ns, t + FRAME, 1995, 30, 52);
  check("10. a hill climb without sectors: the run timed, no sectors", ns.lapCount === 2 && near(ns.lastLapTimeMs, 50_000, 1e-6) && ns.sectorTimesMs.every((x) => x === 0), `${ns.lastLapTimeMs} ${ns.sectorTimesMs.join()}`);
}

// 11. What the player is told at a hill climb's start (RunStartWatch): once as the car backs up behind its start spot,
// not as it sets off, and a run begun on the move is marked until the next one
{
  const box = runStartBoxM({ totalLengthM: 2000, spawnGrid: [{ s: 1994 }] });
  check("11. the start box: the first slot's 6 m and 0.25 m of slack; 12.25 m without a grid", near(box, 6.25) && near(runStartBoxM({ totalLengthM: 2000, spawnGrid: [] }), 12.25), String(box));
  const w = new RunStartWatch(2000, box);
  const told = (ss: number[], invalid = false) => ss.map((s) => w.update(s, invalid)).filter(Boolean).length;
  check("11. set off forward: not told, not marked", told([1994, 1994, 1997, 1999.5, 1.5, 20, 900]) === 0 && !w.rolling);
  w.reset();
  check("11. rocking 0.2 m back: not told", told([1994, 1993.8, 1994]) === 0);
  check("11. backing up: told once", told([1994, 1993.5, 1992, 1990, 1988]) === 1);
  check("11. over the line from there, the run invalid: marked", told([1990, 1996, 1999]) === 0 && told([3, 30], true) === 0 && w.rolling);
  w.reset();
  check("11. put back on the start spot: no mark", told([1994, 1999, 2]) === 0 && !w.rolling);
}

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 lap clock checks passed.`);
process.exit(failures ? 1 : 0);
