/**
 * WorkerCarry (v4-worker-carry.ts), headlessly: the worker's carry under a step, measured from the sim time it publishes,
 * against a modelled worker that steps each command's frame time as wasm-sim-worker.ts does (whole 2 ms steps, the rest
 * carried), over uneven frames (8.3 and 16.7 ms, jittered) and three breaks:
 *
 *  1. The worker runs one command twice (its carry moves by that frame time modulo a step for good). The page's own
 *     count then puts the pose a step off every few frames (the drawn cars' back-and-forth); the measured carry does not.
 *  2. A command the worker never runs (it took only the newer of two): the same, the other way.
 *  3. A restore: V4's sim time goes back a second. Measured again within a frame.
 *  4. A pose whose HUD is a later command's: its carry from the page's count, moved by the last measured difference.
 *
 * Run: npx tsx src/lib/v4-worker-carry-test.ts
 */
import { FIXED_DT_S } from "./sim/transport/abi";
import { WorkerCarry } from "./v4-worker-carry";

let failed = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${ok || !detail ? "" : `: ${detail}`}`);
};

/** A carry counter as the worker's (and the page's count of it): whole steps out, the rest carried */
class Counter {
  carry = 0;
  steps = 0;
  add(dt: number): void {
    this.carry += dt;
    const n = Math.floor(this.carry / FIXED_DT_S + 1e-9);
    if (n > 0) {
      this.carry = Math.max(0, this.carry - n * FIXED_DT_S);
      this.steps += n;
    }
  }
}

// Frame times: 8.3 / 16.7 ms as a headless page and a busy one give them, with up to ±0.4 ms of jitter
let seed = 12345;
const rand = (): number => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
const N = 2400;
const dts: number[] = [];
for (let i = 0; i < N; i++) dts.push((rand() < 0.35 ? 1000 / 60 : 1000 / 120) / 1000 + (rand() - 0.5) * 0.0008);

const DOUBLE_AT = 400;
const MISS_AT = 1200;
const RESTORE_AT = 1800;
/** Frames a break may take to settle (the floor is found again as the carry cycles through the step) */
const SETTLE = 40;

const page = new Counter();
const worker = new Counter();
const w = new WorkerCarry();
let sentUpTo = 0;
let simBack = 0;
/** Per command: the worker's true carry, the measured one, the page's count */
const truth: number[] = [];
const measured: number[] = [];
const counted: number[] = [];
for (let k = 0; k < N; k++) {
  const dt = dts[k];
  sentUpTo += dt;
  page.add(dt);
  if (k !== MISS_AT) worker.add(dt);
  if (k === DOUBLE_AT) worker.add(dt);
  if (k === RESTORE_AT) simBack += 1;
  const simTime = worker.steps * FIXED_DT_S - simBack;
  w.measure(sentUpTo, simTime, page.carry);
  truth.push(worker.carry);
  measured.push(w.carryS);
  counted.push(page.carry);
}

const settled = (k: number): boolean => k > SETTLE && ![DOUBLE_AT, MISS_AT, RESTORE_AT].some((b) => k >= b && k < b + SETTLE);
/** Largest change of (estimate − truth) from one command to the next (s): what a drawn car jumps by over its speed */
function worstStep(est: readonly number[], from: number, to: number): number {
  let worst = 0;
  for (let k = Math.max(1, from); k < to; k++) {
    if (!settled(k) || !settled(k - 1)) continue;
    worst = Math.max(worst, Math.abs(est[k] - truth[k] - (est[k - 1] - truth[k - 1])));
  }
  return worst;
}

// 0. Before any break the page's count is the worker's
check("0. no break: the page's count is the worker's", worstStep(counted, 0, DOUBLE_AT) < 1e-9, `${worstStep(counted, 0, DOUBLE_AT)}`);

// 1, 2. After a break the page's count slips a whole step every few frames; the measured carry never does
const countedSlip = worstStep(counted, DOUBLE_AT, RESTORE_AT);
check("1. a command run twice: the page's own count slips a step (the old back-and-forth)", countedSlip > 0.9 * FIXED_DT_S, `${(countedSlip * 1000).toFixed(3)} ms`);
const measuredStep = worstStep(measured, DOUBLE_AT, N);
// (the floor may still settle a little lower as a smaller carry comes round: a fraction of a step, not a step)
check("1-3. measured: no slip after any break (under 0.25 ms between frames, against the count's 2 ms)", measuredStep < 2.5e-4, `${(measuredStep * 1000).toFixed(4)} ms`);

// The measured carry is the worker's less a constant under a step once settled (the floor sits on the smallest carry seen)
let off = 0;
for (let k = 0; k < N; k++) if (settled(k)) off = Math.max(off, Math.abs(measured[k] - truth[k]));
check("1-3. measured: within 0.5 ms of the worker's own carry once settled", off < 5e-4, `${(off * 1000).toFixed(3)} ms`);
let inRange = true;
for (const c of measured) inRange &&= c >= 0 && c < FIXED_DT_S;
check("1-3. measured: always within a step", inRange);

// 3. A restore: settled again within the window
check("3. the restore is measured again (a step at most at the break itself)", Math.abs(measured[RESTORE_AT] - truth[RESTORE_AT]) < FIXED_DT_S);

// 4. A pose two commands behind its HUD: the page's count of it moved by the last measured difference
{
  const k = 1500;
  const w2 = new WorkerCarry();
  const p2 = new Counter();
  const q2 = new Counter();
  let up = 0;
  const cnt: number[] = [];
  const tru: number[] = [];
  for (let i = 0; i <= k; i++) {
    up += dts[i];
    p2.add(dts[i]);
    q2.add(dts[i]);
    if (i === 100) q2.add(dts[i]);
    cnt.push(p2.carry);
    tru.push(q2.carry);
    w2.measure(up, q2.steps * FIXED_DT_S, p2.carry);
  }
  const measuredNow = w2.carryS;
  w2.fromCount(cnt[k - 2]);
  const fromCount = w2.carryS;
  const err = Math.abs(fromCount - tru[k - 2] - (measuredNow - tru[k]));
  check("4. a pose behind its HUD: its carry as the measured one is (the same offset from the worker's)", err < 1e-6, `${(err * 1000).toFixed(4)} ms`);
  const fresh = new WorkerCarry();
  fresh.fromCount(0.0013);
  check("4. nothing measured yet: the page's count as it is", fresh.carryS === 0.0013);
}

console.log(`\n${passed}/${passed + failed} passed`);
if (failed > 0) process.exit(1);
