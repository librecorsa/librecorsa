/**
 * A multiplayer race's results for a league (src/lib/net/results-export.ts, src/lib/net/lap-log.ts): other cars' lap
 * times booked from their progress, the `librecorsa-results/1` file, its CSV and its Discord post.
 *
 *   npx tsx scripts/verify/verify-results-export.ts
 */
import { LapLog, SAME_TIME_WAIT_S } from '../../src/lib/net/lap-log';
import {
  buildResultsFile,
  DISCORD_MAX_CHARS,
  formatResultTime,
  RESULTS_FORMAT,
  resultsCsv,
  resultsDiscord,
  resultsFileName,
  type ResultsInput,
} from '../../src/lib/net/results-export';
import type { RaceResultEntry } from '../../src/types/f1';
import type { RaceStartInfo } from '../../src/lib/net/wire';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};

// ---- Lap log ------------------------------------------------------------------------------------------------------
{
  const log = new LapLog();
  // Packets at 60 Hz: lap 1 ends at 90 s with 90.000, lap 2 at 178.5 s with 88.500 in the same packet as the crossing
  let t = 0;
  const tick = (laps: number, last: number | null) => {
    log.note('a', laps, last, t);
    t += 1 / 60;
  };
  while (t < 90) tick(0, null);
  tick(1, 90_000);
  while (t < 178.5) tick(1, 90_000);
  tick(2, 88_500);
  for (let i = 0; i < 10; i++) tick(2, 88_500);
  check('two laps booked with their own times', JSON.stringify(log.laps('a')) === JSON.stringify([{ lap: 1, ms: 90_000 }, { lap: 2, ms: 88_500 }]), JSON.stringify(log.laps('a')));

  // The time arrives a packet after the crossing
  const late = new LapLog();
  late.note('b', 0, null, 0);
  late.note('b', 1, null, 90);
  check('a lap waits for its time', late.laps('b').length === 0);
  late.note('b', 1, 90_100, 90.02);
  check('...and takes it when it comes', JSON.stringify(late.laps('b')) === JSON.stringify([{ lap: 1, ms: 90_100 }]));

  // Two laps exactly as long: the time never changes, booked after the wait
  const same = new LapLog();
  same.note('c', 0, null, 0);
  same.note('c', 1, 90_000, 90);
  same.note('c', 2, 90_000, 180);
  same.note('c', 2, 90_000, 180 + SAME_TIME_WAIT_S / 2);
  check('a lap the same to the ms waits', same.laps('c').length === 1);
  same.note('c', 2, 90_000, 180 + SAME_TIME_WAIT_S);
  check('...then is booked with the same time', JSON.stringify(same.laps('c')) === JSON.stringify([{ lap: 1, ms: 90_000 }, { lap: 2, ms: 90_000 }]));

  // Packets lost over a whole lap: the lap between is a gap
  const lost = new LapLog();
  lost.note('d', 0, null, 0);
  lost.note('d', 1, 90_000, 90);
  lost.note('d', 3, 89_000, 270);
  check('a lap with no packets is a gap', JSON.stringify(lost.laps('d')) === JSON.stringify([{ lap: 1, ms: 90_000 }, { lap: 2, ms: null }, { lap: 3, ms: 89_000 }]), JSON.stringify(lost.laps('d')));

  // First heard part way round
  const joined = new LapLog();
  joined.note('e', 2, 91_000, 200);
  joined.note('e', 3, 90_500, 290);
  check('laps before the first packet are gaps', JSON.stringify(joined.laps('e')) === JSON.stringify([{ lap: 1, ms: null }, { lap: 2, ms: null }, { lap: 3, ms: 90_500 }]));
}

