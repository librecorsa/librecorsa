/**
 * The race's stop rules at the player's flag (src/lib/sim/pit/pit-stop.ts `judgeAtFlag`), in a race against the AI:
 * 30 s for each required stop not made, 30 s for an open-wheel dry race on one compound, told once.
 *
 *   npx tsx scripts/verify/verify-missed-stops.ts
 *
 * A restart after the flag: the frame after it still has the finished race's standing, with the new race's stops
 * already asked for and none made. That cost the new race 60 s as it began (#709).
 */
import { PitStopManager } from "../../src/lib/sim/pit/pit-stop";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};

const LIGHTS = { phase: "lights" as const };
const RACING = { phase: "racing" as const };
const FLAG = { phase: "finished" as const, results: [{ isPlayer: false }, { isPlayer: true }] };
/** The field is home, the player's own result isn't in yet */
const FLAG_WITHOUT_PLAYER = { phase: "finished" as const, results: [{ isPlayer: false }] };

const pits = (stopsRequired: number, twoDry = false) => {
  const pit = new PitStopManager(null, "soft");
  pit.stopsRequired = stopsRequired;
  pit.twoDryCompoundsRequired = twoDry;
  return pit;
};
const told = (m: ReturnType<PitStopManager["judgeAtFlag"]>) => (m ? `${m.reason} ${m.seconds} s` : "nothing");

{
  const pit = pits(2);
  pit.judgeAtFlag(LIGHTS);
  check("nothing while the race runs", pit.judgeAtFlag(RACING) === null);
  check("nothing before the player's own result is in", pit.judgeAtFlag(FLAG_WITHOUT_PLAYER) === null);
  const m = pit.judgeAtFlag(FLAG);
  check("two stops not made cost 60 s at the flag", m?.reason === "pit_stop_missed" && m.seconds === 60 && m.stops === 2, told(m));
  check("told once", pit.judgeAtFlag(FLAG) === null);

  // Restart: the last race's standing is still there for the first frames of the new one
  pit.reset("soft");
  const stale = [pit.judgeAtFlag(FLAG), pit.judgeAtFlag(FLAG)];
  check("a restart after the flag costs the new race nothing (#709)", stale.every((s) => s === null), stale.map(told).join(", "));
  pit.judgeAtFlag(LIGHTS);
  pit.judgeAtFlag(RACING);
  const again = pit.judgeAtFlag(FLAG);
  check("the new race is judged at its own flag", again?.seconds === 60, told(again));
}
{
  const pit = pits(1);
  pit.judgeAtFlag(RACING);
  pit.reset("soft");
  pit.judgeAtFlag(RACING);
  pit.resumeStops(1);
  const m = pit.judgeAtFlag(FLAG);
  check("a stop made costs nothing", m === null, told(m));
}
{
  const pit = pits(1, true);
  pit.reset("soft");
  pit.judgeAtFlag(RACING);
  pit.resumeStops(1);
  const m = pit.judgeAtFlag(FLAG);
  check("one dry compound for the whole race costs 30 s where two are asked for", m?.reason === "compound_rule_missed" && m.seconds === 30, told(m));
  pit.reset("soft");
  check("... and nothing on the restart after it", pit.judgeAtFlag(FLAG) === null);
  pit.judgeAtFlag(RACING);
  pit.noteCompound("hard");
  pit.resumeStops(1);
  check("two compounds and the stop made cost nothing", pit.judgeAtFlag(FLAG) === null);
}
{
  const pit = pits(0);
  pit.judgeAtFlag(RACING);
  check("a race that asks for no stop costs nothing", pit.judgeAtFlag(FLAG) === null);
  check("no race: nothing", pit.judgeAtFlag(undefined) === null);
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log("\nAll checks passed.");
