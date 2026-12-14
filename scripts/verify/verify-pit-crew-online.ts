/**
 * The pit crew and the painted box in scheduled online races (playtest, Dec 2026: no repair and no box marker in the
 * 15-minute races, and players with a broken car drove straight through the lane):
 *   npx tsx scripts/verify/verify-pit-crew-online.ts
 *
 * - `pitBoxShown` (pit-stop.ts) is the painted box's rule (pit-box-visual.ts): shown with damage to repair, not only
 *   after a box request.
 * - A stop with the crew on repairs an online race's damage (`PitStopManager` and `repairPlayerDamage`, as
 *   drive-session.ts's `servicePitStop` runs them); with the crew off, as the page had it in a scheduled race over
 *   laps, nothing happens in the box.
 * - drive-session.ts no longer switches the crew off for a scheduled race (read from its source: the page's frame loop
 *   is not run here).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PlayerDamageFeed, repairPlayerDamage } from "../../src/lib/sim/player-damage";
import { pitBoxShown, PitStopManager, repairS } from "../../src/lib/sim/pit/pit-stop";
import type { PitLaneModel } from "../../src/lib/sim/pit/pit-lane";
import { MultiplayerRace } from "../../src/lib/sim/race-session";
import type { RaceStartInfo } from "../../src/lib/sim/multiplayer-sync";
import type { PitTelemetry } from "../../src/types/f1";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(80)} ${detail}`);
  if (!ok) failures.push(name);
};

console.log("== The painted box");
{
  const pit = (over: Partial<Pick<PitTelemetry, "phase" | "damage">> & { boxRequested?: boolean }) => ({
    phase: over.phase ?? ("track" as const),
    damage: over.damage ?? 0,
    strategy: { nextCompound: "soft" as const, repairDamage: true, boxRequested: over.boxRequested ?? false },
  });
  check("an undamaged car on the track, no stop called: not shown", !pitBoxShown(pit({}), true));
  check("the stop called: shown", pitBoxShown(pit({ boxRequested: true }), true));
  check("in the lane: shown", pitBoxShown(pit({ phase: "lane" }), true));
  check("damage worth a repair (20 %), no stop called: shown", pitBoxShown(pit({ damage: 0.2 }), true));
  check("a puncture alone (25 % overall): shown", pitBoxShown(pit({ damage: 0.25 }), true));
  check("a car put out (100 %): shown", pitBoxShown(pit({ damage: 1 }), true));
  check("a scratch under the crew's 3 %: not shown", !pitBoxShown(pit({ damage: 0.02 }), true) && repairS(0.02, 0) === 0);
  check("a session without a crew, or no pit telemetry: not shown", !pitBoxShown(pit({ damage: 1, boxRequested: true }), false) && !pitBoxShown(undefined, true));
}

console.log("\n== A stop in a scheduled race over laps, the car damaged");
const lane = {
  limitKmh: 80,
  boxes: [{ index: 0, laneM: 120, offsetM: 3, x: 0, y: 0, z: 0, yawRad: 0 }],
  besideLap: () => false,
  toEntryM: () => 0,
  entrySide: 1,
  trackSAt: () => 0,
} as unknown as PitLaneModel;
const roster = [
  { peerId: "me", name: "Me", code: "MEE", color: "#00ff00" },
  { peerId: "p1", name: "Other", code: "OTH", color: "#ff0000" },
];
// A race over laps (no `raceMinutes`): the kind the page gave no crew
const start = { id: "sched", lightsStartHostMs: 0, holdMs: 0, laps: 8, collisions: "protected", carClass: "gt3", trackId: "flat", grid: ["me", "p1"], rules: { damage: "full" } } as unknown as RaceStartInfo;
const stop = (crew: boolean) => {
  const race = new MultiplayerRace(start, 4000, "me", roster[0], roster, { pitLane: true });
  const damage = race.damage!;
  damage.registerImpact({ localX: 0, localZ: 2.5, speedMs: 14, source: "wall" });
  const before = damage.overall;
  const car = { handed: undefined as unknown, telemetry: { f12026: undefined }, setDamageEffects(e: unknown) { car.handed = e; } };
  const feed = new PlayerDamageFeed();
  feed.update(damage, car as never);
  const pit = new PitStopManager(lane, "soft");
  pit.enabled = crew;
  let serviced = false;
  let boxSeen = false;
  let telemetry: PitTelemetry | null = null;
  // Stopped in its own box for 20 s
  for (let i = 0; i < 60 * 20; i++) {
    const step = pit.update({ dtS: 1 / 60, lane: { laneM: 120, offsetM: 3, inLimitZone: true }, trackS: 0, speedMs: 0, damage: damage.overall, punctures: 0, canService: true });
    telemetry = step.telemetry;
    if (pitBoxShown(crew ? step.telemetry : undefined, crew)) boxSeen = true;
    if (step.serviced) {
      serviced = true;
      if (step.serviced.repair) repairPlayerDamage(car as never, feed, [race.damage]);
    }
  }
  return { before, after: damage.overall, pristine: damage.pristine, serviced, boxSeen, stops: telemetry?.stopsMade ?? 0, handed: car.handed };
};
{
  const on = stop(true);
  check("with the crew: the stop is made and the online race's damage repaired", on.serviced && on.pristine && on.handed === null && on.stops === 1, `${(on.before * 100).toFixed(0)} % -> ${(on.after * 100).toFixed(0)} %`);
  check("... and the box was painted for it", on.boxSeen);
  const off = stop(false);
  check("(what it was) with the crew off: 20 s in the box, nothing repaired, no box", !off.serviced && !off.pristine && !off.boxSeen && off.stops === 0, `${(off.before * 100).toFixed(0)} % -> ${(off.after * 100).toFixed(0)} %`);
}

console.log("\n== The page's switch");
{
  const src = readFileSync(join(__dirname, "../../src/lib/drive-session.ts"), "utf8");
  const sets = src.match(/pitStop\.enabled\s*=[^;]*;/g) ?? [];
  check("drive-session.ts sets the crew on in one place", sets.length === 1, sets.join(" | "));
  check("... and not by the kind of online race", sets.every((s) => !/inScheduledRace|raceMinutes|mpRace/.test(s)), sets.join(" | "));
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nAll online pit crew checks passed");
