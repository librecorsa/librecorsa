/**
 * Checks of what the game does with Race A, B and C: places taken ahead (src/lib/sim/race-bookings.ts), the answers of
 * the site's API as it reads them (src/lib/net/series-client.ts), a race's next start, and the rules said before it.
 *
 *   npx tsx scripts/verify/verify-race-bookings.ts
 */
import { mock } from 'node:test';
import { seriesWaiting } from '../../cloudflare/api/races';
import { minuteDate } from '../../src/components/races/local-time';
import { trialEventById } from '../../src/lib/net/qualifying-events';
import { countdownLabel, RACE_JOIN_CUTOFF_MS } from '../../src/lib/net/race-schedule';
import { CALL_BEFORE_MS, RACE_SERIES_IDS, SERIES_TICK_S, seriesSlotFrom, type RaceSeriesId } from '../../src/lib/net/race-series';
import { parseRaceWaiting } from '../../src/lib/net/race-results';
import { parseChampionship, parseSeriesBoard, parseTrialSpread, placeOnGrid } from '../../src/lib/net/series-client';
import { raceOf } from '../../src/lib/net/series-rotation';
import { nextStartOf, RaceBookings, type BookableRace, type BookingHost, type BookingLoss, type BookingSocket } from '../../src/lib/sim/race-bookings';
import { scheduledRaceRules } from '../../src/lib/sim/race-entry';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (!ok) failed++;
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${!ok && detail !== undefined ? `: ${JSON.stringify(detail)}` : ''}`);
}

const MIN = 60_000;
const DAY = 86_400_000;
/** Wednesday 6 January 2027, 13:00 UTC */
const T0 = Date.UTC(2027, 0, 6, 13);

/** The series' next start from `fromMs` on, as the Races screen offers it */
function raceFrom(id: RaceSeriesId, fromMs: number): BookableRace {
  const slot = seriesSlotFrom(id, fromMs);
  const { lapS: _lapS, ...race } = raceOf(slot.index, SERIES_TICK_S);
  return { ...race, index: slot.index, startsMs: slot.startsMs, series: id } as BookableRace;
}

class Socket implements BookingSocket {
  public readyState: 0 | 1 | 2 | 3 = 1;
  public sent: string[] = [];
  public closed = false;
  public onmessage: ((ev: { data: unknown }) => void) | null = null;
  public onclose: (() => void) | null = null;
  constructor(public readonly url: string) {}
  public send(data: unknown): void {
    this.sent.push(String(data));
  }
  public close(): void {
    this.closed = true;
    this.readyState = 3;
  }
  public says(message: unknown): void {
    this.onmessage?.({ data: typeof message === 'string' ? message : JSON.stringify(message) });
  }
  /** The line drops */
  public drops(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

let nowMs = T0;
/** Time goes by, a second at a time, timers and clock together */
function pass(ms: number): void {
  for (let left = ms; left > 0; left -= 1000) {
    nowMs += Math.min(left, 1000);
    mock.timers.tick(Math.min(left, 1000));
  }
}

function game(): { bookings: RaceBookings; sockets: Socket[]; lost: BookingLoss[]; host: { peer: string; url: boolean } } {
  const sockets: Socket[] = [];
  const lost: BookingLoss[] = [];
  const host = { peer: 'peer_1', url: true };
  let tokens = 0;
  const given: BookingHost = {
    peerId: () => host.peer,
    url: (index, token) => (host.url ? `wss://x/api/races/${index}?peer=${host.peer}&token=${token}` : null),
    hello: (race) => [{ t: 'hello', vehicle: race.vehicle }],
    newToken: () => `secret${++tokens}`,
    open: (url) => {
      const s = new Socket(url);
      sockets.push(s);
      return s;
    },
    now: () => nowMs,
  };
  const bookings = new RaceBookings(given);
  bookings.onLost = (l) => lost.push(l);
  return { bookings, sockets, lost, host };
}

mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });

