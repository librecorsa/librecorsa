/**
 * Headless checks for the overtaking aids by era (`src/lib/sim/overtaking-rules.ts`): the 1 s and lap rules, the car
 * ahead on the road (lapped cars included), Overtake Mode's grant, and the flaps (2026 Straight Mode in every zone and
 * on every other straight, rear-flap DRS by the detection point before).
 *
 *   npx tsx scripts/verify/verify-overtaking-rules.ts
 */
import "../lib/use-procedural-track";
import {
  carAheadOnRoad,
  crossedForward,
  DRS_REENABLE_AFTER_WET_LAPS,
  OVERTAKE_EXTRA_RECHARGE_J,
  OvertakeGrant,
  overtakeDetectionZone,
  overtakingRulesForSeason,
  WetDrsLockout,
  type OvertakingRaceControl,
} from '../../src/lib/sim/overtaking-rules';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { VehiclePhysics, type VehicleInputs } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import { anyCarById, BUILT_IN_CAR_IDS, carOvertakingRules, type CarId } from '../../src/lib/cars/car-registry';
import { getActiveTrackData, RWANDA_DRS_ZONES } from '../../src/lib/track-data';
import { inLapWindow, STRAIGHT_KINK_MIN_RADIUS_M, STRAIGHT_MAX_CURVATURE, STRAIGHT_MIN_M, straightModeWindows } from '../../src/lib/sim/straight-mode-zones';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { F1Physics2026 } from '../../src/lib/f1-physics-2026';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(58)} ${detail}`);
  if (!ok) failures.push(name);
};
const fmt = (v: number, d = 2) => v.toFixed(d);

// ---------------------------------------------------------------------------
console.log('== Rules by season');
// Every car the game has, listed or not: a copy without the hosted files lists none, and these are the registry's own
// data, so they hold whatever this copy lists
const GAME_CARS = [...BUILT_IN_CAR_IDS].map((id) => anyCarById(id as CarId)!).filter((c) => !c.preview);
const f1Cars = GAME_CARS.filter((c) => c.classId === 'f1');
const otherCars = GAME_CARS.filter((c) => c.classId !== 'f1');
check(
  'F1 cars race with their year\'s aids',
  f1Cars.length > 0 && f1Cars.every((c) => carOvertakingRules(c) === overtakingRulesForSeason(c.year)),
  f1Cars.map((c) => `${c.id}:${carOvertakingRules(c)}`).join(' ')
);
check(
  'GT3 and road cars get no aids, whatever their year',
  otherCars.some((c) => c.classId === 'gt3') &&
    otherCars.some((c) => c.classId === 'road') &&
    // a year that would give an F1 car DRS (the 2025 BMW), so the class is what rules it out
    otherCars.some((c) => overtakingRulesForSeason(c.year) !== 'none') &&
    otherCars.every((c) => carOvertakingRules(c) === undefined),
  otherCars.map((c) => `${c.id}:${c.year}`).join(' ')
);

// ---------------------------------------------------------------------------
console.log('\n== Car ahead on the road (1 km lap)');
{
  const L = 1000;
  // Me on lap 3 at 500 m; a car 200 m up the road on my lap, a lapped car 50 m up the road, the leader 980 m up the road
  const field = [
    { id: 'same', distM: 2700 },
    { id: 'lapped', distM: 1550 },
    { id: 'leader', distM: 3480 },
  ];
  const a = carAheadOnRoad(2500, field, L);
  check(
    'Lapped car directly ahead counts, timed a lap back',
    a?.car.id === 'lapped' && Math.abs(a.roadGapM - 50) < 1e-9 && Math.abs(a.passedHereAtDistM - 1500) < 1e-9,
    JSON.stringify(a && { id: a.car.id, gap: a.roadGapM, at: a.passedHereAtDistM })
  );
  const b = carAheadOnRoad(2500, [{ id: 'leader', distM: 3480 }], L);
  check(
    'A car a lap up is timed where it passed this point a lap later',
    b?.car.id === 'leader' && Math.abs(b.roadGapM - 980) < 1e-9 && Math.abs(b.passedHereAtDistM - 3480 + 980) < 1e-9,
    JSON.stringify(b && { gap: b.roadGapM, at: b.passedHereAtDistM })
  );
  check('Alone on track: none', carAheadOnRoad(2500, [], L) === null);
}

// ---------------------------------------------------------------------------
console.log('\n== Overtake Mode grant');
{
  const zones = [
    { id: 'A', detection: 0.3, start: 0.32, end: 0.4 },
    { id: 'B', detection: 0.9, start: 0.0, end: 0.1 },
  ];
  check('Detection point: the last one before the line', overtakeDetectionZone(zones)?.id === 'B');
  check('Crossing is forward and short (no teleports)', crossedForward(0.88, 0.91, 0.9) && !crossedForward(0.91, 0.88, 0.9) && !crossedForward(0.5, 0.95, 0.9));
  check('Crossing wraps at the line', crossedForward(0.99, 0.01, 0.0) && crossedForward(0.98, 0.02, 0.995));
  let earn = true;
  const race: OvertakingRaceControl = { racing: true, earnedAtDetection: () => earn };
  const g = new OvertakeGrant();
  check('Practice: free, no extra energy', g.available(null) && g.extraRechargeJ(null) === 0);
  check('Race: not before the detection point', !g.available(race) && g.extraRechargeJ(race) === 0);
  g.observe(0.5, 0.52, zones, race);
  check('Other zones\' detection points do not grant it', !g.available(race));
  g.observe(0.88, 0.91, zones, race);
  check('Earned within 1 s: override + 0.5 MJ for the lap', g.available(race) && g.extraRechargeJ(race) === OVERTAKE_EXTRA_RECHARGE_J);
  g.observe(0.3, 0.33, zones, race);
  check('Kept around the lap', g.available(race));
  earn = false;
  g.observe(0.895, 0.905, zones, race);
  check('Judged afresh next lap: lost when over 1 s', !g.available(race) && g.extraRechargeJ(race) === 0);
  let lockedEarn = true;
  const locked: OvertakingRaceControl = { racing: true, aidsLocked: true, earnedAtDetection: () => lockedEarn };
  const lg = new OvertakeGrant();
  lg.observe(0.88, 0.91, zones, locked);
  check('Yellow zone (aids locked): no Overtake Mode and no extra energy even when earned', !lg.available(locked) && lg.extraRechargeJ(locked) === 0);
  const unlocked: OvertakingRaceControl = { racing: true, aidsLocked: false, earnedAtDetection: () => lockedEarn };
  check('Out of the yellow: the earned override is back', lg.available(unlocked) && lg.extraRechargeJ(unlocked) === OVERTAKE_EXTRA_RECHARGE_J);
  lockedEarn = false;
  g.observe(0.895, 0.905, zones, { racing: false, earnedAtDetection: () => true });
  check('After the flag: free again', g.available({ racing: false, earnedAtDetection: () => false }));
}

// ---------------------------------------------------------------------------
console.log('\n== Flaps (f12026-car model, flat ground)');
const DT = 1 / 120;
const full: VehicleInputs = { throttle: 1, brake: 0, steer: 0 };
/** A car on a flat "lap" inside one long zone (detection at 0.05), DRS pressed at full throttle */
const flapRun = (opts: { flaps: 'front-rear' | 'rear'; gated: boolean; eligible: boolean; press: boolean; fitted?: boolean }) => {
  const car = new VehiclePhysics({
    ground: new FlatGroundQuery(0),
    airDensity: 1.06,
    drsZones: [{ id: 'Z', detection: 0.05, start: 0.06, end: 0.99 }],
    // Detection 50 m down the road, the zone from 100 m: inside it by the time DRS is pressed (~110 m)
    locateProgress: (_x, z) => 0.04 + z / 5000,
    drsEligibleAtDetection: () => opts.eligible,
  });
  car.drsFlaps = opts.flaps;
  car.drsGatedByDetection = opts.gated;
  car.drsFitted = opts.fitted ?? true;
  car.reset(0, 0, 0, 260 / 3.6);
  for (let t = 0; t < 1.5; t += DT) car.step(DT, full);
  if (opts.press) {
    car.step(DT, { ...full, drs: true });
  }
  for (let t = 0; t < 1.5; t += DT) car.step(DT, full);
  const v = car.speedMs;
  const front = (car.telemetry.downforceN * car.telemetry.AERO_BALANCE) / 100;
  return { open: car.drsOpen, cd: car.telemetry.dragN / (v * v), clFront: front / (v * v), clRear: (car.telemetry.downforceN - front) / (v * v) };
};
const shut = flapRun({ flaps: 'front-rear', gated: true, eligible: false, press: false });
const gatedNo = flapRun({ flaps: 'rear', gated: true, eligible: false, press: true });
const gatedYes = flapRun({ flaps: 'rear', gated: true, eligible: true, press: true });
const straight = flapRun({ flaps: 'front-rear', gated: false, eligible: false, press: true });
check('DRS (gated): shut when not earned at detection', !gatedNo.open);
check('DRS (gated): opens when earned', gatedYes.open);
check('Straight Mode (ungated): opens in the zone without the gap', straight.open);
check('No DRS fitted (pre-2011): never opens', !flapRun({ flaps: 'rear', gated: false, eligible: true, press: true, fitted: false }).open);
/** A car on a straight (the first 30 % of the lap) that is outside the circuit's one zone (60 to 70 %) */
const offZoneRun = (gated: boolean) => {
  const car = new VehiclePhysics({
    ground: new FlatGroundQuery(0),
    airDensity: 1.06,
    drsZones: [{ id: 'Z', detection: 0.5, start: 0.6, end: 0.7 }],
    straightZones: [{ start: 0, end: 0.3 }],
    locateProgress: (_x, z) => 0.04 + z / 5000,
    drsEligibleAtDetection: () => true,
  });
  car.drsFlaps = gated ? 'rear' : 'front-rear';
  car.drsGatedByDetection = gated;
  car.reset(0, 0, 0, 260 / 3.6);
  for (let t = 0; t < 1.5; t += DT) car.step(DT, full);
  car.step(DT, { ...full, drs: true });
  for (let t = 0; t < 1.5; t += DT) car.step(DT, full);
  return { open: car.drsOpen, zone: car.telemetry.drsZone };
};
const offZone = offZoneRun(false);
const offZoneGated = offZoneRun(true);
check('Straight Mode: opens on a straight outside the zones', offZone.open && offZone.zone);
check('DRS (gated): a straight outside the zones is no zone', !offZoneGated.open && !offZoneGated.zone);
const fullDrop = shut.cd - straight.cd;
const rearDrop = shut.cd - gatedYes.cd;
check(
  'Rear flap alone cuts less drag than both flaps',
  fullDrop > 0 && rearDrop > 0.3 * fullDrop && rearDrop < 0.9 * fullDrop,
  `CdA·q/v² drop: both ${fmt(fullDrop, 4)}, rear ${fmt(rearDrop, 4)} (${fmt((100 * rearDrop) / fullDrop, 0)} %)`
);
const frontFull = Math.abs(shut.clFront - straight.clFront);
const frontRear = Math.abs(shut.clFront - gatedYes.clFront);
check(
  'Rear flap alone leaves the front downforce (nearly) as it was',
  frontFull > 0 && frontRear < 0.4 * frontFull,
  `front ClA·q/v² change: both ${fmt(frontFull, 4)}, rear ${fmt(frontRear, 4)}`
);
check('Both drop the rear downforce', gatedYes.clRear < shut.clRear && straight.clRear < shut.clRear);

// ---------------------------------------------------------------------------
console.log('\n== The circuit\'s straights (2026 Straight Mode)');
{
  const track = getActiveTrackData();
  const lap = track.totalLengthM;
  const windows = straightModeWindows(track);
  const lengthOf = (w: { start: number; end: number }) => ((w.end - w.start + 1) % 1) * lap;
  const text = windows.map((w) => `${Math.round(w.start * lap)}-${Math.round(w.end * lap)}`).join(', ');
  check(`Each is ${STRAIGHT_MIN_M} m or longer`, windows.length > 0 && windows.every((w) => lengthOf(w) >= STRAIGHT_MIN_M), text);
  check(
    'None has a corner in it (a short gentle kink at most)',
    track.samples.every(
      (s) => Math.abs(s.curvature) <= 1 / STRAIGHT_KINK_MIN_RADIUS_M || !windows.some((w) => inLapWindow(s.s / lap, w.start, w.end))
    ) && STRAIGHT_KINK_MIN_RADIUS_M < 1 / STRAIGHT_MAX_CURVATURE
  );
  check(
    'The straights the circuit\'s own zones are on are among them',
    RWANDA_DRS_ZONES.length > 0 &&
      RWANDA_DRS_ZONES.every((z) => windows.some((w) => inLapWindow((z.start + ((z.end - z.start + 1) % 1) / 2) % 1, w.start, w.end))),
    RWANDA_DRS_ZONES.map((z) => `${Math.round(z.start * lap)}-${Math.round(z.end * lap)}`).join(', ')
  );
  check('Found once for a circuit', straightModeWindows(track) === windows);
}

// ---------------------------------------------------------------------------
console.log('\n== Car adapters (override = Overtake Mode on a 2026 car)');
{
  const track = getActiveTrackData();
  const notEarned: OvertakingRaceControl = { racing: true, earnedAtDetection: () => false };
  const sim = new F12026CarSim(track, null);
  sim.setOvertakingRules('straight-mode-2026');
  sim.raceControl = notEarned;
  sim.step(1 / 60, { throttle: 1 });
  check('2026 in a race, not earned: override locked', !sim.activateBoostOverride() && sim.telemetry.overtakeAvailable === false);
  sim.step(1 / 60, { throttle: 1, manualOverride: true });
  check('2026: holding the override does nothing until earned', !sim.telemetry.manualOverrideActive);
  sim.raceControl = null;
  sim.step(1 / 60, { throttle: 1 });
  check('2026 in practice: override free', sim.activateBoostOverride() && sim.telemetry.overtakeAvailable === true);
  const old = new F12026CarSim(track, null);
  old.setOvertakingRules('drs-rear');
  old.raceControl = notEarned;
  check('Pre-2026 car: its boost is not Overtake Mode, stays free', old.activateBoostOverride());
  const vintage = new F12026CarSim(track, null);
  vintage.setOvertakingRules('none');
  vintage.step(1 / 60, { throttle: 1, toggleXMode: true });
  check(
    'Pre-2011 car: no DRS at all, no race rules',
    vintage.overtakingRules === undefined && vintage.telemetry.f12026?.hasDrs === false && vintage.telemetry.overtakingRules === 'none' && vintage.createAiPeerCar().telemetry.f12026?.hasDrs === false
  );
  const peer = old.createAiPeerCar();
  check('AI cars get the player car\'s era', peer.overtakingRules === 'drs-rear' && old.overtakingRules === 'drs-rear');
  const legacy = new F1Physics2026(track);
  legacy.raceControl = notEarned;
  legacy.step(1 / 60, { throttle: 1 });
  check('F1 2026 Prototype in a race, not earned: override locked', !legacy.activateBoostOverride() && legacy.telemetry.overtakeAvailable === false);
  legacy.raceControl = null;
  check('F1 2026 Prototype in practice: override free', legacy.activateBoostOverride());
}

// ---------------------------------------------------------------------------
console.log('\n== Shared detection line across consecutive DRS zones');
{
  let progress = 0.08;
  const sharedZones = [
    { id: 'ZONE_1', detection: 0.1, start: 0.15, end: 0.25 },
    { id: 'ZONE_2', detection: 0.1, start: 0.3, end: 0.4 },
  ];
  const v = new VehiclePhysics({
    ground: new FlatGroundQuery(0),
    airDensity: 1.06,
    locateProgress: () => progress,
    drsZones: sharedZones,
    drsEligibleAtDetection: () => true,
  });
  v.drsFlaps = 'rear';
  v.drsGatedByDetection = true;
  v.reset(0, 0, 0, 220 / 3.6);
  const stepAt = (p: number, drs = false) => {
    progress = p;
    v.step(DT, { ...full, drs });
  };
  // Prime trackProgress before detection, then cross the shared detection line at 0.10
  stepAt(0.09);
  stepAt(0.11);
  // Enter Zone 1: armed and opens
  stepAt(0.18, true);
  const z1Open = v.telemetry.drsAvailable && v.drsOpen;
  // Leave Zone 1 into the gap between Zone 1 and Zone 2
  stepAt(0.27);
  // Enter Zone 2: must STILL be armed from the shared detection point
  stepAt(0.33, true);
  const z2Open = v.telemetry.drsAvailable && v.drsOpen;
  // Leave Zone 2 and re-enter Zone 2 without crossing detection again: eligibility spent
  stepAt(0.42);
  stepAt(0.35, true);
  const z2Spent = !v.telemetry.drsAvailable && !v.drsOpen;
  check('Shared detection line arms both Zone 1 and Zone 2', z1Open && z2Open && z2Spent, `z1=${z1Open} z2=${z2Open} spent=${z2Spent}`);
}

// ---------------------------------------------------------------------------
console.log('\n== Wet-to-dry 2-lap DRS re-enable lockout');
{
  const lockout = new WetDrsLockout();
  check('Starts unlocked in dry conditions', !lockout.locked && lockout.update(true, 3) === null);
  const wetEv = lockout.update(false, 4);
  check('Locks and announces on dry -> wet', lockout.locked && wetEv?.kind === 'disabled_wet');
  check('Stays locked silently while wet', lockout.locked && lockout.update(false, 5) === null);
  const dryEv = lockout.update(true, 5);
  check(
    `Announces ${DRS_REENABLE_AFTER_WET_LAPS}-lap countdown when track dries`,
    lockout.locked && dryEv?.kind === 'reenable_countdown' && dryEv.laps === DRS_REENABLE_AFTER_WET_LAPS
  );
  check('Still locked 1 leader lap later', lockout.locked && lockout.update(true, 6) === null);
  const rainBack = lockout.update(false, 6);
  check('Rain returning mid-countdown re-locks immediately', lockout.locked && rainBack?.kind === 'disabled_wet');
  const dryAgain = lockout.update(true, 7);
  check('Fresh 2-lap countdown starts from lap 7', lockout.locked && dryAgain?.kind === 'reenable_countdown' && lockout.targetLeaderLap === 9);
  check('Locked on lap 8', lockout.locked && lockout.update(true, 8) === null);
  const enabledEv = lockout.update(true, 9);
  check('Unlocks and announces once 2 dry leader laps complete', !lockout.locked && enabledEv?.kind === 'enabled');
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(', ')}` : '\nAll overtaking-rules checks passed.');
process.exit(failures.length ? 1 : 0);
