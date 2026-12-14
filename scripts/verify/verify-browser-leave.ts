/**
 * Leaving the car browser with a car picked but "Choose car" never pressed takes that car, and says so (playtest: the
 * pick was silently dropped and a session was driven in the old car). The checks:
 *   - the rules (menu/browser-leave.ts): what counts as a pending pick, and when leaving takes the car (never a
 *     locked car, one the room's rule refuses, or the car already in use)
 *   - the wiring, read from the sources (the menus need a browser to run): ContentBrowser reports the pending pick
 *     when it unmounts, only to a browser that asks; the car browser asks and applies the rule; the circuit browser
 *     does not ask (loading a circuit reloads the scene); the title menu hands the car to the page without its own
 *     panel navigation; the page toasts only when the car really changed
 * The rules are run; the React wiring is only read, not rendered.
 *
 *   npx tsx scripts/verify/verify-browser-leave.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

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

  const root = join(__dirname, "..", "..");
  const read = (p: string) => readFileSync(join(root, p), "utf8");
  const browser = read("src/components/menu/ContentBrowser.tsx");
  check("ContentBrowser has an opt-in onLeave", /\n\s*onLeave\?: \(item: T\) => void;/.test(browser));
  check("... records a pick made on purpose (choose), not a card the focus passed over", /const choose = \(id: string\) => \{\s*pendingRef\.current = pendingPick\(pendingRef\.current, \{ kind: "pick", id \}\);/.test(browser) && !/onFocus:[\s\S]{0,300}pendingRef/.test(browser));
  check("... clears it when the main action runs", (browser.match(/kind: "acted"/g) ?? []).length >= 1 && /onClick=\{runAction\}/.test(browser) && /onDoubleClick: \(\) => \(main\.disabled \? undefined : runMain\(main\)\)/.test(browser));
  check("... and when the player steps back from the detail pane", /kind: "steppedBack"/.test(browser));
  check("... and reports it once, as the browser unmounts", /useEffect\(\s*\(\) => \(\) => \{[\s\S]{0,400}leaveRef\.current\.onLeave\?\.\(item\)[\s\S]{0,80}\},\s*\[\],?\s*\)/.test(browser));

  const cars = read("src/components/menu/CarBrowser.tsx");
  check("the car browser asks, and applies the rule", /onLeave=\{/.test(cars) && /carAppliedOnLeave\(\{/.test(cars) && /onLeaveWithCar\b/.test(cars));
  check("... reading the lock and the room's rule as they are when it is left", /locked: Boolean\(live\.lockedReason\)/.test(cars) && /allowed: !live\.lobbyRestriction \|\| live\.lobbyRestriction\.allowedVehicles\.includes\(c\.physics\)/.test(cars));
  const circuits = read("src/components/menu/CircuitBrowser.tsx");
  check("the circuit browser does not ask (a circuit reloads the scene)", !/onLeave=/.test(circuits));

  const title = read("src/components/menu/TitleMenu.tsx");
  check("the title's car browser hands the car over without its own navigation", /onLeaveWithCar=\{props\.onLeaveWithCar\}/.test(title));
  const garage = read("src/components/menu/EngineersGarage.tsx");
  check("the pause menu's car browser keeps today's behaviour (a car change mid-session is asked for)", !/onLeaveWithCar/.test(garage));

  const page = read("src/components/LibreCorsaSimulator.tsx");
  const at = page.indexOf("const handleLeaveWithCar = useCallback(");
  const handler = at < 0 ? "" : page.slice(at, at + 700);
  check("the page changes the car through its own guard", /handleChangeCar\(next\)/.test(handler));
  check("... and toasts only when the car really changed", /if \(carIdRef\.current !== next\) return;[\s\S]{0,200}showCarChangedToast\(tr\("game\.simulator\.carChangedTo", \{ name: carById\(next\)\.title \}\)/.test(handler));
  check("... passing it to the title menu only", /onLeaveWithCar=\{handleLeaveWithCar\}/.test(page));
  const en = JSON.parse(read("src/i18n/messages/en/game.json")) as { simulator: Record<string, string> };
  check('the toast reads "Car changed to {name}"', en.simulator.carChangedTo === "Car changed to {name}", en.simulator.carChangedTo);

  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall browser leave checks passed");
}
void main();
