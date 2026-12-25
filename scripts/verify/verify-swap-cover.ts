/**
 * A renderer swap in the menus (to or from Ultra or Very Low) builds the session again under the loading screen, which
 * lifts once that session is ready. Told "title", a session only warms the circuit up in the background and never
 * reports ready: the screen stayed at "Queued: shaders". It is told "loading" until the cover is gone.
 *
 * Run: node --import tsx scripts/verify/verify-swap-cover.ts
 */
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

if (failures.length) {
  console.error(`\n${failures.length} swap cover check(s) failed`);
  process.exit(1);
}
console.log("\nAll swap cover checks passed");