console.log('A place taken ahead');
{
  nowMs = T0 + 1 * MIN;
  const { bookings, sockets, lost } = game();
  const race = raceFrom('a', T0 + 15 * MIN);
  let told = 0;
  const off = bookings.subscribe(() => told++);
  check('is asked for at the race\'s own server, with a secret', bookings.book(race) && sockets.length === 1 && sockets[0].url.includes(`/races/${race.index}?`) && sockets[0].url.includes('token=secret1'));
  check('... and is not held before the server has answered', bookings.of(race.index)?.state === 'asking');
  const before = bookings.current();
  sockets[0].says({ t: 'welcome' });
  check('is held once it lets the player in, who says which car they bring', bookings.of(race.index)?.state === 'held' && sockets[0].sent[0] === JSON.stringify({ t: 'hello', vehicle: race.vehicle }));
  check('... and the screens hear of it', told === 2 && bookings.current() !== before);
  sockets[0].says('pong');
  sockets[0].says({ type: 'lobby', players: [] });
  sockets[0].says('{not json');
  check('the lobby\'s own talk leaves it alone', bookings.of(race.index)?.state === 'held' && lost.length === 0);
  check('the same race again takes no second place', bookings.book(race) && sockets.length === 1);
  pass(60_000);
  check('a sign of life keeps the line open', sockets[0].sent.filter((m) => m === 'ping').length === 2, sockets[0].sent);
  sockets[0].drops();
  check('a dropped line is said', bookings.of(race.index)?.state === 'asking');
  pass(1_000);
  check('... and opened again a second later, with the same secret', sockets.length === 2 && sockets[1].url === sockets[0].url);
  sockets[1].says({ t: 'welcome' });
  check('... and the place is held again', bookings.of(race.index)?.state === 'held');
  check('nobody is called while the start is far', bookings.of(race.index)?.called === false);
  pass(race.startsMs - CALL_BEFORE_MS - nowMs);
  check('five minutes before the lights the player is called', bookings.of(race.index)?.called === true && race.startsMs - nowMs === 5 * MIN);
  const place = bookings.take(race.index);
  check('going hands over the race and the secret', place?.index === race.index && place.token === 'secret1' && bookings.current().length === 0);
  check('... with the place kept under the player until their own line is there', !sockets[1].closed);
  pass(15_000);
  check('... and closed after', sockets[1].closed);
  check('nothing is told as lost', lost.length === 0);
  off();
}
{
  nowMs = T0 + 1 * MIN;
  const { bookings, sockets, lost, host } = game();
  const race = raceFrom('b', nowMs);
  bookings.book(race);
  sockets[0].says({ t: 'welcome' });
  pass(race.startsMs - RACE_JOIN_CUTOFF_MS - nowMs);
  check('a call without an answer frees the place as the entries close', bookings.current().length === 0 && sockets[0].closed && lost.length === 1 && lost[0].why === 'unanswered');
  const c = raceFrom('c', nowMs);
  bookings.book(c);
  sockets[1].says({ t: 'notime' });
  const refused = lost[1];
  check('a place the server refuses is told, with its reason', bookings.current().length === 0 && refused?.why === 'refused' && refused.code === 'notime');
  const a = raceFrom('a', nowMs + 6 * MIN);
  bookings.book(a);
  sockets[2].says({ t: 'welcome' });
  host.peer = 'peer_2';
  bookings.take(a.index);
  check('a place taken under another player id is let go at once', sockets[2].closed);
  host.url = false;
  const next = raceFrom('a', nowMs + 30 * MIN);
  bookings.book(next);
  check('with the races off the place is asked for again later', sockets.length === 3 && bookings.of(next.index)?.state === 'asking');
  host.url = true;
  pass(1_000);
  check('... and then opened', sockets.length === 4);
  bookings.cancel(next.index);
  check('a place given up is closed, and not told as lost', sockets[3].closed && bookings.current().length === 0 && lost.length === 2);
}

