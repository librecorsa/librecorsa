/**
 * The drive's wait for V4 (v4-start-wait.ts):
 *   npx tsx src/lib/sim/v4-start-wait-test.ts
 */
import { V4_START_CAP_MS, V4StartWait, type PhysicsLostKind } from "./v4-start-wait";

let failed = 0;
let run = 0;
function check(name: string, ok: boolean, detail = ""): void {
  run++;
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

const make = () => {
  const log: string[] = [];
  let timer: { fn: () => void; ms: number } | null = null;
  const wait = new V4StartWait({
    ready: () => log.push("ready"),
    lost: (kind: PhysicsLostKind, why) => log.push(`lost ${kind}: ${why}`),
    setTimer: (fn, ms) => (timer = { fn, ms }),
    clearTimer: () => (timer = null),
  });
  return { wait, log, timer: () => timer };
};

{
  const { wait, log, timer } = make();
  check("1. the rest ready first: the drive waits", wait.hold() && wait.hold() && log.length === 0 && timer()?.ms === V4_START_CAP_MS);
  wait.started();
  wait.started();
  check("1. V4 in: the drive goes, once, and nothing is left running", log.join() === "ready" && timer() === null && !wait.hold(), log.join());
}
{
  const { wait, log } = make();
  wait.started();
  check("2. V4 in first: no wait, nothing told", !wait.hold() && log.length === 0);
  wait.lost("failed", "stopped");
  wait.lost("failed", "again");
  check("2. V4 stopping in the drive is told once, and the drive holds", log.join() === "lost failed: stopped" && wait.hold(), log.join());
}
{
  const { wait, log, timer } = make();
  wait.hold();
  wait.lost("circuit", "no road collider");
  wait.started();
  check("3. a circuit V4 can't take: told, and a late start doesn't set the car off", log.join() === "lost circuit: no road collider" && timer() === null && wait.hold(), log.join());
}
{
  const { wait, log, timer } = make();
  wait.hold();
  const waiting = !wait.isLost;
  timer()!.fn();
  check("4. no answer at all is a failure too, and only then is V4 lost", waiting && wait.isLost && log.join() === "lost failed: no answer", log.join());
}
{
  const { wait, log, timer } = make();
  wait.hold();
  wait.dispose();
  wait.lost("failed", "late");
  wait.started();
  check("5. a session that ended tells nothing", log.length === 0 && timer() === null && !wait.hold());
}

console.log(`\n${run - failed}/${run} passed`);
if (failed) process.exit(1);
