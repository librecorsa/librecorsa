/**
 * Headless checks of the readings the third-party HUD layouts share (src/components/hud/third-party-data.ts and the
 * rev lights in styles/third-party-parts.tsx): the cars around the player on the road and their gaps across the start
 * line, a short leaderboard that keeps the leader and the player, the session best, ideal and predicted laps, the fuel's
 * laps, a completed lap's sectors, the session clock's spelling, and rev lights that match the wheel's.
 *
 *   npx tsx scripts/verify/verify-third-party-hud.ts
 */
import type { CarTelemetry, RaceStandingEntry } from '../../src/types/f1';
import {
  completedLap,
  evaluateRadar,
  idealLapMs,
  leaderboardWindow,
  predictedLapMs,
  relativeCars,
  sessionBestLapMs,
  wrapLap,
} from '../../src/components/hud/third-party-data';
import { revLights } from '../../src/components/hud/styles/third-party-parts';
import {
  tinyPedalDeltaBar,
  tinyPedalFuelSummary,
  tinyPedalWheelTelemetry,
} from '../../src/components/hud/styles/tinypedal-data';
import { revLeds } from '../../src/lib/sim/rev-range';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(66)} ${detail}`);
  if (!ok) failures.push(name);
};
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

// ---- A small race: a 5 km lap, the player 4th of six

const L = 5000;
const entry = (code: string, s: number, raceDist: number, extra: Partial<RaceStandingEntry> = {}): RaceStandingEntry => ({
  driverCode: code,
  teamColorHex: '#ffffff',
  isPlayer: false,
  lap: Math.floor(raceDist / L) + 1,
  gapToLeaderS: 0,
  trackS: s,
  raceDistM: raceDist,
  ...extra,
});
const standings: RaceStandingEntry[] = [
  entry('AAA', 4900, 4 * L + 4900, { gapToLeaderS: 0, bestLapMs: 92_000 }),
  // 300 m ahead of the player, across the start line from them
  entry('BBB', 100, 4 * L + 5100, { gapToLeaderS: 3, bestLapMs: 91_500 }),
  entry('CCC', 4950, 3 * L + 4950, { gapToLeaderS: 6 }),
  entry('YOU', 4800, 3 * L + 4800, { isPlayer: true, gapToLeaderS: 8, bestLapMs: 93_000 }),
  // 100 m behind the player on the road, a lap down
  entry('DDD', 4700, 2 * L + 4700, { gapToLeaderS: 40 }),
  entry('EEE', 2000, 3 * L + 2000, { gapToLeaderS: 50, retired: true }),
];
const t = {
  bestLapTimeMs: 100_000,
  lastLapTimeMs: 101_000,
  race: { standings },
} as unknown as CarTelemetry;

check('wrapLap takes the short way across the line', wrapLap(4900, L) === -100 && wrapLap(-4900, L) === 100 && wrapLap(200, L) === 200);

const rel = relativeCars(t, L, 3);
const codes = rel.map((r) => r.entry.driverCode);
check('relative: ahead first, the player between, behind last', codes.indexOf('YOU') > 0 && codes.indexOf('YOU') < codes.length - 1, codes.join(' '));
check('relative: a retired car is left out', !codes.includes('EEE'));
const bbb = rel.find((r) => r.entry.driverCode === 'BBB');
check('relative: a car across the start line is 300 m ahead', Boolean(bbb && near(bbb.gapS, (300 / L) * 100)), bbb?.gapS.toFixed(2));
check('relative: ...and a lap up on the player', bbb?.lapsAhead === 1, String(bbb?.lapsAhead));
const ddd = rel.find((r) => r.entry.driverCode === 'DDD');
check('relative: a car 100 m behind is behind, a lap down', Boolean(ddd && near(ddd.gapS, (-100 / L) * 100) && ddd.lapsAhead === -1), `${ddd?.gapS.toFixed(2)} / ${ddd?.lapsAhead}`);
check('relative: gaps fall from ahead to behind', rel.every((r, i) => i === 0 || r.gapS <= rel[i - 1].gapS));
check('relative: the player reads 0', rel.find((r) => r.entry.isPlayer)?.gapS === 0);
check('relative: at most perSide each way', relativeCars(t, L, 1).length === 3);
check('relative: nothing outside a race', relativeCars({ ...t, race: undefined } as CarTelemetry, L).length === 0);
// Without track positions, the running order's gaps
const noTrack = { ...t, race: { standings: standings.map(({ trackS: _s, raceDistM: _d, ...e }) => e) } } as unknown as CarTelemetry;
const relOrder = relativeCars(noTrack, L, 2);
check('relative: falls back to the running order', relOrder.find((r) => r.entry.driverCode === 'CCC')?.gapS === 2);

// ---- Short leaderboards

const field = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, isPlayer: i === 13 }));
const win = leaderboardWindow(field, 8);
check('leaderboard: as many rows as asked', win.length === 8);
check('leaderboard: the leader stays on top', win[0].id === 1);
check('leaderboard: the player stays in view', win.some((e) => e.isPlayer));
check('leaderboard: the rows run in order', win.slice(1).every((e, i, a) => i === 0 || e.id === a[i - 1].id + 1));
const last = leaderboardWindow(field.map((e, i) => ({ ...e, isPlayer: i === 19 })), 8);
check('leaderboard: the last car shows at the bottom', last[last.length - 1].id === 20 && last.length === 8);
const first = leaderboardWindow(field.map((e, i) => ({ ...e, isPlayer: i === 0 })), 8);
check('leaderboard: the leader as player shows the top eight', first.map((e) => e.id).join() === '1,2,3,4,5,6,7,8');
check('leaderboard: a field that fits shows whole', leaderboardWindow(field.slice(0, 6), 8).length === 6);

// ---- Laps

check('session best: the fastest anyone set', sessionBestLapMs(t) === 91_500);
check('session best: the player\'s own outside a race', sessionBestLapMs({ bestLapTimeMs: 99_000 }) === 99_000);
check('session best: none before a lap', sessionBestLapMs({ bestLapTimeMs: null }) === null);
check('ideal lap: the best sectors added', idealLapMs({ bestSectorTimesMs: [30_000, 31_000, 32_000] }) === 93_000);
check('ideal lap: none until every sector has a best', idealLapMs({ bestSectorTimesMs: [30_000, null, 32_000] }) === null);
check('predicted lap: best plus the delta', predictedLapMs(90_000, -0.25) === 89_750);
check('predicted lap: none without a best or a delta', predictedLapMs(null, 0.1) === null && predictedLapMs(90_000, null) === null);
const lap = completedLap(3, 95_000, [30_000, 32_000, 0], true);
check('a completed lap: sector 3 is what the lap leaves', lap.sectorsMs[2] === 33_000 && lap.lap === 3 && lap.valid);
check('a completed lap: an untimed sector stays empty', completedLap(1, 95_000, [0, 32_000, 0], false).sectorsMs.join() === ',32000,');

// ---- Rev lights: the third-party layouts light the same lights as the wheel

let same = true;
for (const range of [[10_800, 14_600], [6200, 7500], [5200, 6500]] as [number, number][]) {
  for (const count of [10, 12, 15, 18]) {
    for (let rpm = range[0] - 500; rpm <= range[1] + 200; rpm += 37) {
      const ours = revLights(rpm, range, count);
      const wheel = revLeds(rpm, range, count);
      if (ours.lit !== wheel.lit || ours.atShift !== wheel.atShift) same = false;
      for (let i = 0; i < count; i++) if (ours.on(i) !== (wheel.atShift || i < wheel.lit)) same = false;
    }
  }
}
check('rev lights: lit and shift exactly as the wheel', same);

// ---- Weather & radar helpers

const radarEmpty = evaluateRadar([]);
check('radar: empty field stays invisible', radarEmpty.blips.length === 0 && radarEmpty.opacity === 0 && !radarEmpty.leftCar && !radarEmpty.rightCar);
const radarTraffic = evaluateRadar([
  { x: 0, z: 18, yaw: 0, color: '#ffffff' },
  { x: -3.2, z: 1.5, yaw: 0, color: '#ff0000' },
  { x: 4.8, z: 5.0, yaw: 0, color: '#00ff00' },
  { x: 0, z: -35, yaw: 0, color: '#0000ff' },
]);
check('radar: car far dead ahead fades out', radarTraffic.blips.every((b) => Math.abs(b.blip.x) > 0));
check('radar: front-cone & out-of-range blips filtered', radarTraffic.blips.length === 2);
check('radar: closer side overlap level 2 on left', radarTraffic.leftCar?.overlapLevel === 2 && radarTraffic.leftCar.side === -1);
check('radar: outer overlap level 1 on right', radarTraffic.rightCar?.overlapLevel === 1 && radarTraffic.rightCar.side === 1);
check('radar: active traffic raises opacity to 1', near(radarTraffic.opacity, 1));

// ---- TinyPedal pure helpers (tinypedal-data.ts)

const dbGain = tinyPedalDeltaBar(-1.0, 2.0);
const dbLoss = tinyPedalDeltaBar(2.5, 2.0);
check(
  'tinypedal delta bar: gain expands left, loss clamps to right half',
  dbGain.has && dbGain.gain && near(dbGain.leftPct, 25) && near(dbGain.widthPct, 25) &&
    dbLoss.has && !dbLoss.gain && near(dbLoss.leftPct, 50) && near(dbLoss.widthPct, 50) &&
    !tinyPedalDeltaBar(null).has,
);
const fuelShort = tinyPedalFuelSummary(
  {
    fuelKg: 4.0,
    bestLapTimeMs: 90_000,
    lastLapTimeMs: 90_000,
    trackProgress: 0.5,
    race: { lap: 8, totalLaps: 10 } as unknown as CarTelemetry['race'],
  },
  2.0,
  20.0,
);
check(
  'tinypedal fuel summary: laps, mins, refuel margin and low-fuel flag',
  near(fuelShort.lapsLeft ?? 0, 2.0) &&
    near(fuelShort.minutesLeft ?? 0, 3.0) &&
    near(fuelShort.endMarginKg ?? 0, -1.0) &&
    near(fuelShort.refuelKg ?? 0, 1.0) &&
    fuelShort.lowFuel,
);
const wheelSlide = tinyPedalWheelTelemetry({
  wheelSlipRatios: [-0.35, -0.1, 0.0, 0.0],
  brake: 0.8,
  throttle: 0,
  speedKmh: 160,
});
const wheelSpin = tinyPedalWheelTelemetry({
  wheelSlipRatios: [0, 0, 0.4, 0.3],
  brake: 0,
  throttle: 0.9,
  speedKmh: 120,
});
check(
  'tinypedal wheel lock/slip channels separate braking lock and throttle spin',
  wheelSlide.wheelLock > 0.5 && wheelSlide.wheelSlip === 0 && wheelSpin.wheelSlip > 0.5 && wheelSpin.wheelLock === 0,
);

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll third-party HUD checks passed.');
