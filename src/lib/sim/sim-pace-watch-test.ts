/** Run: npx tsx src/lib/sim/sim-pace-watch-test.ts */
import { SimPaceWatch } from "./sim-pace-watch";

let checks = 0;
let failed = 0;
function check(name: string, ok: boolean): void {
  checks++;
  if (ok) return;
  failed++;
  console.error(`FAIL ${name}`);
}

const F = 1 / 60;
/** `seconds` of frames at 60 fps with the sim at `rate` of real time */
function drive(w: SimPaceWatch, seconds: number, rate: number, lap = 1): void {
  for (let i = 0; i < Math.round(seconds * 60); i++) w.frame(F, F * rate, lap);
}

let w = new SimPaceWatch();
drive(w, 90, 1);
check("real time: not slow", !w.lapSlow && !w.takeSlowWarning());

w = new SimPaceWatch();
drive(w, 90, 1);
w.frame(1, 0.1, 1);
check("a stall of a second (0.9 s lost) costs no lap", !w.lapSlow);

w = new SimPaceWatch();
drive(w, 40, 1);
w.frame(2, 0.1, 1);
check("1.9 s lost in 42 s: slow", w.lapSlow);

w = new SimPaceWatch();
drive(w, 300, 1);
w.frame(2, 0.1, 1);
check("1.9 s lost in 302 s is under 2 %: not slow", !w.lapSlow);

w = new SimPaceWatch();
drive(w, 90, 0.97);
check("3 % behind all lap: slow", w.lapSlow);
check("and not told at 3 %", !w.takeSlowWarning());
drive(w, 1 / 60, 1, 2);
check("the next lap starts clean", !w.lapSlow);

w = new SimPaceWatch();
for (let i = 0; i < 5400; i++) w.frame(F, i % 2 ? 2 * F : 0, 1);
check("frames early and late cancel", !w.lapSlow && !w.takeSlowWarning());

w = new SimPaceWatch();
drive(w, 9, 0.8);
check("9 s behind: not told yet", !w.takeSlowWarning());
drive(w, 2, 0.8);
check("10 s behind: told", w.takeSlowWarning());
check("once", !w.takeSlowWarning());

w = new SimPaceWatch();
for (let i = 0; i < 6; i++) {
  drive(w, 8, 0.8);
  drive(w, 2, 1);
}
check("behind in bursts under 10 s: never told", !w.takeSlowWarning());

w = new SimPaceWatch();
w.frame(10, 0.1, 1);
check("one freeze is one second of the count", !w.takeSlowWarning());

if (failed) {
  console.error(`${failed} of ${checks} sim pace watch checks failed.`);
  process.exit(1);
}
console.log(`All ${checks} sim pace watch checks passed.`);
