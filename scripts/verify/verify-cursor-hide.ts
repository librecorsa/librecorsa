/**
 * The mouse cursor while driving (playtest: a wheel user's cursor stayed in the windscreen). The checks:
 *   - the rule (input/cursor-hide.ts): two seconds at rest with a mouse or the keyboard, a moment with a wheel or a
 *     pad, never while it rests on a HUD panel, and a drive resumed from the wheel starts without it
 *   - what keeps it on screen: modal dialogs, alert dialogs, menus and the HUD editor; not a non-modal HUD card
 *   - the markup those rules rest on (read from the sources): the lap summary is a non-modal dialog, the results and
 *     the kit's Modal are modal
 *   - the session uses the rule (read from its source: it needs a renderer to run)
 *
 *   npx tsx scripts/verify/verify-cursor-hide.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CURSOR_HIDE_DEVICE_MS,
  CURSOR_HIDE_IDLE_MS,
  CURSOR_KEEP_SELECTOR,
  cursorHideDelayMs,
  cursorHidesNow,
  cursorRestartsOnResume,
} from "../../src/lib/input/cursor-hide";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(92)} ${detail}`);
  if (!ok) failed++;
}

check("mouse or keyboard: two seconds at rest", cursorHideDelayMs(null) === 2000 && CURSOR_HIDE_IDLE_MS === 2000);
check("a wheel or a pad: a moment, well under a second", CURSOR_HIDE_DEVICE_MS <= 500 && cursorHideDelayMs("wheel") === CURSOR_HIDE_DEVICE_MS && cursorHideDelayMs("controller") === CURSOR_HIDE_DEVICE_MS && cursorHideDelayMs("legacy") === CURSOR_HIDE_DEVICE_MS);
const at = (restMs: number, source: "wheel" | "controller" | null, overUi = false) => cursorHidesNow({ nowMs: 10_000, lastMoveMs: 10_000 - restMs, overUi, source });
check("keyboard driver, mouse still for 1 s: cursor stays", !at(1000, null));
check("keyboard driver, mouse still for 2 s: cursor goes", at(2000, null));
check("wheel driver, mouse still for 1 s: cursor already gone", at(1000, "wheel"));
check("pad driver, mouse still for 300 ms: cursor gone", at(300, "controller"));
check("wheel driver, mouse just moved: cursor stays (it can reach a button)", !at(50, "wheel"));
check("resting on a HUD panel: stays, whatever drives", !at(60_000, "wheel", true) && !at(60_000, null, true));
check("a drive resumed with the mouse counts its rest from now", cursorRestartsOnResume(null));
check("a drive resumed from a wheel or pad doesn't: no cursor on its first frames", !cursorRestartsOnResume("wheel") && !cursorRestartsOnResume("controller"));

// The selector, matched by hand against the attributes each kind of element carries
const keeps = (attrs: Record<string, string>) =>
  CURSOR_KEEP_SELECTOR.split(",").some((part) => {
    const m = /^\s*\[([a-z-]+)(?:="([^"]*)")?\]\s*$/.exec(part);
    if (!m) throw new Error(`unreadable selector part: ${part}`);
    return m[1] in attrs && (m[2] === undefined || attrs[m[1]] === m[2]);
  });
check("a modal dialog keeps the cursor", keeps({ role: "dialog", "aria-modal": "true" }));
check("an alert dialog keeps the cursor", keeps({ role: "alertdialog" }));
check("an open menu and the HUD editor keep the cursor", keeps({ role: "menu" }) && keeps({ "data-hud-editor": "" }));
check("a non-modal HUD card (the lap summary) does not", !keeps({ role: "dialog", "aria-label": "Lap summary" }) && !keeps({ role: "dialog", "aria-modal": "false" }));

const root = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const lapSummary = read("src/components/hud/LapSummary.tsx");
check("the lap summary card is still a dialog for screen readers, and not modal", /role="dialog"/.test(lapSummary) && !/aria-modal="true"/.test(lapSummary));
check("the race results are modal", /aria-modal="true"/.test(read("src/components/hud/RaceResults.tsx")));
// (the kit's Modal draws on the shared dialog base, Overlay, which is modal unless `modal={false}` is passed)
const modal = read("src/components/ui/Modal.tsx");
const overlay = read("src/components/ui/Overlay.tsx");
check(
  "the kit's Modal is modal",
  /aria-modal="true"/.test(modal) || (/<Overlay\b/.test(modal) && !/modal=\{false\}/.test(modal) && /aria-modal=\{leaving \? undefined : "true"\}/.test(overlay)),
);

const session = read("src/lib/drive-session.ts");
check("the session asks the rule when the cursor goes", /cursorHidesNow\(\{/.test(session));
check("... and keeps it for modal things only", /document\.querySelector\(CURSOR_KEEP_SELECTOR\)/.test(session) && !/querySelector\('\[role="dialog"\], \[role="menu"\], \[data-hud-editor\]'\)/.test(session));
check("... and a resume from the wheel doesn't bring it back for two seconds", /cursorRestartsOnResume\(device\.source\)/.test(session));

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nall cursor hide checks passed");
