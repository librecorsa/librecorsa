/**
 * Checks race control's yellow-flag calls in an AI race (`src/lib/sim/race-incidents.ts`) without a circuit: the yellow
 * is called once it has stood past its debounce, "Track clear" waits for the yellow to stay down a second (as online,
 * mp-flags.ts), a drop shorter than that calls nothing, and a yellow the player only drove through for a moment ends
 * without a call. The contact judging and the driven checks are in verify-race-craft.ts and verify-race-control.ts,
 * which need hosted circuits.
 * Run: npx tsx scripts/verify/verify-race-incidents.ts
 */
import { RaceIncidents, TRACK_CLEAR_MIN_YELLOW_S, YELLOW_HOLD_S } from "../../src/lib/sim/race-incidents";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}`);
}

const DT = 1 / 60;
const kindsOf = (rc: RaceIncidents) => rc.messages.map((m) => m.kind).join(",");
/** `seconds` of frames at `level`, from the race time `from`; the race time after them */
function run(rc: RaceIncidents, from: number, seconds: number, level: 0 | 1 | 2): number {
  let at = from;
  for (let i = 0; i < Math.round(seconds / DT); i++) rc.update((at += DT), [], level);
  return at;
}

console.log("Yellow flag · called and cleared");
{
  const rc = new RaceIncidents("YOU");
  let t = run(rc, 20, 0.5, 0);
  t = run(rc, t, DT, 1);
  t = run(rc, t, 0.5, 0);
  check("a one-frame yellow: nothing called", rc.messages.length === 0, kindsOf(rc));
  t = run(rc, t, 4, 1);
  check("a yellow zone of 4 s: the yellow flag is called", kindsOf(rc) === "yellow", kindsOf(rc));
  t = run(rc, t, YELLOW_HOLD_S - 0.2, 0);
  check("out of the zone: no Track clear on the first frames", kindsOf(rc) === "yellow", kindsOf(rc));
  t = run(rc, t, 0.4, 0);
  const clear = rc.messages[rc.messages.length - 1];
  check("…Track clear once it has stayed down a second", kindsOf(rc) === "yellow,green" && clear.text === "Track clear" && clear.player, kindsOf(rc));
  t = run(rc, t, 3, 0);
  check("…and once only", kindsOf(rc) === "yellow,green", kindsOf(rc));
}

console.log("Yellow flag · a short drop");
{
  const rc = new RaceIncidents("YOU");
  let t = run(rc, 20, 0.5, 0);
  t = run(rc, t, 4, 1);
  t = run(rc, t, YELLOW_HOLD_S / 2, 0);
  t = run(rc, t, 4, 1);
  check("down for half the hold and back: one yellow, no Track clear between", kindsOf(rc) === "yellow", kindsOf(rc));
  t = run(rc, t, YELLOW_HOLD_S / 2, 0);
  t = run(rc, t, 1, 2);
  check("back up as a double yellow: that is called", kindsOf(rc) === "yellow,yellow" && rc.messages[1].text === "Double yellow", kindsOf(rc));
  t = run(rc, t, YELLOW_HOLD_S + 0.2, 0);
  check("…then Track clear when it ends", kindsOf(rc) === "yellow,yellow,green", kindsOf(rc));
}

console.log("Yellow flag · driven through");
{
  const rc = new RaceIncidents("YOU");
  let t = run(rc, 20, 0.5, 0);
  t = run(rc, t, TRACK_CLEAR_MIN_YELLOW_S - 0.5, 1);
  check("a yellow of under 2 s is still called", kindsOf(rc) === "yellow", kindsOf(rc));
  t = run(rc, t, 3, 0);
  check("…with no Track clear after it", kindsOf(rc) === "yellow", kindsOf(rc));
  t = run(rc, t, TRACK_CLEAR_MIN_YELLOW_S + 1, 2);
  t = run(rc, t, YELLOW_HOLD_S + 0.2, 0);
  check("the next, longer one is called and cleared as usual", kindsOf(rc) === "yellow,yellow,green", kindsOf(rc));
}

console.log("Yellow flag · coarse steps, a rewind, a reset");
{
  // Steps longer than a frame (a test, a catch-up): the hold is counted in race time
  const rc = new RaceIncidents("YOU");
  rc.update(10, [], true);
  check("a first coarse step with the yellow up: called at once", kindsOf(rc) === "yellow", kindsOf(rc));
  rc.update(15, [], false);
  check("no Track clear at the step the yellow ends", kindsOf(rc) === "yellow", kindsOf(rc));
  rc.update(15 + YELLOW_HOLD_S + 1, [], false);
  check("…Track clear at the next, a second or more on", kindsOf(rc) === "yellow,green", kindsOf(rc));

  // The race time going back (a rewind) while the hold runs: the hold starts over from there
  const back = new RaceIncidents("YOU");
  let t = run(back, 20, 0.5, 0);
  t = run(back, t, 4, 1);
  t = run(back, t, 0.5, 0);
  t = run(back, t - 0.4, 0.3, 0);
  check("a rewind during the hold: no Track clear from the old clock", kindsOf(back) === "yellow", kindsOf(back));
  t = run(back, t, YELLOW_HOLD_S, 0);
  check("…Track clear a second after it", kindsOf(back) === "yellow,green", kindsOf(back));

  const fresh = new RaceIncidents("YOU");
  fresh.update(30, [], true);
  fresh.update(34, [], false);
  fresh.reset();
  fresh.update(1, [], false);
  fresh.update(5, [], false);
  check("a reset drops a Track clear still waiting", fresh.messages.length === 0, kindsOf(fresh));
}

console.log(`\n${passed} checks passed`);