console.log('Two races at once');
{
  nowMs = T0 + 1 * MIN;
  const { bookings } = game();
  const b = raceFrom('b', T0 + 9 * MIN); // 13:10
  const a = raceFrom('a', T0 + 15 * MIN); // 13:15
  const later = raceFrom('a', T0 + 45 * MIN); // 13:45
  check('the races are the ones meant', [b, a, later].map((r) => new Date(r.startsMs).toISOString().slice(11, 16)).join() === '13:10,13:15,13:45');
  bookings.book(b);
  check('a race that overlaps one entered can\'t be entered', bookings.clash(a)?.race.index === b.index && !bookings.book(a));
  check('... nor does a race clash with itself', bookings.clash(b) === null);
  check('one after it can', bookings.clash(later) === null && bookings.book(later));
  check('the soonest is first', bookings.current().map((x) => x.race.index).join() === [b.index, later.index].join());
  nowMs = raceFrom('a', T0 + 60 * MIN).startsMs - RACE_JOIN_CUTOFF_MS;
  check('a race whose entries are closed can\'t be entered', !bookings.book(raceFrom('a', T0 + 60 * MIN)));
  bookings.clear();
  check('all places can be given up', bookings.current().length === 0);
}
mock.timers.reset();

console.log('The answers the game reads');
async function answers(): Promise<void> {
  const races = {
    idFromName: (n: string) => n,
    get: () => ({ fetch: async () => new Response(JSON.stringify({ waiting: 11, names: ['Ana', 'Ben'], seats: 20 })) }),
  };
  const body: unknown = JSON.parse(JSON.stringify(await seriesWaiting(races as never, undefined, new URL('https://x/api/races/waiting'), T0)));
  // The device's clock is 7 s ahead of the server's
  const board = parseSeriesBoard(body, T0 + 7_000);
  check('the server\'s own answer reads', board !== null);
  if (!board) return;
  check(
    'every race has its number (in the millions), its start on this device\'s clock and its drivers',
    RACE_SERIES_IDS.every((id) => board[id].index === seriesSlotFrom(id, T0 + RACE_JOIN_CUTOFF_MS).index && board[id].startsMs === board[id].index * SERIES_TICK_S * 1000 + 7_000 && board[id].waiting === 11 && board[id].seats === 20),
  );
  check('the race carries its series and its number', RACE_SERIES_IDS.every((id) => board[id].race.series === id && board[id].race.index === board[id].index));
  check('... Race B and C their board, and Race A has no qualifying', (['b', 'c'] as const).every((id) => board[id].qualifying !== null && board[id].race.combo === board[id].qualifying?.id) && board.a.qualifying === null && board.a.race.combo === undefined);
  check('Race C says its time, its stop and its running clock', board.c.race.raceMinutes === 45 && board.c.race.pitStops === 1 && board.c.race.timeScale === 5 && board.a.race.pitStops === undefined);
  check('the days to come are there, and Race A\'s next four starts', board.a.then.length === 0 && board.b.then.length === 4 && board.c.then.length === 1, [board.a.then.length, board.b.then.length, board.c.then.length]);
  check('... on this device\'s clock, a quarter of an hour apart', board.a.soon?.length === 4 && board.a.soon.every((s, i) => s.fromMs === board.a.startsMs + (i + 1) * 15 * MIN), board.a.soon);
  check('a race\'s qualifying is a time trial the game finds by its id', board.b.qualifying !== null && trialEventById(board.b.qualifying.id)?.trackId === board.b.race.trackId);
  check('the older answer\'s reader passes it on', parseRaceWaiting(body, T0)?.series?.a.index === board.a.index && parseRaceWaiting(body, T0)?.waiting === 33);
  const spoiled = (change: (s: Record<RaceSeriesId, Record<string, unknown>>) => void): unknown => {
    const copy = JSON.parse(JSON.stringify(body)) as { series: Record<RaceSeriesId, Record<string, unknown>> };
    change(copy.series);
    return copy;
  };
  check('an answer without one of the three is none', parseSeriesBoard(spoiled((s) => delete (s as Partial<typeof s>).c), T0) === null);
  check('... nor one whose race is another\'s', parseSeriesBoard(spoiled((s) => (s.a = s.b)), T0) === null);
  check('... nor one on a car this game doesn\'t know', parseSeriesBoard(spoiled((s) => ((s.a.race as Record<string, unknown>).vehicle = 'spaceship')), T0) === null);
  check('a server on the clock before them has no races of the three', parseSeriesBoard({ now: T0, waiting: 3, names: [] }, T0) === null && parseRaceWaiting({ now: T0, waiting: 3, names: [] }, T0)?.series === undefined);

  const table = parseChampionship({ week: '2027-W01', startsMs: 1, endsMs: 2, total: 40, rows: [{ rank: 1, name: 'Ana', points: 120, races: 4, wins: 2 }, { rank: 2, points: 3 }], me: null });
  check('the championship reads, a broken line left out', table?.rows.length === 1 && table.total === 40 && table.rows[0].points === 120 && table.me === null);
  check('something else is no championship', parseChampionship({ ok: false }) === null);
  check('a trial\'s spread reads', parseTrialSpread({ drivers: 3, spread: { fastestMs: 90_000, step: 0.005, bars: [2, 0, 1] } })?.spread.bars.join() === '2,0,1');
  check('an empty board has none', parseTrialSpread({ drivers: 0, spread: null }) === null);
}

