/**
 * A renderer swap in the menus (to or from Ultra or Very Low) builds the session again under the loading screen, which
 * lifts once that session is ready. Told "title", a session only warms the circuit up in the background and never
 * reports ready: the screen stayed at "Queued: shaders". It is told "loading" until the cover is gone.
 *
 * Run: node --import tsx scripts/verify/verify-swap-cover.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sessionPhase } from "../../src/lib/loading/swap-phase";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

check("under the cover, the title menu's session is loading", sessionPhase("title", true) === "loading");
check("...and the first-run setup's", sessionPhase("wizard", true) === "loading");
check("a drive under the cover is left alone", sessionPhase("driving", true) === "driving");
check("with no cover the phase is the game's own", (["loading", "title", "wizard", "driving"] as const).every((p) => sessionPhase(p, false) === p));

const read = (p: string) => readFileSync(join(__dirname, "..", "..", p), "utf8");
const sim = read("src/components/LibreCorsaSimulator.tsx");
check("a new session is told through it", /session\?\.setPhase\(sessionPhase\(phaseRef\.current, underSwapCover\)\);\s+\}, \[session, underSwapCover\]\);/.test(sim));
check("...and nowhere else is it told the phase on arrival", !/session\?\.setPhase\(phaseRef\.current\)/.test(sim));
// Why it must be: the warm-up that reports ready runs only for a session that is loading
check("the circuit's warm-up still waits for the loading phase", /if \(appPhaseNow !== "loading"\) return;/.test(read("src/lib/drive-session.ts")));

if (failures.length) {
  console.error(`\n${failures.length} swap cover check(s) failed`);
  process.exit(1);
}
console.log("\nAll swap cover checks passed");