// ---- Results file -------------------------------------------------------------------------------------------------
const start: RaceStartInfo = {
  id: 'r-123',
  lightsStartHostMs: 0,
  holdMs: 0,
  laps: 3,
  collisions: 'on',
  carClass: 'any',
  trackId: 'spielberg',
  grid: ['p1', 'p2', 'p3', 'ai-1'],
  startType: 'standing',
  gridOrder: 'qualifying',
  rules: { preset: 'classic', trackLimits: 'auto', stewards: true },
};
const entry = (over: Partial<RaceResultEntry>): RaceResultEntry => ({
  position: 1,
  driverCode: 'AAA',
  name: 'A',
  teamColorHex: '#fff',
  isPlayer: false,
  finishTimeS: null,
  gapS: null,
  lapsDown: 0,
  lapsCompleted: 3,
  bestLapMs: null,
  dnf: false,
  ...over,
});
const results: RaceResultEntry[] = [
  entry({ position: 1, id: 'p1', driverCode: 'ALP', name: 'Alp, "the" driver', isPlayer: true, finishTimeS: 272.5, bestLapMs: 89_900, gridPosition: 2 }),
  entry({ position: 2, id: 'p2', driverCode: 'BOB', name: '=HYPERLINK("x")', finishTimeS: 280.25, gapS: 7.75, bestLapMs: 90_500, penaltyS: 5, gridPosition: 1 }),
  entry({ position: 3, id: 'ai-1', driverCode: 'BOT', name: 'Bot', ai: true, finishTimeS: 300, lapsDown: 1, lapsCompleted: 2, bestLapMs: 95_000, gridPosition: 4 }),
  entry({ position: 4, id: 'p3', driverCode: 'CAR', name: 'Carla 🏁', dnf: true, dnfReason: 'collision', lapsCompleted: 1, bestLapMs: null, gridPosition: 3 }),
];
const input: ResultsInput = {
  generatedAt: new Date('2026-12-08T20:00:00Z'),
  build: 'abc1234',
  physics: 9,
  kind: 'room',
  start,
  track: { id: 'spielberg', name: 'Spielberg', lengthM: 4318.4 },
  totalLaps: 3,
  official: true,
  final: true,
  results,
  drivers: new Map([
    ['p1', { code: 'ALP', name: 'Alp', car: 'lc25', number: '07', team: 'Northlight' }],
    ['p2', { code: 'BOB', name: 'Bob', car: 'lc25', number: '7x', team: '  ' }],
    ['p3', { code: 'CAR', name: 'Carla', car: 'amg-gt3' }],
    ['ai-1', { code: 'BOT', name: 'Bot', car: 'lc25', ai: true }],
  ]),
  laps: new Map([
    ['p1', [{ lap: 1, ms: 92_600, valid: true }, { lap: 2, ms: 89_900, valid: true }, { lap: 3, ms: 90_000, valid: false }]],
    ['p2', [{ lap: 1, ms: 93_000 }, { lap: 2, ms: 90_500 }, { lap: 3, ms: null }]],
    ['ai-1', [{ lap: 1, ms: 100_000 }, { lap: 2, ms: 95_000 }, { lap: 3, ms: 99_000 }]],
  ]),
  calls: [
    { n: 2, kind: 'time_penalty', reason: 'collision', peer: 'p2', other: 'p3', seconds: 5, atS: 120.12345 },
    { n: 1, kind: 'investigation', reason: 'contact', peer: 'p2', other: 'p3', atS: 118 },
  ],
  incidents: [{ n: 1, atS: 118, kind: 'contact', a: 'p2', b: 'p3', points: { p2: 4, p3: 0 }, calls: [{ peer: 'p2', kind: 'time_penalty', reason: 'collision', seconds: 5 }], applied: true }],
};
const file = buildResultsFile(input);

