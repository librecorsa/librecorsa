/**
 * The DRS answer of the car a replay follows (playtest, Dec 2026: it was the player's own, whatever car was followed):
 *   npx tsx scripts/verify/verify-replay-focus-drs.ts
 *
 * `followedCarOvertakingRules` (replay-focus-rules.ts) is what drive-session.ts sets on the followed car's replay
 * telemetry each frame, and `carHasDrs` is what every HUD layout asks. The replay itself is not played here.
 */
import { followedCarOvertakingRules } from "../../src/lib/sim/replay-focus-rules";
import { carHasDrs, type OvertakingRules } from "../../src/lib/sim/overtaking-rules";
import { sanitizeReplayTelemetry } from "../../src/lib/sim/replay-buffer";
import type { CarTelemetry, VehicleModelId } from "../../src/types/f1";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};

/** The followed car's replay telemetry as the page builds it: the player's, sanitised, then the followed car's rules */
const followed = (player: { vehicle: VehicleModelId; rules: OvertakingRules | undefined; hasDrs: boolean }, vehicle: VehicleModelId | undefined) => {
  const live = { overtakingRules: player.rules, f12026: { hasDrs: player.hasDrs } } as unknown as CarTelemetry;
  const own = sanitizeReplayTelemetry(live);
  const focus = sanitizeReplayTelemetry(live);
  const inherited = carHasDrs(focus);
  focus.overtakingRules = followedCarOvertakingRules(vehicle, { vehicle: player.vehicle, rules: own.overtakingRules });
  return { inherited, has: carHasDrs(focus), rules: focus.overtakingRules };
};

const f1 = { vehicle: "f12026-car" as VehicleModelId, rules: "straight-mode-2026" as OvertakingRules, hasDrs: true };
const gt3 = { vehicle: "amg-gt3" as VehicleModelId, rules: undefined, hasDrs: false };

console.log("== The followed car's own flaps");
{
  const a = followed(f1, "amg-gt3");
  check("an F1 player following a GT3: no flaps (it inherited the player's before)", a.inherited && !a.has, `rules=${a.rules}`);
  const b = followed(gt3, "f12026-car");
  check("a GT3 player following a 2026 F1 car: Straight Mode (none before)", !b.inherited && b.has && b.rules === "straight-mode-2026", `rules=${b.rules}`);
  const c = followed(gt3, "lc26");
  check("... and following the LC26", c.has && c.rules === "straight-mode-2026", `rules=${c.rules}`);
  const d = followed(f1, "f1-2007");
  check("an F1 player following the 2007 F1 car: no DRS in its year", !d.has, `rules=${d.rules}`);
  const e = followed(f1, "lc-lmdh");
  check("an F1 player following a Hypercar: no flaps", !e.has, `rules=${e.rules}`);
}

console.log("\n== The same model, and a model not known");
{
  const same = followed(f1, "f12026-car");
  check("the player's own model keeps the player's answer", same.has && same.rules === "straight-mode-2026");
  const unknownF1 = followed(f1, undefined);
  const unknownGt = followed(gt3, undefined);
  check("no model in the car's packets: the player's answer stands", unknownF1.has && !unknownGt.has);
  const gtSame = followed(gt3, "amg-gt3");
  check("a GT3 following a GT3: none", !gtSame.has);
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nAll replay focus DRS checks passed");
