/**
 * Checks of the weekly challenge's list of weeks (src/lib/net/weekly-challenge.ts): the weeks that ran or were announced
 * before the 2027 list came in stay exactly as they were (a frozen copy, written 10 December 2026), the list changes
 * from 2027-W04 on, the real race weekends it was written for fall in their circuits' weeks, the list ends with 2027 and
 * goes round again from 2027-W01 after it, and no week from the 2027 list on is at Dunsfold (the Middle Gear trial's).
 *
 *   npx tsx scripts/verify/verify-weekly-challenge.ts
 */
import { challengeAt, challengeById, CHALLENGE_ROTATION } from '../../src/lib/net/weekly-challenge';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(70)} ${detail}`);
  if (!ok) failures.push(name);
};

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const FIRST_MONDAY = Date.UTC(2026, 10, 9);

/**
 * The weeks from 9 November 2026 to 18 January 2027 (2027-W03) as the list had them before the 2027 list (10 December
 * 2026): run, running or announced, with boards keyed by their ISO week. Never edit these: a change would move a board
 * under its drivers
 */
const FROZEN = [
  { trackId: 'dunsfold', vehicle: 'liana', assists: 'semi_pro', realism: 'standard', race: { trackId: 'rwanda_official', vehicle: 'lc26', laps: 5 }, id: '2026-W46', startsMs: 1794182400000, endsMs: 1794787200000 },
  { trackId: 'le_mans_82', vehicle: 'lc-lmdh', assists: 'semi_pro', realism: 'standard', race: { trackId: 'le_mans_82', vehicle: 'lc-lmdh', laps: 3 }, id: '2026-W47', startsMs: 1794787200000, endsMs: 1795392000000 },
  { trackId: 'spielberg', vehicle: 'amg-gt3', assists: 'semi_pro', realism: 'standard', race: { trackId: 'spielberg', vehicle: 'amg-gt3', laps: 7 }, id: '2026-W48', startsMs: 1795392000000, endsMs: 1795996800000 },
  { trackId: 'chang', vehicle: 'mtr-496r', assists: 'pro', realism: 'full', race: { trackId: 'chang', vehicle: 'mtr-496r', laps: 6 }, id: '2026-W49', startsMs: 1795996800000, endsMs: 1796601600000 },
  { trackId: 'monaco', vehicle: 'liana', assists: 'semi_pro', realism: 'standard', race: { trackId: 'monaco', vehicle: 'liana', laps: 4 }, id: '2026-W50', startsMs: 1796601600000, endsMs: 1797206400000, fixedSetup: true, timeOfDay: 'midday' },
  { trackId: 'rwanda_official', vehicle: 'amg-gt3', car: 'bmw-m4-gt3', assists: 'semi_pro', realism: 'standard', race: { trackId: 'rwanda_official', vehicle: 'amg-gt3', car: 'bmw-m4-gt3', laps: 4 }, id: '2026-W51', startsMs: 1797206400000, endsMs: 1797811200000, fixedSetup: true, timeOfDay: 'midday' },
  { trackId: 'okayama', vehicle: 'nissan-r32-jtcc', assists: 'semi_pro', realism: 'standard', race: { trackId: 'okayama', vehicle: 'nissan-r32-jtcc', laps: 6 }, id: '2026-W52', startsMs: 1797811200000, endsMs: 1798416000000, fixedSetup: true, timeOfDay: 'midday' },
  { trackId: 'grobnik', vehicle: 'lc26', assists: 'pro', realism: 'full', race: { trackId: 'grobnik', vehicle: 'lc26', laps: 9 }, id: '2026-W53', startsMs: 1798416000000, endsMs: 1799020800000, fixedSetup: true, timeOfDay: 'midday' },
  { trackId: 'oschersleben', vehicle: 'nissan-r33-jgtc', assists: 'semi_pro', realism: 'standard', race: { trackId: 'oschersleben', vehicle: 'nissan-r33-jgtc', laps: 6 }, id: '2027-W01', startsMs: 1799020800000, endsMs: 1799625600000, fixedSetup: true, timeOfDay: 'midday' },
  { trackId: 'rwanda_official_short', vehicle: 'lc26', assists: 'semi_pro', realism: 'standard', race: { trackId: 'rwanda_official_short', vehicle: 'lc26', laps: 6 }, id: '2027-W02', startsMs: 1799625600000, endsMs: 1800230400000, fixedSetup: true, timeOfDay: 'midday' },
  { trackId: 'vir', vehicle: 'lc-lmdh', assists: 'semi_pro', realism: 'standard', race: { trackId: 'vir', vehicle: 'lc-lmdh', laps: 6 }, id: '2027-W03', startsMs: 1800230400000, endsMs: 1800835200000, fixedSetup: true, timeOfDay: 'midday' },
];

// The frozen weeks, worked out by date and by id, are the copy to the byte
{
  const byDate = FROZEN.map((_, i) => JSON.stringify(challengeAt(FIRST_MONDAY + i * WEEK_MS + 3_600_000)));
  const moved = FROZEN.filter((w, i) => byDate[i] !== JSON.stringify(w)).map((w) => w.id);
  check('frozen: the weeks to 2027-W03 are the frozen copy, to the byte', moved.length === 0, moved.join());
  const byId = FROZEN.filter((w) => JSON.stringify(challengeById(w.id)) !== JSON.stringify(w)).map((w) => w.id);
  check('frozen: and so are they looked up by their week', byId.length === 0, byId.join());
  check('frozen: the list starts with them', FROZEN.every((w, i) => CHALLENGE_ROTATION[i].trackId === w.trackId && CHALLENGE_ROTATION[i].vehicle === w.vehicle));
}

// The 2027 list: from Monday 25 January 2027 (2027-W04), the Rolex 24's week, to the week of 27 December 2027
{
  const cutover = challengeAt(Date.UTC(2027, 0, 25));
  check('cutover: the first new week is 2027-W04 (Monday 25 January 2027), at Daytona', cutover.id === '2027-W04' && cutover.trackId === 'daytona' && challengeAt(Date.UTC(2027, 0, 25) - 1).id === FROZEN[FROZEN.length - 1].id, cutover.id);
  const last = challengeAt(FIRST_MONDAY + (CHALLENGE_ROTATION.length - 1) * WEEK_MS);
  const again = challengeAt(FIRST_MONDAY + CHALLENGE_ROTATION.length * WEEK_MS);
  check('end: the list ends with 2027-W52 (27 December 2027)', last.id === '2027-W52' && last.startsMs === Date.UTC(2027, 11, 27), last.id);
  // Round again from its 2027-W01 entry, a year of 52 weeks: 2028's weeks are 2027's, a year on
  const year2027 = Array.from({ length: 52 }, (_, i) => challengeAt(Date.UTC(2027, 0, 4) + i * WEEK_MS));
  const year2028 = Array.from({ length: 52 }, (_, i) => challengeAt(Date.UTC(2028, 0, 3) + i * WEEK_MS));
  const shifted = year2028.filter((w, i) => w.trackId !== year2027[i].trackId || w.vehicle !== year2027[i].vehicle || w.assists !== year2027[i].assists || w.id.slice(5) !== year2027[i].id.slice(5));
  check('end: and goes round again on 3 January 2028 from 2027-W01, week for week', again.id === '2028-W01' && again.trackId === year2027[0].trackId && shifted.length === 0, `${again.id} ${again.trackId}; ${shifted.map((w) => w.id).join()}`);
  check('end: so the Rolex 24\'s week is Daytona again in 2028 (2028-W04)', challengeById('2028-W04')?.trackId === 'daytona');
}

// Dunsfold is the permanent Middle Gear trial's alone: no weekly week there from the 2027 list on, nor when it goes round
{
  const dunsfold = Array.from({ length: 52 * 4 }, (_, i) => challengeAt(Date.UTC(2027, 0, 25) + i * WEEK_MS)).filter((w) => w.trackId === 'dunsfold' || w.race.trackId === 'dunsfold');
  check('dunsfold: no week from 2027-W04 to 2030 is at Dunsfold', dunsfold.length === 0, dunsfold.map((w) => w.id).join());
}

/**
 * The real race weekends the 2027 list was written for, the last day of each (series calendars as published, read
 * 10 December 2026): each falls in its circuit's week
 */
const EVENTS: readonly { week: string; trackId: string; event: string; lastDay: number }[] = [
  { week: '2027-W04', trackId: 'daytona', event: 'IMSA: the Rolex 24 at Daytona', lastDay: Date.UTC(2027, 0, 31) },
  { week: '2027-W11', trackId: 'sebring', event: 'IMSA: the 12 Hours of Sebring', lastDay: Date.UTC(2027, 2, 20) },
  { week: '2027-W13', trackId: 'okayama', event: 'SUPER GT: Okayama, the opening round', lastDay: Date.UTC(2027, 3, 4) },
  { week: '2027-W15', trackId: 'jeddah', event: 'Formula E: Jeddah', lastDay: Date.UTC(2027, 3, 17) },
  { week: '2027-W16', trackId: 'spielberg', event: 'DTM: the Red Bull Ring', lastDay: Date.UTC(2027, 3, 25) },
  { week: '2027-W17', trackId: 'chang', event: 'GT World Challenge Asia: Buriram', lastDay: Date.UTC(2027, 4, 2) },
  { week: '2027-W18', trackId: 'oschersleben', event: 'DTM: Oschersleben', lastDay: Date.UTC(2027, 4, 9) },
  { week: '2027-W22', trackId: 'monaco', event: 'F1: the Monaco Grand Prix', lastDay: Date.UTC(2027, 5, 6) },
  { week: '2027-W23', trackId: 'le_mans_82', event: 'WEC: the 24 Hours of Le Mans', lastDay: Date.UTC(2027, 5, 13) },
  { week: '2027-W25', trackId: 'watkins_glen', event: 'IMSA: the Six Hours of the Glen', lastDay: Date.UTC(2027, 5, 27) },
  { week: '2027-W26', trackId: 'norisring', event: 'DTM: the Norisring', lastDay: Date.UTC(2027, 6, 4) },
  { week: '2027-W27', trackId: 'spielberg', event: 'F1: the Austrian Grand Prix', lastDay: Date.UTC(2027, 6, 11) },
  { week: '2027-W31', trackId: 'road_america', event: 'IMSA: Road America', lastDay: Date.UTC(2027, 7, 8) },
  { week: '2027-W33', trackId: 'vir', event: 'IMSA: VIR', lastDay: Date.UTC(2027, 7, 22) },
  { week: '2027-W37', trackId: 'watkins_glen_short', event: 'NASCAR Cup: Watkins Glen', lastDay: Date.UTC(2027, 8, 19) },
  { week: '2027-W38', trackId: 'sachsenring', event: 'DTM: the Sachsenring', lastDay: Date.UTC(2027, 8, 26) },
  { week: '2027-W39', trackId: 'istanbul_park', event: 'F1: the Turkish Grand Prix', lastDay: Date.UTC(2027, 9, 3) },
  { week: '2027-W46', trackId: 'las_vegas', event: 'F1: the Las Vegas Grand Prix', lastDay: Date.UTC(2027, 10, 20) },
];
{
  const off = EVENTS.filter((e) => {
    const w = challengeById(e.week);
    return !w || w.trackId !== e.trackId || e.lastDay < w.startsMs || e.lastDay >= w.endsMs;
  });
  check(`events: the ${EVENTS.length} race weekends fall in their circuits' weeks`, off.length === 0, off.map((e) => `${e.week} ${e.trackId}`).join('; '));
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('\nAll weekly challenge checks passed');
