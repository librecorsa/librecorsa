/**
 * A pit repair in an online race with room damage on (playtest, Dec 2026: a car put out stayed dead after its stop):
 *   npx tsx scripts/verify/verify-online-repair.ts
 *
 * `repairPlayerDamage` (player-damage.ts) is what the crew's repair runs in drive-session.ts (`repairCar`): the
 * online race's own `CarDamage` has to be as new after it, or `PlayerDamageFeed` hands the old damage back to the car
 * on the next frame. The page's wiring of it (the pit stop calling `repairCar`) is not driven here.
 */
import { CarDamage, type CarDamageEffects } from "../../src/lib/sim/car-damage";
import { PlayerDamageFeed, repairPlayerDamage } from "../../src/lib/sim/player-damage";
import { MultiplayerRace } from "../../src/lib/sim/race-session";
import type { RaceStartInfo } from "../../src/lib/sim/multiplayer-sync";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

const roster = [
  { peerId: "me", name: "Me", code: "MEE", color: "#00ff00" },
  { peerId: "p1", name: "Other", code: "OTH", color: "#ff0000" },
];
const start = (damage: "off" | "reduced" | "full"): RaceStartInfo => ({
  id: "mp-repair",
  lightsStartHostMs: 10_000,
  holdMs: 0,
  laps: 5,
  collisions: "on",
  carClass: "hypercar",
  trackId: "flat",
  grid: ["me", "p1"],
  rules: { damage },
} as unknown as RaceStartInfo);

/** A car as the feed sees it: what it was last handed, and its newest barrier impact */
const fakeCar = () => {
  const car = {
    handed: undefined as Readonly<CarDamageEffects> | null | undefined,
    hands: 0,
    telemetry: { f12026: undefined as { wallImpact?: { atMs: number; speedMs: number; localX?: number; localZ?: number } } | undefined },
    setDamageEffects(e: Readonly<CarDamageEffects> | null) {
      car.handed = e;
      car.hands++;
    },
  };
  return car;
};

console.log("== An online race's damage, a terminal hit, then the crew's repair");
{
  const race = new MultiplayerRace(start("full"), 4000, "me", roster[0], roster, { pitLane: true });
  const damage = race.damage;
  check("room damage on: the race has a damage model", damage !== null);
  if (damage) {
    const car = fakeCar();
    const feed = new PlayerDamageFeed();
    feed.restart(car.telemetry as never);
    // 40 m/s into a wall, nose first: past the terminal speed at any level
    car.telemetry.f12026 = { wallImpact: { atMs: 1000, speedMs: 40, localX: 0, localZ: 2.5 } };
    const report = feed.update(damage, car as never);
    check("a 144 km/h barrier hit puts the car out", report?.terminal === true && damage.terminal && car.handed?.powerMult === 0, `power x${car.handed?.powerMult}`);
    const racing = race.frame(60_000);
    check("the race's status says so", race.status(racing, 0).damage?.terminal === true);

    // The stop: what `repairCar` does (the practice damage, pristine online, goes through it too)
    const practice = new CarDamage("off");
    repairPlayerDamage(car as never, feed, [practice, race.damage]);
    check("the repair leaves the online race's damage as new", damage.pristine && !damage.terminal && damage.terminalReason === null);
    check("the car drops the damage at once", car.handed === null);
    // The next frames, as drive-session.ts feeds them (`damageFeed.update(mpRace.damage, physics)`)
    for (let i = 0; i < 3; i++) feed.update(damage, car as never);
    check("the next frames do not hand the old damage back", car.handed === null && damage.effects().powerMult === 1, `power x${damage.effects().powerMult}`);
    check("the race's status shows no damage", race.status(race.frame(61_000), 0).damage === undefined);
    // The hit before the stop is not counted again, a new one is
    car.telemetry.f12026 = { wallImpact: { atMs: 5000, speedMs: 10, localX: 0, localZ: 2.5 } };
    const again = feed.update(damage, car as never);
    check("a new hit after the stop still damages the car", again !== null && !damage.pristine && !damage.terminal);
  }
}

console.log("\n== What the page did before: the car's effects cleared, the race's damage left as it was");
{
  const damage = new CarDamage("full");
  const car = fakeCar();
  const feed = new PlayerDamageFeed();
  feed.restart(car.telemetry as never);
  car.telemetry.f12026 = { wallImpact: { atMs: 1000, speedMs: 40, localX: 0, localZ: 2.5 } };
  feed.update(damage, car as never);
  car.setDamageEffects(null);
  feed.restart(car.telemetry as never);
  feed.update(damage, car as never);
  check("(the bug) without the reset the next frame puts the car out again", car.handed?.powerMult === 0);
}

console.log("\n== Room damage off, and no race");
{
  const race = new MultiplayerRace(start("off"), 4000, "me", roster[0], roster);
  check("room damage off: no damage model", race.damage === null);
  const car = fakeCar();
  const feed = new PlayerDamageFeed();
  const practice = new CarDamage("full");
  practice.registerImpact({ localX: 0, localZ: 2.5, speedMs: 12, source: "wall" });
  repairPlayerDamage(car as never, feed, [practice, race.damage, undefined]);
  check("a repair with no online damage repairs the practice damage and nothing else", practice.pristine && car.handed === null && car.hands === 1);
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nAll online repair checks passed");