function rules(): void {
  console.log('Around a race');
  const grid = { cars: 6, timesMs: [90_000, 91_000, 92_000, 95_000] };
  check('a time\'s place on the last grid', placeOnGrid(91_500, grid) === 3 && placeOnGrid(89_000, grid) === 1 && placeOnGrid(99_000, grid) === 5);
  check('... none without a time or a grid', placeOnGrid(null, grid) === null && placeOnGrid(90_000, null) === null);
  // Race B's: Race A is on another car and circuit at its next start (verify-race-a-deal.ts)
  const race = raceFrom('b', T0);
  const again = nextStartOf(race, race.startsMs + 9 * MIN);
  check('the same race again is its next start, on the same car and circuit', again?.startsMs === race.startsMs + 30 * MIN && again.trackId === race.trackId && again.index === race.index + 6);
  const slow = { ...race, startsMs: race.startsMs - 40_000 };
  check('... on this device\'s clock, 40 s behind the server\'s', nextStartOf(slow, slow.startsMs + 9 * MIN)?.startsMs === slow.startsMs + 30 * MIN);
  const last = raceFrom('b', Math.floor(T0 / DAY) * DAY + DAY - 20 * MIN);
  check('... and none once the day has changed them', nextStartOf(last, last.startsMs + 9 * MIN) === null);
  check('... nor for a race of the older clock', nextStartOf({ ...race, series: undefined }, T0) === null && nextStartOf(null, T0) === null);
  const c = raceFrom('c', T0);
  const day = scheduledRaceRules(c, T0, undefined, false);
  const lights = scheduledRaceRules(c, T0, undefined, true);
  check('Race C runs from midday to dusk at the latest in a car without headlights', day.timeOfDay === 'midday' && day.timeOfDayEnd !== 'night' && day.ownSetup && day.pitStops === 1, day);
  check('... and into the evening in one with them', lights.timeOfDay === 'golden_hour' && lights.timeOfDayEnd !== 'golden_hour', lights);
  const a = scheduledRaceRules(raceFrom('a', T0), T0);
  check('Race A stands still, on the car\'s own setup', a.timeOfDayEnd === undefined && a.timeScale === undefined && !a.ownSetup && a.pitStops === undefined);
  check('a countdown over an hour says the hours', countdownLabel(T0 + 71 * MIN + 46_000, T0) === '1:11:46' && countdownLabel(T0 + 59 * MIN + 59_000, T0) === '59:59' && countdownLabel(T0, T0 + 5) === '0:00');
  check('a start half a second early still reads as its minute', minuteDate(T0 - 480).getTime() === T0 && minuteDate(T0 + 700).getTime() === T0);
}

void answers().then(() => {
  rules();
  console.log(failed ? `\n${failed} check(s) failed` : '\nall race booking checks passed');
  process.exit(failed ? 1 : 0);
});
