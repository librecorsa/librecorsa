/**
 * Leaving the car browser with a car picked but "Choose car" never pressed takes that car, and says so (playtest: the
 * pick was silently dropped and a session was driven in the old car). The checks:
 *   - the rules (menu/browser-leave.ts): what counts as a pending pick, and when leaving takes the car (never a
 *     locked car, one the room's rule refuses, or the car already in use)
 *
 *   npx tsx scripts/verify/verify-browser-leave.ts
 */
export {}; // a module, so its names stay its own under tsc
let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(96)} ${detail}`);
  if (!ok) failed++;
}

async function main() {
  const mod = (await import("../../src/components/menu/browser-leave").catch(() => null)) as typeof import("../../src/components/menu/browser-leave") | null;
  check("the rules are there (src/components/menu/browser-leave.ts)", mod !== null);
  if (mod) {
    const { pendingPick, carAppliedOnLeave } = mod;
    check("a clicked card is the pending pick", pendingPick(null, { kind: "pick", id: "gt3" }) === "gt3");
    check("a second click replaces it", pendingPick("gt3", { kind: "pick", id: "lc26" }) === "lc26");
    check("the main action clears it (Choose car is not applied twice)", pendingPick("gt3", { kind: "acted" }) === null);
    check("stepping back from the detail pane clears it", pendingPick("gt3", { kind: "steppedBack" }) === null);

    const base = { pickedId: "gt3", currentId: "lc26", locked: false, allowed: true, known: true };
    check("left with another car picked: it is taken", carAppliedOnLeave(base));
    check("nothing picked: nothing changes", !carAppliedOnLeave({ ...base, pickedId: null }));
    check("the car in use picked again: nothing changes", !carAppliedOnLeave({ ...base, pickedId: "lc26" }));
    check("the car is fixed (an online race): the pick is dropped", !carAppliedOnLeave({ ...base, locked: true }));
    check("the room's car rule refuses it: the pick is dropped", !carAppliedOnLeave({ ...base, allowed: false }));
    check("a car that is gone from the list: dropped", !carAppliedOnLeave({ ...base, known: false }));
  }

  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall browser leave checks passed");
}
void main();
