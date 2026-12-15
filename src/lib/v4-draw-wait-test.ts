/**
 * The wait for V4's pose at the draw (v4-draw-wait.ts), headlessly:
 *
 *  1. `?v4wait=` turns it off with 0, off or false; anything else, or nothing, leaves it on.
 *  2. No wait until a window of frames is known; then the room the busiest of them left under 75 % of the display's
 *     interval, capped at 2.5 ms; none when there is no room.
 *  3. A frame's own wait is not counted as its work; a late frame (over 1.5 intervals apart) holds the wait off for a
 *     window.
 *  4. Nothing allocated per frame.
 *
 * Run: npx tsx src/lib/v4-draw-wait-test.ts   (--expose-gc for 4: node --expose-gc --import tsx …)
 */
import { V4_DRAW_WAIT_CAP_MS, V4DrawWait, v4DrawWaitWanted } from "./v4-draw-wait";

let failed = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${ok || !detail ? "" : `: ${detail}`}`);
};

const HZ60 = 1000 / 60;
/** Frames of `workMs` work each, at the display's interval, from `t0` (ms); `waitMs` of it waited */
function run(w: V4DrawWait, frames: number, workMs: number, t0 = 0, intervalMs = HZ60, waitMs = 0): number {
  let t = t0;
  for (let i = 0; i < frames; i++) {
    w.frameStart(t, t, intervalMs);
    w.noteWait(waitMs);
    w.frameEnd(t + workMs + waitMs);
    t += intervalMs;
  }
  return t;
}

// 1
check("1. no query: on", v4DrawWaitWanted("") && v4DrawWaitWanted(null) && v4DrawWaitWanted("?sim=wasm-mt"));
check("1. ?v4wait=0, off, false (any case): off", !v4DrawWaitWanted("?v4wait=0") && !v4DrawWaitWanted("?v4wait=off") && !v4DrawWaitWanted(new URLSearchParams("v4wait=FALSE")));
check("1. ?v4wait=1: on", v4DrawWaitWanted("?v4wait=1"));

// 2
{
  const w = new V4DrawWait();
  const t = run(w, 31, 4);
  check("2. no wait before a window of frames", w.budgetMs(HZ60) === 0);
  run(w, 1, 4, t);
  check("2. light frames (4 ms at 60 Hz): the cap", w.budgetMs(HZ60) === V4_DRAW_WAIT_CAP_MS, `${w.budgetMs(HZ60)}`);
  check("2. a smaller cap given: that cap", w.budgetMs(HZ60, 1) === 1);
}
{
  const w = new V4DrawWait();
  run(w, 32, 11);
  const room = 0.75 * HZ60 - 11;
  check("2. 11 ms frames at 60 Hz: the room left under 12.5 ms (1.5 ms)", Math.abs(w.budgetMs(HZ60) - room) < 1e-9, `${w.budgetMs(HZ60)}`);
  check("2. the same frames at 120 Hz: none", w.budgetMs(1000 / 120) === 0);
}
{
  const w = new V4DrawWait();
  let t = run(w, 31, 3);
  t = run(w, 1, 13, t);
  check("2. one heavy frame (13 ms) among light ones: none", w.budgetMs(HZ60) === 0);
  run(w, 31, 3, t);
  check("2. … until it leaves the window", w.budgetMs(HZ60) === 0);
  run(w, 1, 3, t + 31 * HZ60);
  check("2. … then the cap again", w.budgetMs(HZ60) === V4_DRAW_WAIT_CAP_MS);
  check("2. no interval known: none", w.budgetMs(0) === 0 && w.budgetMs(NaN) === 0);
}

// 3
{
  const w = new V4DrawWait();
  run(w, 32, 8, 0, HZ60, 2.5);
  check("3. a frame's own wait is not its work (8 ms work + 2.5 ms waited: the cap still)", w.budgetMs(HZ60) === V4_DRAW_WAIT_CAP_MS, `${w.budgetMs(HZ60)}`);
}
{
  const w = new V4DrawWait();
  let t = run(w, 40, 3);
  // (a frame dropped: the next comes two intervals on)
  t = run(w, 1, 3, t + HZ60);
  check("3. a late frame: no wait", w.budgetMs(HZ60) === 0);
  t = run(w, 30, 3, t);
  check("3. … for a window of frames after it", w.budgetMs(HZ60) === 0);
  run(w, 2, 3, t);
  check("3. … then the cap again", w.budgetMs(HZ60) === V4_DRAW_WAIT_CAP_MS);
}

// 4
const gc = (globalThis as { gc?: () => void }).gc;
if (gc) {
  const w = new V4DrawWait();
  const sink = new Float64Array(1);
  // (the clock in a typed array: a number closed over and changed is a new heap number each frame)
  const clock = new Float64Array(1);
  const N = 20000;
  const batch = (doFrame: boolean): number => {
    gc();
    const h0 = process.memoryUsage().heapUsed;
    for (let k = 0; k < N; k++)
      if (doFrame) {
        const t = clock[0];
        w.frameStart(t, t, HZ60);
        sink[0] += w.budgetMs(HZ60);
        w.noteWait(1);
        w.frameEnd(t + 5);
        clock[0] = t + HZ60;
      }
    return process.memoryUsage().heapUsed - h0;
  };
  // (warmed well past the optimising compiler's start, so the calls are inlined as on the page: about 400,000 frames)
  for (let k = 0; k < 20; k++) batch(true);
  let best = Infinity;
  let none = Infinity;
  for (let k = 0; k < 7; k++) {
    best = Math.min(best, batch(true));
    none = Math.min(none, batch(false));
  }
  const per = (best - none) / N;
  check("4. frameStart, budgetMs, noteWait, frameEnd: < 1 B a frame", per < 1, `${per.toFixed(2)} B`);
} else console.log("  (4 skipped: run with --expose-gc)");

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
