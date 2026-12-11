/**
 * Headless checks of a scheduled race's splits (src/lib/net/race-splits.ts): a full race server sends the next car on
 * to Split 2, 3… through the Worker (cloudflare/api/index.ts `routeRaceSocket`), in the order the cars came; each split
 * makes its own grid on the same circuit and car; a car getting back into a race under way finds its own split; and a
 * game that knows nothing of splits still gets the welcome, lobby and start it always did.
 *
 *   npx tsx scripts/verify/verify-race-splits.ts
 *
 * The Durable Objects run as RaceServers on stand-in state (scripts/lib/fake-cloudflare.ts), on the test's clock.
 */
import { raceWaiting, routeRaceSocket } from '../../cloudflare/api/index';
import { RaceServer } from '../../cloudflare/api/race';
import { RACE_ID_RE } from '../../cloudflare/api/steward-log';
import type { Env } from '../../cloudflare/api/types';
import { RACE_COUNTDOWN_MS, RACE_SCHEDULE_VERSION, raceSlot } from '../../src/lib/net/race-schedule';
import { scheduledRace, type ScheduledRace } from '../../src/lib/net/race-rotation';
import { MAX_RACE_SPLITS, PAIR_HEADER, raceObjectName, SPILL_HEADER, SPILL_STATUS, splitOf, splitRaceId, storedSplitRaceId } from '../../src/lib/net/race-splits';
import { parseRaceWaiting } from '../../src/lib/net/race-results';
import { reportRaceId } from '../../src/lib/net/report-client';
import { raceSeatsOn } from '../../src/lib/net/grid-slots';
import { PROTOCOL_VERSION, sanitizeControl, sanitizeLobby, type LobbyState, type RaceStartInfo } from '../../src/lib/net/wire';
import { FakeSocket, fakeState } from '../lib/fake-cloudflare';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(74)} ${detail}`);
  if (!ok) failures.push(name);
};

// The Workers runtime's globals the race server uses
Object.assign(globalThis, {
  WebSocketRequestResponsePair: class {
    constructor(
      public request: string,
      public response: string,
    ) {}
  },
  WebSocketPair: class {
    0 = new FakeSocket();
    1 = new FakeSocket();
  },
});

const SLOT_S = 900;
const V = String(PROTOCOL_VERSION);
const token = (c: string) => c.repeat(16);
const lobbyOf = (ws: FakeSocket): LobbyState | undefined =>
  [...ws.sent].reverse().map((m) => sanitizeControl(m.ctl)).find((c) => c?.type === 'lobby')?.lobby as LobbyState | undefined;
const startOf = (ws: FakeSocket): RaceStartInfo | undefined =>
  [...ws.sent].reverse().map((m) => sanitizeControl(m.ctl)).find((c) => c?.type === 'start')?.start as RaceStartInfo | undefined;
const welcomeOf = (ws: FakeSocket) => ws.sent.find((m) => m.t === 'welcome') as Record<string, unknown> | undefined;

/** A race namespace of real race servers on stand-in state, one per object name, on the clock `now` */
function racesOf(now: () => number) {
  const objects = new Map<string, { server: RaceServer; state: ReturnType<typeof fakeState> }>();
  const fetched: string[] = [];
  const objectOf = (name: string) => {
    let o = objects.get(name);
    if (!o) {
      const state = fakeState();
      o = { server: new RaceServer(state, {} as Env, now, 'inline'), state };
      objects.set(name, o);
    }
    return o;
  };
  const ns = {
    idFromName: (name: string) => ({ toString: () => name }),
    get: (id: { toString(): string }) => ({
      fetch: async (r: Request) => {
        fetched.push(`${id.toString()} ${new URL(r.url).search}`);
        // (Node refuses a 101 Response: a socket taken shows in the object's own list of sockets)
        return objectOf(id.toString())
          .server.fetch(r)
          .catch(() => new Response('taken', { status: 200 }));
      },
    }),
  };
  /** The cars' sockets an object took (not the ones it refused), and what was sent on them */
  const cars = (name: string) => (objects.get(name)?.state.sockets ?? []).filter((s) => s.tags.includes('car'));
  return { ns: ns as unknown as Parameters<typeof routeRaceSocket>[0], objects, objectOf, cars, fetched };
}

/** A race socket request as the game makes it (the Worker adds the slot) */
const socketRequest = (peer: string, tok: string, extra = '') =>
  new Request(`https://librecorsa.org/api/races/next?peer=${peer}&token=${tok}&v=${V}&sched=${RACE_SCHEDULE_VERSION}${extra}`, { headers: { Upgrade: 'websocket' } });

