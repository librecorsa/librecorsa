/**
 * The racing line in a replay (playtest: it stayed on the road in replays, fed the live car's position). The checks:
 *   - the rule (racing-line-shown.ts): on while driving and behind the loading screen, off in the menus, on a
 *     broadcast feed and in a replay
 *   - the session (read from its source, as it needs a renderer to run): the frame loop hands the rule the replay's
 *     state, and the dynamic line is not fed the live car while a replay plays
 *
 *   npx tsx scripts/verify/verify-racing-line-replay.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { racingLineShown } from "../../src/lib/render/racing-line-shown";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(92)} ${detail}`);
  if (!ok) failed++;
}

const base = { on: true, broadcastFeed: false, phase: "driving", replaying: false };
check("driving with the line on: shown", racingLineShown(base));
check("behind the loading screen: shown (the warm-up compiles it)", racingLineShown({ ...base, phase: "loading" }));
check("the player's setting off: hidden", !racingLineShown({ ...base, on: false }));
check("the title menu and the setup screens: hidden", !racingLineShown({ ...base, phase: "title" }) && !racingLineShown({ ...base, phase: "wizard" }));
check("a broadcast feed: hidden", !racingLineShown({ ...base, broadcastFeed: true }));
check("a replay: hidden", !racingLineShown({ ...base, replaying: true }));
check("a replay with the setting off stays hidden", !racingLineShown({ ...base, on: false, replaying: true }));

const session = readFileSync(join(__dirname, "..", "..", "src/lib/drive-session.ts"), "utf8");
const frameLine = /builtCircuit\.racingLineMesh\.visible = lineShown\(settingsNow\.racingLine, replaying\)/.test(session);
check("the frame loop hides the line while a replay plays", frameLine);
const updateAt = session.indexOf("builtCircuit.updateDynamicRacingLine(");
const before = session.slice(Math.max(0, updateAt - 120), updateAt);
check("the dynamic line is not fed the live car in a replay", updateAt > 0 && /if \(!replaying\)\s*\{?\s*$/.test(before));
check("the edge lines hide with it in a replay", /lineShown\(settingsNow\.racingLineStyle\.edges, replaying\)/.test(session));

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nall racing line replay checks passed");
