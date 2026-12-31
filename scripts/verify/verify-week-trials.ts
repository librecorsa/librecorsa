/**
 * Checks of the week's three time trials (src/lib/net/weekly-challenge.ts with trial-calendars.ts) and of their target
 * times (trial-targets.ts).
 *
 *   npx tsx scripts/verify/verify-week-trials.ts
 */
import { BUILT_IN_CAR_META } from '../../src/lib/cars/car-names';
import { CARS_ON_HOLD } from '../../src/lib/cars/cars-on-hold';
import { CIRCUITS_ON_HOLD } from '../../src/lib/circuits-on-hold';
import { venueOf } from '../../src/lib/net/race-rotation';
import { CLASSIC_TRIALS, SIDE_TRIALS_FIRST_MS, SIDE_TRIALS_FROM_MS, STAGE_TRIALS } from '../../src/lib/net/trial-calendars';
import { lapSpread, nextTarget, SPREAD_BARS, targetMs, targetReached } from '../../src/lib/net/trial-targets';
import {
  activeChallenges,
  challengeAt,
  challengeCompound,
  challengeProblem,
  CHALLENGE_MISS_TEXT,
  isPermanentChallenge,
  ONCE_IN_GAME,
  sideTrialAt,
  timeTrialEventById,
  weekTrialById,
  weekTrialKind,
  weekTrialsAt,
} from '../../src/lib/net/weekly-challenge';
import { TRACKS } from '../../src/lib/track-registry';
import { lapPhysicsVersion, type LapConditions } from '../../src/lib/sim/lap-types';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (!ok) failed++;
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${!ok && detail !== undefined ? `: ${JSON.stringify(detail)}` : ''}`);
}
const WEEK = 7 * 86_400_000;
const weeks = Array.from({ length: 52 }, (_, i) => SIDE_TRIALS_FROM_MS + i * WEEK);

console.log('The calendars');
{
  const cars = new Set<string>(BUILT_IN_CAR_META.map((c) => c.id));
  const tracks = new Set(TRACKS.map((t) => t.id));
  const wrong = [...CLASSIC_TRIALS, ...STAGE_TRIALS].filter(([t, c]) => !cars.has(c) || !tracks.has(t) || CARS_ON_HOLD.has(c) || CIRCUITS_ON_HOLD.has(t));
  check('Every entry is a car and a circuit of the game, none on hold', wrong.length === 0, wrong);
  check('Both calendars have 52 weeks from 2027-W01', CLASSIC_TRIALS.length === 52 && STAGE_TRIALS.length === 52 && challengeAt(SIDE_TRIALS_FROM_MS).id === '2027-W01');
  const clash = (x: { trackId: string; vehicle: string }, y: { trackId: string; vehicle: string }) => venueOf(x.trackId) === venueOf(y.trackId) || x.vehicle === y.vehicle;
  const same: string[] = [];
  const again: string[] = [];
  for (const [i, ms] of weeks.entries()) {
    const now = weekTrialsAt(ms);
    for (let a = 0; a < now.length; a++) for (let b = a + 1; b < now.length; b++) if (clash(now[a], now[b])) same.push(now[b].id);
    if (i + 1 < weeks.length) for (const [k, t] of weekTrialsAt(weeks[i + 1]).entries()) if (k > 0 && clash(t, now[k])) again.push(t.id);
  }
  check('No week has a circuit or a car on two of its trials', same.length === 0, same);
  // Nor once a circuit it waits for is in the game
  const later = Object.entries(ONCE_IN_GAME).filter(([monday, [trackId, vehicle]]) => weekTrialsAt(Date.parse(`${monday}T00:00:00Z`)).slice(1).some((t) => clash(t, { trackId, vehicle })));
  check('Nor will one when the circuit it waits for comes', later.length === 0 && Object.keys(ONCE_IN_GAME).every((d) => weeks.includes(Date.parse(`${d}T00:00:00Z`))), later);
  check('No side trial repeats the week before\'s circuit or car', again.length === 0, again);
}

console.log('The weeks');
{
  const before = weekTrialsAt(SIDE_TRIALS_FIRST_MS - 1);
  check('Before 28 December 2026 a week has its one trial', before.length === 1 && before[0].id === '2026-W52' && sideTrialAt('stage', SIDE_TRIALS_FIRST_MS - 1) === null);
  // The week they opened in: each calendar's last, one week before its first
  const first = weekTrialsAt(SIDE_TRIALS_FIRST_MS);
  const next = weekTrialsAt(SIDE_TRIALS_FROM_MS);
  check('The last week of 2026 has three', first.map((t) => t.id).join() === '2026-W53,2026-W53-classic,2026-W53-stage' && SIDE_TRIALS_FROM_MS - SIDE_TRIALS_FIRST_MS === WEEK, first);
  check('Each on its own circuit and in its own car, none on it again the week after', [...first, ...next].every((x, i, all) => all.slice(i + 1).every((y) => venueOf(x.trackId) !== venueOf(y.trackId) && x.vehicle !== y.vehicle)), [first, next]);
  check('Those are found by their ids', first.every((t) => JSON.stringify(weekTrialById(t.id)) === JSON.stringify(t)) && weekTrialById('2026-W52-stage') === null);
  const ids = weekTrialsAt(SIDE_TRIALS_FROM_MS).map((t) => t.id);
  check('From 2027 it has three', ids.join() === '2027-W01,2027-W01-classic,2027-W01-stage', ids);
  check('The race cars\' trial is the week\'s as it was', weeks.every((ms) => JSON.stringify(weekTrialsAt(ms)[0]) === JSON.stringify(challengeAt(ms))));
  check('Every trial is found by its id', weeks.every((ms) => weekTrialsAt(ms).every((t) => JSON.stringify(weekTrialById(t.id)) === JSON.stringify(t))));
  check('An id of no trial is none', weekTrialById('2026-W50-classic') === null && weekTrialById('2027-W01-other') === null && weekTrialById('2027-W60-stage') === null && timeTrialEventById('race-a-2027-01-04') === null);
  check('The kinds', weekTrialsAt(SIDE_TRIALS_FROM_MS).map(weekTrialKind).join() === 'race,classic,stage' && activeChallenges(SIDE_TRIALS_FROM_MS).filter(isPermanentChallenge).every((c) => weekTrialKind(c) === null));
  const t = sideTrialAt('classic', SIDE_TRIALS_FROM_MS)!;
  const lap = {
    trackId: t.trackId,
    vehicle: t.vehicle,
    conditions: { physicsVersion: lapPhysicsVersion(t.vehicle, t.trackId), surface: 'dry', compound: challengeCompound(t.vehicle), assists: t.assists, realism: t.realism, fixedSetup: true } as LapConditions,
  };
  check('A lap counts on its own trial, in its week', challengeProblem(lap, t.id, t.startsMs) === null, challengeProblem(lap, t.id, t.startsMs));
  check('Not on another of the week, nor a week later', challengeProblem(lap, '2027-W01-stage', t.startsMs) !== null && challengeProblem(lap, t.id, t.endsMs) === CHALLENGE_MISS_TEXT.ended);
}

console.log('The target times');
{
  check('Gold is within 3 %, Silver 5 %, Bronze 10 %', targetMs('gold', 100_000) === 103_000 && targetMs('silver', 100_000) === 105_000 && targetMs('bronze', 100_000) === 110_000);
  check('A lap on the target makes it, one a millisecond over doesn\'t', targetReached(103_000, 100_000) === 'gold' && targetReached(103_001, 100_000) === 'silver' && targetReached(110_001, 100_000) === null);
  check('Without a lap or a board there is none', targetReached(null, 100_000) === null && targetReached(90_000, null) === null && nextTarget(90_000, null) === null);
  check('The next one up says what is missing', JSON.stringify(nextTarget(103_611, 100_000)) === JSON.stringify({ target: 'gold', ms: 103_000, gapMs: 611 }) && nextTarget(null, 100_000)?.target === 'bronze' && nextTarget(120_000, 100_000)?.target === 'bronze' && nextTarget(100_000, 100_000) === null);
  const spread = lapSpread([100_000, 100_400, 100_600, 103_000, 190_000])!;
  check('The spread counts everybody once, the slowest in the last bar', spread.bars.length === SPREAD_BARS && spread.bars.reduce((a, b) => a + b, 0) === 5 && spread.bars[0] === 2 && spread.bars[1] === 1 && spread.bars[SPREAD_BARS - 1] === 1 && lapSpread([]) === null, spread);
}

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