async function main() {
  // A GT3 race (its seats from its circuit's grid)
  let slot = raceSlot(Math.ceil(Date.UTC(2026, 11, 3, 18, 15) / (SLOT_S * 1000)), SLOT_S);
  let race: ScheduledRace = scheduledRace(slot.index, SLOT_S);
  for (let i = 0; i < 96 && raceSeatsOn(race.trackId) > 20; i++) {
    slot = raceSlot(slot.index + 1, SLOT_S);
    race = scheduledRace(slot.index, SLOT_S);
  }
  const seats = raceSeatsOn(race.trackId);
  let nowMs = slot.startsMs - 5 * 60_000;
  const now = () => nowMs;

  // The names and ids
  check('split names: Split 1 keeps the race object, race id and stored id races always had', raceObjectName(SLOT_S, 7, 1) === 'race-900-7' && splitRaceId(7, 1) === 'race7' && storedSplitRaceId(1000000000000, 7, 1) === 'open-1000000000000-7');
  check('split names: Split 2 and on have their own', raceObjectName(SLOT_S, 7, 2) === 'race-900-7-s2' && splitRaceId(7, 3) === 'race7s3' && storedSplitRaceId(1000000000000, 7, 2) === 'open-1000000000000-7-s2');
  check('split numbers: only 2..MAX_RACE_SPLITS, anything else is Split 1', splitOf('2') === 2 && splitOf(String(MAX_RACE_SPLITS)) === MAX_RACE_SPLITS && splitOf('1') === 1 && splitOf(String(MAX_RACE_SPLITS + 1)) === 1 && splitOf('x') === 1 && splitOf(null) === 1);
  check('race control\'s log and the admin pages take a split\'s race id', RACE_ID_RE.test('open-1794399600000-1495333') && RACE_ID_RE.test('open-1794399600000-1495333-s2') && !RACE_ID_RE.test('open-1794399600000-1495333-x2'));
  check(
    'a report from a split names that split\'s stored race (Split 1 as before)',
    reportRaceId({ id: 'race1495333', lightsStartHostMs: 1794399600000 } as RaceStartInfo, true) === 'open-1794399600000-1495333' &&
      reportRaceId({ id: 'race1495333s2', lightsStartHostMs: 1794399600000 } as RaceStartInfo, true) === 'open-1794399600000-1495333-s2',
  );

  // A full split sends the next car on, without taking its socket; asked without `spill` it refuses as always
  {
    const state = fakeState();
    const server = new RaceServer(state, {} as Env, now, 'inline');
    for (let i = 0; i < seats; i++) await server.connect(new FakeSocket(), `peer_${i}`, token('p'), slot, V);
    const spilled = new FakeSocket();
    const outcome = await server.connect(spilled, 'peer_more', token('p'), slot, V, null, String(RACE_SCHEDULE_VERSION), { spill: true });
    check(`with ${seats} seated, car ${seats + 1} is sent on to the next split`, outcome === 'next' && spilled.sent.length === 0 && spilled.closed === null && !state.sockets.includes(spilled), outcome);
    check('and the split remembers it spilled', state.store.get('spilled') === true);
    const refused = new FakeSocket();
    const last = await server.connect(refused, 'peer_last', token('p'), slot, V);
    check('a full split asked without spill (the last split) says "full", as a race always did', last === 'taken' && refused.last()?.t === 'full');
  }

  // Through the Worker: cars fill Split 1, then Split 2, in the order they came
  const r = racesOf(now);
  const extra = 3;
  for (let i = 0; i < seats + extra; i++) {
    const res = await routeRaceSocket(r.ns, socketRequest(`peer_${i}`, token('a')), SLOT_S, slot.index);
    if (res.status === SPILL_STATUS) check(`car ${i} was handed a spill answer`, false);
  }
  const s1 = raceObjectName(SLOT_S, slot.index, 1);
  const s2 = raceObjectName(SLOT_S, slot.index, 2);
  const s3 = raceObjectName(SLOT_S, slot.index, 3);
  const inS1 = r.cars(s1);
  const inS2 = r.cars(s2);
  check(`Split 1 takes the first ${seats} cars`, inS1.length === seats, `${inS1.length}`);
  check(`Split 2 takes the next ${extra}, and no Split 3 is opened`, inS2.length === extra && !r.objects.has(s3), `${inS2.length}`);
  const peersOf = (sockets: FakeSocket[]) => sockets.map((s) => (s.deserializeAttachment() as { peer: string }).peer);
  check(
    'in the order they came: Split 1 the first, Split 2 the later',
    peersOf(inS1).join() === Array.from({ length: seats }, (_, i) => `peer_${i}`).join() && peersOf(inS2).join() === Array.from({ length: extra }, (_, i) => `peer_${seats + i}`).join(),
  );
  const w2 = welcomeOf(inS2[0]);
  const w1 = welcomeOf(inS1[0]);
  check('Split 2\'s welcome says which split and how many it seats', w2?.split === 2 && w2?.seats === seats && w1?.split === 1 && w1?.seats === seats, JSON.stringify({ s1: w1?.split, s2: w2?.split, seats: w2?.seats }));
  check(
    'and is a welcome a game that knows nothing of splits takes (same index, start, race)',
    typeof w2?.startsMs === 'number' && typeof w2?.now === 'number' && w2?.index === slot.index && w2?.startsMs === w1?.startsMs && JSON.stringify(w2?.race) === JSON.stringify(w1?.race),
  );
  // The game only reads a welcome or a car-class error from `t`; anything else ends its entry (multiplayer-sync.ts)
  check('no split sends a car a `t` the game would read as a refusal', [...inS1, ...inS2].every((s) => s.sent.every((m) => m.t === undefined || m.t === 'welcome')));
  // The cars say hello, as the game does, and the lobbies list them
  for (const [i, ws] of [...inS1, ...inS2].entries()) {
    const peer = (ws.deserializeAttachment() as { peer: string }).peer;
    const object = i < seats ? r.objectOf(s1) : r.objectOf(s2);
    await object.server.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'hello', name: `Driver ${i}`, code: 'DRV', color: '#123456', vehicle: race.vehicle }, from: peer }));
  }
  const l2 = lobbyOf(inS2[0]);
  const l1 = lobbyOf(inS1[0]);
  check('Split 2\'s lobby lists its own cars, says its split and seats', l2?.players.length === extra && l2?.split === 2 && l2?.seats === seats && l1?.players.length === seats && l1?.split === 1, `${l2?.players.length} ${l2?.split} ${l2?.seats}`);
  check('the lobby\'s split and seats survive the game\'s own check of it', sanitizeLobby(JSON.parse(JSON.stringify(l2)))?.split === 2 && sanitizeLobby(JSON.parse(JSON.stringify(l2)))?.seats === seats);
  check('Split 2 runs the same circuit and car', l2?.settings.trackId === l1?.settings.trackId && l2?.settings.vehicle === l1?.settings.vehicle && l2?.settings.laps === l1?.settings.laps);

  // The caller can't pick a split: the Worker sets `split` and `spill` itself
  {
    const before = r.cars(s2).length;
    await routeRaceSocket(r.ns, socketRequest('peer_sneak', token('s'), '&split=5&spill=0'), SLOT_S, slot.index);
    const asked = r.fetched.filter((f) => f.includes('peer_sneak'));
    check(
      'a caller asking for Split 5 is routed from Split 1 like anyone (and lands in Split 2)',
      asked[0]?.startsWith(`${s1} `) && !asked[0].includes('split=') && asked[0].includes('spill=1') && r.cars(s2).length === before + 1 && !r.objects.has(raceObjectName(SLOT_S, slot.index, 5)),
      asked.join(' | '),
    );
  }

  // Split 2 takes Split 1's pair, even where it differs from what Split 2 would work out itself
  {
    const rr = racesOf(now);
    const own = rr.objectOf(s1);
    const pair = { ...race, laps: race.laps + 2 };
    own.state.store.set('meta', { index: slot.index, startsMs: slot.startsMs, pair });
    for (let i = 0; i < seats + 1; i++) await routeRaceSocket(rr.ns, socketRequest(`peer_q${i}`, token('q')), SLOT_S, slot.index);
    const meta2 = rr.objectOf(s2).state.store.get('meta') as { pair?: ScheduledRace; split?: number } | undefined;
    check('Split 2 runs the pair Split 1 has (handed on by the Worker)', meta2?.pair?.laps === pair.laps && meta2?.split === 2, `${meta2?.pair?.laps} vs ${pair.laps}`);
    // A pair header that is not one for this slot is not taken
    const st = fakeState();
    const srv = new RaceServer(st, {} as Env, now, 'inline');
    await srv
      .fetch(
        new Request(`https://x/api/races/next?peer=peer_h&token=${token('h')}&v=${V}&sched=${RACE_SCHEDULE_VERSION}&slot=${slot.index}&slotS=${SLOT_S}&split=2`, {
          headers: { Upgrade: 'websocket', [PAIR_HEADER]: JSON.stringify({ ...pair, index: slot.index + 1 }) },
        }),
      )
      .catch(() => null);
    const meta = st.store.get('meta') as { pair?: ScheduledRace } | undefined;
    check('a pair for another slot is not taken: the split works its own out', meta?.pair?.laps === race.laps && meta?.pair?.index === slot.index);
  }

  // A look at the next race counts every split
  {
    const res = await raceWaiting(r.ns, SLOT_S, new URL('https://librecorsa.org/api/races/waiting'), slot.startsMs - 5 * 60_000 - 1);
    const client = parseRaceWaiting({ ...res, now: Date.now() });
    check(
      'the waiting count covers every split, with each split\'s count and the seats',
      res.waiting === seats + extra && res.splits.join() === `${seats},${extra}` && res.seats === seats,
      JSON.stringify({ waiting: res.waiting, splits: res.splits, seats: res.seats }),
    );
    check('and the game reads them', client?.seats === seats && client?.splits?.join() === `${seats},${extra}` && client?.waiting === seats + extra);
    check('an answer from an older server (no seats or splits) still reads', parseRaceWaiting({ waiting: 2, names: ['Al'], races: [] })?.seats === undefined && parseRaceWaiting({ waiting: 2, names: [], races: [] })?.waiting === 2);
  }

  // The grid: each split makes its own, at the same moment, with its own race id (of the cars still heard from: each
  // pings as the game does)
  nowMs = slot.startsMs - RACE_COUNTDOWN_MS;
  for (const name of [s1, s2]) {
    for (const ws of r.cars(name)) {
      const peer = (ws.deserializeAttachment() as { peer: string }).peer;
      await r.objectOf(name).server.webSocketMessage(ws, JSON.stringify({ ctl: { type: 'ping', t0: 1 }, from: peer }));
    }
  }
  await r.objectOf(s1).server.alarm();
  await r.objectOf(s2).server.alarm();
  const st1 = startOf(r.cars(s1)[0]);
  const st2 = startOf(r.cars(s2)[0]);
  check(
    'each split makes its own grid of its own cars',
    st1?.grid.length === seats && st2?.grid.length === extra && !st2.grid.some((p) => st1.grid.includes(p)),
    `${st1?.grid.length} + ${st2?.grid.length}`,
  );
  check('with the same lights, circuit and car', st1 !== undefined && st1.lightsStartHostMs === st2?.lightsStartHostMs && st1.trackId === st2?.trackId && st1.vehicle === st2?.vehicle);
  check('and race ids of their own (Split 1 the one races always had)', st1?.id === `race${slot.index}` && st2?.id === `race${slot.index}s2`, `${st1?.id} ${st2?.id}`);

  // Getting back into a race under way: a car of Split 2 finds Split 2, through Split 1
  nowMs = slot.startsMs + 60_000;
  const back = 'peer_' + (seats + 1);
  const backSocketsBefore = r.cars(s2).length;
  await routeRaceSocket(r.ns, new Request(`https://librecorsa.org/api/races/${slot.index}?peer=${back}&token=${token('a')}&v=${V}&sched=${RACE_SCHEDULE_VERSION}`, { headers: { Upgrade: 'websocket' } }), SLOT_S, slot.index);
  const backWs = r.cars(s2).slice(backSocketsBefore)[0];
  check('a Split 2 car back in the race under way gets back into Split 2', backWs !== undefined && backWs.sent.some((m) => m.t === 'welcome' && m.split === 2) && !backWs.sent.some((m) => m.t === 'started'));
  // A car no split had is refused as one late for a race under way, by the last split asked
  {
    const before = r.objectOf(s2).state.sockets.length;
    await routeRaceSocket(r.ns, socketRequest('peer_stranger', token('z')), SLOT_S, slot.index);
    const told = r.objectOf(s2).state.sockets.slice(before)[0];
    check('a car no split had, after the start, is told "started" (and opens no Split 3)', told?.last()?.t === 'started' && !r.objects.has(s3), String(told?.last()?.t));
  }
  // A car of Split 1 under the wrong token: refused by Split 1, not sent on
  {
    const before = r.objectOf(s1).state.sockets.length;
    const res = await routeRaceSocket(r.ns, socketRequest('peer_0', token('w')), SLOT_S, slot.index);
    const told = r.objectOf(s1).state.sockets.slice(before)[0];
    check('a car on Split 1\'s grid with another token is refused there, never sent on', res.status !== SPILL_STATUS && (told?.last()?.t === 'taken' || told?.last()?.t === 'started') && r.fetched.filter((f) => f.includes('peer_0') && f.startsWith(`${s2} `)).length === 0);
  }

  // The last split refuses as full
  {
    const rr = racesOf(() => slot.startsMs - 5 * 60_000);
    for (let n = 1; n < MAX_RACE_SPLITS; n++) rr.objectOf(raceObjectName(SLOT_S, slot.index, n)).state.store.set('spilled', true);
    // Every split full: fill them straight
    for (let n = 1; n <= MAX_RACE_SPLITS; n++) {
      const o = rr.objectOf(raceObjectName(SLOT_S, slot.index, n));
      for (let i = 0; i < seats; i++) await o.server.connect(new FakeSocket(), `peer_${n}_${i}`, token('f'), slot, V, null, String(RACE_SCHEDULE_VERSION), { split: n });
    }
    const res = await routeRaceSocket(rr.ns, socketRequest('peer_toomany', token('t')), SLOT_S, slot.index);
    const last = rr.objectOf(raceObjectName(SLOT_S, slot.index, MAX_RACE_SPLITS)).state.sockets.find((s) => (s.deserializeAttachment() as { peer?: string } | null)?.peer === undefined && s.last()?.t === 'full');
    check(`with all ${MAX_RACE_SPLITS} splits full, the last one says "full"`, res.status !== SPILL_STATUS && last !== undefined && rr.fetched.filter((f) => f.includes('peer_toomany')).length === MAX_RACE_SPLITS);
    check('a spill answer is the race server\'s own (marked)', SPILL_STATUS === 409 && SPILL_HEADER.length > 0);
  }

  // Split spills in RaceServer.fetch() must NOT construct or abandon a WebSocketPair
  {
    const g = globalThis as unknown as { WebSocketPair: new () => { 0: FakeSocket; 1: FakeSocket } };
    const OrigPair = g.WebSocketPair;
    let pairCount = 0;
    g.WebSocketPair = class {
      0 = new FakeSocket();
      1 = new FakeSocket();
      constructor() {
        pairCount++;
      }
    };
    try {
      const spillState = fakeState();
      const spillNow = slot.startsMs - 5 * 60_000;
      const spillSrv = new RaceServer(spillState, {} as Env, () => spillNow, 'inline');
      for (let i = 0; i < seats; i++) await spillSrv.connect(new FakeSocket(), `peer_sp${i}`, token('s'), slot, V);
      pairCount = 0;
      const spillRes = await spillSrv.fetch(
        new Request(`https://x/api/races/next?peer=peer_overflow&token=${token('o')}&v=${V}&sched=${RACE_SCHEDULE_VERSION}&slot=${slot.index}&slotS=${SLOT_S}&spill=1`, {
          headers: { Upgrade: 'websocket' },
        }),
      );
      check(
        'RaceServer.fetch returns SPILL_STATUS on full-split spill without constructing a WebSocketPair',
        spillRes.status === SPILL_STATUS && pairCount === 0,
        `status=${spillRes.status} pairsConstructed=${pairCount}`,
      );
    } finally {
      g.WebSocketPair = OrigPair;
    }
  }

  console.log(failures.length === 0 ? '\nAll race split checks passed' : `\n${failures.length} failed:\n  ${failures.join('\n  ')}`);
  process.exit(failures.length === 0 ? 0 : 1);
}

void main();
