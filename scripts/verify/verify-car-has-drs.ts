/**
 * Checks the one test every HUD layout uses for "this car has DRS / active aero" (`carHasDrs`,
 * src/lib/sim/overtaking-rules.ts): true only for a car whose flaps open under the rules it runs to. A car with the
 * 6-DOF channels says so itself (`f12026.hasDrs`); one without them (the classic engine, replay telemetry) is read by
 * its rules, which a car without flaps does not publish. Replay telemetry drops the channels and keeps the answer; the
 * steering-wheel screen and the touch controls read the same test; and no layout tests the channel flag on its own.
 * Run: npx tsx scripts/verify/verify-car-has-drs.ts
 */
import { readFileSync } from "node:fs";
import type { CarTelemetry, F12026Channels } from "../../src/types/f1";
import { carHasDrs, type OvertakingRules } from "../../src/lib/sim/overtaking-rules";
import { sanitizeReplayTelemetry } from "../../src/lib/sim/replay-buffer";
import { steeringAeroBanner } from "../../src/lib/render/steering-display-state";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}`);
}

const channels = (hasDrs: boolean) => ({ hasDrs, hasErs: false, drsAvailable: false, drsQueued: false, CHANGED_DRS_OPEN: false }) as unknown as F12026Channels;
const car = (rules: OvertakingRules | undefined, ch?: F12026Channels) =>
  ({ overtakingRules: rules, f12026: ch, activeAeroMode: "Z_MODE" }) as unknown as CarTelemetry;

console.log("carHasDrs");
{
  check("a DRS car on rear-flap rules", carHasDrs(car("drs-rear", channels(true))));
  check("a 2026 car on Straight Mode", carHasDrs(car("straight-mode-2026", channels(true))));
  check("a DRS car run to pre-2011 rules: none", !carHasDrs(car("none", channels(false))) && !carHasDrs(car("none", channels(true))));
  check("a road or GT car (channels, no flaps, no rules published): none", !carHasDrs(car(undefined, channels(false))));
  check("…even with rules on its telemetry", !carHasDrs(car("drs-rear", channels(false))));
  check("the classic engine (no channels, 2026 rules): it has them", carHasDrs(car("straight-mode-2026")));
  check("no channels and no rules (a road car's replay telemetry): none", !carHasDrs(car(undefined)));
  check("no channels, rules none: none", !carHasDrs(car("none")));
}

console.log("replay telemetry");
{
  const replay = (rules: OvertakingRules | undefined, ch?: F12026Channels) => sanitizeReplayTelemetry(car(rules, ch));
  const drs = replay("drs-rear", channels(true));
  check("the channels are dropped", drs.f12026 === undefined);
  check("a DRS car still has DRS in its replay", carHasDrs(drs) && drs.overtakingRules === "drs-rear");
  check("a 2026 car too", carHasDrs(replay("straight-mode-2026", channels(true))));
  check("a road car never does", !carHasDrs(replay(undefined, channels(false))));
  check("…whatever rules its telemetry carried", !carHasDrs(replay("drs-rear", channels(false))) && replay("drs-rear", channels(false)).overtakingRules === undefined);
  check("the classic engine's replay keeps its flaps", carHasDrs(replay("straight-mode-2026")));
}

console.log("the steering-wheel screen");
{
  check("a DRS car: its pill", steeringAeroBanner(car("drs-rear", channels(true)))?.label === "DRS");
  check("a road car: no pill", steeringAeroBanner(car(undefined, channels(false))) === null);
  check("a road car in a replay (no channels, no rules): no pill", steeringAeroBanner(sanitizeReplayTelemetry(car(undefined, channels(false)))) === null);
  check("a DRS car in a replay: its pill", steeringAeroBanner(sanitizeReplayTelemetry(car("drs-rear", channels(true))))?.label === "DRS");
}

console.log("every layout asks the same question");
{
  const files = [
    "src/components/F1TelemetryHud.tsx",
    "src/lib/render/steering-display-state.ts",
    ...["BladeHud", "TracksideHud", "RacingLineHud", "RaceVisionHud", "F1LikeHud", "PitWallHud", "PitWallPages", "EnduranceDial", "GtSimCluster", "IrDashiesHud", "TinyPedalHud"].map(
      (n) => `src/components/hud/styles/${n}.tsx`,
    ),
  ];
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    const own = /(f12026|channels)(\?\.|\.)hasDrs/.test(src);
    check(`${file.split("/").pop()}: carHasDrs, not the channel flag by itself`, src.includes("carHasDrs(") && !own);
  }
}

console.log(`\n${passed} checks passed`);
