/**
 * The player's car put back on the road when V4's driver has it and it stands (pilot-rescue.ts):
 *   npx tsx src/lib/sim/pilot-rescue-test.ts
 */
import { PILOT_STUCK_S, PilotRescue, type PilotRescueFrame } from "./pilot-rescue";

let failures = 0;
let checks = 0;
const check = (name: string, ok: boolean, detail = "") => {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `: ${detail}`}`);
};
const DT = 1 / 60;
/** Runs `frame` for `s` seconds: when it is first put back (s), or null */
const run = (r: PilotRescue, s: number, frame: (t: number) => PilotRescueFrame): number | null => {
  for (let t = 0; t < s; t += DT) if (r.step(DT, frame(t))) return t;
  return null;
};
const stands = (others: number[] = []): PilotRescueFrame => ({ driven: true, speedMs: 0, others });

const at = run(new PilotRescue(), 20, () => stands());
check("standing on V4's driver: put back once its own try to rejoin has had its time", at !== null && Math.abs(at - PILOT_STUCK_S) < 0.1, String(at));
check("the player's own car stands as long as they like", run(new PilotRescue(), 60, () => ({ ...stands(), driven: false })) === null);
check("a car that crawls back onto the road is left to it", run(new PilotRescue(), 60, (t) => ({ ...stands(), speedMs: t % 6 < 1 ? 3 : 0 })) === null);
const passing = run(new PilotRescue(), 60, (t) => stands([t < 20 ? -40 : 300]));
check("not in front of a car coming up: as soon as the road behind is clear", passing !== null && Math.abs(passing - 20) < 0.1, String(passing));
check("nor onto one standing just ahead", run(new PilotRescue(), 30, () => stands([8])) === null);
const again = new PilotRescue();
run(again, 20, () => stands());
const second = run(again, 20, () => stands());
check("put back, it has as long again", second !== null && Math.abs(second - PILOT_STUCK_S) < 0.1, String(second));
check("a paused frame counts nothing", !new PilotRescue().step(0, stands()) && !new PilotRescue().step(Number.NaN, stands()));

console.log(failures ? `\n${failures} of ${checks} failed.` : `\nAll ${checks} pilot rescue checks passed.`);
if (failures) process.exit(1);
