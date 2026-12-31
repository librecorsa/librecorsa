/**
 * The assisted launch's own limiter at a rolling start, online and in an AI race (playtest, Dec 2026: players at a
 * room's rolling start were penalised at once for a limit nothing held them to):
 *   npx tsx scripts/verify/verify-rolling-auto-limiter.ts
 *
 * `launchAssisted` and `rollingAutoLimiterMs` (race-start.ts) are the rule drive-session.ts runs each frame; here the
 * rule runs a real car through a `MultiplayerRace`'s rolling formation on a flat road the way the page does (the
 * formation's pace from the race's status, the limiter on the car, the speed watch on its speed). The page's own
 * wiring (drive-session.ts) and the HUD's "Hold 80 km/h" strip are not driven here.
 */
import { createFlatTestTrack } from "../lib/flat-track";
import { vehicleModelSpec } from "../../src/lib/cars/vehicle-models";
import { startLaunch } from "../../src/lib/sim/start-reminder";
import { launchAssisted, rollingAutoLimiterMs, rollingStartLimitMs, RollingStartSpeedWatch } from "../../src/lib/sim/race-start";
import type { PitLaneModel } from "../../src/lib/sim/pit/pit-lane";
import { MultiplayerRace } from "../../src/lib/sim/race-session";
import type { RaceStartInfo } from "../../src/lib/sim/multiplayer-sync";
import type { VehicleModelId } from "../../src/types/f1";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};

console.log("== Which launch is assisted");
{
  check("automatic gearbox: always assisted", launchAssisted({ autoGearbox: true, ownLaunch: "manual", roomManualStart: true }));
  check("manual gearbox, own launch assisted, no room setting (a scheduled race)", launchAssisted({ autoGearbox: false, ownLaunch: "assisted" }));
  check("manual gearbox, own launch manual, no room setting: not assisted", !launchAssisted({ autoGearbox: false, ownLaunch: "manual" }));
  check("the room's Launch setting decides over the player's own", launchAssisted({ autoGearbox: false, ownLaunch: "manual", roomManualStart: false }) && !launchAssisted({ autoGearbox: false, ownLaunch: "assisted", roomManualStart: true }));
  // (the on-screen controls have nothing to hold as the clutch)
  check("touch controls: always assisted, whatever the player's or the room's Launch says", launchAssisted({ autoGearbox: false, touch: true, ownLaunch: "manual" }) && launchAssisted({ autoGearbox: false, touch: true, ownLaunch: "manual", roomManualStart: true }));
  const own = { autoGearbox: false, ownLaunch: "manual" } as const;
  check("... and on the grid no manual start's hold or tip, back with a controller; a rolling start stays one", startLaunch({ ...own, touch: true }) === "assisted" && startLaunch({ ...own, touch: true, manualStart: true }) === "assisted" && startLaunch({ ...own, touch: false }) === "manual" && startLaunch({ ...own, touch: true, startType: "rolling" }) === "rolling");
}

console.log("\n== The limiter's rule");
{
  const pace = rollingStartLimitMs(80);
  check("assisted, in the formation: the formation's pace", rollingAutoLimiterMs({ paceMs: pace, assisted: true, autopilot: false }) === pace);
  check("manual launch: none (the driver's own speed, or the Pit limiter key)", rollingAutoLimiterMs({ paceMs: pace, assisted: false, autopilot: false }) === undefined);
  check("no formation (a standing start, after the green, the pit lane): none", rollingAutoLimiterMs({ paceMs: undefined, assisted: true, autopilot: false }) === undefined && rollingAutoLimiterMs({ paceMs: 0, assisted: true, autopilot: false }) === undefined);
  check("the autopilot's car: none", rollingAutoLimiterMs({ paceMs: pace, assisted: true, autopilot: true }) === undefined);
}

