/**
 * An invite link and the driver-name prompt (playtest: the link joined its room before the Multiplayer panel could
 * ask for a name, so invited players raced under the game's made-up one). The checks:
 *   - the rule (net/invite-join.ts): the link joins at once unless the name is still to be asked; then the panel
 *     opens on the invite's code instead, asks, and the player presses Join. A broadcast feed always joins (nobody is
 *     there to answer), and so does streamer mode (the panel keeps an invite's code out of its field there, so there
 *     would be nothing to press Join on; the panel still asks once, in the room, as before)
 *   - the page (read from its source: it needs a browser to run): the loading screen's hand-off asks the rule before
 *     it joins, and the menus' shared Multiplayer props name `onRenameDriver` and `carId` themselves
 *
 *   npx tsx scripts/verify/verify-invite-join.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(92)} ${detail}`);
  if (!ok) failed++;
}

async function main() {
  const mod = (await import("../../src/lib/net/invite-join").catch(() => null)) as typeof import("../../src/lib/net/invite-join") | null;
  check("the rule is there (src/lib/net/invite-join.ts)", mod !== null);
  if (mod) {
    const { inviteJoinsAtOnce } = mod;
    const base = { askName: false, streamer: false, broadcast: false };
    check("a named driver's invite joins at once", inviteJoinsAtOnce(base));
    check("a made-up name not asked about yet: the panel opens instead", !inviteJoinsAtOnce({ ...base, askName: true }));
    check("streamer mode joins at once (no code in the field to press Join on)", inviteJoinsAtOnce({ ...base, askName: true, streamer: true }));
    check("a broadcast feed joins at once", inviteJoinsAtOnce({ ...base, askName: true, broadcast: true }));
  }

  const page = readFileSync(join(__dirname, "..", "..", "src/components/LibreCorsaSimulator.tsx"), "utf8");
  const start = page.indexOf("const handleLoadingStart = useCallback(");
  const hand = page.slice(start, page.indexOf("const handleLoadingDone", start));
  check("the hand-off asks the rule before joining the invite's room", /inviteJoinsAtOnce\(\{[^}]*askName: shouldAskMpName\(settingsRef\.current\.profile\)/.test(hand));
  check("... and joins only when it says so", /if \(inviteRoom && inviteJoinsAtOnce\(/.test(hand) && (hand.match(/joinRoom\(inviteRoom\)/g) ?? []).length === 1);
  check("the title still opens on the Multiplayer panel with the invite's code", /initialRoomCode=\{inviteRoom \?\? ""\}/.test(page) && /initialPanel=\{titleInitialPanel \?\? \(inScheduledRace \|\| inviteRoom/.test(page));
  const menu = page.slice(page.indexOf("const menuProps = {"), page.indexOf("displayPanel: {", page.indexOf("const menuProps = {")));
  check("the shared Multiplayer props pass onRenameDriver themselves", /\n\s*onRenameDriver: renameFromSettings,/.test(menu));
  check("... and the car the lobby's Change car list starts on", /\n\s*carId,/.test(menu));

  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall invite join checks passed");
}
void main();
