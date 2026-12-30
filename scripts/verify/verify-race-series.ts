/**
 * Checks of Race A, B and C: their clock (src/lib/net/race-series.ts), their calendars (series-rotation.ts), their
 * qualifying boards' ids and rules, and the championship's points (championship.ts). Race A's circuit and car of every
 * start have their own suite (verify-race-a-deal.ts).
 *
 *   npx tsx scripts/verify/verify-race-series.ts
 */
import { CHAMPIONSHIP_RESULTS, championshipPoints, championshipTotal } from '../../src/lib/net/championship';
import { RACE_PAIRS, SLOW_PACE, venueOf, type RacePair } from '../../src/lib/net/race-rotation';
import { nextRaceSlot, RACE_JOIN_CUTOFF_MS, raceSlot } from '../../src/lib/net/race-schedule';
import {
  comboSpan,
  ENTER_AHEAD_MS,
  isQualifyingId,
  nextSeriesSlot,
  qualifyingId,
  qualifyingOf,
  RACE_SERIES,
  RACE_SERIES_IDS,
  racesOverlap,
  SERIES_TICK_S,
  seriesOfSlot,
  seriesSlotFrom,
  type RaceSeriesId,
} from '../../src/lib/net/race-series';
import { canRace, SERIES_PAIRS } from '../../src/lib/net/series-pairs';
import { CALENDARS, pairsOf, qualifyingChallenge, qualifyingProblem, raceOf, seriesPair, seriesRace } from '../../src/lib/net/series-rotation';
import { challengeAt, CHALLENGE_MISS_TEXT, challengeCompound, ONCE_IN_GAME } from '../../src/lib/net/weekly-challenge';
import { lapPhysicsVersion, type LapConditions } from '../../src/lib/sim/lap-types';
import { CARS_ON_HOLD } from '../../src/lib/cars/cars-on-hold';
import { CIRCUITS_ON_HOLD } from '../../src/lib/circuits-on-hold';
import trackIndex from '../../public/tracks/index.json';
import { raceSeatsOn } from '../../src/lib/net/grid-slots';
import { RACE_WEEKENDS_2027 } from '../online/race-weekends-2027';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (!ok) failed++;
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${!ok && detail !== undefined ? `: ${JSON.stringify(detail)}` : ''}`);
}

const MIN = 60_000;
const DAY = 86_400_000;
const MONDAY = Date.UTC(2027, 0, 4);
/** The days of the first calendar, 4 January 2027 to 2 January 2028 */
const DAYS = 364;
const at = (h: number, m: number, day = 0) => MONDAY + day * DAY + h * 60 * MIN + m * MIN;

console.log('The clock');
{
  const starts = (id: RaceSeriesId, fromMs: number, toMs: number) => {
    const out: string[] = [];
    for (let s = seriesSlotFrom(id, fromMs); s.startsMs < toMs; s = seriesSlotFrom(id, s.startsMs + 1)) out.push(new Date(s.startsMs).toISOString().slice(11, 16));
    return out;
  };
  check('Race A starts at :00, :15, :30 and :45', starts('a', at(13, 0), at(14, 0)).join() === '13:00,13:15,13:30,13:45', starts('a', at(13, 0), at(14, 0)));
  check('Race B starts at :10 and :40', starts('b', at(13, 0), at(15, 0)).join() === '13:10,13:40,14:10,14:40');
  check('Race C starts at :20 of every even hour', starts('c', at(0, 0), at(24, 0)).join() === Array.from({ length: 12 }, (_, i) => `${String(i * 2).padStart(2, '0')}:20`).join());
  const seen = new Map<number, string>();
  let shared = 0;
  for (const id of RACE_SERIES_IDS)
    for (let s = seriesSlotFrom(id, MONDAY); s.startsMs < MONDAY + 7 * DAY; s = seriesSlotFrom(id, s.startsMs + 1)) {
      if (seen.has(s.index)) shared++;
      seen.set(s.index, id);
      if (raceSlot(s.index, SERIES_TICK_S).startsMs !== s.startsMs || seriesOfSlot(s.index) !== id) shared++;
    }
  check('No two races share a start, and a race\'s number says which it is', shared === 0, shared);
  check('A week has 672 Race A, 336 Race B and 84 Race C', ['a', 'b', 'c'].map((id) => [...seen.values()].filter((v) => v === id).length).join() === '672,336,84');
  check('A tick between them has no race', seriesOfSlot(at(13, 5) / (SERIES_TICK_S * 1000)) === null && seriesOfSlot(at(13, 20) / (SERIES_TICK_S * 1000)) === null);
  check('The next race is one whose entries are still open', nextSeriesSlot('a', at(13, 15) - RACE_JOIN_CUTOFF_MS).startsMs === at(13, 15) && nextSeriesSlot('a', at(13, 15) - RACE_JOIN_CUTOFF_MS + 1).startsMs === at(13, 30));
  check('Every series\' next race is within the time a game may enter ahead', RACE_SERIES_IDS.every((id) => Array.from({ length: 1440 }, (_, m) => at(0, m) + 17_000).every((t) => nextSeriesSlot(id, t).startsMs - t <= ENTER_AHEAD_MS)));
  check('The clock before the three is untouched', nextRaceSlot(at(13, 2)).startsMs === at(13, 15) && raceOf(nextRaceSlot(at(13, 2)).index, 900).series === undefined);
}

console.log('Entries that can be held together');
{
  const e = (series: RaceSeriesId, h: number, m: number) => ({ series, startsMs: at(h, m) });
  check('Race A at :00 and Race B at :10 can', !racesOverlap(e('a', 13, 0), e('b', 13, 10)));
  check('Race B at :10 and Race A at :15 or :30 can\'t', racesOverlap(e('b', 13, 10), e('a', 13, 15)) && racesOverlap(e('a', 13, 30), e('b', 13, 10)));
  check('Race B at :10 and Race A at :45 can', !racesOverlap(e('b', 13, 10), e('a', 13, 45)));
  check('Race C at :20 takes everything until :10', racesOverlap(e('c', 14, 20), e('b', 14, 10)) && racesOverlap(e('c', 14, 20), e('a', 15, 0)) && !racesOverlap(e('c', 14, 20), e('b', 15, 10)));
  check('A race overlaps itself', racesOverlap(e('a', 13, 0), e('a', 13, 0)));
}

console.log('The calendars');
{
  check('Every calendar begins on a Monday, in order', CALENDARS.every((c, i) => new Date(c.fromMs).getUTCDay() === 1 && c.fromMs % DAY === 0 && (i === 0 || c.fromMs > CALENDARS[i - 1].fromMs)));
  check('A and B run whole weeks, as many as C', CALENDARS.every((c) => c.a.length === c.c.length * 7 && c.b.length === c.c.length * 7));
  check('The first runs 52 weeks, to the next year\'s first Monday', CALENDARS[0].c.length === DAYS / 7 && MONDAY + DAYS * DAY === Date.UTC(2028, 0, 3));
  const unknown = CALENDARS.flatMap((c) => [...c.a, ...c.b, ...c.c]).filter((e) => { try { return pairsOf(e).length === 0; } catch { return true; } });
  check('Every entry names pairs that race', unknown.length === 0, unknown);
  const clash = (x: RacePair, y: RacePair) => venueOf(x.trackId) === venueOf(y.trackId) || x.vehicle === y.vehicle;
  const pairsAt = (id: RaceSeriesId, d: number): RacePair[] => pairsOf(CALENDARS[0][id][id === 'c' ? Math.floor(d / 7) % 52 : d % DAYS]);
  // As the game has the circuits now, and with every pair of every entry: a circuit that comes into the game, or goes on hold, breaks no day
  const now = (id: RaceSeriesId, d: number): RacePair[] => [seriesPair(id, MONDAY + d * DAY + 5 * 60 * MIN)];
  // Race A has another pair at every start (verify-race-a-deal.ts): today's days are Race B's and C's, the calendar as written all three's
  const held = (id: RaceSeriesId, d: number): RacePair[] => (id === 'a' ? [] : now(id, d));
  for (const [who, pairs] of [[' as they are raced', held], [', whichever circuits are in the game', pairsAt]] as const) {
    const sameDay: string[] = [];
    const nextDay: string[] = [];
    const hit = (xs: RacePair[], ys: RacePair[]) => xs.some((x) => ys.some((y) => clash(x, y)));
    for (let d = 0; d < DAYS; d++) {
      const [a, b, c] = RACE_SERIES_IDS.map((id) => pairs(id, d));
      const day = new Date(MONDAY + d * DAY).toISOString().slice(0, 10);
      if (hit(a, b) || hit(a, c) || hit(b, c)) sameDay.push(day);
      for (const id of ['a', 'b'] as const) if (hit(pairs(id, d), pairs(id, d + 1))) nextDay.push(`${id} ${day}`);
    }
    check(`No day has a circuit or a car on two of the three races${who}`, sameDay.length === 0, sameDay);
    check(`No circuit or car of Race A or B is on it again the next day${who}`, nextDay.length === 0, nextDay);
  }
  const all = Array.from({ length: DAYS }, (_, d) => RACE_SERIES_IDS.map((id) => now(id, d)[0])).flat();
  check('No race is on a car or a circuit on hold', all.every((p) => !CARS_ON_HOLD.has(p.vehicle) && !CIRCUITS_ON_HOLD.has(p.trackId)));
  const cars = new Set(all.map((p) => p.vehicle));
  const circuits = new Set(all.map((p) => p.trackId));
  check('Every car that races has its days', RACE_PAIRS.every((p) => cars.has(p.vehicle)), [...new Set(RACE_PAIRS.map((p) => p.vehicle))].filter((v) => !cars.has(v)));
  check('Every circuit that races has its days', RACE_PAIRS.every((p) => circuits.has(p.trackId)), [...new Set(RACE_PAIRS.map((p) => p.trackId))].filter((t) => !circuits.has(t)));

  // The real race weekends
  const dayOf = (iso: string) => Math.round((Date.parse(`${iso}T00:00:00Z`) - MONDAY) / DAY);
  const missed: string[] = [];
  const outside: string[] = [];
  for (const w of RACE_WEEKENDS_2027) {
    const [from, to] = w.days.map(dayOf);
    for (const id of ['a', 'b'] as const) {
      for (const [date, text] of Object.entries(w[id] ?? {})) {
        if (CALENDARS[0][id][dayOf(date)] !== text) missed.push(`${w.event} ${id} ${date}`);
        if (dayOf(date) < from || dayOf(date) > to) outside.push(`${w.event} ${date}`);
      }
    }
    if (w.c && CALENDARS[0].c[Math.floor(from / 7)] !== w.c) missed.push(`${w.event} c`);
    if (Math.floor(from / 7) !== Math.floor(to / 7)) outside.push(`${w.event} runs over a Monday`);
  }
  check(`The ${RACE_WEEKENDS_2027.length} real race weekends are raced on their days`, missed.length === 0, missed);
  check('Each on a day of its weekend', outside.length === 0, outside);
  // A circuit that waits for its files races under the id written here: another id for it would leave the stand-in racing
  const waiting = [...new Set([...SERIES_PAIRS.map((p) => p.trackId), ...Object.values(ONCE_IN_GAME).map(([t]) => t)])].filter((t) => !trackIndex.some((x) => x.id === t));
  const renamed = trackIndex.filter((t) => waiting.some((w) => t.id.startsWith(w) || w.startsWith(t.id) || t.name.toLowerCase().startsWith(w.replace(/_/g, ' '))));
  check('A circuit still to come has no other id in the game', renamed.length === 0, renamed.map((t) => t.id));
  check('Every new pair\'s circuit seats a full grid', SERIES_PAIRS.filter(canRace).every((p) => raceSeatsOn(p.trackId) >= 12), SERIES_PAIRS.filter((p) => canRace(p) && raceSeatsOn(p.trackId) < 12).map((p) => p.trackId));
  const same = (id: RaceSeriesId, t: number, u: number) => JSON.stringify(seriesPair(id, t)) === JSON.stringify(seriesPair(id, u));
  check('Race A has another car and circuit at every start', Array.from({ length: 96 }, (_, i) => i * 15).every((m) => !same('a', at(0, m), at(0, m + 15))));
  check('B keeps its car all day and changes at midnight UTC', same('b', at(0, 10), at(23, 40)) && !same('b', at(23, 40), at(24, 10)));
  check('C keeps its car all week and changes on Monday', same('c', at(0, 20), at(22, 20, 6)) && !same('c', at(22, 20, 6), at(0, 20, 7)));
  check('A date before the first calendar has a race too', seriesRace(Date.UTC(2026, 11, 30, 13, 0) / (SERIES_TICK_S * 1000))?.series === 'a');
}

console.log('The races');
{
  const race = (id: RaceSeriesId, d = 0) => seriesRace(seriesSlotFrom(id, MONDAY + d * DAY).index)!;
  const all = Array.from({ length: DAYS }, (_, d) => d);
  const bad = all.filter((d) => race('a', d).laps * race('a', d).lapS * SLOW_PACE > RACE_SERIES.a.busyMin * 60 + 60);
  check('Race A is over before its entry\'s time is up, for a slow driver too', bad.length === 0, bad.map((d) => [race('a', d).trackId, race('a', d).vehicle, race('a', d).laps]));
  check('Race A runs about 8 minutes', all.every((d) => { const r = race('a', d); const min = (r.laps * r.lapS * 1.06) / 60; return min > 5.5 && min < 10.5; }), all.map((d) => (race('a', d).laps * race('a', d).lapS * 1.06) / 60).sort((x, y) => x - y).slice(-3));
  check('Race B runs about 20 minutes', all.every((d) => { const r = race('b', d); const min = (r.laps * r.lapS * 1.06) / 60; return min > 18 && min < 22; }));
  const c = race('c');
  check('Race C is a 45-minute race with one stop, a moving clock and no fixed setup', c.raceMinutes === 45 && c.pitStops === 1 && c.timeScale === 5 && c.fixedSetup === undefined, c);
  const a = race('a');
  check('Race A and B run the fixed setup, no stop and a clock that stands still', a.fixedSetup === true && race('b').fixedSetup === true && a.pitStops === undefined && a.timeScale === undefined && a.raceMinutes === undefined, a);
  check('Every race names its series and its week, Race B and C their qualifying board', a.series === 'a' && a.combo === undefined && race('b').combo === 'race-b-2027-01-04' && c.combo === 'race-c-2027-01-04' && a.week === challengeAt(MONDAY).id, a);
}

console.log('Qualifying');
{
  check('A board belongs to the day, or C\'s Monday', qualifyingId('b', at(23, 40)) === 'race-b-2027-01-04' && qualifyingId('b', at(24, 10)) === 'race-b-2027-01-05' && qualifyingId('c', at(22, 20, 6)) === 'race-c-2027-01-04');
  check('An id reads back as its series and its days', JSON.stringify(qualifyingOf('race-c-2027-01-04')) === JSON.stringify({ series: 'c', ...comboSpan('c', MONDAY) }));
  check('An id of no board is none', qualifyingOf('race-c-2027-01-05') === null && qualifyingOf('race-a-2027-02-31') === null && qualifyingOf('2027-W01') === null && !isQualifyingId('race-d-2027-01-04'));
  const q = qualifyingChallenge('b', at(12, 0));
  const conditions = {
    physicsVersion: lapPhysicsVersion(q.vehicle, q.trackId),
    surface: 'dry',
    compound: challengeCompound(q.vehicle),
    assists: q.assists,
    realism: q.realism,
    fixedSetup: true,
  } as LapConditions;
  const lap = { trackId: q.trackId, vehicle: q.vehicle, conditions };
  check('A lap in the race\'s car, setup and conditions counts', qualifyingProblem(lap, q.id, at(12, 0)) === null, qualifyingProblem(lap, q.id, at(12, 0)));
  check('It doesn\'t once the day is over, or before it began', qualifyingProblem(lap, q.id, at(24, 0)) === CHALLENGE_MISS_TEXT.ended && qualifyingProblem(lap, q.id, MONDAY - 1) === CHALLENGE_MISS_TEXT.ended);
  check('Nor in another car, or on the driver\'s own setup', qualifyingProblem({ ...lap, vehicle: 'liana' }, q.id, at(12, 0)) === CHALLENGE_MISS_TEXT.car && qualifyingProblem({ ...lap, conditions: { ...conditions, fixedSetup: undefined } }, q.id, at(12, 0)) === CHALLENGE_MISS_TEXT.fixedSetup);
  const c = qualifyingChallenge('c', at(12, 0));
  check('Race C\'s takes a lap on the driver\'s own setup', qualifyingProblem({ trackId: c.trackId, vehicle: c.vehicle, conditions: { ...conditions, physicsVersion: lapPhysicsVersion(c.vehicle, c.trackId), compound: challengeCompound(c.vehicle), fixedSetup: undefined } }, c.id, at(12, 0, 5)) === null);
}

console.log('The championship');
{
  check('A win is worth 25, 50 and 100', championshipPoints('a', 1, 12) === 25 && championshipPoints('b', 1, 12) === 50 && championshipPoints('c', 1, 12) === 100);
  const places = Array.from({ length: 24 }, (_, i) => championshipPoints('a', i + 1, 24));
  check('Every place takes less than the one before, and every finisher some', places.every((p, i) => p >= 1 && (i === 0 || p < places[i - 1] || p === 1)), places);
  check('A race nobody else was in has no points', championshipPoints('c', 1, 1) === 0);
  check('The best ten count', championshipTotal([...Array(12).fill(10), 50]) === 50 + 10 * (CHAMPIONSHIP_RESULTS - 1));
}

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
