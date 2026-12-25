/**
 * An invite link and the driver-name prompt (playtest: the link joined its room before the Multiplayer panel could
 * ask for a name, so invited players raced under the game's made-up one). The checks:
 *   - the rule (net/invite-join.ts): the link joins at once unless the name is still to be asked; then the panel
 *     opens on the invite's code instead, asks, and the player presses Join. A broadcast feed always joins (nobody is
 *     there to answer), and so does streamer mode (the panel keeps an invite's code out of its field there, so there
 *     would be nothing to press Join on; the panel still asks once, in the room, as before)
 *
 *   npx tsx scripts/verify/verify-invite-join.ts
 */
export {}; // a module, so its names stay its own under tsc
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

  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall invite join checks passed");
}
void main();
