/**
 * The HUD while an AI race's grid waits for its cars (node --import tsx src/lib/v4-hud-wait-test.ts): V4's time stands,
 * so its newest HUD frame is the last race's, and the page shows its own car until V4 has a reading of the new one.
 *
 *  1. A race started again at 291 km/h: the grid shows the page's car, and V4's again from its first frame of the new car
 *  2. A first start, a car put back, a flashback, a pause and a replay show what they did before
 *  3. V4's lap clock and session source are left alone through the wait (nothing is timed differently)
 *  4. drive-session.ts asks it in the driving frame, after V4's HUD buffer was read, and tells the page through it only
 */
import { readFileSync } from "node:fs";
import type { CarTelemetry } from "@/types/f1";
import { SabHudRuntime } from "@/components/hud/sab-hud-source";
import { V4LapClock } from "@/lib/sim/v4-lap-clock";
import { HudFrame, HudFrameView } from "@/lib/sim/transport/abi";
import { V4HudWait } from "./v4-hud-wait";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

const quad = () => [0, 0, 0, 0];
const car = (over: Partial<CarTelemetry>): CarTelemetry =>
  ({ speedKmh: 0, speedMs: 0, rpm: 900, gear: 1, fuelKg: 40, trackDistanceM: 5000, trackProgress: 0.99, sectorTimesMs: [0, 0, 0], bestSectorTimesMs: [null, null, null],
     tireTempsC: quad(), tireWearPct: quad(), brakeTempsC: quad(), wheelSlipRatios: quad(), wheelSlipAnglesDeg: quad(), wheelLoadsN: quad(), suspensionTravelMm: quad(), ...over }) as unknown as CarTelemetry;

/** The page, V4's runtime over one HUD frame, and the wait between them, as drive-session.ts has them */
function page(told: boolean) {
  const view = new DataView(new ArrayBuffer(HudFrame.size));
  const frame = new HudFrameView(view, 0);
  const own = car({});
  const hud = new SabHudRuntime(view, own, { scheduler: null, clock: () => 0 });
  const F = HudFrame.f;
  let tick = 0;
  /** V4 steps: a new HUD frame */
  const v4 = (speedKmh: number, gear: number, fuelKg: number) => {
    frame.set(F.tick_seq, ++tick);
    frame.set(F.speed_kmh, speedKmh);
    frame.set(F.gear, gear);
    frame.set(F.fuel_kg, fuelKg);
  };
  const says: (SabHudRuntime | null)[] = [];
  const wait = new V4HudWait<SabHudRuntime>((h) => says.push(h));
  if (told) wait.tell(hud);
  /** One driving frame: V4's buffer read, then the wait asked; what the HUD shows after it (F1TelemetryHud: `sabHud ?? telemetrySource`) */
  const drive = (gridWaits: boolean, v4Reads: boolean) => {
    hud.poll();
    wait.frame(gridWaits, v4Reads);
    return shown();
  };
  const shown = () => {
    const t = (says[says.length - 1] ?? null)?.getSnapshot() ?? own;
    return `${Math.round(t.speedKmh)} km/h, gear ${t.gear}, ${t.fuelKg.toFixed(1)} kg`;
  };
  return { hud, wait, says, v4, drive, shown };
}
const GRID = "0 km/h, gear 1, 40.0 kg";
const LAST_RACE = "291 km/h, gear 7, 36.5 kg";

// 1. The restart
{
  const p = page(true);
  p.v4(291, 7, 36.5);
  check("1. racing: V4's car", p.drive(false, true) === LAST_RACE, p.shown());
  // (the restart's own frame still has the last frame's reading: `v4Reads` is false from the next on)
  p.drive(true, true);
  const seen = new Set<string>();
  for (let i = 0; i < 500; i++) seen.add(p.drive(true, false));
  check("1. the grid waits: the page's car all through it, never the last race's", seen.size === 1 && seen.has(GRID), [...seen].join(" | "));
  // The cars are in and V4's time runs, but its first frame of the new car isn't out yet
  check("1. the wait is over, V4 has no reading yet: still the page's car", p.drive(false, false) === GRID, p.shown());
  p.v4(0, 0, 39.9);
  check("1. V4's first frame of the new car: V4's", p.drive(false, true) === "0 km/h, gear 0, 39.9 kg", p.shown());
  check("1. the page was told twice in all: its own car once, V4's once", p.says.length === 3 && p.says[1] === null && p.says[2] === p.hud, String(p.says.length));
}

// 2. Everything else is told what it was
{
  const p = page(true);
  p.v4(180, 5, 30);
  p.drive(false, true);
  // A car put back, a flashback, practice started again: V4 without a reading for some frames, no grid to wait for
  for (let i = 0; i < 12; i++) p.drive(false, false);
  p.v4(0, 1, 30);
  p.drive(false, true);
  check("2. a car put back, a flashback, a run without a grid: the page is told nothing", p.says.length === 1 && p.says[0] === p.hud);
  // A replay: the adapter takes the runtime back and gives it again
  p.wait.tell(null);
  const inReplay = p.says[p.says.length - 1];
  p.wait.tell(p.hud);
  check("2. a replay: none, then V4's again, as the adapter says", inReplay === null && p.says.length === 3 && p.says[2] === p.hud);
}
{
  const p = page(false);
  p.drive(true, false);
  p.wait.tell(p.hud);
  check("2. V4's runtime comes while the first grid waits: the page's car", p.shown() === GRID && p.says.every((h) => h === null));
  p.v4(3, 1, 39.9);
  check("2. ...and V4's once it reads the car", p.drive(false, true) === "3 km/h, gear 1, 39.9 kg", p.shown());
}
{
  const p = page(true);
  p.v4(291, 7, 36.5);
  p.drive(false, true);
  p.drive(true, false);
  // V4 lost in the wait, or the session over: nothing left to give back
  p.wait.tell(null);
  p.drive(false, true);
  check("2. V4 gone during the wait: none, and none after it", p.says[p.says.length - 1] === null);
}

// 3. The runtime itself is not touched
{
  const p = page(true);
  const clock = new V4LapClock({ lapLengthM: 5000, sectorStartsM: [1700, 3400] });
  let clocks = 0;
  let sources = 0;
  p.hud.setLapClock(clock);
  p.hud.setLapClock = () => void clocks++;
  p.hud.setSessionSource = () => void sources++;
  p.drive(true, false);
  p.drive(false, true);
  check("3. the lap clock and the session source stay as they are", p.says.length === 3 && clocks === 0 && sources === 0, `${p.says.length} ${clocks} ${sources}`);
}

// 4. The wiring
{
  const src = readFileSync(new URL("./drive-session.ts", import.meta.url), "utf8");
  check("4. asked in the driving frame, right after V4's HUD buffer was read", /v4Play\.frame\(v4Inputs, gridWaits \? 0 : dtSeconds, nowMs\);\s*v4HudWait\.frame\(gridWaits, v4Reads\(\)\);/.test(src));
  check("4. the page is told V4's runtime through it only", (src.match(/host\.onV4SabHud/g) ?? []).length === 1 && /new V4HudWait<SabHudRuntime>\(\(hud\) => host\.onV4SabHud\?\.\(hud\)\)/.test(src) && /v4HudWait\.tell\(hud\);/.test(src));
}

console.log(failures === 0 ? `\nAll ${checks} checks passed` : `\n${failures} of ${checks} checks FAILED`);
process.exitCode = failures === 0 ? 0 : 1;