console.log("\n== A room's rolling start, full throttle from the spawn to past the line");
const DT = 1 / 120;
const L = 4000;
const roster = [
  { peerId: "me", name: "Me", code: "MEE", color: "#00ff00" },
  { peerId: "p2", name: "Two", code: "TWO", color: "#ff0000" },
];
const run = (carId: VehicleModelId, limitKmh: 60 | 80, assisted: boolean) => {
  const track = Object.assign(createFlatTestTrack(L, 400), { pitLane: { limitKmh } as unknown as PitLaneModel });
  const car = vehicleModelSpec(carId).createSim(track, null);
  car.autoGearbox = true;
  const start: RaceStartInfo = {
    id: `roll-${carId}-${limitKmh}-${assisted}`,
    lightsStartHostMs: 10_000,
    holdMs: 0,
    laps: 3,
    collisions: "protected",
    carClass: "any",
    trackId: "flat",
    grid: ["me", "p2"],
    startType: "rolling",
    manualStart: !assisted,
  } as unknown as RaceStartInfo;
  const race = new MultiplayerRace(start, L, "me", roster[0], roster);
  // As the page puts the car on a room's rolling grid (LibreCorsaSimulator.tsx `startMpRace`)
  car.resetToStartGrid(true, race.gridSlot, start.grid.length, true);
  race.lapClock.reset(car.sMeters);
  race.startRollingFormation(car.vxMs, limitKmh);
  const watch = new RollingStartSpeedWatch();
  let paceMs: number | undefined;
  let maxFormationKmh = 0;
  let penalties = 0;
  let green = false;
  let limiterShown = true;
  let kmhAfterGreen = 0;
  let greenAtS = -1;
  for (let i = 0; i < 120 * 40; i++) {
    const hostMs = 10_000 + i * DT * 1000;
    const frame = race.frame(hostMs);
    // The frame's limiter, from the status of the frame before (drive-session.ts)
    const limiter = rollingAutoLimiterMs({ paceMs, assisted: launchAssisted({ autoGearbox: false, ownLaunch: "manual", roomManualStart: start.manualStart }), autopilot: false });
    car.speedLimiterMs = limiter;
    car.step(DT, { throttle: 1, brake: 0 });
    if (frame.phase === "racing") race.lapClock.update(car.sMeters, frame.raceTimeS, 3, false);
    const status = race.status(frame, car.vxMs);
    const rf = status.phase === "racing" ? status.rollingFormation : undefined;
    if (rf) {
      maxFormationKmh = Math.max(maxFormationKmh, car.vxMs * 3.6);
      if (assisted && i > 0 && limiter === undefined) limiterShown = false;
    }
    if (watch.update(DT, Boolean(rf), car.vxMs * 3.6, rf?.paceMs ?? 0, status.phase === "racing") === "penalty") penalties++;
    if (!rf && paceMs !== undefined && !green) {
      green = true;
      greenAtS = i * DT;
    }
    paceMs = rf?.paceMs;
    if (green && i * DT >= greenAtS + 3) {
      kmhAfterGreen = car.vxMs * 3.6;
      break;
    }
  }
  return { maxFormationKmh, penalties, penaltyS: watch.penaltyS, green, kmhAfterGreen, limiterShown, limiterAfterGreen: car.speedLimiterMs };
};
for (const carId of ["amg-gt3", "lc-lmdh", "f12026-car"] as VehicleModelId[]) {
  for (const limitKmh of [60, 80] as const) {
    const a = run(carId, limitKmh, true);
    check(
      `${carId} @ ${limitKmh}: assisted, foot flat: held at the limit, no penalty, let go at the green`,
      a.green && a.penalties === 0 && a.penaltyS === 0 && a.maxFormationKmh <= limitKmh + 0.6 && a.maxFormationKmh >= limitKmh - 6 && a.limiterShown && a.kmhAfterGreen > limitKmh + 15,
      `max ${a.maxFormationKmh.toFixed(1)} km/h, +${a.penaltyS} s, ${a.kmhAfterGreen.toFixed(0)} km/h 3 s after green`,
    );
  }
  const m = run(carId, 80, false);
  check(
    `${carId} @ 80: manual launch, foot flat: nothing holds the car, and the speeding is still penalised`,
    m.maxFormationKmh > 90 && m.penaltyS >= 5,
    `max ${m.maxFormationKmh.toFixed(1)} km/h, +${m.penaltyS} s`,
  );
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nAll rolling auto limiter checks passed");
