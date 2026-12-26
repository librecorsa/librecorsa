/**
 * V4LapClock (node --expose-gc --import tsx src/lib/sim/v4-lap-clock-test.ts): a car driven round a 3,000 m lap at a
 * steady speed, read once a frame (1/60 s), against the times worked out by hand; and a reading allocates nothing
 */
import { readFileSync } from "node:fs";
import { MAX_LAP_AVERAGE_KMH } from "./lap-plausibility";
import { LapRecorder } from "./lap-recorder";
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
/** A lap of `lengthM` at the server's fastest average (ms): a lap it would take is never dropped by the clock */
const msAtLimit = (lengthM: number): number => (lengthM / (MAX_LAP_AVERAGE_KMH / 3.6)) * 1000;
{
  const c = new V4LapClock({ lapLengthM: 900, sectorStartsM: [300, 600] });
  check("6. minLapMs: the server's fastest average (MAX_LAP_AVERAGE_KMH), never above 45 s", near(c.minLapMs, msAtLimit(900)) && near(new V4LapClock(track).minLapMs, msAtLimit(3000)) && near(new V4LapClock({ lapLengthM: 9000, sectorStartsM: [1, 2] }).minLapMs, 45_000));
  let t = 0;
  for (let i = 0; i < 450; i++) {
    // 150 m/s: a 6 s lap
    t = i * FRAME;
    c.update(t, (850 + 150 * t) % 900);
  }
  check("6. a 6 s lap of 900 m counted, not timed", c.lapCount === 2 && c.lastLapTimeMs === null, `${c.lapCount} ${c.lastLapTimeMs}`);
}
{
  /** Crosses the line 1 s in and again `lapS` later, on a course of `lengthM` */
  const twice = (course: ConstructorParameters<typeof V4LapClock>[0], lapS: number, lengthM = course.lapLengthM) => {
    const c = new V4LapClock(course);
    const v = lengthM / lapS;
    for (let i = 0; i * FRAME <= lapS + 2; i++) c.update(i * FRAME, (lengthM - v + v * i * FRAME) % lengthM, v);
    return c;
  };
  // The Daytona oval (4,001 m), where the LC25 laps in 44.02 s, 327 km/h on average
  const oval = { lapLengthM: 4001, sectorStartsM: [1334, 2667] as const };
  const limitS = msAtLimit(4001) / 1000;
  const lc25 = twice(oval, 44.02);
  check("6. the LC25's 44.02 s of the Daytona oval counts", near(lc25.lastLapTimeMs, 44_020, 1e-3) && near(lc25.bestLapTimeMs, 44_020, 1e-3), `${lc25.lastLapTimeMs}`);
  const under = twice(oval, limitS - 0.02);
  const over = twice(oval, limitS + 0.02);
  check("6. 0.02 s quicker than the server takes: counted, not timed; 0.02 s slower: timed", under.lapCount === 2 && under.lastLapTimeMs === null && near(over.lastLapTimeMs, (limitS + 0.02) * 1000, 1e-3), `${under.lastLapTimeMs} ${over.lastLapTimeMs}`);
  // A second crossing no car could make: the shortest circuit (the SpeedVegas kart track, 467 m) and a hill climb
  const kart = twice({ lapLengthM: 467, sectorStartsM: [156, 311] }, 3);
  check("6. a 3 s lap of 467 m: not timed", kart.lapCount === 2 && kart.lastLapTimeMs === null && kart.bestLapTimeMs === null, `${kart.lapCount} ${kart.lastLapTimeMs}`);
  const hill = new V4LapClock({ lapLengthM: 2000, sectorStartsM: [500, 1000], pointToPoint: { finishS: 1500, startBoxM: 6.25 } });
  for (let i = 0; i < 60; i++) hill.update(i * FRAME, 1995, 0);
  // (150 m/s from the start spot: at the finish 10 s later)
  for (let i = 0; i <= 11 * 60; i++) hill.update(1 + i * FRAME, (1995 + 150 * i * FRAME) % 2000, 150);
  check("6. a 10 s run of 1,500 m up a hill: not timed", hill.lapCount === 2 && hill.lastLapTimeMs === null && hill.bestLapTimeMs === null, `${hill.lapCount} ${hill.lastLapTimeMs}`);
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

// 11. A flashback: the lap goes on from the time it showed at the moment chosen, its sectors too, and it never counts,
// however little of it was left to drive
{
  // Practice: the car alone goes back, the sim's clock runs on. 60 m/s: 50 s a lap. Out lap 5 s, lap 1 counts, 40 s into
  // lap 2 (s = 2,400) back by 15 s (to 25 s in, s = 1,500)
  const c = new V4LapClock(track);
  let t = drive(c, 0, 2700, 60, 5 + 50 + 40);
  const best = c.bestLapTimeMs;
  check("11. 40 s into lap 2, two sectors done", c.lapCount === 2 && near(c.currentLapTimeMs, 40_000, 1e-3) && near(c.sectorTimesMs[1], 50_000 / 3, 1e-6) && near(best, 50_000, 1e-6), `${c.lapCount} ${c.currentLapTimeMs}`);
  c.rewind(15, false);
  check("11. at once: the lap can't count", c.lapInvalid);
  // (the sim ran 0.1 s while the car was put back)
  t += 0.1;
  c.update(t, 1500);
  check("11. the clock goes on from the time at that moment", c.lapCount === 2 && !c.outLap && near(c.currentLapTimeMs, 25_000, 1e-3), `${c.lapCount} ${c.outLap} ${c.currentLapTimeMs}`);
  // On to the line: 25 s more
  drive(c, t, 1500, 60, 25.05);
  check("11. sector 2 is its time up to the moment and on (16,666.67 ms), not from the flashback", near(c.sectorTimesMs[1], 50_000 / 3, 1e-3), c.sectorTimesMs.join());
  check("11. the lap ends at its whole time, not as a fast one", c.lapCount === 3 && near(c.lastLapTimeMs, 50_000, 1e-3), `${c.lapCount} ${c.lastLapTimeMs}`);
  check("11. it does not count, and no best is from it", !c.lastLapValid && c.bestLapTimeMs === best && c.bestSectorTimesMs.every((x) => near(x, 50_000 / 3, 1e-6)), `${c.lastLapValid} ${c.bestLapTimeMs} ${c.bestSectorTimesMs.join()}`);
  check("11. the next lap counts again", !c.lapInvalid && !c.outLap);
}
{
  // Back over the line, into the lap before: that lap again, not a new one; and a second flashback after the first
  const c = new V4LapClock(track);
  let t = drive(c, 0, 2700, 60, 5 + 50 + 3);
  check("11b. 3 s into lap 2", c.lapCount === 2 && near(c.currentLapTimeMs, 3000, 1e-3), `${c.lapCount} ${c.currentLapTimeMs}`);
  c.rewind(5, false);
  t += FRAME;
  c.update(t, 2880);
  check("11b. back in lap 1, 48 s in", c.lapCount === 1 && !c.outLap && c.lapInvalid && near(c.currentLapTimeMs, 48_000, 1e-3), `${c.lapCount} ${c.currentLapTimeMs}`);
  t = drive(c, t, 2880, 60, 1);
  c.rewind(11, false);
  t += FRAME;
  c.update(t, 2280);
  check("11b. again, 10 s further back than the first: 38 s in", c.lapCount === 1 && c.lapInvalid && near(c.currentLapTimeMs, 38_000, 1e-3), `${c.lapCount} ${c.currentLapTimeMs}`);
  drive(c, t, 2280, 60, 13);
  check("11b. lap 1 ends at 50 s, uncounted; lap 2 begins", c.lapCount === 2 && near(c.lastLapTimeMs, 50_000, 1e-3) && !c.lastLapValid && !c.lapInvalid, `${c.lapCount} ${c.lastLapTimeMs} ${c.lastLapValid}`);
}
{
  // A race: V4's whole world goes back with its clock; a reading from before that is left out
  const c = new V4LapClock(track);
  const t = drive(c, 0, 2700, 60, 5 + 50 + 20);
  c.rewind(12, true);
  c.update(t + FRAME, 1201);
  check("11c. a reading of the race that no longer happened is left out", near(c.currentLapTimeMs, 20_000, 1e-3), `${c.currentLapTimeMs}`);
  c.update(t - 12, 480);
  check("11c. the lap at the world's own time", c.lapCount === 2 && c.lapInvalid && !c.outLap && near(c.currentLapTimeMs, 8000, 1e-3), `${c.lapCount} ${c.currentLapTimeMs}`);
  drive(c, t - 12, 480, 60, 43);
  check("11c. it ends at 50 s, uncounted", c.lapCount === 3 && near(c.lastLapTimeMs, 50_000, 1e-3) && !c.lastLapValid, `${c.lapCount} ${c.lastLapTimeMs}`);
  // A world that never goes back leaves no lap to time
  c.rewind(5, true);
  drive(c, t + 40, 2000, 60, 3);
  check("11c. never went back: an out lap", c.outLap, `${c.lapCount} ${c.currentLapTimeMs}`);
}
{
  // In the out lap; and further back than the clock knows
  const c = new V4LapClock(track);
  const t = drive(c, 0, 1500, 60, 20);
  c.rewind(5, false);
  c.update(t + FRAME, 2400);
  check("11d. an out lap stays one, its time that of the moment", c.outLap && !c.lapInvalid && near(c.currentLapTimeMs, 15_000, 1e-3), `${c.outLap} ${c.currentLapTimeMs}`);
  c.rewind(500, false);
  c.update(t + 2 * FRAME, 2400);
  c.update(t + 3 * FRAME, 2401);
  check("11d. further back than it knows: an out lap from there", c.outLap && c.currentLapTimeMs < 100, `${c.outLap} ${c.currentLapTimeMs}`);
}
{
  // The moment and the place a few ms apart at the line: the place decides, so the count stays right
  const c = new V4LapClock(track);
  const t = drive(c, 0, 2700, 60, 5 + 50 + 10);
  c.rewind(10.01, false);
  c.update(t + FRAME, 1);
  check("11e. just past the line by its place: lap 2", c.lapCount === 2 && c.currentLapTimeMs < 50, `${c.lapCount} ${c.currentLapTimeMs}`);
  c.update(t + 2 * FRAME, 2);
  c.rewind(0, false);
  c.update(t + 3 * FRAME, 2999);
  check("11e. just before it by its place: lap 1, 50 s in", c.lapCount === 1 && near(c.currentLapTimeMs, 50_000, 60), `${c.lapCount} ${c.currentLapTimeMs}`);
}
{
  // A hill climb: the run under way goes on from its time and never counts
  const startBoxM = runStartBoxM({ totalLengthM: 2000, spawnGrid: [{ s: 1995 }] });
  const c = new V4LapClock({ lapLengthM: 2000, sectorStartsM: [500, 1000], pointToPoint: { finishS: 1500, startBoxM } });
  for (let k = 0; k < 60; k++) c.update(k * FRAME, 1995, 0);
  let t = 60 * FRAME;
  const go = (s0: number, seconds: number) => {
    const a = t;
    for (let i = 0; i <= seconds * 60; i++) {
      t = a + i * FRAME;
      c.update(t, (s0 + 30 * (t - a)) % 2000, 30);
    }
  };
  go(1995, 20);
  check("11f. a run under way, valid", !c.lapInvalid && c.currentLapTimeMs > 19_000, `${c.currentLapTimeMs}`);
  const was = c.currentLapTimeMs;
  c.rewind(10, false);
  t += FRAME;
  c.update(t, 295, 30);
  check("11f. the run from its time then, not counting", c.lapInvalid && near(c.currentLapTimeMs, was - 10_000, 1e-3), `${was} ${c.currentLapTimeMs}`);
  go(295, 42);
  check("11f. it ends at its whole time, no best", near(c.lastLapTimeMs, 50_000, 30) && !c.lastLapValid && c.bestLapTimeMs === null, `${c.lastLapTimeMs} ${c.lastLapValid} ${c.bestLapTimeMs}`);
  // Back to before the run, and over the line without coming to rest first: that run does not count either
  for (let k = 0; k < 60; k++) c.update((t += FRAME), 1995, 0);
  go(1995, 3);
  check("11f. a new run from rest counts", !c.lapInvalid && c.currentLapTimeMs > 2000, `${c.currentLapTimeMs}`);
  c.rewind(2.9, false);
  t += FRAME;
  c.update(t, 1998, 30);
  go(1998, 1);
  check("11f. a flashback to just before the line, then over it on the move: no", c.lapInvalid, `${c.currentLapTimeMs}`);
}

// 12. The lap recorder on V4's clock, as the page runs them (drive-session.ts), through a flashback at every part of a lap
// by every reach from 0 to past the line: no lap that had one is ever valid, a best or a fast one, and the laps after count
{
  let badValid = 0;
  let fast = 0;
  let badBest = 0;
  let noNext = 0;
  let cases = 0;
  let first = "";
  for (const world of [false, true]) {
    for (let at = 0.02; at < 50; at += 1.37) {
      for (const back of [0, 0.01, 0.4, 3, 12, 26, 49, 63]) {
        cases++;
        const c = new V4LapClock(track);
        const rec = new LapRecorder({ trackLengthM: L, turns: [], trackId: "t", vehicle: "amg-gt3", driverName: "Test", driverCode: "TST" });
        const tel = { speedKmh: 216, throttle: 1, brake: 0, steering: 0, gear: 5, offTrack: false, runId: 0 };
        const done: { lap: number; ms: number; valid: boolean; after: boolean }[] = [];
        let after = false;
        // (where the car really is: distance driven since the start, 60 m/s; the out lap 5 s, then lap 1, then into lap 2)
        const frames = (t0: number, d0: number, seconds: number) => {
          let t = t0;
          let d = d0;
          for (let k = 0; k < Math.round(seconds / FRAME); k++) {
            t = t0 + k * FRAME;
            d = d0 + 60 * k * FRAME;
            const lapS = d % L;
            c.update(t, lapS);
            const r = rec.update({
              telemetry: { ...tel, lapCount: c.lapCount, currentLapTimeMs: c.currentLapTimeMs, lastLapTimeMs: c.lastLapTimeMs, sectorTimesMs: c.sectorTimesMs, lapInvalid: c.lapInvalid, lastLapValid: c.lastLapValid, trackDistanceM: lapS } as never,
              position: { x: lapS, y: 0, z: 0 },
              quaternion: { x: 0, y: 0, z: 0, w: 1 },
            });
            if (r) done.push({ lap: r.summary.lapNumber, ms: r.recording.lapTimeMs, valid: r.summary.valid, after });
          }
          return { t, d };
        };
        const p = frames(0, 2700, 5 + 50 + at);
        rec.invalidateCurrentLap();
        c.rewind(back, world);
        after = true;
        const n0 = done.length;
        const lineAfter = Math.floor((p.d - 60 * back) / L) + 1;
        // To the end of the lap gone back into, and one whole lap more
        const d1 = p.d - 60 * back;
        frames(world ? p.t - back - 1e-4 : p.t + 0.12, d1, (lineAfter * L - d1) / 60 + 50.2);
        const later = done.slice(n0);
        const touched = later.filter((x) => x.valid);
        // (the one whole lap after it may count, and only that one, at its own 50 s)
        if (touched.length > 1 || touched.some((x) => x !== later[later.length - 1])) {
          badValid++;
          first ||= `world ${world} at ${at.toFixed(2)} back ${back}: ${JSON.stringify(later)}`;
        }
        if (later.some((x) => x.ms < 49_990)) {
          fast++;
          first ||= `fast: world ${world} at ${at.toFixed(2)} back ${back}: ${JSON.stringify(later)}`;
        }
        if (c.bestLapTimeMs !== null && c.bestLapTimeMs < 49_990) badBest++;
        if (touched.length !== 1) {
          noNext++;
          first ||= `next: world ${world} at ${at.toFixed(2)} back ${back}: ${JSON.stringify(later)} ${c.lapCount} ${c.lapInvalid}`;
        }
      }
    }
  }
  check(`12. ${cases} flashbacks: no lap that had one is valid`, badValid === 0, `${badValid} ${first}`);
  check("12. none ends as a fast lap", fast === 0, `${fast} ${first}`);
  check("12. none is the best lap", badBest === 0, `${badBest}`);
  check("12. the whole lap after it counts again", noNext === 0, `${noNext} ${first}`);
}

// 13. A race's start: practice's last lap, best and sectors go (they stood in the race's first lap), and its own come
{
  const c = new V4LapClock(track);
  let t = drive(c, 0, 2900, 60, 110);
  const practice = c.lastLapTimeMs !== null && c.bestLapTimeMs !== null && c.bestSectorTimesMs[0] !== null;
  c.restart();
  const kept = c.bestLapTimeMs !== null;
  c.startAfresh();
  check("13. practice's laps were there, and a restart keeps them", practice && kept);
  check("13. the race starts with none", c.lastLapTimeMs === null && c.bestLapTimeMs === null && c.outLap && c.lastLapValid && c.sectorTimesMs.every((x) => x === 0) && c.bestSectorTimesMs.every((x) => x === null));
  t = drive(c, t + 1, 2900, 50, 3);
  check("13. nothing of practice in its first lap", c.lastLapTimeMs === null && c.bestLapTimeMs === null && !c.outLap);
  drive(c, t + FRAME, (2900 + 50 * (3 + FRAME)) % L, 50, 60);
  check("13. its first lap timed is LAST and BEST", near(c.lastLapTimeMs, 60_000, 1e-6) && c.bestLapTimeMs === c.lastLapTimeMs, `${c.lastLapTimeMs} ${c.bestLapTimeMs}`);
}

{
  const session = readFileSync(new URL("../drive-session.ts", import.meta.url), "utf8");
  check("13. the session clears it where a race's delta reference goes", /if \(raceNow\(\)\.kind !== "practice"\) \{\s*lapDelta\.reset\(\);[^}]*v4Lap\?\.startAfresh\(physics\.telemetry\.outLap === false\);/.test(session));
  check("13. ... and for another car", /lapDelta\.reset\(\);[^;]*v4Lap\?\.startAfresh\(\);/.test(session));
}

// 14. ... from a grid ahead of the line: its first crossing ends lap 1, timed, not a best; the next lap counts
{
  const c = new V4LapClock(track);
  const count = c.lapCount;
  c.startAfresh(true);
  const t = drive(c, 5, 150, 60, 50);
  check("14. lap 1 ends at the first crossing, timed from the grid", c.lapCount === count + 1 && near(c.lastLapTimeMs, (2850 / 60) * 1000, 1e-6), `${c.lapCount} ${c.lastLapTimeMs}`);
  check("14. it is shorter than a lap: no best, nor its first sector", !c.lastLapValid && c.bestLapTimeMs === null && c.bestSectorTimesMs[0] === null && c.bestSectorTimesMs[1] !== null);
  drive(c, t + FRAME, (150 + 60 * (50 + FRAME)) % L, 60, 50);
  check("14. the next is a lap like any other", c.lastLapValid && near(c.lastLapTimeMs, 50_000, 1e-6) && c.bestLapTimeMs === c.lastLapTimeMs, `${c.lastLapTimeMs}`);
  c.restart();
  check("14. put back on the road: an out lap again", c.outLap);
}

// 15. What the player is told at a hill climb's start (RunStartWatch): once as the car backs up behind its start spot,
// not as it sets off, and a run begun on the move is marked until the next one
{
  const box = runStartBoxM({ totalLengthM: 2000, spawnGrid: [{ s: 1994 }] });
  check("15. the start box: the first slot's 6 m and 0.25 m of slack; 12.25 m without a grid", near(box, 6.25) && near(runStartBoxM({ totalLengthM: 2000, spawnGrid: [] }), 12.25), String(box));
  const w = new RunStartWatch(2000, box);
  const told = (ss: number[], invalid = false) => ss.map((s) => w.update(s, invalid)).filter(Boolean).length;
  check("15. set off forward: not told, not marked", told([1994, 1994, 1997, 1999.5, 1.5, 20, 900]) === 0 && !w.rolling);
  w.reset();
  check("15. rocking 0.2 m back: not told", told([1994, 1993.8, 1994]) === 0);
  check("15. backing up: told once", told([1994, 1993.5, 1992, 1990, 1988]) === 1);
  check("15. over the line from there, the run invalid: marked", told([1990, 1996, 1999]) === 0 && told([3, 30], true) === 0 && w.rolling);
  w.reset();
  check("15. put back on the start spot: no mark", told([1994, 1999, 2]) === 0 && !w.rolling);
}

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 lap clock checks passed.`);
process.exit(failures ? 1 : 0);
