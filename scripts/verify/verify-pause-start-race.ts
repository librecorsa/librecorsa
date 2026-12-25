/**
 * Pause > Race the AI: the Start race button (playtest: players could not find how to start; it was a small row in the
 * Field card that scrolled away with the content). Read from the sources, as the menu needs a browser to draw:
 *   - RaceRules offers Start race once, and that one is in a bar pinned to the bottom of the scrolling panel
 *     (`sticky`, `data-nav-pinned` so the menu's focus order knows it lies over the rows), as a primary button
 *   - it is there only while a race waits to be started from practice (`waiting`), so the title's Race panel, which
 *     has its own pinned Start race, gets no second one
 *   - the pause menu draws RaceRules in its pause context
 * This checks the markup, not where the browser lays it out: that was not looked at in a browser here.
 *
 *   npx tsx scripts/verify/verify-pause-start-race.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(92)} ${detail}`);
  if (!ok) failed++;
}

const root = join(__dirname, "..", "..");
const rules = readFileSync(join(root, "src/components/menu/RaceRules.tsx"), "utf8");
const starts = rules.match(/onClick=\{startRace\}/g) ?? [];
check("RaceRules has one Start race button", starts.length === 1, `${starts.length}`);
const at = rules.indexOf("onClick={startRace}");
const bar = rules.slice(rules.lastIndexOf("{waiting ? (", at), at + 200);
check("it is in a bar pinned to the bottom of the scrolling panel", /className="[^"]*\bsticky\b[^"]*\bbottom-0\b/.test(bar), bar.length ? "" : "no waiting block");
check("the bar is marked for the menu's focus order (data-nav-pinned)", /data-nav-pinned=""/.test(bar));
check("the button is the primary, full-size one", /<Button[^>]*variant="primary"[^>]*size="lg"[^>]*onClick=\{startRace\}|<Button[^>]*size="lg"[^>]*variant="primary"[^>]*onClick=\{startRace\}/.test(bar));
check("no Start race row is left inside the Field card", !/<SettingRow label=\{tx\("readyToRace"\)\}>/.test(rules));
check("the bar shows only while a race waits to be started (pause, practice, a field picked)", /const waiting = fieldOff && picked;/.test(rules) && /const fieldOff = canSwitch && !racing;/.test(rules) && /const canSwitch = pause && /.test(rules));
const pause = readFileSync(join(root, "src/components/hud/PauseMenu.tsx"), "utf8");
check("the pause menu draws the rules in its pause context", /<RaceRules\s+context="pause"/.test(pause));

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nall pause start race checks passed");