check('format and version', file.format === RESULTS_FORMAT && file.format === 'librecorsa-results/1');
check('session from the start', file.session.raceId === 'r-123' && file.session.laps === 3 && file.session.minutes === null && file.session.rules?.stewards === true && file.session.track.lengthM === 4318);
check('classification in order with cars', file.classification.map((r) => `${r.position}${r.driver.code}:${r.car}`).join(' ') === '1ALP:lc25 2BOB:lc25 3BOT:lc25 4CAR:amg-gt3');
check('statuses', file.classification.map((r) => r.status).join(',') === 'finished,finished,finished,dnf');
check('DNF reason kept', file.classification[3].reason === 'collision');
check('entry list: number and team', file.classification[0].driver.number === '07' && file.classification[0].driver.team === 'Northlight');
check('entry list: a bad number or an empty team is left out', !('number' in file.classification[1].driver) && !('team' in file.classification[1].driver));
check('AI driver tagged', file.classification[2].driver.ai === true && file.classification[0].driver.ai === undefined);
check('lap times by lap', JSON.stringify(file.classification[0].lapTimesMs) === '[92600,89900,90000]');
check('player lap validity', JSON.stringify(file.classification[0].lapValid) === '[true,true,false]' && file.classification[1].lapValid === undefined);
check('a lapped car has only its laps', file.classification[2].lapTimesMs.length === 2);
check('a missing lap is null', file.classification[1].lapTimesMs[2] === null);
check('a car with no lap log gets gaps', JSON.stringify(file.classification[3].lapTimesMs) === '[null]');
check('calls by number, drivers by code', file.calls.map((c) => `${c.n}${c.kind}:${c.driver}>${c.other}`).join(' ') === '1investigation:BOB>CAR 2time_penalty:BOB>CAR');
check('times rounded to the ms', file.calls[1].atS === 120.123);
check('incidents by code', file.incidents[0].cars.join() === 'BOB,CAR' && file.incidents[0].points.BOB === 4 && file.incidents[0].calls[0].driver === 'BOB');
check('JSON round trip', JSON.stringify(JSON.parse(JSON.stringify(file))) === JSON.stringify(file));

// A timed race: minutes, and the leader's laps
const timed = buildResultsFile({ ...input, start: { ...start, raceMinutes: 30 }, totalLaps: 19 });
check('timed race', timed.session.minutes === 30 && timed.session.laps === 19);

// ---- CSV ----------------------------------------------------------------------------------------------------------
const csv = resultsCsv(file);
const lines = csv.trimEnd().split('\r\n');
check('CSV: a header and a row a car', lines.length === 5, `${lines.length}`);
check('CSV: lap columns', lines[0].endsWith('Lap 1,Lap 2,Lap 3'));
check('CSV: number and team', lines[0].startsWith('Position,Number,Code,Driver,Team,AI,') && lines[1].startsWith('1,07,ALP,') && lines[1].includes(',Northlight,'));
check('CSV: quotes escaped', lines[1].includes('"Alp, ""the"" driver"'));
check('CSV: a formula is defused', lines[2].includes(`"'=HYPERLINK(""x"")"`), lines[2]);
check('CSV: times', lines[1].includes(',4:32.500,272.5,') && lines[2].includes('1:30.500'));

// ---- Discord ------------------------------------------------------------------------------------------------------
const post = resultsDiscord(file);
check('Discord: heading', post.startsWith('**Race results: Spielberg** · 3 laps'));
check('Discord: winner time, gap, lapped, DNF', post.includes('4:32.500') && post.includes('+7.750') && post.includes('+1 lap') && post.includes('DNF'));
check('Discord: penalty and fastest lap', post.includes('+5s pen.') && post.includes('Fastest lap: ALP 1:29.900'));
check('Discord: in a code block', (post.match(/```/g) ?? []).length === 2);
check('Discord: provisional', resultsDiscord({ ...file, session: { ...file.session, final: false } }).includes('· Provisional'));

// A full grid of long names still fits one message
const many = buildResultsFile({
  ...input,
  results: Array.from({ length: 24 }, (_, i) => entry({ position: i + 1, id: `x${i}`, driverCode: `D${String(i).padStart(2, '0')}`, name: 'A very long driver name indeed '.repeat(3), finishTimeS: 300 + i, gapS: i ? i : null })),
});
const big = resultsDiscord(many);
check('Discord: 24 cars fit one message', big.length <= DISCORD_MAX_CHARS && big.includes('P24'), `${big.length} chars`);
const huge = resultsDiscord({ ...many, classification: [...many.classification, ...many.classification, ...many.classification] });
check('Discord: a field too big is cut from the back', huge.length <= DISCORD_MAX_CHARS && !huge.includes('P24\n') && (huge.match(/```/g) ?? []).length === 2, `${huge.length} chars`);

// ---- Names and times ----------------------------------------------------------------------------------------------
check('file name', resultsFileName(file, 'json') === 'librecorsa-spielberg-2026-12-08-r-123.json', resultsFileName(file, 'json'));
check('race time over an hour', formatResultTime(3725.5) === '1:02:05.500' && formatResultTime(65.004) === '1:05.004');

if (failures.length) {
  console.error(`\n${failures.length} failed`);
  process.exit(1);
}
console.log('\nAll results export checks passed');
